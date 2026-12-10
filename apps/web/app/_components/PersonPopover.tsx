"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { copyText } from "../_lib/clipboard";
import { useT } from "../_lib/i18n";
import { useToast } from "../_lib/toast";
import { Icon, type IconName } from "./Icon";
import { Tooltip } from "./Tooltip";

export interface PersonAction {
  key: string;
  label: string;
  icon: IconName;
  run: () => void;
}

/** The "Kopiraj naslov" action, shared by the message header and the composer's chips (TASK-057). */
export function useCopyAddress(): (address: string) => void {
  const { t } = useT();
  const show = useToast((s) => s.show);
  return (address) => {
    void copyText(address).then((ok) => show(ok ? { message: t("person.copied") } : { message: t("person.copyFailed"), error: true }));
  };
}

const MARGIN = 8;

/**
 * One person (a name, an address) as its own control (TASK-057): the address shows as a tooltip on hover and keyboard
 * focus; a click, tap, Enter or Space opens a small popover with the name, the full address (selectable text), "Kopiraj
 * naslov" and `actions` of the caller. A disclosure, not a modal: Escape or a click outside closes it, Escape returns
 * focus to the trigger, Tab stays inside while it is open. Wide: under the trigger; on a phone a sheet at the bottom.
 * `onClick`/`onKeyDown` of the page never see the trigger's events (`stopPropagation`), so a click on a name cannot reach
 * a collapsing header (the trigger is a button too, which that handler already skips).
 */
export function PersonPopover({
  name,
  address,
  actions = [],
  children,
  className = "",
  trigger,
}: {
  name: string | null;
  address: string;
  actions?: PersonAction[];
  /** What the trigger shows (default: the name, else the address). */
  children?: ReactNode;
  className?: string;
  /** Extra attributes of the trigger button. */
  trigger?: { "data-person"?: string; disabled?: boolean };
}) {
  const { t } = useT();
  const copy = useCopyAddress();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const panelId = useId();
  const shown = name ?? address;

  useLayoutEffect(() => {
    if (!open) setPos(null);
    if (!open || !button.current || !panel.current) return;
    const r = button.current.getBoundingClientRect();
    const p = panel.current.getBoundingClientRect();
    const left = Math.max(MARGIN, Math.min(r.left, window.innerWidth - p.width - MARGIN));
    const below = r.bottom + 4;
    const top = below + p.height + MARGIN > window.innerHeight && r.top - p.height - 4 >= MARGIN ? r.top - p.height - 4 : below;
    setPos({ left, top });
  }, [open]);

  // Focus moves in once the panel is placed (before that it is invisible and cannot take focus).
  useEffect(() => {
    if (open && pos) panel.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [open, pos]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const el = e.target as Node;
      if (!panel.current?.contains(el) && !button.current?.contains(el)) setOpen(false);
    };
    // Wide: the panel is placed beside its trigger, so it closes when the page scrolls away. A phone's sheet is fixed
    // to the screen (and a late scroll event of the tap itself must not close it).
    const close = () => window.matchMedia("(min-width: 768px)").matches && setOpen(false);
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  const done = (go: () => void) => {
    setOpen(false);
    button.current?.focus({ preventScroll: true });
    go();
  };
  const item = "flex min-h-11 w-full items-center gap-2.5 rounded-control px-3 text-left font-semibold text-ink hover:bg-hover md:min-h-9";
  const label = t("person.open", { name: shown, address });
  const control = (
    <button
      ref={button}
      type="button"
      data-person={trigger?.["data-person"] ?? address}
      aria-label={name ? label : undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      disabled={trigger?.disabled}
      onClick={(e) => {
        e.stopPropagation();
        setOpen(!open);
      }}
      className={`min-w-0 rounded-[3px] text-left hover:underline hover:underline-offset-2 aria-expanded:underline ${className}`}
    >
      {children ?? shown}
    </button>
  );
  return (
    <>
      {name ? <Tooltip label={address}>{control}</Tooltip> : control}
      {open &&
        createPortal(
          <>
            <div aria-hidden className="fixed inset-0 z-40 bg-black/30 md:hidden" />
            <div
              ref={panel}
              id={panelId}
              role="dialog"
              aria-label={shown}
              data-person-popover
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  e.preventDefault(); // the list's and the composer's Escape must not also fire
                  setOpen(false);
                  button.current?.focus({ preventScroll: true });
                } else if (e.key === "Tab") {
                  const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled)")];
                  const first = all[0];
                  const last = all[all.length - 1];
                  if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last?.focus();
                  } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first?.focus();
                  }
                }
              }}
              onClick={(e) => e.stopPropagation()}
              style={pos ? ({ "--person-left": `${pos.left}px`, "--person-top": `${pos.top}px` } as React.CSSProperties) : undefined}
              className={`fixed z-50 max-md:inset-x-0 max-md:bottom-0 max-md:rounded-t-[8px] max-md:border-t md:left-[var(--person-left)] md:top-[var(--person-top)] md:w-72 md:rounded-control md:border ${pos ? "" : "md:invisible"} border-line bg-surface p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-[0_8px_28px_rgb(30_28_23/0.22)] dark:shadow-[0_8px_28px_rgb(0_0_0/0.6)] md:pb-2`}
            >
              <div className="px-3 pt-1 pb-2">
                {name && <p className="truncate font-semibold">{name}</p>}
                {/* Selectable as plain text: select the address and copy by hand if the button is not wanted. */}
                <p data-person-address className="text-sm break-all text-muted select-text">
                  {address}
                </p>
              </div>
              <button type="button" onClick={() => done(() => copy(address))} className={item}>
                <Icon name="copy" size={18} />
                {t("person.copy")}
              </button>
              {actions.map((a) => (
                <button key={a.key} type="button" onClick={() => done(a.run)} className={item}>
                  <Icon name={a.icon} size={18} />
                  {a.label}
                </button>
              ))}
            </div>
          </>,
          button.current?.closest("dialog") ?? document.body,
        )}
    </>
  );
}
