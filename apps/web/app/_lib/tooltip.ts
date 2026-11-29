/** Placement and text of the shared Tooltip (TASK-034); pure, so it is unit tested. */

const GAP = 6;
/** Distance kept from every viewport edge. */
export const EDGE = 8;

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Below the control, centred on it; above when it would not fit below (and fits above); then shifted so it stays
 * `EDGE` px inside the viewport on every side.
 */
export function placeTooltip(anchor: Box, tip: { width: number; height: number }, viewport: { width: number; height: number }): { left: number; top: number } {
  const below = anchor.top + anchor.height + GAP;
  const above = anchor.top - GAP - tip.height;
  const top = below + tip.height <= viewport.height - EDGE || above < EDGE ? below : above;
  const left = anchor.left + anchor.width / 2 - tip.width / 2;
  const clamp = (v: number, size: number, max: number) => Math.max(EDGE, Math.min(v, max - EDGE - size));
  return { left: Math.round(clamp(left, tip.width, viewport.width)), top: Math.round(clamp(top, tip.height, viewport.height)) };
}

/** `["Mod", "B"]` → "⌘B" on Apple devices, "Ctrl+B" elsewhere; `["Esc"]` → "Esc". */
export function shortcutText(keys: string[], apple: boolean): string {
  const names = keys.map((k) => (k === "Mod" ? (apple ? "⌘" : "Ctrl") : k === "Shift" && apple ? "⇧" : k));
  return names.join(apple ? "" : "+");
}
