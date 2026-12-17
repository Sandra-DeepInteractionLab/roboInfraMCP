// Exercise the public stdio boundary against an operator-started MuJoCo fixture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  createRuaClient, executionTraceSchema, jobRunSchema, previewAnswerSchema, robotStateSchema,
} from "hebbian-rua";
import { z } from "zod";

const root = resolve(import.meta.dirname, "..");
const cameras = ["sim_overview", "sim_wrist"];

function simulatorEnvironment() {
  const instance = process.env.RUA_INSTANCE_ID?.trim();
  assert(instance, "Set RUA_INSTANCE_ID to the confirmed local MuJoCo server instance ID");
  const env = {
    RUA_INSTANCE_ID: instance,
    RUA_API_URL: "http://127.0.0.1:18792",
    RUA_DEPLOYMENT: "simulator",
    RUA_ARM: "arm",
    RUA_CONTROLLER: "main",
    RUA_PROFILE: "so101-mujoco",
    RUA_CAMERAS: cameras.join(","),
    RUA_SERVER_CONFIG: resolve(root, ".local/rua/examples/mujoco_sim/server.json"),
  };
  for (const [key, expected] of Object.entries(env)) {
    assert(!Object.hasOwn(process.env, key) || process.env[key] === expected,
      `Refusing non-fixture ${key}`);
  }
  assert.deepEqual(JSON.parse(readFileSync(env.RUA_SERVER_CONFIG, "utf8")), {
    arms: { arm: { profile: "profiles/single.toml", profile_arm: "arm" } },
    controllers: { main: { arms: ["arm"], deployment: { mode: "simulator" } } },
  }, "Expected the stock single-arm MuJoCo fixture");
  return env;
}

const env = simulatorEnvironment();
const history = createRuaClient(env.RUA_API_URL);
const client = new Client({ name: "robo-infra-mujoco-smoke", version: "0.1.0" });

function log(record: object) {
  console.log(JSON.stringify(record));
}

async function call(name: string, args: Record<string, unknown> = {}, expectError = false) {
  const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
  const error = result.content.find(item => item.type === "text");
  if (!!result.isError !== expectError) throw new Error(`${name} failed: ${error?.text.slice(0, 400)}`);
  const data = result.structuredContent ?? z.record(z.string(), z.unknown()).parse(result._meta?.data);
  return { data, content: result.content, names: result._meta?.cameraNames };
}

async function observe() {
  const { data, content, names } = await call("observe_robot", { source: "current" });
  const state = robotStateSchema.parse(data);
  assert.equal(state.robot, env.RUA_PROFILE);
  assert.equal(state.arms.length, 1);
  const [arm] = state.arms;
  assert.equal(arm.arm, env.RUA_ARM);
  assert.equal(arm.mode, "holding");
  assert(arm.tool && arm.sampled_unix_nano && arm.measured_joints.length === 5);
  const images = content.filter(item => item.type === "image");
  assert.equal(images.length, cameras.length);
  const labels = z.array(z.string()).parse(names);
  assert.deepEqual([...labels].sort(), cameras);
  const evidence = images.map((image, index) => {
    const bytes = Buffer.from(image.data, "base64");
    assert.equal(image.mimeType, "image/jpeg");
    assert(bytes.length > 4 && bytes.readUInt16BE() === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9);
    return { name: labels[index], jpeg_bytes: bytes.length };
  });
  log({ revision: arm.revision, sampled: arm.sampled_unix_nano, position_m: arm.tool.position, evidence });
  return { position: arm.tool.position,
    sampled: BigInt(arm.sampled_unix_nano), commandId: arm.last_command?.command_id };
}

async function exercise(initial: Awaited<ReturnType<typeof observe>>, position_mm: number[],
  expected: "completed" | "canceled" | "stopped") {
  // Project every goal independently. Even a holding arm can report a joint
  // fractionally beyond its limit, making replay of measured angles invalid.
  const max_joint_speed_degrees_per_second = expected === "completed" ? 15 : 3;
  const preview = await call("preview_pose", {
    poses: [{ pose: { position_mm, max_joint_speed_degrees_per_second } }],
  });
  const [{ answer }] = z.array(z.object({ answer: previewAnswerSchema })).parse(preview.data.results);
  assert(answer.status === "projected", "Preview refused");
  const outcome = answer.projection.outcome;
  assert(outcome.kind === "projected" && outcome.within_tolerance, "Preview unavailable or limited");
  const before = await observe();
  assert.equal(before.commandId, initial.commandId, "Command issued during preview");
  assert(distance(initial.position, before.position) < 0.005, "Tool moved during preview");
  const goal = { position_mm, orientation: { quaternion: outcome.pose.quaternion } };
  const purpose = `MuJoCo smoke test for ${expected} ${crypto.randomUUID()}`;
  const pending = call("run_job", {
    purpose, steps: [{ goal, max_joint_speed_degrees_per_second }],
  }, expected !== "completed");
  let interruptedId: string | undefined;
  if (expected !== "completed") {
    // Native run_job returns its ID at completion. Only the test driver
    // needs to find this exact job while it is running.
    const ended = pending.then(() => { throw new Error("Run ended before interruption"); });
    const deadline = performance.now() + 30_000;
    while (performance.now() < deadline) {
      await Promise.race([delay(75), ended]);
      const { jobs } = await history.searchHistory({ text: purpose });
      if (!jobs.length) continue;
      assert.equal(jobs.length, 1);
      const run_id = z.uuid().parse(jobs[0].run_id);
      const { data } = await call("robot_status");
      if (data.mode === "holding") continue;
      const active = jobRunSchema.parse((await call("inspect_run", { run_id })).data.run);
      assert.equal(active.id, run_id);
      assert.equal(active.phase.state, "running");
      interruptedId = run_id;
      if (expected === "canceled") {
        const response = await call("cancel_run", { run_id });
        assert.equal(response.data.status, "requested");
      } else {
        await call("stop");
      }
      break;
    }
    assert(interruptedId, "Timed out waiting to interrupt the active run");
  }
  const run = jobRunSchema.parse((await pending).data);
  const run_id = z.uuid().parse(run.id);
  if (interruptedId) assert.equal(run_id, interruptedId);
  assert.equal(run.phase.state, expected);
  log({ run_id, expected, goal, max_joint_speed_degrees_per_second });
  const trace = executionTraceSchema.parse((await call("inspect_trace", { run_id })).data.trace);
  assert.equal(trace.run_id, run_id);
  assert.equal(trace.server_instance_id, env.RUA_INSTANCE_ID);
  assert.equal(trace.run?.phase.state, expected);
  log({ run_id, phase: run.phase.state, submitted: trace.submitted_unix_nano });
  await delay(150); // Give the controller a chance to publish a fresh holding sample.
  const after = await observe();
  assert(after.sampled > before.sampled);
  const phase = run.steps[0]?.[0]?.record.phase;
  assert(phase?.kind === "finished", "No confirmed command outcome");
  log({ run_id, outcome: phase.completion.outcome, finished: phase.completion.finished_unix_nano,
    achieved_m: phase.achieved?.position });
  assert(after.sampled > BigInt(phase.completion.finished_unix_nano));
  if (expected === "stopped") assert.equal(phase.completion.outcome, "stopped");
  if (expected === "completed") {
    assert.equal(phase.completion.outcome, "completed");
    assert(phase.achieved?.position);
    assert(distance(after.position, phase.achieved.position) < 0.005, "Feedback differs from achieved position by 5 mm or more");
    assert(distance(after.position, position_mm.map(mm => mm / 1000)) < 0.015,
      "Tool missed the requested position by 15 mm or more");
    assert(distance(before.position, after.position) > 0.005, "Expected a measurable change in tool position");
  }
  return after;
}

function distance(a: number[], b: number[]) {
  return Math.hypot(...a.map((value, i) => value - b[i]));
}

async function smoke() {
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["src/index.ts"], cwd: root, env }));
  const { tools } = await client.listTools();
  for (const name of ["robot_status", "list_cameras", "observe_robot", "preview_pose",
    "run_job", "inspect_run", "inspect_trace", "cancel_run", "stop"]) {
    assert(tools.some(tool => tool.name === name), `Missing ${name}`);
  }
  const { data: status } = await call("robot_status");
  assert.equal(status.instance_id, env.RUA_INSTANCE_ID);
  assert.equal(status.configured_deployment, env.RUA_DEPLOYMENT);
  assert.equal(status.profile, env.RUA_PROFILE);
  assert.equal(status.controller, env.RUA_CONTROLLER);
  assert.equal(status.arm, env.RUA_ARM);
  assert.equal(status.mode, "holding", "Enable the simulator externally before running the smoke test");
  assert.equal(status.ready, true, `Not ready: ${JSON.stringify(status.blockers)}`);
  const listed = z.array(z.object({ name: z.string(), available: z.boolean() }))
    .parse((await call("list_cameras")).data.cameras);
  for (const name of cameras) assert(listed.some(c => c.name === name && c.available), `Missing ${name}`);
  log({ instance: status.instance_id, profile: status.profile, cameras });

  // Alternate between the hello_robot.py target and a nearby pose on reruns.
  const initial = await observe();
  const y = distance(initial.position, [0.18, 0, 0.16]) < 0.01 ? 20 : 0;
  const moved = await exercise(initial, [180, y, 160], "completed");
  const previous = await call("observe_robot", { source: "last_job_run" });
  const frames = previous.content.filter(block => block.type === "image");
  assert(frames.length > 0, "Expected native job history on the same connection");
  assert.equal(frames.length, z.array(z.string()).parse(previous.names).length);
  const canceled = await exercise(moved, [180, y - 20, 160], "canceled");
  await exercise(canceled, [180, y + 20, 160], "stopped");
  log({ result: "MuJoCo MCP smoke passed" });
}

try {
  await smoke();
} finally {
  history.close();
  await client.close();
}
