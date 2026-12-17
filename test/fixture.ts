import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { jobSchema, submitJobRunRequestSchema, type JobRun, type ArmState } from "hebbian-rua";
import assert from "node:assert/strict";

// Complete 2×2 black baseline JPEG, including compressed scan data.
const jpeg = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJ/AB//Z";
const timestamp = () => String(BigInt(Date.now()) * 1_000_000n);

export async function fixture(t: TestContext, deployment = "simulator") {
  const root = mkdtempSync(join(tmpdir(), "rua-scripted-"));
  const path = join(root, "server.json");
  writeFileSync(path, JSON.stringify({
    arms: { arm: { profile: "test.toml" } }, controllers: { main: { arms: ["arm"], deployment: { mode: deployment } } },
  }));
  const arm: ArmState = {
    arm: "arm", mode: "holding", controller: "ik", revision: 7, measured_joints: [0, 0, 0, 0, 0],
    active_command: null, active_trip: null, base_pose: null, commanded_joints: null, fault: null,
    fixed_joint_origins: [], gripper_opening: 0.5, last_command: null, measured_joint_efforts: [],
    measured_joint_velocities: [], recovery_issue: null, rest_pose: null, sampled_unix_nano: null,
    segment: null, tool: null, interlocks: [],
  };
  const config = {
    arm, jpeg, arms: ["arm"], overview: false, jointNames: ["a","b","c","d","e"], instance: crypto.randomUUID(), profile: "test-profile", live: true, camera: true,
    wait: "complete" as "complete" | "hold" | "fail", emptyPolls: 0,
    traceInstance: "", traceArm: "", traceRunId: "", controller: "main",
    nullCapture: false, bounds: undefined as number[] | undefined, refusal: 0,
  };
  const state = () => ({
    arms: [{ ...arm, sampled_unix_nano: config.live ? timestamp() : arm.sampled_unix_nano }],
    description: null, jaw_closing_axis: "x", joint_names: config.jointNames, max_joint_speed: 1,
    robot: config.profile, surface_guard: null,
  });
  const waiting = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<JobRun["phase"]>();
  const requests: string[] = [];
  const observations: unknown[] = [];
  const cameras = () => [{ name: "wrist", available: config.camera },
    ...(config.overview ? [{ name: "overview", available: true }] : [])];
  const jobs: ReturnType<typeof submitJobRunRequestSchema.parse>[] = [];
  let run: JobRun;
  const http = createServer(async (req, res) => {
    const url = req.url!;
    requests.push(url);
    res.setHeader("Content-Type", "application/json");
    const answer = (value: unknown) => { res.end(JSON.stringify(value)); };
    let text = "";
    for await (const data of req) text += data;
    const body = text && JSON.parse(text);
    if (url === "/instance") return answer({ id: config.instance });
    if (url === "/events") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "X-RUA-Run-Cursor": config.instance });
      const snapshot = { server_instance_id: config.instance, sequence: 1, run_sequence: 0,
        items: [{ kind: "state", state: state() }] };
      res.write(`id: ${config.instance}:1\nevent: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`);
      return;
    }
    if (url === "/v1/arms") return answer(config.arms.map(id => ({ id, controller_id: config.controller })));
    if (url === "/robot") return answer({
      robot: config.profile, cameras: cameras(),
      arms: Object.fromEntries(config.arms.map(id => [id, {
        has_gripper: true, joint_count: 5, joint_names: config.jointNames,
        supports_joint_moves: true, supports_pose_moves: true,
      }])),
    });
    if (url === "/v1/arms/arm/state") return answer(state().arms[0]);
    if (url === "/state") return answer(state());
    if (url === "/cameras") return answer(cameras());
    if (url === "/observations") {
      observations.push(body);
      if (!config.camera) return answer({ status: "observation_required_camera_unavailable", camera: "wrist" });
      return answer({
        state: state(), status: "observation_captured", missing_optional_cameras: [],
        cameras: { ...(config.overview ? { overview: { jpeg_base64: jpeg, captured_at_unix_ns: config.nullCapture ? null : timestamp(),
          retrieved_between_unix_seconds: [Date.now()/1000 - 0.1, Date.now()/1000] } } : {}),
          wrist: { jpeg_base64: config.jpeg, captured_at_unix_ns: config.nullCapture ? null : timestamp(),
          retrieved_between_unix_seconds: config.bounds ?? [Date.now()/1000 - 0.1, Date.now()/1000] } },
      });
    }
    if (url === "/pose_previews") {
      assert.equal(body.poses[0].pose.position[0], 0.18);
      return answer({ results: [{ id: body.poses[0].id, answer: { status: "refused", reason: "unreachable", detail: "outside" } }] });
    }
    if (url === "/commands") {
      assert.equal(body.command.kind, "stop");
      return answer({ status: "accepted", records: [] });
    }
    if (url.startsWith("/operations/") && url.endsWith("/completion")) {
      return answer({ state_sequence: "1", records: [{ arm: "arm", record: {
        command_id: "halt", label: "stop", command: { kind: "control", action: "stop" }, accepted_unix_nano: "1",
        phase: { kind: "finished", achieved: null, completion: {
          outcome: "completed", finished_unix_nano: "2", detail: null, gripper: null,
        } }, checkpoints: [], trace_context: null,
      } }] });
    }
    if (url === "/job-runs") {
      const job = submitJobRunRequestSchema.parse(body);
      assert(job.program.kind === "source");
      jobs.push(job);
      const requested_steps = jobSchema.parse(job.program.job).steps;
      const arms = [...new Set(requested_steps.flatMap(step => Object.keys(step.arms)))];
      run = { arms, id: job.request_id, compilation_id: "test", continuation: null,
        requested_steps, steps: [], phase: { state: "running", step: 0 } };
      if (config.refusal) {
        res.statusCode = config.refusal;
        return answer({ detail: "RAW PRIVATE BODY" });
      }
      return answer(run.id);
    }
    if (run && url === "/job-runs/" + run.id + "/completion") {
      assert.equal(req.method, "GET");
      if (config.emptyPolls > 0) { config.emptyPolls--; return answer(null); }
      waiting.resolve();
      if (config.wait === "fail") { res.writeHead(503); return answer({ detail: "unavailable" }); }
      if (config.wait === "hold") run.phase = await finish.promise;
      else run.phase = { state: "completed" };
      return answer(run);
    }
    if (run && url === "/job-runs/" + run.id) {
      return answer(run);
    }
    if (run && url === "/job-runs/" + run.id + "/images") return answer({
      expires_in_seconds: 42, missed_samples: 1, truncated: false, images: [
        { boundary: "end", camera: "wrist", elapsed_seconds: 1,
          frame: { jpeg_base64: config.jpeg, captured_at_unix_ns: "1", retrieved_between_unix_seconds: [1, 2] } },
      ],
    });
    if (run && url === "/job-runs/" + run.id + "/trace") return answer({
      run_id: run.id, ...(config.refusal ? { rejection: "refused" } : {
        run: { ...run, id: config.traceRunId || run.id, arms: config.traceArm ? [config.traceArm] : run.arms },
      }),
      server_instance_id: config.traceInstance || config.instance, submitted_unix_nano: timestamp(), recordings: [],
      submission: { purpose: "test", request_fingerprint: "abc",
        request: { kind: "source", job: { steps: run.requested_steps }, await_first_admission: false, expected_revisions: { arm: 7 } } },
    });
    res.statusCode = 404;
    answer({ detail: "Unknown path" });
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  assert(address && typeof address !== "string");
  const env = {
    RUA_API_URL: "http://127.0.0.1:" + address.port, RUA_ARM: "arm", RUA_CONTROLLER: "main",
    RUA_CAMERAS: "wrist", RUA_SERVER_CONFIG: path, RUA_INSTANCE_ID: config.instance,
    RUA_PROFILE: config.profile, RUA_DEPLOYMENT: deployment,
  };
  async function connect(changes: NodeJS.ProcessEnv = {}) {
    const settings = { ...env, ...changes };
    const childEnv = Object.fromEntries(Object.entries(settings).filter((pair): pair is [string,string] => pair[1] !== undefined));
    const client = new Client({ name: "integration", version: "0.1.0" });
    const transport = new StdioClientTransport({ command: process.execPath, args: ["src/index.ts"],
      env: childEnv, stderr: "pipe" });
    await client.connect(transport);
    t.after(() => client.close());
    async function call(name: string, args: Record<string, unknown> = {}, error = false) {
      const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }));
      const data = result.structuredContent ?? result._meta;
      assert(data);
      assert.equal(result.isError, error, name + " " + JSON.stringify(data));
      return { data, content: result.content, result };
    }
    return { client, call };
  }
  t.after(() => {
    http.closeAllConnections();
    http.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    waiting: waiting.promise, finish: finish.resolve,
    env, connect, config,
    requests, observations, jobs, run: () => run,
  };
}
