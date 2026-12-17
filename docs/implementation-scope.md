# Skills implementation scope

## Goal and source

- **Branch and base** — `skills` from `observation` at `8169fac`.
- **Outcome** — Help Qwen select the right `run_job` fields for arm motion, jaw control and combinations of the two.
- **Original agreement** — 17 December 2026 design discussion. Keep the first iteration to two skills, retain perception in RobHarness and discuss delivery separately. The [proposed architecture](proposed-skill-architecture.md) defines component responsibilities and how the skills compose.
- **Status** — N3 implements the four native RUA calls and supersedes parts of N1 and N2. N4 reduces the [additional tools](rua-native-audit.md#five-mcp-helpers) to five. N5 adds RUA inventory discovery and named-arm selection. The two skills and their delivery method remain proposals. Earlier evidence remains in the [v0.1 record](#v01-implementation-scope).

## MCP native job interface

**N1 · Approved 17 December 2026.** The user requested removal of `observation_id` in MCP only. See the [RUA divergence audit](rua-native-audit.md) for the other deviations. The harness and skill delivery remain deferred. Earlier authorization checks below describe the baseline.

**N2 · Approved 17 December 2026.** The user requested that `run_job` wait for RUA execution. Reuse the SDK wait. Retain inspection for recovery and preserve the existing revision and interruption paths.

**N3 · Approved 17 December 2026.** The user requests zero customization of `observe_robot`, `preview_pose`, `run_job` and `stop` in MCP. Use a shared RUA SDK tool session with the configured local endpoint, arm and cameras. MCP only translates discovery, calls and returned model content. Keep the other six helpers separate.

**N4 · Approved 17 December 2026.** Remove `cancel_run`, document the requirement for operator-initiated stop while the model waits and simplify `robot_status` and `inspect_run`. Keep changes in MCP.

**N5 · Approved 17 December 2026.** The user approved startup discovery in MCP on top of `e714a3f`. Connect to the selected local RUA deployment once at startup, use `listArms()` and `describeRobot()` before publishing tools, and reuse the SDK session. Accept the existing single arm setting or an explicit ordered list (`RUA_ARMS`). Select a sole arm automatically even when disabled. Require explicit selection on multi-arm servers. Report no arms, invalid selection and unreachable servers at startup. Restart to rediscover.

Use SDK defaults for one selected arm and native named job scope for several, with the first selected arm as primary. Discover cameras when unspecified and retain explicit selection. Derive controller and profile where available. Preserve existing target-aware helper configuration and evidence checks where RUA cannot supply equivalent information. Status and telemetry stay primary-arm reads. Review inspection for selected arms without adding policies. No new tools, enabling, fallback, custom motion logic, hidden simulation inputs, harness or hardware changes.

## Acceptance

### Agreed direction and proposed acceptance criteria

| ID | Capability | Source | Observable check and expected result |
| --- | --- | --- | --- |
| N5 | Startup discovery | User approval above | Nine tools through stdio. Check disabled and sole-arm discovery, explicit single and named multi-arm schemas and calls, unavailable server, missing or ambiguous arms, camera selection, unchanged native errors and independent stop. Verify single and dual MuJoCo and existing helper regressions. |
| N4 | Basic helpers and operator stop | User decision above | Discover nine tools. Removed calls never reach RUA. Status makes one arm read and reports arm, mode, revision and fault. Inspection returns the requested arm’s native run without an inferred verdict. Document the independent stop path and test stop while waiting. |
| N3 | Native behavior | User decision above | Match SDK names, descriptions, schemas, formatted content, images, errors, history, wait and stop behavior through stdio. No adapter preflight, revision injection, journal gate, transport override or result rewriting for these tools. |
| N2 | Wait for execution | User decision above | A running job keeps the tool pending. Return the run ID and actual outcome on completion or interruption. A failed wait preserves uncertainty and allows inspection without replay. Stop and cancellation remain responsive. |
| N1 | Native job arguments | User decision above | Match the pinned SDK input schema, remove observation IDs and their lifecycle, submit with purpose and steps, preserve RUA revision checking and test interruption, telemetry, and stale revision behavior. |
| S-A | `move-arm` | Arm motion request | Qwen produces a valid arm-only request that preserves all unrequested settings. |
| S-G | `control-gripper` | Gripper control request | Qwen requests the intended opening without moving the arm. Invalid targets are rejected. |
| S-C | Composition | Simultaneous use discussion | Both skills work together. Execution respects the requested timing and each outcome is verified separately. |
| S-E | Evidence boundaries | Project observation requirement and [server checks](architecture.md#target-and-motion-checks) | Stale or missing evidence cannot justify a dependent action or success claim. Hidden simulator state alone cannot change the decision. |
| S-O | Model-directed observation and inspection | 17 December ownership decision | Both skills use the result of `run_job` directly. Qwen can request `observe_robot` for evidence and `inspect_run` for recovery. RobHarness adds no automatic calls to either tool. Background telemetry preserves the observed revision. |

**Agreed exclusions** — Perception remains in RobHarness. Delivery method and implementation are deferred to the next discussion.

## Approved scope changes

N4 replaces the earlier run-specific cancellation tool with native arm stop. The operator control is a documented integration requirement. Building a user interface is outside this MCP change.

N3 supersedes N1’s locally managed revision binding and N2’s custom result and recovery fields. Use RUA’s model contract, including its native execution wait. Keep physical-equivalent sensor inputs. The earlier tests below describe the revisions where they ran.

N2 supersedes the acceptance-only response. For S-O, routine jobs now return their outcome directly. Explicit inspection remains available for recovery. Controller completion alone cannot establish the physical result.

N1 replaces the v0.1 single-use observation ID and its 30-second expiry. S-O previously required checking observation IDs. Check observation revisions instead. Limit this change to MCP, leaving harness interoperability pending.

17 December 2026 · S-O added at the user’s request. The original scope left call ownership unspecified. Qwen will direct observation and run inspection for both skills so the harness does not duplicate those calls.

## Engineering decisions

Each skill will have its own `SKILL.md`. Both use the existing robot tools. RUA retains motion planning.

## Technical constraints

For S-A and S-C, tool pose comes from measured joint angles and calibrated forward kinematics. For S-G and S-C, opening comes from calibrated jaw feedback. Check source, frame, units and timing before use. Require fresh evidence after motion. Controller receipts, simulated contacts and exact scene geometry cannot substitute for measurements. [Telemetry limits](architecture.md#read-only-telemetry) apply to S-E.

## Known limitations and unresolved gaps

S-O requires a separate RobHarness change. RobHarness at `3553b79` expects the old observation ID during setup. Measure whether model latency causes stale evidence or delays run reconciliation. Before live evaluation, specify the measurement tolerances and test conditions. The [earlier startup check](#simulator-startup-revision) left the raise, opening and combined motion untested. Physical performance remains unverified.

## Verification

| ID | Planned check and evidence type | Revision and evidence | Result |
| --- | --- | --- | --- |
| N5 | Startup, SDK parity, helper regressions and both MuJoCo fixtures | `c473f72` · Typecheck and all 18 offline tests passed. See simulation evidence below. | Passed for MCP startup and native parity. Concurrent lift refused by RUA. |
| N4 | Tool discovery, removed call, direct status and inspection, concurrent operator stop in simulation. | `b7323d2` · See N4 evidence below | Passed for MCP |
| N3 | SDK comparison, scripted stdio including failure and interruption, and simulator checks. | `2916d7b` · SDK parity tests and MuJoCo evidence below | Passed for MCP |
| N2 | Test delayed completion, interrupted and uncertain runs, settlement and recovery through stdio. | `4bdabce` · Typecheck, 47 offline tests, 10.5-second long poll and direct MuJoCo check below | Passed for MCP |
| N1 | Compare SDK and MCP schemas and exercise stdio calls, revision forwarding and failure cases. | `81f0b7e` · [Server tests](../test/server.test.ts), [telemetry tests](../test/telemetry.test.ts) and simulation below | Passed for MCP |
| S-A | Check request validity and compare requested and measured arm motion in MuJoCo. | Pending | Pending |
| S-G | Check valid and invalid requests and compare requested and measured opening in MuJoCo. | Pending | Pending |
| S-C | Check coordinated and sequential execution against run traces and independent measurements. | Pending | Pending |
| S-E | Replay stale and missing evidence. Hold agent inputs fixed while varying evaluator-only state. Inspect calls and verdicts. | Pending | Pending |
| S-O | Trace model and MCP calls for each skill and a combined job. Confirm that resolved jobs need no inspection call. Check observation revisions and run IDs across telemetry ticks. Exercise stale revisions and an unresolved run. Neither may lead to an unauthorized or duplicate submission. | Pending | Pending |

Compare the same prompts and starting scenes with and without guidance. Record invalid requests, model calls, time to first motion, time to verified completion and false success claims. Keep unsuccessful runs and report hardware results separately.

**N5 independent QA · PASS at `508a12ec9d223c2940e7df5eb5a3836079197cfd`.** N3/N4 regressions, typecheck, 18 offline tests and independent SDK and stdio probes passed. Isolated MuJoCo checks measured 158.1 mm for the single arm and 158.3 mm on each sequentially lifted arm against 160 mm goals. Independent stops produced newer holding feedback on both fixtures. SDK and MCP returned matching refusals for simultaneous lifts and grouped jaw commands.

**Jaw feedback limitation found during QA.** Two isolated bimanual fixtures reported completed jobs for separate jaw commands requesting 0.42, but the command records reported `stopped_short`. After one second the measured opening remained near −0.08. Telemetry returned `null` for the out-of-range value. Example run `bc82f522-926a-4e21-bfb8-141657cda771`. The requested opening was not verified. This is outside the N5 discovery change.

**N5 startup discovery.** On isolated MuJoCo servers, the normal stdio entry point exposed nine tools with native schemas for both single and named selections. Discovery worked before enablement. The single-arm [smoke test](../scripts/sim-smoke.ts) used ports 19792 and 19781 with the checkout root. Motion completed (`4cc61cba-c84d-470e-be1e-b835a0f359af`). A second client configured with only the URL discovered the same catalog and stopped the pending job (`0ea9355f-3669-491c-94cf-ae22dbaacd51`). Newer feedback showed holding.

The stock `server-bimanual.json` and MuJoCo plant used ports 19892 and 19881. With `RUA_ARM=right`, status reported right and native observation included both arms. With `RUA_ARMS=left,right`, per-arm previews, stops, run and trace inspection worked. RUA completed a gripper job with one step per jaw (`6b25f8fa-c683-4b87-a556-f511e4d4b092`) and successive lifts (`01b33ef0-6c92-4c69-8aba-fe0399ed07f7`). Measured tool heights reached 158.4 mm for 160 mm goals. Job completion alone does not verify jaw opening.

**Limits.** RUA required separate jaw steps. Concurrent lifts failed admission before execution with “The grouped path changed during clearance preparation”. The same refusal occurred through the SDK directly. MCP preserves the error and does not retry or split the job. Simultaneous motion and physical hardware remain unverified.

**N4 minimal helpers.** Typecheck and all 15 offline tests passed. The [stdio smoke](../scripts/sim-smoke.ts) ran on the default cube-free MuJoCo scene using isolated ports 19792 and 19781 and the checkout root. One motion completed (`140fa8e7-91a2-4b23-a37a-34ba9113c777`). During the next motion a second client read `moving` and called native `stop` without a run ID. The waiting job, inspected run, trace and command outcome all reported `stopped` (`6c64f988-d1e2-42ec-81af-1a415e02bc19`). A newer arm sample showed `holding`. This verifies the MCP path in simulation only. The [operator control](../README.md#stop-a-running-job) remains an integration requirement.

**N3 native tools.** Typecheck and 15 offline tests passed, including [direct SDK comparisons](../test/server.test.ts). Tests tied to the removed journal, authorization and transport policies were retired. On the default cube-free MuJoCo fixture the [stdio smoke](../scripts/sim-smoke.ts) used isolated ports 19792 and 19781 because the usual port was occupied. The test client used the matching URL and checkout root. It verified current and historical observations, preview, a completed motion (`1e59b114-c899-4b4a-a902-5590241c700b`), cancellation (`aeca9357-bf52-42c6-ae9d-8a40592df002`), stop (`d353570c-7ef2-417c-8595-a4e7012d5497`) and matching traces. The test driver used SDK history to find the active job by its unique purpose. A separate MCP call returned both telemetry images. Hardware, model selection and harness compatibility remain unverified.

**N2 execution wait.** In default MuJoCo, run `de90f7bb-f2df-4640-9f23-4bb2da317c7d` was pending at 300 ms. The same `run_job` call returned its completed run after 1.83 seconds with `resolved: true`. Pending status cleared without an `inspect_run` call. This checks the wait behavior only.

**N1 evidence at `81f0b7e`.** Typecheck and 45 offline tests passed. A direct stdio client used the default cube-free MuJoCo fixture on isolated ports 19792 and 19781. It called `observe_robot`, `preview_pose`, `read_telemetry`, `run_job` with only `purpose` and `steps`, `inspect_run` until resolved and a fresh `observe_robot`. The run `b49e22c3-8591-4814-87bd-39a2d6d33ed8` completed. The measured tool Z increased from 53.93 to 101.47 mm for a 50 mm raise. Final 3D error was 2.83 mm. This verifies the job interface only. No skill, model, harness or hardware acceptance is inferred.

Independent QA — Pending.

---

# v0.1 Implementation scope

## Simulator startup revision

The user requested a cube-free scene on 16 December 2026, then a settled clearance of 50 mm in place of the experimental 10 mm. The previous launcher at `058b8f3` added a red cube and inherited the unpowered rest pose.

| ID | Requirement and check | Evidence |
| --- | --- | --- |
| S1 | Start without the cube. On repeated enables the closed gripper's lowest collision surface should settle 50 mm above the floor with shoulder lift near −40°. | Two independent default-scene starts passed. After 1.5 s in holding, the test-only geometry observer measured 50.037 and 50.035 mm, shoulder angles −40.005° and −40.004°, and zero contacts. |
| S2 | Check the 50 mm raise, 50% opening and combined command through the existing controller. The startup pose must not lock any joint during execution. | Deferred. These motion commands were not run at the 50 mm startup clearance. |

Extend the pinned fixture launcher. Calibrate the simulator's initial configuration for gravity and support it only until first power. The independent observer computed clearance from the posed gripper collision geometry and floor plane after each simulated step. A physical setup check could measure that clearance against a calibrated floor. These geometry and contact readings were evaluation-only. The agent continues to receive camera, encoder and controller evidence. Keep the SDK and controller settings unchanged. Hardware behavior is unverified.

**Status** · Branch `observation` adds read-only telemetry. See the [telemetry acceptance checks](#telemetry-acceptance). Offline regression tests, MuJoCo smoke, and focused independent QA passed at `5553ab7`. Earlier independent QA verified the exclusive-lock response at `3b5016a` and 11 cases at `fc8cd84`. Operator-supervised physical SO-101 acceptance remains pending.

## Goal and planned work

Give an MCP client a dependable path to observe one configured RUA target, preview a pose, submit a job, and establish how the job ended. The local TypeScript MCP server runs over stdio and uses the TypeScript SDK 0.2.3 with the [pinned RUA revision](https://github.com/Hebbian-Robotics/rua/tree/16dd7f9dc4c574a74e7415308f77d19ddf89d397). The operator configures one target and its expected identity.

- Connect only to a local, self-hosted RUA deployment. RUA Cloud is outside the v0.1 scope.
- Expose the SDK tools `observe_robot`, `preview_pose`, `run_job`, and `stop`, plus target readiness and camera discovery, run inspection, cancellation, and trace lookup by run ID.
- Validate tool requests and deny new motion when target identity is unverified, the arm is disabled or required feedback is stale or unavailable. Hardware enablement remains an explicit operator action.
- Preserve available timestamps, frame identifiers, units, achieved state, and errors. Correlate submission, inspection, and trace with operation and run IDs. Reconcile an ambiguous submission before another move so a lost response cannot cause a blind retry.
- Service `stop` while a job or its result is pending. Distinguish a cancellation or stop request from a confirmed terminal outcome.

Use the [architecture](architecture.md) and [primitive inventory](primitives.md) for current behavior. Cube stacking is a separate harness benchmark and is described under [future ideas](proposed-future-change.md).

## Telemetry acceptance

Use `read_telemetry({})` for continuous sampling through the local MCP interface. Reuse the existing RUA SDK capture, target binding, joint and image checks, and status projection. Keep polling and admission policy in the caller. Use the [telemetry contract](architecture.md#read-only-telemetry) for field units and physical equivalents.

- Verify both configured JPEGs and their independent timing, measured arm and tool pose, readiness, and unknown opening and temperature behavior.
- Exercise failed capture, stale or invalid evidence, target mismatch, and interruption. Confirm malformed or unavailable results do not authorize dispatch. Hold allowed evidence fixed while varying hidden inputs and compare the telemetry result.
- Check that telemetry leaves authorization IDs and run state intact across success and failure. Retest the existing observation, submit, and interruption paths.
- Measure combined reads and control responsiveness on the pinned MuJoCo fixture. Hardware telemetry and calibration require separate verification.

At `31b5049`, the builder passed typecheck and 42 offline tests, including four [scripted stdio telemetry cases](../test/telemetry.test.ts). These cases cover configured views, physical-equivalent field projection, failed reads, preservation of a single-use authorization, and delivery of stop during an outstanding telemetry call.

An integration probe at `31b5049` used the pinned SO-101 MuJoCo fixture in holding mode and called `read_telemetry` over MCP stdio for 20 seconds. At a 100 ms target cadence and one outstanding read, the client received 199 distinct samples over 200 ticks, skipped one tick, and received no errors. Telemetry latency was 47.36 ms median, 68.08 ms p95, and 112.47 ms maximum. The probe also called `robot_status` concurrently on 40 ticks. Status latency was 4.73 ms p95 and 59.42 ms maximum. The simulated arm was disabled afterward. The probe issued no jobs and did not run Qwen.

## Acceptance and evidence

Run the checks through an MCP client over stdio. Record the MCP revision, RUA revision and SDK version, target identity, inputs, and resulting evidence for each environment. Redact credentials and keep camera data out of shared transcripts. Sign off only when all three rows have evidence. A simulator pass leaves hardware validation open.

| Environment | Required acceptance checks | Evidence and status |
| --- | --- | --- |
| Offline with scripted backend responses | Discover and call the tools through MCP. Verify the local deployment restriction, schema validation, target readiness and camera discovery, metadata preservation, and run ID correlation across inspection and trace. Exercise target mismatch, stale or incomplete feedback, invalid camera payloads, upstream timeout, and partial or lost replies. Verify no motion dispatch on failed preconditions, no duplicate submission after an ambiguous response, and delivery of stop while a job is pending. | **Passed on `5553ab7`.** Typecheck and 38 [server](../test/server.test.ts) and [evidence](../test/evidence.test.ts) tests passed on both Node.js versions. The five warning regressions failed before the correction and passed after it. |
| RUA MuJoCo | Discover the configured simulated arm and camera status. Observe, preview without moving, and submit a bounded job. Verify its terminal result against fresh observed state. Exercise cancellation and stop on separate runs and retrieve terminal records and traces by run ID. | **Passed on `5553ab7`.** [Simulator smoke evidence](#simulator-smoke-evidence) covers both cameras, preview, completed motion, cancellation, stop, and trace lookup through stdio. |
| Physical SO-101, operator-supervised | Confirm the configured arm and readiness. Verify that MCP cannot enable the arm and that motion requests are denied while it is disabled. After the operator enables the arm, observe feedback and camera status, preview without moving, and run an operator-approved bounded job. Exercise cancellation and stop on separate supervised runs and confirm the resulting states from fresh controller feedback. | Operator record, MCP transcript, observed and achieved state, terminal run records and trace references. **Pending.** |

### Offline integration evidence

RobHarness `3221297` exercised all nine tools through `runMcpExchange` with scripted model responses and a scripted RUA loopback fixture. The chain used the real MCP stdio server and local RUA SDK before the changes at `05cf8d9` and after them at `5553ab7`. It verified one job POST, JPEG content, structured results, and matching run and trace IDs. A separate offline probe advanced the clock by two seconds immediately after the SQLite dispatch claim. No POST occurred and no pending reservation remained.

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

At `5553ab7`, independent QA passed typecheck, 10 targeted tests, and eight lost-reply probes on Node.js 22.22.2. Warning and ID preservation, isolation between calls, and profile and inspection parity held. A truncated `stop` response caused a second `/commands` POST with the same operation ID in the scripted fixture. The [pinned SDK and server behavior](architecture.md#handling-pending-runs) explain the retry and deduplication. The probe did not establish duplicate controller execution.

### Simulator launch options

The current startup checks use the cube-free default. Use `--with-cube` for the optional camera scene. The previous launcher at `058b8f3` added the cube by default and passed typecheck and all 43 offline tests. The historical motion smoke below predates the calibrated 50 mm startup pose.

### Simulator smoke evidence

The [smoke script](../scripts/sim-smoke.ts) passed at `5553ab7` on Node.js 22.22.2 and 25.8.1 using instance `4c560894-1d5c-4e85-befa-790afe6ba52e`, the local [launcher](../scripts/sim-start.py), RUA source at `16dd7f9`, and TypeScript SDK 0.2.3. The fixture shut down cleanly. An earlier smoke run at `3b5016a` passed on both Node.js versions.

The representative trace and gripper evidence below is from `fc8cd84` on Node.js 22.22.2. Instance `46e95143-9a80-4f77-8610-b74caec5a8af` returned JPEGs for `sim_overview` and `sim_wrist`. The pose preview left the arm's last command ID unchanged. Each run returned a matching trace and a fresh holding sample after the recorded finish.

| Run and operation ID | Observed result | Command finish → feedback sample (Unix ns) |
| --- | --- | --- |
| `afc1fed6-944d-496c-9780-83ea218068ea` | Completed. Requested `[180, 0, 160]` mm and measured `[179.49, 0.35, 158.29]` mm after completion, about 1.8 mm from the request. | `1797270437692758000` → `1797270437897859000` |
| `1d705a7c-75a5-4e76-b6b1-90ab718937d9` | Cancellation recorded. The active move finished as stopped. | `1797270438155729000` → `1797270438356076000` |
| `d67e320f-58d3-4ff6-9c82-def40e66a691` | Stop confirmed. RUA recorded the move as stopped and newer holding feedback supported reconciliation. | `1797270438618102000` → `1797270438833227000` |

Separate stdio checks observed both 640×480 camera images and status while the simulated arm was disabled. With separate simulator enablement, gripper run `df02cf23-904e-4a5d-b18c-319b991428a0` requested an opening of 0.55 and returned an observed opening of 0.541. Its camera history returned eight images. After disabling the simulated arm, launcher shutdown left no listeners on the two fixture ports and removed its temporary socket directory.

## Primitive reuse

Reuse the matched RUA SDK for robot operations, observations, and execution records. Record **reuse**, **extend**, or **create** decisions for the MCP adapter and any supporting primitives against upstream source and existing workspace primitives. Update the [primitive inventory](primitives.md) with source links and verify coverage against the code and evidence before sign-off.
