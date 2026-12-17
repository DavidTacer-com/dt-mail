import { createDb } from "@dt-mail/db";
import { lazyVapidKey } from "@dt-mail/push";
import { loadKeyRing, Vault } from "@dt-mail/vault";
import { startMailJobRunner, type MailJobRunner } from "./jobs/runner.js";
import { DbMailboxDirectory } from "./mailbox/db-directory.js";
import { startMaintenance, type Maintenance } from "./maintenance/purge.js";
import { startNudges, type NudgeLoop } from "./nudges/nudges.js";
import { startPushDispatcher, type PushDispatcher } from "./push/dispatch.js";
import { listenSyncNow } from "./runner/sync-now.js";
import { startSyncRunner, type SyncRunner } from "./runner/sync-runner.js";
import { startSnoozeWaker, type SnoozeWaker } from "./snooze/wake.js";
import { jsonLog, startWorker } from "./worker.js";

const worker = await startWorker();

// The sync runner (TASK-012-2) and the mail job runner (TASK-018-2) start when the worker has a database and the vault
// key (prod compose: PG* and the secrets mount). Jobs run only for mailboxes this process owns, under the same
// per-mailbox lock as the sync. `DT_SYNC=off` keeps only the job runner (for debugging; then jobs take any mailbox).
let runner: MailJobRunner | undefined;
let sync: SyncRunner | undefined;
let db: ReturnType<typeof createDb> | undefined;
let maintenance: Maintenance | undefined;
let push: PushDispatcher | undefined;
let snooze: SnoozeWaker | undefined;
let nudges: NudgeLoop | undefined;
let syncNow: ReturnType<typeof listenSyncNow> | undefined;
if (process.env.PGHOST && process.env.DT_VAULT_KEYS_FILE) {
  db = createDb();
  const directory = new DbMailboxDirectory(db, new Vault(loadKeyRing(process.env)));
  if (process.env.DT_SYNC !== "off") {
    sync = startSyncRunner({ db, directory, log: jsonLog });
    jsonLog({ msg: "sync runner started", owner: sync.owner });
    // "Preveri novo pošto" (TASK-071, ADR-086): one LISTEN connection per worker process.
    syncNow = listenSyncNow({ runner: sync, log: jsonLog });
  }
  runner = startMailJobRunner({ db, directory, log: jsonLog, ...(sync ? { scope: sync } : {}) });
  jsonLog({ msg: "mail job runner started" });
  // Removed mailboxes (TASK-023-2) and paused ones after 7 days (TASK-023-3): every worker runs it, batches skip each other.
  maintenance = startMaintenance({ db, log: jsonLog });
  // Reply reminders (TASK-064): every worker runs it; the rows are judged once (unique per message).
  nudges = startNudges({ db, log: jsonLog });
  // Web Push (TASK-022-2): queued by the incremental sync, sent here. Without `DT_VAPID_KEY_FILE` (or its file) events are
  // dropped; the api then offers no subscription either.
  const key = lazyVapidKey(process.env, (reason) => jsonLog({ msg: "push key invalid", reason }));
  push = startPushDispatcher({ db, log: jsonLog, key });
  // Snooze (TASK-059): due conversations back in the Inbox; every worker runs it, a wake happens once (ADR-078).
  snooze = startSnoozeWaker({ db, log: jsonLog });
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void (async () => {
      await syncNow?.close();
      await snooze?.stop();
      await push?.stop();
      await nudges?.stop();
      await maintenance?.stop();
      await runner?.stop();
      await sync?.stop();
      await db?.destroy();
      await worker.stop();
    })();
  });
}
