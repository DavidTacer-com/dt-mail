/**
 * Content a sender hides on purpose (TASK-016d, ADR-039): preheaders, spacer filler, desktop/mobile alternates. Outlook
 * and other clients never show it; we drop it. Used by the server's sanitiser on the raw inline style (before unsafe
 * properties are removed) and by the web client on stored bodies, whose `overflow`, `opacity`, `visibility` and
 * `mso-hide` were already removed by an older sanitiser (only zero sizes, `font-size: 0` or `transparent` remain).
 * No dependencies: the web bundle imports this file on its own (`@dt-mail/mail-html/hidden`).
 */

/** Lower-cased property → value (without `!important`) of an inline style; later declarations win. */
export function parseStyle(style: string | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!style) return out;
  for (const decl of style.split(";")) {
    const at = decl.indexOf(":");
    if (at < 1) continue;
    const prop = decl.slice(0, at).trim().toLowerCase();
    const value = decl.slice(at + 1).replace(/!\s*important\s*$/i, "").trim().toLowerCase();
    if (prop && value) out.set(prop, value);
  }
  return out;
}

/** `0`, `0px`, `0%`, `0.0em`, `-0` … */
const zero = (value: string | undefined) => value !== undefined && /^[-+]?0*\.?0+(px|pt|em|rem|%|ex|ch)?$/.test(value);
const transparent = (value: string | undefined) =>
  value !== undefined && (value === "transparent" || /^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(\.0+)?\s*\)$/.test(value));

/**
 * True when an element with this inline style (and `hidden` attribute) is meant to be invisible:
 * `display: none`, `visibility: hidden|collapse`, `opacity: 0`, `mso-hide: all`, the `hidden` attribute; a zero width
 * or max-width (text in it would wrap one letter per line); a zero height or max-height together with
 * `overflow: hidden`, `font-size: 0`, `line-height: 0` or transparent text; `font-size: 0` together with
 * `line-height: 0` or transparent text. `font-size: 0` alone is kept: layouts set it on a cell that holds inline-block
 * columns with their own size.
 */
export function isHiddenStyle(style: string | null | undefined, hiddenAttr = false): boolean {
  if (hiddenAttr) return true;
  const s = parseStyle(style);
  if (s.size === 0) return false;
  if (s.get("display") === "none") return true;
  if (/^(hidden|collapse)$/.test(s.get("visibility") ?? "")) return true;
  const opacity = s.get("opacity");
  if (opacity !== undefined && /^[-+]?[\d.]+%?$/.test(opacity) && parseFloat(opacity) <= 0.01) return true;
  if (s.get("mso-hide") === "all") return true;
  if (zero(s.get("width")) || zero(s.get("max-width"))) return true;
  const noText = zero(s.get("font-size")) || zero(s.get("line-height")) || transparent(s.get("color"));
  if ((zero(s.get("height")) || zero(s.get("max-height"))) && (s.get("overflow") === "hidden" || noText)) return true;
  if (zero(s.get("font-size")) && (zero(s.get("line-height")) || transparent(s.get("color")))) return true;
  return false;
}
