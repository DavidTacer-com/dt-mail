"use client";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { HtmlSignature, mailExtensions, QuotedHistory } from "../_lib/editor-schema";
import { QuotedHistoryView } from "./QuotedHistoryView";
import { useT } from "../_lib/i18n";
import { Icon } from "./Icon";
import { MailFrame } from "./MailFrame";
import { Tooltip } from "./Tooltip";

/**
 * An HTML signature in the composer (TASK-041b, ADR-070): its HTML in a sandboxed frame, exactly as the message shows
 * it, not editable. A click (or arrow keys) selects the block; Delete/Backspace or the × button removes it. The frame
 * does not take clicks itself (a transparent cover does), so a link in the signature never opens from the composer.
 */
function HtmlSignatureView({ node, selected, deleteNode, editor }: NodeViewProps) {
  const { t } = useT();
  return (
    <NodeViewWrapper
      data-dt-signature-view=""
      contentEditable={false}
      className={`relative my-1 rounded-control outline-offset-2 ${selected ? "outline outline-2 outline-ink" : "hover:outline hover:outline-1 hover:outline-line"}`}
    >
      <div className="pointer-events-none">
        <MailFrame html={String(node.attrs.html ?? "")} title={t("signature.htmlBlock")} ownImages />
      </div>
      {/* The cover takes the click, so ProseMirror selects the block (the frame's own document would swallow it). */}
      <div aria-hidden className="absolute inset-0" />
      {editor.isEditable && (
        <Tooltip label={t("signature.removeBlock")}>
          <button
            type="button"
            aria-label={t("signature.removeBlock")}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              deleteNode();
              editor.commands.focus();
            }}
            className="absolute right-1 top-1 grid h-8 w-8 place-items-center rounded-control bg-surface/90 text-muted shadow-sm hover:text-ink focus-visible:outline-2 focus-visible:outline-ink"
          >
            <Icon name="close" />
          </button>
        </Tooltip>
      )}
    </NodeViewWrapper>
  );
}

/**
 * The editor's extensions with the composer's views of an HTML signature and of a reply's quote (TASK-068); the schema
 * itself is `mailExtensions`.
 */
export const editorExtensions = mailExtensions.map((e) =>
  e === HtmlSignature
    ? HtmlSignature.extend({ addNodeView: () => ReactNodeViewRenderer(HtmlSignatureView) })
    : e === QuotedHistory
      ? QuotedHistory.extend({ addNodeView: () => ReactNodeViewRenderer(QuotedHistoryView) })
      : e,
);
