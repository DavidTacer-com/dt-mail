import { describe, expect, it } from "vitest";
import { tokens } from "@dt-mail/tokens";
import { domainOf, groupByDomain, localPartOf, mailboxesInDomain, mailboxViewCounts, markerIndexes, shortLabels, sumViewCounts } from "./mailboxes";

const box = (n: number) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` });

describe("markerIndexes", () => {
  it("gives the same mailbox the same colour regardless of the other mailboxes when it is free", () => {
    const a = markerIndexes([box(1)]).get(box(1).id);
    expect(markerIndexes([box(1), box(2)]).get(box(1).id)).toBe(a);
    expect(markerIndexes([box(1)])).toEqual(markerIndexes([box(1)]));
    // Without a clash the order of the list does not matter.
    const [x, y] = [markerIndexes([box(1)]).get(box(1).id), markerIndexes([box(2)]).get(box(2).id)];
    expect(x).not.toBe(y); // these two ids do not clash
    expect(markerIndexes([box(2), box(1)]).get(box(1).id)).toBe(x);
    expect(markerIndexes([box(2), box(1)]).get(box(2).id)).toBe(y);
  });

  it("never repeats a colour up to the palette size, then wraps", () => {
    const n = tokens.marker.light.length;
    const boxes = Array.from({ length: n }, (_, i) => box(i + 1));
    const markers = markerIndexes(boxes);
    expect(new Set(markers.values()).size).toBe(n);
    for (const m of markers.values()) expect(m >= 0 && m < n).toBe(true);
    // One more than the palette: it still gets a valid colour (shared), the loop ends.
    const more = markerIndexes([...boxes, box(n + 1)]);
    expect(more.size).toBe(n + 1);
    expect(more.get(box(n + 1).id)).toBeLessThan(n);
  });

  it("is empty for no mailboxes", () => {
    expect(markerIndexes([]).size).toBe(0);
  });
});

describe("shortLabels", () => {
  it("uses the local part when it is unique, else the full address", () => {
    const labels = shortLabels([
      { id: "a", address: "info@zgled.si" },
      { id: "b", address: "Info@primer.si" },
      { id: "c", address: "eva@zgled.si" },
    ]);
    expect(labels.get("a")).toBe("info@zgled.si");
    expect(labels.get("b")).toBe("Info@primer.si");
    expect(labels.get("c")).toBe("eva");
  });
});

describe("mailboxViewCounts", () => {
  it("sums folders per role and leaves out custom folders and starred", () => {
    const counts = mailboxViewCounts([
      { specialUse: "inbox", unreadCount: 3, totalCount: 10 },
      { specialUse: "archive", unreadCount: 1, totalCount: 7 },
      { specialUse: "archive", unreadCount: 0, totalCount: 2 },
      { specialUse: null, unreadCount: 9, totalCount: 9 },
      { specialUse: "flagged", unreadCount: 5, totalCount: 5 },
      { specialUse: "drafts", unreadCount: 0, totalCount: 2 },
    ]);
    expect(counts).toEqual([
      { view: "inbox", unreadCount: 3, totalCount: 10 },
      { view: "archive", unreadCount: 1, totalCount: 9 },
      { view: "drafts", unreadCount: 0, totalCount: 2 },
    ]);
    expect(counts.find((c) => c.view === "starred")).toBeUndefined();
  });

  it("is empty for a mailbox without folders", () => {
    expect(mailboxViewCounts([])).toEqual([]);
  });
});

describe("groupByDomain", () => {
  const mb = (id: string, address: string, isPrimary = false) => ({ id, address, isPrimary });
  const shape = (groups: ReturnType<typeof groupByDomain<ReturnType<typeof mb>>>) => groups.map((g) => [g.domain, g.mailboxes.map((m) => m.address)]);

  it("puts the primary mailbox's domain first, then the other domains alphabetically, addresses sorted inside", () => {
    const groups = groupByDomain([
      mb("1", "zeta@primer.org"),
      mb("2", "partners@zgled.si"),
      mb("3", "hello@zgled.si", true),
      mb("4", "ana@alfa.example"),
      mb("5", "info@primer.org"),
      mb("6", "admin@zgled.si"),
    ]);
    expect(shape(groups)).toEqual([
      ["zgled.si", ["admin@zgled.si", "hello@zgled.si", "partners@zgled.si"]],
      ["alfa.example", ["ana@alfa.example"]],
      ["primer.org", ["info@primer.org", "zeta@primer.org"]],
    ]);
  });

  it("groups case-insensitively and sorts case-insensitively, keeping the address as typed", () => {
    const groups = groupByDomain([mb("1", "Info@Zgled.SI"), mb("2", "ana@zgled.si"), mb("3", "Bor@ZGLED.si")]);
    expect(shape(groups)).toEqual([["zgled.si", ["ana@zgled.si", "Bor@ZGLED.si", "Info@Zgled.SI"]]]);
  });

  it("keeps a primary group of one first and orders the rest alphabetically", () => {
    const groups = groupByDomain([mb("1", "b@beta.example"), mb("2", "me@zulu.example", true), mb("3", "a@alfa.example")]);
    expect(groups.map((g) => g.domain)).toEqual(["zulu.example", "alfa.example", "beta.example"]);
  });

  it("orders every domain alphabetically when no mailbox is primary", () => {
    expect(groupByDomain([mb("1", "x@c.example"), mb("2", "x@a.example"), mb("3", "x@b.example")]).map((g) => g.domain)).toEqual(["a.example", "b.example", "c.example"]);
  });

  it("breaks a tie of equal addresses by id, so the order is stable", () => {
    const groups = groupByDomain([mb("b", "x@a.example"), mb("a", "X@a.example")]);
    expect(groups[0]!.mailboxes.map((m) => m.id)).toEqual(["a", "b"]);
  });

  it("is empty for no mailboxes and does not change its input", () => {
    expect(groupByDomain([])).toEqual([]);
    const input = [mb("1", "b@a.example"), mb("2", "a@a.example")];
    groupByDomain(input);
    expect(input.map((m) => m.id)).toEqual(["1", "2"]);
  });

  it("splits at the last @ for the domain and the local part", () => {
    expect(domainOf("Hello@Zgled.SI")).toBe("zgled.si");
    expect(localPartOf("Hello@Zgled.SI")).toBe("Hello");
    expect(domainOf('"a@b"@primer.org')).toBe("primer.org");
    expect(localPartOf('"a@b"@primer.org')).toBe('"a@b"');
  });
});

describe("mailboxesInDomain and sumViewCounts (TASK-035-2)", () => {
  const box = (id: string, address: string, isPrimary = false) => ({ id, address, isPrimary });
  const boxes = [box("3", "b@Alfa.Example"), box("1", "a@alfa.example", true), box("2", "x@beta.example")];
  it("the group's mailboxes in the switcher's order; any case; none for a domain without mailboxes", () => {
    expect(mailboxesInDomain(boxes, "ALFA.example").map((m) => m.id)).toEqual(["1", "3"]);
    expect(mailboxesInDomain(boxes, "beta.example").map((m) => m.id)).toEqual(["2"]);
    expect(mailboxesInDomain(boxes, "gamma.example")).toEqual([]);
    expect(mailboxesInDomain(boxes, "example")).toEqual([]);
  });
  it("sums unread and total per view; a view only one mailbox has is kept; empty input is empty", () => {
    const sum = sumViewCounts([
      [{ view: "inbox", unreadCount: 2, totalCount: 10 }, { view: "trash", unreadCount: 0, totalCount: 3 }],
      [{ view: "inbox", unreadCount: 1, totalCount: 5 }, { view: "sent", unreadCount: 0, totalCount: 4 }],
    ]);
    expect(sum).toEqual([
      { view: "inbox", unreadCount: 3, totalCount: 15 },
      { view: "trash", unreadCount: 0, totalCount: 3 },
      { view: "sent", unreadCount: 0, totalCount: 4 },
    ]);
    expect(sumViewCounts([])).toEqual([]);
  });
});
