"""Run the pinned single-arm RUA and MuJoCo fixture locally, without enabling it."""

import argparse
import os
import shutil
import signal
import socket
import subprocess
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path

LOCAL = Path(__file__).resolve().parents[1] / ".local"
RUA = LOCAL / "rua"
REVISION = "16dd7f9dc4c574a74e7415308f77d19ddf89d397"
FIXTURE = RUA / "examples/mujoco_sim"
SERVER = RUA / "target/debug/hebbian-rua-server"
PYTHON = FIXTURE / ".venv/bin/python"
HOST = "127.0.0.1"
API, MEDIA = 18792, 18781


def preflight():
    git = ["git", "-C", str(RUA)]
    head = subprocess.check_output([*git, "rev-parse", "HEAD"], text=True).strip()
    if head != REVISION or subprocess.call([
        *git, "diff", "--quiet", REVISION, "--", "examples/mujoco_sim", "robots/so101/profiles"
    ]):
        raise SystemExit(f"Expected the stock MuJoCo fixture and profiles at {REVISION}")
    # The server looks for .env in its working directory and all ancestors.
    for directory in (RUA, *RUA.parents):
        if (directory / ".env").exists():
            raise SystemExit(f"Refusing to load configuration from {directory / '.env'}")
    for program in (SERVER, SERVER.with_name("hebbian-rua-media"), PYTHON):
        if not os.access(program, os.X_OK):
            raise SystemExit(f"Missing executable: {program}")
    for port in (API, MEDIA):
        with socket.socket() as probe:
            try:
                # A previous local run can leave sockets in TIME_WAIT.
                # Never use SO_REUSEPORT or join another listening process.
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                probe.bind((HOST, port))
                probe.listen(1)
            except OSError as error:
                raise SystemExit(f"Cannot reserve {HOST}:{port}: {error}") from error


def plant_command(work, empty_scene):
    fixture = FIXTURE
    if not empty_scene:
        # The pinned settings module resolves environment.xml beside itself.
        # Give only the plant a disposable copy, leaving upstream untouched.
        fixture = work / "scene"
        fixture.mkdir()
        for name in ("run.py", "settings.py"):
            shutil.copyfile(FIXTURE / name, fixture / name)
        scene = ET.parse(FIXTURE / "environment.xml")
        world = scene.find("worldbody")
        if world is None:
            raise SystemExit("Missing worldbody in MuJoCo fixture")
        block = ET.SubElement(world, "body", name="red_block", pos="0.220 0.0 0.01255")
        ET.SubElement(block, "freejoint", name="red_free")
        ET.SubElement(block, "geom", type="box", size="0.0125 0.0125 0.0125",
                      mass="0.012", friction="1.15 0.005 0.0001",
                      rgba="0.95 0.02 0.015 1", condim="4")
        scene.write(fixture / "environment.xml")
    return [PYTHON, "-B", fixture / "run.py", "--socket-directory", work]


def launch(work, empty_scene=False):
    plant = plant_command(work, empty_scene)
    env = {
        "PATH": os.defpath, "HOME": str(work),
        "RUA_WORKSPACE_DATABASE": str(LOCAL / "workspaces.sqlite3"),
    }
    command = [
        SERVER, "serve", "--local-only-no-remote-cameras",
        "--config", "examples/mujoco_sim/server.json", "--work-directory", work,
        "--http-address", f"{HOST}:{API}", "--media-address", f"{HOST}:{MEDIA}",
        "--simulator-connect-seconds", "180", "--recordings-directory", LOCAL / "history",
        "--trace-directory", LOCAL / "traces",
    ]
    children = []
    try:
        server = subprocess.Popen(command, cwd=RUA, env=env, start_new_session=True)
        children.append(server)
        deadline = time.monotonic() + 180
        while True:
            for child in children:
                if child.poll() is not None:
                    raise SystemExit(f"{child.args[0]} exited unexpectedly ({child.returncode})")
            if len(children) == 1:
                if time.monotonic() >= deadline:
                    raise SystemExit("Timed out waiting for the RUA simulator socket")
                if (work / "arm.plant.sock").is_socket() and (work / ".simulator-arms.json").is_file():
                    children.append(subprocess.Popen(
                        plant, cwd=FIXTURE, env={**env, "PYTHONPATH": str(FIXTURE)},
                        start_new_session=True,
                    ))
                    print("Starting MuJoCo. Press Ctrl-C to stop both processes.", flush=True)
            time.sleep(0.1)
    finally:
        # Let RUA stop its own controller and camera process while the plant is available.
        for child in children:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--empty-scene", action="store_true",
                        help="Use the stock scene without the red cube.")
    args = parser.parse_args()
    preflight()
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        # macOS temp directory names can exceed the Unix socket path limit.
        with tempfile.TemporaryDirectory(prefix="rua-sim.", dir="/tmp") as directory:
            launch(Path(directory), args.empty_scene)
    except KeyboardInterrupt:
        pass
