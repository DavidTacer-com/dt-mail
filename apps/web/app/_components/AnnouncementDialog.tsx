"use client";
import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import type { Announcement } from "../_lib/announcements";
import { useT } from "../_lib/i18n";
import { DtMark } from "./BrandMark";
import { HolidayTree } from "./HolidayTree";
import { Icon } from "./Icon";

const ART = { "holiday-tree": HolidayTree } as const;

/**
 * One announcement as a centred modal dialog (TASK-052): the DT mark, the artwork, title, text, signature and a single
 * primary button. A native `<dialog>` opened with `showModal()`: the page behind is inert, focus stays inside, Escape
 * closes it and the browser returns focus to where it was. Button, X and Escape all call `onClose` once.
 */
export function AnnouncementDialog({ announcement, onClose }: { announcement: Announcement; onClose: () => void }) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const textId = useId();
  const primary = useRef<HTMLButtonElement>(null);
  const closed = useRef(false);
  const Art = ART[announcement.art];
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) {
      d.showModal();
      primary.current?.focus();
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
  // Tab wraps between the first and last control: a native modal keeps the page inert but lets Tab leave to the browser.
  const trapTab = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab") return;
    const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("button")];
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
  return (
    <dialog
      ref={ref}
      role="dialog"
      aria-labelledby={titleId}
      aria-describedby={textId}
      data-announcement={announcement.id}
      onKeyDown={trapTab}
      // Escape closes the native dialog (a `cancel` then a `close` event): both land here.
      onClose={finish}
      className="dt-greeting m-auto w-[min(440px,calc(100vw-2rem))] rounded-control border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-[rgb(30_28_23/0.45)] dark:backdrop:bg-black/60"
    >
      <div className="relative flex flex-col items-center px-6 pt-8 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center md:px-10 md:pt-10 md:pb-9">
        <button type="button" onClick={() => ref.current?.close()} aria-label={t("announcement.close")} className="absolute top-2 right-2 grid size-11 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink">
          <Icon name="close" size={20} />
        </button>
        {/* The logo sits in the top-left corner, level with the X on the right (the X's 20 px icon is centred in a 44 px
            button 8 px from the edge, so both start 20 px in); the tree is the picture. */}
        <div className="absolute top-[11px] left-5 text-ink">
          <DtMark scale={1.5} />
        </div>
        <div className="mt-4 text-ink md:mt-6">
          <Art />
        </div>
        <h2 id={titleId} className="mt-7 font-read text-[28px] leading-tight font-semibold">
          {t(announcement.title)}
        </h2>
        <p id={textId} className="mt-3 max-w-[30ch] text-[17px] leading-relaxed text-muted">
          {t(announcement.text)}
        </p>
        <p className="mt-5 font-read text-[17px] font-semibold">{t(announcement.signature)}</p>
        <button ref={primary} type="button" onClick={() => ref.current?.close()} className="mt-7 min-h-11 w-full rounded-control bg-ink px-6 font-semibold text-inverse hover:opacity-90 md:w-auto md:min-w-40">
          {t("announcement.thanks")}
        </button>
      </div>
    </dialog>
  );
}
