"""Run the pinned single-arm RUA and MuJoCo fixture locally, without enabling it."""

import os
import signal
import socket
import subprocess
import tempfile
import time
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


def launch(work):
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
                        [PYTHON, "run.py", "--socket-directory", work],
                        cwd=FIXTURE, env=env, start_new_session=True,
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
    preflight()
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        # macOS temp directory names can exceed the Unix socket path limit.
        with tempfile.TemporaryDirectory(prefix="rua-sim.", dir="/tmp") as directory:
            launch(Path(directory))
    except KeyboardInterrupt:
        pass
