import {
  createRobotTools, createRuaClient, jobOutcome,
  robotStateSchema, cameraListingSchema, serverInstanceSchema, ruaRequest,
  type ArmState, type JobRun, type ObservationFrameSchemaType,
  type RobotState,
} from "hebbian-rua";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Config } from "./config.ts";
import { hasJointFeedback, validJpeg } from "./evidence.ts";
import { helpers, nativeReply, validHelper } from "./tools.ts";

type Data = Record<string, unknown>;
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

export function robot(config: Config) {
  const { origin, arm, controller, cameras } = config;
  const client = createRuaClient(origin);
  const native = createRobotTools({ connection: client, arm, cameras });
  const tools: Tool[] = [
    ...native.tools.map(({ name, description, parameters }) => ({
      name, description, inputSchema: parameters as Tool["inputSchema"],
    })),
    ...helpers,
  ];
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
  async function confirmedStop(run: JobRun, originalInstance: string | undefined) {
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

  async function resolveInspection(run: JobRun, originalInstance: string | undefined) {
    const result = finishState(run);
    if (result.outcome !== "uncertain") return result;
    // A retained run can predate this controller. Only the server trace
    // identifies its original instance after an MCP restart.
    if (!originalInstance && run.phase.state === "stopped" && run.phase.failure.stage === "authority") {
      const trace = await client.inspectExecutionTrace(run.id).catch(() => undefined);
      if (trace?.run_id === run.id && trace.run && !trace.rejection && matchesRun(trace.run, run.id)) {
        originalInstance = trace.server_instance_id;
      }
    }
    const reconciliation = await confirmedStop(run, originalInstance);
    return reconciliation
      ? { sdk_outcome: result.outcome, outcome: "stopped", resolved: true, reconciliation }
      : result;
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
    return {
      instance_id: instanceId, profile: current.robot, controller, arm, mode: live?.mode,
      configured_deployment: config.deployment, ready: !blockers.length, blockers,
      revision: live?.revision, sampled_unix_nano: live?.sampled_unix_nano,
      last_command_id: live?.last_command?.command_id, pending_run_id: null,
    };
  }

  function capture(signal: AbortSignal) {
    return client.captureObservation({
      arms: [arm], required_cameras: [...cameras], optional_cameras: [],
    }, signal);
  }

  async function telemetry(signal: AbortSignal) {
    if (cameras.length !== 2) return failure("two_cameras_required");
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
    if (signal.aborted) return failure("telemetry_interrupted");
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

  function matchesRun(run: JobRun, id: string) {
    return run.id === id && run.arms.length === 1 && run.arms[0] === arm &&
      run.steps.every(step => step.every(entry => entry.arm === arm));
  }

  async function call(name: string, args: Data, request: string, signal: AbortSignal) {
    if (native.tools.some(tool => tool.name === name)) {
      const [result] = await native.execute([{ id: request, name, arguments: args }]);
      return nativeReply(result);
    }
    if (!validHelper(name, args)) return failure("invalid_tool_or_arguments");
    try {
      if (name === "robot_status") return reply(await status());
      if (name === "list_cameras") return reply({ cameras: await cameraList() });
      if (name === "read_telemetry") return await telemetry(signal);

      const run_id = String(args.run_id);
      const trace = name === "inspect_trace" ? await client.inspectExecutionTrace(run_id) : undefined;
      if (trace && (trace.run_id !== run_id || trace.server_instance_id !== config.instance ||
          (trace.rejection && trace.run))) return failure("trace_mismatch");
      if (trace && !trace.run) {
        const source = trace.submission.request;
        if (source.kind !== "source" || !source.job.steps.length || source.job.steps.some(step =>
          Object.keys(step.arms).length !== 1 || !Object.hasOwn(step.arms, arm))) return failure("trace_mismatch");
        if (!trace.rejection) return reply({ run_id, trace, units, resolved: false });
        return reply({ run_id, trace, units, outcome: "refused", resolved: true });
      }
      const run = trace?.run ?? await client.inspectRun(run_id);
      if (!matchesRun(run, run_id)) return failure("run_mismatch");
      if (name === "cancel_run") {
        if (!(await controlTarget())) return failure("target_unverified");
        if (["completed", "stopped", "canceled"].includes(run.phase.state)) return failure("run_not_pending");
        await client.cancelJobRun(run_id);
        return reply({ status: "requested", run_id });
      }
      const evidence = trace ? { trace } : { run };
      return reply({ run_id, ...evidence, units, ...await resolveInspection(run, trace?.server_instance_id) });
    } catch {
      return failure("rua_request_failed", { tool: name, run_id: args.run_id });
    }
  }
  return { tools, call, close() { native.close(); client.close(); } };
}
