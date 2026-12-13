import { ApiError, type Change, type EventSourceLike, type SyncPage } from "./api/types";

/**
 * Live updates (TASK-017, ADR-042). The api's event stream only says "there are new change records"; the client replays
 * `GET /sync` from its cursor and invalidates the queries the changes touch. While the stream is down it polls the
 * same replay (or, before it ever had a cursor, refetches), and replays from its cursor on reconnect.
 */

/** Query key prefixes to invalidate for these changes ("all": anything may have changed). */
export function invalidationKeys(changes: readonly Change[] | "all"): string[][] {
  const keys = new Map<string, string[]>();
  const add = (...k: string[]) => keys.set(k.join("\u0000"), k);
  const all = changes === "all";
  for (const entity of all ? (["thread", "message", "label", "mailbox", "draft"] as const) : new Set(changes.map((c) => c.entity))) {
    if (entity === "thread" || entity === "message" || entity === "label") {
      // Lists, counts (views and folders) and the open thread: a message's thread is not in the change record.
      add("threads");
      add("views");
      add("folders");
      add("thread");
    } else if (entity === "draft") {
      // Osnutki and its count (TASK-038); the draft's own query is fetched by the composer. A connected app's send
      // freezes or frees a draft too: its notice (ADR-076).
      add("threads");
      add("views");
      add("folders");
      add("app-sends");
      // A scheduled send made, moved, sent, cancelled or failed (TASK-065): Načrtovano.
      add("scheduled");
    } else if (entity === "mailbox") {
      add("mailboxes");
      add("identities");
      add("views");
      add("folders");
      // A removed mailbox's scheduled sends are cancelled (TASK-065).
      add("scheduled");
    }
  }
  return [...keys.values()];
}

export interface LiveSyncDeps {
  open(): EventSourceLike | null;
  sync(cursor: string): Promise<SyncPage>;
  /** Invalidate what these changes touch. */
  apply(changes: Change[] | "all"): void;
  /** Called once when the api answers 401 (signed out): live sync stops. */
  onSignedOut?(): void;
  /** Poll interval while the stream is down (default 30 s). */
  pollMs?: number;
  /** First reconnect delay after the stream failed (doubles up to 60 s; default 2 s). */
  retryMs?: number;
  timers?: { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout; setInterval: typeof setInterval; clearInterval: typeof clearInterval };
}

/** More pages than this in one replay: refetch everything instead of listing every change. */
const MAX_PAGES = 20;
const CLOSED = 2;

export class LiveSync {
  private es: EventSourceLike | null = null;
  private cursor: string | null = null;
  private running = false;
  private again = false;
  private stopped = false;
  private failures = 0;
  private poll: ReturnType<typeof setInterval> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private readonly t: NonNullable<LiveSyncDeps["timers"]>;

  constructor(private readonly deps: LiveSyncDeps) {
    // Bound: the browser's timers throw "Illegal invocation" when called as methods of another object.
    this.t = deps.timers ?? {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
    };
  }

  start(): void {
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.es?.close();
    this.es = null;
    this.stopPolling();
    this.t.clearTimeout(this.retry);
  }

  /** Whether the stream is open and ready (tests, diagnostics). */
  get live(): boolean {
    return this.es !== null && this.poll === undefined;
  }

  private connect(): void {
    if (this.stopped) return;
    const es = this.deps.open();
    if (!es) return; // no live stream (fake api): nothing to do
    this.es = es;
    es.addEventListener("ready", (e) => {
      if (this.es !== es) return;
      this.failures = 0;
      this.stopPolling();
      const first = this.cursor === null;
      if (first) {
        // The lists on screen were read before this cursor: refetch once, then follow from it.
        this.cursor = parseCursor(e.data);
        this.deps.apply("all");
      } else void this.replay(); // reconnect: what happened while it was down
    });
    const onChange = () => this.es === es && void this.replay();
    es.addEventListener("changes", onChange);
    es.addEventListener("resync", onChange);
    es.addEventListener("error", () => {
      if (this.es !== es || this.stopped) return;
      this.startPolling();
      // CONNECTING: the browser retries by itself. CLOSED (an HTTP error such as 401, 429 or 502): we retry.
      if (es.readyState === CLOSED) {
        es.close();
        this.es = null;
        const delay = Math.min(60_000, (this.deps.retryMs ?? 2_000) * 2 ** this.failures++);
        this.retry = this.t.setTimeout(() => this.connect(), delay);
      }
    });
  }

  private startPolling(): void {
    if (this.poll !== undefined) return;
    this.poll = this.t.setInterval(() => {
      if (this.cursor) void this.replay();
      else this.deps.apply("all");
    }, this.deps.pollMs ?? 30_000);
  }

  private stopPolling(): void {
    if (this.poll !== undefined) this.t.clearInterval(this.poll);
    this.poll = undefined;
  }

  /** Replays from the cursor; calls during a replay run it once more afterwards. */
  private async replay(): Promise<void> {
    if (this.running) {
      this.again = true;
      return;
    }
    if (!this.cursor || this.stopped) return;
    this.running = true;
    try {
      do {
        this.again = false;
        const changes: Change[] = [];
        let overflow = false;
        for (let page = 0; ; page++) {
          const r = await this.deps.sync(this.cursor);
          this.cursor = r.cursor;
          if (!overflow) changes.push(...r.changes);
          if (page + 1 >= MAX_PAGES) overflow = true;
          if (!r.hasMore) break;
        }
        if (overflow) this.deps.apply("all");
        else if (changes.length) this.deps.apply(changes);
      } while (this.again && !this.stopped);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        this.stop();
        this.deps.onSignedOut?.();
      }
      // Anything else: the cursor stays; the next event or poll tries again.
    } finally {
      this.running = false;
    }
  }
}

function parseCursor(data: string | undefined): string | null {
  try {
    const v = (JSON.parse(data ?? "") as { cursor?: unknown }).cursor;
    return typeof v === "string" && v ? v : null;
  } catch {
    return null;
  }
}
