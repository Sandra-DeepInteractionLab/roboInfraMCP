# v0.1 Implementation scope

**Status** · Offline regression tests, MuJoCo smoke, and independent QA of the exclusive-lock response passed at `3b5016a`. Independent QA passed the 11 earlier dispatch, feedback, and contention cases at `fc8cd84`. Operator-supervised physical SO-101 acceptance remains pending.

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
| Offline with scripted backend responses | Discover and call the tools through MCP. Verify the local deployment restriction, schema validation, target readiness and camera discovery, metadata preservation, and run ID correlation across inspection and trace. Exercise target mismatch, stale or incomplete feedback, invalid camera payloads, upstream timeout, and partial or lost replies. Verify no motion dispatch on failed preconditions, no duplicate submission after an ambiguous response, and delivery of stop while a job is pending. | **Passed on `3b5016a`.** Typecheck, 32 [server](../test/server.test.ts) and [evidence](../test/evidence.test.ts) tests, and independent QA of the exclusive-lock response passed. The 11 original QA retests passed at `fc8cd84`. |
| RUA MuJoCo | Discover the configured simulated arm and camera status. Observe, preview without moving, and submit a bounded job. Verify its terminal result against fresh observed state. Exercise cancellation and stop on separate runs and retrieve terminal records and traces by run ID. | **Passed on `3b5016a`.** [Simulator smoke evidence](#simulator-smoke-evidence) covers both cameras, preview, completed motion, cancellation, stop, and trace lookup through stdio. |
| Physical SO-101, operator-supervised | Confirm the configured arm and readiness. Verify that MCP cannot enable the arm and that motion requests are denied while it is disabled. After the operator enables the arm, observe feedback and camera status, preview without moving, and run an operator-approved bounded job. Exercise cancellation and stop on separate supervised runs and confirm the resulting states from fresh controller feedback. | Operator record, MCP transcript, observed and achieved state, terminal run records and trace references. **Pending.** |

### Independent QA

QA used a stdio MCP client with a scripted RUA backend. The eight cases below were reproduced at `bece74b` and independently verified fixed at `8ad1cf6`.

| Area | Reproduced cases |
| --- | --- |
| Motion dispatch | A stop during the SDK's final instance check could still allow the pending job to dispatch. A delayed check could also let feedback older than 1.5 seconds authorize dispatch. |
| Admission and retries | A truncated successful HTTP response caused the SDK to retry a job POST. A disconnect during the final instance check could leave an unsent job pending. |
| State and image evidence | Incomplete measured joints could authorize motion. A non-JPEG payload could be returned as a JPEG and satisfy camera readiness. |
| Run reconciliation | A refusal trace from a different instance could clear the pending run. A valid terminal cancellation trace did not clear the pending run after the run record expired. |

The `8ad1cf6` retest reproduced three additional cases. A stop from a second process could allow an earlier submission still in its first preflight to dispatch. A journal writer lock could prevent stop and cancel from reaching RUA for a dispatched job. A longer lock during dispatch could leave a pending reservation for a job that had never been sent.

Independent QA confirmed all 11 fixes at `fc8cd84`. With a 1,400 ms writer lock, stop and cancellation reached the scripted RUA backend in 4–35 ms. A 2,450 ms lock during dispatch left neither a job nor a pending reservation. A 5,501 ms lock exceeded the automatic cleanup window. Once it cleared, `cancel_run` removed the unsent reservation. QA also verified that an exclusive read-blocking lock prevented cancellation from reaching RUA and left target-verified stop available.

At `3b5016a`, independent QA passed typecheck, six focused tests, and separate stdio probes. Two clients returned `journal_unavailable` with the correct run IDs in 12–14 ms under an exclusive lock. No cancellation reached RUA during the lock, and target-verified stop remained available. After unlock, one cancellation per run reached RUA and each run stayed pending until terminal inspection. The writer-lock and 2,450 ms recovery regressions passed again.

### Simulator smoke evidence

The [smoke script](../scripts/sim-smoke.ts) passed at `3b5016a` on Node.js 22.22.2 and 25.8.1 using instance `c41f41ca-028c-4483-afbb-899b9309c041`, the local [launcher](../scripts/sim-start.py), RUA source at `16dd7f9`, and TypeScript SDK 0.2.3.

The representative trace and gripper evidence below is from `fc8cd84` on Node.js 22.22.2. Instance `46e95143-9a80-4f77-8610-b74caec5a8af` returned JPEGs for `sim_overview` and `sim_wrist`. The pose preview left the arm's last command ID unchanged. Each run returned a matching trace and a fresh holding sample after the recorded finish.

| Run and operation ID | Observed result | Command finish → feedback sample (Unix ns) |
| --- | --- | --- |
| `afc1fed6-944d-496c-9780-83ea218068ea` | Completed. Requested `[180, 0, 160]` mm and measured `[179.49, 0.35, 158.29]` mm after completion, about 1.8 mm from the request. | `1797270437692758000` → `1797270437897859000` |
| `1d705a7c-75a5-4e76-b6b1-90ab718937d9` | Cancellation recorded. The active move finished as stopped. | `1797270438155729000` → `1797270438356076000` |
| `d67e320f-58d3-4ff6-9c82-def40e66a691` | Stop confirmed. RUA recorded the move as stopped and newer holding feedback supported reconciliation. | `1797270438618102000` → `1797270438833227000` |

Separate stdio checks observed both 640×480 camera images and status while the simulated arm was disabled. With separate simulator enablement, gripper run `df02cf23-904e-4a5d-b18c-319b991428a0` requested an opening of 0.55 and returned an observed opening of 0.541. Its camera history returned eight images. After disabling the simulated arm, launcher shutdown left no listeners on the two fixture ports and removed its temporary socket directory.

## Primitive reuse

Reuse the matched RUA SDK for robot operations, observations, and execution records. Record **reuse**, **extend**, or **create** decisions for the MCP adapter and any supporting primitives against upstream source and existing workspace primitives. Update the [primitive inventory](primitives.md) with source links and verify coverage against the code and evidence before sign-off.
