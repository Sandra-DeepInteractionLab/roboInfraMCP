import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";

test("the launcher resets one free red cube per session and supports the stock scene", () => {
  // Exercise the real plant subprocess import order with a tiny stand-in fixture.
  // No RUA install, graphics session, hardware or network access is needed.
  const output = execFileSync("python3", ["-B", "-c", String.raw`
import runpy
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

command = runpy.run_path("scripts/sim-start.py")["plant_command"]
with tempfile.TemporaryDirectory() as root:
    fixture = Path(root) / "fixture"
    fixture.mkdir()
    command.__globals__.update(FIXTURE=fixture, PYTHON=Path(sys.executable))
    (fixture / "run.py").write_text("from scene import environment\nprint(environment.read_text())")
    (fixture / "scene.py").write_text("from settings import environment")
    (fixture / "settings.py").write_text("from pathlib import Path\nenvironment = Path(__file__).with_name('environment.xml')")
    stock = '<mujoco><worldbody><geom name="floor"/></worldbody></mujoco>'
    (fixture / "environment.xml").write_text(stock)
    for index, empty in enumerate([False, False, True]):
        work = Path(root) / str(index)
        work.mkdir()
        argv = command(work, empty)
        assert argv[-2:] == ["--socket-directory", work]
        rendered = subprocess.check_output(argv, cwd=fixture, env={"PYTHONPATH": str(fixture)}, text=True).strip()
        if empty:
            assert rendered == stock and not list(work.iterdir())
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
    assert not list(Path(root).rglob("__pycache__"))
print("ok")
`], { encoding: "utf8" });
  assert.equal(output.trim(), "ok");
});
