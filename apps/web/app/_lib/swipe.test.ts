import { describe, expect, it } from "vitest";
import { lockDirection, settle, startsAwayFromEdge, swipeActions, swipeOffset, swipeWidth, SWIPE_BUTTON } from "./swipe";

describe("swipeActions", () => {
  it("offers Archive and Delete where the view archives", () => {
    for (const v of ["inbox", "starred", "sent"] as const) expect(swipeActions(v)).toEqual(["archive", "trash"]);
  });
  it("only what the view already offers elsewhere", () => {
    expect(swipeActions("drafts")).toEqual(["discardDrafts"]);
    expect(swipeActions("trash")).toEqual(["deleteForever"]);
    expect(swipeActions("archive")).toEqual(["trash"]);
    expect(swipeActions("junk")).toEqual(["trash"]);
  });
  it("is as wide as its buttons", () => {
    expect(swipeWidth(swipeActions("inbox").length)).toBe(2 * SWIPE_BUTTON);
  });
});

describe("lockDirection", () => {
  it("waits for a small movement", () => expect(lockDirection(6, 3)).toBeNull());
  it("a mostly vertical move is a scroll", () => expect(lockDirection(-4, 14)).toBe("v"));
  it("a mostly horizontal move is a swipe", () => expect(lockDirection(-14, 5)).toBe("h"));
  it("a diagonal tie goes to scrolling", () => expect(lockDirection(-12, 12)).toBe("v"));
});

describe("swipeOffset", () => {
  it("follows the finger left, up to the buttons' width", () => {
    expect(swipeOffset(0, -40, 152)).toBe(-40);
    expect(swipeOffset(0, -400, 152)).toBe(-152);
  });
  it("never goes right of closed (no swipe right)", () => {
    expect(swipeOffset(0, 60, 152)).toBe(0);
    expect(swipeOffset(-152, 60, 152)).toBe(-92);
    expect(swipeOffset(-152, 400, 152)).toBe(0);
  });
});

describe("settle", () => {
  it("by distance", () => {
    expect(settle(-80, 0, 152)).toBe("open");
    expect(settle(-70, 0, 152)).toBe("closed");
  });
  it("a flick wins over the distance", () => {
    expect(settle(-20, -0.8, 152)).toBe("open");
    expect(settle(-140, 0.8, 152)).toBe("closed");
  });
});

describe("startsAwayFromEdge", () => {
  it("leaves the edges to the drawer and the system", () => {
    expect(startsAwayFromEdge(10, 390)).toBe(false);
    expect(startsAwayFromEdge(380, 390)).toBe(false);
    expect(startsAwayFromEdge(200, 390)).toBe(true);
  });
});
