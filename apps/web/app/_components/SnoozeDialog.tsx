"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useT } from "../_lib/i18n";
import { localInputValue, snoozePresets, snoozeTime, useSnoozePicker } from "../_lib/snooze";
import { Icon } from "./Icon";

/**
 * The snooze picker (TASK-059), mounted once in the shell and opened with `useSnoozePicker().ask`: Gmail's presets with
 * their times, and "Izberi datum in čas" for a date and time of one's own (the browser's `datetime-local`, in the user's
 * time zone). A native modal `<dialog>` like the confirm dialog: the page behind is inert, Escape closes it, and focus
 * returns to the control that opened it (marked `data-confirm-opener` meanwhile, which keeps a row's hover bar shown).
 */
const button = "min-h-11 rounded-control font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";

export function SnoozeDialog() {
  const { t, locale } = useT();
  const { open, close } = useSnoozePicker();
  const ref = useRef<HTMLDialogElement>(null);
  const first = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const errorId = useId();
  const [custom, setCustom] = useState(false);
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const downOnBackdrop = useRef(false);
  const opener = useRef<Element | null>(null);
  const release = () => {
    opener.current?.removeAttribute("data-confirm-opener");
    opener.current = null;
  };
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      release();
      opener.current = document.activeElement;
      opener.current?.setAttribute("data-confirm-opener", "");
      const at = new Date();
      setNow(at);
      setCustom(false);
      setInvalid(false);
      // Default for the custom time: tomorrow 08:00, as the first preset most people pick.
      setValue(localInputValue(new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1, 8, 0)));
      d.showModal();
      first.current?.focus();
    }
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    if (custom) input.current?.focus();
  }, [custom]);

  const pick = (until: Date) => {
    const run = open?.onPick;
    ref.current?.close();
    close();
    run?.(until);
  };
  const submit = () => {
    const until = new Date(value);
    if (!value || Number.isNaN(until.getTime()) || until.getTime() <= Date.now()) {
      setInvalid(true);
      input.current?.focus();
      return;
    }
    pick(until);
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={open ? titleId : undefined}
      onClose={() => {
        if (ref.current?.open) return;
        release();
        if (useSnoozePicker.getState().open) close();
      }}
      // A click on the backdrop (the dialog element itself, not its panel) closes it without an action; a drag that
      // starts inside the panel and ends outside does not.
      onPointerDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && downOnBackdrop.current) ref.current?.close();
        downOnBackdrop.current = false;
      }}
      className="m-auto w-[min(400px,calc(100vw-2rem))] rounded-control border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-[rgb(30_28_23/0.45)] dark:backdrop:bg-black/60"
    >
      {open && (
        <div className="relative flex flex-col gap-3 px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:px-6 md:pt-6">
          <h2 id={titleId} className="flex items-center gap-2 pr-10 font-read text-[22px] leading-tight font-semibold">
            <Icon name="snoozed" />
            {t("snooze.menu")}
          </h2>
          <button type="button" onClick={() => ref.current?.close()} aria-label={t("dialog.close")} className="absolute top-2 right-2 grid size-11 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
            <Icon name="close" size={20} />
          </button>
          {!custom ? (
            <ul className="-mx-2 flex flex-col">
              {snoozePresets(now).map((p, i) => (
                <li key={p.preset}>
                  <button
                    ref={i === 0 ? first : undefined}
                    type="button"
                    data-preset={p.preset}
                    onClick={() => pick(p.at)}
                    className={`${button} flex w-full items-center justify-between gap-4 px-2 text-left font-normal hover:bg-hover`}
                  >
                    <span className="font-semibold">{t(`snooze.${p.preset}`)}</span>
                    <span className="text-muted tabular-nums">{snoozeTime(p.at, locale, now.getTime())}</span>
                  </button>
                </li>
              ))}
              <li className="mt-1 border-t border-line pt-1">
                <button type="button" onClick={() => setCustom(true)} className={`${button} flex w-full items-center gap-2 px-2 text-left hover:bg-hover`}>
                  {t("snooze.custom")}
                </button>
              </li>
            </ul>
          ) : (
            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
              className="flex flex-col gap-3"
            >
              <label className="flex flex-col gap-1.5">
                <span className="font-semibold">{t("snooze.customLabel")}</span>
                <input
                  ref={input}
                  type="datetime-local"
                  value={value}
                  min={localInputValue(now)}
                  aria-invalid={invalid || undefined}
                  aria-describedby={invalid ? errorId : undefined}
                  onChange={(e) => {
                    setValue(e.target.value);
                    setInvalid(false);
                  }}
                  className="min-h-11 rounded-control border border-line bg-paper px-3 text-ink aria-invalid:border-danger"
                />
              </label>
              {invalid && (
                <p id={errorId} role="alert" className="text-danger">
                  {t("snooze.inPast")}
                </p>
              )}
              <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
                <button type="button" onClick={() => setCustom(false)} className={`${button} border border-line px-4 hover:bg-hover`}>
                  {t("snooze.back")}
                </button>
                <button type="submit" className={`${button} bg-ink px-5 text-inverse hover:opacity-90`}>
                  {t("snooze.save")}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </dialog>
  );
}
