# Proposed future change

[README](../README.md) · [Architecture](architecture.md) · [v0.1 implementation scope](implementation-scope.md)

**Design for discussion.** The goal is to let an MCP client operate a simulated or physical SO-101 through one set of tools. The [scope](implementation-scope.md) defines the required outcomes. The design below is a proposal for meeting them. No server code has shipped.

## One server, one configured target

Run a local TypeScript process over [MCP stdio][transport]. The operator selects the RUA endpoint, expected deployment, robot, arm and required cameras outside the model conversation. Changing targets starts a new process. A simulator outage must never redirect a request to hardware.

~~~mermaid
flowchart TD
    Client["Pi harness or another MCP client"] <-->|"tools/list and tools/call"| MCP["roboInfraMCP"]
    Config["Operator configuration"] --> MCP
    MCP <-->|"Validated requests and results"| SDK["RUA TypeScript SDK"]
    MCP <-->|"Request, operation and run IDs"| Log["Local recovery record"]
    SDK <-->|"One configured endpoint"| Server["RUA server and controller"]
    Server <-->|"Selected at deployment"| Target["MuJoCo or physical SO-101"]
~~~

| Owner | Proposed responsibility |
| --- | --- |
| MCP client and harness | Request observations, decide the next action and assess the result. The planned harness uses Pi and Qwen. Other MCP clients can use the same interface. |
| MCP server | Publish [tool schemas][tools], validate inputs, check the configured target, associate observations with requests and return structured evidence and images. Keep credentials and raw camera data out of recovery logs. |
| RUA SDK and server | Supply robot operations and units, check motion against live state, execute jobs and retain their outcomes. |
| Operator | Confirm physical setup, authorize use and enable hardware outside MCP. Keep independent stop and power controls accessible during supervised operation. |

## From observation to a confirmed result

1. **Discover.** Report identity, readiness, arm mode and available cameras for the configured deployment. If the target cannot be verified, refuse new motion. Keep diagnostics available. Never infer the deployment from a camera name.
2. **Observe.** Return measured state and selected images with their available source, timestamps, frame, units and arm revision. Identify missing fields and historical images. Associate the observation with the target so a command cannot silently use another arm’s feedback.
3. **Preview.** Pass a proposed pose to RUA. Return the projected pose, limits or refusal. Preserve the requested target alongside any adjustment.
4. **Submit.** Validate the job against the [SDK tool catalog][catalog]. Supply the observed arm revision, reject stale input and record the operation ID before dispatch. Return the run ID as soon as RUA accepts the job. Report completion only after checking the terminal record.
5. **Inspect or interrupt.** Allow status and trace lookup by run ID. Keep `stop` available while a request is pending. A targeted cancellation asks RUA to end a specific run. Check the terminal record and fresh feedback before allowing another move.
6. **Verify.** Return each step’s outcome, achieved state and errors. The harness can request a fresh view to decide whether the task succeeded. For an obscured cube, preserve the uncertainty.

## Recovery after a lost reply

If MCP disconnects just after submission, the robot may still move. Keep a small local record linking the configured target, client request, RUA operation ID and any returned run ID. On restart, reconcile outstanding work with the same RUA deployment. If the outcome cannot be established, report it as unknown, block additional motion and require inspection. Never submit a replacement automatically.

The [default SDK tool][job] waits for completion. To expose a run ID earlier, prototype the [direct job API][direct] and verify that it preserves the tool’s validation, unit conversions, expected revisions and camera requirements. Test the loss of a reply before and after acceptance. Abandoning an MCP request must never be reported as a confirmed robot stop.

## Questions to resolve before motion testing

- Which trusted deployment information distinguishes the configured simulator from physical hardware? Demonstrate that a mismatched or unverifiable endpoint cannot receive a move.
- Which feedback age and camera requirements apply to the selected setup? Verify them against measured timestamps and reject missing required inputs.
- Can the chosen client send a stop while another call is outstanding? Verify the entire path with a scripted delay before testing the controller.

## Later possibilities

These ideas have no release assigned. Revisit them when a concrete task requires them.

| Need | Candidate change | Evidence to collect first |
| --- | --- | --- |
| Assess red-on-blue stacking | Add movable cubes to a separate MuJoCo test scene and compare harness verdicts with simulator ground truth kept outside the agent’s observations. | Cases with successful placement, a fallen cube and an obstructed view. |
| Resolve ambiguous observations | Connect an existing perception provider through a documented measurement interface. | Identify the missing measurement, its frame and the uncertainty needed for a decision. |
| Coordinate two arms | Evaluate RUA’s named-arm jobs and per-arm revisions. | A task requiring synchronized actions and a test for partial failure. |

[transport]: https://modelcontextprotocol.io/specification/2026-07-28/basic/transports
[tools]: https://modelcontextprotocol.io/specification/2026-07-28/server/tools
[catalog]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/tool-catalog.ts
[job]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/robot-tools.ts#L624-L676
[direct]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/rua-client.ts#L76-L94
