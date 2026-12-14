import assert from "node:assert/strict";
import test from "node:test";
import { robotStateSchema } from "hebbian-rua";
import { hasJointFeedback, validJpeg } from "../src/evidence.ts";
import { fixture } from "./fixture.ts";

const job = (observation_id: unknown) => ({
  observation_id, purpose: "evidence check", steps: [{ gripper_opening: 0.5 }],
});

test("SO-101 motion requires five named, finite joint readings at capture and again at dispatch", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  const initial = (await call("observe_robot")).data;
  assert(initial.observation_id);
  const state = robotStateSchema.parse(initial.state);
  for (const value of [NaN, Infinity, -Infinity]) {
    assert(!hasJointFeedback(state, { ...state.arms[0], measured_joints: [0, 0, 0, 0, value] }));
  }
  f.config.arm.measured_joints = [0];
  const denied = await call("run_job", job(initial.observation_id), true);
  assert.equal(denied.data.error, "motion_blocked");
  for (const [names, count] of [
    [state.joint_names, 1], [["a"], 1], [state.joint_names, 6],
    [["a", "b", "c", "d"], 5], [["a", "a", "c", "d", "e"], 5], [["a", "b", " ", "d", "e"], 5],
  ] as const) {
    f.config.jointNames = [...names];
    f.config.arm.measured_joints = Array(count).fill(0);
    const status = (await call("robot_status")).data;
    assert.equal(status.ready, false);
    const snapshot = (await call("observe_robot")).data;
    assert.equal(snapshot.observation_id, null);
    for (const data of [status, snapshot]) {
      assert(Array.isArray(data.blockers) && data.blockers.includes("feedback_unavailable_or_stale"));
    }
  }
  assert.equal(f.jobs.length, 0);
});

test("corrupt JPEGs invalidate current evidence and never appear as current or historical images", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  const valid = f.config.jpeg;
  const image = Buffer.from(valid, "base64");
  const scan = image.indexOf(Buffer.from([0xff, 0xda])) + 2;
  const emptyScan = Buffer.concat([image.subarray(0, scan + image.readUInt16BE(scan)), image.subarray(-2)]);
  const initial = (await call("observe_robot")).data;
  assert(initial.observation_id);
  for (const jpeg of [
    "????", valid + "!!!!", Buffer.from("text").toString("base64"), "/9j/2Q==",
    image.subarray(0, -1).toString("base64"), emptyScan.toString("base64"),
  ]) {
    f.config.jpeg = jpeg;
    const result = await call("observe_robot", {}, true);
    assert.equal(result.data.error, "invalid_camera_image");
    assert(!result.data.observation_id);
    assert(!result.content.some(item => item.type === "image"));
  }
  await call("run_job", job(initial.observation_id), true);
  assert.equal(f.jobs.length, 0);

  f.config.jpeg = valid;
  await call("run_job", job((await call("observe_robot")).data.observation_id));
  f.config.jpeg = Buffer.from("private camera payload").toString("base64");
  const history = await call("observe_robot", { source: "last_job_run" }, true);
  assert.equal(history.data.error, "invalid_camera_image");
  assert(!history.content.some(item => item.type === "image"));
  assert(!JSON.stringify(history).includes(f.config.jpeg));
});

test("frame verification rejects oversized input and corrupt JPEG structures", async t => {
  const { config } = await fixture(t);
  assert(await validJpeg(config.jpeg));
  assert(!await validJpeg("A".repeat(12 * 1024 * 1024)));
  const jpeg = Buffer.from(config.jpeg, "base64");
  const frame = jpeg.indexOf(Buffer.from([0xff, 0xc0]));
  assert(frame > 0);
  jpeg.writeUInt16BE(65535, frame + 5);
  jpeg.writeUInt16BE(65535, frame + 7);
  assert(!await validJpeg(jpeg.toString("base64")));
});
