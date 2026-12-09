"use client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ApiError, type AttachmentMeta } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { fileSize } from "../_lib/format";
import { useT } from "../_lib/i18n";
import { Icon } from "./Icon";

/** An attachment the preview can show: the api offered a kind for it (TASK-053, ADR-074). */
export type PreviewItem = AttachmentMeta & { previewKind: NonNullable<AttachmentMeta["previewKind"]> };

export const canPreview = (a: AttachmentMeta): a is PreviewItem => !a.inline && a.previewKind !== null && a.previewKind !== undefined;

type Failure = "failed" | "tooLarge";

const FOCUSABLE = "button, a[href], iframe, audio[controls], video[controls], pre[tabindex]";

/** Text attachments: fetched as UTF-8 and put in the page as text (`textContent`), never parsed as markup. */
function TextPreview({ item, onFail }: { item: PreviewItem; onFail: (f: Failure) => void }) {
  const api = useApi();
  const { t } = useT();
  const [state, setState] = useState<{ id: string; text: string; truncated: boolean } | null>(null);
  // The latest callback without refetching when the parent renders again.
  const fail = useRef(onFail);
  useEffect(() => {
    fail.current = onFail;
  });
  useEffect(() => {
    const ctl = new AbortController();
    api.attachmentPreviewText(item.id, ctl.signal).then(
      (r) => setState({ id: item.id, ...r }),
      (e: unknown) => {
        if (ctl.signal.aborted) return;
        fail.current(e instanceof ApiError && e.code === "preview_too_large" ? "tooLarge" : "failed");
      },
    );
    return () => ctl.abort();
  }, [api, item.id]);
  if (!state || state.id !== item.id) return <Loading />;
  return (
    <div className="flex size-full min-h-0 flex-col">
      {state.truncated && <p className="border-b border-line bg-notice px-4 py-2 text-sm">{t("preview.truncated")}</p>}
      {/* Focusable so the keyboard can scroll it. */}
      <pre data-preview-text tabIndex={0} className="min-h-0 flex-1 overflow-auto bg-surface p-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap text-ink [overflow-wrap:anywhere] md:p-6">
        {state.text}
      </pre>
    </div>
  );
}

function Loading() {
  const { t } = useT();
  return (
    <p role="status" className="text-muted">
      {t("preview.loading")}
    </p>
  );
}

/**
 * What the preview shows for one attachment. The bytes come from the api's preview endpoint, which serves only types
 * whose bytes it checked, with `Content-Security-Policy: sandbox` (ADR-074). Images, audio and video are plain
 * elements, which never run what they load. The PDF frame has no `sandbox` attribute: Chromium refuses to show a PDF in
 * any sandboxed frame; the response's own CSP sandbox gives the document an opaque origin without scripts instead.
 */
function Content({ item, onFail }: { item: PreviewItem; onFail: (f: Failure) => void }) {
  const api = useApi();
  const { t } = useT();
  const src = api.attachmentPreviewUrl(item.id);
  const name = item.filename ?? item.mime;
  const [loaded, setLoaded] = useState(false);
  switch (item.previewKind) {
    case "image":
      return (
        <>
          {!loaded && <Loading />}
          {/* eslint-disable-next-line @next/next/no-img-element -- session-only same-origin URL, not an optimisable asset */}
          <img src={src} alt={name} onLoad={() => setLoaded(true)} onError={() => onFail("failed")} className={`max-h-full max-w-full object-contain ${loaded ? "" : "absolute opacity-0"}`} />
        </>
      );
    case "pdf":
      return (
        <div className="flex size-full flex-col">
          <iframe src={src} title={name} className="min-h-0 w-full flex-1 border-0 bg-white" />
          <p className="px-4 py-1.5 text-center text-xs text-muted md:hidden">{t("preview.pdfHint")}</p>
        </div>
      );
    case "audio":
      return <audio src={src} controls preload="metadata" onError={() => onFail("failed")} className="w-[min(32rem,100%)]" aria-label={name} />;
    case "video":
      return <video src={src} controls playsInline preload="metadata" onError={() => onFail("failed")} className="max-h-full max-w-full bg-black" aria-label={name} />;
    case "text":
      return <TextPreview item={item} onFail={onFail} />;
  }
}

/**
 * The attachment preview (TASK-053): a native modal `<dialog>` over the conversation — full screen on phones, a large
 * panel on wider screens. Name, size and position at the top; ← and → (buttons and keys) move between the message's
 * previewable attachments; Download and Close (X, Escape). The page behind is inert, Tab wraps inside, and the browser
 * returns focus to the attachment that opened it.
 */
export function AttachmentPreview({ items, start, onClose }: { items: PreviewItem[]; start: number; onClose: () => void }) {
  const { t, locale } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [index, setIndex] = useState(start);
  const [failure, setFailure] = useState<{ id: string; kind: Failure } | null>(null);
  const item = items[Math.min(index, items.length - 1)]!;
  const name = item.filename ?? item.mime;
  const many = items.length > 1;
  const closed = useRef(false);

  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) {
      d.showModal();
      closeButton.current?.focus();
    }
    return () => {
      if (d?.open) d.close();
    };
  }, []);

  const finish = () => {
    if (closed.current) return;
    closed.current = true;
    onClose();
  };
  const move = (by: number) => setIndex((i) => (i + by + items.length) % items.length);

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    const target = event.target as HTMLElement;
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && many && !event.altKey && !event.metaKey && !event.ctrlKey) {
      // Media controls use the arrows to seek, the text to scroll sideways.
      if (target.closest("audio, video")) return;
      event.preventDefault();
      move(event.key === "ArrowLeft" ? -1 : 1);
      return;
    }
    if (event.key !== "Tab") return;
    // Tab wraps between the first and last control: a native modal keeps the page inert but lets Tab leave to the browser.
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (!first || !last) return;
    const at = document.activeElement;
    if (event.shiftKey && (at === first || !event.currentTarget.contains(at))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (at === last || !event.currentTarget.contains(at))) {
      event.preventDefault();
      first.focus();
    }
  };

  const failed = failure?.id === item.id ? failure.kind : null;
  const control = "grid size-11 shrink-0 place-items-center rounded-control text-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ink";

  return (
    <dialog
      ref={ref}
      aria-label={t("preview.dialog", { name })}
      data-attachment-preview
      onKeyDown={onKeyDown}
      // Escape closes the native dialog (a `cancel` then a `close` event): both land here.
      onClose={finish}
      className="m-0 h-dvh max-h-none w-screen max-w-none bg-surface p-0 text-ink backdrop:bg-[rgb(30_28_23/0.6)] md:m-auto md:h-[calc(100dvh-4rem)] md:w-[min(1100px,calc(100vw-4rem))] md:rounded-control md:border md:border-line md:shadow-2xl dark:backdrop:bg-black/70"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center gap-1 border-b border-line py-1.5 pr-1.5 pl-4 pt-[max(0.375rem,env(safe-area-inset-top))] md:pl-5">
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-semibold">
              {name}
            </h2>
            <p className="text-sm text-muted">
              {fileSize(item.size, locale)}
              {many && <span data-preview-position> · {t("preview.position", { index: String(index + 1), total: String(items.length) })}</span>}
            </p>
          </div>
          {many && (
            <>
              <button type="button" onClick={() => move(-1)} aria-label={t("preview.previous")} className={control}>
                <Icon name="back" size={22} />
              </button>
              <button type="button" onClick={() => move(1)} aria-label={t("preview.next")} className={control}>
                <Icon name="next" size={22} />
              </button>
            </>
          )}
          {item.downloadUrl && (
            <a href={item.downloadUrl} download={item.filename ?? true} aria-label={t("read.download", { name })} className={`${control} md:flex md:w-auto md:gap-2 md:px-3 md:font-semibold`}>
              <Icon name="download" size={20} />
              <span className="hidden md:inline">{t("preview.download")}</span>
            </a>
          )}
          <button ref={closeButton} type="button" onClick={() => ref.current?.close()} aria-label={t("preview.close")} className={control}>
            <Icon name="close" size={22} />
          </button>
        </header>
        <div className="relative grid min-h-0 flex-1 place-items-center overflow-hidden bg-paper pb-[env(safe-area-inset-bottom)]">
          {failed ? (
            <div role="alert" className="flex max-w-sm flex-col items-center gap-4 px-6 text-center">
              <Icon name="alert" size={28} />
              <p>{t(failed === "tooLarge" ? "preview.tooLarge" : "preview.failed")}</p>
              {item.downloadUrl && (
                <a href={item.downloadUrl} download={item.filename ?? true} className="flex min-h-11 items-center gap-2 rounded-control bg-ink px-5 font-semibold text-inverse hover:opacity-90">
                  <Icon name="download" size={18} />
                  {t("preview.download")}
                </a>
              )}
            </div>
          ) : (
            // Keyed by id: each attachment starts with a fresh element (no stale image or frame while the next loads).
            <Content key={item.id} item={item} onFail={(kind) => setFailure({ id: item.id, kind })} />
          )}
        </div>
      </div>
    </dialog>
  );
}
