# roboInfraMCP

This local Model Context Protocol (MCP) server gives a client access to one operator-configured, self-hosted Hebbian RUA deployment. RUA and the robot controller handle motion planning and execution. The [acceptance record](docs/implementation-scope.md#acceptance-and-evidence) tracks the evidence for MuJoCo and physical SO-101 operation.

- [v0.1 changelog](CHANGELOG.md)
- [v0.1 implementation scope and acceptance checks](docs/implementation-scope.md)
- [Architecture and upstream RUA behavior](docs/architecture.md)
- [Primitive inventory](docs/primitives.md)
- [Proposed future changes](docs/proposed-future-change.md)

## Install and check the MCP server

Use Node.js 22.19.0 or later and npm. Offline checks and the MuJoCo smoke passed on Node.js 22.22.2 and 25.8.1. Install the locked dependencies and run the offline checks from this repository.
The install includes Sharp's native image decoder. A clean install loaded Sharp and libvips on Apple Silicon with Node.js 22.22.2.

```sh
npm ci
npm run check
npm test
```

## Start local RUA and MuJoCo on macOS

Install Git, Python 3.14, [uv](https://docs.astral.sh/uv/getting-started/installation/), [rustup](https://rustup.rs/), Xcode Command Line Tools, and Protobuf. See the pinned [RUA build prerequisites][build] for the media companion. The tested toolchain used Rust 1.100.1, protoc 37.0, Apple Clang, Python 3.14.5, MuJoCo 4.1.0, and the npm RUA SDK 0.2.3. MuJoCo needs access to a macOS graphics session for camera rendering.

From the MCP repository root, prepare the pinned RUA checkout and build its server and media companion. The generated files stay under `.local/`.

```sh
mkdir -p .local
git clone https://github.com/Hebbian-Robotics/rua.git .local/rua
git -C .local/rua switch --detach 16dd7f9dc4c574a74e7415308f77d19ddf89d397
(
  cd .local/rua
  PYTHONPATH=tooling python3.14 -c 'from pathlib import Path; from rua_dev.robot_assets import prepare_robot_assets; print(len(prepare_robot_assets(Path.cwd())))'
  CC=clang CXX=clang++ CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 \
    cargo build --locked -p hebbian-rua-server -p livekit-cameras
  cd examples/mujoco_sim
  uv sync --frozen --python 3.14
)
```

From the MCP repository root, start the [simulator launcher](scripts/sim-start.py) in a dedicated terminal. It checks the pinned stock fixture, refuses an occupied port or a `.env` file in the RUA checkout or its ancestors, and uses a short temporary socket directory. It runs RUA with local cameras on API port 18792 and media port 18781, then starts MuJoCo when the socket is ready. Logs appear in the terminal. Press Ctrl-C in that terminal to stop both processes.

```sh
python3 scripts/sim-start.py
```

The launcher starts a cube-free scene and leaves the arm disabled. It supports the calibrated startup pose until the plant receives its first powered target. Two default-scene startup checks settled the closed gripper's lowest collision surface about 50 mm above the floor. The current startup check covers enablement and settled clearance. The earlier motion smoke does not cover this configuration. [Startup evidence](docs/implementation-scope.md#simulator-startup-revision)

Add the 25 mm, 12 g red cube for camera experiments with:

```sh
python3 scripts/sim-start.py --with-cube
```

`--empty-scene` is an alias for the current cube-free default. The cube can be observed through camera images. The launcher does not expose its simulator coordinates or add a grasp or stacking interface.

## Connect an MCP client

Confirm that the endpoint belongs to the simulator server you launched with the pinned RUA configuration. Read its instance ID with `curl -fsS http://127.0.0.1:18792/instance`. Put the confirmed ID and absolute configuration path in the MCP client's environment, using this fixture setup. After a RUA restart, verify the launch configuration and instance ID again.

```sh
export RUA_API_URL='http://127.0.0.1:18792'
export RUA_DEPLOYMENT='simulator'
export RUA_CONTROLLER='main'
export RUA_ARM='arm'
export RUA_PROFILE='so101-mujoco'
export RUA_INSTANCE_ID='<confirmed ID from /instance>'
export RUA_SERVER_CONFIG="$PWD/.local/rua/examples/mujoco_sim/server.json"
export RUA_CAMERAS='sim_overview,sim_wrist'
```

Launch `node src/index.ts` from the MCP checkout as the client's stdio subprocess, or give the client the absolute path to `src/index.ts`. The client can call `robot_status`, `list_cameras`, and `observe_robot` before any motion. With two configured cameras, call `read_telemetry` with empty arguments to read arm feedback and both current JPEGs. Telemetry is pull-based and leaves the observed arm revision used by `run_job` alone. See the [telemetry contract](docs/architecture.md#read-only-telemetry). RUA's `/state` does not expose the deployment mode. The server pairs the operator's launch configuration with the pinned RUA instance and checks the configured controller and arm. See [runtime architecture](docs/architecture.md) for the remaining readiness checks.

Use the same state directory for MCP processes targeting the same arm. The default is `.local/mcp/`. If you set `RUA_STATE_DIR`, use the same absolute path across those processes so they can coordinate pending runs and interruptions.

### Run a job and read its result

Call `run_job` with `purpose` and `steps`. The call waits for RUA to finish. A resolved result needs no follow-up `inspect_run` call. While the call is pending, a client can still issue `stop` or request `cancel_run` using the pending ID from `robot_status`.

| Result | What to do |
| --- | --- |
| `resolved: true` | Read `outcome` and the step records in `run`. Earlier steps may have moved the arm even if a later step failed. Verify the requested physical result with fresh measurements. |
| `resolved: false`, `wait_failed` or `submission_unknown` | Keep the `run_id`. Use `inspect_run` or `inspect_trace` to establish what happened before issuing another command. A lost reply can leave the job running. |
| Client disconnected before receiving an ID | Reconnect with the same state directory and check `robot_status.pending_run_id`. Avoid resubmitting an uncertain job. |

See the [tool contracts](docs/architecture.md) and [execution wait test](docs/implementation-scope.md#verification).

### Recover a pending run

- If a write lock outlasts the five-second cleanup window, wait for contention to clear and use `robot_status` to get the pending ID. For a confirmed unsent reservation, call `cancel_run` with that ID. `not_submitted` confirms the reservation is cleared. For a dispatched or uncertain run, use `inspect_run` or `inspect_trace` and fresh feedback to confirm its disposition.
- An exclusive SQLite lock can also block reads. If cancellation cannot verify the pending run, it returns `journal_unavailable` and sends no cancellation request. The target-verified `stop` path remains available. Retry cancellation or inspection after the lock clears. An absent `pending_run_id` in an error response leaves pending status unknown.
- If an interruption reports `peer_invalidation_failed`, confirm the controller outcome and pause new submissions until the shared state directory is writable and peer processes have discarded their prior observations. The peer warning is retained if the controller reply is lost. When the journal is also unreadable, the `warnings` array includes both warnings and `pending_run_id` is omitted.

## Exercise the MuJoCo fixture

Download the Apple Silicon CLI archive `rua-macos-arm64.tar.gz` and its matching `.sha256` file from the [official RUA 0.2.3 release][cli]. Place them in `.local/`, verify the checksum, and extract the archive.

```sh
(
  cd .local
  shasum -a 256 -c rua-macos-arm64.tar.gz.sha256 &&
    tar -xzf rua-macos-arm64.tar.gz
)
```

**Historical simulator smoke.** The recorded smoke runs used the stock starting pose. To reproduce that baseline, use the tested launcher revision from the [smoke evidence](docs/implementation-scope.md#simulator-smoke-evidence). Confirm that port 18792 belongs to that server and that its `/instance` ID matches `RUA_INSTANCE_ID`. From the MCP checkout, enable the simulated arm outside MCP, then run the [motion smoke script](scripts/sim-smoke.ts) with the fixture environment above.

```sh
.local/bin/rua --server http://127.0.0.1:18792 enable arm
node scripts/sim-smoke.ts
```

To shut down the simulator, confirm the run has reached a terminal state and verify the same fixture instance. Disable the simulated arm with `.local/bin/rua --server http://127.0.0.1:18792 disable arm`. Close the MCP client and press Ctrl-C in the launcher terminal. The launcher stops both RUA and MuJoCo and removes the temporary socket directory. Local trace and workspace files stay under `.local/`.

## Configure a physical SO-101

Physical acceptance is pending. The intended path is an operator-supervised [local RUA SO-101 deployment][hardware] with `hardware` mode in the RUA launch configuration. Set `RUA_DEPLOYMENT=hardware`, use the absolute path of that same configuration in `RUA_SERVER_CONFIG`, and set `RUA_API_URL` to the confirmed loopback endpoint. Pin its confirmed `RUA_INSTANCE_ID`, reported `RUA_PROFILE`, configured `RUA_CONTROLLER` and `RUA_ARM`, and the required local camera names in `RUA_CAMERAS`.

Use the local snapshots configuration where camera evidence is required. The MCP path uses a self-hosted endpoint without cloud credentials. Hardware enablement remains an independent operator action. Physical capture timestamps, calibration, controller feedback, and the stop and cancellation paths still need verification on the actual deployment.

[build]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/install-from-source.md
[cli]: https://github.com/Hebbian-Robotics/rua/releases/tag/v0.2.3
[hardware]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/getting-started.md
