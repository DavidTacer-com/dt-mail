import { readFileSync } from "node:fs";

// The platform's Anthropic key for the managed plan (TASK-026, ADR-059): a file named by DT_AI_ANTHROPIC_KEY_FILE, like
// the vault and VAPID keys (never an env var value, never in the repo, an image or a log). No file = managed mode off.
// Looked for again at most once a minute, so installing it needs no restart.

export const MANAGED_KEY = Symbol("MANAGED_KEY");
export interface ManagedKeyRef {
  get(): string | null;
}

const KEY_SHAPE = /^[A-Za-z0-9_-]{20,300}$/;

export function lazyManagedKey(env: NodeJS.ProcessEnv = process.env, onError: (reason: string) => void = () => undefined, now: () => number = Date.now): ManagedKeyRef {
  let key: string | null = null;
  let checkedAt = -Infinity;
  let reported = false;
  return {
    get() {
      if (key || now() - checkedAt < 60_000) return key;
      checkedAt = now();
      const path = env.DT_AI_ANTHROPIC_KEY_FILE;
      if (!path) return null;
      let text: string;
      try {
        text = readFileSync(path, "utf8").trim();
      } catch (err) {
        // A missing file is the normal "not set up" state; anything else is reported once, by code only.
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && !reported) onError(`unreadable (${code ?? "error"})`);
        reported ||= code !== "ENOENT";
        return null;
      }
      if (!KEY_SHAPE.test(text)) {
        if (!reported) onError("not a key (one line of letters, digits, - and _ expected)");
        reported = true;
        return null;
      }
      key = text;
      return key;
    },
  };
}
