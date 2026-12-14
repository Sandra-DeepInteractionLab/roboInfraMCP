# v0.1 Implementation scope

**Status** · Offline checks and the local MuJoCo smoke run have passed. Operator-supervised physical SO-101 acceptance is pending and remains required for v0.1.

## Goal and planned work

Give an MCP client a dependable path to observe one configured RUA target, preview a pose, submit a job, and establish how the job ended. The local TypeScript MCP server runs over stdio and uses the TypeScript SDK 0.2.3 with the [pinned RUA revision](https://github.com/Hebbian-Robotics/rua/tree/16dd7f9dc4c574a74e7415308f77d19ddf89d397). The operator configures one target and its expected identity.

- Connect only to a local, self-hosted RUA deployment. RUA Cloud is outside the v0.1 scope.
- Expose the SDK tools `observe_robot`, `preview_pose`, `run_job`, and `stop`, plus target readiness and camera discovery, run inspection, cancellation, and trace lookup by run ID.
- Validate tool requests and deny new motion when target identity is unverified, the arm is disabled or required feedback is stale or unavailable. Hardware enablement remains an explicit operator action.
- Preserve available timestamps, frame identifiers, units, achieved state, and errors. Correlate submission, inspection, and trace with operation and run IDs. Reconcile an ambiguous submission before another move so a lost response cannot cause a blind retry.
- Service `stop` while a job or its result is pending. Distinguish a cancellation or stop request from a confirmed terminal outcome.

Use the [architecture](architecture.md) and [primitive inventory](primitives.md) for current behavior. Cube stacking is a separate harness benchmark and is described under [future ideas](proposed-future-change.md).

## Acceptance and evidence

Run the checks through an MCP client over stdio. Record the MCP revision, RUA revision and SDK version, target identity, inputs, and resulting evidence for each environment. Redact credentials and keep camera data out of shared transcripts. Sign off only when all three rows have evidence. A simulator pass leaves hardware validation open.

| Environment | Required acceptance checks | Evidence and status |
| --- | --- | --- |
| Offline with scripted backend responses | Discover and call the tools through MCP. Verify the local deployment restriction, schema validation, target readiness and camera discovery, metadata preservation, and run ID correlation across inspection and trace. Exercise target mismatch, stale or missing feedback, rejected input, upstream timeout, and a lost submission response. Verify no motion dispatch on failed preconditions, no duplicate submission after an ambiguous response, and delivery of stop while a job is pending. | **Passed.** `npm run check` and 12 [scripted tests](../test/server.test.ts) passed. They cover tool routing, schema validation, isolation from foreign origins, readiness and feedback gates, camera freshness, admission refusal and ambiguity, stop during delayed admission, measured stop reconciliation, restart recovery, and shared journal exclusion. |
| RUA MuJoCo | Discover the configured simulated arm and camera status. Observe, preview without moving, and submit a bounded job. Verify its terminal result against fresh observed state. Exercise cancellation and stop on separate runs and retrieve terminal records and traces by run ID. | **Passed.** [Simulator smoke evidence](#simulator-smoke-evidence) covers both cameras, preview, completed motion, cancellation, stop, and trace lookup through stdio. |
| Physical SO-101, operator-supervised | Confirm the configured arm and readiness. Verify that MCP cannot enable the arm and that motion requests are denied while it is disabled. After the operator enables the arm, observe feedback and camera status, preview without moving, and run an operator-approved bounded job. Exercise cancellation and stop on separate supervised runs and confirm the resulting states from fresh controller feedback. | Operator record, MCP transcript, observed and achieved state, terminal run records and trace references. **Pending.** |

### Simulator smoke evidence

The [smoke script](../scripts/sim-smoke.ts) passed on Node.js 25.8.1 and 22.22.2 with the local [launcher](../scripts/sim-start.py) at `f44b89d`, MCP server code at `b3805c8`, RUA source at `16dd7f9`, and TypeScript SDK 0.2.3. The representative Node.js 25.8.1 run below used instance `72fa56c9-5a59-4f87-9412-a31c7c486f9c` and returned JPEGs for `sim_overview` and `sim_wrist`. The pose preview left the arm's last command ID unchanged. Each run returned a matching trace and a fresh holding sample after the recorded finish.

| Run and operation ID | Observed result | Command finish → feedback sample (Unix ns) |
| --- | --- | --- |
| `8de11bc6-b9b9-4084-aa61-19360b09c0fa` | Completed. Requested `[180, 20, 160]` mm and measured `[179.17, 19.53, 158.13]` mm after completion, about 2.1 mm from the request. | `1797269388423594000` → `1797269388622918000` |
| `87307795-5918-40b2-9903-16790522583e` | Cancellation recorded. The active move finished as stopped. | `1797269388864027000` → `1797269389064191000` |
| `fe8e9765-d77a-4c04-be47-3e15fe8d8d2b` | Stop confirmed. RUA recorded the move as stopped and newer holding feedback supported reconciliation. | `1797269389302577000` → `1797269389524080000` |

Separate stdio checks observed both 640×480 camera images and status while the simulated arm was disabled. With independent simulator enablement, gripper run `f72402e1-95c8-4cea-bf2e-dca09cabd2a3` requested an opening of 0.55 and returned an observed opening of 0.538. Its camera history returned eight images. After disabling the simulated arm, launcher shutdown left no listeners on the two fixture ports and removed its temporary socket directory.

## Primitive reuse

Reuse the matched RUA SDK for robot operations, observations, and execution records. Record **reuse**, **extend**, or **create** decisions for the MCP adapter and any supporting primitives against upstream source and existing workspace primitives. Update the [primitive inventory](primitives.md) with source links and verify coverage against the code and evidence before sign-off.
