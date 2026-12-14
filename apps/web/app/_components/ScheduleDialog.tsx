"use client";
import { useEffect, useId, useRef, useState } from "react";
import { useT } from "../_lib/i18n";
import { Icon } from "./Icon";
import { customTime, MAX_AHEAD_MS, scheduleLabel, schedulePresets, toLocalInput, useSchedule } from "../_lib/schedule";

const button = "min-h-11 rounded-control font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";

/**
 * "Načrtuj pošiljanje" (TASK-065): the presets (jutri zjutraj, jutri popoldne, v ponedeljek zjutraj) and a date and
 * time of the user's choice, in the browser's time zone, which is named. A native modal `<dialog>` like ConfirmDialog:
 * the page behind is inert, Escape closes it, focus returns to the control that opened it. Mounted once in the shell.
 */
export function ScheduleDialog() {
  const { t, locale } = useT();
  const { open, close } = useSchedule();
  const ref = useRef<HTMLDialogElement>(null);
  const downOnBackdrop = useRef(false);
  const titleId = useId();
  const fieldId = useId();
  const errorId = useId();
  const [now, setNow] = useState(() => new Date());
  const [value, setValue] = useState("");
  const [error, setError] = useState<"past" | "too_far" | "invalid" | null>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      const n = new Date();
      setNow(n);
      setValue(toLocalInput(open.initial ?? schedulePresets(n)[0]!.at));
      setError(null);
      d.showModal();
    }
    if (!open && d.open) d.close();
  }, [open]);
  const pick = (at: Date) => {
    const run = open?.onPick;
    ref.current?.close();
    close();
    run?.(at);
  };
  const submit = () => {
    const at = customTime(value, new Date());
    if (at instanceof Date) pick(at);
    else setError(at);
  };
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <dialog
      ref={ref}
      aria-labelledby={open ? titleId : undefined}
      onClose={() => {
        if (useSchedule.getState().open) close();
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
      className="m-auto w-[min(420px,calc(100vw-2rem))] rounded-control border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-[rgb(30_28_23/0.45)] dark:backdrop:bg-black/60"
    >
      {open && (
        <div className="relative flex flex-col gap-3 px-5 pt-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] md:px-6 md:pt-6">
          <h2 id={titleId} className="pr-10 font-read text-[22px] leading-tight font-semibold">
            {t(open.change ? "schedule.changeTitle" : "schedule.title")}
          </h2>
          <button type="button" onClick={() => ref.current?.close()} aria-label={t("dialog.close")} className="absolute top-2 right-2 grid size-11 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
            <Icon name="close" size={20} />
          </button>
          <ul className="-mx-2 flex flex-col">
            {schedulePresets(now).map((p) => (
              <li key={p.key}>
                <button type="button" data-preset={p.key} onClick={() => pick(p.at)} className={`${button} flex w-full items-center justify-between gap-4 px-2 text-left hover:bg-hover`}>
                  <span>{t(`schedule.preset.${p.key}`)}</span>
                  <span className="font-normal text-muted tabular-nums">{scheduleLabel(p.at, locale, now.getTime())}</span>
                </button>
              </li>
            ))}
          </ul>
          <form
            className="flex flex-col gap-2 border-t border-line pt-3"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <label htmlFor={fieldId} className="font-semibold">
              {t("schedule.custom")}
            </label>
            <input
              id={fieldId}
              type="datetime-local"
              value={value}
              min={toLocalInput(now)}
              max={toLocalInput(new Date(now.getTime() + MAX_AHEAD_MS))}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
              className="min-h-11 rounded-control border border-line bg-surface px-3 text-ink"
            />
            <p className="text-sm text-muted">{t("schedule.timeZone", { zone })}</p>
            {error && (
              <p id={errorId} role="alert" className="text-sm text-danger">
                {t(`schedule.error.${error}`)}
              </p>
            )}
            <div className="mt-2 flex flex-col-reverse gap-2 md:flex-row md:justify-end">
              <button type="button" onClick={() => ref.current?.close()} className={`${button} border border-line px-4 hover:bg-hover`}>
                {t("confirm.cancel")}
              </button>
              <button type="submit" className={`${button} bg-ink px-5 text-inverse hover:opacity-90`}>
                {t(open.change ? "schedule.save" : "schedule.submit")}
              </button>
            </div>
          </form>
        </div>
      )}
    </dialog>
  );
}
