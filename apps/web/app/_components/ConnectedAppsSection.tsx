"use client";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ConnectedApp, ConnectedApps } from "../_lib/api/types";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { useConfirm } from "./ConfirmDialog";
import { SettingsSection } from "./SettingsDialog";

const button = "min-h-11 rounded-control font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60 md:min-h-10";

/**
 * Settings → Povezane aplikacije (TASK-042-1, ADR-068): the AI clients the user allowed over MCP, with their scopes and
 * last use, and "Prekliči dostop" (confirmed; the api revokes the grant and its tokens at once). Shows the connector URL
 * to paste into Claude. The names are the apps' own and are not verified, as on the consent page. TASK-042c (ADR-076): the
 * account switch "Dovoli povezanim aplikacijam pošiljanje" (off by default; off cancels waiting app sends) and, per app
 * holding mail.send, "Odvzemi pravico pošiljanja" without revoking the app.
 */
export function ConnectedAppsSection() {
  const { t, locale } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const ask = useConfirm((s) => s.ask);
  const query = useQuery({ queryKey: ["connected-apps"], queryFn: () => api.connectedApps() });
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState(false);
  const [sendError, setSendError] = useState(false);
  const [saving, setSaving] = useState(false);
  const date = (iso: string) => new Date(iso).toLocaleDateString(locale, { dateStyle: "medium" });
  const name = (a: ConnectedApp) => a.clientName ?? t("consent.unknownApp");

  const revoke = (a: ConnectedApp) =>
    ask({
      title: t("settings.apps.revokeTitle", { app: name(a) }),
      body: t("settings.apps.revokeBody"),
      confirmLabel: t("settings.apps.revoke"),
      onConfirm: () => {
        setError(false);
        api.revokeConnectedApp(a.id).then(
          () => queryClient.setQueryData<ConnectedApps>(["connected-apps"], (d) => (d ? { ...d, items: d.items.filter((x) => x.id !== a.id) } : d)),
          () => setError(true),
        );
      },
    });

  // Shown at once, put back if the api refuses.
  const setSend = (enabled: boolean) => {
    const put = (v: boolean) => queryClient.setQueryData<ConnectedApps>(["connected-apps"], (d) => (d ? { ...d, sendEnabled: v } : d));
    setSaving(true);
    setSendError(false);
    put(enabled);
    api.setAppSendEnabled(enabled).then(
      () => {
        if (!enabled) void queryClient.invalidateQueries({ queryKey: ["app-sends"] });
        setSaving(false);
      },
      () => {
        put(!enabled);
        setSendError(true);
        setSaving(false);
      },
    );
  };

  const removeSend = (a: ConnectedApp) =>
    ask({
      title: t("settings.apps.removeSendTitle", { app: name(a) }),
      body: t("settings.apps.removeSendBody"),
      confirmLabel: t("settings.apps.removeSend"),
      onConfirm: () => {
        setError(false);
        api.removeConnectedAppScope(a.id, "mail.send").then(
          () => {
            queryClient.setQueryData<ConnectedApps>(["connected-apps"], (d) => (d ? { ...d, items: d.items.map((x) => (x.id === a.id ? { ...x, scopes: x.scopes.filter((s) => s !== "mail.send") } : x)) } : d));
            void queryClient.invalidateQueries({ queryKey: ["app-sends"] });
          },
          () => setError(true),
        );
      },
    });

  if (query.isError) {
    return (
      <SettingsSection title={t("settings.apps")} anchor="apps">
        <p role="alert" className="text-danger">{t("settings.apps.loadError")}</p>
      </SettingsSection>
    );
  }
  const d = query.data;
  return (
    <SettingsSection title={t("settings.apps")} anchor="apps">
      {d && (
        <>
          <p className="text-muted">{t("settings.apps.hint")}</p>
          <div className="flex flex-col gap-1">
            <label className="flex min-h-11 items-center gap-3 font-semibold">
              <input type="checkbox" data-testid="apps-send-switch" className="size-5 accent-ink" checked={d.sendEnabled} disabled={saving} onChange={(e) => setSend(e.target.checked)} />
              {t("settings.apps.send")}
            </label>
            <p className="text-sm text-muted">{t("settings.apps.sendHint")}</p>
            {sendError && <p role="alert" className="text-danger">{t("settings.apps.sendError")}</p>}
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold">{t("settings.apps.url")}</span>
            <div className="flex items-center gap-2">
              <code data-testid="connector-url" className="min-w-0 flex-1 truncate rounded-control border border-line bg-paper px-3 py-2 text-sm">
                {d.connectorUrl}
              </code>
              <button
                type="button"
                className={`${button} border border-line px-3 hover:bg-hover`}
                onClick={() => {
                  void navigator.clipboard?.writeText(d.connectorUrl).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  });
                }}
              >
                {copied ? t("settings.apps.copied") : t("settings.apps.copy")}
              </button>
            </div>
          </div>
          {d.items.length === 0 ? (
            <p data-testid="apps-empty" className="text-muted">{t("settings.apps.empty")}</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {d.items.map((a) => (
                <li key={a.id} data-testid="connected-app" className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">
                      {name(a)} <span className="font-normal text-muted">· {a.redirectHost}</span>
                    </p>
                    <p className="text-sm text-muted">
                      {a.scopes.map((s) => t(`consent.scope.${s}`)).join("; ")}
                      {a.scopes.includes("mail.send") && !d.sendEnabled && <> ({t("settings.apps.sendOff")})</>}
                    </p>
                    <p className="text-sm text-muted">
                      {t("settings.apps.connected", { date: date(a.createdAt) })}, {a.lastUsedAt ? t("settings.apps.lastUsed", { date: date(a.lastUsedAt) }) : t("settings.apps.neverUsed")}
                    </p>
                  </div>
                  {a.scopes.includes("mail.send") && (
                    <button type="button" onClick={() => removeSend(a)} className={`${button} border border-line px-3 hover:bg-hover`}>
                      {t("settings.apps.removeSend")}
                    </button>
                  )}
                  <button type="button" onClick={() => revoke(a)} className={`${button} border border-line px-3 text-danger hover:bg-hover`}>
                    {t("settings.apps.revoke")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && <p role="alert" className="text-danger">{t("settings.apps.revokeError")}</p>}
        </>
      )}
    </SettingsSection>
  );
}
