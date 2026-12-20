"use client";
import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { aiErrorKey, endpointFields, endpointInput, missingKey, offeredModes, PRIVACY_URL, readyModes, usagePercent, type AiMode, type AiProvider, type EndpointFields } from "../_lib/ai-settings";
import type { AiSettings, AiSettingsInput } from "../_lib/api/types";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { Switch } from "./NotificationsSection";
import { SettingsSection } from "./SettingsDialog";
import { Tooltip } from "./Tooltip";

const button = "min-h-11 rounded-control font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:opacity-60 md:min-h-10";
const primary = `${button} bg-ink px-4 text-inverse hover:opacity-90`;
const secondary = `${button} border border-line px-4 hover:bg-hover`;
const link = `${button} inline-flex items-center px-3 underline underline-offset-4 hover:bg-hover`;
const field = "min-h-11 rounded-control border border-line bg-surface px-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink md:min-h-10";
const radio = "mt-0.5 size-5 shrink-0 appearance-none rounded-full border-2 border-muted checked:border-ink checked:bg-ink checked:shadow-[inset_0_0_0_3px_var(--color-surface)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";

/**
 * Settings → AI pomočnik (TASK-027, ADR-014, ADR-059, ADR-060). Stores the user's choice only; no AI feature yet.
 * Privacy: the key lives in the input until the request is sent, then the input is cleared. It is sent in the body of
 * `PUT /ai/settings` only, never kept in query/mutation state, storage or the URL, and the api never returns it.
 * Copy is neutral: the provider is named only in own-key mode (field and saved label), never for the managed plan.
 * TASK-073: own key with Anthropic or an OpenAI-compatible endpoint (base URL and model names, empty = defaults).
 */
export function AiSection() {
  const { t, locale } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["ai", "settings"], queryFn: () => api.aiSettings() });
  const s = query.data;
  const [picked, setPicked] = useState<AiMode | null>(null); // a mode chosen before it can be saved (own key without a key)
  const [wantOn, setWantOn] = useState(false); // the switch was turned on but no mode is ready yet
  const [editing, setEditing] = useState(false); // the key field is open over a stored key (Zamenjaj)
  const [key, setKey] = useState("");
  const [provider, setProvider] = useState<AiProvider | null>(null); // chosen in the key form; null = the stored one
  const [fields, setFields] = useState<EndpointFields | null>(null); // endpoint form values; null = the stored ones
  const [editingEndpoint, setEditingEndpoint] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const keyId = useId();
  const keyHintId = useId();
  const endpointId = useId();
  const fmt = new Intl.NumberFormat(locale);

  /** One write. The key, if any, is in `input` only for this call; nothing keeps it afterwards (no mutation cache). */
  const write = async (input: AiSettingsInput, ok?: string): Promise<boolean> => {
    setBusy(true);
    setMessage(null);
    try {
      const next = await api.updateAiSettings(input);
      queryClient.setQueryData<AiSettings>(["ai", "settings"], next);
      if (ok) setMessage({ text: ok, error: false });
      return true;
    } catch (e) {
      setMessage({ text: t(aiErrorKey(e)), error: true });
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (query.isError) {
    return (
      <SettingsSection title={t("settings.ai")} anchor="ai">
        <p role="alert" className="text-danger">{t("settings.ai.loadError")}</p>
      </SettingsSection>
    );
  }
  if (!s) return <SettingsSection title={t("settings.ai")} anchor="ai">{null}</SettingsSection>;

  const on = s.mode !== "off";
  const shown = on || wantOn;
  const modes = offeredModes(s);
  const mode: AiMode | null = picked ?? (s.mode !== "off" ? s.mode : modes.length === 1 ? modes[0]! : null);
  const ownKey = s.key?.source === "user";
  const showKeyField = shown && mode === "byok" && (!s.key || editing);
  const keyProvider: AiProvider = provider ?? s.provider;
  const f = fields ?? endpointFields(s);
  const setField = (name: keyof EndpointFields, value: string) => setFields({ ...f, [name]: value });
  const showEndpoint = shown && mode === "byok" && ownKey && s.provider === "openai" && !editing;
  const missing = shown ? missingKey(s, picked) : null;

  const turn = async (v: boolean) => {
    if (!v) {
      setWantOn(false);
      setPicked(null);
      setEditing(false);
      setEditingEndpoint(false);
      setKey("");
      setProvider(null);
      setFields(null);
      if (on) await write({ mode: "off" });
      return;
    }
    const ready = readyModes(s);
    if (ready.length === 1) await write({ mode: ready[0]! });
    else setWantOn(true); // nothing ready, or a choice to make: explain below
  };

  const choose = async (m: AiMode) => {
    setPicked(m);
    setEditing(false);
    setMessage(null);
    if ((m === "managed" || s.key) && (await write({ mode: m }))) setPicked(null);
  };

  const saveKey = async () => {
    const apiKey = key.trim();
    if (!apiKey) return;
    // Key and mode in one request: the api checks the key first and stores nothing when it is invalid.
    const endpoint = keyProvider === "openai" ? endpointInput(f) : {};
    const saved = await write({ apiKey, mode: "byok", provider: keyProvider, ...endpoint }, t("settings.ai.key.valid"));
    if (saved) {
      setKey(""); // never kept after a successful save
      setEditing(false);
      setWantOn(false);
      setPicked(null);
      setProvider(null);
      setFields(null);
    }
  };

  const saveEndpoint = async () => {
    if (await write(endpointInput(f), t("settings.ai.endpoint.saved"))) {
      setEditingEndpoint(false);
      setFields(null);
    }
  };

  const test = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await api.testAiKey();
      setMessage({ text: t("settings.ai.test.ok"), error: false });
    } catch (e) {
      setMessage({ text: t(aiErrorKey(e)), error: true });
    } finally {
      setBusy(false);
    }
  };

  const used = s.usage.managedTokens;
  const quota = s.usage.managedQuota;
  const percent = usagePercent(used, quota);
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(s.usage.periodEnd));


  const endpointInputs = (
    <div className="flex flex-col gap-2">
      <label htmlFor={`${endpointId}-url`} className="font-semibold">
        {t("settings.ai.endpoint.baseUrl")}
      </label>
      <input id={`${endpointId}-url`} type="url" inputMode="url" value={f.baseUrl} placeholder={s.openaiDefaults.baseUrl} onChange={(e) => setField("baseUrl", e.target.value)} autoComplete="off" spellCheck={false} aria-describedby={`${endpointId}-url-hint`} className={field} />
      <p id={`${endpointId}-url-hint`} className="text-sm text-muted">{t("settings.ai.endpoint.baseUrlHint")}</p>
      <label htmlFor={`${endpointId}-fast`} className="font-semibold">
        {t("settings.ai.endpoint.modelFast")}
      </label>
      <input id={`${endpointId}-fast`} type="text" value={f.modelFast} placeholder={s.openaiDefaults.modelFast} onChange={(e) => setField("modelFast", e.target.value)} autoComplete="off" spellCheck={false} aria-describedby={`${endpointId}-model-hint`} className={field} />
      <label htmlFor={`${endpointId}-smart`} className="font-semibold">
        {t("settings.ai.endpoint.modelSmart")}
      </label>
      <input id={`${endpointId}-smart`} type="text" value={f.modelSmart} placeholder={s.openaiDefaults.modelSmart} onChange={(e) => setField("modelSmart", e.target.value)} autoComplete="off" spellCheck={false} aria-describedby={`${endpointId}-model-hint`} className={field} />
      <p id={`${endpointId}-model-hint`} className="text-sm text-muted">{t("settings.ai.endpoint.modelHint")}</p>
    </div>
  );

  return (
    <SettingsSection title={t("settings.ai")} anchor="ai">
      <Switch label={t("settings.ai.switch")} checked={shown} disabled={busy} onChange={(v) => void turn(v)} />
      <p className="text-sm text-muted">
        {t("settings.ai.hint")}{" "}
        <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4 hover:text-ink">
          {t("settings.ai.privacy")}
        </a>
      </p>

      {shown && modes.length > 1 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 font-semibold">{t("settings.ai.mode")}</legend>
          {modes.map((m) => (
            <label key={m} className="flex min-h-11 cursor-pointer items-start gap-3 py-1 md:min-h-9">
              <input type="radio" name="ai-mode" checked={mode === m} disabled={busy} onChange={() => void choose(m)} className={radio} />
              <span className="min-w-0">
                <span className="block">{t(m === "managed" ? "settings.ai.mode.managed" : "settings.ai.mode.byok")}</span>
                <span className="block text-sm text-muted">{t(m === "managed" ? "settings.ai.mode.managedHint" : "settings.ai.mode.byokHint")}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}

      {shown && mode === "managed" && s.managedAllowed && quota !== null && (
        <div className="mt-2 flex flex-col gap-1 border-t border-line pt-3">
          <Tooltip label={t("settings.ai.usage.tip")}>
            <div
              role="progressbar"
              tabIndex={0}
              aria-label={t("settings.ai.usage")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              aria-valuetext={t("settings.ai.usage.percent", { percent })}
              className="h-2 w-full overflow-hidden rounded-full border border-muted bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
            >
              <div data-testid="ai-usage-fill" className={`h-full rounded-full ${percent >= 100 ? "bg-danger" : "bg-ink"}`} style={{ width: `${percent}%` }} />
            </div>
          </Tooltip>
          <p>{t("settings.ai.usage.percent", { percent })}</p>
          <p className="text-sm text-muted">
            {t("settings.ai.usage.numbers", { used: fmt.format(used), quota: fmt.format(quota) })} · {t("settings.ai.usage.resets", { date })}
          </p>
          {percent >= 100 && <p className="text-danger">{t("settings.ai.err.quota")}</p>}
        </div>
      )}

      {shown && mode === "byok" && s.key && (
        <div className="flex flex-col gap-2">
          <p>
            <span data-testid="ai-key-label" className="font-semibold">{s.key.label}</span>
            {!ownKey && <span className="text-muted"> · {t("settings.ai.key.tenant")}</span>}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Tooltip label={t("settings.ai.test.tip")}>
              <button type="button" disabled={busy} className={secondary} onClick={() => void test()}>
                {t("settings.ai.test")}
              </button>
            </Tooltip>
            {ownKey && !editing && (
              <>
                <button type="button" disabled={busy} className={secondary} onClick={() => { setEditing(true); setEditingEndpoint(false); setFields(null); setMessage(null); }}>
                  {t("settings.ai.key.replace")}
                </button>
                <button type="button" disabled={busy} className={`${link} text-danger`} onClick={() => void write({ removeKey: true }, t("settings.ai.key.removed"))}>
                  {t("settings.ai.key.remove")}
                </button>
              </>
            )}
          </div>
          {s.usage.byokTokens > 0 && <p className="text-sm text-muted">{t("settings.ai.usage.byok", { used: fmt.format(s.usage.byokTokens) })}</p>}
        </div>
      )}

      {showEndpoint && (
        <div className="flex flex-col gap-2">
          <p className="text-sm text-muted" data-testid="ai-endpoint-models">
            {t("settings.ai.endpoint.summary", { fast: s.endpoint?.modelFast ?? s.openaiDefaults.modelFast, smart: s.endpoint?.modelSmart ?? s.openaiDefaults.modelSmart })}
          </p>
          {!editingEndpoint ? (
            <div>
              <button type="button" disabled={busy} className={secondary} onClick={() => { setEditingEndpoint(true); setFields(null); setMessage(null); }}>
                {t("settings.ai.endpoint.edit")}
              </button>
            </div>
          ) : (
            <form
              aria-label={t("settings.ai.endpoint")}
              className="flex flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void saveEndpoint();
              }}
            >
              {endpointInputs}
              <div className="flex flex-wrap gap-2">
                <button type="submit" disabled={busy} className={primary}>
                  {t("settings.ai.endpoint.save")}
                </button>
                <button type="button" disabled={busy} className={secondary} onClick={() => { setEditingEndpoint(false); setFields(null); setMessage(null); }}>
                  {t("settings.ai.key.cancel")}
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {showKeyField && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void saveKey();
          }}
        >
          <fieldset className="flex flex-col gap-1">
            <legend className="mb-1 font-semibold">{t("settings.ai.provider")}</legend>
            {(["anthropic", "openai"] as const).map((pv) => (
              <label key={pv} className="flex min-h-11 cursor-pointer items-start gap-3 py-1 md:min-h-9">
                <input type="radio" name="ai-provider" checked={keyProvider === pv} disabled={busy} onChange={() => setProvider(pv)} className={radio} />
                <span className="min-w-0">
                  <span className="block">{t(pv === "openai" ? "settings.ai.provider.openai" : "settings.ai.provider.anthropic")}</span>
                  <span className="block text-sm text-muted">{t(pv === "openai" ? "settings.ai.provider.openaiHint" : "settings.ai.provider.anthropicHint")}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {keyProvider === "openai" && endpointInputs}
          <label htmlFor={keyId} className="font-semibold">
            {t(keyProvider === "openai" ? "settings.ai.key.openai" : "settings.ai.key")}
          </label>
          <input
            id={keyId}
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            aria-describedby={keyHintId}
            className={field}
          />
          <p id={keyHintId} className="text-sm text-muted empty:hidden">{missing ? "" : t("settings.ai.key.hint")}</p>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy || !key.trim()} className={primary}>
              {t("settings.ai.key.save")}
            </button>
            {editing && (
              <button type="button" disabled={busy} className={secondary} onClick={() => { setEditing(false); setKey(""); setProvider(null); setFields(null); setMessage(null); }}>
                {t("settings.ai.key.cancel")}
              </button>
            )}
          </div>
        </form>
      )}

      {missing && !message?.error && <p className="text-muted">{t(missing)}</p>}
      {/* Always in the page, filled later: screen readers announce a change of a live region, not a new one. */}
      <p role="status" className="text-muted empty:hidden">{message && !message.error ? message.text : ""}</p>
      <p role="alert" className="text-danger empty:hidden">{message?.error ? message.text : ""}</p>
    </SettingsSection>
  );
}
