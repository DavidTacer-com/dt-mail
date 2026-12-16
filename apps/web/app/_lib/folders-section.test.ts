import { beforeEach, describe, expect, it } from "vitest";
import { foldersCollapsedKey, loadFoldersCollapsed, saveFoldersCollapsed, useFoldersSection } from "./folders-section";

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}
const throwing = {
  getItem() {
    throw new Error("blocked");
  },
  setItem() {
    throw new Error("blocked");
  },
  removeItem() {
    throw new Error("blocked");
  },
} as unknown as Storage;

describe("Moje mape collapsed state (TASK-069)", () => {
  it("is expanded by default and per user", () => {
    const s = new MemoryStorage() as unknown as Storage;
    expect(loadFoldersCollapsed("u1", s)).toBe(false);
    saveFoldersCollapsed("u1", true, s);
    expect(loadFoldersCollapsed("u1", s)).toBe(true);
    expect(loadFoldersCollapsed("u2", s)).toBe(false);
    saveFoldersCollapsed("u1", false, s);
    expect(s.getItem(foldersCollapsedKey("u1"))).toBeNull();
  });

  it("survives storage that throws or is missing", () => {
    expect(loadFoldersCollapsed("u1", throwing)).toBe(false);
    expect(() => saveFoldersCollapsed("u1", true, throwing)).not.toThrow();
    expect(loadFoldersCollapsed("u1", undefined)).toBe(false);
  });

  describe("store", () => {
    beforeEach(() => useFoldersSection.setState({ userId: null, collapsed: false }));
    it("toggles; without a stored choice a user starts expanded", () => {
      useFoldersSection.getState().load("u-none");
      expect(useFoldersSection.getState().collapsed).toBe(false);
      useFoldersSection.getState().toggle();
      expect(useFoldersSection.getState().collapsed).toBe(true);
      useFoldersSection.getState().toggle();
      expect(useFoldersSection.getState().collapsed).toBe(false);
    });
  });
});
