"use client";
import { useT } from "../_lib/i18n";
import { useToast } from "../_lib/toast";
import { Icon } from "./Icon";

/** The single toast: bottom left on desktop, above the compose button on phones; announced politely. */
export function Toaster() {
  const { t } = useT();
  const { toast, dismiss } = useToast();
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-24 z-40 flex justify-center md:inset-x-auto md:bottom-6 md:left-6">
      {toast && (
        <div className="pointer-events-auto flex min-h-12 items-center gap-4 rounded-control bg-ink py-2 pr-2 pl-4 text-inverse shadow-lg">
          <span className={toast.error ? "font-semibold" : undefined}>{toast.message}</span>
          {toast.undo && (
            <button
              type="button"
              onClick={() => {
                toast.undo?.();
                dismiss(toast.id);
              }}
              className="min-h-10 rounded-control px-3 font-bold underline underline-offset-4"
            >
              {t("toast.undo")}
            </button>
          )}
          <button type="button" aria-label={t("toast.close")} onClick={() => dismiss(toast.id)} className="grid size-10 place-items-center">
            <Icon name="close" size={18} />
          </button>
        </div>
      )}
    </div>
  );
}
