import { setTimeout as sleep } from "node:timers/promises";
import {
  createRobotTools, createRuaClient, jobOutcome,
  robotStateSchema, cameraListingSchema, serverInstanceSchema, ruaRequest, RuaHttpError,
  type ArmState, type JobRun, type ObservationFrameSchemaType, type PosePreviewBatchResponseSchemaType,
  type RobotState, type RuaClient,
} from "hebbian-rua";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Config, restrictTransport } from "./config.ts";
import { hasJointFeedback, validJpeg } from "./evidence.ts";
import { openJournal } from "./journal.ts";
import { valid } from "./tools.ts";

type Data = Record<string, unknown>;
type Observation = { revision: number; commandId?: string; instance: string; token: string };
type Frame = ObservationFrameSchemaType;
const maxFeedbackAgeMs = 1500;
const units = { position: "m", angle: "rad", opening: "fraction", pose_frame: "RUA world" };

function reply(data: Data, images: string[] = [], isError = false): CallToolResult {
  return {
    structuredContent: data,
    content: [
      { type: "text", text: JSON.stringify(data) },
      ...images.map(data => ({ type: "image" as const, data, mimeType: "image/jpeg" })),
    ],
    isError,
  };
}
function failure(error: string, details: Data = {}) {
  return reply({ error, ...details }, [], true);
}

function readiness(state: RobotState, arm?: ArmState) {
  const blockers: string[] = [];
  if (!arm) return ["arm_missing"];
  if (arm.mode !== "holding") blockers.push("arm_" + arm.mode);
  if (arm.fault || arm.active_trip || arm.recovery_issue || arm.interlocks.length || arm.active_command) {
    blockers.push("arm_blocked");
  }
  if (!hasJointFeedback(state, arm) || !fresh(arm.sampled_unix_nano)) blockers.push("feedback_unavailable_or_stale");
  return blockers;
}

function fresh(timestamp: string | null | undefined) {
  if (!timestamp || !/^\d+$/.test(timestamp)) return false;
  const age = Date.now() - Number(BigInt(timestamp) / 1_000_000n);
  return age >= 0 && age <= maxFeedbackAgeMs;
}

// MuJoCo renders on request. Its retrieval window bounds the render time,
// while on physical hardware only the actual capture time is evidence.
function frameEvidence(image: Frame, simulator: boolean) {
  if (image.captured_at_unix_ns != null) return fresh(image.captured_at_unix_ns) ? "capture" : null;
  const [start, end] = image.retrieved_between_unix_seconds;
  const now = Date.now();
  return simulator && Number.isFinite(start) && Number.isFinite(end) &&
    start <= end && end * 1000 <= now && now - start * 1000 <= maxFeedbackAgeMs ? "simulator_retrieval" : null;
}

function finishState(run: JobRun) {
  const kind = jobOutcome(run).kind;
  const uncertain = kind === "uncertain" || run.steps.flat().some(r => r.record.phase.kind === "outcome_unknown");
  return { outcome: uncertain ? "uncertain" : kind,
    resolved: !uncertain && ["completed", "canceled", "stopped"].includes(run.phase.state) };
}

export function robot(config: Config, permitJob: ReturnType<typeof restrictTransport>) {
  const { origin, arm, controller, cameras } = config;
  const client = createRuaClient(origin);
  const journal = openJournal(config);
  // A new client can submit from preflight. Once it observes, never silently
  // substitute a newer revision for stale or interrupted evidence.
  let observation: Observation | null | undefined;
  let generation = 0;
  function invalidate() {
    generation++;
    observation = null;
  }
  const instance = async () => serverInstanceSchema.parse(await ruaRequest(origin + "/instance")).id;
  const cameraList = async () => cameraListingSchema.array().parse(await ruaRequest(origin + "/cameras"));
  const state = async () => robotStateSchema.parse(await ruaRequest(origin + "/state"));
  const selected = (s: RobotState) => s.arms.find(a => a.arm === arm);

  async function identity() {
    const [id, arms] = await Promise.all([instance(), client.listArms()]);
    const owned = arms.some(a => a.controller_id === controller && a.id === arm);
    const verified = owned && config.configured && config.instance === id;
    return { id, matches: (current: RobotState) => verified && !!config.profile && current.robot === config.profile };
  }

  async function controlTarget() {
    if (!config.profile || !config.instance || !config.configured) return;
    const [target, current] = await Promise.all([identity(), state()]);
    if (target.matches(current) && selected(current)) return current;
  }

  // An authority change alone is inconclusive. Reconcile only a measured
  // stop of one move with a newer idle sample from the original controller.
  async function confirmedStop(run: JobRun, originalInstance: string) {
    if (run.phase.state !== "stopped" || run.phase.failure.stage !== "authority" ||
        originalInstance !== config.instance || run.phase.failure.step !== run.steps.length - 1) return;
    if (!run.steps.every((step, index) => step.length > 0 && step.every(entry =>
      entry.arm === arm && entry.record.phase.kind === "finished" &&
      entry.record.phase.completion.outcome === (index === run.steps.length - 1 ? "stopped" : "completed")
    ))) return;
    const final = run.steps.at(-1);
    if (final?.length !== 1) return;
    const { command_id, command, phase } = final[0].record;
    if (!command_id || command.kind !== "move" || phase.kind !== "finished" || !phase.achieved?.joints.length) return;
    const current = await controlTarget().catch(() => undefined);
    if (!current) return;
    const live = selected(current);
    const last = live?.last_command;
    const finished = phase.completion.finished_unix_nano;
    if (!live?.sampled_unix_nano || readiness(current, live).length || last?.command_id !== command_id ||
        phase.achieved.joints.length !== live.measured_joints.length ||
        last.command.kind !== "move" || last.phase.kind !== "finished" ||
        last.phase.completion.outcome !== "stopped" || last.phase.completion.finished_unix_nano !== finished ||
        BigInt(live.sampled_unix_nano) <= BigInt(finished)) return;
    return { command_id, finished_unix_nano: finished, sampled_unix_nano: live.sampled_unix_nano, mode: live.mode };
  }

  async function resolveInspection(run: JobRun, originalInstance: string) {
    const result = finishState(run);
    if (result.outcome !== "uncertain") return result;
    const reconciliation = await confirmedStop(run, originalInstance);
    return reconciliation
      ? { sdk_outcome: result.outcome, outcome: "stopped", resolved: true, reconciliation }
      : result;
  }

  async function reportRun(run_id: string, run: JobRun, originalInstance: string, evidence: Data) {
    if (run.id !== run_id || run.arms.length !== 1 || run.arms[0] !== arm ||
        run.steps.some(step => step.some(entry => entry.arm !== arm))) return failure("run_mismatch", { run_id });
    const result = await resolveInspection(run, originalInstance);
    if (result.resolved) journal.finish(run_id);
    return reply({ run_id, ...evidence, units, ...result });
  }

  async function status() {
    const [target, current, available] = await Promise.all([
      identity(), state(), cameras.length ? cameraList() : [],
    ]);
    const live = selected(current);
    const blockers = readiness(current, live);
    if (!target.matches(current)) blockers.push("target_unverified");
    if (cameras.some(name => !available.some(c => c.name === name && c.available))) blockers.push("camera_unavailable");
    return statusFields(target.id, current, live, blockers);
  }

  function statusFields(instanceId: string, current: RobotState, live: ArmState | undefined, blockers: string[]) {
    const pending = journal.pending();
    if (pending) blockers.push("inspect_pending_run");
    return {
      instance_id: instanceId, profile: current.robot, controller, arm, mode: live?.mode,
      configured_deployment: config.deployment, ready: !blockers.length, blockers,
      revision: live?.revision, sampled_unix_nano: live?.sampled_unix_nano,
      last_command_id: live?.last_command?.command_id, pending_run_id: pending ?? null,
    };
  }

  function capture(signal: AbortSignal) {
    return client.captureObservation({
      arms: [arm], required_cameras: [...cameras], optional_cameras: [],
    }, signal);
  }

  // Read only. Unlike observe(), this must never supersede the observed revision,
  // even when validation fails or a stop overlaps the capture.
  async function telemetry(signal: AbortSignal) {
    if (cameras.length !== 2) return failure("two_cameras_required");
    const token = journal.generation();
    const target = await identity();
    const captured = await capture(signal);
    if (captured.status !== "observation_captured") return failure("telemetry_unavailable");
    const { state: current, cameras: views } = captured;
    const live = selected(current);
    if (!target.matches(current) || current.arms.length !== 1 || !live) return failure("target_unverified");
    if (Object.keys(views).length !== cameras.length ||
        !cameras.every(name => Object.hasOwn(views, name))) return failure("camera_unavailable");
    const images = cameras.map(name => views[name].jpeg_base64);
    if (!(await Promise.all(images.map(validJpeg))).every(Boolean)) return failure("invalid_camera_image");

    const blockers = readiness(current, live);
    if (blockers.includes("feedback_unavailable_or_stale")) return failure("feedback_unavailable_or_stale");
    const records = cameras.map((name, image_index) => {
      const frame = views[name];
      return { name, image_index, captured_at_unix_ns: frame.captured_at_unix_ns ?? null,
        retrieved_between_unix_seconds: frame.retrieved_between_unix_seconds,
        freshness_source: frameEvidence(frame, config.deployment === "simulator") };
    });
    if (records.some(r => !r.freshness_source || r.retrieved_between_unix_seconds.length !== 2 ||
        r.retrieved_between_unix_seconds[0] > r.retrieved_between_unix_seconds[1])) {
      return failure("camera_unavailable_or_stale");
    }
    if (signal.aborted || token !== journal.generation()) return failure("telemetry_interrupted");
    const { mode, revision, sampled_unix_nano, measured_joints, gripper_opening, tool, last_command } = live;
    if (tool && (tool.position.length !== 3 || tool.quaternion.length !== 4 ||
        Math.abs(Math.hypot(...tool.quaternion) - 1) >= 1e-4)) return failure("invalid_tool_pose");
    // Only measured feedback and its forward kinematics. Temperature has
    // no mapped hardware reading in the current SDK.
    const sample = { arm, mode, revision, sampled_unix_nano, measured_joints,
      gripper_opening: gripper_opening != null && gripper_opening >= 0 && gripper_opening <= 1 ? gripper_opening : null,
      gripper_motor_temperature_c: null,
      tool: tool ? { position: tool.position, quaternion: tool.quaternion } : null,
      last_command: last_command ? { command_id: last_command.command_id } : null };
    return reply({ source: "telemetry", units, cameras: records,
      status: { ...statusFields(target.id, current, live, blockers), last_command_id: last_command?.command_id ?? null },
      state: { robot: current.robot, joint_names: current.joint_names, arms: [sample] } }, images);
  }

  async function observe(args: Data, signal: AbortSignal) {
    const token = args.source === "last_job_run" ? "" : journal.generation();
    await sleep(Number(args.wait_seconds ?? 0) * 1000, undefined, { signal });
    const images: string[] = [];
    function frame({ jpeg_base64, ...metadata }: Frame) {
      return { ...metadata, image_index: images.push(jpeg_base64) - 1 };
    }
    if (args.source === "last_job_run") {
      const run_id = journal.latest();
      if (!run_id) return failure("no_previous_job");
      const history = await client.getJobCameraHistory?.(run_id, signal);
      if (!history) return failure("history_unavailable", { run_id });
      for (const { frame } of history.images) {
        if (!await validJpeg(frame.jpeg_base64)) return failure("invalid_camera_image");
      }
      const frames = history.images.map(item => ({ ...item, frame: frame(item.frame) }));
      return reply({ source: "last_job_run", run_id, ...history, images: frames }, images);
    }
    invalidate();
    const start = generation;
    const target = await identity();
    const captured = await capture(signal);
    if (captured.status !== "observation_captured") return failure(captured.status, { detail: captured });
    for (const image of Object.values(captured.cameras)) {
      if (!await validJpeg(image.jpeg_base64)) return failure("invalid_camera_image");
    }
    const live = selected(captured.state);
    const blockers = readiness(captured.state, live);
    const verified = target.matches(captured.state);
    if (!verified) blockers.push("target_unverified");
    const simulator = verified && config.deployment === "simulator";
    const records = Object.entries(captured.cameras).map(([name, image]) => ({
      name, ...frame(image), freshness_source: frameEvidence(image, simulator),
    }));
    if (cameras.some(c => !captured.cameras[c]?.jpeg_base64 ||
        !records.some(record => record.name === c && record.freshness_source))) blockers.push("camera_unavailable_or_stale");
    if (start !== generation || token !== journal.generation() || journal.pending()) {
      blockers.push("observation_superseded_or_job_pending");
    }
    if (live && !blockers.length) {
      observation = { token, revision: live.revision, commandId: live.last_command?.command_id, instance: target.id };
    }
    return reply({ source: "current", state: captured.state, units, cameras: records, blockers }, images);
  }

  async function preview(args: Data, request: string, signal: AbortSignal) {
    let batch: PosePreviewBatchResponseSchemaType | undefined;
    // The SDK maps model units into SI. Retain the original reply including
    // candidate IDs, which its concise model formatter would otherwise omit.
    const connection: RuaClient = { ...client, async previewPoses(...input) {
      batch = await client.previewPoses(...input);
      return batch;
    } };
    const view = createRobotTools({ arm, connection, signal });
    try {
      const [result] = await view.execute([{ name: "preview_pose", id: request, arguments: args }]);
      return result.isError || !batch ? failure("preview_failed")
        : reply({ ...batch, requested: args, units });
    } finally { view.close(); }
  }

  async function submit(args: Data, request: string, signal: AbortSignal) {
    const saved = observation;
    const checkedGeneration = generation;
    const token = saved?.token ?? journal.generation();
    const now = await status();
    if (!now.ready || now.revision === undefined) return failure("motion_blocked", now);
    if (saved === null || checkedGeneration !== generation || token !== journal.generation() ||
        (saved && (saved.instance !== now.instance_id || saved.revision !== now.revision ||
          saved.commandId !== now.last_command_id))) {
      return failure("stale_observation");
    }
    const revision = saved?.revision ?? now.revision;
    const result = Promise.withResolvers<CallToolResult>();
    const wait = new AbortController();
    let dispatched: string | undefined;

    // The native tool calls handle.wait(). Return the validated run before
    // optional image retrieval and model formatting can obscure its outcome.
    const connection: RuaClient = { ...client, async startJobExecution(job, purpose, capture, options) {
      const id = options?.operationId;
      const stillValid = () => !signal.aborted && checkedGeneration === generation &&
        token === journal.generation() && fresh(now.sampled_unix_nano);
      if (!id || !stillValid()) throw new Error("Submission preempted");
      const reservation = journal.reserve(id, request, now.instance_id);
      if (!reservation) throw new Error("Submission preempted");
      const revoke = permitJob(id, () => {
        if (!stillValid() || !reservation.claim() || !stillValid()) return false;
        dispatched = id;
        return true;
      });
      const handle = await client.startJobExecution(job, purpose, capture, options).catch(error => {
        if (dispatched && error instanceof RuaHttpError) {
          // RUA's 409 can denote a previously submitted operation. Keep it
          // pending until a durable rejection or terminal record is inspected.
          const refused = [400, 422].includes(error.status);
          if (refused) journal.finish(id);
          result.resolve(failure(refused ? "submission_refused" : "submission_unknown", {
            operation_id: id, run_id: id, http_status: error.status,
            next: refused ? "inspect_trace(run_id), then check the job and observe again" : "inspect_run_or_trace",
          }));
        }
        throw error;
      }).finally(async () => {
        revoke();
        // A failed SDK instance read never reached the POST. Once transport
        // claimed dispatch, only positive RUA evidence can clear the journal.
        if (!dispatched) await reservation.withdrawUnsent();
      });
      if (handle.id !== id) throw new Error("Run ID mismatch");
      return { ...handle, async wait(options) {
        try {
          const run = await handle.wait(options);
          result.resolve(await reportRun(id, run, now.instance_id, { operation_id: id, status: run.phase.state, run }));
          return run;
        } catch (error) {
          result.resolve(failure("wait_failed", {
            operation_id: id, run_id: id, resolved: false, next: "inspect_run_or_trace",
          }));
          throw error;
        }
      } };
    } };
    const view = createRobotTools({ connection, arm, cameras, signal: AbortSignal.any([signal, wait.signal]) });
    try {
      const execution = view.execute([{ id: request, name: "run_job", arguments: args }],
        { [arm]: revision });
      return await Promise.race([result.promise, execution.then(() => dispatched
        ? failure("submission_unknown", { operation_id: dispatched, run_id: dispatched })
        : failure("job_not_submitted", { pending_run_id: journal.pending() }))]);
    } finally {
      wait.abort();
      view.close();
    }
  }

  async function call(name: string, args: Data, request: string, signal: AbortSignal) {
    if (!valid(name, args)) return failure("invalid_tool_or_arguments");
    // Keep publication failures local to this call, including lost replies.
    const peer: { warning?: string } = {};
    function interruptPeers() {
      if (!journal.interrupt()) peer.warning = "peer_invalidation_failed";
    }
    try {
      if (name === "robot_status") return reply(await status());
      if (name === "list_cameras") return reply({ cameras: await cameraList() });
      if (name === "read_telemetry") return await telemetry(signal);
      if (name === "observe_robot") return await observe(args, signal);
      if (name === "preview_pose") return await preview(args, request, signal);
      if (name === "run_job") return await submit(args, request, signal);
      if (name === "stop") {
        invalidate();
        if (!(await controlTarget())) return failure("target_unverified");
        interruptPeers();
        const answer = await client.arm(arm, { waitForOutcome: false }).stop();
        return reply({ status: answer.status === "accepted" ? "requested" : "refused", answer,
          ...peer }, [], answer.status === "refused");
      }
      const run_id = String(args.run_id);
      const originalInstance = journal.instance(run_id);
      if (!originalInstance) return failure("unknown_run");
      if (name === "cancel_run") {
        invalidate();
        if (!(await controlTarget())) return failure("target_unverified");
        if (journal.pending() !== run_id) return failure("run_not_pending");
        interruptPeers();
        if (await journal.cancelUnsent(run_id)) return reply({ status: "not_submitted", run_id, ...peer });
        await client.cancelJobRun(run_id);
        return reply({ status: "requested", run_id, ...peer });
      }
      if (name !== "inspect_run" && name !== "inspect_trace") return failure("unknown_tool");
      const trace = name === "inspect_trace" ? await client.inspectExecutionTrace(run_id) : undefined;
      if (trace && (trace.run_id !== run_id || trace.server_instance_id !== originalInstance ||
          (trace.rejection && trace.run))) return failure("trace_mismatch");
      if (trace && !trace.run) {
        if (!trace.rejection) return reply({ run_id, trace, units, resolved: false });
        journal.finish(run_id);
        return reply({ run_id, trace, units, outcome: "refused", resolved: true });
      }
      const run = trace?.run ?? await client.inspectRun(run_id);
      return await reportRun(run_id, run, originalInstance, trace ? { trace } : { run });
    } catch (error) {
      // Never retry the failing journal read just to format an error.
      const details: Data = { tool: name, ...peer };
      if (typeof args.run_id === "string") details.run_id = args.run_id;
      if (error instanceof Error && "code" in error && error.code === "ERR_SQLITE_ERROR") {
        return failure("journal_unavailable", details);
      }
      // Preserve the original RUA failure when pending status is unknowable.
      try { details.pending_run_id = journal.pending() ?? null; }
      catch {
        if (peer.warning) details.warnings = [peer.warning, "journal_unavailable"];
        else details.warning = "journal_unavailable";
      }
      return failure("rua_request_failed", details);
    }
  }
  return { call, close() { client.close(); journal.close(); } };
}
