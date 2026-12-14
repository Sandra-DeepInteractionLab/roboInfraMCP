# v0.1 Architecture

[README](../README.md) · [Implementation scope](implementation-scope.md) · [Proposed future change](proposed-future-change.md)

**Status — source review only.** This checkout contains planning documents. There is no runnable MCP server or connection to a robot yet. The diagram shows the upstream system that the [proposed MCP server](proposed-future-change.md) would call. The review covers [Hebbian RUA at `16dd7f9`][rua]. Compatibility with a packaged SDK and a running server still needs testing.

## Where a robot command goes

Both MuJoCo and a physical SO-101 use the same RUA job API. The operator configures the controller’s target when deploying RUA. An application submits a job to that deployment.

~~~mermaid
flowchart LR
    App["Client application"] <-->|"Tool calls and results"| SDK["RUA SDK"]
    SDK <-->|"HTTP API"| RUA["RUA server"]
    RUA <-->|"Jobs and measured state"| C["Controller"]
    C <-->|"Simulation deployment"| Sim["MuJoCo SO-101"]
    C <-->|"Hardware deployment"| Arm["Physical SO-101"]
    Cam["Simulator or physical cameras"] --> Media["Camera service"]
    Media -->|"Named snapshots"| RUA
~~~

The [server and controller][architecture] share the work. The server compiles the submitted steps, reserves the arm and checks each step against live feedback. The controller drives the configured target and returns measurements. Camera snapshots travel separately. A snapshot and an arm reading can describe different instants.

## What the TypeScript SDK supplies

The [default robot tool catalog][catalog] exposes the first four operations below. The remaining rows are [SDK client methods][client] that an MCP server could expose separately.

| Interface | What a caller learns or requests | Important limit |
| --- | --- | --- |
| `observe_robot` | Read current state and selected camera views, or retrieve images from the last job. | Historical images can expire. Their source and time matter. |
| `preview_pose` | Ask RUA to evaluate a candidate pose without moving. | A preview neither reserves an arm nor guarantees later acceptance. |
| `run_job` | Submit ordered pose, joint or gripper actions with a purpose. | Earlier steps may have executed when a later step stops. |
| `stop` | Interrupt motion and hold the arm with torque enabled. | This differs from disabling torque. |
| `listWorkspaceRobots`, `state`, [`cameraNames`][cameras] | Discover robots, read feedback and list available cameras. | Readiness can change after discovery. |
| `startJobExecution`, `inspectRun`, `cancelJobRun`, `inspectExecutionTrace` | Obtain a run handle, inspect progress, request cancellation and retrieve execution evidence. | A cancellation request alone does not establish that motion ended. |

## What survives a disconnect

The [SDK’s model-facing job tool][execution] waits for the run to finish. The [direct client API][client] also supports supplying an operation ID before dispatch and getting a run handle before waiting. That distinction matters if the client loses a reply during motion.

RUA retains ownership of an accepted job when the client disconnects. Its [control model][control] distinguishes refusal, partial execution, completion and uncertainty. The run records include per-step outcomes and, where available, actual end measurements. An adjusted target can count as completed. The [model view][output] uses millimetres and degrees while the underlying records use metres and radians.

## What the evidence establishes

For **stack the red cube on the blue cube**, a completed release establishes what the gripper did. A fresh view is needed to judge where the red cube came to rest. If the arm obscures the stack, the harness can request another view or leave the result unverified. The agent owns that decision.

The [stock MuJoCo fixture][fixture] supplies simulated motion, feedback and cameras. Its [default scene][scene] lacks the benchmark cubes. It also cannot reproduce every hardware fault. The [physical SO-101 setup][hardware] requires separate calibration, clearance checks, operator enablement and supervision. The [acceptance checks](implementation-scope.md) track the two environments separately.

[rua]: https://github.com/Hebbian-Robotics/rua/tree/16dd7f9dc4c574a74e7415308f77d19ddf89d397
[architecture]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/architecture.md
[catalog]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/README.md#model-facing-tools
[client]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/rua-client.ts
[cameras]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/server-http.ts#L120
[execution]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/robot-tools.ts#L624-L676
[control]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/control-model.md
[output]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/model-output.md
[fixture]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/examples/mujoco_sim/README.md
[scene]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/examples/mujoco_sim/environment.xml
[hardware]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/getting-started.md
