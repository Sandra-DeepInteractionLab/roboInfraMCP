import { Ajv } from "ajv";
import type { RobotToolResult } from "hebbian-rua";
import type { Tool, CallToolResult } from "@modelcontextprotocol/sdk/types.js";

const uuid = { type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" };
function helper(name: string, description: string, run = false): Tool {
  return { name, description, inputSchema: {
    type: "object", additionalProperties: false,
    properties: run ? { run_id: uuid } : {}, required: run ? ["run_id"] : [],
  } };
}

export const helpers: Tool[] = [
  helper("robot_status", "Read the configured target and motion blockers."),
  { ...helper("read_telemetry", "Read current arm feedback and both configured views without issuing a command."),
    annotations: { readOnlyHint: true } },
  helper("list_cameras", "List local RUA cameras and their availability."),
  helper("inspect_run", "Read a submitted run and reconcile a terminal outcome before moving again.", true),
  helper("cancel_run", "Request cancellation by run ID. Inspect the run to confirm the outcome.", true),
  helper("inspect_trace", "Read the durable execution trace for a submitted run.", true),
];

const ajv = new Ajv({ strict: false, ownProperties: true, strictNumbers: true });
const validators = new Map(helpers.map(t => [t.name, ajv.compile(t.inputSchema)]));
export function validHelper(name: string, args: Record<string, unknown>) {
  return validators.get(name)?.(args) === true;
}

// Keep RUA's model text intact. The host can read raw units and execution
// flags from metadata without sending a second copy to the model.
export function nativeReply(result: RobotToolResult): CallToolResult {
  const { text, cameras = {}, data, halt, interrupted, jobOutcome, isError } = result;
  return {
    content: [
      { type: "text", text },
      ...Object.entries(cameras).map(([name, bytes]) => ({
        type: "image" as const, data: Buffer.from(bytes).toString("base64"), mimeType: "image/jpeg", _meta: { name },
      })),
    ],
    isError,
    _meta: { data, halt, interrupted, cameraNames: Object.keys(cameras), jobOutcome },
  };
}
