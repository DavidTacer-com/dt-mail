"use client";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError, type MessageMeta, type ThreadDetail } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { useToast } from "../_lib/toast";
import { safeUnsubscribeUrl, unsubscribeCopy, unsubscribeState, withUnsubscribed } from "../_lib/unsubscribe";
import { useConfirm } from "./ConfirmDialog";
import { Icon } from "./Icon";

/**
 * "Odjava od prejemanja" next to the sender of a received message that carries List-Unsubscribe (TASK-061, ADR-080).
 * Always asks first. One-click and mail: the api does it (it takes the target from the stored header, never from here).
 * A plain https page: opened in a new tab without opener or referrer, then recorded. Afterwards the state shows instead.
 */
export function UnsubscribeButton({ meta, name }: { meta: MessageMeta; name: string }) {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const ask = useConfirm((s) => s.ask);
  const toast = useToast((s) => s.show);
  const [busy, setBusy] = useState(false);
  const u = meta.unsubscribe;
  const state = unsubscribeState(u);
  if (!u || !state) return null;
  if (state !== "offer")
    return (
      <span data-unsubscribed className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
        <Icon name="check" size={14} />
        {t(state === "done" ? "unsubscribe.done" : "unsubscribe.opened")}
      </span>
    );
  const link = u.method === "link" ? safeUnsubscribeUrl(u.url) : null;
  if (u.method === "link" && !link) return null;

  const run = async () => {
    setBusy(true);
    // Opened first, in the click's own gesture (the confirm button), so no popup blocker stops it.
    if (link) window.open(link, "_blank", "noopener,noreferrer");
    try {
      const r = await api.unsubscribe(meta.id);
      queryClient.setQueryData<ThreadDetail>(["thread", meta.threadId], (d) => withUnsubscribed(d, meta.id, r));
      if (r.via !== "link") toast({ message: t(r.via === "mailto" ? "unsubscribe.mailSent" : "unsubscribe.success", { name }) });
    } catch (error) {
      const code = error instanceof ApiError ? error.code : null;
      toast({ message: t(code === "unsubscribe_failed" ? "unsubscribe.failed" : code === "rate_limited" ? "unsubscribe.rateLimited" : "unsubscribe.error"), error: true });
    } finally {
      setBusy(false);
    }
  };
  const copy = unsubscribeCopy(u);
  return (
    <button
      type="button"
      data-keep
      disabled={busy}
      aria-label={t("unsubscribe.buttonLabel", { name })}
      onClick={() =>
        ask({
          title: t("unsubscribe.title", { name }),
          keepTogether: name,
          body: t(copy.body, { address: u.address ?? "" }),
          confirmLabel: t(copy.confirm),
          tone: "plain",
          onConfirm: () => void run(),
        })
      }
      className="-my-1 shrink-0 whitespace-nowrap rounded-control px-1 font-semibold text-ink underline underline-offset-4 hover:bg-hover disabled:opacity-60 max-md:min-h-9"
    >
      {t("unsubscribe.button")}
    </button>
  );
}
