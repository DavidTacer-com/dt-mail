import { ApiException } from "../common/errors.js";

/**
 * In-process concurrency limit per key (TASK-030c): at most `max` tasks run per key, up to `maxQueued` wait, more are
 * refused with 429. Keeps one user's mail from opening unbounded upstream fetches or IMAP connections.
 */
export class KeyedLimiter {
  private readonly state = new Map<string, { running: number; queue: (() => void)[] }>();

  constructor(
    private readonly max: number,
    private readonly maxQueued: number,
  ) {}

  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    let s = this.state.get(key);
    if (!s) {
      s = { running: 0, queue: [] };
      this.state.set(key, s);
    }
    if (s.running >= this.max) {
      if (s.queue.length >= this.maxQueued) throw new ApiException("rate_limited", "Too many requests");
      await new Promise<void>((resolve) => s.queue.push(resolve));
    } else s.running++;
    try {
      return await task();
    } finally {
      const next = s.queue.shift();
      if (next) next(); // the slot passes on to the next waiter
      else if (--s.running === 0) this.state.delete(key);
    }
  }
}
