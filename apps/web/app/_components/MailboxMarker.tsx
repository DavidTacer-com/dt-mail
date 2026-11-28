import { markerVar } from "../_lib/mailboxes";

/** The mailbox's colour square (DESIGN: small square marker). Decorative: the address or label goes with it. */
export function MailboxMarker({ marker, className = "size-2.5" }: { marker: number; className?: string }) {
  return <span aria-hidden className={`inline-block shrink-0 ${className}`} style={{ background: markerVar(marker) }} />;
}

/** "All inboxes": the first four mailboxes' squares as one 2×2 block, like the DT mark's blocks. */
export function AllMarker({ markers }: { markers: number[] }) {
  const cells = [0, 1, 2, 3].map((i) => markers[i % Math.max(markers.length, 1)]);
  return (
    <span aria-hidden className="grid size-3 shrink-0 grid-cols-2 gap-px">
      {cells.map((m, i) => (
        <span key={i} style={{ background: m === undefined ? "var(--dt-color-ink)" : markerVar(m) }} />
      ))}
    </span>
  );
}
