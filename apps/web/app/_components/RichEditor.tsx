"use client";
import { useEffect, useId, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Extension } from "@tiptap/core";
import { safeLink } from "../_lib/compose";
import { useT } from "../_lib/i18n";
import { Tooltip } from "./Tooltip";
import { Icon, type IconName } from "./Icon";

/**
 * The message body (TipTap, Owner-approved 2026-11-27). Mail formatting only: bold, italic, underline, lists, quote,
 * links; no headings, code or rules. The api sanitises the HTML again before it is stored (ADR-025).
 */
const extensions = [
  StarterKit.configure({
    heading: false,
    code: false,
    codeBlock: false,
    horizontalRule: false,
    strike: false,
    link: { openOnClick: false, autolink: true, defaultProtocol: "https", protocols: ["mailto"], isAllowedUri: (url) => safeLink(url) !== null },
  }),
  // Ctrl/Cmd+Enter sends (the composer handles it); the line break stays on Shift+Enter only.
  Extension.create({ name: "sendShortcut", priority: 1000, addKeyboardShortcuts: () => ({ "Mod-Enter": () => true }) }),
];

export interface EditorChange {
  html: string;
  text: string;
}

function ToolButton({ icon, label, shortcut, active, expanded, onClick }: { icon: IconName; label: string; shortcut?: string[]; active?: boolean; expanded?: boolean; onClick: () => void }) {
  return (
    <Tooltip label={label} {...(shortcut ? { shortcut } : {})}>
    <button
      type="button"
      aria-label={label}
      aria-pressed={expanded === undefined ? active : undefined}
      aria-expanded={expanded}
      onMouseDown={(e) => e.preventDefault()} // keep the selection in the editor
      onClick={onClick}
      className={`grid size-9 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink ${active ? "bg-selected text-ink" : ""}`}
    >
      <Icon name={icon} size={18} />
    </button>
    </Tooltip>
  );
}

function LinkField({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const { t } = useT();
  const id = useId();
  const [value, setValue] = useState<string>(() => (editor.getAttributes("link").href as string | undefined) ?? "");
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const apply = () => {
    if (!value.trim()) {
      editor.chain().extendMarkRange("link").unsetLink().run();
      editor.view.focus();
      return onDone();
    }
    const href = safeLink(value);
    if (!href) return setInvalid(true);
    const chain = editor.chain().extendMarkRange("link");
    if (editor.state.selection.empty && !editor.isActive("link")) chain.insertContent({ type: "text", text: value.trim(), marks: [{ type: "link", attrs: { href } }] }).run();
    else chain.setLink({ href }).run();
    editor.view.focus();
    onDone();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2">
      <label htmlFor={id} className="text-sm text-muted">
        {t("compose.linkLabel")}
      </label>
      <input
        ref={input}
        id={id}
        value={value}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-err` : undefined}
        onChange={(e) => {
          setValue(e.target.value);
          setInvalid(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            apply();
          } else if (e.key === "Escape") {
            e.stopPropagation();
            editor.view.focus();
            onDone();
          }
        }}
        placeholder="https://"
        className="min-w-0 flex-1 rounded-control border border-field bg-surface px-2.5 py-1.5"
      />
      <button type="button" onClick={apply} className="rounded-control px-2.5 py-1.5 font-semibold underline underline-offset-4">
        {t("compose.linkApply")}
      </button>
      {invalid && (
        <p id={`${id}-err`} role="alert" className="basis-full text-sm text-danger">
          {t("compose.linkInvalid")}
        </p>
      )}
    </div>
  );
}

export function RichEditor({ initialHtml, label, onChange, onStart, autofocus, children, footer, dockClassName = "", editorRef, roomy = false, assist }: {
  /** The AI panel (TASK-028): given, an "AI" button in the toolbar opens it above the toolbar. */
  assist?: ((editor: Editor, close: () => void) => ReactNode) | undefined;
  /** Receives the editor while it is mounted (the composer swaps the signature through it). */
  editorRef?: MutableRefObject<Editor | null>;
  /** The send row, under the toolbar. */
  footer?: ReactNode;
  /** Classes of the toolbar + send row block (sticky when inline). */
  dockClassName?: string;
  /** Content follows below the text (a forwarded message): the text keeps room to write instead of shrinking. */
  roomy?: boolean;
  /** Shown between the text and the toolbar (the attachments). */
  children?: ReactNode;
  initialHtml: string;
  label: string;
  onChange: (c: EditorChange) => void;
  /** The HTML and text as the editor parsed the initial content (no update event is sent for it). */
  onStart: (c: EditorChange) => void;
  autofocus: boolean;
}) {
  const { t } = useT();
  const [linking, setLinking] = useState(false);
  const [assisting, setAssisting] = useState(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onStartRef = useRef(onStart);
  onStartRef.current = onStart;
  // TipTap normalises the initial content in a transaction of its own while the editor is being created (a reply whose
  // quote ends the body gets an empty paragraph after the blockquote) and reports it as an update BEFORE `onCreate`. That
  // is not the user's edit: before `onCreate` updates are ignored; `onCreate` reports the normalised content (TASK-018g).
  const created = useRef(false);
  const editor = useEditor({
    extensions,
    content: initialHtml,
    immediatelyRender: false, // static prerender: the editor mounts in the browser only
    shouldRerenderOnTransaction: true, // the toolbar shows the formatting at the cursor
    editorProps: {
      attributes: {
        "aria-label": label,
        "aria-multiline": "true",
        role: "textbox",
        class: "dt-editor min-h-40 px-4 py-3 font-read text-[16.5px] leading-[1.6] outline-none",
      },
    },
    onCreate: ({ editor: e }) => {
      created.current = true;
      onStartRef.current({ html: e.getHTML(), text: e.getText({ blockSeparator: "\n\n" }) });
    },
    onUpdate: ({ editor: e }) => {
      if (created.current) onChangeRef.current({ html: e.getHTML(), text: e.getText({ blockSeparator: "\n\n" }) });
    },
  });
  useEffect(() => {
    if (!editorRef) return;
    editorRef.current = editor;
    return () => {
      editorRef.current = null;
    };
  }, [editor, editorRef]);
  // Own focus instead of TipTap's `autofocus`/`focus()`: on Android those focus the DOM first (ProseMirror then applies
  // its own selection transaction) and dispatch a transaction built before it ("Applying a mismatched transaction").
  const focusAtStart = useRef(autofocus);
  useEffect(() => {
    if (!editor || !focusAtStart.current) return;
    focusAtStart.current = false;
    const frame = requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      editor.commands.setTextSelection(1);
      editor.view.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [editor]);
  if (!editor) return <div className="min-h-40" />;
  const state = {
    bold: editor.isActive("bold"), italic: editor.isActive("italic"), underline: editor.isActive("underline"), bullets: editor.isActive("bulletList"),
    numbers: editor.isActive("orderedList"), quote: editor.isActive("blockquote"), link: editor.isActive("link"),
  };
  // Commands first, then DOM focus (see above: no `focus()` command); the selection is kept while the editor is blurred.
  const run = (fn: (c: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) => {
    fn(editor.chain()).run();
    editor.view.focus();
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <EditorContent editor={editor} className={roomy ? "min-h-20 shrink-0 md:min-h-24" : `min-h-0 flex-1 overflow-y-auto ${assisting ? "min-h-44 shrink-0 md:min-h-36" : ""}`} />
      {children}
      <div data-compose-dock className={dockClassName}>
      {linking && <LinkField editor={editor} onDone={() => setLinking(false)} />}
      {assist && assisting && assist(editor, () => setAssisting(false))}
      {/* Formatting sits with the send row (thumb reach on a phone), not between the fields and the text. */}
      <div role="toolbar" aria-label={t("compose.format")} className="flex flex-wrap items-center gap-0.5 border-t border-line px-3 py-1">
        <ToolButton icon="bold" label={t("compose.bold")} shortcut={["Mod", "B"]} active={state.bold} onClick={() => run((c) => c.toggleBold())} />
        <ToolButton icon="italic" label={t("compose.italic")} shortcut={["Mod", "I"]} active={state.italic} onClick={() => run((c) => c.toggleItalic())} />
        <ToolButton icon="underline" label={t("compose.underline")} shortcut={["Mod", "U"]} active={state.underline} onClick={() => run((c) => c.toggleUnderline())} />
        <span aria-hidden className="mx-1 h-5 w-px bg-line" />
        <ToolButton icon="bullets" label={t("compose.bullets")} active={state.bullets} onClick={() => run((c) => c.toggleBulletList())} />
        <ToolButton icon="numbers" label={t("compose.numbers")} active={state.numbers} onClick={() => run((c) => c.toggleOrderedList())} />
        <ToolButton icon="quote" label={t("compose.quote")} active={state.quote} onClick={() => run((c) => c.toggleBlockquote())} />
        <ToolButton icon="link" label={t("compose.link")} active={state.link || linking} expanded={linking} onClick={() => setLinking((v) => !v)} />
        <ToolButton icon="unformat" label={t("compose.clear")} onClick={() => run((c) => c.unsetAllMarks().clearNodes())} />
        {assist && (
          <>
            <span aria-hidden className="mx-1 h-5 w-px bg-line" />
            <Tooltip label={t("assist.menu")}>
              <button
                type="button"
                aria-expanded={assisting}
                onMouseDown={(e) => e.preventDefault()} // keep the selection: a rewrite applies to it
                onClick={() => setAssisting((v) => !v)}
                className={`flex h-9 items-center gap-1.5 rounded-control px-2 text-sm font-semibold text-muted hover:bg-hover hover:text-ink ${assisting ? "bg-selected text-ink" : ""}`}
              >
                <Icon name="sparkle" size={18} />
                {t("assist.ai")}
              </button>
            </Tooltip>
          </>
        )}
      </div>
      {footer}
      </div>
    </div>
  );
}
