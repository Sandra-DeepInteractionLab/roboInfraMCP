# v0.1 Architecture

[README](../README.md) · [Implementation scope](implementation-scope.md) · [Primitive inventory](primitives.md)

This checkout runs a local stdio MCP server. The [acceptance record](implementation-scope.md#acceptance-and-evidence) distinguishes scripted checks, the local MuJoCo deployment, and physical hardware. The dependency is the RUA TypeScript SDK 0.2.3, tested against [Hebbian RUA at `16dd7f9`][rua].

## Runtime path

[Entry point](../src/index.ts) reads the operator's [configuration](../src/config.ts), restricts outgoing requests, opens the [target adapter](../src/robot.ts), and connects MCP over stdio. The MCP SDK serves the [tool catalog](../src/tools.ts). The adapter validates each call against the published schema and delegates upstream work to the RUA SDK.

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

The optional [simulator launcher](../scripts/sim-start.py) starts the pinned stock RUA and MuJoCo fixture on dedicated loopback ports with local cameras and a temporary Unix socket directory. It puts trace and workspace state under `.local/`. The launcher leaves the simulated arm disabled until an operator enables it separately.

## Target and motion checks

- **Configuration.** The MCP process connects to one `http://127.0.0.1:<port>` origin. It rejects redirects and applies a request deadline. RUA reports the running instance ID and arm ownership, but `/state` does not identify the deployment mode. Motion checks combine the operator's server configuration, the independently confirmed instance ID, controller and arm ownership, and the reported robot profile.
- **Readiness.** The arm must report holding mode, fresh measured feedback, and no fault, trip, recovery issue, interlock, or active command. Configured cameras must be available. An unresolved job blocks another submission. The operator handles hardware enablement outside MCP.
- **Observation.** `observe_robot` returns structured state and camera metadata with indexed JPEG content. A usable current observation supplies a single-use `observation_id` tied to the observed instance, arm revision, and latest command. Arm feedback and required camera evidence must be no more than 1.5 seconds old. Stock MuJoCo frames can omit a capture timestamp. For a verified simulator only, a recent, ordered retrieval interval can establish freshness and is labeled `simulator_retrieval`. Hardware camera evidence requires a fresh capture timestamp. The ID expires after 30 seconds and a new observation or interruption can supersede it. Historical frames do not issue an ID.
- **Preview and submit.** `preview_pose` retains the SDK's unit conversions and returns the underlying projection with the original request. `run_job` checks readiness again and verifies that the observation still matches the instance, revision, and command. The SDK supplies motion arguments and camera requirements to RUA. MCP returns as soon as the run is accepted and exposes the operation and run IDs.

## Handling pending runs

The [SQLite journal](../src/journal.ts) records the request, instance and operation ID before submission. RUA uses the same ID for the run. The journal allows one pending run per target for processes sharing its state directory. The default is `.local/mcp/runs.sqlite`. If a response is lost, use `inspect_run` or `inspect_trace` with the known run ID. A known terminal outcome or admission rejection can clear the pending entry. An uncertain result keeps the entry pending and blocks another move.

`stop` can be requested while a job is pending. It checks the target and asks RUA to stop the configured arm. `cancel_run` targets a pending run recorded in the journal. Both report the request's status. Inspect the run and fresh feedback for the outcome. Ending the MCP process or abandoning a client wait can leave accepted RUA jobs running.

RUA can report an authority change as uncertain even when the command itself finished as stopped. In that case, `inspect_run` reconciles a stop only when the run has complete step records, its final move has measured achieved joints, and newer fresh holding feedback from the original configured RUA instance confirms the same command ID and finish time. The response keeps the SDK's uncertain outcome alongside the confirmed stop and the supporting timestamps. Other uncertain outcomes keep the journal pending and block another move.

## MCP tools and their RUA operations

The [MCP catalog](../src/tools.ts) extends the [SDK's default tool catalog][catalog] and exposes supporting operations through the [target adapter](../src/robot.ts).

| MCP tool | RUA operation | What a caller learns or requests |
| --- | --- | --- |
| `robot_status` | [`listArms`][client] and `/instance`, `/state`, and `/cameras` | Return the configured target, current mode, readiness blockers and pending run ID. |
| `list_cameras` | [`/cameras`][cameras] | List cameras and their reported availability. A listing does not establish frame freshness. |
| `observe_robot` | [`captureObservation` or `getJobCameraHistory`][client] | Read current state and selected camera views or retrieve retained images from the last local job. |
| `preview_pose` | [`preview_pose`][catalog] with [`previewPoses`][client] | Evaluate a candidate pose without moving or reserving the arm. |
| `run_job` | [`run_job`][execution] with [`startJobExecution`][client] | Submit ordered pose, joint or gripper actions. Return IDs at admission. Earlier steps can execute before a later step stops. |
| `inspect_run` | [`inspectRun`][client] | Read progress and per-step outcomes or reconcile a known terminal result. |
| `inspect_trace` | [`inspectExecutionTrace`][client] | Retrieve the durable execution trace and any admission rejection for the run. |
| `cancel_run` | [`cancelJobRun`][client] | Request that RUA end a pending run. Inspect the result to confirm the outcome. |
| `stop` | [Arm `stop()`][client] | Request that RUA interrupt motion and hold the arm with torque enabled. Inspect the run and fresh feedback for the outcome. |

The [SDK's model-facing job tool][execution] normally waits for completion. The MCP adapter wraps the [direct client API][client] to surface admission earlier while preserving SDK argument conversion. RUA's [control model][control] distinguishes refusal, partial execution, completion and uncertainty. Run records include per-step outcomes and any measured end state. An adjusted target can count as completed. Model-facing motion arguments use millimetres and degrees. Structured SDK records use metres and radians and identify the RUA world frame.

## What the evidence establishes

The [stock MuJoCo fixture][fixture] supplies simulated motion, feedback and cameras. Its [default scene][scene] has no benchmark cubes and its simulated plants do not cover every hardware fault. The [physical SO-101 setup][hardware] requires separate calibration, clearance checks, operator enablement and supervision. A completed robot command provides evidence about the arm. The client still needs observations to evaluate the effect on objects.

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
