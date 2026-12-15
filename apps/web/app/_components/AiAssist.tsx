"use client";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { Editor, JSONContent } from "@tiptap/core";
import type { RewriteAction, TranslateLanguage } from "../_lib/api";
import { assistErrorKey, fixInSettings, textToParagraphs } from "../_lib/ai-assist";
import { useT } from "../_lib/i18n";
import { useAiReady, useAiStream } from "../_lib/use-ai";
import { useSettings } from "./SettingsDialog";
import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";

/** Target languages the api accepts for "translate" (`RewriteDto.targetLanguage`). */
const LANGUAGES: TranslateLanguage[] = ["en", "sl", "de", "hr", "sr", "bs", "it", "fr", "es", "hu", "cs", "sk", "pl", "nl", "pt"];
const REWRITES: Exclude<RewriteAction, "translate">[] = ["shorten", "expand", "formal", "friendly", "fix"];
const TONES = ["neutral", "formal", "friendly", "brief"] as const;

/** Where an answer goes: a range of the document, replaced, or a point it is inserted at. */
interface Target {
  from: number;
  to: number;
  /** The range is inside one paragraph (a selection within a line): a one-paragraph answer goes in as inline text. */
  inline: boolean;
  /** Draft reply: the answer is inserted, nothing the user wrote is replaced. */
  insert: boolean;
}

/**
 * The user's own part of the body: everything before the signature and quote the composer put there (`tail`, HTML, while
 * still intact), else before the reply's quote (the first top-level quoted history, TASK-068, or blockquote).
 */
function ownRange(editor: Editor, tail: string | null): { from: number; to: number } {
  const doc = editor.state.doc;
  let to = doc.content.size;
  const tailNodes = tail ? new DOMParser().parseFromString(tail, "text/html").body.children.length : 0;
  if (tailNodes > 0 && tailNodes <= doc.childCount) {
    const keep = doc.childCount - tailNodes;
    to = 0;
    for (let i = 0; i < keep; i++) to += doc.child(i).nodeSize;
    return { from: 0, to };
  }
  doc.forEach((node, offset) => {
    if ((node.type.name === "quotedHistory" || node.type.name === "blockquote") && to === doc.content.size) to = offset;
  });
  return { from: 0, to };
}

const textOf = (editor: Editor, from: number, to: number) => editor.state.doc.textBetween(from, to, "\n\n", "\n");

function inlineContent(paragraphs: JSONContent[]): JSONContent[] {
  return paragraphs.length === 1 ? (paragraphs[0]!.content ?? []) : paragraphs;
}

// One control height in the panel: 44 px under 768 px (DESIGN.md tap targets), 36 px above.
const secondaryClass = "min-h-11 rounded-control border border-line bg-surface px-3 text-sm font-semibold hover:bg-hover disabled:opacity-50 md:min-h-9";
// The panel's main action is an ink outline: the composer's only filled button stays "Pošlji".
const primaryClass = "min-h-11 rounded-control border-[1.5px] border-ink bg-surface px-4 text-sm font-semibold text-ink hover:bg-hover disabled:opacity-50 md:min-h-9";
const linkClass = "min-h-11 rounded-control px-2 text-sm font-semibold underline underline-offset-4 hover:bg-hover md:min-h-9";

/**
 * The composer's AI panel (TASK-028), opened with "AI" in the editor toolbar: a reply drafted from a short instruction
 * (replies only) and rewrites of the selection or of the user's own text (shorten, expand, formal, friendly, fix, translate).
 * The answer streams into a preview; "Vstavi"/"Zamenjaj" puts it into the editor in one step that "Razveljavi" (or
 * Ctrl+Z) takes back. The editor is read-only while an answer is pending, so the target range stays valid. When AI is
 * not ready, the panel links to Settings → AI pomočnik.
 */
export function AiAssist({ editor, replyToMessageId, tail = () => null, onClose }: {
  editor: Editor;
  replyToMessageId: string | null;
  /** The signature and quote the composer inserted, as HTML, while they are the intact end of the body; else null. */
  tail?: () => string | null;
  onClose: () => void;
}) {
  const { t, locale } = useT();
  const ai = useAiReady();
  const { run, start, stop, reset } = useAiStream();
  const id = useId();
  const [mode, setMode] = useState<"menu" | "draft" | "translate">("menu");
  const [instruction, setInstruction] = useState("");
  const [tone, setTone] = useState<(typeof TONES)[number]>("neutral");
  const [language, setLanguage] = useState<TranslateLanguage>(locale === "sl" ? "en" : "sl");
  const [empty, setEmpty] = useState(false);
  const target = useRef<Target | null>(null);
  const lastRequest = useRef<(() => void) | null>(null);
  const [applied, setApplied] = useState<string | null>(null); // the HTML before the answer went in (for undo)
  const field = useRef<HTMLTextAreaElement>(null);
  const names = useMemo(() => new Intl.DisplayNames([locale], { type: "language" }), [locale]);
  const hasSelection = !editor.state.selection.empty;

  const pending = run.state !== "idle";
  // Read-only while an answer is pending: the stored range must still mean the same text when it is applied.
  useEffect(() => {
    if (editor.isDestroyed) return;
    editor.setEditable(!pending, false);
    return () => {
      if (!editor.isDestroyed) editor.setEditable(true, false);
    };
  }, [editor, pending]);
  useEffect(() => {
    if (mode === "draft") field.current?.focus();
  }, [mode]);

  const rewrite = (action: RewriteAction) => {
    const { from, to, empty: none, $from, $to } = editor.state.selection;
    const range = none ? ownRange(editor, tail()) : { from, to };
    const text = textOf(editor, range.from, range.to).trim();
    if (!text) return setEmpty(true);
    setEmpty(false);
    setApplied(null);
    target.current = { ...range, inline: !none && $from.parent === $to.parent && $from.parent.isTextblock, insert: false };
    const go = () => void start({ feature: "rewrite", body: { text, action, ...(action === "translate" ? { targetLanguage: language } : {}) } });
    lastRequest.current = go;
    go();
  };

  const draft = () => {
    if (!replyToMessageId || !instruction.trim()) return;
    setApplied(null);
    const own = ownRange(editor, tail());
    // Above the quote: in place of an empty own part, else after what the user already wrote.
    target.current = textOf(editor, own.from, own.to).trim() ? { from: own.to, to: own.to, inline: false, insert: true } : { ...own, inline: false, insert: true };
    const go = () => void start({ feature: "draft-reply", body: { messageId: replyToMessageId, instruction: instruction.trim(), tone } });
    lastRequest.current = go;
    go();
  };

  const accept = () => {
    const tg = target.current;
    if (run.state !== "done" || !tg || !run.text.trim()) return;
    const before = editor.getHTML();
    const paragraphs = textToParagraphs(run.text);
    editor.setEditable(true, false);
    editor.chain().insertContentAt({ from: tg.from, to: tg.to }, tg.inline ? inlineContent(paragraphs) : paragraphs).run();
    editor.view.focus();
    reset();
    setApplied(before);
    setMode("menu");
  };

  const undo = () => {
    if (applied === null) return;
    editor.commands.setContent(applied, { emitUpdate: true });
    setApplied(null);
    editor.view.focus();
  };

  const discard = () => {
    reset();
    target.current = null;
  };

  const close = (
    <Tooltip label={t("assist.close")}>
      <button type="button" aria-label={t("assist.close")} onClick={onClose} className="grid size-11 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink md:size-9">
        <Icon name="close" size={18} />
      </button>
    </Tooltip>
  );
  const frame = (content: ReactNode) => (
    <div data-testid="ai-assist" role="group" aria-labelledby={`${id}-t`} className="flex max-h-[40dvh] flex-col gap-2 overflow-y-auto border-t border-line px-4 pt-1 pb-2 text-sm md:max-h-52">
      <div className="flex items-center gap-1.5">
        <Icon name="sparkle" size={16} />
        <h3 id={`${id}-t`} className="flex-1 font-semibold">
          {t("assist.menu")}
        </h3>
        {close}
      </div>
      {content}
    </div>
  );

  if (!ai.ready)
    return frame(
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-muted">{t("assist.offHint")}</p>
        <button type="button" onClick={() => useSettings.getState().show("ai")} className={linkClass}>
          {t("assist.off")}
        </button>
      </div>,
    );

  // After an insert: one row with undo (Ctrl+Z works too); "AI" in the toolbar reopens the actions.
  if (run.state === "idle" && applied !== null)
    return (
      <div data-testid="ai-assist" role="status" className="flex items-center gap-2 border-t border-line px-4 text-sm">
        <Icon name="sparkle" size={16} />
        <p className="flex-1">{t("assist.applied")}</p>
        <button type="button" onClick={undo} className={linkClass}>
          {t("assist.undo")}
        </button>
        {close}
      </div>
    );

  const scopeLabel = t(hasSelection ? "assist.scope.selection" : "assist.scope.body");
  return frame(
    <>
      {run.state === "idle" && mode === "menu" && (
        <>
          {replyToMessageId && (
            <div>
              <button type="button" onClick={() => setMode("draft")} className={primaryClass}>
                {t("assist.draft")}
              </button>
            </div>
          )}
          <p className="font-semibold text-muted">{scopeLabel}</p>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {REWRITES.map((a) => (
              <button key={a} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => rewrite(a)} className={secondaryClass}>
                {t(`assist.${a}`)}
              </button>
            ))}
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setMode("translate")} className={secondaryClass}>
              {t("assist.translate")}
            </button>
          </div>
          {empty && (
            <p role="alert" className="text-danger">
              {t("assist.empty")}
            </p>
          )}
        </>
      )}

      {run.state === "idle" && mode === "draft" && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            draft();
          }}
        >
          <label htmlFor={`${id}-i`} className="font-semibold">
            {t("assist.draft.label")}
          </label>
          <textarea
            ref={field}
            id={`${id}-i`}
            rows={2}
            value={instruction}
            maxLength={1000}
            onChange={(e) => setInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                setMode("menu");
              } else if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                draft();
              }
            }}
            placeholder={t("assist.draft.placeholder")}
            className="w-full resize-y rounded-control border border-field bg-surface px-2.5 py-1.5 text-base"
          />
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={`${id}-tone`}>{t("assist.tone")}</label>
            <select id={`${id}-tone`} value={tone} onChange={(e) => setTone(e.target.value as (typeof TONES)[number])} className="min-h-11 rounded-control border border-field bg-surface px-2 md:min-h-9">
              {TONES.map((x) => (
                <option key={x} value={x}>
                  {t(`assist.tone.${x}`)}
                </option>
              ))}
            </select>
            <span className="flex-1" />
            <button type="button" onClick={() => setMode("menu")} className={linkClass}>
              {t("assist.back")}
            </button>
            <button type="submit" disabled={!instruction.trim()} className={primaryClass}>
              {t("assist.draft.go")}
            </button>
          </div>
        </form>
      )}

      {run.state === "idle" && mode === "translate" && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={`${id}-l`}>{t("assist.translate.label")}</label>
          <select id={`${id}-l`} value={language} onChange={(e) => setLanguage(e.target.value as TranslateLanguage)} className="min-h-11 rounded-control border border-field bg-surface px-2 md:min-h-9">
            {LANGUAGES.map((l) => (
              <option key={l} value={l}>
                {names.of(l) ?? l}
              </option>
            ))}
          </select>
          <span className="flex-1" />
          <button type="button" onClick={() => setMode("menu")} className={linkClass}>
            {t("assist.back")}
          </button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => rewrite("translate")} className={primaryClass}>
            {t("assist.translate.go")}
          </button>
          {empty && (
            <p role="alert" className="basis-full text-danger">
              {t("assist.empty")}
            </p>
          )}
        </div>
      )}

      {run.state !== "idle" && (
        <>
          <div className="rounded-control bg-notice">
            <p className="px-3 pt-2 text-sm font-semibold text-muted">{t(target.current?.insert ? "assist.preview.draft" : "assist.preview.rewrite")}</p>
            <div data-testid="ai-preview" aria-busy={run.state === "streaming"} className="flex max-h-28 flex-col gap-2 overflow-y-auto px-3 pt-1 pb-3 font-read text-[16px] leading-[1.55] md:max-h-32">
              {/* As the editor will show it: paragraphs at blank lines, line breaks kept. */}
              {run.text.trim() ? run.text.trim().split(/\n\s*\n/).map((para, i) => <p key={i} className="whitespace-pre-line">{para}</p>) : <span className="font-ui text-muted">{t("assist.working")}</span>}
            </div>
          </div>
          {run.state === "streaming" && (
            <div>
              <button type="button" onClick={stop} className={secondaryClass}>
                {t("assist.stop")}
              </button>
            </div>
          )}
          {run.state === "done" && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" onClick={accept} disabled={!run.text.trim()} className={primaryClass}>
                  {t(target.current?.insert ? "assist.insert" : "assist.replace")}
                </button>
                <button type="button" onClick={() => lastRequest.current?.()} className={secondaryClass}>
                  {t("assist.again")}
                </button>
                <button type="button" onClick={discard} className={linkClass}>
                  {t("assist.discard")}
                </button>
              </div>
              <p className="text-muted">{t("assist.note")}</p>
            </>
          )}
          {run.state === "error" && (
            <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <p className="text-danger">{t(assistErrorKey(run.error))}</p>
              {fixInSettings(run.error) ? (
                <button type="button" onClick={() => useSettings.getState().show("ai")} className={linkClass}>
                  {t("assist.err.settings")}
                </button>
              ) : (
                <button type="button" onClick={() => lastRequest.current?.()} className={linkClass}>
                  {t("assist.again")}
                </button>
              )}
              <button type="button" onClick={discard} className={linkClass}>
                {t("assist.discard")}
              </button>
            </div>
          )}
        </>
      )}
    </>,
  );
}
