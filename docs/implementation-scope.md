# v0.1 Implementation scope

**Status** · Planning. This checkout has no MCP runtime or acceptance results. RUA MuJoCo simulation and an operator-supervised physical SO-101 are both required for v0.1.

## Goal and planned work

Give an MCP client a dependable path to observe one configured RUA target, preview a pose, submit a job, and establish how the job ended. The proposed baseline is a local TypeScript MCP server over stdio using a TypeScript SDK matched to the [reviewed RUA revision](https://github.com/Hebbian-Robotics/rua/tree/16dd7f9dc4c574a74e7415308f77d19ddf89d397). The operator configures one target and its expected identity.

- Expose the SDK tools `observe_robot`, `preview_pose`, `run_job`, and `stop`, plus target readiness and camera discovery, run inspection, cancellation, and trace lookup by run ID.
- Validate tool requests and deny new motion when target identity is unverified, the arm is disabled or required feedback is stale or unavailable. Hardware enablement remains an explicit operator action.
- Preserve available timestamps, frame identifiers, units, achieved state, and errors. Correlate submission, inspection, and trace with operation and run IDs. Reconcile an ambiguous submission before another move so a lost response cannot cause a blind retry.
- Service `stop` while a job or its result is pending. Distinguish a cancellation or stop request from a confirmed terminal outcome.

Use the [architecture](architecture.md) for the current baseline and the [proposed design](proposed-future-change.md) for design details and unversioned future ideas. Cube stacking is a separate harness benchmark.

## Acceptance and evidence

Run the checks through an MCP client over stdio. Record the MCP revision, RUA revision and SDK version, target identity, inputs, and resulting evidence for each environment. Redact credentials and keep camera data out of shared transcripts. Sign off only when all three rows have evidence. A simulator pass leaves hardware validation open.

| Environment | Required acceptance checks | Evidence and status |
| --- | --- | --- |
| Offline with scripted backend responses | Discover and call the tools through MCP. Verify schema validation, target readiness and camera discovery, metadata preservation, and run ID correlation across inspection and trace. Exercise target mismatch, stale or missing feedback, rejected input, upstream timeout, and a lost submission response. Verify no motion dispatch on failed preconditions, no duplicate submission after an ambiguous response, and delivery of stop while a job is pending. | MCP transcript and backend call records showing requests, responses, IDs, dispatch counts, and stop ordering. **Pending.** |
| RUA MuJoCo | Discover the configured simulated arm and camera status. Observe, preview without moving, and submit a bounded job. Verify its terminal result against fresh observed state. Exercise cancellation and stop on separate runs and retrieve terminal records and traces by run ID. | MCP transcript, timestamps and observed state, run records and trace references. **Pending.** |
| Physical SO-101, operator-supervised | Confirm the configured arm and readiness. Verify that MCP cannot enable the arm and that motion requests are denied while it is disabled. After the operator enables the arm, observe feedback and camera status, preview without moving, and run an operator-approved bounded job. Exercise cancellation and stop on separate supervised runs and confirm the resulting states from fresh controller feedback. | Operator record, MCP transcript, observed and achieved state, terminal run records and trace references. **Pending.** |

## Primitive reuse

Reuse the matched RUA SDK for robot operations, observations, and execution records. Before building, record **reuse**, **extend**, or **create** decisions for the MCP adapter and any supporting primitives against upstream source and existing workspace primitives. Update the implementation documentation with source links and verify coverage against the code and evidence before sign-off.
