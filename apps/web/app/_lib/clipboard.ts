/**
 * Puts text on the clipboard (TASK-057). The async API where the page may use it; else the old selection copy (a plain
 * http page, an embedded view). Resolves whether it worked, never throws.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // fall through to the selection copy
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  const before = document.activeElement as HTMLElement | null;
  document.body.append(area);
  area.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    before?.focus?.({ preventScroll: true });
  }
}

/** What "Cmd/Ctrl+C" on a selected recipient chip copies: `Name <address>`, or the bare address without a name. */
export function recipientText(r: { name: string | null; address: string }): string {
  return r.name ? `${r.name} <${r.address}>` : r.address;
}
