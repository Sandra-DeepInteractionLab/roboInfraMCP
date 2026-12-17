import assert from "node:assert/strict";
import test from "node:test";
import { createRobotTools, createRuaClient } from "hebbian-rua";
import { configuration } from "../src/config.ts";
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

test("stdio exposes SDK default tools and preserves native model output", async t => {
  const f = await fixture(t);
  f.config.live = false;
  f.config.arm.sampled_unix_nano = "1";
  const { call, client } = await f.connect({ RUA_STATE_DIR: "unused", RUA_INSTANCE_ID: "unused" });
  const connection = createRuaClient(f.env.RUA_API_URL);
  const sdk = createRobotTools({ connection, arm: "arm", cameras: ["wrist"] });

  assert.equal(client.getServerVersion()?.version, metadata.version);
  const catalog = (await client.listTools()).tools;
  assert.deepEqual(catalog.map(tool => tool.name).sort(), [
    "inspect_run", "inspect_trace", "list_cameras", "observe_robot", "preview_pose",
    "read_telemetry", "robot_status", "run_job", "stop",
  ]);
  const before = f.requests.length;
  assert.equal((await call("cancel_run", { run_id: crypto.randomUUID() }, true)).data.error, "invalid_tool_or_arguments");
  assert.equal(f.requests.length, before);
  for (const { name, description, parameters } of sdk.tools) {
    assert.deepEqual(catalog.find(tool => tool.name === name), { name, description, inputSchema: parameters });
  }
  async function compare(name: string, args: Record<string, unknown> = {}) {
    const [expected] = await sdk.execute([{ id: "direct", name, arguments: args }]);
    const { result } = await call(name, args, expected.isError);
    assert.equal(result.structuredContent, undefined);
    assert.deepEqual(result.content[0], { type: "text", text: expected.text });
    const images = Object.entries(expected.cameras ?? {});
    assert.deepEqual(result._meta?.cameraNames, Object.keys(expected.cameras ?? {}));
    assert.equal(result._meta?.halt, expected.halt);
    assert.equal(result._meta?.interrupted, expected.interrupted);
    assert.equal(result.content.length, images.length + 1);
    for (const [i, [label, bytes]] of images.entries()) {
      assert.deepEqual(result.content[i + 1], { type: "image", mimeType: "image/jpeg",
        data: Buffer.from(bytes).toString("base64"), _meta: { name: label } });
    }
    return result;
  }
  await compare("observe_robot");
  await compare("preview_pose", { poses: [{ pose: { position_mm: [180, 0, 160] } }] });
  await compare("run_job", { purpose: "invalid", steps: [{ gripper_opening: 2 }] });
  assert.equal(f.jobs.length, 0);
  await compare("stop");
  assert.equal(f.requests.filter(path => path.startsWith("/operations/")).length, 2);
  await compare("observe_robot", { source: "last_job_run" });
  const run = await compare("run_job", job());
  assert.equal(run.isError, false);
  assert.deepEqual(run._meta?.data, f.run());
  assert.equal(f.jobs.length, 2);
  for (const request of f.jobs) {
    assert.deepEqual(request.expected_revisions ?? {}, {});
    assert.deepEqual(request.required_cameras, ["wrist"]);
    assert.match(JSON.stringify(request.program), /1\.570796/);
  }
  assert(!f.requests.includes("/state"));
  assert.equal(f.requests.filter(path => path === "/v1/arms").length, 1);
  assert.equal(f.requests.filter(path => path === "/robot").length, 1);
  assert(!f.requests.includes("/cameras"));
  const history = await call("observe_robot", { source: "last_job_run" });
  assert.match(JSON.stringify(history.data.cameraNames), /Job run .*wrist/);
  assert.equal(history.content[1].type, "image");
  assert.equal(history.content[1].data, f.config.jpeg);
  assert.equal(f.requests.filter(path => path.endsWith("/images")).length, 2);
  sdk.close();
  connection.close();
});

test("native job remains pending across empty polls and allows concurrent stop", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  f.config.wait = "hold";
  f.config.emptyPolls = 1;
  const pending = call("run_job", job(), true);
  await Promise.race([f.waiting, pending.then(() => assert.fail("returned before completion"))]);
  assert.equal(f.requests.filter(path => path.endsWith("/completion")).length, 2);
  await call("stop");
  f.finish({ state: "canceled", step: 0 });
  const { data } = await pending;
  assert.deepEqual(data.data, f.run());
  assert.equal((data.jobOutcome as { kind: string }).kind, "canceled");
  assert.equal(f.jobs.length, 1);
});

test("SDK execution failure keeps native error text and interruption flag", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  f.config.wait = "fail";
  const { content, data } = await call("run_job", job(), true);
  assert.equal(data.interrupted, true);
  assert.match(JSON.stringify(content), /outcome may be unknown/);
  assert.equal(f.jobs.length, 1);
});

test("robot_status reads only the configured arm and returns its four fields", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  for (const fault of [null, "fault"]) {
    f.config.arm.fault = fault;
    const before = f.requests.length;
    assert.deepEqual((await call("robot_status")).data, { arm: "arm", mode: "holding", revision: 7, fault });
    assert.deepEqual(f.requests.slice(before), ["/v1/arms/arm/state"]);
  }
});

test("helpers inspect a running job only for the configured arm", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  f.config.arms.push("other");
  const other = await f.connect({ RUA_ARM: "other" });
  assert.deepEqual((await call("list_cameras")).data.cameras, [{ name: "wrist", available: true }]);
  f.config.wait = "hold";
  const pending = call("run_job", job(), true);
  await Promise.race([f.waiting, pending.then(() => assert.fail("returned before completion"))]);
  const run_id = f.run().id;
  for (const name of ["inspect_run", "inspect_trace"]) {
    assert.equal((await other.call(name, { run_id }, true)).data.error, "run_mismatch");
  }
  assert.deepEqual((await call("inspect_run", { run_id })).data, { run: f.run() });
  for (const key of ["traceArm", "traceRunId", "traceInstance"] as const) {
    f.config[key] = crypto.randomUUID();
    const result = await call("inspect_trace", { run_id }, true);
    assert.equal(result.data.error, key === "traceInstance" ? "trace_mismatch" : "run_mismatch");
    f.config[key] = "";
  }
  f.finish({ state: "canceled", step: 0 });
  await pending;
  assert.equal((await call("inspect_trace", { run_id })).data.outcome, "canceled");
});

test("trace without a run must describe the configured arm", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  f.config.refusal = 422;
  await call("run_job", job(), true);
  const run_id = f.run().id;
  f.config.arms.push("other");
  const other = await f.connect({ RUA_ARM: "other" });
  assert.equal((await other.call("inspect_trace", { run_id }, true)).data.error, "trace_mismatch");
  assert.equal((await call("inspect_trace", { run_id })).data.outcome, "refused");
});

test("inspect_trace requires measured authority stop evidence", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  await call("run_job", job());
  const run_id = f.run().id;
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
    const { data: inspected, content } = await call("inspect_trace", { run_id });
    assert.deepEqual(Object.keys(inspected), ["run_id", "trace", "units", "outcome", "resolved"]);
    assert.deepEqual(content, [{ type: "text", text: JSON.stringify(inspected) }]);
    assert.equal(inspected.outcome, "uncertain");
    assert.equal(inspected.resolved, false);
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
  assert.equal((await replacement.call("inspect_trace", { run_id }, true)).data.error, "trace_mismatch");
  f.config.instance = original;
  const { data: inspected, content } = await call("inspect_trace", { run_id });
  assert.deepEqual(Object.keys(inspected), ["run_id", "trace", "units", "sdk_outcome", "outcome", "resolved", "reconciliation"]);
  assert.deepEqual(content, [{ type: "text", text: JSON.stringify(inspected) }]);
  assert.equal(inspected.outcome, "stopped");
  assert.equal(inspected.sdk_outcome, "uncertain");
  assert.equal(inspected.resolved, true);
  assert.match(JSON.stringify(inspected.reconciliation), /issued/);
  const before = f.requests.length;
  const raw = await call("inspect_run", { run_id });
  assert.deepEqual(raw.data, { run });
  assert.deepEqual(raw.content, [{ type: "text", text: JSON.stringify(raw.data) }]);
  assert.deepEqual(f.requests.slice(before), ["/job-runs/" + run_id]);
  assert.equal(f.jobs.length, 1);
});
