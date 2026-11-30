// Range selection in the thread list (TASK-015c; rules in docs/tasks/TASK-015c-range-select.md): Shift-click and
// Shift+↑/↓ select the rows between an anchor and a target in the order shown, Cmd/Ctrl-click and Space toggle one.
// Pure, so the rules are unit tested; `ids` is always the loaded rows as shown, top to bottom.

/** The ids from `a` to `b` inclusive in list order (either direction), or null when one of them is not in the list. */
export function span(ids: readonly string[], a: string, b: string): string[] | null {
  const i = ids.indexOf(a);
  const j = ids.indexOf(b);
  if (i < 0 || j < 0) return null;
  return ids.slice(Math.min(i, j), Math.max(i, j) + 1);
}

/** `selected` with `id` toggled. */
export function toggleOne(selected: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(selected);
  if (!next.delete(id)) next.add(id);
  return next;
}

/**
 * Shift-click on `target`: every row from the anchor to it, inclusive, is checked, or unchecked when the target itself
 * was checked (as Gmail does). The anchor stays. Without a usable anchor (none yet, or its row left the list) the click
 * is a plain toggle and the target becomes the anchor.
 */
export function rangeSelect(
  selected: ReadonlySet<string>,
  ids: readonly string[],
  anchor: string | null,
  target: string,
): { selected: Set<string>; anchor: string } {
  const rows = anchor === null ? null : span(ids, anchor, target);
  if (!rows || anchor === null) return { selected: toggleOne(selected, target), anchor: target };
  const next = new Set(selected);
  const check = !selected.has(target);
  for (const id of rows) {
    if (check) next.add(id);
    else next.delete(id);
  }
  return { selected: next, anchor };
}

/**
 * Shift+↑/↓: focus moves from `from` to `to`, and the selection follows. Rows from the anchor to `to` are checked;
 * rows that were in the range up to `from` but are not any more (moving back toward the anchor, or past it) are
 * unchecked. Rows ticked elsewhere stay. A `from` or `to` outside the list changes nothing.
 */
export function extendSelect(selected: ReadonlySet<string>, ids: readonly string[], anchor: string, from: string, to: string): Set<string> {
  const now = span(ids, anchor, to);
  const before = span(ids, anchor, from);
  if (!now || !before) return new Set(selected);
  const next = new Set(selected);
  const keep = new Set(now);
  for (const id of before) if (!keep.has(id)) next.delete(id);
  for (const id of now) next.add(id);
  return next;
}
