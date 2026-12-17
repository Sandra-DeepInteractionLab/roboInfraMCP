import { Ajv } from "ajv";
import { createRobotToolCatalog } from "hebbian-rua";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

const uuid = { type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$" };
function helper(name: string, description: string, run = false): Tool {
  return { name, description, inputSchema: {
    type: "object", additionalProperties: false,
    properties: run ? { run_id: uuid } : {}, required: run ? ["run_id"] : [],
  } };
}

export const tools: Tool[] = [
  helper("robot_status", "Read the configured target, motion blockers and pending run ID."),
  { ...helper("read_telemetry", "Read current arm feedback and both configured views without changing the observed revision."),
    annotations: { readOnlyHint: true } },
  helper("list_cameras", "List local RUA cameras and their availability."),
  ...createRobotToolCatalog().tools.map(({ name, description, parameters }): Tool => {
    if (name === "run_job") description = "Returns a run_id on acceptance. Call inspect_run to verify completion. " + description;
    return { name, description, inputSchema: parameters as Tool["inputSchema"] };
  }),
  helper("inspect_run", "Read a submitted run and reconcile a terminal outcome before moving again.", true),
  helper("cancel_run", "Request cancellation by run ID. Inspect the run to confirm the outcome.", true),
  helper("inspect_trace", "Read the durable execution trace for a submitted run.", true),
];

// The SDK catalog includes nested $defs, unions and units. Validate the
// actual advertised schema rather than maintaining a second model contract.
const ajv = new Ajv({ strict: false, ownProperties: true, strictNumbers: true });
const validators = new Map(tools.map(t => [t.name, ajv.compile(t.inputSchema)]));
export function valid(name: string, args: Record<string, unknown>) {
  return validators.get(name)?.(args) === true;
}
