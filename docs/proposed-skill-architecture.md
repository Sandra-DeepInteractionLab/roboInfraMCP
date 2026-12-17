# Proposed architecture for robot skills

Draft for discussion · `skills` · [Implementation scope](implementation-scope.md) · [Current server](architecture.md)

The MCP repository will own two instructional skills, `move-arm` and `control-gripper`. Each will have its own `SKILL.md` for instructions and examples. The [implementation scope](implementation-scope.md) defines how to test them.

Qwen can use either skill or combine both in one decision. Reading a skill has no side effects and grants no authority to move the robot. All commands follow the existing `run_job` path.

## Ownership

| Owner | Responsibility |
| --- | --- |
| Pi and Qwen | Interpret the instruction, select relevant guidance, choose tools and decide what to do with the evidence. |
| RobHarness | Supply validated observations. Perception interprets camera frames. Telemetry supplies measured arm and jaw state. The adapter handles the client-facing tool contract. |
| MCP server | Maintain the two guides alongside the [tool catalog](../src/tools.ts). Enforce the target, validation, freshness and interruption checks. Pass the expected arm revision to RUA. |
| RUA and controller | Plan and execute submitted steps, monitor motion and report results. |

RobHarness owns the MCP client. The server never calls back into perception or telemetry. Pi retains control of scheduling and retries.

## Who initiates observation and inspection

Qwen decides when to call `observe_robot` and when an unresolved job needs `inspect_run`. The MCP server waits for RUA within `run_job` and returns the execution outcome directly. Neither skill needs a routine polling loop.

In the proposed integration, RobHarness forwards the model’s calls and continues collecting `read_telemetry` independently.

The handoff must preserve the link between the observed revision and the submitted job, and between the run ID and its result. MCP blocks new motion while a run is unresolved. The RobHarness migration needs to use the native job schema and preserve freshness, interruption and evidence checks. The current harness expects the older single-use observation ID.

## Open decision

How should RobHarness make the skills available to Qwen? The two options under discussion are supplying both at the start of an exchange and loading them on demand. Either approach must preserve the same tool permissions and evidence checks.
