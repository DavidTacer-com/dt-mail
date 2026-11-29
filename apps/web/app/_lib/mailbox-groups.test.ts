import { beforeEach, describe, expect, it } from "vitest";
import { domainKey, groupsKey, loadCollapsed, saveCollapsed, useMailboxGroups } from "./mailbox-groups";

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
}
const throwing = {
  getItem() {
    throw new Error("blocked");
  },
  setItem() {
    throw new Error("blocked");
  },
} as unknown as Storage;

describe("collapsed groups storage", () => {
  it("is empty (every group expanded) when nothing is stored, or the value is not a list of strings", () => {
    const s = new MemoryStorage();
    expect(loadCollapsed("u1", s as unknown as Storage).size).toBe(0);
    s.setItem(groupsKey("u1"), "{not json");
    expect(loadCollapsed("u1", s as unknown as Storage).size).toBe(0);
    s.setItem(groupsKey("u1"), JSON.stringify([1, "ok", null]));
    expect([...loadCollapsed("u1", s as unknown as Storage)]).toEqual(["ok"]);
  });

  it("is per user and stores hashes, never the domain", () => {
    const s = new MemoryStorage() as unknown as Storage;
    saveCollapsed("u1", new Set([domainKey("zgled.si")]), s);
    expect(loadCollapsed("u1", s)).toEqual(new Set([domainKey("zgled.si")]));
    expect(loadCollapsed("u2", s).size).toBe(0);
    expect(s.getItem(groupsKey("u1"))).not.toContain("zgled");
  });

  it("survives storage that throws", () => {
    expect(loadCollapsed("u1", throwing).size).toBe(0);
    expect(() => saveCollapsed("u1", new Set(["x"]), throwing)).not.toThrow();
  });
});

describe("useMailboxGroups", () => {
  beforeEach(() => useMailboxGroups.setState({ userId: null, collapsed: new Set() }));

  it("toggles a domain closed and open again", () => {
    useMailboxGroups.getState().toggle("zgled.si");
    expect(useMailboxGroups.getState().collapsed.has(domainKey("zgled.si"))).toBe(true);
    useMailboxGroups.getState().toggle("zgled.si");
    expect(useMailboxGroups.getState().collapsed.size).toBe(0);
  });
});
