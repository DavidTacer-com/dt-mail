import { describe, expect, it } from "vitest";
import { colorTokens, cssText, cssVariables, sanitizeOverrides, tokens } from "./index.js";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
/** HSL hue in degrees. */
function hue(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (!d) return NaN;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("tokens", () => {
  it("defines every colour token in both themes", () => {
    for (const theme of ["light", "dark"] as const) {
      expect(Object.keys(tokens.color[theme]).sort()).toEqual([...colorTokens].sort());
    }
  });

  it.each(["light", "dark"] as const)("%s: text pairs meet WCAG AA (4.5:1)", (theme) => {
    const c = tokens.color[theme];
    const pairs: [string, string][] = [
      [c.ink, c.paper], [c.ink, c.surface], [c.ink, c.selected], [c.ink, c.notice],
      [c.muted, c.paper], [c.muted, c.surface], [c.muted, c.selected], [c.muted, c.hover],
      [c.chipInk, c.chip], [c.inverse, c.ink], [c.danger, c.surface],
    ];
    for (const [fg, bg] of pairs) expect(contrast(fg, bg), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["light", "dark"] as const)("%s: the tooltip (inverse text on ink, key hint at 80%%) meets WCAG AA", (theme) => {
    const c = tokens.color[theme];
    const mix = (fg: string, bg: string, a: number) =>
      "#" + [1, 3, 5].map((i) => Math.round(parseInt(fg.slice(i, i + 2), 16) * a + parseInt(bg.slice(i, i + 2), 16) * (1 - a)).toString(16).padStart(2, "0")).join("");
    expect(contrast(c.inverse, c.ink)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(mix(c.inverse, c.ink, 0.8), c.ink)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(["light", "dark"] as const)("%s: input borders meet 3:1 (WCAG 1.4.11)", (theme) => {
    const c = tokens.color[theme];
    for (const bg of [c.paper, c.surface]) expect(contrast(c.field, bg), `${c.field} on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it.each(["light", "dark"] as const)("%s: the star meets 3:1 on every list surface", (theme) => {
    const c = tokens.color[theme];
    for (const bg of [c.paper, c.surface, c.hover, c.selected]) expect(contrast(c.star, bg), `${c.star} on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it.each(["light", "dark"] as const)("%s: mailbox markers meet 3:1 on every list surface", (theme) => {
    const c = tokens.color[theme];
    expect(tokens.marker[theme]).toHaveLength(tokens.marker.light.length);
    for (const m of tokens.marker[theme])
      for (const bg of [c.paper, c.surface, c.hover, c.selected]) expect(contrast(m, bg), `${m} on ${bg}`).toBeGreaterThanOrEqual(3);
  });

  it.each(["light", "dark"] as const)("%s: no mailbox marker can be mistaken for the unread lime", (theme) => {
    const brand = hue(tokens.color[theme].brand);
    for (const m of tokens.marker[theme]) {
      const h = hue(m);
      const distance = Math.min(Math.abs(h - brand), 360 - Math.abs(h - brand));
      expect(distance, `${m} hue ${h.toFixed(0)}°`).toBeGreaterThanOrEqual(40);
    }
  });

  it.each(["light", "dark"] as const)("%s: every two mailbox markers can be told apart", (theme) => {
    const m = tokens.marker[theme];
    for (let i = 0; i < m.length; i++)
      for (let j = i + 1; j < m.length; j++) {
        const d = Math.abs(hue(m[i]!) - hue(m[j]!));
        const apart = Math.min(d, 360 - d) >= 30 || contrast(m[i]!, m[j]!) >= 1.4;
        expect(apart, `${m[i]} vs ${m[j]}: ${Math.min(d, 360 - d).toFixed(0)}°, ${contrast(m[i]!, m[j]!).toFixed(2)}:1`).toBe(true);
      }
  });

  it("emits kebab-case CSS variables", () => {
    const vars = cssVariables("dark");
    expect(vars["--dt-color-chip-ink"]).toBe("#CFC9BC");
    expect(vars["--dt-font-read"]).toContain("Literata");
    expect(cssText("light")).toContain("--dt-color-paper: #F3EFE6;");
    expect(vars["--dt-marker-0"]).toBe(tokens.marker.dark[0]);
  });

  it("applies valid tenant overrides and drops everything else", () => {
    expect(sanitizeOverrides({ ink: "#102030", paper: "red", bogus: "#000000", muted: "#123" })).toEqual({ ink: "#102030" });
    expect(sanitizeOverrides({ ink: "#000000; background:url(x)" })).toEqual({});
    expect(sanitizeOverrides(null)).toEqual({});
    expect(cssVariables("light", { ink: "#102030" })["--dt-color-ink"]).toBe("#102030");
  });
});
