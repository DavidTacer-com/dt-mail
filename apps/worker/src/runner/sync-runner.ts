import { randomBytes } from "node:crypto";
import { sql, type Database, type Kysely } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import { syncBodies } from "../bodies/sync.js";
import { syncMailboxIncremental } from "../envelopes/incremental.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { describeError, syncFolders } from "../folders/sync.js";
import { connectMailbox, ImapConnectError } from "../imap/connect.js";
import { MailboxNotFoundError, type MailboxAccount, type MailboxDirectory } from "../mailbox/account.js";
import type { Log } from "../worker.js";
import { acquireLeases, LEASE_TTL_MS, releaseLeases, renewLeases } from "./lease.js";

// The sync runner (TASK-012-2, architecture §4.1–§4.3): owns mailboxes through leases and runs, per owned mailbox,
// folder discovery, the initial pass, incremental passes (on a timer and right after an IDLE event on INBOX) and body
// runs (eager window, and requested bodies within seconds). All work on one mailbox — also the mail jobs of
// jobs/runner.ts in the same process — runs under `withMailbox`, one task at a time. Log lines: ids, counts, codes.

export interface SyncRunnerOptions {
  /** Random per process by default; tests set it. */
  owner?: string;
  maxMailboxes?: number;
  leaseTtlMs?: number;
  /** Lease renewal and acquisition tick. */
  leaseTickMs?: number;
  /** Incremental pass of all folders when nothing woke the mailbox earlier (other folders than INBOX are polled). */
  pollMs?: number;
  /** Folder discovery interval. */
  discoveryMs?: number;
  /** How often requested (lazy) bodies are looked for. */
  bodyRequestMs?: number;
  /** IDLE on INBOX (off in tests that only exercise polling). */
  idle?: boolean;
  connect?: (account: MailboxAccount) => Promise<ImapFlow>;
}

export interface SyncRunnerDeps {
  db: Kysely<Database>;
  directory: MailboxDirectory;
  log: Log;
}

export interface SyncRunner {
  owner: string;
  /** Mailboxes this process owns right now. */
  owned(): string[];
  /** Runs `fn` when no other task of this process works on the mailbox (sync and mail jobs share it). */
  withMailbox<T>(mailboxId: string, fn: () => Promise<T>): Promise<T>;
  /** Wakes a mailbox for an incremental pass now (tests, IDLE). */
  wake(mailboxId: string): void;
  /** `release: false` simulates a crash (leases stay until they expire). */
  stop(options?: { release?: boolean }): Promise<void>;
}

const backoff = (failures: number) => Math.min(5 * 60_000, 2_000 * 2 ** Math.max(0, failures - 1));

class MailboxLoop {
  private stopped = false;
  private dirty = true;
  private timer: NodeJS.Timeout | undefined;
  private wakeUp: (() => void) | undefined;
  private idleClient: ImapFlow | undefined;
  private lastDiscovery = 0;
  private lastPoll = 0;
  private lastBodyCheck = 0;
  private failures = 0;
  readonly done: Promise<void>;

  constructor(
    readonly mailboxId: string,
    private readonly runner: Runner,
  ) {
    this.done = this.loop();
  }

  wake(): void {
    this.dirty = true;
    this.wakeUp?.();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake();
    const c = this.idleClient;
    this.idleClient = undefined;
    await c?.logout().catch(() => c.close());
    await this.done;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      this.wakeUp = () => resolve();
      this.timer = setTimeout(resolve, ms);
    }).then(() => {
      clearTimeout(this.timer);
      this.wakeUp = undefined;
    });
  }

  private async loop(): Promise<void> {
    const { opts } = this.runner;
    while (!this.stopped) {
      const now = Date.now();
      try {
        if (opts.idle && !this.idleClient) await this.startIdle();
        const pollDue = this.dirty || now - this.lastPoll >= opts.pollMs;
        const bodiesDue = now - this.lastBodyCheck >= opts.bodyRequestMs;
        if (pollDue) {
          this.dirty = false;
          await this.runner.withMailbox(this.mailboxId, () => this.cycle(now - this.lastDiscovery >= opts.discoveryMs));
          this.lastPoll = Date.now();
          this.lastBodyCheck = Date.now();
        } else if (bodiesDue) {
          this.lastBodyCheck = now;
          if (await this.hasRequestedBodies()) await this.runner.withMailbox(this.mailboxId, () => syncBodies(this.depsFor(), this.mailboxId, { limit: 50 }));
        }
        this.failures = 0;
      } catch (error) {
        if (await this.handleFailure(error)) return;
        await this.sleep(backoff(++this.failures));
        continue;
      }
      if (this.stopped) break;
      const untilPoll = opts.pollMs - (Date.now() - this.lastPoll);
      await this.sleep(Math.max(50, Math.min(untilPoll, opts.bodyRequestMs)));
    }
  }

  private depsFor() {
    return { db: this.runner.deps.db, directory: this.runner.deps.directory, log: this.runner.deps.log, ...(this.runner.opts.connect ? { connect: this.runner.opts.connect } : {}) };
  }

  /** Discovery when due, the initial pass of incomplete folders, the incremental pass, then eager and requested bodies. */
  private async cycle(discover: boolean): Promise<void> {
    const deps = this.depsFor();
    if (discover) {
      await syncFolders(deps, this.mailboxId);
      this.lastDiscovery = Date.now();
    }
    await syncEnvelopes(deps, this.mailboxId);
    const inc = await syncMailboxIncremental(deps, this.mailboxId);
    // A folder reset by UIDVALIDITY runs its initial pass again right away.
    if (inc.resets) await syncEnvelopes(deps, this.mailboxId);
    for (let i = 0; i < 20 && !this.stopped; i++) {
      const b = await syncBodies(deps, this.mailboxId);
      if (b.fetched + b.failed + b.retried < 500) break;
    }
  }

  private async hasRequestedBodies(): Promise<boolean> {
    const row = await this.runner.deps.db
      .selectFrom("messages")
      .select(sql<number>`1`.as("x"))
      .where("mailbox_id", "=", this.mailboxId)
      .where("body_state", "=", "pending")
      .where("body_requested_at", "is not", null)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** A second connection selects INBOX; imapflow then IDLEs and reports EXISTS / EXPUNGE / FETCH, which wake the loop. */
  private async startIdle(): Promise<void> {
    const account = await this.runner.deps.directory.get(this.mailboxId);
    const client = await (this.runner.opts.connect ?? connectMailbox)(account);
    client.on("exists", () => this.wake());
    client.on("expunge", () => this.wake());
    client.on("flags", () => this.wake());
    client.on("close", () => {
      if (this.idleClient === client) this.idleClient = undefined;
      if (!this.stopped) this.wake();
    });
    await client.mailboxOpen("INBOX", { readOnly: true });
    this.idleClient = client;
    // Right away, not after imapflow's 15 s auto-IDLE delay: this connection does nothing else. The promise settles when
    // IDLE ends (connection closed); imapflow restarts IDLE itself before servers drop it.
    void client.idle().catch(() => undefined);
  }

  /** true = this mailbox stops here (gone, paused, or the password was refused). */
  private async handleFailure(error: unknown): Promise<boolean> {
    const { deps } = this.runner;
    if (error instanceof MailboxNotFoundError) {
      deps.log({ msg: "mailbox sync stopped", mailboxId: this.mailboxId, reason: "unavailable" });
      await this.runner.drop(this.mailboxId);
      return true;
    }
    if (error instanceof ImapConnectError && error.kind === "auth" && error.code !== "UNAVAILABLE") {
      // Same rule as sign-in and mail jobs (ADR-012): a refused password pauses the mailbox until the next sign-in,
      // instead of logging in again and again (server lockouts).
      await deps.db.updateTable("mailboxes").set({ status: "auth_failed", updated_at: sql`now()` }).where("id", "=", this.mailboxId).execute();
      deps.log({ msg: "mailbox sync stopped", mailboxId: this.mailboxId, reason: "auth_failed" });
      await this.runner.drop(this.mailboxId);
      return true;
    }
    deps.log({ msg: "mailbox sync failed", mailboxId: this.mailboxId, error: describeError(error), failures: this.failures + 1 });
    return false;
  }
}

class Runner implements SyncRunner {
  readonly owner: string;
  readonly opts: Required<Omit<SyncRunnerOptions, "owner" | "connect">> & { connect: SyncRunnerOptions["connect"] | undefined };
  private readonly loops = new Map<string, MailboxLoop>();
  private readonly chains = new Map<string, Promise<unknown>>();
  private stopped = false;
  private tickTimer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> = Promise.resolve();

  constructor(
    readonly deps: SyncRunnerDeps,
    options: SyncRunnerOptions,
  ) {
    this.owner = options.owner ?? `w-${randomBytes(8).toString("hex")}`;
    this.opts = {
      maxMailboxes: options.maxMailboxes ?? 100,
      leaseTtlMs: options.leaseTtlMs ?? LEASE_TTL_MS,
      leaseTickMs: options.leaseTickMs ?? 20_000,
      pollMs: options.pollMs ?? 2 * 60_000,
      discoveryMs: options.discoveryMs ?? 10 * 60_000,
      bodyRequestMs: options.bodyRequestMs ?? 3_000,
      idle: options.idle ?? true,
      connect: options.connect,
    };
    this.ticking = this.tick();
  }

  owned(): string[] {
    return [...this.loops.keys()];
  }

  withMailbox<T>(mailboxId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.chains.get(mailboxId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tail = next.catch(() => undefined);
    this.chains.set(mailboxId, tail);
    void tail.then(() => {
      if (this.chains.get(mailboxId) === tail) this.chains.delete(mailboxId);
    });
    return next;
  }

  wake(mailboxId: string): void {
    this.loops.get(mailboxId)?.wake();
  }

  async drop(mailboxId: string): Promise<void> {
    this.loops.delete(mailboxId);
    await releaseLeases(this.deps.db, this.owner, [mailboxId]).catch(() => undefined);
  }

  private async tick(): Promise<void> {
    if (this.stopped) return;
    try {
      const still = new Set(await renewLeases(this.deps.db, this.owner, this.opts.leaseTtlMs));
      // Lost (taken over after a stall): stop working on it.
      for (const [id, loop] of this.loops) {
        if (!still.has(id)) {
          this.loops.delete(id);
          void loop.stop();
          this.deps.log({ msg: "mailbox lease lost", mailboxId: id });
        }
      }
      const room = this.opts.maxMailboxes - this.loops.size;
      for (const id of await acquireLeases(this.deps.db, this.owner, { max: room, ttlMs: this.opts.leaseTtlMs })) {
        if (this.stopped) break;
        this.loops.set(id, new MailboxLoop(id, this));
        this.deps.log({ msg: "mailbox lease acquired", mailboxId: id });
      }
    } catch (error) {
      this.deps.log({ msg: "lease tick failed", error: describeError(error) });
    }
    if (!this.stopped) this.tickTimer = setTimeout(() => (this.ticking = this.tick()), this.opts.leaseTickMs);
  }

  async stop(options: { release?: boolean } = {}): Promise<void> {
    this.stopped = true;
    clearTimeout(this.tickTimer);
    await this.ticking;
    const loops = [...this.loops.values()];
    this.loops.clear();
    await Promise.all(loops.map((l) => l.stop()));
    if (options.release ?? true) await releaseLeases(this.deps.db, this.owner).catch(() => undefined);
  }
}

export function startSyncRunner(deps: SyncRunnerDeps, options: SyncRunnerOptions = {}): SyncRunner {
  return new Runner(deps, options);
}
