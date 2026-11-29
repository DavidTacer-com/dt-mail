import { describe, expect, it } from "vitest";
import { tokens } from "@dt-mail/tokens";
import { adaptBackground, adaptBorder, adaptText, COMFORT_CONTRAST, contrast, css, fromOklab, luminance, MIN_CONTRAST, over, parseColour, PLACEHOLDER_OUTLINE_CONTRAST, PLACEHOLDER_TEXT_CONTRAST, placeholderInk, type Rgba, toOklab } from "./mail-colours";

const c = (v: string) => parseColour(v)!;
const dark = { surface: c(tokens.color.dark.surface), ink: c(tokens.color.dark.ink) };
const hue = (x: Rgba) => {
  const o = toOklab(x);
  return Math.atan2(o.b, o.a);
};
const angle = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const same = (a: Rgba, b: Rgba) => Math.max(Math.abs(a.r - b.r), Math.abs(a.g - b.g), Math.abs(a.b - b.b)) <= 1;

describe("colour basics", () => {
  it("parses computed colours", () => {
    expect(c("rgb(51, 51, 51)")).toEqual({ r: 51, g: 51, b: 51, a: 1 });
    expect(c("rgba(0, 0, 0, 0)")).toEqual({ r: 0, g: 0, b: 0, a: 0 });
    expect(c("rgb(10 20 30 / 50%)")).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(c("#fff")).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(c("transparent").a).toBe(0);
    expect(parseColour("oklch(0.5 0.1 200)")).toBeNull();
    expect(css({ r: 1.4, g: 2, b: 3, a: 1 })).toBe("rgb(1, 2, 3)");
  });
  it("matches WCAG contrast and round-trips through OKLab", () => {
    expect(contrast(c("#000"), c("#fff"))).toBeCloseTo(21, 5);
    expect(contrast(c("#777"), c("#fff"))).toBeCloseTo(4.48, 2);
    for (const v of ["#5b2bd1", "#0b4f6c", "#ffd400", "#e8f0fe", "#7f7f7f"]) expect(same(fromOklab(toOklab(c(v))), c(v))).toBe(true);
    expect(toOklab(c("#fff")).l).toBeCloseTo(1, 3);
    expect(luminance(over({ r: 255, g: 255, b: 255, a: 0.5 }, c("#000")))).toBeCloseTo(luminance(c("#808080")), 2);
  });
});

describe("dark adaptation (TASK-016c)", () => {
  it("lands white and near-white greys exactly on the app's surface; a tinted pastel stays a visible box", () => {
    for (const v of ["#ffffff", "#f2f2f2", "#f7f7f7", "#eeeae2"]) expect(same(adaptBackground(c(v), dark), dark.surface)).toBe(true);
    const mid = adaptBackground(c("#cccccc"), dark);
    expect(luminance(mid)).toBeGreaterThan(luminance(dark.surface));
    expect(toOklab(mid).l).toBeLessThan(0.4);
    expect(contrast(adaptBackground(c("#e8f0fe"), dark), dark.surface)).toBeGreaterThan(1.02);
  });
  it("leaves dark and transparent backgrounds alone; keeps a pastel's hue", () => {
    expect(adaptBackground(c("#0b4f6c"), dark)).toEqual(c("#0b4f6c"));
    expect(adaptBackground(c("rgba(0, 0, 0, 0)"), dark).a).toBe(0);
    const pastel = adaptBackground(c("#e8f0fe"), dark);
    expect(toOklab(pastel).l).toBeLessThan(0.35);
    expect(angle(hue(pastel), hue(c("#e8f0fe")))).toBeLessThan(0.6);
  });
  it("keeps a bright button's fill as it is", () => {
    expect(same(adaptBackground(c("#ffd400"), dark), c("#ffd400"))).toBe(true);
    expect(same(adaptBackground(c("#5b2bd1"), dark), c("#5b2bd1"))).toBe(true);
  });
  it("turns black text into the app's ink and dark text light, keeping link hues", () => {
    expect(same(adaptText(c("#000"), dark.surface, dark), dark.ink)).toBe(true);
    const grey = adaptText(c("#333333"), dark.surface, dark);
    expect(toOklab(grey).l).toBeGreaterThan(0.8);
    expect(toOklab(adaptText(c("#111111"), dark.surface, dark)).l).toBeGreaterThan(toOklab(dark.ink).l - 0.04); // headings ≈ ink
    expect(contrast(adaptText(c("#7f7f7f"), dark.surface, dark), dark.surface)).toBeGreaterThanOrEqual(COMFORT_CONTRAST); // grey signature not on the floor
    const link = adaptText(c("#1a0dab"), dark.surface, dark);
    expect(angle(hue(link), hue(c("#1a0dab")))).toBeLessThan(0.15);
    expect(contrast(link, dark.surface)).toBeGreaterThanOrEqual(COMFORT_CONTRAST);
  });
  it("keeps light text on a dark brand band and makes text dark on a kept bright button", () => {
    expect(same(adaptText(c("#fff"), c("#0b4f6c"), dark), c("#fff"))).toBe(true); // light text stays
    expect(contrast(adaptText(c("#fff"), c("#0b4f6c"), dark), c("#0b4f6c"))).toBeGreaterThanOrEqual(MIN_CONTRAST);
    const button = adaptBackground(c("#ffd400"), dark);
    const label = adaptText(c("#1b1b1b"), button, dark);
    expect(contrast(label, button)).toBeGreaterThanOrEqual(MIN_CONTRAST);
  });
  it("reaches AA for any text on any adapted background (sampled)", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 255;
    for (let i = 0; i < 2000; i++) {
      const bg = adaptBackground({ r: rnd(), g: rnd(), b: rnd(), a: 1 }, dark);
      const fg = adaptText({ r: rnd(), g: rnd(), b: rnd(), a: 1 }, bg, dark);
      expect(contrast(parseColour(css(fg))!, bg)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    }
  });
  it("turns grey dividers into the app's line colour and dark borders light", () => {
    const line = c(tokens.color.dark.line);
    expect(adaptBorder(c("#eeeeee"), { ...dark, line })).toEqual(line);
    expect(contrast(adaptBorder(c("#eeeeee"), dark), dark.surface)).toBeGreaterThan(1.2); // without a line token
    expect(toOklab(adaptBorder(c("#000"), dark)).l).toBeGreaterThan(0.7);
  });
});

describe("blocked image placeholder ink (TASK-016f)", () => {
  // Grounds a logo box sits on: the mail's black band, white, brand colours (mid-tones included), the fallback colour of
  // a gradient, a near-black footer, our own light and dark surfaces, and every grey step.
  const grounds = [
    "#000000", "#ffffff", "#e30613", "#4b3bd8", "#ffd400", "#00857c", "#1a1a1a", "#808080", "#777777", "#ff6600",
    "#0078d4", "#7f7f7f", tokens.color.light.surface, tokens.color.dark.surface, "#f3f2ef", "#2b2622",
    ...Array.from({ length: 52 }, (_, i) => `rgb(${i * 5}, ${i * 5}, ${i * 5})`),
  ];
  it.each(grounds)("alt text reads at WCAG AA and the outline shows on %s", (g) => {
    const ground = c(g);
    const { text, outline } = placeholderInk(ground);
    expect(text.a).toBe(1);
    expect([text.r, text.g, text.b].every(Number.isInteger)).toBe(true); // what CSS gets is what was checked
    expect(contrast(text, ground)).toBeGreaterThanOrEqual(PLACEHOLDER_TEXT_CONTRAST);
    expect(contrast(outline, ground)).toBeGreaterThanOrEqual(PLACEHOLDER_OUTLINE_CONTRAST);
  });
  it("is light on black and dark on white, and muted rather than pure", () => {
    const onBlack = placeholderInk(c("#000000"));
    expect(toOklab(onBlack.text).l).toBeGreaterThan(0.5);
    expect(toOklab(onBlack.outline).l).toBeGreaterThan(toOklab(c("#000000")).l);
    expect(css(onBlack.text)).not.toBe("rgb(255, 255, 255)");
    const onWhite = placeholderInk(c("#ffffff"));
    expect(toOklab(onWhite.text).l).toBeLessThan(0.6);
    expect(css(onWhite.text)).not.toBe("rgb(0, 0, 0)");
    // The quietest readable colour: not far above the target (a calm label, not a headline).
    expect(contrast(onWhite.text, c("#ffffff"))).toBeLessThan(6.5);
    expect(contrast(onWhite.outline, c("#ffffff"))).toBeLessThan(2);
  });
  it("falls back to the side that can reach AA on mid-tone brand colours", () => {
    const red = c("#e30613"); // white 4.6:1, black 4.4:1: only the light side reaches AA
    expect(contrast(placeholderInk(red).text, red)).toBeGreaterThanOrEqual(MIN_CONTRAST);
    expect(toOklab(placeholderInk(red).text).l).toBeGreaterThan(0.9);
  });
  it("ignores the ground's alpha (the caller composites it first)", () => {
    expect(placeholderInk({ r: 0, g: 0, b: 0, a: 0.4 })).toEqual(placeholderInk(c("#000000")));
  });
});
