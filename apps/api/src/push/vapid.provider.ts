import { lazyVapidKey, type VapidKey } from "@dt-mail/push";

/** Injection token of the lazily loaded VAPID key (TASK-022-2, ADR-058). */
export const VAPID = Symbol("VAPID");
export interface VapidRef {
  /** The key, or null while push is not configured (no file, or a file that does not load: logged once by reason). */
  get(): VapidKey | null;
}

export function lazyVapid(env: NodeJS.ProcessEnv = process.env): VapidRef {
  const get = lazyVapidKey(env, (reason) => console.error(JSON.stringify({ level: "error", event: "push_key_invalid", error: reason })));
  return { get };
}
