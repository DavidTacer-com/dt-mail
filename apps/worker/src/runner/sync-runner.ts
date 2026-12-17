import { randomBytes } from "node:crypto";
import { sql, type Database, type Kysely } from "@dt-mail/db";
import type { ImapFlow } from "imapflow";
import { resanitizeBodies, RESANITIZE_GAP_MS } from "../bodies/resanitize.js";
import { rebuildSnippets, SNIPPET_REBUILD_BATCH } from "../bodies/snippets.js";
import { CONTACTS_BATCH, indexContacts } from "../contacts/index-contacts.js";
import { indexSearch, SEARCH_INDEX_BATCH } from "../search/index-messages.js";
import { syncBodies } from "../bodies/sync.js";
import { applyQueuedRules, syncMailboxIncremental } from "../envelopes/incremental.js";
import { syncEnvelopes } from "../envelopes/sync.js";
import { backfillUnsubscribe, UNSUBSCRIBE_BACKFILL_GAP_MS } from "../envelopes/unsubscribe-backfill.js";
import { describeError, syncFolders } from "../folders/sync.js";
import { connectMailbox, isRefusedPassword } from "../imap/connect.js";
import { MailboxNotFoundError, type MailboxAccount, type MailboxDirectory } from "../mailbox/account.js";
import { seedSenderName } from "../mailbox/sender-name.js";
import type { Log } from "../worker.js";
import { AGGREGATE_REBUILD_BATCH, rebuildThreadAggregates } from "../threads/aggregates.js";
import { acquireLeases, LEASE_TTL_MS, releaseLeases, renewLeases } from "./lease.js";
import { syncOwnWritesSafely } from "./own-writes.js";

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
  /**
   * TASK-071 (ADR-086): the user asked to check the server now. Wakes the loops of the listed mailboxes this process owns
   * (others are ignored: their owner hears the same notice) and returns those ids. A wake while a cycle runs makes one
   * more cycle right after it, however many wakes came: requests coalesce, and the cycle opens no connection beyond the
   * loop's own (one step at a time under `withMailbox`). A loop waiting out a failure backoff tries again at once.
   */
  syncNow(mailboxIds: readonly string[]): string[];
  /** A task of this process works on the mailbox right now (the job runner then claims other mailboxes' jobs). */
  busy(mailboxId: string): boolean;
  /**
   * TASK-012c: brings folders a mail job just wrote into (APPEND, move target) into the cache: discovery when one is not
   * known, then their initial or incremental pass. The caller holds the mailbox lock (`withMailbox`). Never throws.
   */
  syncWrites(mailboxId: string, paths: string[], created?: string[]): Promise<void>;
  /** `release: false` simulates a crash (leases stay until they expire). */
  stop(options?: { release?: boolean }): Promise<void>;
}

const backoff = (failures: number) => Math.min(5 * 60_000, 2_000 * 2 ** Math.max(0, failures - 1));

/** An IDLE connection that ends sooner than this after it was opened counts as a failure (backoff before the next). */
const IDLE_MIN_LIFE_MS = 60_000;
/** A run for requested bodies that fetched nothing (folder not selectable, …) is not repeated before this. */
const REQUEST_RETRY_MS = 5 * 60_000;
/** Eager body runs per cycle step (500 each). */
const BODY_RUNS = 20;
/** Snippet rebuild batches per cycle (ADR-038); the rest continues in the next cycle. */
const SNIPPET_RUNS = 10;
/** Thread list columns recomputed with the current rules (TASK-018f, ADR-063): batches per cycle. */
const AGGREGATE_RUNS = 5;
/** Search index batches per cycle (ADR-043): 5 000 messages; a large mailbox's backfill continues in later cycles. */
const SEARCH_RUNS = 20;
/** Contact batches per sync cycle (500 messages each; a backfill of 50k messages takes some cycles). */
const CONTACTS_RUNS = 20;

class MailboxLoop {
  private stopped = false;
  private dirty = true;
  private timer: NodeJS.Timeout | undefined;
  private wakeUp: (() => void) | undefined;
  private idleClient: ImapFlow | undefined;
  private idleOpenedAt = 0;
  /** TASK-016e: last re-sanitise batch, and whether this mailbox had none left (until the worker restarts). */
  private lastResanitize = 0;
  private resanitizeDone = false;
  /** TASK-061: last List-Unsubscribe backfill batch, and whether this mailbox had none left (until the worker restarts). */
  private lastUnsubscribeBackfill = 0;
  private unsubscribeBackfillDone = false;
  /** The one-time sender-name seed (TASK-037) has run or is not needed for this mailbox. */
  private senderNameDone = false;
  private idleFailures = 0;
  private idleRetryAt = 0;
  private lastDiscovery = 0;
  private lastPoll = 0;
  private lastBodyCheck = 0;
  private requestRetryAt = 0;
  private failures = 0;
  readonly done: Promise<void>;

  constructor(
    readonly mailboxId: string,
    private readonly runner: Runner,
  ) {
    // Never an unhandled rejection (Node exits on one): a loop that dies is logged and dropped, its lease released.
    this.done = this.loop()
      .catch(async (error: unknown) => {
        this.runner.deps.log({ msg: "mailbox loop crashed", mailboxId, error: describeError(error) });
        await this.runner.drop(mailboxId).catch(() => undefined);
      })
      .finally(() => this.closeIdle());
  }

  wake(): void {
    this.dirty = true;
    this.wakeUp?.();
  }

  /** A discovery ran outside the cycle (TASK-012c): the next one is due an interval later. */
  discoveredAt(at: number): void {
    this.lastDiscovery = at;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wakeUp?.();
    await this.closeIdle();
    await this.done;
  }

  private async closeIdle(): Promise<void> {
    const c = this.idleClient;
    this.idleClient = undefined;
    if (c) await c.logout().catch(() => c.close());
  }

  private sleep(ms: number): Promise<void> {
    if (this.stopped || this.dirty) return Promise.resolve();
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
        if (opts.idle && !this.idleClient && now >= this.idleRetryAt) await this.startIdle();
        if (this.stopped) break;
        if (this.dirty || now - this.lastPoll >= opts.pollMs) {
          this.dirty = false;
          await this.cycle(now - this.lastDiscovery >= opts.discoveryMs);
          this.lastPoll = Date.now();
          this.lastBodyCheck = Date.now();
          this.failures = 0;
        } else if (now - this.lastBodyCheck >= opts.bodyRequestMs && now >= this.requestRetryAt) {
          this.lastBodyCheck = now;
          if (await this.hasRequestedBodies()) {
            const r = await this.step(() => syncBodies(this.depsFor(), this.mailboxId, { limit: 50 }));
            // Nothing could be fetched (folder not selectable, message gone meanwhile): do not log in again every few
            // seconds for it (review round 1); the next cycle tries again.
            if (r && r.fetched + r.failed + r.retried === 0) this.requestRetryAt = Date.now() + REQUEST_RETRY_MS;
            this.failures = 0;
          }
        }
      } catch (error) {
        if (await this.handleFailure(error)) return;
        // Backoff grows with consecutive failures; only a successful step resets it (review round 1).
        this.failures++;
        await this.sleep(backoff(this.failures));
        continue;
      }
      if (this.stopped) break;
      const untilPoll = opts.pollMs - (Date.now() - this.lastPoll);
      const untilIdle = opts.idle && !this.idleClient ? this.idleRetryAt - Date.now() : Infinity;
      await this.sleep(Math.max(50, Math.min(untilPoll, opts.bodyRequestMs, untilIdle)));
    }
  }

  private depsFor() {
    return { db: this.runner.deps.db, directory: this.runner.deps.directory, log: this.runner.deps.log, ...(this.runner.opts.connect ? { connect: this.runner.opts.connect } : {}) };
  }

  /** One unit of work under the per-mailbox lock; mail jobs of this mailbox run between steps. Null when stopped. */
  private async step<T>(fn: () => Promise<T>): Promise<T | null> {
    if (this.stopped) return null;
    return this.runner.withMailbox(this.mailboxId, fn);
  }

  /** Discovery when due, the initial pass of incomplete folders, the incremental pass, eager bodies, snippet rebuilds, search indexing; step by step. */
  private async cycle(discover: boolean): Promise<void> {
    const deps = this.depsFor();
    if (discover) {
      await this.step(() => syncFolders(deps, this.mailboxId));
      this.lastDiscovery = Date.now();
    }
    await this.step(() => syncEnvelopes(deps, this.mailboxId));
    const inc = await this.step(() => syncMailboxIncremental(deps, this.mailboxId));
    // A folder reset by UIDVALIDITY runs its initial pass again right away.
    if (inc?.resets) await this.step(() => syncEnvelopes(deps, this.mailboxId));
    // Rule decisions still queued (a crash or failure after the Inbox batch, TASK-060); database only.
    await this.step(() => this.applyRules());
    for (let i = 0; i < BODY_RUNS && !this.stopped; i++) {
      const b = await this.step(() => syncBodies(deps, this.mailboxId));
      if (!b || b.fetched + b.failed + b.retried < 500) break;
    }
    // Snippets built with older rules, rebuilt from stored bodies (TASK-011b); database only, a few batches per cycle.
    for (let i = 0; i < SNIPPET_RUNS && !this.stopped; i++) {
      const r = await this.step(() => rebuildSnippets(deps, this.mailboxId));
      if (!r || r.scanned < SNIPPET_REBUILD_BATCH) break;
    }
    // Thread sort times and snippets computed with older rules (drafts counted, TASK-018f); database only.
    for (let i = 0; i < AGGREGATE_RUNS && !this.stopped; i++) {
      const r = await this.step(() => rebuildThreadAggregates(deps, this.mailboxId));
      if (!r || r.scanned < AGGREGATE_REBUILD_BATCH) break;
    }
    // Search documents of new mail, of bodies stored this cycle and the backfill (TASK-020); database only.
    for (let i = 0; i < SEARCH_RUNS && !this.stopped; i++) {
      const r = await this.step(() => indexSearch(deps, this.mailboxId));
      if (!r || r.indexed < SEARCH_INDEX_BATCH) break;
    }
    // Recipient suggestions: new mail, Sent copies and the backfill of existing mail (TASK-039); database only.
    for (let i = 0; i < CONTACTS_RUNS && !this.stopped; i++) {
      const r = await this.step(() => indexContacts(deps, this.mailboxId));
      if (!r || r.scanned < CONTACTS_BATCH) break;
    }
    // An empty sender name filled once from the newest own message in Sent (TASK-037, ADR-050); database only.
    if (!this.stopped && !this.senderNameDone) {
      const r = await this.step(() => seedSenderName(this.runner.deps.db, this.mailboxId));
      if (r && r !== "waiting") this.senderNameDone = true;
    }
    // Bodies stored with older sanitiser rules, fetched again (TASK-016e, ADR-040): one small batch, at most once a
    // minute per mailbox, until none are left.
    if (!this.stopped && !this.resanitizeDone && Date.now() - this.lastResanitize >= RESANITIZE_GAP_MS) {
      this.lastResanitize = Date.now();
      const r = await this.step(() => resanitizeBodies(deps, this.mailboxId));
      if (r && r.remaining === 0) this.resanitizeDone = true;
    }
    // List-Unsubscribe of mail stored before it was read (TASK-061, ADR-080): one bounded batch a minute, until none left.
    if (!this.stopped && !this.unsubscribeBackfillDone && Date.now() - this.lastUnsubscribeBackfill >= UNSUBSCRIBE_BACKFILL_GAP_MS) {
      this.lastUnsubscribeBackfill = Date.now();
      const r = await this.step(() => backfillUnsubscribe(deps, this.mailboxId));
      if (r && r.remaining === 0) this.unsubscribeBackfillDone = true;
    }
  }

  private async applyRules(): Promise<void> {
    const db = this.runner.deps.db;
    const row = await db.selectFrom("mailboxes").select("tenant_id").where("id", "=", this.mailboxId).executeTakeFirst();
    if (!row) return;
    const r = await applyQueuedRules(db, { tenantId: row.tenant_id, mailboxId: this.mailboxId });
    if (r.moved + r.flagged + r.skipped > 0) this.runner.deps.log({ msg: "rules applied", mailboxId: this.mailboxId, ...r });
  }

  private async hasRequestedBodies(): Promise<boolean> {
    const row = await this.runner.deps.db
      .selectFrom("messages")
      .select(sql<number>`1`.as("x"))
      .where("mailbox_id", "=", this.mailboxId)
      .where("body_state", "=", "pending")
      .where("body_requested_at", "is not", null)
      .where("body_attempts", "<", 3)
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }

  /**
   * A second connection selects INBOX and enters IDLE; `exists` / `expunge` / `flags` wake the loop. A connection the
   * server ends soon after it was opened (BYE, a proxy, a connection limit) is retried with backoff, never in a loop
   * (review round 1: 14 logins in 12 s). After a reconnect one cycle catches what happened while it was down.
   */
  private async startIdle(): Promise<void> {
    const reconnect = this.idleOpenedAt !== 0;
    const account = await this.runner.deps.directory.get(this.mailboxId);
    const client = await (this.runner.opts.connect ?? connectMailbox)(account);
    if (this.stopped) {
      await client.logout().catch(() => client.close());
      return;
    }
    try {
      client.on("exists", () => this.wake());
      client.on("expunge", () => this.wake());
      client.on("flags", () => this.wake());
      client.on("close", () => {
        if (this.idleClient !== client) return;
        this.idleClient = undefined;
        const lived = Date.now() - this.idleOpenedAt;
        this.idleFailures = lived < IDLE_MIN_LIFE_MS ? this.idleFailures + 1 : 0;
        this.idleRetryAt = Date.now() + (this.idleFailures ? backoff(this.idleFailures) : 0);
        if (this.idleFailures) this.runner.deps.log({ msg: "idle connection ended early", mailboxId: this.mailboxId, failures: this.idleFailures });
        this.wakeUp?.();
      });
      await client.mailboxOpen("INBOX", { readOnly: true });
    } catch (error) {
      await client.logout().catch(() => client.close());
      throw error;
    }
    this.idleClient = client;
    this.idleOpenedAt = Date.now();
    if (reconnect) this.dirty = true;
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
    if (isRefusedPassword(error)) {
      // Same rule as sign-in and mail jobs (ADR-012): a refused password pauses the mailbox until the next sign-in,
      // instead of logging in again and again (server lockouts).
      await deps.db
        .updateTable("mailboxes")
        .set({ status: "auth_failed", paused_at: sql`now()`, updated_at: sql`now()` })
        .where("id", "=", this.mailboxId)
        // Only an active mailbox pauses: a removed one (TASK-023-2) stays `removing`.
        .where("status", "=", "active")
        .execute()
        .catch(() => undefined);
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
      // 5 s: a mailbox added or resumed through the api starts its first sync within seconds (TASK-007b); the tick is one
      // renewal and one acquisition statement.
      leaseTickMs: options.leaseTickMs ?? 5_000,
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

  busy(mailboxId: string): boolean {
    return this.chains.has(mailboxId);
  }

  syncNow(mailboxIds: readonly string[]): string[] {
    if (this.stopped) return [];
    const woken = [...new Set(mailboxIds)].filter((id) => this.loops.has(id));
    for (const id of woken) this.loops.get(id)?.wake();
    return woken;
  }

  async syncWrites(mailboxId: string, paths: string[], created: string[] = []): Promise<void> {
    // Only for a mailbox this process still owns: after a lost lease the new owner's sync takes it from here.
    if (this.stopped || !this.loops.has(mailboxId)) return;
    const deps = { db: this.deps.db, directory: this.deps.directory, log: this.deps.log, ...(this.opts.connect ? { connect: this.opts.connect } : {}) };
    const r = await syncOwnWritesSafely(deps, mailboxId, paths, created);
    const loop = this.loops.get(mailboxId);
    if (r?.discovered) loop?.discoveredAt(Date.now());
    // A target left to the cycle (new but not created by us, initial pass running) or a folder reset: the cycle now.
    if (r?.deferred || r?.resets) loop?.wake();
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
