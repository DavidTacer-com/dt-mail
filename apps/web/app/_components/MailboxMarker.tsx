import { tokens } from "@dt-mail/tokens";
import { markerVar } from "../_lib/mailboxes";

/** The mailbox's colour square (DESIGN: small square marker). Decorative: the address or label goes with it. */
export function MailboxMarker({ marker, className = "size-2.5" }: { marker: number; className?: string }) {
  return <span aria-hidden className={`inline-block shrink-0 ${className}`} style={{ background: markerVar(marker) }} />;
}

/**
 * "All inboxes": four different marker colours as one 2×2 block, like the DT mark's blocks: the mailboxes' own first,
 * then unused palette colours, so the block never repeats a colour.
 */
export function AllMarker({ markers }: { markers: number[] }) {
  const cells = [...new Set(markers)];
  for (let i = 0; cells.length < 4 && i < tokens.marker.light.length; i++) if (!cells.includes(i)) cells.push(i);
  return (
    // Whole pixels: 6 px cells, 1 px seam (13 px), like the DT mark's grid.
    <span aria-hidden className="grid size-[13px] shrink-0 grid-cols-[6px_6px] grid-rows-[6px_6px] gap-px">
      {cells.slice(0, 4).map((m) => (
        <span key={m} style={{ background: markerVar(m) }} />
      ))}
    </span>
  );
}
