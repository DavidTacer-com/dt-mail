import { describe, expect, it } from "vitest";
import { loadNudgesExpanded, nudgesExpandedKey, saveNudgesExpanded } from "./nudges-bar";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m } as unknown as Storage & { m: Map<string, string> };
};

describe("nudges bar choice", () => {
  it("is collapsed by default and remembered per user", () => {
    const s = memory();
    expect(loadNudgesExpanded("u1", s)).toBe(false);
    saveNudgesExpanded("u1", true, s);
    expect(s.m.get(nudgesExpandedKey("u1"))).toBe("1");
    expect(loadNudgesExpanded("u1", s)).toBe(true);
    expect(loadNudgesExpanded("u2", s)).toBe(false);
    saveNudgesExpanded("u1", false, s);
    expect(loadNudgesExpanded("u1", s)).toBe(false);
  });
  it("survives blocked storage", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } } as unknown as Storage;
    expect(loadNudgesExpanded("u1", broken)).toBe(false);
    expect(() => saveNudgesExpanded("u1", true, broken)).not.toThrow();
  });
});
