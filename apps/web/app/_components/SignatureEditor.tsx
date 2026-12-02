"use client";
import { useEffect, useId, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import { imageSource, signatureLink } from "../_lib/compose";
import { useT } from "../_lib/i18n";
import { LinkField, mailExtensions, ToolButton } from "./RichEditor";

/**
 * A signature's own small editor (TASK-041): the composer's TipTap schema, so what is set here is what the composer
 * inserts, with a toolbar for bold, italic, underline, links (https and mailto) and images by https address. Enter
 * starts a new paragraph, Shift+Enter a line break. `onChange` gets the editor's HTML ("" when empty).
 */
export function SignatureEditor({ initialHtml, onChange, labelledBy, describedBy, invalid }: {
  initialHtml: string;
  onChange: (html: string) => void;
  labelledBy: string;
  describedBy?: string | undefined;
  invalid: boolean;
}) {
  const { t } = useT();
  const [panel, setPanel] = useState<"link" | "image" | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // The content the editor starts with, once: the form's state follows the editor, never the other way round.
  const [initial] = useState(initialHtml);
  const editor = useEditor({
    extensions: mailExtensions,
    content: initial,
    immediatelyRender: false,
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-multiline": "true",
        "aria-labelledby": labelledBy,
        ...(describedBy ? { "aria-describedby": describedBy } : {}),
        "aria-invalid": String(invalid),
        class: "dt-editor min-h-28 px-3 py-2.5 font-read text-[16px] leading-[1.5] outline-none",
      },
    },
    // The content as the editor holds it from the start (TASK-041b: HTML code switched to the editor keeps only what the
    // editor can hold, and that is what is saved, also without a further edit).
    onCreate: ({ editor: e }) => onChangeRef.current(e.isEmpty ? "" : e.getHTML()),
    onUpdate: ({ editor: e }) => onChangeRef.current(e.isEmpty ? "" : e.getHTML()),
  });
  // The invalid state follows the form without recreating the editor.
  useEffect(() => {
    editor?.view.dom.setAttribute("aria-invalid", String(invalid));
  }, [editor, invalid]);
  if (!editor) return <div className="min-h-36 rounded-control border border-field" />;
  const run = (fn: (c: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) => {
    fn(editor.chain()).run();
    editor.view.focus();
  };
  return (
    <div
      // Escape in the link or image field closes that field only, not the dialog around the editor.
      onKeyDownCapture={(e) => {
        if (e.key === "Escape" && panel) e.preventDefault();
      }}
      className={`rounded-control border bg-surface focus-within:outline-2 focus-within:outline-offset-1 focus-within:outline-ink ${invalid ? "border-danger" : "border-field"}`}
    >
      <div role="toolbar" aria-label={t("signature.format")} className="flex flex-wrap items-center gap-0.5 border-b border-line px-1.5 py-1">
        <ToolButton icon="bold" label={t("compose.bold")} shortcut={["Mod", "B"]} active={editor.isActive("bold")} onClick={() => run((c) => c.toggleBold())} />
        <ToolButton icon="italic" label={t("compose.italic")} shortcut={["Mod", "I"]} active={editor.isActive("italic")} onClick={() => run((c) => c.toggleItalic())} />
        <ToolButton icon="underline" label={t("compose.underline")} shortcut={["Mod", "U"]} active={editor.isActive("underline")} onClick={() => run((c) => c.toggleUnderline())} />
        <span aria-hidden className="mx-1 h-5 w-px bg-line" />
        <ToolButton icon="link" label={t("compose.link")} active={editor.isActive("link") || panel === "link"} expanded={panel === "link"} onClick={() => setPanel((p) => (p === "link" ? null : "link"))} />
        <ToolButton icon="image" label={t("signature.image")} expanded={panel === "image"} onClick={() => setPanel((p) => (p === "image" ? null : "image"))} />
        <ToolButton icon="unformat" label={t("compose.clear")} onClick={() => run((c) => c.unsetAllMarks().clearNodes())} />
      </div>
      {panel === "link" && <LinkField editor={editor} onDone={() => setPanel(null)} check={signatureLink} invalidKey="signature.linkInvalid" />}
      {panel === "image" && <ImageField editor={editor} onDone={() => setPanel(null)} />}
      <EditorContent editor={editor} className="max-h-72 overflow-y-auto" />
    </div>
  );
}

/** An image by https address with its description (alt text), inserted at the cursor. */
function ImageField({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const { t } = useT();
  const id = useId();
  const [src, setSrc] = useState("");
  const [alt, setAlt] = useState("");
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const apply = () => {
    const url = imageSource(src);
    if (!url) return setInvalid(true);
    editor.chain().insertContent({ type: "image", attrs: { src: url, alt: alt.trim().slice(0, 200) || null } }).run();
    editor.view.focus();
    onDone();
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      apply();
    } else if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault();
      editor.view.focus();
      onDone();
    }
  };
  const field = "min-h-10 min-w-0 flex-1 rounded-control border border-field bg-surface px-2.5 py-1.5";
  return (
    <div className="grid gap-2 border-b border-line px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-src`} className="w-28 shrink-0 text-sm text-muted">
          {t("signature.imageLabel")}
        </label>
        <input
          ref={input}
          id={`${id}-src`}
          type="url"
          inputMode="url"
          value={src}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-err` : undefined}
          onChange={(e) => {
            setSrc(e.target.value);
            setInvalid(false);
          }}
          onKeyDown={keys}
          placeholder="https://"
          className={field}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${id}-alt`} className="w-28 shrink-0 text-sm text-muted">
          {t("signature.imageAlt")}
        </label>
        <input id={`${id}-alt`} value={alt} maxLength={200} aria-describedby={`${id}-hint`} onChange={(e) => setAlt(e.target.value)} onKeyDown={keys} className={field} />
        <button type="button" onClick={apply} className="rounded-control px-2.5 py-1.5 font-semibold underline underline-offset-4">
          {t("signature.imageApply")}
        </button>
      </div>
      <p id={`${id}-hint`} className="text-sm text-muted">
        {t("signature.imageAltHint")}
      </p>
      {invalid && (
        <p id={`${id}-err`} role="alert" className="text-sm text-danger">
          {t("signature.imageInvalid")}
        </p>
      )}
    </div>
  );
}
