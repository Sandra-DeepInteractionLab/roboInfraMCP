# v0.1 Architecture

[README](../README.md) · [Implementation scope](implementation-scope.md) · [Primitive inventory](primitives.md)

This checkout runs a local stdio MCP server. The [acceptance record](implementation-scope.md#acceptance-and-evidence) distinguishes scripted checks, the local MuJoCo deployment, and physical hardware. The dependency is the RUA TypeScript SDK 0.2.3, tested against [Hebbian RUA at `16dd7f9`][rua].

## Runtime path

[Entry point](../src/index.ts) reads the operator's [configuration](../src/config.ts), restricts outgoing requests, opens the [target adapter](../src/robot.ts), and connects MCP over stdio. The handshake version comes from [package.json](../package.json). The MCP SDK serves the [tool catalog](../src/tools.ts). The adapter validates each call against the published schema and delegates upstream work to the RUA SDK.

~~~mermaid
flowchart LR
    App["MCP client"] <-->|"stdio"| MCP["MCP server"]
    Config["Operator configuration"] --> MCP
    MCP <-->|"Run IDs and pending status"| DB["Local SQLite journal"]
    MCP <-->|"Tool requests and results"| SDK["RUA TypeScript SDK"]
    SDK <-->|"One loopback HTTP origin"| RUA["RUA server"]
    RUA <-->|"Jobs and measured state"| C["Controller"]
    C <-->|"Simulation deployment"| Sim["MuJoCo SO-101"]
    C <-->|"Hardware deployment"| Arm["Physical SO-101"]
    Cam["Simulator or physical cameras"] --> Media["Camera service"]
    Media -->|"Named snapshots"| RUA
~~~

The [server and controller][architecture] share the work. The server compiles the submitted steps, reserves the arm and checks each step against live feedback. The controller drives the configured target and returns measurements. Camera snapshots travel separately. A snapshot and an arm reading can describe different instants.

The optional [simulator launcher](../scripts/sim-start.py) starts pinned RUA and MuJoCo on dedicated loopback ports with local cameras and a temporary Unix socket directory. It loads a disposable plant copy with a calibrated starting pose. The arm starts disabled, and the plant supports the pose until it receives its first powered target. MuJoCo then advances normally, including after later disablement. The scene is cube-free by default. `--with-cube` adds a free red cube, 25 mm per side and 12 g. RUA controller settings, the pinned upstream files, and the MCP interfaces are preserved. The clearance check uses offline fixture calibration and evaluator-only geometry. Cameras and encoder-derived pose remain the agent's available observations.

## Target and motion checks

- **Configuration.** The MCP process connects to one `http://127.0.0.1:<port>` origin. It rejects redirects and applies a 10-second request deadline. Job completion polling uses the SDK deadline so RUA can hold the request for its native long poll. RUA reports the running instance ID and arm ownership, but `/state` does not identify the deployment mode. The target adapter checks the operator's launch configuration, pinned instance ID, controller and arm ownership, and reported profile. Readiness, current observations, the simulator camera fallback, and interruption controls share this check.
- **Readiness.** The SO-101 arm must report holding mode, five distinct named joints with finite measurements, and no fault, trip, recovery issue, interlock, or active command. Measurements must be fresh and configured cameras must be available. An unresolved job blocks another submission. The operator handles hardware enablement outside MCP.
- **Observation.** `observe_robot` returns structured state and camera metadata with indexed JPEG content. The [evidence checks](../src/evidence.ts) require canonical base64, a JPEG with scan data, and a successful asynchronous decode within byte and pixel limits. Invalid frames produce a tool error. An unsuccessful or blocked current read clears any previous eligible observation. Current observations can supply the arm revision for a later job preflight. Arm feedback and required camera evidence must be no more than 1.5 seconds old when the current observation is evaluated. Stock MuJoCo frames can omit a capture timestamp. For a verified simulator only, a recent, ordered retrieval interval can establish freshness and is labeled `simulator_retrieval`. Hardware camera evidence requires a fresh capture timestamp.
- **Preview and submit.** `preview_pose` retains the SDK's unit conversions and returns the underlying projection with the original request. `run_job` accepts the SDK schema with `purpose` and `steps` and checks the current target and readiness. A successful, eligible current observation binds the MCP process to that arm revision, last command and server instance for subsequent jobs. If the binding is stale or invalidated, obtain another eligible current observation before retrying. A fresh MCP process that has yet to observe or issue an interruption control can use the preflight revision. Telemetry and historical reads leave the binding alone. The SDK supplies the expected revision, motion arguments and camera requirements to RUA. After admission, MCP waits through the SDK and returns the run ID and RUA execution outcome. If the wait fails, MCP returns `wait_failed` and the run ID for recovery. The accepted run can continue in RUA after a failed wait.

## Read-only telemetry

`read_telemetry({})` accepts a request for one sample from the configured arm and exactly two configured cameras. Tool discovery marks it read-only. The adapter shares SDK capture, target verification, freshness checks, and JPEG validation with the observation path. The caller sets its own polling cadence. A successful reply has `source: "telemetry"`, `status`, `units`, `state`, and indexed JPEGs in configured camera order. Include each camera's timing when using the sample. A combined request does not establish simultaneous capture.

| Reply field | Physical source and limits |
| --- | --- |
| `state.arms[0].measured_joints` and `sampled_unix_nano` | Five named joint measurements in radians and the controller's sample timestamp. A stale or incomplete sample fails the request. |
| `tool.position` and `tool.quaternion` | Forward kinematics from measured joints and calibrated arm geometry. Position is in metres and rotation is XYZW in the RUA world frame. Missing pose is reported as `null`. An invalid pose fails the request. |
| `gripper_opening` and `gripper_motor_temperature_c` | Calibrated jaw feedback gives an opening fraction. Missing or out-of-range opening is `null`. Temperature is `null` because the current SDK has no mapped motor-temperature reading. |
| `status` | Target identity, mode, revision and last command come from configured target checks and controller feedback. The journal supplies pending run status. Valid evidence can return while disabled or moving with `ready: false`. |
| `cameras` and JPEG content | The two configured views represent camera pixels. Hardware requires fresh capture timestamps. Verified MuJoCo can use each view's own ordered retrieval interval when capture time is absent. Missing, stale, or invalid views fail the request. |

Telemetry reads leave the revision used for job submission alone, including when capture fails. The adapter checks whether an interruption crossed the read and rejects affected evidence. The telemetry projection excludes data outside the selected physical-equivalent fields. A successful sample supports observation only. Hardware timing, calibration, and motion outcomes require separate evidence.

## Handling pending runs

The [SQLite journal](../src/journal.ts) records the request, instance and operation ID before submission. RUA uses the same ID for the run. The [transport policy](../src/config.ts) permits one job POST per reserved ID. It checks the pinned instance, request liveness, interruption state and the freshness of preflight joint feedback. After SQLite claims dispatch, the adapter rechecks eligibility before sending. If any check fails, the original request withdraws its unsent claim. A partial response cannot make the SDK send a second POST under the same permit.

Processes that control the same target share a state directory. The default is `.local/mcp/`. It contains the SQLite run records and a per-target interruption token in a separate file. A verified stop or cancellation replaces the token atomically. The adapter records the token at the start of current observation and preflight so a peer interruption can invalidate those paths before a reservation exists.

`stop` and cancellation of dispatched jobs can send commands to RUA without a SQLite write. Cancel still needs a journal read to verify that the run is the known pending run. When an exclusive lock prevents that read, cancellation returns `journal_unavailable` and sends nothing to RUA. Verified stop needs no journal read or write. A failed shared token write still allows the control request to proceed and produces `peer_invalidation_failed`. Cancellation of an unsent job can withdraw its reservation and report `not_submitted`. Withdrawal retries for up to five seconds under write contention and yields between attempts. If cleanup times out, see [pending-run recovery](../README.md#recover-a-pending-run). Unconfirmed dispatched work stays pending and blocks another submission.

An interruption error keeps its original error code, tool name, any supplied run ID, and any peer warning. If the controller reply is lost and the journal is also unreadable, MCP preserves `rua_request_failed` and omits `pending_run_id` because its value is unknown. With both warning conditions, `warning` is `peer_invalidation_failed` and `warnings` contains `peer_invalidation_failed` and `journal_unavailable`.

The one-POST guard applies to `/job-runs`. [The RUA SDK][command-retry] can retry a `stop` POST to `/commands` after a truncated success body with the same operation ID. [RUA checks the server instance][command-instance] and [returns the original result for identical submissions][command-dedup]. QA observed a repeated POST in the scripted fixture. Duplicate controller execution was not established.

When a job wait ends with an uncertain result, use `inspect_run` or `inspect_trace` with the known ID. A durable trace can resolve the outcome even when the live run has expired. Before using a trace to clear the entry, the server checks the run ID, the original RUA instance, and the selected arm when a run is present. Inspect the run and fresh feedback to confirm a dispatched interruption. Ending the MCP process or abandoning a client wait can leave accepted RUA jobs running.

RUA can report an authority change as uncertain even when the command itself finished as stopped. Run inspection and trace inspection share the same outcome and reconciliation check for a validated run record. They reconcile a stop only when the run has complete step records, its final move has measured achieved joints, and fresh holding feedback from the original configured RUA instance was sampled after the command finished and confirms the same command ID and finish time. The response keeps the SDK's uncertain outcome alongside the confirmed stop and the supporting timestamps. Other uncertain outcomes keep the journal pending and block another move.

## MCP tools and their RUA operations

The [MCP catalog](../src/tools.ts) extends the [SDK's default tool catalog][catalog] and exposes supporting operations through the [target adapter](../src/robot.ts).

| MCP tool | RUA operation | What a caller learns or requests |
| --- | --- | --- |
| `robot_status` | [`listArms`][client] and `/instance`, `/state`, and `/cameras` | Return the configured target, current mode, readiness blockers and pending run ID. |
| `list_cameras` | [`/cameras`][cameras] | List cameras and their reported availability. A listing does not establish frame freshness. |
| `read_telemetry` | [`captureObservation`][client] | Read current arm feedback, controller status, and exactly two configured views without changing the observed revision used for submission. |
| `observe_robot` | [`captureObservation` or `getJobCameraHistory`][client] | Read current state and selected camera views or retrieve retained images from the last local job. |
| `preview_pose` | [`preview_pose`][catalog] with [`previewPoses`][client] | Evaluate a candidate pose without moving or reserving the arm. |
| `run_job` | [`run_job`][execution] with [`startJobExecution`][client] | Submit ordered pose, joint or gripper actions and wait for the run result. Earlier steps can execute before a later step stops. |
| `inspect_run` | [`inspectRun`][client] | Read the progress and outcome of a known run, including to recover after an uncertain wait. |
| `inspect_trace` | [`inspectExecutionTrace`][client] | Retrieve the durable execution trace and any admission rejection for the run. |
| `cancel_run` | [`cancelJobRun`][client] | Request that RUA end a pending run. Inspect the result to confirm the outcome. |
| `stop` | [Arm `stop()`][client] | Request that RUA interrupt motion and hold the arm with torque enabled. Inspect the run and fresh feedback for the outcome. |

The MCP job tool uses the [SDK's execution wait][execution]. While the wait is pending, clients can make separate inspection, stop or cancellation calls. RUA's [control model][control] distinguishes refusal, partial execution, completion and uncertainty. Run records include per-step outcomes and any measured end state. An adjusted target can count as completed. Model-facing motion arguments use millimetres and degrees. Structured SDK records use metres and radians and identify the RUA world frame.

## What the evidence establishes

The [stock MuJoCo fixture][fixture] supplies simulated motion, feedback and cameras. The [upstream scene][scene] has no cubes. With the launcher’s red cube, the agent still gets object evidence from camera pixels with the same visibility and occlusion limits as physical cameras. The launcher adds no object pose feed or grasp interface. The simulated plants do not cover every hardware fault. The [physical SO-101 setup][hardware] requires separate calibration, clearance checks, operator enablement and supervision. A completed robot command provides evidence about the arm. The client still needs observations to evaluate the effect on objects.

[rua]: https://github.com/Hebbian-Robotics/rua/tree/16dd7f9dc4c574a74e7415308f77d19ddf89d397
[architecture]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/architecture.md
[catalog]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/README.md#model-facing-tools
[client]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/rua-client.ts
[command-retry]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/rua-client.ts#L264-L315
[command-instance]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/server-core/src/runtime/command_service.rs#L84-L96
[command-dedup]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/server-core/src/runtime/submissions.rs#L740-L781
[cameras]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/generated/http-routes.ts#L17
[execution]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/robot-tools.ts#L624-L676
[control]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/control-model.md
[fixture]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/examples/mujoco_sim/README.md
[scene]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/examples/mujoco_sim/environment.xml
[hardware]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/getting-started.md
