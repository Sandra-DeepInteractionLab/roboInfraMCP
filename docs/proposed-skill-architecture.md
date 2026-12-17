# Proposed architecture for robot skills

Draft for discussion · `skills` · [Implementation scope](implementation-scope.md) · [Current server](architecture.md)

The MCP repository will own two instructional skills, `move-arm` and `control-gripper`. Each will have its own `SKILL.md` for instructions and examples. The [implementation scope](implementation-scope.md) defines how to test them.

Qwen can use either skill or combine both in one decision. Reading a skill has no side effects and grants no authority to move the robot. All commands follow the existing `run_job` path.

## Ownership

| Owner | Responsibility |
| --- | --- |
| Pi and Qwen | Interpret the instruction, select relevant guidance, choose tools and decide what to do with the evidence. |
| RobHarness | Supply validated observations. Perception interprets camera frames. Telemetry supplies measured arm and jaw state. The adapter handles the client-facing tool contract. |
| MCP server | Maintain the two guides alongside the [tool catalog](../src/tools.ts). Expose the native RUA tools and keep helper-specific checks on the helper paths. |
| RUA and controller | Plan and execute submitted steps, monitor motion and report results. |

RobHarness owns the MCP client. The server never calls back into perception or telemetry. Pi retains control of scheduling and retries.

## Who initiates observation and inspection

Qwen decides when to call `observe_robot` and when an unresolved job needs `inspect_run`. The MCP server waits for RUA within `run_job` and returns the execution outcome directly. Neither skill needs a routine polling loop.

In the proposed integration, RobHarness forwards the model’s calls and continues collecting `read_telemetry` independently. Operator access to native `stop` must stay usable while the model awaits `run_job`. See the [operator stop contract](architecture.md#operator-stop).

Use the SDK's `run_job` outcome for routine execution and measure the physical result separately. `inspect_run` is available when recovery requires a known RUA run ID. The RobHarness migration must support SDK text and images and verify the physical evidence it consumes. The currently separate harness work still expects the older MCP result contract.

## Open decision

How should RobHarness make the skills available to Qwen? The two options under discussion are supplying both at the start of an exchange and loading them on demand. Either approach must preserve the same tool permissions and evidence checks.
