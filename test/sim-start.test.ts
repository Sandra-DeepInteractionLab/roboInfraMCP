import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import test from "node:test";

test("startup support ends permanently on first power delivery, with an optional fresh cube", () => {
  // Real launcher and import order, fake clock and powered-target queue.
  // No RUA install, graphics session, hardware or network access is needed.
  const output = execFileSync("python3", ["-B", "-c", String.raw`
import runpy
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

launcher = runpy.run_path("scripts/sim-start.py")
command = launcher["plant_command"]
run = """
from math import degrees
from types import SimpleNamespace
from scene import environment
from sim_plant import serve_plants

def build_scene(configs, settings):
    angles = configs["arm"].simulation_model.initial_joint_positions_radians
    assert [round(degrees(x), 6) for x in angles] == [0, -40.275, 46.9573, 59.8332, -90]
    return [], None

def main():
    configs = {"arm": SimpleNamespace(simulation_model=SimpleNamespace())}
    settings = None
    model, data = build_scene(configs, settings)
    serve_plants(model, data)
    assert model == ["forward"] * 4 + ["step"] * 3, model
    print(environment.read_text())
main()
"""
plant = """
from types import SimpleNamespace
from contextlib import ExitStack

mujoco = SimpleNamespace(mj_forward=lambda m, d: m.append("forward"), mj_step=lambda m, d: m.append("step"))

def _deliver(data, connection, now):
    if connection.pending and connection.pending[0] <= now:
        connection.pending.pop(0)

def serve_plants(model, data):
    with ExitStack():
        connections = [SimpleNamespace(pending=[])]
        simulated_seconds = 0.0
        for tick in range(7):
            if tick in (1, 3):
                connections[0].pending.append(tick + 1)
            if tick in (2, 5):
                connections[0].pending.clear()
            for _ in range(1):
                for _ in range(1):
                    for connection in connections:
                        _deliver(data, connection, simulated_seconds)
                    mujoco.mj_step(model, data)
                    simulated_seconds += 1
"""
with tempfile.TemporaryDirectory() as root:
    fixture = Path(root) / "fixture"
    fixture.mkdir()
    command.__globals__.update(FIXTURE=fixture, PYTHON=Path(sys.executable))
    (fixture / "run.py").write_text(run)
    (fixture / "sim_plant.py").write_text(plant)
    (fixture / "scene.py").write_text("from settings import environment")
    (fixture / "settings.py").write_text("from pathlib import Path\nenvironment = Path(__file__).with_name('environment.xml')")
    stock = '<mujoco><worldbody><geom name="floor"/></worldbody></mujoco>'
    (fixture / "environment.xml").write_text(stock)
    for index, flags in enumerate([[], ["--empty-scene"], ["--with-cube"], ["--with-cube"], []]):
        work = Path(root) / str(index)
        work.mkdir()
        sys.argv = ["sim-start.py", *flags]
        argv = command(work, launcher["options"]().with_cube)
        assert argv[-2:] == ["--socket-directory", work]
        rendered = subprocess.check_output(argv, cwd=fixture, env={"PYTHONPATH": str(fixture)}, text=True).strip()
        if "--with-cube" not in flags:
            assert rendered == stock
            continue
        world = ET.fromstring(rendered).find("worldbody")
        assert world.find("geom").get("name") == "floor"
        block, = world.findall("body")
        assert block.attrib == {"name": "red_block", "pos": "0.220 0.0 0.01255"}
        assert block.find("freejoint").get("name") == "red_free"
        assert block.find("geom").attrib == {
            "type": "box", "size": "0.0125 0.0125 0.0125", "mass": "0.012",
            "friction": "1.15 0.005 0.0001", "rgba": "0.95 0.02 0.015 1", "condim": "4"
        }
        (work / "scene" / "environment.xml").write_text("discard this scene")
    assert (fixture / "environment.xml").read_text() == stock
    assert (fixture / "run.py").read_text() == run
    assert (fixture / "sim_plant.py").read_text() == plant
    assert not list(Path(root).rglob("__pycache__"))
    for i, drift in enumerate([plant.replace("mj_step(model, data)", "advance(model, data)"), plant + plant]):
        (fixture / "sim_plant.py").write_text(drift)
        work = Path(root) / ("drift" + str(i))
        work.mkdir()
        try:
            command(work)
        except SystemExit as error:
            assert "Unexpected MuJoCo fixture source" in str(error)
        else:
            raise AssertionError("Unexpected fixture source was accepted")
print("ok")
`], { encoding: "utf8" });
  assert.equal(output.trim(), "ok");
  const conflict = spawnSync("python3", ["-B", "scripts/sim-start.py", "--with-cube", "--empty-scene"], { encoding: "utf8" });
  assert.equal(conflict.status, 2);
  assert.match(conflict.stderr, /not allowed/);
});
