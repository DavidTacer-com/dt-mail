import { listenChannel, parseSyncNowPayload, SYNC_NOW_CHANNEL, type ChangeListener } from "@dt-mail/db";
import type { Log } from "../worker.js";
import type { SyncRunner } from "./sync-runner.js";

// TASK-071 (ADR-086): "Preveri novo pošto". The api sends the user's mailbox ids on `dt_sync_now`; every worker process
// hears it and wakes the loops of the mailboxes it owns. Log lines carry counts only.

export interface SyncNowListenerDeps {
  runner: Pick<SyncRunner, "syncNow">;
  log: Log;
  /** Environment with the libpq variables (default `process.env`). */
  env?: NodeJS.ProcessEnv;
  retryDelayMs?(attempt: number): number;
  onState?(state: "up" | "down"): void;
}

export function listenSyncNow(deps: SyncNowListenerDeps): ChangeListener {
  return listenChannel(SYNC_NOW_CHANNEL, {
    ...(deps.env ? { env: deps.env } : {}),
    ...(deps.retryDelayMs ? { retryDelayMs: deps.retryDelayMs } : {}),
    onPayload: (payload) => {
      const ids = parseSyncNowPayload(payload);
      if (!ids.length) return;
      const woken = deps.runner.syncNow(ids);
      if (woken.length) deps.log({ msg: "sync now requested", mailboxes: woken.length });
    },
    // A notice sent while the listener is down is lost; the regular poll still runs, and the user can ask again.
    onState: (state) => {
      deps.log({ msg: `sync-now listener ${state}` });
      deps.onState?.(state);
    },
  });
}
