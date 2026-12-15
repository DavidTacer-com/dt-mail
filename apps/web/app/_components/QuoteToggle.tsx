"use client";
import { useT } from "../_lib/i18n";
import { Tooltip } from "./Tooltip";

/**
 * The "⋯" that shows or hides quoted history (TASK-068), as Gmail's "Show trimmed content": under a message in the
 * reading view, and in the composer where a reply's quote is collapsed. A small pill, at least 24 × 24 px to hit.
 */
export function QuoteToggle({ expanded, onToggle, controls }: { expanded: boolean; onToggle: () => void; controls?: string }) {
  const { t } = useT();
  const label = t(expanded ? "quote.hide" : "quote.show");
  return (
    <Tooltip label={label}>
      <button
        type="button"
        data-quote-toggle=""
        aria-label={label}
        aria-expanded={expanded}
        aria-controls={controls}
        // Keep the editor's selection when used in the composer.
        onMouseDown={(e) => e.preventDefault()}
        onClick={onToggle}
        className="my-1 inline-grid h-6 min-w-9 place-items-center rounded-full border border-line bg-hover px-2 text-[15px] leading-none tracking-wider text-muted hover:border-field hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
      >
        <span aria-hidden>⋯</span>
      </button>
    </Tooltip>
  );
}
