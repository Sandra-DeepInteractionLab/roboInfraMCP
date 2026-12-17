import assert from "node:assert/strict";
import test from "node:test";
import { robotStateSchema } from "hebbian-rua";
import { hasJointFeedback, validJpeg } from "../src/evidence.ts";
import { fixture } from "./fixture.ts";

test("helper readiness requires five named, finite joint readings", async t => {
  const f = await fixture(t);
  const { call } = await f.connect();
  const initial = (await call("observe_robot")).data;
  const state = robotStateSchema.parse(initial.data);
  for (const value of [NaN, Infinity, -Infinity]) {
    assert(!hasJointFeedback(state, { ...state.arms[0], measured_joints: [0, 0, 0, 0, value] }));
  }
  for (const [names, count] of [
    [state.joint_names, 1], [["a"], 1], [state.joint_names, 6],
    [["a", "b", "c", "d"], 5], [["a", "a", "c", "d", "e"], 5], [["a", "b", " ", "d", "e"], 5],
  ] as const) {
    f.config.jointNames = [...names];
    f.config.arm.measured_joints = Array(count).fill(0);
    const status = (await call("robot_status")).data;
    assert.equal(status.ready, false);
    assert(Array.isArray(status.blockers) && status.blockers.includes("feedback_unavailable_or_stale"));
  }
});

test("the telemetry decoder rejects corrupt JPEGs", async t => {
  const f = await fixture(t);
  const valid = f.config.jpeg;
  const image = Buffer.from(valid, "base64");
  const scan = image.indexOf(Buffer.from([0xff, 0xda])) + 2;
  const emptyScan = Buffer.concat([image.subarray(0, scan + image.readUInt16BE(scan)), image.subarray(-2)]);
  for (const jpeg of [
    "????", valid + "!!!!", Buffer.from("text").toString("base64"), "/9j/2Q==",
    image.subarray(0, -1).toString("base64"), emptyScan.toString("base64"),
  ]) {
    assert(!await validJpeg(jpeg));
  }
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
