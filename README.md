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

For a sole arm, the four native tools can start with just `RUA_API_URL`. For example, run `RUA_API_URL=http://127.0.0.1:18792 node src/index.ts` as the client’s stdio subprocess. For a two-arm server, add `RUA_ARMS=left,right` to select both or `RUA_ARM=right` to target one. Native single-arm observations may still include both arms.

For the full simulator setup below, confirm that the endpoint belongs to the simulator server you launched with the pinned RUA configuration. Read its instance ID with `curl -fsS http://127.0.0.1:18792/instance`. The native session uses the endpoint and discovers available arms and cameras at startup. Set the confirmed instance ID and absolute configuration path for the target-aware checks in telemetry and trace inspection. After a RUA restart, verify the launch configuration and instance ID again.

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

Launch `node src/index.ts` from the MCP checkout as the client's stdio subprocess. The local RUA server must be reachable before startup. Restart MCP after changing the available arms or cameras.

- Omit `RUA_ARM` and `RUA_ARMS` to select the sole discovered arm, even when disabled. On a multi-arm deployment, select one arm with `RUA_ARM` or an ordered, comma-separated set with `RUA_ARMS`. Set only one of these variables. The first selection is the primary arm.
- Omit `RUA_CAMERAS` or leave it empty to let the SDK use discovered cameras as optional views. Set it to a comma-separated list to require those cameras for native tool calls. The telemetry helper still requires both views and exactly two selected cameras.
- `RUA_CONTROLLER` and `RUA_PROFILE` override discovered values for helper checks when set. The SDK uses the selected arm and camera configuration for tool execution.

The server exposes the native RUA SDK tools `observe_robot`, `preview_pose`, `run_job` and `stop`. The telemetry helper uses the configured profile, instance and controller to evaluate the target. `robot_status` reads the primary arm’s mode, revision and fault directly from RUA. With two selected cameras, `read_telemetry({})` returns primary-arm feedback and both JPEGs. See the [tool contracts](docs/architecture.md#mcp-tools-and-their-rua-operations) and [telemetry fields](docs/architecture.md#read-only-telemetry).

### Run a job and read its result

Call `run_job` with `purpose` and `steps`. For one selected arm, use the SDK’s single-arm schema. For several selected arms, use the native named schema with an `arms` map in each step. In named scope, pass the target `arm` to `preview_pose` or `stop`. The native tool waits for the RUA result. Read the SDK's returned text and any camera images. Verify the requested physical result with fresh measurements where needed. Earlier steps may have moved the arm even if a later step failed.

### Known limitation with simultaneous arm motion

In the two-arm MuJoCo scene, each lift passed its own pose preview. RUA rejected the combined step before either arm moved with `invalid_target` and “The grouped path changed during clearance preparation”. The direct RUA SDK returned the same error. MCP passes it through without retrying or splitting the job.

If the task allows sequential motion, place each arm’s lift in a separate step. That sequence completed in [the simulator checks](docs/implementation-scope.md#verification). RUA also requires a separate step for each jaw command. Tasks that require synchronized motion remain unverified.

### Stop a running job

**Keep an operator-initiated native `stop` call accessible while `run_job` waits.** Use a second MCP client that can act independently of the model loop. Call `stop` for the intended arm, await its result, and confirm the reported stopped state against fresh controller feedback before sending more motion. Ending a client connection can leave accepted work running. This server exposes the tool over stdio. An operator UI has yet to be built.

### Recover a pending run

Use `inspect_run` with a known RUA run ID to read the raw run record. Use `inspect_trace` if the durable trace is needed. Confirm what happened before sending more motion. The native tool surface does not publish an active run ID while the job is waiting.

## Exercise the MuJoCo fixture

Download the Apple Silicon CLI archive `rua-macos-arm64.tar.gz` and its matching `.sha256` file from the [official RUA 0.2.3 release][cli]. Place them in `.local/`, verify the checksum, and extract the archive.

```sh
(
  cd .local
  shasum -a 256 -c rua-macos-arm64.tar.gz.sha256 &&
    tar -xzf rua-macos-arm64.tar.gz
)
```

With the default cube-free launcher running, confirm that port 18792 belongs to the fixture and its `/instance` ID matches `RUA_INSTANCE_ID`. From the MCP checkout, enable the simulated arm outside MCP and run the [motion smoke script](scripts/sim-smoke.ts). The operator client discovers the sole arm from the URL alone. The script exercises native observation, preview, job execution and same-session camera history. It checks the inspection helpers and uses an independent MCP client to call native `stop` during an active job.

```sh
.local/bin/rua --server http://127.0.0.1:18792 enable arm
node scripts/sim-smoke.ts
```

To shut down the simulator, confirm the run has reached a terminal state and verify the same fixture instance. Disable the simulated arm with `.local/bin/rua --server http://127.0.0.1:18792 disable arm`. Close the MCP client and press Ctrl-C in the launcher terminal. The launcher stops both RUA and MuJoCo and removes the temporary socket directory. Local trace and workspace files stay under `.local/`.

## Configure a physical SO-101

Physical acceptance is pending. The intended path is an operator-supervised [local RUA SO-101 deployment][hardware] with `hardware` mode in the RUA launch configuration. Set `RUA_DEPLOYMENT=hardware`, use the absolute path of that same configuration in `RUA_SERVER_CONFIG`, and set `RUA_API_URL` to the confirmed loopback endpoint. Pin its confirmed `RUA_INSTANCE_ID`, reported `RUA_PROFILE`, configured `RUA_CONTROLLER` and `RUA_ARM`, and the required local camera names in `RUA_CAMERAS`.

Use the local snapshots configuration where camera evidence is required. The MCP path uses a self-hosted endpoint without cloud credentials. Hardware enablement remains an independent operator action. Physical capture timestamps, calibration, controller feedback, and the stop path still need verification on the actual deployment.

[build]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/install-from-source.md
[cli]: https://github.com/Hebbian-Robotics/rua/releases/tag/v0.2.3
[hardware]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/getting-started.md
