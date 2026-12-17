import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { DEFAULT_RUA_URL } from "hebbian-rua";
import { z } from "zod";

export type Config = ReturnType<typeof configuration>;

export function configuration(env: NodeJS.ProcessEnv) {
  const url = env.RUA_API_URL ?? DEFAULT_RUA_URL;
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(url)) {
    throw new Error("RUA_API_URL must be http://127.0.0.1:<port>");
  }
  const origin = new URL(url).origin;
  const deployment = z.enum(["simulator", "hardware"]).parse(env.RUA_DEPLOYMENT ?? "simulator");
  const name = z.string().trim().min(1);
  const controller = name.parse(env.RUA_CONTROLLER ?? "main");
  const arm = name.parse(env.RUA_ARM ?? "arm");
  const profile = name.optional().parse(env.RUA_PROFILE);
  const instance = name.optional().parse(env.RUA_INSTANCE_ID);
  const cameras = env.RUA_CAMERAS ? env.RUA_CAMERAS.split(",").map(c => c.trim()) : [];
  if (new Set(cameras).size !== cameras.length || cameras.some(c => !/^[a-z0-9_]{1,40}$/.test(c))) {
    throw new Error("RUA_CAMERAS must contain unique comma-separated camera names");
  }
  // RUA does not expose its plant mode over HTTP. Pair the operator's launch
  // configuration with an independently pinned process ID, never a camera name.
  let configured = false;
  if (env.RUA_SERVER_CONFIG) {
    if (!isAbsolute(env.RUA_SERVER_CONFIG)) throw new Error("RUA_SERVER_CONFIG must be absolute");
    const file = JSON.parse(readFileSync(env.RUA_SERVER_CONFIG, "utf8"));
    const group = file.controllers?.[controller];
    configured = !!file.arms?.[arm] && group?.deployment?.mode === deployment
      && Array.isArray(group.arms) && group.arms.includes(arm);
  }
  return { origin, deployment, controller, arm, profile, instance, cameras, configured };
}
