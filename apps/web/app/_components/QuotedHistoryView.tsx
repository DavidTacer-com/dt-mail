"use client";
import { useId, useState } from "react";
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { useT } from "../_lib/i18n";
import { Icon } from "./Icon";
import { QuoteToggle } from "./QuoteToggle";
import { Tooltip } from "./Tooltip";

/**
 * A reply's quoted history in the composer (TASK-068): collapsed behind "⋯" as in Gmail, so the window shows what the
 * user writes and the signature, not the whole conversation. "⋯" opens it in place to read or edit, and closes it
 * again. Whether it is open is only this window's view: the editor's HTML (the draft, the sent message) always holds
 * the whole quote, and a reopened draft starts collapsed. Toggling changes no document, so undo and autosave never see it.
 * The × beside it removes the whole quote (TASK-078): an ordinary edit, so Ctrl+Z brings it back.
 */
export function QuotedHistoryView({ deleteNode, editor }: NodeViewProps) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const id = useId();
  const label = t("compose.removeQuote");
  return (
    <NodeViewWrapper data-quoted-history="" className="dt-quoted">
      <div contentEditable={false} className="flex items-center gap-1">
        <QuoteToggle expanded={open} onToggle={() => setOpen((v) => !v)} controls={id} />
        {editor.isEditable && (
          <Tooltip label={label}>
            <button
              type="button"
              data-remove-quote=""
              aria-label={label}
              // Keep the editor's selection, as the toggle does.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                deleteNode();
                editor.commands.focus();
              }}
              className="grid size-6 place-items-center rounded-full text-muted hover:bg-hover hover:text-danger focus-visible:outline-2 focus-visible:outline-ink"
            >
              <Icon name="close" size={14} />
            </button>
          </Tooltip>
        )}
      </div>
      <NodeViewContent as="div" id={id} className="gmail_quote" hidden={!open} />
    </NodeViewWrapper>
  );
}
