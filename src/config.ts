import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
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
  const directory = env.RUA_STATE_DIR ?? fileURLToPath(new URL("../.local/mcp", import.meta.url));
  if (!isAbsolute(directory)) throw new Error("RUA_STATE_DIR must be absolute");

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
  return { origin, deployment, controller, arm, profile, instance, cameras, directory, configured };
}

// The official RUA client uses global fetch for both requests and event streams.
// Install the policy once, only in this dedicated stdio process.
export function restrictTransport(config: Config) {
  const send = globalThis.fetch;
  const permits = new Map<string, () => boolean>();
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== config.origin) throw new Error("Foreign RUA origin");
    const abort = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    // A native completion GET can long-poll for 20s. Let the SDK apply its
    // own per-poll timeout and preserve cancellation through the caller signal.
    const completion = (init?.method ?? (input instanceof Request ? input.method : "GET")) === "GET" &&
      /^\/job-runs\/[^/]+\/completion$/.test(url.pathname);
    const deadline = completion ? undefined : AbortSignal.timeout(10_000);
    try {
      // The SDK reads /instance asynchronously between preflight and POST.
      // Check the actual wire request at the last synchronous point before
      // send. Consume the permit once, even when a response body is cut short.
      if (url.pathname === "/job-runs") {
        if (input instanceof Request || init?.method !== "POST") throw new Error("Unexpected job request");
        const body = init.body;
        if (!(body instanceof Uint8Array) && typeof body !== "string") throw new Error("Unexpected job encoding");
        const payload = JSON.parse(typeof body === "string" ? body : new TextDecoder().decode(body));
        const permit = permits.get(payload.request_id);
        permits.delete(payload.request_id);
        if (abort?.aborted || !permit || payload.server_instance_id !== config.instance || !permit()) {
          throw new Error("Job dispatch blocked");
        }
      }
      const response = await send(input, {
        ...init, redirect: "error",
        signal: abort && deadline ? AbortSignal.any([deadline, abort]) : deadline ?? abort,
      });
      // The SDK itself reads /instance immediately before submitting. Fence
      // that second read too, in case RUA restarted after our preflight.
      if (url.pathname === "/instance" && response.ok && config.instance) {
        const { id } = await response.clone().json();
        if (id !== config.instance) throw new Error("RUA instance changed");
      }
      return response;
    } catch {
      // The SDK retries TypeError. A lost reply is ambiguous and must instead
      // be reconciled by run ID, even if the TCP connection failed.
      throw new Error("Local RUA request failed or timed out");
    }
  };
  return (id: string, permit: () => boolean) => {
    permits.set(id, permit);
    return () => permits.delete(id);
  };
}
