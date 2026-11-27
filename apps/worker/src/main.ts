import { createDb } from "@dt-mail/db";
import { loadKeyRing, Vault } from "@dt-mail/vault";
import { startMailJobRunner, type MailJobRunner } from "./jobs/runner.js";
import { DbMailboxDirectory } from "./mailbox/db-directory.js";
import { jsonLog, startWorker } from "./worker.js";

const worker = await startWorker();

// The mail job runner (TASK-018-2) starts only when the worker has a database and the vault key; the prod compose
// gives the worker neither yet (wired with the sync scheduler), so there it stays off.
let runner: MailJobRunner | undefined;
let db: ReturnType<typeof createDb> | undefined;
if (process.env.PGHOST && process.env.DT_VAULT_KEYS_FILE) {
  db = createDb();
  runner = startMailJobRunner({ db, directory: new DbMailboxDirectory(db, new Vault(loadKeyRing(process.env))), log: jsonLog });
  jsonLog({ msg: "mail job runner started" });
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void (async () => {
      await runner?.stop();
      await db?.destroy();
      await worker.stop();
    })();
  });
}
