import { describe, expect, it } from "vitest";
import { tokens } from "@dt-mail/tokens";
import { mailboxViewCounts, markerIndexes, shortLabels } from "./mailboxes";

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
