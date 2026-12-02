"use client";
import { useEffect, useId, useRef } from "react";
import { create } from "zustand";
import { useT } from "../_lib/i18n";

/** A question before an action that cannot be undone (TASK-023-1): delete forever, empty Trash. */
export interface Confirm {
  title: string;
  /** Part of the title kept on one line with what follows it (an address and its "?"): never broken at a hyphen. */
  keepTogether?: string;
  /** May hold `{subject}`: replaced by `subject`, cut to one line with an ellipsis (the full text stays readable). */
  body: string;
  subject?: string;
  /** The destructive button's text (the action, e.g. "Trajno izbriši"). */
  confirmLabel: string;
  /** "plain" for an action that is large but not destructive (mark a whole view as read, TASK-045): ink, not danger. */
  tone?: "danger" | "plain";
  onConfirm: () => void;
}

export const useConfirm = create<{ open: Confirm | null; ask(c: Confirm): void; close(): void }>((set) => ({
  open: null,
  ask: (open) => set({ open }),
  close: () => set({ open: null }),
}));

/**
 * The one confirm dialog, mounted once in the shell and opened with `useConfirm().ask`. A native modal `<dialog>`
 * (`alertdialog`): the page behind is inert, focus starts on the safe button (Cancel), Escape and Cancel close it, and
 * the browser returns focus to the control that opened it (marked `data-confirm-opener` meanwhile). The destructive button is in the danger colour. Below 768 px
 * the buttons stack at full width, the action on top. The focus ring shows on any focus here, also when the dialog was
 * opened with the mouse (the browser would hide it then), so it is clear that Enter cancels.
 */
/** Both buttons: 44 px tall, the design's focus ring (2 px ink, 2 px offset) on every focus. */
const button = "min-h-11 rounded-control font-semibold focus:outline-2 focus:outline-offset-2 focus:outline-ink";

function Title({ text, keep }: { text: string; keep: string | undefined }) {
  const at = keep ? text.lastIndexOf(keep) : -1;
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <span data-nowrap className="whitespace-nowrap">
        {text.slice(at)}
      </span>
    </>
  );
}

function Body({ text, subject }: { text: string; subject: string | undefined }) {
  const at = subject === undefined ? -1 : text.indexOf("{subject}");
  if (at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <span data-subject className="inline-block max-w-[calc(100%-1.5ch)] truncate align-bottom font-semibold text-ink">
        {subject}
      </span>
      {text.slice(at + "{subject}".length)}
    </>
  );
}

export function ConfirmDialog() {
  const { t } = useT();
  const { open, close } = useConfirm();
  const ref = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();
  // The control that opened the dialog is marked while it is open, so a control shown only on hover or focus (a row's
  // hover actions) stays shown and the browser can return focus to it on close.
  const opener = useRef<Element | null>(null);
  const release = () => {
    opener.current?.removeAttribute("data-confirm-opener");
    opener.current = null;
  };
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      release(); // an earlier opener whose late `close` event is skipped (below)
      opener.current = document.activeElement;
      opener.current?.setAttribute("data-confirm-opener", "");
      d.showModal();
      cancel.current?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  const confirm = () => {
    const run = open?.onConfirm;
    // Closed first, so focus is back on the opener before the action moves it (e.g. to the next row).
    ref.current?.close();
    close();
    run?.();
  };
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      aria-labelledby={open ? titleId : undefined}
      aria-describedby={open ? bodyId : undefined}
      onClose={() => {
        // The `close` event comes a task later: a dialog asked for again meanwhile (Backspace right after Cancel) is
        // open again and must not be closed by the old one's event (TASK-018h).
        if (ref.current?.open) return;
        release();
        if (useConfirm.getState().open) close();
      }}
      className="m-auto w-[min(440px,calc(100vw-2rem))] rounded-control border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-[rgb(30_28_23/0.45)] dark:backdrop:bg-black/60"
    >
      {open && (
        <div className="flex flex-col gap-3 px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:px-6 md:pt-6">
          <h2 id={titleId} className="font-read text-[22px] leading-tight font-semibold">
            <Title text={open.title} keep={open.keepTogether} />
          </h2>
          {/* The subject is cut visually (an inline-block box); the description is the same sentence as plain text, so a
              screen reader hears it once and without the box's extra spaces. */}
          <p aria-hidden className="text-muted">
            <Body text={open.body} subject={open.subject} />
          </p>
          <p id={bodyId} className="sr-only">
            {open.subject === undefined ? open.body : open.body.replace("{subject}", open.subject)}
          </p>
          <div className="mt-2 flex flex-col-reverse gap-2 md:flex-row md:justify-end">
            <button ref={cancel} type="button" onClick={() => ref.current?.close()} className={`${button} border border-line px-4 hover:bg-hover`}>
              {t("confirm.cancel")}
            </button>
            <button type="button" data-danger={open.tone === "plain" ? undefined : ""} onClick={confirm} className={`${button} ${open.tone === "plain" ? "bg-ink text-inverse" : "bg-danger text-surface"} px-5 hover:opacity-90`}>
              {open.confirmLabel}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
