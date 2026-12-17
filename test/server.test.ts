import assert from "node:assert/strict";
import test from "node:test";
import { createRobotToolCatalog } from "hebbian-rua";
import { configuration, restrictTransport } from "../src/config.ts";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readdirSync, renameSync } from "node:fs";
import { join } from "node:path";
import metadata from "../package.json" with { type: "json" };
import { fixture } from "./fixture.ts";

const job = () => ({
  purpose: "test", steps: [{ goal: { joints_degrees: [90, 0, 0, 0, 0] } }],
});

test("local deployment configuration rejects alternate origins, credentials and paths", () => {
  for (const origin of ["https://example.com", "http://127.0.0.1@host:80", "http://127.0.0.1:8792/path", "file:///"]) {
    assert.throws(() => configuration({ RUA_API_URL: origin }));
  }
  assert.throws(() => configuration({ RUA_DEPLOYMENT: "cloud" }));
  assert.throws(() => configuration({ RUA_CAMERAS: "wrist,wrist" }));
});

test("native job arguments submit without an observation and carry the preflight revision", async t => {
  const f = await fixture(t);
  const { call, client } = await f.connect();
  const catalog = (await client.listTools()).tools;
  for (const native of createRobotToolCatalog().tools) {
    assert.deepEqual(catalog.find(tool => tool.name === native.name)?.inputSchema, native.parameters);
  }
  assert(!JSON.stringify(catalog).includes("observation_id"));
  await call("run_job", { ...job(), observation_id: crypto.randomUUID() }, true);
  assert.equal(f.jobs.length, 0);
  f.config.arm.revision = 11;
  const { data } = await call("run_job", job());
  assert.equal(data.status, "completed");
  assert.equal(data.outcome, "completed");
  assert.equal(data.resolved, true);
  assert.deepEqual(data.run, f.run());
  assert.equal((await call("robot_status")).data.pending_run_id, null);
  assert.deepEqual(f.jobs[0].expected_revisions, { arm: 11 });
  assert(!f.requests.includes("/observations"));
});

test("stdio tools, observations, preview and SDK job admission, cancellation and trace", async t => {
  const f = await fixture(t);
  const { call, client } = await f.connect();
  assert.deepEqual(client.getServerVersion(), { name: "robo-infra-mcp", version: metadata.version });
  const catalog = (await client.listTools()).tools;
  assert.deepEqual(catalog.map(tool => tool.name).sort(), ["cancel_run", "inspect_run", "inspect_trace", "list_cameras",
    "observe_robot", "preview_pose", "read_telemetry", "robot_status", "run_job", "stop"]);
  assert.equal((await call("robot_status")).data.ready, true);
  assert.deepEqual((await call("list_cameras")).data.cameras, [{ name: "wrist", available: true }]);
  const snapshot = await call("observe_robot");
  assert.equal(snapshot.content[1].type, "image");
  assert.equal(snapshot.content[1].data, f.config.jpeg);
  assert.match(JSON.stringify(snapshot.data.cameras), /captured_at_unix_ns/);
  assert(!JSON.stringify(snapshot.data).includes(f.config.jpeg));
  assert.deepEqual(snapshot.data.blockers, []);
  assert(!Object.hasOwn(snapshot.data, "observation_id"));
  const poses = [{ pose: { position_mm: [180, 0, 160] } }];
  const preview = await call("preview_pose", { poses });
  assert.match(JSON.stringify(preview.data), /unreachable/);
  assert.deepEqual(preview.data.requested, { poses });
  await call("run_job", { ...job(), steps: [{ gripper_opening: 2 }] }, true);
  await call("stop", { arm: "other" }, true);
  assert.equal(f.jobs.length, 0);
  f.config.wait = "hold";
  f.config.emptyPolls = 1;
  const pending = call("run_job", job());
  await Promise.race([f.waiting, pending.then(() => assert.fail("returned before completion"))]);
  const run_id = (await call("robot_status")).data.pending_run_id;
  assert.equal(f.requests.filter(p => p.endsWith("/completion")).length, 2);
  assert.equal(f.jobs.length, 1);
  const [request] = f.jobs;
  assert.deepEqual(request.expected_revisions, { arm: 7 });
  assert.deepEqual(request.required_cameras, ["wrist"]);
  assert.equal(request.request_id, run_id);
  assert.equal(request.server_instance_id, f.config.instance);
  assert.match(JSON.stringify(request.program), /1\.570796/);
  await call("run_job", job(), true);
  assert.equal((await call("inspect_run", { run_id })).data.outcome, "running");
  assert.equal((await call("cancel_run", { run_id })).data.status, "requested");
  assert.equal((await call("robot_status")).data.pending_run_id, run_id);
  f.finish({ state: "canceled", step: 0 });
  const receipt = (await pending).data;
  assert.equal(receipt.outcome, "canceled");
  assert.equal(receipt.run_id, run_id);
  assert.equal(receipt.operation_id, run_id);
  assert.equal((await call("robot_status")).data.pending_run_id, null);
  assert.equal((await call("inspect_run", { run_id })).data.outcome, "canceled");
  assert.equal((await call("robot_status")).data.pending_run_id, null);
  const trace = await call("inspect_trace", { run_id });
  assert.equal(trace.data.run_id, run_id);
  assert.match(JSON.stringify(trace.data.trace), /submitted_unix_nano/);
  const history = await call("observe_robot", { source: "last_job_run" });
  assert.equal(history.data.source, "last_job_run");
  assert.equal(history.data.run_id, run_id);
  assert.equal(history.data.missed_samples, 1);
  assert.equal(history.data.observation_id, undefined);
  assert.equal(history.content[1].type, "image");
  assert(!JSON.stringify(history.data).includes(f.config.jpeg));
  assert.equal(f.jobs.length, 1);
});

test("stop during the native wait returns the stopped run without replay", async t => {
  const f = await fixture(t);
  f.config.wait = "hold";
  const { call } = await f.connect();
  const pending = call("run_job", job());
  await Promise.race([f.waiting, pending.then(() => assert.fail("returned before completion"))]);
  const run_id = (await call("robot_status")).data.pending_run_id;
  assert.equal((await call("stop")).data.status, "requested");
  f.finish({ state: "stopped", failure: { stage: "authority", step: 0, detail: "authority changed" } });
  const { data } = await pending;
  assert.equal(data.run_id, run_id);
  assert.equal(data.status, "stopped");
  assert.equal(data.outcome, "uncertain");
  assert.equal(data.resolved, false);
  assert.equal((await call("robot_status")).data.pending_run_id, run_id);
  assert.equal(f.jobs.length, 1);
});

test("failed native wait keeps the accepted run available for recovery without replay", async t => {
  const f = await fixture(t);
  f.config.wait = "fail";
  const { call } = await f.connect();
  const { data } = await call("run_job", job(), true);
  assert.equal(data.error, "wait_failed");
  assert.equal(data.run_id, f.run().id);
  assert.equal(data.resolved, false);
  assert.equal((await call("robot_status")).data.pending_run_id, data.run_id);
  await call("run_job", job(), true);
  f.run().phase = { state: "completed" };
  assert.equal((await call("inspect_run", { run_id: data.run_id })).data.resolved, true);
  assert.equal((await call("robot_status")).data.pending_run_id, null);
  assert.equal(f.jobs.length, 1);
});

test("stop is delivered before a pending job submission replies", async t => {
  const f = await fixture(t);
  f.config.hold = true;
  const { call } = await f.connect();
  const start = call("run_job", job());
  await Promise.race([f.submitted, start.then(() => assert.fail("submission never held"))]);
  assert.equal((await call("stop")).data.status, "requested");
  assert(f.requests.includes("/commands"));
  f.release();
  assert.equal((await start).data.run_id, f.run().id);
});

test("lost admission reply blocks replay across restarts until terminal inspection", async t => {
  const f = await fixture(t);
  const first = await f.connect();
  f.config.drop = true;
  const submitted = await first.call("run_job", job(), true);
  const run_id = submitted.data.run_id;
  assert.equal(submitted.data.error, "submission_unknown");
  assert.equal(run_id, f.run().id);
  await first.client.close();
  const { call } = await f.connect();
  assert.equal((await call("robot_status")).data.pending_run_id, run_id);
  assert.deepEqual((await call("observe_robot")).data.blockers, ["observation_superseded_or_job_pending"]);
  await call("run_job", job(), true);
  assert.equal(f.jobs.length, 1);
  f.run().phase = { state: "completed" };
  assert.equal((await call("inspect_run", { run_id })).data.resolved, true);
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
});

test("wrong mode, target, stale feedback and stale observations forbid dispatch", async t => {
  const f = await fixture(t, "hardware");
  const { call } = await f.connect();
  const mismatch = await f.connect({ RUA_DEPLOYMENT: "simulator" });
  assert.equal((await mismatch.call("robot_status")).data.ready, false);
  assert.deepEqual((await mismatch.call("observe_robot")).data.blockers, ["target_unverified"]);
  await mismatch.call("stop", {}, true);
  const attempt = async (change: () => void) => {
    assert.deepEqual((await call("observe_robot")).data.blockers, []);
    change();
    await call("run_job", job(), true);
    assert.equal(f.jobs.length, 0);
  };
  await attempt(() => f.config.arm.mode = "disabled");
  assert.deepEqual((await call("observe_robot")).data.blockers, ["arm_disabled"]);
  f.config.arm.mode = "holding";
  await attempt(() => f.config.live = false);
  f.config.arm.sampled_unix_nano = "100";
  assert.equal((await call("robot_status")).data.ready, false);
  f.config.live = true;
  await attempt(() => f.config.arm.revision++);
  await attempt(() => f.config.profile = "different");
  f.config.profile = "test-profile";
  await attempt(() => f.config.camera = false);
  await call("observe_robot", {}, true);
  f.config.camera = true;
  f.config.staleCamera = true;
  assert.deepEqual((await call("observe_robot")).data.blockers, ["camera_unavailable_or_stale"]);
  f.config.staleCamera = false;
  await attempt(() => f.config.controller = "other");
  f.config.controller = "main";
  await attempt(() => f.config.instance = crypto.randomUUID());
  assert(!f.requests.includes("/commands"));
});

test("loopback redirects and stalled upstream requests fail closed", { timeout: 20_000 }, async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  f.config.redirect = true;
  await call("robot_status", {}, true);
  assert(!f.requests.includes("/other"));
  f.config.redirect = false;
  f.config.timeout = true;
  await call("robot_status", {}, true);
  assert.equal(f.jobs.length, 0);
});

test("only verified simulator captures may use a fresh ordered retrieval interval", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  f.config.nullCapture = true;
  const observed = await call("observe_robot");
  assert.deepEqual(observed.data.blockers, []);
  assert.match(JSON.stringify(observed.data.cameras), /simulator_retrieval/);
  assert.match(JSON.stringify(observed.data.cameras), /"captured_at_unix_ns":null/);
  const now = Date.now()/1000;
  for (const bounds of [[now - 5, now], [now, now - 1], [now, now + 60]]) {
    f.config.bounds = bounds;
    assert.deepEqual((await call("observe_robot")).data.blockers, ["camera_unavailable_or_stale"]);
  }
  f.config.bounds = undefined;
  f.config.nullCapture = false;
  f.config.staleCamera = true;
  assert.deepEqual((await call("observe_robot")).data.blockers, ["camera_unavailable_or_stale"]);
  const g = await fixture(t, "hardware");
  g.config.nullCapture = true;
  assert.deepEqual((await (await g.connect()).call("observe_robot")).data.blockers, ["camera_unavailable_or_stale"]);
});

test("wrong profile blocks status, simulator freshness fallback, admission and controls", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  f.config.nullCapture = true;
  const original = f.config.profile;
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
  f.config.profile = "wrong";
  const status = (await call("robot_status")).data;
  assert.equal(status.ready, false);
  assert.deepEqual(status.blockers, ["target_unverified"]);
  assert.equal((await call("run_job", job(), true)).data.error, "motion_blocked");
  assert.equal(f.jobs.length, 0);
  const observed = (await call("observe_robot")).data;
  assert.equal(observed.observation_id, undefined);
  assert.deepEqual(observed.blockers, ["target_unverified", "camera_unavailable_or_stale"]);
  assert.match(JSON.stringify(observed.cameras), /"freshness_source":null/);
  f.config.profile = original;
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
  f.config.wait = "fail";
  const { run_id } = (await call("run_job", job(), true)).data;
  f.config.profile = "wrong";
  assert.equal((await call("stop", {}, true)).data.error, "target_unverified");
  assert.equal((await call("cancel_run", { run_id }, true)).data.error, "target_unverified");
  assert(!f.requests.includes("/commands"));
  assert(!f.requests.includes("/job-runs/" + run_id + "/cancel"));
});

test("refused and ambiguous submissions are distinct, and trace rejection reconciles a conflict", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  for (const code of [422, 409]) {
    f.config.refusal = code;
    const receipt = (await call("run_job", job(), true)).data;
    assert.equal(receipt.http_status, code);
    if (code === 422) assert.match(String(receipt.next), /inspect_trace/);
    assert.equal(receipt.error, code === 422 ? "submission_refused" : "submission_unknown");
    assert(!JSON.stringify(receipt).includes("RAW PRIVATE BODY"));
    assert.equal((await call("robot_status")).data.pending_run_id, code === 422 ? null : receipt.run_id);
    assert.equal((await call("inspect_trace", { run_id: receipt.run_id })).data.outcome, "refused");
    assert.equal((await call("robot_status")).data.pending_run_id, null);
  }
});

test("gripper units and unknown terminal outcome on scripted hardware", async t => {
  const f = await fixture(t, "hardware");
  const { call } = await f.connect();
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
  f.config.wait = "uncertain";
  const { run_id, outcome, resolved } = (await call("run_job", {
    purpose: "test", steps: [{ gripper_opening: 0.45 }],
  })).data;
  assert.equal(outcome, "uncertain");
  assert.equal(resolved, false);
  assert.deepEqual(f.run().requested_steps[0].arms.arm, { kind: "gripper", gripper_opening: 0.45 });
  const inspected = (await call("inspect_run", { run_id })).data;
  assert.equal(inspected.outcome, "uncertain");
  assert.equal(inspected.resolved, false);
  assert.equal((await call("robot_status")).data.pending_run_id, run_id);
  assert.deepEqual((await call("observe_robot")).data.blockers, ["observation_superseded_or_job_pending"]);
});

test("two MCP processes sharing a journal can only submit one pending run", async t => {
  const f = await fixture(t);
  const clients = await Promise.all([f.connect(), f.connect()]);
  await Promise.all(clients.map(c => c.call("observe_robot")));
  f.config.wait = "uncertain";
  const results = await Promise.all(clients.map(async c => {
    const args = job();
    return c.client.callTool({ name: "run_job", arguments: args });
  }));
  assert.equal(results.filter(r => r.isError).length, 1);
  assert.equal(f.jobs.length, 1);
});

for (const inspect of ["inspect_run", "inspect_trace"]) test(inspect + " requires measured authority stop evidence", async t => {
  const field = inspect === "inspect_run" ? "run" : "trace";
  const f = await fixture(t);
  const { call } = await f.connect();
  f.config.wait = "fail";
  const { run_id } = (await call("run_job", job(), true)).data;
  const run = f.run();
  const arm = f.config.arm;
  const finished = String(BigInt(Date.now() - 100) * 1_000_000n);
  const move = {
    accepted_unix_nano: "1", checkpoints: [], command_id: "issued", label: "move", trace_context: null,
    command: { kind: "move", destination_joints: [0], destination_position: null, destination_quaternion: null,
      joint_speed: 1, path_limited: null, pose_limited: null, group_id: null },
    phase: { kind: "finished", completion: { outcome: "stopped", finished_unix_nano: finished, detail: null, gripper: null },
      achieved: { sampled_at: Date.now()/1000, joints: [0,0,0,0,0], orientation: null, position: null, quaternion: null,
        joint_error_radians: null, joint_errors_radians: null, position_error_meters: null, orientation_error_radians: null } },
  } satisfies NonNullable<typeof arm.last_command>;
  run.phase = { state: "stopped", failure: { stage: "authority", step: 0, detail: "authority changed" } };
  run.steps = [[{ arm: "arm", record: move }]];
  async function unresolved() {
    const { data: inspected, content } = await call(inspect, { run_id });
    assert.deepEqual(Object.keys(inspected), ["run_id", field, "units", "outcome", "resolved"]);
    assert.deepEqual(content, [{ type: "text", text: JSON.stringify(inspected) }]);
    assert.equal(inspected.outcome, "uncertain");
    assert.equal(inspected.resolved, false);
    assert.equal((await call("robot_status")).data.pending_run_id, run_id);
  }
  await unresolved();
  arm.last_command = { ...move, command_id: "other" };
  await unresolved();
  arm.last_command = move;
  arm.mode = "moving";
  await unresolved();
  arm.mode = "holding";
  arm.fault = "fault";
  await unresolved();
  arm.fault = null;
  f.config.live = false;
  arm.sampled_unix_nano = "1";
  await unresolved();
  arm.sampled_unix_nano = finished;
  await unresolved();
  f.config.live = true;
  run.steps[0].push({ arm: "arm", record: { ...move, phase: { kind: "outcome_unknown", detail: null, finished_unix_nano: finished } } });
  await unresolved();
  run.steps[0].pop();
  f.config.controller = "other";
  await unresolved();
  f.config.controller = "main";
  const original = f.config.instance;
  f.config.instance = crypto.randomUUID();
  f.config.traceInstance = original; // Durable evidence belongs to the previous controller.
  const replacement = await f.connect({ RUA_INSTANCE_ID: f.config.instance });
  assert.equal((await replacement.call(inspect, { run_id })).data.resolved, false);
  f.config.instance = original;
  const { data: inspected, content } = await call(inspect, { run_id });
  assert.deepEqual(Object.keys(inspected), ["run_id", field, "units", "sdk_outcome", "outcome", "resolved", "reconciliation"]);
  assert.deepEqual(content, [{ type: "text", text: JSON.stringify(inspected) }]);
  assert.equal(inspected.outcome, "stopped");
  assert.equal(inspected.sdk_outcome, "uncertain");
  assert.equal(inspected.resolved, true);
  assert.match(JSON.stringify(inspected.reconciliation), /issued/);
  assert.equal((await call("robot_status")).data.pending_run_id, null);
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
  assert.equal(f.jobs.length, 1);
});

for (const interrupt of ["stop", "cancel_run", "stale", "disconnect"] as const) {
  test(`unsent submission is withdrawn on ${interrupt} during the SDK instance read`, async t => {
    const f = await fixture(t);
    const { call } = await f.connect();
    const other = interrupt === "cancel_run" ? await f.connect() : undefined;
    assert.deepEqual((await call("observe_robot")).data.blockers, []);
    f.config.instancesUntilPause = 2; // status preflight, then the SDK's final read
    const start = call("run_job", job(), true);
    await Promise.race([f.paused, start.then(() => assert.fail("expected SDK read"))]);
    const run_id = (await call("robot_status")).data.pending_run_id;
    assert(run_id);
    if (interrupt === "stop") {
      assert.equal((await call("stop")).data.status, "requested");
      assert(f.requests.includes("/commands"));
    } else if (interrupt === "cancel_run") {
      const canceled = await other!.call("cancel_run", { run_id });
      assert.equal(canceled.data.status, "not_submitted");
      assert(!f.requests.some(path => path.endsWith("/cancel")));
    } else if (interrupt === "stale") {
      await new Promise(resolve => setTimeout(resolve, 1700));
    }
    f.resume(interrupt !== "disconnect");
    assert.equal((await start).data.error, "job_not_submitted");
    assert(!f.requests.includes("/job-runs"));
    assert.equal((await call("robot_status")).data.pending_run_id, null);
    assert.deepEqual((await call("observe_robot")).data.blockers, []);
  });
}

test("truncated 200 response never resends the job and keeps recovery pending", async t => {
  const f = await fixture(t);
  f.config.truncate = true;
  const { call } = await f.connect();
  const result = await call("run_job", job(), true);
  assert.equal(result.data.error, "submission_unknown");
  assert.equal(f.requests.filter(path => path === "/job-runs").length, 1);
  assert.equal((await call("robot_status")).data.pending_run_id, f.run().id);
});

test("rejection evidence from a different instance cannot clear a pending operation", async t => {
  const f = await fixture(t);
  f.config.refusal = 409;
  const { call } = await f.connect();
  const { run_id } = (await call("run_job", job(), true)).data;
  f.config.traceInstance = crypto.randomUUID();
  assert.equal((await call("inspect_trace", { run_id }, true)).data.error, "trace_mismatch");
  assert.equal((await call("robot_status")).data.pending_run_id, run_id);
  assert.deepEqual((await call("observe_robot")).data.blockers, ["observation_superseded_or_job_pending"]);
  f.config.traceInstance = f.config.instance;
  assert.equal((await call("inspect_trace", { run_id })).data.outcome, "refused");
  assert.equal((await call("robot_status")).data.pending_run_id, null);
});

test("only a matching conclusive durable trace can reconcile an expired live run", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  f.config.wait = "fail";
  const { run_id } = (await call("run_job", job(), true)).data;
  f.config.expired = true;
  await call("inspect_run", { run_id }, true);
  f.run().phase = { state: "stopped", failure: { stage: "admission_unknown", step: 0, detail: "unknown" } };
  assert.equal((await call("inspect_trace", { run_id })).data.resolved, false);
  f.run().phase = { state: "canceled", step: 0 };
  for (const key of ["traceArm", "traceRunId", "traceInstance"] as const) {
    f.config[key] = crypto.randomUUID();
    await call("inspect_trace", { run_id }, true);
    assert.equal((await call("robot_status")).data.pending_run_id, run_id);
    f.config[key] = "";
  }
  const trace = await call("inspect_trace", { run_id });
  assert.equal(trace.data.outcome, "canceled");
  assert.equal(trace.data.resolved, true);
  assert.equal((await call("robot_status")).data.pending_run_id, null);
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
});

test("legacy pending entries remain protected after journal upgrade", async t => {
  const f = await fixture(t);
  const db = new DatabaseSync(join(f.env.RUA_STATE_DIR, "runs.sqlite"));
  db.exec("CREATE TABLE runs(target TEXT, run_id TEXT PRIMARY KEY, request_id TEXT, instance TEXT, pending INTEGER)");
  const run_id = crypto.randomUUID();
  db.prepare("INSERT INTO runs VALUES (?,?,?,?,1)").run(
    JSON.stringify([f.env.RUA_API_URL, "main", "arm"]), run_id, "old", f.config.instance);
  db.close();
  const { call } = await f.connect();
  assert.equal((await call("robot_status")).data.pending_run_id, run_id);
  await call("stop");
  assert.equal((await call("robot_status")).data.pending_run_id, run_id);
  assert.deepEqual((await call("observe_robot")).data.blockers, ["observation_superseded_or_job_pending"]);
});

test("the dispatch gate rejects unrelated origins, Request objects and unknown job encodings", async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let sent = 0;
  globalThis.fetch = async () => { sent++; return new Response(); };
  const config = configuration({ RUA_INSTANCE_ID: "pinned" });
  const permit = restrictTransport(config);
  permit("op", () => true);
  const url = config.origin + "/job-runs";
  const body = JSON.stringify({ request_id: "op", server_instance_id: "pinned" });
  await assert.rejects(fetch(new Request(url, { method: "POST", body })));
  await assert.rejects(fetch(url, { method: "POST", body: new Blob([body]) }));
  await assert.rejects(fetch("http://127.0.0.1:1/job-runs", { method: "POST", body }));
  await assert.rejects(fetch(url, { method: "POST", body: "{}" }));
  assert.equal(sent, 0);
  await fetch(url, { method: "POST", body });
  await assert.rejects(fetch(url, { method: "POST", body }));
  assert.equal(sent, 1);
});

test("a contended dispatch claim blocks the POST and clears the unsent reservation", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
  f.config.instancesUntilPause = 2;
  f.config.live = false;
  f.config.arm.sampled_unix_nano = String(BigInt(Date.now() - 1000) * 1_000_000n);
  const start = call("run_job", job(), true);
  await Promise.race([f.paused, start.then(() => assert.fail("expected SDK read"))]);
  const db = new DatabaseSync(join(f.env.RUA_STATE_DIR, "runs.sqlite"));
  try {
    db.exec("BEGIN IMMEDIATE");
    f.resume();
    await new Promise(resolve => setTimeout(resolve, 700));
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  assert.equal((await start).data.error, "job_not_submitted");
  assert(!f.requests.includes("/job-runs"));
  f.config.live = true;
  assert.equal((await call("robot_status")).data.pending_run_id, null);
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
});

test("peer stop invalidates observations even before a preflight reserves its run", async t => {
  const f = await fixture(t);
  const first = await f.connect();
  const peer = await f.connect();
  assert.deepEqual((await first.call("observe_robot")).data.blockers, []);
  f.config.instancesUntilPause = 1;
  const start = first.call("run_job", job(), true);
  await Promise.race([f.paused, start.then(() => assert.fail("expected preflight"))]);
  assert.equal((await peer.call("robot_status")).data.pending_run_id, null);
  assert.equal((await peer.call("stop")).data.status, "requested");
  f.resume();
  assert.equal((await start).data.error, "stale_observation");
  assert(!f.requests.includes("/job-runs"));
  assert.deepEqual((await first.call("observe_robot")).data.blockers, []);
});

for (const action of ["stop", "cancel_run"]) {
  test(action + " reaches RUA during a journal writer lock", async t => {
    const f = await fixture(t);
    const { call } = await f.connect();
    assert.deepEqual((await call("observe_robot")).data.blockers, []);
    f.config.wait = "fail";
    const { run_id } = (await call("run_job", job(), true)).data;
    const db = new DatabaseSync(join(f.env.RUA_STATE_DIR, "runs.sqlite"));
    try {
      db.exec("BEGIN IMMEDIATE");
      const command = call(action, action === "stop" ? {} : { run_id });
      const timeout = AbortSignal.timeout(1400);
      assert.equal((await command).data.status, "requested");
      assert(!timeout.aborted);
      assert(f.requests.includes(action === "stop" ? "/commands" : "/job-runs/" + run_id + "/cancel"));
    } finally { db.close(); }
    assert.equal((await call("robot_status")).data.pending_run_id, run_id);
  });
}

test("an unsent reservation recovers after a prolonged journal writer lock", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
  f.config.instancesUntilPause = 2;
  const start = call("run_job", job(), true);
  await Promise.race([f.paused, start.then(() => assert.fail("expected SDK read"))]);
  const db = new DatabaseSync(join(f.env.RUA_STATE_DIR, "runs.sqlite"));
  try {
    db.exec("BEGIN IMMEDIATE");
    f.resume();
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal((await call("stop")).data.status, "requested");
    await new Promise(resolve => setTimeout(resolve, 2300));
  } finally { db.close(); }
  assert.equal((await start).data.error, "job_not_submitted");
  assert(!f.requests.includes("/job-runs"));
  assert.equal((await call("robot_status")).data.pending_run_id, null);
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
});

test("peer stop during observation invalidates the observation", async t => {
  const f = await fixture(t);
  const first = await f.connect();
  const peer = await f.connect();
  f.config.instancesUntilPause = 1;
  const pending = first.call("observe_robot");
  await Promise.race([f.paused, pending.then(() => assert.fail("expected in-flight observation"))]);
  assert.equal((await peer.call("stop")).data.status, "requested");
  f.resume();
  assert.deepEqual((await pending).data.blockers, ["observation_superseded_or_job_pending"]);
  assert.deepEqual((await first.call("observe_robot")).data.blockers, []);
});

function blockMarker(root: string) {
  const marker = readdirSync(root).find(name => name.endsWith(".token"));
  assert(marker);
  renameSync(join(root, marker), join(root, "backup"));
  mkdirSync(join(root, marker));
}

test("stop reports degraded peer protection and still reaches RUA on marker failure", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  await call("stop");
  blockMarker(f.env.RUA_STATE_DIR);
  const { data } = await call("stop");
  assert.equal(data.status, "requested");
  assert.equal(data.warning, "peer_invalidation_failed");
  assert.equal(f.requests.filter(path => path === "/commands").length, 2);
});

test("exclusive journal lock blocks cancellation safely and leaves verified stop available", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
  f.config.wait = "fail";
  const { run_id } = (await call("run_job", job(), true)).data;
  const db = new DatabaseSync(join(f.env.RUA_STATE_DIR, "runs.sqlite"));
  try {
    db.exec("BEGIN EXCLUSIVE");
    const blocked = await call("cancel_run", { run_id }, true);
    assert.deepEqual(blocked.data, { error: "journal_unavailable", tool: "cancel_run", run_id });
    assert.doesNotMatch(JSON.stringify(blocked.content), /database|sqlite|locked/i);
    assert(!f.requests.some(path => path.endsWith("/cancel")));
    assert.equal((await call("stop")).data.status, "requested");
    assert(f.requests.includes("/commands"));
    f.config.redirect = true;
    const failed = await call("robot_status", {}, true);
    assert.equal(failed.data.error, "rua_request_failed");
    assert(!("pending_run_id" in failed.data));
    f.config.redirect = false;
  } finally { db.close(); }
  assert.equal((await call("robot_status")).data.pending_run_id, run_id);
  assert.equal((await call("cancel_run", { run_id })).data.status, "requested");
  assert.equal(f.requests.filter(path => path.endsWith("/cancel")).length, 1);
});

for (const tool of ["stop", "cancel_run"]) {
  for (const locked of [false, true]) {
    test(tool + " preserves peer warning on lost reply with journal " + (locked ? "locked" : "available"), async t => {
      const f = await fixture(t);
      const { call } = await f.connect();
      await call("stop");
      assert.deepEqual((await call("observe_robot")).data.blockers, []);
      f.config.wait = "fail";
      const { run_id } = (await call("run_job", job(), true)).data;
      blockMarker(f.env.RUA_STATE_DIR);
      const db = new DatabaseSync(join(f.env.RUA_STATE_DIR, "runs.sqlite"));
      const args = tool === "cancel_run" ? { run_id } : {};
      const path = tool === "cancel_run" ? "/job-runs/" + run_id + "/cancel" : "/commands";
      const before = f.requests.length;
      try {
        f.config.dropControl = () => { if (locked) db.exec("BEGIN EXCLUSIVE"); };
        const { data, content } = await call(tool, args, true);
        assert.deepEqual(data, {
          error: "rua_request_failed", tool, ...args, warning: "peer_invalidation_failed",
          ...(locked ? { warnings: ["peer_invalidation_failed", "journal_unavailable"] } : { pending_run_id: run_id }),
        });
        assert.deepEqual(content, [{ type: "text", text: JSON.stringify(data) }]);
      } finally { db.close(); }
      assert.equal(f.requests.slice(before).filter(p => p === path).length, 1);
      assert.equal((await call("robot_status")).data.pending_run_id, run_id);
    });
  }
}

test("cancel_run preserves peer warning when withdrawing an unsent job times out", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  await call("stop");
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
  f.config.instancesUntilPause = 2;
  const start = call("run_job", job(), true);
  await Promise.race([f.paused, start.then(() => assert.fail("expected SDK read"))]);
  const run_id = (await call("robot_status")).data.pending_run_id;
  assert(run_id);
  blockMarker(f.env.RUA_STATE_DIR);
  const db = new DatabaseSync(join(f.env.RUA_STATE_DIR, "runs.sqlite"));
  try {
    db.exec("BEGIN IMMEDIATE");
    const { data } = await call("cancel_run", { run_id }, true);
    assert.deepEqual(data, { error: "journal_unavailable", tool: "cancel_run", run_id, warning: "peer_invalidation_failed" });
  } finally {
    db.close();
    f.resume();
  }
  assert.equal((await start).data.error, "job_not_submitted");
  assert(!f.requests.includes("/job-runs"));
  assert(!f.requests.some(path => path.endsWith("/cancel")));
});
