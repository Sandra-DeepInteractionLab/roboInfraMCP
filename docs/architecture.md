# v0.1 Architecture

[README](../README.md) · [Implementation scope](implementation-scope.md) · [Primitive inventory](primitives.md)

This checkout runs a local stdio MCP server. The [acceptance record](implementation-scope.md#acceptance-and-evidence) distinguishes scripted checks, the local MuJoCo deployment, and physical hardware. The dependency is the RUA TypeScript SDK 0.2.3, tested against [Hebbian RUA at `16dd7f9`][rua].

## Runtime path

[Entry point](../src/index.ts) reads the operator's [configuration](../src/config.ts) and opens a shared RUA SDK tool session after discovering arms and camera descriptions at the configured local endpoint. The [target adapter](../src/robot.ts) exposes the session's four tools through MCP stdio. The handshake version comes from [package.json](../package.json). The [MCP catalog](../src/tools.ts) also serves five separate helpers.

~~~mermaid
flowchart LR
    App["MCP client"] <-->|"stdio"| MCP["MCP server"]
    Config["Operator configuration"] --> MCP
    MCP <-->|"Native calls and content"| SDK["Shared RUA tool session"]
    MCP <-->|"Helper calls and results"| Helpers["MCP helpers"]
    Helpers <-->|"Direct APIs"| RUA["RUA server"]
    SDK <-->|"Native APIs"| RUA
    RUA <-->|"Jobs and measured state"| C["Controller"]
    C <-->|"Simulation deployment"| Sim["MuJoCo SO-101"]
    C <-->|"Hardware deployment"| Arm["Physical SO-101"]
    Cam["Simulator or physical cameras"] --> Media["Camera service"]
    Media -->|"Named snapshots"| RUA
~~~

The [server and controller][architecture] share the work. The server compiles submitted steps, reserves the arm and checks each step against live feedback. The controller drives the configured target and returns measurements. A camera snapshot and an arm reading may describe different instants.

The optional [simulator launcher](../scripts/sim-start.py) starts pinned RUA and MuJoCo on dedicated loopback ports with local cameras and a temporary Unix socket directory. It loads a disposable plant copy with a calibrated starting pose. The arm starts disabled. The plant supports its pose until it receives its first powered target, then MuJoCo advances normally. The scene is cube-free by default. `--with-cube` adds a free red cube, 25 mm per side and 12 g. The clearance check uses evaluator-only geometry. The agent uses camera images and encoder-derived pose.

## Target and motion checks

MCP calls `listArms()` and `describeRobot()` before exposing tools. It selects the sole arm by default. On a multi-arm deployment the operator selects one arm with `RUA_ARM` or several with an ordered `RUA_ARMS` list. The first selection is primary. An unreachable server, empty inventory, unknown selection or ambiguous unconfigured selection fails startup. MCP reuses one SDK session and discovers again on restart.

One selected arm uses the SDK’s default scope. Several use native named job scope. Each job step names its arms, and `preview_pose` and `stop` take the target arm explicitly. Single-arm `observe_robot` uses the SDK default capture with an empty arm filter, so RUA may include other arms in the observation. Named scope captures the selected arms. The SDK receives discovered cameras as optional and explicitly selected cameras as required. Explicit controller and profile settings take precedence over discovery for helper checks. The native SDK handles request deadlines, retries, admission, execution waiting, interruption and history. The four native tools use SDK input schemas and descriptions directly. MCP translates SDK text and named camera images to content blocks, preserves the SDK error flag and carries SDK data and execution flags in result metadata. Native results have no `structuredContent` envelope.

`robot_status` calls `getArmState` once and returns the primary arm’s `arm`, `mode`, `revision` and `fault`. The separate `read_telemetry` helper compares the launch configuration, reported instance and profile, and controller ownership of the primary arm. Its readiness status still includes the compatibility field `pending_run_id`, which is always `null`. RUA handles native motion admission. The operator handles hardware enablement outside MCP.

## Read-only telemetry

`read_telemetry({})` returns one sample from the primary arm and exactly two selected cameras. The helper shares SDK capture and checks target identity, freshness and JPEG integrity. Its reply contains `source: "telemetry"`, `status`, `units`, `state` and indexed JPEGs in configured camera order. The caller controls cadence. Each source retains its own time.

| Reply field | Physical source and limits |
| --- | --- |
| `state.arms[0].measured_joints` and `sampled_unix_nano` | Five named joint measurements in radians and the controller's sample timestamp. Incomplete or stale readings fail the request. |
| `tool.position` and `tool.quaternion` | Forward kinematics from measured joints and calibrated geometry. Position is in metres and rotation is XYZW in the RUA world frame. A missing pose is `null`. An invalid pose fails the request. |
| `gripper_opening` and `gripper_motor_temperature_c` | Calibrated jaw feedback gives the opening fraction. Missing or out-of-range opening is `null`. Temperature is `null` until a physical reading is available through the SDK. |
| `status` | Target identity, mode, revision and last command come from configured target checks and controller feedback. Valid evidence can return with `ready: false` while disabled or moving. |
| `cameras` and JPEG content | The configured cameras supply pixels. Hardware requires fresh capture timestamps. A verified simulator may use each camera's ordered retrieval interval when its capture timestamp is absent. Missing, stale or invalid views fail the request. |

The telemetry helper requires both selected views and arm feedback to be no more than 1.5 seconds old, even when the native SDK treats the same cameras as optional. The [evidence checks](../src/evidence.ts) require five distinct named joints with finite readings and canonical base64 JPEGs that decode within size limits.

## Handling pending runs

`run_job` waits through the native RUA SDK. RUA owns admission and run state. To recover a known run, pass its ID to `inspect_run` or `inspect_trace`. An interrupted connection can leave work running in RUA. Confirm its outcome before sending another job. The SDK session maintains its own observation history. MCP has no independent run journal.

`inspect_run` returns the raw `{run}` from RUA if all arms in the run and its steps are selected. `inspect_trace` retains its existing outcome and resolution fields. The trace helper can resolve an authority stop when run records and fresh measured holding feedback agree on the stopped command.

## Operator stop

An operator must be able to invoke native `stop` from an independent MCP client while the sequential model loop waits for `run_job`. Await the tool result and use fresh controller feedback to confirm the arm stopped before starting another job. Leaving the model loop or disconnecting the client can leave RUA executing accepted work. An operator UI is outside the current implementation.

## MCP tools and their RUA operations

The [MCP catalog](../src/tools.ts) serves the [SDK's four default model tools][catalog] and five helper tools through the [target adapter](../src/robot.ts).

| MCP tool | RUA operation | What a caller learns or requests |
| --- | --- | --- |
| `observe_robot` | [Native SDK tool][execution] | Read current robot and camera feedback or images from the SDK session's job history. |
| `preview_pose` | [Native SDK tool][execution] | Evaluate a candidate pose without moving or reserving the arm. |
| `run_job` | [Native SDK tool][execution] | Submit ordered pose, joint or gripper actions and wait for the SDK's execution result. |
| `stop` | [Native SDK tool][execution] | Ask RUA to stop arm motion. |
| `robot_status` | [`getArmState`][client] | Read the primary arm, mode, revision and fault. |
| `list_cameras` | [Camera list][cameras] | List cameras and their reported availability. A listing does not establish frame freshness. |
| `read_telemetry` | [`captureObservation`][client] | Read measured primary-arm feedback and exactly two selected views. |
| `inspect_run` | [`inspectRun`][client] | Read the raw record for a known run within the selected arm set. |
| `inspect_trace` | [`inspectExecutionTrace`][client] | Retrieve RUA's durable trace for a known run. |

RUA's [control model][control] distinguishes refusal, partial execution, completion and uncertainty. Earlier steps can execute before a later step stops. Verify the physical result with fresh feedback. Model-facing motion arguments use millimetres and degrees. SDK sensor records use metres and radians in the RUA world frame.

## What the evidence establishes

The [stock MuJoCo fixture][fixture] supplies simulated motion, feedback and cameras. Native SDK observations use camera images and controller feedback. Tool pose comes from measured joints and calibrated geometry. A preview describes a planned pose. Use fresh measured feedback for the achieved pose. The [upstream scene][scene] has no cubes. With the launcher’s red cube, the agent still gets object evidence from camera pixels with the same visibility and occlusion limits as physical cameras. The launcher adds no object pose feed or grasp interface. The simulated plants do not cover every hardware fault. The [physical SO-101 setup][hardware] requires separate calibration, clearance checks, operator enablement and supervision. A completed robot command provides evidence about the arm. The client still needs observations to evaluate the effect on objects.

[rua]: https://github.com/Hebbian-Robotics/rua/tree/16dd7f9dc4c574a74e7415308f77d19ddf89d397
[architecture]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/architecture.md
[catalog]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/README.md#model-facing-tools
[client]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/rua-client.ts
[cameras]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/generated/http-routes.ts#L17
[execution]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/robot-tools.ts#L624-L676
[control]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/control-model.md
[fixture]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/examples/mujoco_sim/README.md
[scene]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/examples/mujoco_sim/environment.xml
[hardware]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/getting-started.md
