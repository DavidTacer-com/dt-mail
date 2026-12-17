import pg from "pg";
import { CHANGES_CHANNEL, parseChangeNotice, type ChangeNotice } from "./changes.js";
import { connectionConfig } from "./client.js";

export interface ChangeListenerOptions {
  onNotice(notice: ChangeNotice): void;
  /**
   * `up` after every (re)connect with LISTEN in place; `down` when the connection is lost. Notices sent while it was
   * down are lost, so a consumer replays from its cursor on the next `up`.
   */
  onState?(state: "up" | "down"): void;
  /** Environment to read the libpq variables from (default `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Delay before reconnect attempt `n` (1, 2, …); default 1 s doubling up to 30 s. */
  retryDelayMs?(attempt: number): number;
}

export interface ChangeListener {
  close(): Promise<void>;
}

export interface ChannelListenerOptions {
  /** Every notification payload of the channel (a consumer validates it). */
  onPayload(payload: string | undefined): void;
  onState?(state: "up" | "down"): void;
  env?: NodeJS.ProcessEnv;
  retryDelayMs?(attempt: number): number;
}

const defaultDelay = (n: number) => Math.min(30_000, 1_000 * 2 ** (n - 1));

/**
 * One dedicated connection (outside any pool) that LISTENs on `dt_changes` (TASK-017, ADR-042) and reconnects with
 * backoff. Settings from the libpq variables, as `createDb`; a config error throws at once.
 */
export function listenChanges(options: ChangeListenerOptions): ChangeListener {
  return listenChannel(CHANGES_CHANNEL, {
    onPayload: (payload) => {
      const notice = parseChangeNotice(payload);
      if (notice) options.onNotice(notice);
    },
    ...(options.onState ? { onState: options.onState } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.retryDelayMs ? { retryDelayMs: options.retryDelayMs } : {}),
  });
}

/**
 * The same for any channel of ours (`dt_changes`, `dt_sync_now` of TASK-071): one dedicated connection that LISTENs and
 * reconnects with backoff. `channel` must be a plain identifier (it is written into the LISTEN statement).
 */
export function listenChannel(channel: string, options: ChannelListenerOptions): ChangeListener {
  if (!/^[a-z_][a-z0-9_]*$/.test(channel)) throw new Error("invalid channel name");
  const config = connectionConfig(options.env ?? process.env);
  const delay = options.retryDelayMs ?? defaultDelay;
  let client: pg.Client | undefined;
  let closed = false;
  let attempt = 0;
  let timer: NodeJS.Timeout | undefined;

  const lost = (c: pg.Client) => {
    if (client !== c) return; // already handled (error and end both fire)
    client = undefined;
    c.removeAllListeners("notification");
    c.end().catch(() => {});
    if (closed) return;
    options.onState?.("down");
    timer = setTimeout(connect, delay(++attempt));
  };

  const connect = () => {
    if (closed) return;
    const c = new pg.Client(config);
    client = c;
    c.on("error", () => lost(c));
    c.on("end", () => lost(c));
    c.on("notification", (msg) => {
      if (msg.channel !== channel) return;
      options.onPayload(msg.payload);
    });
    c.connect()
      .then(() => c.query(`listen ${channel}`))
      .then(() => {
        if (client !== c) return;
        attempt = 0;
        options.onState?.("up");
      })
      .catch(() => lost(c));
  };

  connect();
  return {
    async close() {
      closed = true;
      clearTimeout(timer);
      const c = client;
      client = undefined;
      if (c) await c.end().catch(() => {});
    },
  };
}
