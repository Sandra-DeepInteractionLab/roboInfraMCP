# Where the MCP server differs from RUA

17 December 2026 · [Scope](implementation-scope.md) · [Runtime architecture](architecture.md)

## Current behavior

MCP publishes ten tools. The four in [RUA’s default catalog][catalog] use one shared [SDK session](../src/robot.ts) with the configured local URL, arm and cameras. The SDK supplies the schemas, descriptions, validation, execution and result text. [MCP serialization](../src/tools.ts) preserves that text and error flag, encodes image bytes and passes the SDK data and flags in metadata. No local motion journal, custom network retry policy, readiness gate, revision injection or response classification runs on this path.

| RUA tool | What the caller gets |
| --- | --- |
| `observe_robot` | Current measured state and configured views, or retained job images from this SDK session. No local observation ID. |
| `preview_pose` | A projection or refusal for each candidate, without motion. Check the reported shortfall. Endpoint feasibility alone cannot establish path clearance. |
| `run_job` | RUA executes the supplied steps and waits for the job outcome. A completed motion can still end at an adjusted target. |
| `stop` | RUA’s arm stop with its default wait and native response. No run ID is required. |

## Six additional MCP tools for review

All six remain available. Each uses a RUA API but has a separate MCP definition. The table describes current behavior and the decision each helper raises. No new capabilities are proposed as requirements.

| Helper | What RUA provides | What MCP adds | Decision for review |
| --- | --- | --- | --- |
| `robot_status` | Instance, arm ownership, state and camera availability | Combines reads into a readiness verdict and blockers. Checks launch configuration, profile, controller, holding mode, faults, interlocks, five measured joints and sample age. | Useful for diagnostics. The verdict does not gate native commands. |
| `list_cameras` | Camera names and availability from `/cameras` | A no-argument tool returning the list. No pixels or freshness verdict. | Useful if the camera setup varies. Fixed camera clients may already know the names. |
| `read_telemetry` | One SDK observation capture | Requires exactly two configured views. Validates target, 1.5-second freshness and JPEGs. Returns selected feedback, pose, opening, timing and images. Missing temperature stays null. | Useful for continuous sensing. The client sets the cadence. Evaluate whether the two-camera restriction is necessary. |
| `inspect_run` | Run status and step records by ID | Checks arm and run identity. Adds `outcome` and `resolved`. Can reconcile an uncertain authority stop against newer measured holding feedback. | Useful for recovery. Decide whether to keep the extra interpretation of uncertain stops. |
| `inspect_trace` | Durable submission, rejection and execution records | Checks ID, configured instance and arm. Distinguishes rejection from incomplete history. Uses the same run interpretation when a run exists. | Useful for debugging and recovery after a missing live record. Consider operator-only access. |
| `cancel_run` | Cancellation by run ID | Confirms target, arm and nonterminal run. Returns a request receipt. Inspect the outcome to confirm cancellation. | Useful for a specific job when the caller knows its ID. Native `stop` targets the arm. |

**Active ID limitation.** The removed SQLite journal supplied the old pending ID. `pending_run_id` in status and telemetry now stays null, even during motion. The three ID-based helpers use RUA records and no longer require a local journal entry. The [smoke test](../scripts/sim-smoke.ts) locates its own active job through SDK history using a unique purpose. This lookup is test-only. There is no equivalent discovery tool in this MCP catalog.

**Evidence boundary.** The model can use camera pixels, measured joint and gripper feedback, forward kinematics and controller records. No hidden cube position, contact flag or evaluator verdict is supplied by the adapter. A successful job alone cannot verify grasp or placement. [Verification record](implementation-scope.md#verification)

## Historical baseline

The sections below describe the original comparison at MCP `8169fac` against `hebbian-rua@0.2.3` and [RUA 16dd7f9](https://github.com/Hebbian-Robotics/rua/tree/16dd7f9dc4c574a74e7415308f77d19ddf89d397). N3 supersedes the older custom policies for the four SDK tools. For the exact archived files, use `git show 8169fac:src/robot.ts` or the corresponding source path.

**After N1 at `81f0b7e`**, all four model input schemas match. A new MCP process can submit from preflight without a previous observation. An eligible explicit observation pins the arm revision and last command. A blocked or failed current read or a local interruption requires a new eligible observation. This binding is local policy. RUA checks the submitted expected revision. The removal also means that an unchanged arm revision can outlive the camera evidence used to plan a move. A revision cannot establish that objects in the scene stayed put. See [verification](implementation-scope.md#verification).

**After N2 at `4bdabce`**, `run_job` waits for the native execution result. MCP still formats the result, reconciles the journal and exposes inspection for recovery. The SDK controls the deadline for job completion reads so a long poll can exceed the local 10-second request limit. See the [current client flow](../README.md#run-a-job-and-read-its-result).

## What was native at the audit baseline?

The [default model catalog][catalog] has four tools. A structural comparison of the installed catalog with [MCP discovery](../src/tools.ts) found ten MCP tools. Only one upstream input schema changed. Removing the required `observation_id` property from `run_job` restores exact input parity. The descriptions of `observe_robot` and `run_job` changed too. Equal input schemas do not guarantee equal results.

| Tool | What our adapter changes |
| --- | --- |
| `observe_robot` | Reimplements current capture and history selection. Returns structured state, camera indices, blockers and, at baseline, a local authorization ID. |
| `preview_pose` | Reuses the SDK solver request and unit conversion. Intercepts the raw batch and returns projections, original arguments, IDs and units. No mandatory preview or reachability gate exists in MCP. |
| `run_job` | Reuses RUA parsing, units, step semantics and motion planning. Changes admission, retry and completion behavior detailed below. |
| `stop` | Uses the native stop operation with waiting disabled, local target checks and cross-process invalidation. A request receipt cannot confirm a physical stop. |
| `robot_status`, `list_cameras` | Extra tools. Combine or expose native state, instance, ownership and camera endpoints. Readiness and local pending status are MCP decisions. |
| `read_telemetry` | Extra tool and custom measurement format over the same SDK capture used for current observations. The polling interval belongs to the caller. |
| `inspect_run`, `inspect_trace`, `cancel_run` | Extra tools over native SDK operations. MCP restricts which IDs can be used and adds its own outcome and cancellation rules. |

## Historical custom rules and implementation inventory

### Motion submission and recovery

| Source | Baseline difference and consequence | Recommendation |
| --- | --- | --- |
| [Observation and submit](../src/robot.ts) | **N1.** A process-local UUID expires after 30 seconds and is consumed before submission. Starting another current capture clears the old ID even when capture fails. A historical read or telemetry read cannot issue it. [RUA accepts expected arm revisions][control] outside model arguments. | Remove the UUID lifecycle. Carry revision information through the SDK. A preflight revision alone cannot establish what the model saw. |
| [Readiness](../src/robot.ts) | Before calling RUA, MCP independently requires holding mode, no fault, trip, recovery issue, interlock or active command, fresh joints, configured cameras available, matching target and no local pending run. Checks include last command identity and interruption state. RUA also checks its own admission conditions. | Compare local refusals with native refusals. Preserve operator target selection. Identify which local checks actually add coverage before retiring them. |
| [Submission wrapper](../src/robot.ts) | Overrides `startJobExecution` and races the SDK wait against acceptance. Returns IDs and aborts the wait. The [default model tool][tools] waits, classifies the result and handles job images. A successful submission can still end in limited motion or failure. | Implemented in N2. The SDK waits and MCP returns the run outcome. |
| [Transport](../src/config.ts) | Global fetch replacement grants a single POST permit per job ID. Checks signal, generation, instance, journal claim and freshness at send. Normalizes network errors, suppressing SDK retries on those errors. Stop commands have no such POST permit. [Native transient retries][reference] reuse an operation ID and server instance for up to 30 seconds. | First candidate after N1 for simplification. Test dropped and truncated replies, same-ID replay, restart and interruption. Never replay an uncertain job with a new ID. |
| Journal (`8169fac:src/journal.ts`) | SQLite reserves one pending run per origin/controller/arm, persists request and instance IDs and dispatch state, and blocks later jobs until local reconciliation. The key spans restarts. A lost reply or an uninspected finished job can keep blocking motion after native arm ownership ends. SQLite busy limits and 5-second withdrawal retries are local. | Compare native durable run history and busy handling with local recovery after restart. Native deduplication requires knowing the original ID. Removing the journal loses that local lookup. |
| Interruption (`8169fac:src/journal.ts`) | Atomic token files invalidate other clients sharing a state directory. Stop invalidates local state before target validation and can bypass SQLite. Cancellation requires a known pending ID, can withdraw unsent work, and can fail on journal lock. Failed token publication adds a warning. | Test two clients, stop during preflight and cancellation before dispatch. RUA cannot cancel a request it has never received. |
| [Inspection](../src/robot.ts) | Local IDs only. Checks run ID and single-arm membership. Trace additionally checks original instance and rejects contradictory records. A durable rejection can release a reservation. HTTP 400/422 count as refused, other ambiguous submissions remain pending. | Separate access policy from RUA status reporting. Compare direct SDK lookup of runs created by other clients and before restart. |
| [Outcome interpretation](../src/robot.ts) | Adds `resolved`, promotes unknown step records to uncertainty and can reclassify an SDK-uncertain authority failure as stopped using matching command, finish time, newer holding feedback and step records. [Native jobOutcome][outcome] leaves authority failures uncertain. | Preserve the SDK verdict as primary. Report additional measurements separately. Evaluate how unresolved cases affect later jobs. |

### Sensor data, deployment and transport

| Source | Baseline difference and consequence | Recommendation |
| --- | --- | --- |
| [Target configuration](../src/config.ts) | One local IPv4 HTTP origin, explicit port, no redirects, 10-second fetch deadline and repeated instance verification. Requires absolute state/config paths, deployment mode, controller membership, profile and instance pin for verified operation. Camera names are unique and restricted. Stock SDK supports broader deployments. | Retain local-only operation and explicit target identity. Separate endpoint configuration from submission policy. |
| [Feedback](../src/evidence.ts) | Requires exactly five finite readings and five distinct nonempty joint names. [Timestamp checks](../src/robot.ts) reject future or older-than-1.5-second samples. Hardware needs a camera capture timestamp. Only verified simulation can use ordered recent retrieval times instead. | Treat as SO-101 evidence policy. Distinguish measurement freshness from native revision validity. |
| [Camera validation](../src/evidence.ts) | All configured cameras required, none optional. MCP validates canonical base64, JPEG markers and scan, 8 MiB cap, 4096 × 2160 pixel budget and Sharp decode with a two-second timeout. Applies to historical images too. SDK supports optional cameras. | Keep bounded decoding and explicit evidence provenance. Reassess which cameras each deployment actually requires. |
| [Telemetry](../src/robot.ts) | Exactly two views in configured order. Reject interrupted or incomplete captures and malformed poses. Restrict output to measured fields, check quaternion norm, map invalid opening and unavailable temperature to null. Can return evidence while unready. | Retain a read-only contract while required by clients. Compare against native capture before merging paths. Exclude evaluator-only geometry, contacts and object coordinates. |
| [Observation history](../src/robot.ts) | Uses last journal-dispatched run and fetches its history. Native tools track submissions and selected job images in the SDK session. MCP creates short-lived tool wrappers and supplies indexed JPEG blocks, raw state and metadata instead of the default formatted observation. | Test history ordering, failed submissions, session boundaries and what reaches the model. |
| [Server](../src/index.ts) and [tool catalog](../src/tools.ts) | Stdio tools only, single configured arm, default action set. Ajv validates before SDK parsing. Helper run IDs require UUID syntax. JSON is returned as structured data and text with image blocks. Local error mapping can hide native refusal details. No optional rehome or named multi-arm profile enabled. | Keep MCP serialization. Compare error detail and avoid duplicating schema logic. Distinguish optional SDK features from defaults. |
| [Launcher](../scripts/sim-start.py) and [smoke](../scripts/sim-smoke.ts) | Pinned clean fixture checks, local-only ports, environment exclusions, temporary sockets, custom start angles, support until first powered target and optional red cube. Smoke adds specific preview, observation, speed, interruption and timing checks. | Keep fixture and test assumptions separate from runtime requirements. The extra observation after preview is a test choice. |

## Original migration checks

1. Compare the discovered schemas with the installed SDK. Run the same stdio cases with and without a preceding observation. Inspect forwarded revisions and test a revision change. Confirm telemetry cannot silently replace the planning revision.
2. Coordinate the client change separately. At RobHarness `3553b79`, `src/robot/jobBatch.ts` requires the old field at setup and removes it from model arguments. Other observation adapters also expect it. The old client and the new server are incompatible.
3. Verify native waiting and recovery for limited motion, refused jobs and missing replies. Measure model calls and time to verified completion. Keep physical outcomes separate from controller status. Do not infer hardware behavior from offline fixtures.

[catalog]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/tool-catalog.ts
[tools]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/robot-tools.ts
[control]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/control-model.md
[reference]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/docs/reference.md
[outcome]: https://github.com/Hebbian-Robotics/rua/blob/16dd7f9dc4c574a74e7415308f77d19ddf89d397/typescript-client/src/job-outcome.ts
