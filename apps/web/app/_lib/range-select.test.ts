import { describe, expect, it } from "vitest";
import { extendSelect, rangeSelect, span, toggleOne } from "./range-select";

const ids = ["a", "b", "c", "d", "e", "f", "g"];
const set = (...x: string[]) => new Set(x);
const sorted = (s: Set<string>) => ids.filter((i) => s.has(i));

describe("span", () => {
  it("is inclusive and in list order either way", () => {
    expect(span(ids, "b", "e")).toEqual(["b", "c", "d", "e"]);
    expect(span(ids, "e", "b")).toEqual(["b", "c", "d", "e"]);
    expect(span(ids, "c", "c")).toEqual(["c"]);
  });
  it("is null when a row is not in the list", () => {
    expect(span(ids, "b", "zz")).toBeNull();
    expect(span(ids, "zz", "b")).toBeNull();
  });
});

describe("toggleOne", () => {
  it("adds, removes and does not change its input", () => {
    const s = set("a");
    expect(sorted(toggleOne(s, "b"))).toEqual(["a", "b"]);
    expect(sorted(toggleOne(s, "a"))).toEqual([]);
    expect(sorted(s)).toEqual(["a"]);
  });
});

describe("rangeSelect", () => {
  it("checks the rows from the anchor to the target, inclusive; the anchor stays", () => {
    const r = rangeSelect(set("b"), ids, "b", "f");
    expect(sorted(r.selected)).toEqual(["b", "c", "d", "e", "f"]);
    expect(r.anchor).toBe("b");
  });
  it("works upwards (reverse direction)", () => {
    const r = rangeSelect(set("e"), ids, "e", "b");
    expect(sorted(r.selected)).toEqual(["b", "c", "d", "e"]);
  });
  it("a second Shift-click measures from the same anchor and keeps what was checked", () => {
    const first = rangeSelect(set("b"), ids, "b", "d");
    const second = rangeSelect(first.selected, ids, first.anchor, "f");
    expect(sorted(second.selected)).toEqual(["b", "c", "d", "e", "f"]);
    expect(second.anchor).toBe("b");
  });
  it("on a checked target it unchecks the range (Gmail)", () => {
    const r = rangeSelect(set("a", "b", "c", "d", "e"), ids, "b", "d");
    expect(sorted(r.selected)).toEqual(["a", "e"]);
    expect(r.anchor).toBe("b");
  });
  it("leaves rows outside the range alone", () => {
    const r = rangeSelect(set("a", "g"), ids, "c", "e");
    expect(sorted(r.selected)).toEqual(["a", "c", "d", "e", "g"]);
  });
  it("without an anchor it is a plain toggle and the target becomes the anchor", () => {
    const r = rangeSelect(set(), ids, null, "d");
    expect(sorted(r.selected)).toEqual(["d"]);
    expect(r.anchor).toBe("d");
  });
  it("an anchor whose row vanished (moved, deleted, other scope) falls back the same way", () => {
    const r = rangeSelect(set("c"), ids, "gone", "e");
    expect(sorted(r.selected)).toEqual(["c", "e"]);
    expect(r.anchor).toBe("e");
  });
  it("a target that is not loaded changes nothing but the toggle of that id", () => {
    const r = rangeSelect(set("a"), ids, "a", "unloaded");
    expect(r.anchor).toBe("unloaded");
    expect(sorted(r.selected)).toEqual(["a"]);
  });
  it("only spans loaded rows: rows past the loaded end are not invented", () => {
    const loaded = ids.slice(0, 4);
    expect(sorted(rangeSelect(set("b"), loaded, "b", "d").selected)).toEqual(["b", "c", "d"]);
  });
  it("does not change its input", () => {
    const s = set("b");
    rangeSelect(s, ids, "b", "e");
    expect(sorted(s)).toEqual(["b"]);
  });
});

describe("extendSelect (Shift+↑/↓)", () => {
  it("extends down from the anchor one row at a time", () => {
    let s = set("b");
    s = extendSelect(s, ids, "b", "b", "c");
    s = extendSelect(s, ids, "b", "c", "d");
    s = extendSelect(s, ids, "b", "d", "e");
    expect(sorted(s)).toEqual(["b", "c", "d", "e"]);
  });
  it("moving back toward the anchor unchecks the row left", () => {
    const s = extendSelect(set("b", "c", "d", "e"), ids, "b", "e", "d");
    expect(sorted(s)).toEqual(["b", "c", "d"]);
  });
  it("crossing the anchor flips the side", () => {
    let s = extendSelect(set("c", "d"), ids, "c", "d", "c");
    expect(sorted(s)).toEqual(["c"]);
    s = extendSelect(s, ids, "c", "c", "b");
    expect(sorted(s)).toEqual(["b", "c"]);
  });
  it("starting with nothing checked selects the anchor and the next row", () => {
    expect(sorted(extendSelect(set(), ids, "c", "c", "d"))).toEqual(["c", "d"]);
  });
  it("keeps rows ticked outside the range", () => {
    expect(sorted(extendSelect(set("a", "c"), ids, "c", "c", "d"))).toEqual(["a", "c", "d"]);
  });
  it("a row outside the list changes nothing", () => {
    expect(sorted(extendSelect(set("c"), ids, "gone", "c", "d"))).toEqual(["c"]);
    expect(sorted(extendSelect(set("c"), ids, "c", "c", "gone"))).toEqual(["c"]);
  });
});
