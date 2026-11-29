/**
 * Colour adaptation of HTML mail for the dark theme (TASK-016c, ADR-036). Pure functions: parsing computed CSS
 * colours, sRGB ⇄ OKLab, WCAG contrast, and the remapping rules. The walk over the frame document lives in
 * `adaptMailDocument` (below) and is called by `MailFrame` from the parent (the frame runs no scripts, ADR-028).
 *
 * Model: lightness is remapped in OKLab/OKLCH (perceptual), hue is kept, chroma is kept as far as sRGB allows.
 * - Backgrounds: near-white greys → exactly the app's surface (the mail merges with the pane); other light neutral and
 *   pastel grounds → dark, just above the surface, tint kept; dark grounds and strongly coloured fills (buttons, bands)
 *   stay. Transparent stays transparent.
 * - Text: dark → light (black lands on the app's ink), already light text stays; then the lightness is moved, hue kept,
 *   until the text reaches 6:1 where it can, WCAG AA (4.5:1) at least, against its new background.
 * - Borders: light greys → the app's divider colour; outlines of a box that merged with its ground disappear
 *   (`adaptMailDocument`).
 */

export interface Rgba {
  r: number; // 0–255
  g: number;
  b: number;
  a: number; // 0–1
}

/** OKLab: perceptual lightness `l` (0–1) and the two colour axes; chroma = hypot(a, b), hue = atan2(b, a). */
export interface Oklab {
  l: number;
  a: number;
  b: number;
}

/** WCAG AA for body text. */
export const MIN_CONTRAST = 4.5;

const RGB_FN = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i;
const HEX_COLOUR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** `rgb()`/`rgba()` as computed styles give them, `#hex`, `transparent`; anything else is null (see `parseAny`). */
export function parseColour(value: string): Rgba | null {
  const v = value.trim();
  if (v === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const m = RGB_FN.exec(v);
  if (m) {
    const alpha = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return { r: +m[1]!, g: +m[2]!, b: +m[3]!, a: Math.min(1, Math.max(0, alpha)) };
  }
  const h = HEX_COLOUR.exec(v)?.[1];
  if (!h) return null;
  const full = h.length <= 4 ? [...h].map((c) => c + c).join("") : h;
  const n = (i: number) => parseInt(full.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: full.length === 8 ? n(6) / 255 : 1 };
}

export const rounded = ({ r, g, b, a }: Rgba): Rgba => ({ r: Math.round(r), g: Math.round(g), b: Math.round(b), a });

export const css = ({ r, g, b, a }: Rgba): string =>
  a >= 1 ? `rgb(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)})` : `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${+a.toFixed(3)})`;

const toLinear = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (c: number) => 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** WCAG relative luminance. */
export function luminance({ r, g, b }: Rgba): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

export function contrast(a: Rgba, b: Rgba): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

/** `top` painted over an opaque `bottom`. */
export function over(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a;
  return { r: top.r * a + bottom.r * (1 - a), g: top.g * a + bottom.g * (1 - a), b: top.b * a + bottom.b * (1 - a), a: 1 };
}

export function toOklab(c: Rgba): Oklab {
  const [r, g, b] = [toLinear(c.r), toLinear(c.g), toLinear(c.b)];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    l: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

export const chroma = (o: Oklab) => Math.hypot(o.a, o.b);

/** OKLab → linear sRGB, unclamped (out of gamut when any channel leaves 0–1). */
function linearRgb({ l: L, a: A, b: B }: Oklab): [number, number, number] {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const inGamut = (rgb: [number, number, number]) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

/** OKLab → sRGB, keeping lightness and hue and reducing chroma until the colour exists in sRGB. */
export function fromOklab(o: Oklab, alpha = 1): Rgba {
  const l = Math.min(1, Math.max(0, o.l));
  let k = 1;
  if (!inGamut(linearRgb({ l, a: o.a, b: o.b }))) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 18; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(linearRgb({ l, a: o.a * mid, b: o.b * mid }))) lo = mid;
      else hi = mid;
    }
    k = lo;
  }
  const [r, g, b] = linearRgb({ l, a: o.a * k, b: o.b * k }).map((v) => Math.min(255, Math.max(0, fromLinear(Math.min(1, Math.max(0, v))))));
  return { r: r!, g: g!, b: b!, a: alpha };
}

/**
 * The dark surfaces the mail lands on: the app's surface (where white goes), ink (where black text goes) and the
 * divider colour (where light grey rules go).
 */
export interface DarkTarget {
  surface: Rgba;
  ink: Rgba;
  line?: Rgba;
}

/** Above this lightness a background counts as light and is turned dark. */
const LIGHT_BG = 0.5;
/** Near-white grey grounds (page, card) at or above this lightness become exactly the app's surface. */
const SNAP_L = 0.85;
/** Text is aimed at this contrast where the hue allows (calm, not on the 4.5 floor); AA is the hard minimum. */
export const COMFORT_CONTRAST = 6;
const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** How much a colour counts as neutral (greys, whites, pastels): 1 grey … 0 strongly coloured. */
const neutrality = (o: Oklab, from = 0.05, to = 0.12) => 1 - smoothstep(from, to, chroma(o));
/** A grey (white, light grey, warm or cool grey) rather than a tinted colour. */
const isGrey = (o: Oklab) => chroma(o) < 0.015;

/** A light grey or white (page grounds, card outlines, dividers): what the dark theme turns into its own surfaces. */
export function isLightGrey(c: Rgba): boolean {
  const o = toOklab(c);
  return o.l > LIGHT_BG && isGrey(o);
}

/**
 * A light background turned dark. Near-white greys (the mail's page and card) become exactly the app's surface, so the
 * mail merges with the reading pane instead of showing as a box. Other neutral and pastel grounds are inverted and
 * compressed just above the surface, keeping their tint (info boxes stay visible). Strongly coloured fills (buttons,
 * bands) keep their colour: their own text is fixed against them.
 */
function darkGround(o: Oklab, surface: Oklab): Oklab {
  if (isGrey(o) && o.l >= SNAP_L) return surface;
  const w = neutrality(o);
  const neutralL = surface.l + ((1 - o.l) / (1 - LIGHT_BG)) * (LIGHT_BG - surface.l) * 0.6;
  return { l: neutralL * w + o.l * (1 - w), a: o.a + surface.a * w, b: o.b + surface.b * w };
}

export function adaptBackground(bg: Rgba, target: DarkTarget): Rgba {
  if (bg.a === 0) return bg;
  const o = toOklab(bg);
  return o.l <= LIGHT_BG ? bg : rounded(fromOklab(darkGround(o, toOklab(target.surface)), bg.a));
}

/**
 * Borders: light greys become the app's divider colour (`line`), other light borders follow backgrounds a step
 * lighter so they stay visible, dark borders become light.
 */
export function adaptBorder(border: Rgba, target: DarkTarget): Rgba {
  if (border.a === 0) return border;
  const o = toOklab(border);
  if (o.l > LIGHT_BG) {
    if (isGrey(o) && target.line) return { ...target.line, a: border.a };
    const g = darkGround(o, toOklab(target.surface));
    return rounded(fromOklab({ ...g, l: g.l + 0.08 }, border.a));
  }
  return rounded(fromOklab({ ...o, l: Math.min(0.8, Math.max(0.45, 1 - o.l)) }, border.a));
}

/**
 * Text on `bg` (the new, opaque background behind it): dark text becomes light (black and near-black land on the app's
 * ink, dark greys a little below it), light text stays; near-neutral text takes the ink's tint. Then lightness moves,
 * hue kept, until the contrast reaches `COMFORT_CONTRAST`, or at least `min` (AA) where the comfort is out of reach:
 * the direction away from the background first; if no lightness reaches it, plain white or black does.
 */
export function adaptText(fg: Rgba, bg: Rgba, target: DarkTarget, min = MIN_CONTRAST): Rgba {
  if (fg.a === 0) return fg;
  const o = toOklab(fg);
  const ink = toOklab(target.ink);
  const w = neutrality(o, 0.02, 0.08);
  const tinted = { a: o.a + ink.a * w, b: o.b + ink.b * w };
  const preferred = o.l < LIGHT_BG ? ink.l - (o.l / LIGHT_BG) ** 2 * (ink.l - 0.72) : o.l;
  // Rounded to whole RGB values, as written to CSS: the contrast is checked on exactly what is shown.
  const at = (l: number) => rounded(fromOklab({ l, ...tinted }, 1));
  const away = toOklab(bg).l < 0.6 ? 1 : 0;
  const solve = (want: number) => {
    const ok = (l: number) => contrast(over({ ...at(l), a: fg.a }, bg), bg) >= want;
    if (ok(preferred)) return preferred;
    const reach = (end: number) => {
      if (!ok(end)) return null;
      let [lo, hi] = [preferred, end];
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        if (ok(mid)) hi = mid;
        else lo = mid;
      }
      return hi;
    };
    return reach(away) ?? reach(1 - away);
  };
  const l = solve(Math.max(min, COMFORT_CONTRAST)) ?? solve(min);
  if (l === preferred) return { ...at(l), a: fg.a };
  if (l !== null) return { ...at(l), a: 1 };
  const white = { r: 255, g: 255, b: 255, a: 1 };
  const black = { r: 0, g: 0, b: 0, a: 1 };
  return contrast(white, bg) >= contrast(black, bg) ? white : black;
}

/** Alt text of a blocked image is small (12 px): WCAG AA for normal text. */
export const PLACEHOLDER_TEXT_CONTRAST = MIN_CONTRAST;
/** The placeholder's outline is a quiet frame, yet must show on any ground (Outlook's look). */
export const PLACEHOLDER_OUTLINE_CONTRAST = 1.5;

/**
 * Text and outline colours for a blocked image's placeholder (TASK-016f) on `ground`, the opaque colour actually behind
 * it: muted neutrals with a trace of the ground's hue, on the side away from the ground (light on dark grounds, dark on
 * light ones). Lightness is searched in OKLab (as `adaptText`, ADR-036) for the lowest contrast that still reaches AA for
 * the 12 px text (checked on the rounded RGB value) and a visible 1.5:1 for the outline; where one side cannot reach it
 * (mid-tone brand colours) the other side is tried, and plain white or black is the last resort.
 */
export function placeholderInk(ground: Rgba): { text: Rgba; outline: Rgba } {
  const g = toOklab({ ...ground, a: 1 });
  const tint = { a: g.a * 0.15, b: g.b * 0.15 };
  const at = (l: number) => rounded(fromOklab({ l, ...tint }, 1));
  const solid = { ...ground, a: 1 };
  const towards = (want: number, end: number) => {
    const ok = (l: number) => contrast(at(l), solid) >= want;
    if (!ok(end)) return null;
    // From the ground's own lightness to `end`: the first lightness that reaches `want` (quietest readable colour).
    let [lo, hi] = [g.l, end];
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (ok(mid)) hi = mid;
      else lo = mid;
    }
    return at(hi);
  };
  const pick = (want: number, margin: number) => {
    const first = g.l < 0.6 ? 1 : 0;
    const found = towards(want * margin, first) ?? towards(want * margin, 1 - first) ?? towards(want, first) ?? towards(want, 1 - first);
    if (found) return found;
    const white = { r: 255, g: 255, b: 255, a: 1 };
    const black = { r: 0, g: 0, b: 0, a: 1 };
    return contrast(white, solid) >= contrast(black, solid) ? white : black;
  };
  // A little above the floor so the text reads calmly, not on the edge of AA.
  return { text: pick(PLACEHOLDER_TEXT_CONTRAST, 1.15), outline: pick(PLACEHOLDER_OUTLINE_CONTRAST, 1) };
}
