import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { promisify } from "node:util";
import { createRobotTools, createRuaClient } from "hebbian-rua";
import { configuration } from "../src/config.ts";
import { fixture } from "./fixture.ts";

test("invalid selections and unreachable inventory exit before publishing tools", async t => {
  for (const env of [{ RUA_ARM: " " }, { RUA_ARM: "arm,other" }, { RUA_ARMS: "arm, arm" },
    { RUA_ARMS: "arm," }, { RUA_ARM: "arm", RUA_ARMS: "other" }]) {
    assert.throws(() => configuration(env), /RUA_ARM/);
  }
  const f = await fixture(t);
  async function fails(pattern: RegExp, changes: NodeJS.ProcessEnv = {}) {
    const env = { ...f.env, RUA_ARM: undefined, ...changes };
    await assert.rejects(promisify(execFile)(process.execPath, ["src/index.ts"], { env, timeout: 10000 }),
      (error: { code: number, stdout: string, stderr: string }) => {
        assert.equal(error.code, 1);
        assert.equal(error.stdout, "");
        assert.match(error.stderr, pattern);
        return true;
      });
  }
  f.config.arms = [];
  await fails(/no arms/);
  f.config.arms = ["left", "right"];
  await fails(/Multiple RUA arms.*left, right/);
  await fails(/Unknown arm selection/, { RUA_ARMS: "right,missing" });
  await fails(/Cannot read RUA inventory/, { RUA_API_URL: "http://127.0.0.1:1" });
  assert(f.requests.every(path => path === "/v1/arms" || path === "/robot"));
});

test("a sole disabled arm needs no live state for discovery and discovered views are optional", async t => {
  const f = await fixture(t);
  f.config.arm.mode = "disabled";
  f.config.overview = true;
  const { call, client } = await f.connect({
    RUA_ARM: undefined, RUA_CAMERAS: undefined, RUA_CONTROLLER: undefined, RUA_PROFILE: undefined,
  });
  assert.equal((await client.listTools()).tools.length, 9);
  assert.deepEqual(f.requests.slice().sort(), ["/robot", "/v1/arms"]);
  assert.equal((await call("robot_status")).data.mode, "disabled");
  const { data } = await call("read_telemetry");
  assert.equal((data.status as { controller: string }).controller, "main");
  assert.deepEqual(f.observations[0], { arms: ["arm"], required_cameras: ["wrist", "overview"], optional_cameras: [] });
  f.config.arm.mode = "holding";
  await call("observe_robot");
  assert.deepEqual(f.observations[1], { arms: [], required_cameras: [], optional_cameras: ["wrist", "overview"] });
  await call("run_job", { purpose: "test", steps: [{ gripper_opening: 0.5 }] });
  assert.deepEqual(f.jobs[0].required_cameras ?? [], []);
});

test("explicit single and named selections on the same inventory match SDK tools and job routing", async t => {
  const f = await fixture(t);
  f.config.arms = ["other", "arm", "outside"];
  const connection = createRuaClient(f.env.RUA_API_URL);
  t.after(() => connection.close());
  const single = await f.connect();
  const named = await f.connect({ RUA_ARM: undefined, RUA_ARMS: "arm, other" });
  const arms = ["arm", "other"];
  for (const session of [single, named]) {
    const sdk = createRobotTools({ connection, arm: "arm", cameras: ["wrist"],
      jobScope: session === named ? { kind: "named", arms } : undefined });
    t.after(() => sdk.close());
    const catalog = (await session.client.listTools()).tools;
    for (const { name, description, parameters } of sdk.tools) {
      assert.deepEqual(catalog.find(tool => tool.name === name), { name, description, inputSchema: parameters });
    }
    assert.equal((await session.call("robot_status")).data.arm, "arm");
    await session.call("observe_robot");
    assert.deepEqual(f.observations.at(-1), {
      arms: session === named ? arms : [], required_cameras: ["wrist"], optional_cameras: [],
    });
    const action = { gripper_opening: 0.5 };
    const steps = session === named ? [{ arms: { arm: action } }, { arms: { other: action } }] : [action];
    const args = { purpose: "test", steps };
    const [expected] = await sdk.execute([{ id: "direct", name: "run_job", arguments: args }]);
    const actual = await session.call("run_job", args);
    assert.equal(expected.isError, false);
    assert.deepEqual(actual.content[0], { type: "text", text: expected.text });
    assert.deepEqual(f.jobs.at(-1)?.program, f.jobs.at(-2)?.program);
    assert.deepEqual(f.run().arms, session === named ? arms : ["arm"]);
    const run_id = f.run().id;
    assert.deepEqual((await named.call("inspect_run", { run_id })).data, { run: f.run() });
    assert.equal((await named.call("inspect_trace", { run_id })).data.outcome, "completed");
    if (session === named) {
      assert.equal((await single.call("inspect_run", { run_id }, true)).data.error, "run_mismatch");
      const invalid = { purpose: "test", steps: [{ arms: { outside: action } }] };
      const [error] = await sdk.execute([{ id: "error", name: "run_job", arguments: invalid }]);
      assert.deepEqual((await named.call("run_job", invalid, true)).content[0], { type: "text", text: error.text });
    }
  }
  assert.equal(f.jobs.length, 4);
  assert.equal(f.requests.filter(path => path === "/robot").length, 2);
});
