"use client";
import { cloneElement, useEffect, useId, useLayoutEffect, useRef, useState, type FocusEvent, type PointerEvent, type ReactElement } from "react";
import { createPortal } from "react-dom";
import { placeBeside, placeTooltip, shortcutText } from "../_lib/tooltip";

interface TriggerProps {
  onPointerEnter?: (e: PointerEvent<HTMLElement>) => void;
  onPointerLeave?: (e: PointerEvent<HTMLElement>) => void;
  onPointerDown?: (e: PointerEvent<HTMLElement>) => void;
  onFocus?: (e: FocusEvent<HTMLElement>) => void;
  onBlur?: (e: FocusEvent<HTMLElement>) => void;
  "aria-describedby"?: string;
}

/**
 * The one tooltip of the app (TASK-034, replaces the browser's delayed `title`): shown at once when a mouse or pen
 * enters the control and when it gets keyboard focus (`:focus-visible`), hidden on leave, blur, press, scroll and
 * Escape. Never on touch: a tap or long-press shows nothing. Rendered in a portal (inside the control's modal
 * `<dialog>`, which is in the top layer, else in `<body>`), placed below the control or above when there is no room,
 * and kept inside the viewport. While shown, the control is described by it (`aria-describedby`); icon buttons keep
 * their own `aria-label`. `shortcut`: keys of the action's keyboard shortcut ("Mod" = ⌘ on Apple devices, else Ctrl).
 */
export function Tooltip({ label, shortcut, beside, children, className = "" }: { label: string; shortcut?: string[] | undefined; /** CSS selector of an ancestor group (a row's hover bar): the tooltip goes beside the whole group, not below the control. */ beside?: string; children: ReactElement<TriggerProps>; className?: string }) {
  const id = useId();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const show = (el: HTMLElement) => {
    setPos(null);
    setAnchor(el);
  };
  const hide = () => setAnchor(null);

  useLayoutEffect(() => {
    if (!anchor || !tip.current) return;
    const r = anchor.getBoundingClientRect();
    const t = tip.current.getBoundingClientRect();
    const group = beside ? anchor.closest(beside) : null;
    const place = group ? placeBeside : placeTooltip;
    setPos(place(group ? group.getBoundingClientRect() : r, { width: t.width, height: t.height }, { width: window.innerWidth, height: window.innerHeight }));
  }, [anchor, label, beside]);

  useEffect(() => {
    if (!anchor) return;
    // Capture phase: Escape closes the tooltip first, without also closing the composer or drawer under it.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      hide();
    };
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
    };
  }, [anchor]);

  const own = children.props;
  const trigger = cloneElement(children, {
    onPointerEnter: (e: PointerEvent<HTMLElement>) => {
      own.onPointerEnter?.(e);
      if (e.pointerType !== "touch") show(e.currentTarget);
    },
    onPointerLeave: (e: PointerEvent<HTMLElement>) => {
      own.onPointerLeave?.(e);
      if (e.currentTarget !== document.activeElement || !e.currentTarget.matches(":focus-visible")) hide();
    },
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      own.onPointerDown?.(e);
      hide();
    },
    onFocus: (e: FocusEvent<HTMLElement>) => {
      own.onFocus?.(e);
      if (e.currentTarget.matches(":focus-visible")) show(e.currentTarget);
    },
    onBlur: (e: FocusEvent<HTMLElement>) => {
      own.onBlur?.(e);
      hide();
    },
    ...(anchor ? { "aria-describedby": [own["aria-describedby"], id].filter(Boolean).join(" ") } : {}),
  });

  const keys = shortcut ? shortcutText(shortcut, typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent)) : null;
  return (
    <>
      {trigger}
      {anchor &&
        createPortal(
          <div
            ref={tip}
            id={id}
            role="tooltip"
            data-tooltip
            style={pos ? { left: pos.left, top: pos.top } : { left: 0, top: 0, visibility: "hidden" }}
            className={`dt-tooltip pointer-events-none fixed z-[60] max-w-[min(320px,calc(100vw-16px))] rounded-[4px] bg-ink px-2 py-1 text-[13px] leading-snug font-semibold text-inverse shadow-md ${className}`}
          >
            {label}
            {keys && <kbd className="ml-2 font-sans font-normal opacity-80">{keys}</kbd>}
          </div>,
          anchor.closest("dialog") ?? document.body,
        )}
    </>
  );
}
