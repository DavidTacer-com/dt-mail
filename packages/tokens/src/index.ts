/**
 * Design tokens as platform-neutral data (ADR-013). Direction "A · Papir" (docs/design/DESIGN.md).
 * The web app turns them into CSS custom properties; native clients read the same values.
 */
export const colorTokens = [
  "paper", // app ground, sidebar
  "surface", // list and reading surfaces
  "hover",
  "line",
  "field", // input borders: ≥ 3:1 against paper and surface (WCAG 1.4.11)
  "ink", // text, primary button, links, focus
  "muted", // secondary text
  "selected", // selected row, active nav item
  "chip",
  "chipInk",
  "notice", // banners (image blocking)
  "inverse", // text on ink surfaces
  "brand", // DT green: only the unread block and the logo
  "danger",
  "star", // the filled star of a starred thread (TASK-034c); amber, ≥ 3:1 on every list surface
] as const;
export type ColorToken = (typeof colorTokens)[number];
export type Theme = "light" | "dark";

export const tokens = {
  color: {
    light: {
      paper: "#F3EFE6",
      surface: "#FBF9F4",
      hover: "#F0EBDF",
      line: "#E2DCCE",
      field: "#857E71",
      ink: "#1E1C17",
      muted: "#5F5A4F",
      selected: "#ECE6D8",
      chip: "#ECE6D8",
      chipInk: "#4A463D",
      notice: "#F1ECDF",
      inverse: "#FBF9F4",
      brand: "#92F90A",
      danger: "#A3261B",
      star: "#9A6700",
    },
    dark: {
      paper: "#161512",
      surface: "#1D1C18",
      hover: "#24231E",
      line: "#33302A",
      field: "#77715F",
      ink: "#ECE7DC",
      muted: "#ABA496",
      selected: "#2A2823",
      chip: "#2A2823",
      chipInk: "#CFC9BC",
      notice: "#24231E",
      inverse: "#161512",
      brand: "#92F90A",
      danger: "#F08A7E",
      star: "#E3B341",
    },
  } satisfies Record<Theme, Record<ColorToken, string>>,
  /**
   * Mailbox markers (TASK-033): one colour per mailbox in unified lists, never the only signal (a label goes with
   * it). Muted earth hues, ≥ 3:1 against paper, surface, hover and selected (WCAG 1.4.11), every hue ≥ 40° away from
   * the brand lime (it marks unread in the same row), no danger red; dark ones desaturated, never pastel. Every pair is
   * ≥ 30° apart in hue or ≥ 1.4:1 apart in lightness (neighbouring hues alternate a darker and a lighter step).
   */
  marker: {
    light: ["#793D23", "#2D7773", "#5965B8", "#975299", "#21573E", "#886727", "#2A516E", "#A7506A"],
    dark: ["#D8A28A", "#458C89", "#747EBB", "#A76CA9", "#7EBA9E", "#9B7D42", "#92B2C9", "#B16E82"],
  } satisfies Record<Theme, readonly string[]>,
  font: {
    ui: '"Source Sans 3", system-ui, sans-serif',
    read: '"Literata", Georgia, serif',
  },
  size: { ui: "15.5px", small: "14px", read: "17px", title: "26px" },
  radius: { control: "6px" },
} as const;

const HEX = /^#[0-9a-fA-F]{6}$/;
/** `chipInk` → `chip-ink` */
const kebab = (name: string) => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/**
 * Tenant colour overrides (white-label). Only known colour tokens with a 6-digit hex value are kept;
 * anything else is dropped, because the values end up in a style attribute.
 */
export function sanitizeOverrides(input: unknown): Partial<Record<ColorToken, string>> {
  const out: Partial<Record<ColorToken, string>> = {};
  if (!input || typeof input !== "object") return out;
  for (const name of colorTokens) {
    const value = (input as Record<string, unknown>)[name];
    if (typeof value === "string" && HEX.test(value)) out[name] = value;
  }
  return out;
}

/** CSS custom properties for one theme, e.g. `--dt-color-ink`, plus fonts and sizes. */
export function cssVariables(theme: Theme, overrides: unknown = {}): Record<string, string> {
  const colors = { ...tokens.color[theme], ...sanitizeOverrides(overrides) };
  const vars: Record<string, string> = {};
  for (const name of colorTokens) vars[`--dt-color-${kebab(name)}`] = colors[name];
  tokens.marker[theme].forEach((c, i) => (vars[`--dt-marker-${i}`] = c));
  vars["--dt-font-ui"] = tokens.font.ui;
  vars["--dt-font-read"] = tokens.font.read;
  for (const [k, v] of Object.entries(tokens.size)) vars[`--dt-size-${k}`] = v;
  vars["--dt-radius-control"] = tokens.radius.control;
  return vars;
}

/** The same variables as a CSS declaration block body, for a stylesheet. */
export function cssText(theme: Theme, overrides: unknown = {}): string {
  return Object.entries(cssVariables(theme, overrides))
    .map(([k, v]) => `${k}: ${v};`)
    .join(" ");
}
