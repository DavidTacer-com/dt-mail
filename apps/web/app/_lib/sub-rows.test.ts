import { beforeEach, describe, expect, it, vi } from "vitest";
import { expandable, subRows, useExpanded, type SubRowSource } from "./sub-rows";

const msg = (id: string, extra: Partial<SubRowSource> = {}): SubRowSource => ({
  id, seen: true, flagged: false, draft: false, isSelf: false, sentAt: null, receivedAt: "2026-12-01T10:00:00.000Z", snippet: "Pozdravljeni", from: { name: "Ana Primer", address: "ana@primer.test" }, ...extra,
});

describe("expandable", () => {
  it("only a conversation with more than one message has a chevron", () => {
    expect([0, 1, 2, 40].map(expandable)).toEqual([false, false, true, true]);
  });
});

describe("subRows", () => {
  it("carries each message's own star (TASK-082)", () => {
    const rows = subRows([msg("a"), msg("b", { flagged: true, receivedAt: "2026-12-02T10:00:00.000Z" })]);
    expect(rows.map((r) => [r.id, r.starred])).toEqual([["b", true], ["a", false]]);
  });

  it("lists the messages newest first (the detail is oldest first)", () => {
    const rows = subRows([
      msg("a", { receivedAt: "2026-12-01T10:00:00.000Z" }),
      msg("b", { receivedAt: "2026-12-02T10:00:00.000Z" }),
      msg("c", { receivedAt: "2026-12-03T10:00:00.000Z" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["c", "b", "a"]);
  });

  it("orders by the sent time when there is one, and keeps the later message first on a tie", () => {
    const rows = subRows([
      msg("a", { sentAt: "2026-12-05T10:00:00.000Z", receivedAt: "2026-12-01T10:00:00.000Z" }),
      msg("b", { receivedAt: "2026-12-02T10:00:00.000Z" }),
      msg("c", { receivedAt: "2026-12-02T10:00:00.000Z" }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(["a", "c", "b"]);
  });

  it("marks unread messages, and badges drafts and own sent messages, not received ones", () => {
    const rows = subRows([
      msg("recv"),
      msg("unread", { seen: false }),
      msg("sent", { isSelf: true }),
      msg("draft", { isSelf: true, draft: true }),
    ]);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by.recv).toMatchObject({ unread: false, badge: null });
    expect(by.unread).toMatchObject({ unread: true, badge: null });
    expect(by.sent).toMatchObject({ unread: false, badge: "sent", own: true });
    expect(by.draft).toMatchObject({ badge: "draft" });
  });

  it("names the sender, falls back to the address, and has no name without a sender", () => {
    const rows = subRows([
      msg("a", { from: { name: "  ", address: "x@primer.test" } }),
      msg("b", { from: null }),
      msg("c"),
    ]);
    expect(rows.map((r) => r.who).sort()).toEqual(["Ana Primer", "x@primer.test", null].sort());
  });

  it("an empty conversation and a missing snippet give no rows and an empty line", () => {
    expect(subRows([])).toEqual([]);
    expect(subRows([msg("a", { snippet: null })])[0]!.snippet).toBe("");
  });
});

/** The unit tests run in Node: a minimal sessionStorage on a stubbed window. */
function stubStorage() {
  const data = new Map<string, string>();
  const sessionStorage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), clear: () => data.clear() };
  vi.stubGlobal("window", { sessionStorage });
  return sessionStorage;
}

describe("useExpanded", () => {
  let storage: ReturnType<typeof stubStorage>;
  beforeEach(() => {
    storage = stubStorage();
    useExpanded.setState({ ids: new Set(), hydrated: false });
  });

  it("remembers expanded conversations for the session and collapses them again", () => {
    useExpanded.getState().set("t1", true);
    useExpanded.getState().set("t2", true);
    useExpanded.getState().set("t1", false);
    expect([...useExpanded.getState().ids]).toEqual(["t2"]);
    // A reload of the page (new store state) reads them back from the session.
    useExpanded.setState({ ids: new Set(), hydrated: false });
    useExpanded.getState().hydrate();
    expect([...useExpanded.getState().ids]).toEqual(["t2"]);
  });

  it("works without storage (private mode) and ignores a damaged value", () => {
    vi.stubGlobal("window", { get sessionStorage(): never { throw new Error("blocked"); } });
    useExpanded.getState().set("t9", true); // kept for this page only
    expect(useExpanded.getState().ids.has("t9")).toBe(true);
    useExpanded.setState({ ids: new Set(), hydrated: false });
    useExpanded.getState().hydrate();
    expect(useExpanded.getState().ids.size).toBe(0);
    storage = stubStorage();
    storage.setItem("dt.expanded", "{not json");
    useExpanded.getState().hydrate();
    expect(useExpanded.getState().ids.size).toBe(0);
    storage.setItem("dt.expanded", JSON.stringify(["a", 5, null]));
    useExpanded.setState({ hydrated: false });
    useExpanded.getState().hydrate();
    expect([...useExpanded.getState().ids]).toEqual(["a"]);
  });
});
