import { Inject, Injectable, type BeforeApplicationShutdown } from "@nestjs/common";
import { listenChanges, type ChangeListener } from "@dt-mail/db";
import type { Principal } from "../auth/principal.js";

/** Limits and timings of the change stream (TASK-017, ADR-042); tests override them. */
export interface RealtimeOptions {
  /** Open streams per user in this api process; one more answers 429. */
  maxPerUser: number;
  /** A comment line this often keeps proxies and the browser from timing the stream out. */
  heartbeatMs: number;
  /** The stream's session is checked again this often; a revoked or expired one ends the stream. */
  recheckMs: number;
}
export const REALTIME_OPTIONS = Symbol("REALTIME_OPTIONS");
export const REALTIME_DEFAULTS: RealtimeOptions = { maxPerUser: 8, heartbeatMs: 25_000, recheckMs: 60_000 };

export interface Subscriber {
  /** The user has change records up to `seq`. */
  changes(seq: string): void;
  /** Notices may have been lost (the listener reconnected): replay from the cursor. */
  resync(): void;
  /** The api is shutting down. */
  end(): void;
}

const log = (line: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(line)}\n`);

/**
 * Per-user fan-out of change notices. One LISTEN connection per api process (started with the first stream); a notice
 * reaches only the streams of its tenant + user. Notices carry ids and a seq, never mail content.
 */
@Injectable()
export class RealtimeHub implements BeforeApplicationShutdown {
  private readonly streams = new Map<string, Set<Subscriber>>();
  private listener: ChangeListener | undefined;
  /** The libpq variables as the DB pool saw them at startup (the listener connects lazily). */
  private readonly env = { ...process.env };

  constructor(@Inject(REALTIME_OPTIONS) readonly options: RealtimeOptions) {}

  /** Registers a stream; null when the user already has `maxPerUser` open. Returns the unsubscribe function. */
  subscribe(p: Principal, s: Subscriber): (() => void) | null {
    this.start();
    const key = `${p.tenantId}:${p.userId}`;
    let set = this.streams.get(key);
    if (!set) this.streams.set(key, (set = new Set()));
    if (set.size >= this.options.maxPerUser) {
      if (set.size === 0) this.streams.delete(key);
      return null;
    }
    set.add(s);
    return () => {
      set.delete(s);
      if (set.size === 0 && this.streams.get(key) === set) this.streams.delete(key);
    };
  }

  /** Open streams of a user (tests). */
  count(p: Principal): number {
    return this.streams.get(`${p.tenantId}:${p.userId}`)?.size ?? 0;
  }

  private start(): void {
    if (this.listener) return;
    this.listener = listenChanges({
      env: this.env,
      onNotice: (n) => {
        for (const s of this.streams.get(`${n.tenantId}:${n.userId}`) ?? []) s.changes(n.seq);
      },
      // Every (re)connect: streams opened before it, or across a gap, may have missed notices.
      onState: (state) => {
        log({ msg: `change listener ${state}` });
        if (state === "up") for (const set of this.streams.values()) for (const s of set) s.resync();
      },
    });
  }

  async beforeApplicationShutdown(): Promise<void> {
    // Open streams would keep the http server from closing.
    for (const set of this.streams.values()) for (const s of [...set]) s.end();
    this.streams.clear();
    await this.listener?.close();
    this.listener = undefined;
  }
}
