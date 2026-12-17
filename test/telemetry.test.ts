import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fixture } from "./fixture.ts";

async function setup(t: TestContext, deployment = "simulator") {
  const f = await fixture(t, deployment);
  f.config.overview = true;
  f.config.arm.tool = {
    position: [0.18, 0, 0.16], quaternion: [0, 0, 0, 1], model_points: [[32, 42, 100]],
    orientation: { approach: [0, 0, -1], goal: null, jaw_yaw_radians: 0,
      jaw_yaw_reference: "world_x", radians_from_down: 0 },
  };
  return { ...f, ...await f.connect({ RUA_CAMERAS: "wrist,overview" }) };
}

test("combined feedback exposes only named physical evidence, even while disabled", async t => {
  const { call, client, config, requests } = await setup(t);
  const tool = (await client.listTools()).tools.find(t => t.name === "read_telemetry");
  assert.equal(tool?.annotations?.readOnlyHint, true);
  await call("read_telemetry", { source: "current" }, true);
  config.nullCapture = true;
  config.arm.mode = "disabled";
  config.arm.gripper_opening = 1.1;
  const { data, content } = await call("read_telemetry");
  assert.deepEqual(requests.filter(r => ["/observations", "/state", "/cameras"].includes(r)), ["/observations"]);
  assert.deepEqual(content.map(b => b.type), ["text", "image", "image"]);
  assert.equal(data.source, "telemetry");
  assert.equal(data.observation_id, undefined);
  assert.deepEqual(data.units, { angle: "rad", opening: "fraction", position: "m", pose_frame: "RUA world" });
  assert(Array.isArray(data.cameras));
  assert.deepEqual(data.cameras.map(c => [c.name, c.image_index, c.freshness_source]),
    [["wrist", 0, "simulator_retrieval"], ["overview", 1, "simulator_retrieval"]]);
  const sample = (data.state as { arms: Record<string, unknown>[] }).arms[0];
  assert.deepEqual(sample, {
    arm: "arm", mode: "disabled", revision: 7, sampled_unix_nano: sample.sampled_unix_nano,
    measured_joints: [0, 0, 0, 0, 0], last_command: null, gripper_opening: null, gripper_motor_temperature_c: null,
    tool: { position: [0.18, 0, 0.16], quaternion: [0, 0, 0, 1] },
  });
  assert.deepEqual(data.status, { arm: "arm", controller: "main", instance_id: config.instance, profile: config.profile,
    configured_deployment: "simulator", mode: "disabled", revision: 7, sampled_unix_nano: sample.sampled_unix_nano,
    last_command_id: null, pending_run_id: null, ready: false, blockers: ["arm_disabled"] });
  config.arm.tool!.model_points = [[999999, 999999, 999999]];
  config.arm.commanded_joints = [1, 2, 3, 4, 5];
  const second = await call("read_telemetry");
  const normalized = (value: unknown) => JSON.stringify(value, (key, v) =>
    ["sampled_unix_nano", "retrieved_between_unix_seconds"].includes(key) ? undefined : v);
  assert.equal(normalized(second.data), normalized(data));
  assert.deepEqual(second.content.slice(1), content.slice(1));
  assert(!JSON.stringify(second.content).includes("999999"));
});

test("successful and failed background reads leave the observed revision intact", async t => {
  const f = await setup(t);
  const { call, config } = f;
  assert.deepEqual((await call("observe_robot")).data.blockers, []);
  config.staleCamera = true;
  await call("read_telemetry", {}, true);
  config.staleCamera = false;
  const job = { purpose: "test", steps: [{ gripper_opening: 0.5 }] };
  config.instancesUntilPause = 1;
  const submitted = call("run_job", job);
  await f.paused;
  try {
    const { data } = await call("read_telemetry");
    assert.equal(data.observation_id, undefined);
    assert.equal((data.status as { ready: boolean }).ready, true);
  } finally { f.resume(); }
  const receipt = await submitted;
  assert.equal(receipt.data.status, "accepted");
  const { status } = (await call("read_telemetry")).data;
  assert.equal((status as { pending_run_id: string }).pending_run_id, receipt.data.run_id);
  await call("run_job", job, true);
  assert.equal(f.jobs.length, 1);
});

test("telemetry cannot silently advance a previously observed revision", async t => {
  const f = await setup(t);
  const { call, config } = f;
  const job = { purpose: "test", steps: [{ gripper_opening: 0.5 }] };
  await call("observe_robot");
  const first = await call("run_job", job);
  f.run().phase = { state: "completed" };
  await call("inspect_run", { run_id: first.data.run_id });
  // The fixture holds revision and last command fixed. Reuse remains valid
  // until the controller changes, even across separate resolved jobs.
  const second = await call("run_job", job);
  f.run().phase = { state: "completed" };
  await call("inspect_run", { run_id: second.data.run_id });
  config.arm.revision++;
  await call("read_telemetry");
  assert.equal((await call("run_job", job, true)).data.error, "stale_observation");
  assert.equal(f.jobs.length, 2);
  await call("observe_robot");
  await call("run_job", job);
  assert.deepEqual(f.jobs[2].expected_revisions, { arm: 8 });
});

test("stop completes during a paused telemetry read and invalidates the in-flight sample", async t => {
  const f = await setup(t);
  f.config.instancesUntilPause = 1;
  const pending = f.call("read_telemetry", {}, true);
  await f.paused;
  try {
    assert.equal((await f.call("stop")).data.status, "requested");
  } finally { f.resume(); }
  assert.equal((await pending).data.error, "telemetry_interrupted");
  assert.equal(f.jobs.length, 0);
});

test("unavailable, ambiguous or stale evidence returns no frames or raw failure details", async t => {
  const { call, config } = await setup(t, "hardware");
  const unavailable = async () => {
    const { data, content } = await call("read_telemetry", {}, true);
    assert.equal(content.length, 1);
    assert.deepEqual(Object.keys(data), ["error"]);
  };
  config.nullCapture = true;
  await unavailable();
  config.nullCapture = false;
  config.overview = false;
  await unavailable();
  config.overview = true;
  config.bounds = [5, 1];
  await unavailable();
  config.bounds = undefined;
  config.arm.tool!.quaternion = [0, 0, 0, 0];
  await unavailable();
  config.arm.tool = null;
  config.live = false;
  await unavailable();
  config.live = true;
  config.controller = "private-other";
  await unavailable();
  config.controller = "main";
  config.jpeg = "corrupt";
  await unavailable();
});
