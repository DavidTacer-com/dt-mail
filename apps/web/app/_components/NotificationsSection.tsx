"use client";
import { useEffect, useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, type PushSettings, type PushTarget } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { currentSubscription, disablePush, enablePush, pushSupport, thisDeviceTarget, type PushSupport } from "../_lib/push";
import { SettingsSection } from "./SettingsDialog";

const button = "min-h-11 rounded-control font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60 md:min-h-10";
const primary = `${button} self-start bg-ink px-4 text-inverse hover:opacity-90`;
const secondary = `${button} self-start border border-line px-4 hover:bg-hover`;

/** A labelled on/off switch: a native checkbox with the switch role (Space toggles, the label is clickable). */
export function Switch({ label, hint, checked, disabled, onChange }: { label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }) {
  const hintId = useId();
  return (
    <label className="flex min-h-11 cursor-pointer items-start justify-between gap-4 py-1 md:min-h-9">
      <span className="min-w-0">
        <span className="block break-words">{label}</span>
        {hint && (
          <span id={hintId} className="mt-0.5 block text-sm text-muted">
            {hint}
          </span>
        )}
      </span>
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        aria-describedby={hint ? hintId : undefined}
        onChange={(e) => onChange(e.target.checked)}
        className="peer sr-only"
      />
      <span
        aria-hidden
        className="relative mt-px h-6 w-10 shrink-0 rounded-full border border-muted bg-surface transition-colors peer-checked:border-ink peer-checked:bg-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ink peer-disabled:opacity-60 after:absolute after:top-[2px] after:left-[2px] after:size-[18px] after:rounded-full after:bg-muted after:transition-transform peer-checked:after:translate-x-4 peer-checked:after:bg-surface"
      />
    </label>
  );
}

function errorText(t: ReturnType<typeof useT>["t"], error: unknown): string {
  return error instanceof ApiError && error.status === 429 ? t("settings.push.tooMany") : t("settings.push.error");
}

/**
 * Settings → Obvestila (TASK-022-5): this device on/off (permission asked only on that click), per-mailbox switches,
 * hide content, a test notification and the user's devices. Everything else stays on the server (ADR-013).
 */
export function NotificationsSection() {
  const { t, locale } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["push", "settings"], queryFn: () => api.pushSettings() });
  const targets = useQuery({ queryKey: ["push", "targets"], queryFn: () => api.pushTargets() });
  const [support, setSupport] = useState<PushSupport | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | "unknown">("unknown");
  const [subscribed, setSubscribed] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const look = async () => {
    setSupport(pushSupport(window));
    setPermission(typeof Notification === "undefined" ? "unknown" : Notification.permission);
    setSubscribed(!!(await currentSubscription().catch(() => null)));
  };
  useEffect(() => {
    void look();
  }, []);

  const refresh = () => queryClient.invalidateQueries({ queryKey: ["push"] });
  const [saving, setSaving] = useState<string | null>(null);
  const save = useMutation({
    onMutate: (input: Parameters<typeof api.updatePushSettings>[0]) => setSaving(input.hideContent !== undefined ? "hide" : (input.mailboxes?.[0]?.mailboxId ?? null)),
    onSettled: () => setSaving(null),
    mutationFn: (input: Parameters<typeof api.updatePushSettings>[0]) => api.updatePushSettings(input),
    onSuccess: (next: PushSettings) => queryClient.setQueryData(["push", "settings"], next),
    onError: (e) => setMessage({ text: errorText(t, e), error: true }),
  });
  const test = useMutation({
    mutationFn: () => api.testPush(),
    onSuccess: () => setMessage({ text: t("settings.push.testSent"), error: false }),
    onError: (e) => setMessage({ text: errorText(t, e), error: true }),
  });
  const remove = useMutation({
    mutationFn: async (target: PushTarget) => {
      if (target.id === thisDeviceTarget()) await disablePush(api);
      else await api.removePushTarget(target.id);
    },
    onSettled: () => {
      void refresh();
      void look();
    },
  });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage({ text: errorText(t, e), error: true });
    } finally {
      setBusy(false);
      await refresh();
      await look();
    }
  };

  const publicKey = settings.data?.publicKey ?? null;
  const here = thisDeviceTarget();
  const onHere = subscribed && permission === "granted" && !!here && !!targets.data?.some((x) => x.id === here);
  const date = (iso: string) => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));

  return (
    <SettingsSection title={t("settings.push")}>
      <div aria-live="polite" className="flex flex-col gap-3">
        {support === "unsupported" && <p className="text-muted">{t("settings.push.unsupported")}</p>}
        {support === "ios-install" && <p className="text-muted">{t("settings.push.iosInstall")}</p>}
        {support === "ok" && settings.isSuccess && !publicKey && <p className="text-muted">{t("settings.push.notSetUp")}</p>}
        {support === "ok" && publicKey && permission === "denied" && <p>{t("settings.push.denied")}</p>}
        {support === "ok" && publicKey && permission !== "denied" && !onHere && (
          <button
            type="button"
            disabled={busy}
            className={primary}
            onClick={() =>
              void run(async () => {
                // Straight from the click: iOS asks for permission only inside a user gesture.
                const r = await enablePush(api, publicKey);
                if (r === "denied") setPermission("denied");
              })
            }
          >
            {t("settings.push.enable")}
          </button>
        )}
        {support === "ok" && onHere && (
          <div className="flex flex-col gap-2">
            <p>{t("settings.push.enabled")}</p>
            <button type="button" disabled={busy} className={secondary} onClick={() => void run(() => disablePush(api))}>
              {t("settings.push.disable")}
            </button>
          </div>
        )}
      </div>

      {settings.data && (targets.data?.length ?? 0) > 0 && (
        <>
          <fieldset className="flex flex-col">
            <legend className="mb-1 font-semibold">{t("settings.push.mailboxes")}</legend>
            {settings.data.mailboxes.map((m) => (
              <Switch key={m.mailboxId} label={m.address} checked={m.enabled} disabled={saving === m.mailboxId} onChange={(enabled) => save.mutate({ mailboxes: [{ mailboxId: m.mailboxId, enabled }] })} />
            ))}
          </fieldset>
          <div className="mt-1">
          <Switch label={t("settings.push.hide")} hint={t("settings.push.hideHint")} checked={settings.data.hideContent} disabled={saving === "hide"} onChange={(hideContent) => save.mutate({ hideContent })} />
          </div>
          <button type="button" disabled={test.isPending} className={secondary} onClick={() => test.mutate()}>
            {t("settings.push.test")}
          </button>
        </>
      )}

      {/* Always in the page, filled later: screen readers announce a change of a live region, not a new one. */}
      <p role="status" className="text-muted empty:hidden">
        {message && !message.error ? message.text : ""}
      </p>
      <p role="alert" className="text-danger empty:hidden">
        {message?.error ? message.text : ""}
      </p>

      {targets.data && (publicKey || targets.data.length > 0) && (
        <div className="flex flex-col gap-1 border-t border-line pt-3">
          <h4 className="font-semibold">{t("settings.push.devices")}</h4>
          {targets.data.length === 0 ? (
            <p className="text-muted">{t("settings.push.noDevices")}</p>
          ) : (
            <ul aria-label={t("settings.push.devices")} className="flex flex-col divide-y divide-line">
              {targets.data.map((d) => {
                const name = d.label || t("settings.push.unnamed");
                const notes = [d.id === here ? t("settings.push.thisDevice") : null, t("settings.push.added", { date: date(d.createdAt) }), d.stale ? t("settings.push.stale") : d.failing ? t("settings.push.failing") : null].filter(Boolean);
                return (
                  <li key={d.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{name}</span>
                      <span className="block text-sm text-muted">{notes.join(" · ")}</span>
                    </span>
                    <button type="button" disabled={remove.isPending} aria-label={t("settings.push.removeLabel", { name })} className={`${button} shrink-0 px-3 text-danger underline underline-offset-4 hover:bg-hover`} onClick={() => remove.mutate(d)}>
                      {t("settings.push.remove")}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </SettingsSection>
  );
}
