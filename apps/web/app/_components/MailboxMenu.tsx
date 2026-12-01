"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { Mailbox } from "../_lib/api";
import { useT } from "../_lib/i18n";
import { canMakePrimary, canRemove, useRemoveMailbox } from "../_lib/remove-mailbox";
import { useConfirm } from "./ConfirmDialog";
import { DISMISS_OVERLAYS_EVENT } from "../_lib/outside-nav";
import { useMailboxDialog } from "./MailboxDialog";
import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";

/**
 * The "⋯" options of one mailbox row in the switcher (TASK-023-2), placed inside the row (`li.group/mailbox`): shown on
 * hover and keyboard focus on desktop, always on phones and touch screens. A disclosure, not an ARIA menu: every mailbox
 * offers "Ime pošiljatelja" (TASK-037) and "Podpis" (TASK-041); a further one also "Nastavi kot glavni naslov" (TASK-036, not on a manual server)
 * and "Odstrani nabiralnik" (confirm first), the primary one only says why it cannot be removed. Escape, a
 * click outside or focus leaving the row closes it; Escape returns focus to the button.
 */
const item = "flex min-h-11 w-full items-center gap-2.5 rounded-control px-3 text-left font-semibold text-ink hover:bg-hover md:min-h-10";

export function MailboxMenu({ mailbox, onNavigate }: { mailbox: Pick<Mailbox, "id" | "address" | "isPrimary" | "displayName" | "signIn" | "manual">; onNavigate: (() => void) | undefined }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const ask = useConfirm((s) => s.ask);
  const remove = useRemoveMailbox();
  const removable = canRemove(mailbox);
  const showDialog = useMailboxDialog((s) => s.show);

  // The app opens a page from outside (a notification click): this menu closes with everything else.
  useEffect(() => {
    const close = () => setOpen(false);
    window.addEventListener(DISMISS_OVERLAYS_EVENT, close);
    return () => window.removeEventListener(DISMISS_OVERLAYS_EVENT, close);
  }, []);

  useEffect(() => {
    if (!open) return;
    // The first thing in it: "Ime pošiljatelja". With two entries the panel can reach below the drawer's edge on a
    // phone (the last row): the drawer scrolls so the whole panel is in view (design review, TASK-037).
    panel.current?.querySelector<HTMLElement>("button, [tabindex]")?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => panel.current?.scrollIntoView({ block: "nearest" }));
    const outside = (e: PointerEvent) => {
      const row = button.current?.closest("li");
      if (row && !row.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [open]);

  const editName = () => {
    setOpen(false);
    onNavigate?.();
    // The native modal dialog returns focus to "⋯" when it closes.
    button.current?.focus();
    showDialog({ kind: "name", mailbox });
  };

  const editSignature = () => {
    setOpen(false);
    onNavigate?.();
    button.current?.focus();
    showDialog({ kind: "signature", mailbox });
  };

  const makePrimary = () => {
    setOpen(false);
    onNavigate?.();
    button.current?.focus();
    showDialog({ kind: "primary", mailbox });
  };

  const choose = () => {
    setOpen(false);
    // The phone drawer closes first (as for the other mailbox dialogs); on desktop focus returns to "⋯" after the dialog.
    onNavigate?.();
    button.current?.focus();
    ask({
      title: t("mailbox.remove.title", { address: mailbox.address }),
      keepTogether: mailbox.address,
      // An earlier primary still signs in to this account (TASK-036): removing it ends that.
      body: mailbox.signIn ? `${t("mailbox.remove.body")} ${t("mailbox.remove.signIn")}` : t("mailbox.remove.body"),
      confirmLabel: t("mailbox.remove.confirm"),
      onConfirm: () => {
        remove(mailbox);
        // The row goes; focus moves to the switcher's first entry, never to <body>.
        requestAnimationFrame(() => document.querySelector<HTMLElement>('nav[aria-labelledby="mailboxes-h"] a')?.focus());
      },
    });
  };

  return (
    <div
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          // Only the menu closes, not the drawer or a dialog under it.
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          button.current?.focus();
        }
      }}
      onBlur={(e) => {
        if (open && !e.currentTarget.contains(e.relatedTarget as Node | null)) setOpen(false);
      }}
      // No box of its own: the button sits at the row's top right, the panel spans the row (inside a domain group too).
      className="contents"
    >
      <Tooltip label={t("mailbox.menu", { address: mailbox.address })}>
        <button
          ref={button}
          type="button"
          aria-label={t("mailbox.menu", { address: mailbox.address })}
          aria-expanded={open}
          aria-controls={open ? panelId : undefined}
          onClick={() => setOpen((v) => !v)}
          className="absolute top-0 right-0 grid size-11 place-items-center rounded-control text-muted opacity-0 group-hover/mailbox:opacity-100 hover:bg-selected hover:text-ink focus-visible:opacity-100 aria-expanded:bg-selected aria-expanded:text-ink aria-expanded:opacity-100 data-confirm-opener:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100 md:size-10"
        >
          <Icon name="more" size={18} />
        </button>
      </Tooltip>
      {open && (
        <div ref={panel} id={panelId} data-mailbox-menu className="absolute inset-x-0 top-12 z-20 md:top-11 rounded-control border border-line bg-surface p-1 text-sm shadow-lg">
          <button type="button" onClick={editName} className={item}>
            <Icon name="person" size={18} />
            {t("mailbox.name")}
          </button>
          <button type="button" onClick={editSignature} className={item}>
            <Icon name="compose" size={18} />
            {t("mailbox.signature")}
          </button>
          {canMakePrimary(mailbox) && (
            <button type="button" onClick={makePrimary} className={item}>
              <Icon name="flag" size={18} />
              {t("mailbox.primary")}
            </button>
          )}
          {removable ? (
            <button type="button" onClick={choose} className={item}>
              <Icon name="trash" size={18} />
              {t("mailbox.remove")}
            </button>
          ) : (
            <p tabIndex={-1} className="px-3 py-2 text-muted outline-none">
              {t("mailbox.remove.primary")}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
