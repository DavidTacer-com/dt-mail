import { describe, expect, it } from "vitest";
import { advancePlan, nextOpen } from "./open-next";

const order = ["a", "b", "c", "d"];

describe("nextOpen", () => {
  it("opens the thread below the removed open one", () => {
    expect(nextOpen(order, "b", ["b"])).toBe("c");
    expect(nextOpen(order, "a", ["a"])).toBe("b");
  });

  it("opens the one above when the open one was the last", () => {
    expect(nextOpen(order, "d", ["d"])).toBe("c");
  });

  it("skips the other removed threads of the same action (bulk), below first, then above", () => {
    expect(nextOpen(order, "b", ["b", "c"])).toBe("d");
    expect(nextOpen(order, "c", ["c", "d"])).toBe("b");
    expect(nextOpen(order, "c", ["a", "b", "c", "d"].filter((x) => x !== "a"))).toBe("a");
  });

  it("is null when nothing remains (the empty reading state)", () => {
    expect(nextOpen(order, "b", order)).toBeNull();
    expect(nextOpen(["a"], "a", ["a"])).toBeNull();
  });

  it("changes nothing when the open thread is not removed, or nothing is open", () => {
    expect(nextOpen(order, "b", ["c"])).toBeUndefined();
    expect(nextOpen(order, "b", [])).toBeUndefined();
    expect(nextOpen(order, undefined, ["a"])).toBeUndefined();
  });

  it("an open thread that is not in the list opens the first remaining one", () => {
    expect(nextOpen(order, "x", ["x"])).toBe("a");
    expect(nextOpen(order, "x", ["x", "a"])).toBe("b");
    expect(nextOpen([], "x", ["x"])).toBeNull();
  });

  it("does not mutate its input", () => {
    const list = [...order];
    nextOpen(list, "b", new Set(["b"]));
    expect(list).toEqual(order);
  });
});

describe("advancePlan", () => {
  it("side by side: opens the next thread and focuses its row", () => {
    expect(advancePlan(order, "b", ["b"], true)).toEqual({ open: "c", focus: "c" });
  });

  it("single pane: back to the list, focus on the row that took the open one's place", () => {
    expect(advancePlan(order, "b", ["b"], false)).toEqual({ open: null, focus: "c" });
  });

  it("nothing left: the list title takes focus", () => {
    expect(advancePlan(["a"], "a", ["a"], true)).toEqual({ open: null, focus: "title" });
  });

  it("null when the open thread stays", () => {
    expect(advancePlan(order, "b", ["a"], true)).toBeNull();
  });
});
