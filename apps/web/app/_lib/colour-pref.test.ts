import { describe, expect, it } from "vitest";
import { COLOUR_KEY, MAX_SENDERS, prefersOriginal, rememberOriginal, senderKey } from "./colour-pref";

class MemoryStorage {
  data = new Map<string, string>();
  getItem = (k: string) => this.data.get(k) ?? null;
  setItem = (k: string, v: string) => void this.data.set(k, v);
}

describe("original colours per sender (TASK-016c)", () => {
  it("remembers and forgets a sender without storing the address", () => {
    const s = new MemoryStorage() as unknown as Storage;
    expect(prefersOriginal("Novice@Shop.example", s)).toBe(false);
    rememberOriginal("Novice@Shop.example", true, s);
    expect(prefersOriginal("novice@shop.example", s)).toBe(true);
    expect(s.getItem(COLOUR_KEY)).not.toContain("shop");
    rememberOriginal("novice@shop.example", false, s);
    expect(prefersOriginal("novice@shop.example", s)).toBe(false);
    expect(senderKey("a@b.example")).not.toBe(senderKey("c@b.example"));
  });
  it("keeps at most MAX_SENDERS and survives broken or blocked storage", () => {
    const s = new MemoryStorage() as unknown as Storage;
    for (let i = 0; i <= MAX_SENDERS; i++) rememberOriginal(`s${i}@x.example`, true, s);
    expect(JSON.parse(s.getItem(COLOUR_KEY)!)).toHaveLength(MAX_SENDERS);
    expect(prefersOriginal("s0@x.example", s)).toBe(false);
    s.setItem(COLOUR_KEY, "{not json");
    expect(prefersOriginal("s1@x.example", s)).toBe(false);
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } } as unknown as Storage;
    expect(prefersOriginal("a@b.example", blocked)).toBe(false);
    expect(() => rememberOriginal("a@b.example", true, blocked)).not.toThrow();
    expect(prefersOriginal(undefined, s)).toBe(false);
  });
});
