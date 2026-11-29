import { describe, expect, it } from "vitest";
import { EDGE, placeTooltip, shortcutText } from "./tooltip";

const vp = { width: 400, height: 300 };
const tip = { width: 100, height: 24 };

describe("placeTooltip", () => {
  it("centres below the control", () => {
    expect(placeTooltip({ left: 150, top: 100, width: 40, height: 30 }, tip, vp)).toEqual({ left: 120, top: 136 });
  });
  it("goes above when there is no room below", () => {
    expect(placeTooltip({ left: 150, top: 260, width: 40, height: 30 }, tip, vp)).toEqual({ left: 120, top: 230 });
  });
  it("never leaves the viewport: left, right and bottom edges", () => {
    expect(placeTooltip({ left: 0, top: 100, width: 20, height: 20 }, tip, vp).left).toBe(EDGE);
    expect(placeTooltip({ left: 390, top: 100, width: 10, height: 20 }, tip, vp).left).toBe(vp.width - EDGE - tip.width);
    // A control as tall as the viewport: no room above or below; it stays inside.
    const p = placeTooltip({ left: 150, top: 0, width: 40, height: 300 }, tip, vp);
    expect(p.top).toBeGreaterThanOrEqual(EDGE);
    expect(p.top + tip.height).toBeLessThanOrEqual(vp.height - EDGE);
  });
  it("a tip wider than the viewport starts at the edge", () => {
    expect(placeTooltip({ left: 10, top: 10, width: 10, height: 10 }, { width: 500, height: 20 }, vp).left).toBe(EDGE);
  });
});

describe("shortcutText", () => {
  it("uses ⌘ on Apple devices and Ctrl+ elsewhere", () => {
    expect(shortcutText(["Mod", "B"], true)).toBe("⌘B");
    expect(shortcutText(["Mod", "B"], false)).toBe("Ctrl+B");
    expect(shortcutText(["Esc"], false)).toBe("Esc");
  });
});
