import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { DEFAULT_RUA_URL, type RuaClient } from "hebbian-rua";
import { z } from "zod";

export class StartupError extends Error {}
export type Config = ReturnType<typeof configuration>;

export function configuration(env: NodeJS.ProcessEnv) {
  const url = env.RUA_API_URL ?? DEFAULT_RUA_URL;
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(url)) {
    throw new Error("RUA_API_URL must be http://127.0.0.1:<port>");
  }
  const origin = new URL(url).origin;
  const deployment = z.enum(["simulator", "hardware"]).parse(env.RUA_DEPLOYMENT ?? "simulator");
  const name = z.string().trim().min(1);
  const controller = name.optional().parse(env.RUA_CONTROLLER);
  if (env.RUA_ARM !== undefined && env.RUA_ARMS !== undefined) {
    throw new StartupError("Set just one of RUA_ARM or RUA_ARMS.");
  }
  const arms = env.RUA_ARM !== undefined ? [env.RUA_ARM.trim()] : env.RUA_ARMS?.split(",").map(a => a.trim());
  if (arms && (arms.some(a => !a || a.includes(",")) || new Set(arms).size !== arms.length)) {
    throw new StartupError("Specify unique nonempty arm names in RUA_ARM or RUA_ARMS.");
  }
  const profile = name.optional().parse(env.RUA_PROFILE);
  const instance = name.optional().parse(env.RUA_INSTANCE_ID);
  const cameras = env.RUA_CAMERAS ? env.RUA_CAMERAS.split(",").map(c => c.trim()) : [];
  if (new Set(cameras).size !== cameras.length || cameras.some(c => !/^[a-z0-9_]{1,40}$/.test(c))) {
    throw new Error("RUA_CAMERAS must contain unique comma-separated camera names");
  }
  const path = env.RUA_SERVER_CONFIG;
  if (path && !isAbsolute(path)) throw new Error("RUA_SERVER_CONFIG must be absolute");
  return { origin, deployment, controller, arms, profile, instance, cameras, path };
}

export async function discover(client: RuaClient, config: Config) {
  const [inventory, description] = await Promise.all([client.listArms(), client.describeRobot()]).catch(() => {
    throw new StartupError("Cannot read RUA inventory. Check that the local server is running at " + config.origin + ".");
  });
  if (!inventory.length) throw new StartupError("RUA reported no arms.");
  const available = inventory.map(a => a.id);
  if (!config.arms && available.length > 1) {
    throw new StartupError("Multiple RUA arms. Set RUA_ARM or RUA_ARMS from: " + available.join(", "));
  }
  const arms = config.arms ?? available;
  const arm = arms[0];
  const primary = inventory.find(a => a.id === arm);
  if (!primary || arms.some(id => !available.includes(id))) {
    throw new StartupError("Unknown arm selection. Available RUA arms: " + available.join(", "));
  }
  const controller = config.controller ?? primary.controller_id;
  const profile = config.profile ?? description.robot;
  const cameras = config.cameras.length ? config.cameras : (description.cameras ?? []).map(camera => camera.name);

  // RUA does not expose its plant mode over HTTP. Pair the operator's launch
  // configuration with an independently pinned process ID, never a camera name.
  let configured = false;
  if (config.path) {
    const file = JSON.parse(readFileSync(config.path, "utf8"));
    const group = file.controllers?.[controller];
    configured = !!file.arms?.[arm] && group?.deployment?.mode === config.deployment
      && Array.isArray(group.arms) && group.arms.includes(arm);
  }
  return { ...config, controller, arms, arm, profile, cameras, configured };
}
