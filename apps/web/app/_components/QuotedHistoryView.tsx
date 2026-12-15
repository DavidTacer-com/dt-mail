"use client";
import { useId, useState } from "react";
import { NodeViewContent, NodeViewWrapper } from "@tiptap/react";
import { QuoteToggle } from "./QuoteToggle";

/**
 * A reply's quoted history in the composer (TASK-068): collapsed behind "⋯" as in Gmail, so the window shows what the
 * user writes and the signature, not the whole conversation. "⋯" opens it in place to read or edit, and closes it
 * again. Whether it is open is only this window's view: the editor's HTML (the draft, the sent message) always holds
 * the whole quote, and a reopened draft starts collapsed. Toggling changes no document, so undo and autosave never see it.
 */
export function QuotedHistoryView() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <NodeViewWrapper data-quoted-history="" className="dt-quoted">
      <div contentEditable={false}>
        <QuoteToggle expanded={open} onToggle={() => setOpen((v) => !v)} controls={id} />
      </div>
      <NodeViewContent as="div" id={id} className="gmail_quote" hidden={!open} />
    </NodeViewWrapper>
  );
}
