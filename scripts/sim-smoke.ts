// Exercise the public stdio boundary against an operator-started MuJoCo fixture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  executionTraceSchema, jobRunSchema, observationFrameSchema, posePreviewBatchResponseSchema, robotStateSchema,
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
const client = new Client({ name: "robo-infra-mujoco-smoke", version: "0.1.0" });

function log(record: object) {
  console.log(JSON.stringify(record));
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
  const error = result.content.find(item => item.type === "text");
  if (result.isError) throw new Error(`${name} failed: ${error?.text.slice(0, 400)}`);
  assert(result.structuredContent, `Missing structured result from ${name}`);
  return { data: result.structuredContent, content: result.content };
}

async function observe() {
  const { data, content } = await call("observe_robot", { source: "current" });
  const state = robotStateSchema.parse(data.state);
  assert.equal(state.robot, env.RUA_PROFILE);
  assert.equal(state.arms.length, 1);
  const [arm] = state.arms;
  assert.equal(arm.arm, env.RUA_ARM);
  assert.equal(arm.mode, "holding");
  assert.deepEqual(data.blockers, [], "Observation must permit a subsequent command");
  assert(arm.tool && arm.sampled_unix_nano && arm.measured_joints.length === 5);
  const images = content.filter(item => item.type === "image");
  assert.equal(images.length, cameras.length);
  const frames = z.array(observationFrameSchema.omit({ jpeg_base64: true }).extend({
    name: z.string(), image_index: z.int().nonnegative(),
  })).parse(data.cameras);
  assert.deepEqual(frames.map(frame => frame.name).sort(), cameras);
  assert.deepEqual(frames.map(frame => frame.image_index).sort(), [0, 1]);
  const evidence = frames.map(({ image_index, ...metadata }) => {
    // MuJoCo can supply a retrieval interval without a source capture timestamp.
    const [start, end] = metadata.retrieved_between_unix_seconds;
    assert(start > 0 && start <= end, "Invalid simulator frame retrieval interval");
    const image = images[image_index];
    const bytes = Buffer.from(image.data, "base64");
    assert.equal(image.mimeType, "image/jpeg");
    assert(bytes.length > 4 && bytes.readUInt16BE() === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9);
    return { ...metadata, jpeg_bytes: bytes.length };
  });
  log({ revision: arm.revision, sampled: arm.sampled_unix_nano, position_m: arm.tool.position, evidence });
  return { position: arm.tool.position,
    sampled: BigInt(arm.sampled_unix_nano), commandId: arm.last_command?.command_id };
}

async function inspect(run_id: string, expected: "running" | "completed" | "canceled" | "stopped") {
  const deadline = performance.now() + 30_000;
  let holdingDeadline: number | undefined;
  while (performance.now() < deadline) {
    const { data } = await call("inspect_run", { run_id });
    const run = jobRunSchema.parse(data.run);
    assert.equal(run.id, run_id);
    if (run.phase.state === expected) {
      if (expected === "running" || data.resolved === true) return run;
      // RUA may publish the stop record before the first new holding sample.
      holdingDeadline ??= performance.now() + 2_000;
      assert(expected === "stopped" && data.resolved === false && performance.now() < holdingDeadline,
        `Unresolved motion outcome for ${run_id}`);
    } else if (["completed", "canceled", "stopped"].includes(run.phase.state)) {
      throw new Error(`Expected ${expected} for ${run_id}, got ${JSON.stringify(run.phase)}`);
    }
    await delay(75);
  }
  throw new Error(`Timed out waiting for ${expected}. Inspect ${run_id} before retrying.`);
}

async function exercise(initial: Awaited<ReturnType<typeof observe>>, position_mm: number[],
  expected: "completed" | "canceled" | "stopped") {
  // Project every goal independently. Even a holding arm can report a joint
  // fractionally beyond its limit, making replay of measured angles invalid.
  const max_joint_speed_degrees_per_second = expected === "completed" ? 15 : 3;
  const preview = await call("preview_pose", {
    poses: [{ pose: { position_mm, max_joint_speed_degrees_per_second } }],
  });
  const [{ answer }] = posePreviewBatchResponseSchema.parse(preview.data).results;
  assert(answer.status === "projected", "Preview refused");
  const outcome = answer.projection.outcome;
  assert(outcome.kind === "projected" && outcome.within_tolerance, "Preview unavailable or limited");
  const before = await observe();
  assert.equal(before.commandId, initial.commandId, "Command issued during preview");
  assert(distance(initial.position, before.position) < 0.005, "Tool moved during preview");
  const goal = { position_mm, orientation: { quaternion: outcome.pose.quaternion } };
  const pending = call("run_job", {
    purpose: `MuJoCo smoke test for ${expected}`,
    steps: [{ goal, max_joint_speed_degrees_per_second }],
  });
  let interruptedId: string | undefined;
  if (expected !== "completed") {
    // The journal reserves an ID before admission. Confirm the run is live
    // before interrupting while run_job is still awaiting its outcome.
    const ended = pending.then(() => { throw new Error("Run ended before interruption"); });
    const deadline = performance.now() + 30_000;
    while (performance.now() < deadline) {
      await Promise.race([delay(75), ended]);
      const { data } = await call("robot_status");
      if (!data.pending_run_id) continue;
      const run_id = z.uuid().parse(data.pending_run_id);
      if (data.mode === "holding") continue;
      await inspect(run_id, "running");
      interruptedId = run_id;
      const response = expected === "canceled" ? await call("cancel_run", { run_id }) : await call("stop");
      assert.equal(response.data.status, "requested");
      break;
    }
    assert(interruptedId, "Timed out waiting to interrupt the active run");
  }
  const { data } = await pending;
  const run_id = z.uuid().parse(data.run_id);
  if (interruptedId) assert.equal(run_id, interruptedId);
  assert.equal(data.operation_id, run_id);
  assert.equal(data.status, expected);
  const run = jobRunSchema.parse(data.run);
  assert.equal(run.id, run_id);
  assert.equal(run.phase.state, expected);
  if (!data.resolved) await inspect(run_id, expected);
  log({ run_id, operation_id: data.operation_id, expected, goal, max_joint_speed_degrees_per_second });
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
  const canceled = await exercise(moved, [180, y - 20, 160], "canceled");
  await exercise(canceled, [180, y + 20, 160], "stopped");
  log({ result: "MuJoCo MCP smoke passed" });
}

try {
  await smoke();
} finally {
  await client.close();
}
