"use client";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import { ApiError, type Mailbox, type SignatureMode, type SignaturePreview } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { useToast } from "../_lib/toast";
import { waitUnit } from "../_lib/send";
import { senderNameInput, SENDER_NAME_MAX } from "../_lib/sender-name";
import { addMailboxInput, isServerError, MAIL_PROVIDERS, mailboxOutcome, manualDefaults, providerSettings, tlsForPort, type MailboxField, type MailboxOutcome, type MailProvider, type ManualFields } from "../_lib/add-mailbox";
import { useMailboxes } from "../_lib/use-mailboxes";
import { signatureBytes, SIGNATURE_MAX_BYTES } from "../_lib/signature";
import { SignatureHtmlField } from "./SignatureHtmlField";
import { Icon } from "./Icon";
import { Tooltip } from "./Tooltip";
import { MailboxMarker } from "./MailboxMarker";
import { SignatureEditor } from "./SignatureEditor";
import { Switch } from "./NotificationsSection";

/**
 * Which mailbox dialog is open: adding one, a new password for a mailbox the server refused (TASK-033-2), its sender
 * name (TASK-037), making it the primary address (TASK-036), or its signature (TASK-041).
 */
type Open =
  | { kind: "add" }
  | { kind: "password"; mailbox: Pick<Mailbox, "id" | "address"> }
  | { kind: "name"; mailbox: Pick<Mailbox, "id" | "address" | "displayName"> }
  | { kind: "primary"; mailbox: Pick<Mailbox, "id" | "address"> }
  | { kind: "signature"; mailbox: Pick<Mailbox, "id" | "address"> }
  | null;
const TITLE = { add: "mailbox.add.title", password: "mailbox.password.title", name: "mailbox.name.title", primary: "mailbox.primary.title", signature: "signature.title" } as const;
export const useMailboxDialog = create<{ open: Open; show(open: Open): void }>((set) => ({ open: null, show: (open) => set({ open }) }));

type ErrorOutcome = Extract<MailboxOutcome, { kind: "error" }>;

/**
 * Everything that shows a new or resumed mailbox: the switcher, identities (From), counts and lists. The answer goes
 * into the mailbox list first, so its `syncing` state is seen even when the first sync ends before the refetch
 * (MailShell then refetches the lists when it turns `ok`).
 */
function refreshAfterMailboxChange(queryClient: QueryClient, mailbox?: Mailbox) {
  if (mailbox)
    queryClient.setQueryData<Mailbox[]>(["mailboxes"], (list) => (list ? [...list.filter((m) => m.id !== mailbox.id), mailbox] : list));
  for (const key of ["mailboxes", "identities", "views", "folders", "threads"]) void queryClient.invalidateQueries({ queryKey: [key] });
}

const field =
  "mt-1 min-h-11 w-full rounded-control border border-field bg-surface px-3 py-2 font-normal text-ink focus:outline-2 focus:outline-offset-1 focus:outline-ink aria-[invalid=true]:border-danger";
const primary = "min-h-11 rounded-control bg-ink px-5 font-semibold text-inverse hover:opacity-90 disabled:opacity-60";
const secondary = "min-h-11 rounded-control px-4 font-semibold underline underline-offset-4 disabled:opacity-60";

function useErrorText() {
  const { t, tn } = useT();
  return (o: ErrorOutcome) => {
    if (o.key !== "mailbox.error.rate") return t(o.key);
    if (o.retryAfter == null) return t("mailbox.error.rateLater");
    const w = waitUnit(o.retryAfter);
    return t("mailbox.error.rate", { wait: tn(w.unit === "minutes" ? "send.wait.minutes" : "send.wait.hours", w.count) });
  };
}

/** Moves focus to the field an error is about, after the render that shows it (a hidden field cannot take focus). */
function useFocusError(form: React.RefObject<HTMLElement | null>, error: ErrorOutcome | null) {
  useEffect(() => {
    if (error?.field) form.current?.querySelector<HTMLElement>(`[name="${error.field}"]`)?.focus();
  }, [form, error]);
}

/** Label, control, then the field's message and hint as its description (never part of its name). */
function Labelled({ label, error, errorId, errorText, hint, children }: { label: string; error: boolean; errorId: string; errorText: string | null; hint?: string | undefined; children: (ids: { id: string; describedBy: string | undefined }) => ReactNode }) {
  const id = useId();
  const hintId = useId();
  const describedBy = [error && errorText ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div>
      <label htmlFor={id} className="block font-semibold">
        {label}
      </label>
      {children({ id, describedBy })}
      {error && errorText && (
        <p id={errorId} role="alert" className="mt-1 text-danger">
          {errorText}
        </p>
      )}
      {hint && (
        <p id={hintId} className="mt-1 text-sm text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}

type FieldProps = { label: string; hint?: string; error: boolean; errorId: string; errorText: string | null } & React.InputHTMLAttributes<HTMLInputElement>;
function Field({ label, hint, error, errorId, errorText, ...input }: FieldProps) {
  return (
    <Labelled label={label} hint={hint} error={error} errorId={errorId} errorText={errorText}>
      {({ id, describedBy }) => <input {...input} id={id} aria-invalid={error || undefined} aria-describedby={describedBy} className={field} />}
    </Labelled>
  );
}

function Select<T extends string | number>({ label, name, value, options, onChange, error = false, errorId, errorText = null }: { label: string; name: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; error?: boolean; errorId: string; errorText?: string | null }) {
  return (
    <Labelled label={label} error={error} errorId={errorId} errorText={errorText}>
      {({ id, describedBy }) => (
        <div className="relative">
          <select
            id={id}
            name={name}
            value={String(value)}
            aria-invalid={error || undefined}
            aria-describedby={describedBy}
            onChange={(e) => onChange(options.find((o) => String(o.value) === e.target.value)!.value)}
            className={`${field} appearance-none pr-10`}
          >
            {options.map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {o.label}
              </option>
            ))}
          </select>
          {/* The app's own line chevron instead of the browser's. */}
          <span aria-hidden className="pointer-events-none absolute top-1/2 right-3 mt-0.5 -translate-y-1/2 text-ink">
            <Icon name="chevron" size={18} />
          </span>
        </div>
      )}
    </Labelled>
  );
}

function PasswordInput({ label, hint, error, errorId, errorText, autoFocus }: { label: string; hint?: string; error: boolean; errorId: string; errorText: string | null; autoFocus?: boolean }) {
  const { t } = useT();
  const [shown, setShown] = useState(false);
  return (
    <Labelled label={label} hint={hint} error={error} errorId={errorId} errorText={errorText}>
      {({ id, describedBy }) => (
        <div className="relative">
          {/* new-password: the browser must not fill in the DT Mail sign-in password for another mailbox. */}
          <input
            id={id}
            name="password"
            type={shown ? "text" : "password"}
            autoComplete="new-password"
            required
            maxLength={1024}
            data-autofocus={autoFocus || undefined}
            aria-invalid={error || undefined}
            aria-describedby={describedBy}
            className={`${field} pr-20`}
          />
          <button type="button" aria-controls={id} onClick={() => setShown((v) => !v)} className="absolute inset-y-0 right-0 mt-1 min-w-16 px-3 font-semibold underline underline-offset-4">
            {shown ? t("auth.hidePassword") : t("auth.showPassword")}
          </button>
        </div>
      )}
    </Labelled>
  );
}

/** One server block (IMAP or SMTP) of the server step. */
function ServerFields({ side, m, set, errorField, errorId, errorText }: { side: "imap" | "smtp"; m: ManualFields; set: (p: Partial<ManualFields>) => void; errorField: MailboxField | undefined; errorId: string; errorText: string | null }) {
  const { t } = useT();
  const host = side === "imap" ? "imapHost" : "smtpHost";
  const portField = side === "imap" ? "imapPort" : "smtpPort";
  const ports = side === "imap" ? ([993, 143] as const) : ([465, 587, 25] as const);
  const port = side === "imap" ? m.imapPort : m.smtpPort;
  const tls = side === "imap" ? m.imapTls : m.smtpTls;
  return (
    <fieldset className="flex flex-col gap-3 border-t border-line pt-6">
      {/* A level above the field labels, still Source Sans (the step title is the one serif heading). */}
      <legend className="float-left mb-1 w-full text-[17px] font-bold">{t(side === "imap" ? "mailbox.add.imap" : "mailbox.add.smtp")}</legend>
      <Field
        label={t("mailbox.add.host")}
        name={host}
        value={m[host]}
        onChange={(e) => set({ [host]: e.target.value })}
        required
        maxLength={253}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errorField === host}
        errorId={errorId}
        errorText={errorText}
      />
      <div className="grid grid-cols-2 gap-3">
        <Select
          label={t("mailbox.add.port")}
          name={portField}
          value={port as number}
          options={ports.map((p) => ({ value: p as number, label: String(p) }))}
          onChange={(p) => set(side === "imap" ? { imapPort: p as 993 | 143, imapTls: tlsForPort(p) } : { smtpPort: p as 465 | 587 | 25, smtpTls: tlsForPort(p) })}
          error={errorField === portField}
          errorId={errorId}
          errorText={errorText}
        />
        <Select
          label={t("mailbox.add.security")}
          name={`${side}Tls`}
          value={tls}
          options={[
            { value: "tls" as const, label: t("mailbox.add.tls") },
            { value: "starttls" as const, label: t("mailbox.add.starttls") },
          ]}
          onChange={(v) => set(side === "imap" ? { imapTls: v } : { smtpTls: v })}
          errorId={errorId}
        />
      </div>
    </fieldset>
  );
}

/** Messages without a field (limits, servers, network); in the DOM only while there is one. */
function ErrorLine({ id, text }: { id: string; text: string | null }) {
  return text ? (
    <p id={id} role="alert" className="text-danger">
      {text}
    </p>
  ) : null;
}

async function sha256(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** False once the form is gone (dialog closed): a late answer must not close or change a dialog opened since. */
function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

function AddForm({ close, setBusy, busy }: { close: () => void; setBusy: (b: boolean) => void; busy: boolean }) {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast((s) => s.show);
  const errorText = useErrorText();
  const errorId = useId();
  const alive = useAlive();
  const [email, setEmail] = useState("");
  // Who hosts the mailbox (TASK-077): the default server unless the user picks another provider.
  const [provider, setProvider] = useState<MailProvider>("default");
  // The server step's values outlive "Nazaj", so going back and forth keeps what was typed; they are filled again
  // only when the provider or the address's domain changed since (`serversFor`).
  const [servers, setServers] = useState<ManualFields | null>(null);
  const serversFor = useRef("");
  const [step, setStep] = useState<"credentials" | "servers">("credentials");
  const [error, setError] = useState<ErrorOutcome | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // The password stays in the form element, never in React state; it is read at submit time.
  const form = useRef<HTMLFormElement>(null);
  // One Idempotency-Key per request body (kept as a digest, never the password): a retry after a lost answer is
  // replayed by the api, not added twice; a changed body gets a new key.
  const lastKey = useRef<{ digest: string; key: string } | null>(null);
  useFocusError(form, error);
  useEffect(() => {
    if (step === "servers") heading.current?.focus();
  }, [step]);

  /** The settings the server step shows (and a named provider sends): kept, or filled for this provider and domain. */
  function settingsFor(p: MailProvider): ManualFields {
    const key = `${p}|${email.split("@")[1]?.trim().toLowerCase() ?? ""}`;
    if (servers && serversFor.current === key) return servers;
    const filled = providerSettings(p, email) ?? manualDefaults(email);
    serversFor.current = key;
    setServers(filled);
    return filled;
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password") ?? "");
    // Another provider: the settings are typed on the server step before anything is sent.
    if (step === "credentials" && provider === "other") {
      settingsFor("other");
      setError(null);
      setStep("servers");
      return;
    }
    const manual = step === "servers" ? servers : provider === "domenca" ? settingsFor("domenca") : null;
    const input = addMailboxInput(email, password, manual);
    setBusy(true);
    setError(null);
    try {
      const digest = await sha256(JSON.stringify(input));
      if (lastKey.current?.digest !== digest) lastKey.current = { digest, key: crypto.randomUUID() };
      const added = await api.addMailbox(input, lastKey.current.key);
      if (!alive.current) return;
      refreshAfterMailboxChange(queryClient, added);
      toast({ message: t("mailbox.add.done", { address: added.address }) });
      close();
    } catch (err) {
      if (!alive.current) return;
      // Already added (maybe by a request whose answer was lost): the switcher should show it.
      if (err instanceof ApiError && err.status === 409) void queryClient.invalidateQueries({ queryKey: ["mailboxes"] });
      const outcome = mailboxOutcome(err, "add");
      if (outcome.kind === "manual") {
        settingsFor(provider);
        setStep("servers");
      } else {
        // An address error is fixed on the first step, where the address is; a named provider's settings that did not
        // work are shown on the server step, where they can be fixed.
        if (outcome.field === "email") setStep("credentials");
        else if (provider !== "default" && isServerError(outcome)) setStep("servers");
        setError(outcome);
      }
    } finally {
      if (alive.current) setBusy(false);
    }
  }

  const onServers = step === "servers" && servers;
  const domain = email.split("@")[1]?.trim() || email;
  const message = error ? errorText(error) : null;
  const onField = message && error?.field ? message : null;
  return (
    <form ref={form} method="post" onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-1 flex-col" aria-busy={busy}>
      <Frame
        title={onServers ? t("mailbox.add.manualTitle") : t("mailbox.add.title")}
        titleRef={heading}
        close={close}
        busy={busy}
        actions={
          <>
            {onServers ? (
              <button type="button" disabled={busy} onClick={() => (setStep("credentials"), setError(null))} className={secondary}>
                {t("mailbox.add.back")}
              </button>
            ) : (
              <button type="button" disabled={busy} onClick={close} className={secondary}>
                {t("mailbox.add.cancel")}
              </button>
            )}
            <button type="submit" disabled={busy} className={primary}>
              {busy ? t("mailbox.add.checking") : !onServers && provider === "other" ? t("mailbox.add.next") : t("mailbox.add.submit")}
            </button>
          </>
        }
      >
        {/* The address stays in the form on the server step (hidden), so going back keeps it. */}
        <div className={onServers ? "hidden" : "flex flex-col gap-4"}>
          <p className="text-muted">{t("mailbox.add.intro")}</p>
          <Field
            label={t("mailbox.add.email")}
            name="email"
            type="email"
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            maxLength={254}
            data-autofocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            error={error?.field === "email"}
            errorId={errorId}
            errorText={onField}
          />
        </div>
        {onServers && (
          <p className="text-muted">
            {provider === "domenca"
              ? t("mailbox.add.providerIntro", { provider: t("mailbox.provider.domenca") })
              : provider === "other"
                ? t("mailbox.add.otherIntro", { domain })
                : t("mailbox.add.manualIntro", { domain })}
          </p>
        )}
        {/* One password field for both steps; on the server step it shows only when the server refused it. */}
        <div className={onServers && error?.field !== "password" ? "hidden" : ""}>
          <PasswordInput label={t("mailbox.add.password")} hint={t("mailbox.add.passwordHint")} error={error?.field === "password"} errorId={errorId} errorText={onField} />
        </div>
        {/* Who hosts the mailbox (TASK-077): last, so the usual case (the default) reads as address + password. */}
        {!onServers && (
          <Select
            label={t("mailbox.add.provider")}
            name="provider"
            value={provider}
            options={MAIL_PROVIDERS.map((p) => ({ value: p, label: t(`mailbox.provider.${p}`) }))}
            onChange={(p) => (setProvider(p), setError(null))}
            errorId={errorId}
          />
        )}
        {onServers && (
          <>
            <ServerFields side="imap" m={servers} set={(p) => setServers({ ...servers, ...p })} errorField={error?.field} errorId={errorId} errorText={onField} />
            <ServerFields side="smtp" m={servers} set={(p) => setServers({ ...servers, ...p })} errorField={error?.field} errorId={errorId} errorText={onField} />
            <div className="border-t border-line pt-4">
              <Field
                label={t("mailbox.add.username")}
                hint={t("mailbox.add.usernameHint")}
                name="username"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={254}
                value={servers.username}
                onChange={(e) => setServers({ ...servers, username: e.target.value })}
                error={error?.field === "username"}
                errorId={errorId}
                errorText={onField}
              />
            </div>
          </>
        )}
        <ErrorLine id={`${errorId}-form`} text={onField ? null : message} />
      </Frame>
    </form>
  );
}

function PasswordForm({ mailbox, close, setBusy, busy }: { mailbox: Pick<Mailbox, "id" | "address">; close: () => void; setBusy: (b: boolean) => void; busy: boolean }) {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast((s) => s.show);
  const errorText = useErrorText();
  const errorId = useId();
  const alive = useAlive();
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<ErrorOutcome | null>(null);
  const { byId } = useMailboxes();
  useFocusError(form, error);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password") ?? "");
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateMailbox(mailbox.id, { password });
      if (!alive.current) return;
      refreshAfterMailboxChange(queryClient, updated);
      toast({ message: t("mailbox.password.done", { address: mailbox.address }) });
      close();
    } catch (err) {
      if (!alive.current) return;
      const outcome = mailboxOutcome(err, "password");
      setError(outcome.kind === "error" ? outcome : { kind: "error", key: "mailbox.error.otherPassword" });
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const message = error ? errorText(error) : null;
  return (
    <form ref={form} method="post" onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-1 flex-col" aria-busy={busy}>
      <Frame
        title={t("mailbox.password.title")}
        close={close}
        busy={busy}
        actions={
          <>
            <button type="button" disabled={busy} onClick={close} className={secondary}>
              {t("mailbox.add.cancel")}
            </button>
            <button type="submit" disabled={busy} className={primary}>
              {busy ? t("mailbox.add.checking") : t("mailbox.password.submit")}
            </button>
          </>
        }
      >
        <p className="flex items-center gap-2 font-semibold">
          <MailboxMarker marker={byId.get(mailbox.id)?.marker ?? 0} />
          {mailbox.address}
        </p>
        <p className="text-muted">{t("mailbox.password.intro")}</p>
        {/* Paused for 7 days: its cached mail was deleted (TASK-023-3); the new password brings it back. */}
        {byId.get(mailbox.id)?.cachePurged && <p className="text-muted">{t("mailbox.password.purged")}</p>}
        <PasswordInput label={t("mailbox.add.password")} hint={t("mailbox.add.passwordHint")} error={error?.field === "password"} errorId={errorId} errorText={error?.field === "password" ? message : null} autoFocus />
        <ErrorLine id={`${errorId}-form`} text={error?.field === "password" ? null : message} />
      </Frame>
    </form>
  );
}

/**
 * Makes a further mailbox the primary address (TASK-036): what changes, that the current primary still signs in, and the
 * mailbox's current password as confirmation (checked by the server like a sign-in). Success refetches the account
 * (footer), the mailbox list (group order) and identities (default sender).
 */
function PrimaryForm({ mailbox, close, setBusy, busy }: { mailbox: Pick<Mailbox, "id" | "address">; close: () => void; setBusy: (b: boolean) => void; busy: boolean }) {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast((s) => s.show);
  const errorText = useErrorText();
  const errorId = useId();
  const alive = useAlive();
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<ErrorOutcome | null>(null);
  const { byId, list } = useMailboxes();
  const current = list.find((m) => m.isPrimary);
  useFocusError(form, error);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password") ?? "");
    setBusy(true);
    setError(null);
    try {
      const updated = await api.makePrimary(mailbox.id, password);
      if (!alive.current) return;
      queryClient.setQueryData<Mailbox[]>(["mailboxes"], (list) => list?.map((m) => (m.id === updated.id ? updated : m.isPrimary ? { ...m, isPrimary: false } : m)));
      refreshAfterMailboxChange(queryClient);
      void queryClient.invalidateQueries({ queryKey: ["me"] });
      toast({ message: t("mailbox.primary.done", { address: mailbox.address }) });
      close();
    } catch (err) {
      if (!alive.current) return;
      const outcome = mailboxOutcome(err, "primary");
      setError(outcome.kind === "error" ? outcome : { kind: "error", key: "mailbox.primary.failed" });
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const message = error ? errorText(error) : null;
  return (
    <form ref={form} method="post" onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-1 flex-col" aria-busy={busy}>
      <Frame
        title={t("mailbox.primary.title")}
        close={close}
        busy={busy}
        actions={
          <>
            <button type="button" disabled={busy} onClick={close} className={secondary}>
              {t("mailbox.add.cancel")}
            </button>
            <button type="submit" disabled={busy} className={primary}>
              {busy ? t("mailbox.add.checking") : t("mailbox.primary.submit")}
            </button>
          </>
        }
      >
        <p className="flex items-center gap-2 font-semibold">
          <MailboxMarker marker={byId.get(mailbox.id)?.marker ?? 0} />
          <span className="min-w-0 break-all">{mailbox.address}</span>
        </p>
        <p className="text-muted">{t("mailbox.primary.intro", { address: mailbox.address })}</p>
        {current && <p className="text-muted">{t("mailbox.primary.keeps", { address: current.address })}</p>}
        <PasswordInput label={t("mailbox.add.password")} hint={t("mailbox.primary.password")} error={error?.field === "password"} errorId={errorId} errorText={error?.field === "password" ? message : null} autoFocus />
        <ErrorLine id={`${errorId}-form`} text={error?.field === "password" ? null : message} />
      </Frame>
    </form>
  );
}

/** The sender name recipients see next to the address (TASK-037): one field, saved with PATCH; empty clears it. */
function NameForm({ mailbox, close, setBusy, busy }: { mailbox: Pick<Mailbox, "id" | "address" | "displayName">; close: () => void; setBusy: (b: boolean) => void; busy: boolean }) {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast((s) => s.show);
  const errorId = useId();
  const alive = useAlive();
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<ErrorOutcome | null>(null);
  const { byId } = useMailboxes();
  useFocusError(form, error);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const input = senderNameInput(String(new FormData(e.currentTarget).get("displayName") ?? ""));
    if (input === "invalid") return setError({ kind: "error", key: "mailbox.name.invalid", field: "displayName" });
    setBusy(true);
    setError(null);
    try {
      const updated = await api.updateMailbox(mailbox.id, { displayName: input });
      if (!alive.current) return;
      refreshAfterMailboxChange(queryClient, updated);
      toast({ message: t(input ? "mailbox.name.done" : "mailbox.name.cleared", { address: mailbox.address }) });
      close();
    } catch (err) {
      if (!alive.current) return;
      const refused = err instanceof ApiError && err.status === 400 && err.details.some((d) => d.field === "displayName");
      setError(refused ? { kind: "error", key: "mailbox.name.invalid", field: "displayName" } : { kind: "error", key: err instanceof ApiError && err.status === 404 ? "mailbox.error.gone" : "mailbox.name.failed" });
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  const message = error ? t(error.key) : null;
  return (
    <form ref={form} method="post" onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-1 flex-col" aria-busy={busy}>
      <Frame
        title={t("mailbox.name.title")}
        close={close}
        busy={busy}
        actions={
          <>
            <button type="button" disabled={busy} onClick={close} className={secondary}>
              {t("mailbox.add.cancel")}
            </button>
            <button type="submit" disabled={busy} className={primary}>
              {busy ? t("mailbox.name.saving") : t("mailbox.name.submit")}
            </button>
          </>
        }
      >
        <p className="flex items-center gap-2 font-semibold">
          <MailboxMarker marker={byId.get(mailbox.id)?.marker ?? 0} />
          {mailbox.address}
        </p>
        <p className="text-muted">{t("mailbox.name.intro")}</p>
        <Field
          label={t("mailbox.name.label")}
          hint={t("mailbox.name.hint")}
          name="displayName"
          autoComplete="name"
          maxLength={SENDER_NAME_MAX}
          defaultValue={mailbox.displayName ?? ""}
          data-autofocus
          error={error?.field === "displayName"}
          errorId={errorId}
          errorText={error?.field === "displayName" ? message : null}
        />
        <ErrorLine id={`${errorId}-form`} text={error?.field === "displayName" ? null : message} />
      </Frame>
    </form>
  );
}

/**
 * The mailbox's signature (TASK-041): an editor with the composer's formatting, when it is used (new messages; replies
 * and forwards) and a preview of how it sits under a message. Saved with PUT; the api cleans it and answers the stored
 * version. Empty = no signature.
 */
function SignatureForm({ mailbox, close, setBusy, busy }: { mailbox: Pick<Mailbox, "id" | "address">; close: () => void; setBusy: (b: boolean) => void; busy: boolean }) {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast((s) => s.show);
  const errorId = useId();
  const labelId = useId();
  const alive = useAlive();
  const { byId } = useMailboxes();
  const stored = useQuery({ queryKey: ["signature", mailbox.id], queryFn: () => api.signature(mailbox.id), staleTime: 0, gcTime: 0 });
  const [html, setHtml] = useState<string | null>(null);
  // TASK-041b: the editor (simple) or HTML code; each keeps what was typed while the other is shown.
  const [mode, setMode] = useState<SignatureMode | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [preview, setPreview] = useState<SignaturePreview | null>(null);
  const [onNew, setOnNew] = useState<boolean | null>(null);
  const [onReply, setOnReply] = useState<boolean | null>(null);
  const [error, setError] = useState<"signature.tooLarge" | "signature.tooLargeHtml" | "signature.failed" | "mailbox.error.gone" | null>(null);
  const storedMode = stored.data?.mode ?? "simple";
  const currentMode = mode ?? storedMode;
  /** The simple editor's HTML: the stored simple signature, or what the editor made of HTML code it was switched from. */
  const current = html ?? (storedMode === "simple" ? (stored.data?.html ?? "") : "");
  /** HTML code: the stored HTML signature, or the simple signature to start from. */
  const currentCode = code ?? (storedMode === "html" ? (stored.data?.html ?? "") : current);
  // HTML code is measured as the api would store it (the preview); the code itself may be larger before cleaning.
  const tooLarge = currentMode === "html" ? !!preview && !!currentCode.trim() && preview.bytes > preview.maxBytes : signatureBytes(current) > SIGNATURE_MAX_BYTES;
  const tooLargeKey = currentMode === "html" ? "signature.tooLargeHtml" : "signature.tooLarge";

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!stored.data) return;
    if (tooLarge) return setError(tooLargeKey);
    setBusy(true);
    setError(null);
    try {
      const value = currentMode === "html" ? currentCode.trim() : current;
      const saved = await api.setSignature(mailbox.id, { html: value || null, mode: currentMode, onNew: onNew ?? stored.data.onNew, onReply: onReply ?? stored.data.onReply });
      if (!alive.current) return;
      // The composer reads signatures from the identities.
      void queryClient.invalidateQueries({ queryKey: ["identities"] });
      toast({ message: t(saved.html ? "signature.done" : "signature.cleared", { address: mailbox.address }) });
      close();
    } catch (err) {
      if (!alive.current) return;
      const large = err instanceof ApiError && err.status === 400 && err.details.some((d) => d.issue === "too_large");
      setError(large ? tooLargeKey : err instanceof ApiError && err.status === 404 ? "mailbox.error.gone" : "signature.failed");
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <form method="post" onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-1 flex-col" aria-busy={busy || stored.isPending}>
      <Frame
        title={t("signature.title")}
        close={close}
        busy={busy}
        actions={
          <>
            <button type="button" disabled={busy} onClick={close} className={secondary}>
              {t("mailbox.add.cancel")}
            </button>
            <button type="submit" disabled={busy || !stored.data} className={primary}>
              {busy ? t("signature.saving") : t("signature.submit")}
            </button>
          </>
        }
      >
        <p className="flex items-center gap-2 font-semibold">
          <MailboxMarker marker={byId.get(mailbox.id)?.marker ?? 0} />
          {mailbox.address}
        </p>
        <p className="text-muted">{t("signature.intro")}</p>
        {stored.isError ? (
          <p role="alert" className="text-danger">
            {t("signature.loadFailed")}
          </p>
        ) : !stored.data ? (
          <p role="status" className="text-muted">
            {t("signature.loading")}
          </p>
        ) : (
          <>
            <fieldset className="grid gap-1">
              <legend className="mb-1 font-semibold">{t("signature.mode")}</legend>
              <div className="flex flex-wrap gap-2">
                {(["simple", "html"] as const).map((m) => (
                  <label key={m} className={`flex min-h-11 cursor-pointer items-center gap-2 rounded-control border px-3 ${currentMode === m ? "border-ink bg-hover font-semibold" : "border-field"}`}>
                    <input
                      type="radio"
                      name={`${labelId}-mode`}
                      value={m}
                      checked={currentMode === m}
                      disabled={busy}
                      onChange={() => {
                        setMode(m);
                        setError(null);
                      }}
                      className="size-4 accent-[var(--dt-color-ink)]"
                    />
                    {t(m === "simple" ? "signature.modeSimple" : "signature.modeHtml")}
                  </label>
                ))}
              </div>
            </fieldset>
            {currentMode === "html" ? (
              <SignatureHtmlField
                mailboxId={mailbox.id}
                value={currentCode}
                onChange={(next) => {
                  setCode(next);
                  if (error === "signature.tooLargeHtml") setError(null);
                }}
                onPreview={setPreview}
                invalid={error === "signature.tooLargeHtml" || tooLarge}
                describedBy={error ? errorId : undefined}
              />
            ) : (
            <div>
              <p id={labelId} className="mb-1 font-semibold">
                {t("signature.editor")}
              </p>
              <SignatureEditor
                initialHtml={html ?? (code !== null ? code : (stored.data.html ?? ""))}
                labelledBy={labelId}
                describedBy={error ? errorId : `${errorId}-hint`}
                invalid={error === "signature.tooLarge" || tooLarge}
                onChange={(next) => {
                  setHtml(next);
                  if (error === "signature.tooLarge") setError(null);
                }}
              />
              <p id={`${errorId}-hint`} className="mt-1 text-sm text-muted">
                {t("signature.empty")}
              </p>
            </div>
            )}
            <div className="grid">
              <Switch label={t("signature.onNew")} checked={onNew ?? stored.data.onNew} onChange={setOnNew} />
              <Switch label={t("signature.onReply")} checked={onReply ?? stored.data.onReply} onChange={setOnReply} />
            </div>
            {currentMode === "simple" && (
            <section aria-labelledby={`${labelId}-preview`} className="grid gap-1">
              <h3 id={`${labelId}-preview`} className="font-semibold">
                {t("signature.preview")}
              </h3>
              {/* The editor's own HTML (its schema only: no scripts, links and images checked), as the composer inserts it. */}
              <div data-signature-preview className="dt-editor rounded-control border border-line bg-paper px-3 py-2.5 font-read text-[16px] leading-[1.5]">
                <p className="text-muted">{t("signature.previewText")}</p>
                {current ? <div className="mt-[0.7em] [&>*+*]:mt-[0.7em]" dangerouslySetInnerHTML={{ __html: current }} /> : <p className="text-muted italic">{t("signature.previewNone")}</p>}
              </div>
            </section>
            )}
          </>
        )}
        <ErrorLine id={errorId} text={error ? t(error) : null} />
      </Frame>
    </form>
  );
}

/**
 * The dialog's frame: a top bar (close; on phones at the left, as on a sheet), the step's title (the one serif
 * heading), the body that scrolls, and the actions pinned at the bottom with a shadow while more of the body is below.
 */
function Frame({ title, titleRef, close, busy, actions, children }: { title: string; titleRef?: React.Ref<HTMLHeadingElement>; close: () => void; busy: boolean; actions: ReactNode; children: ReactNode }) {
  const { t } = useT();
  const body = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    const check = () => setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    el.addEventListener("scroll", check, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener("scroll", check);
    };
  });
  return (
    <>
      <header className="flex items-center gap-2 border-b border-line px-3 py-2 md:border-0 md:px-6 md:pt-5 md:pb-1">
        <Tooltip label={t("mailbox.add.close")} shortcut={["Esc"]}><button type="button" disabled={busy} onClick={close} aria-label={t("mailbox.add.close")} className="grid size-11 shrink-0 place-items-center rounded-control text-muted hover:bg-hover hover:text-ink disabled:opacity-60 md:order-last md:-mr-2 md:ml-auto md:size-10">
          <Icon name="close" size={20} />
        </button></Tooltip>
        <h2 ref={titleRef} tabIndex={-1} className="min-w-0 font-read text-[22px] leading-tight font-semibold outline-none md:text-2xl">
          {title}
        </h2>
      </header>
      <div ref={body} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pt-4 pb-5 md:px-6">
        {children}
        {/* Scroll cue in both themes: the body fades into the footer while more of it is below. */}
        <div aria-hidden className={`pointer-events-none sticky bottom-[-1.25rem] -mx-6 -mt-12 h-12 shrink-0 bg-gradient-to-t from-surface to-transparent transition-opacity ${more ? "opacity-100" : "opacity-0"}`} />
      </div>
      <div className={`flex justify-end gap-2 border-t border-line bg-surface px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6 ${more ? "shadow-[0_-12px_16px_-12px_rgb(0_0_0/0.28)] dark:shadow-[0_-12px_18px_-10px_rgb(0_0_0/0.9)]" : ""}`}>
        {actions}
      </div>
    </>
  );
}

/**
 * The add-mailbox and new-password dialogs, mounted once in the shell. A native modal `<dialog>`: the page behind is
 * inert, Escape closes it (not while a check runs) and focus returns to the button that opened it. Its name stays the
 * same across the steps; the visible title names the step.
 */
export function MailboxDialog() {
  const { t } = useT();
  const { open, show } = useMailboxDialog();
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      // The dialog would focus its first control (the close button); the first field is where typing starts.
      d.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    }
    if (!open && d.open) d.close();
    // A closed dialog never stays busy: an answer that arrives later is ignored by the form (useAlive).
    if (!open) setBusy(false);
  }, [open]);
  const close = () => show(null);
  return (
    <dialog
      ref={ref}
      aria-label={open ? t(TITLE[open.kind]) : undefined}
      onCancel={(e) => (busy ? e.preventDefault() : close())}
      onClose={() => open && close()}
      className="m-auto max-h-[min(760px,calc(100dvh-3rem))] w-[min(520px,calc(100vw-2rem))] flex-col overflow-hidden rounded-control border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-[rgb(30_28_23/0.45)] open:flex max-md:h-dvh max-md:max-h-none max-md:w-screen max-md:max-w-none max-md:rounded-none max-md:border-0 dark:backdrop:bg-black/60"
    >
      {open?.kind === "add" && <AddForm close={close} busy={busy} setBusy={setBusy} />}
      {open?.kind === "password" && <PasswordForm mailbox={open.mailbox} close={close} busy={busy} setBusy={setBusy} />}
      {open?.kind === "name" && <NameForm mailbox={open.mailbox} close={close} busy={busy} setBusy={setBusy} />}
      {open?.kind === "primary" && <PrimaryForm mailbox={open.mailbox} close={close} busy={busy} setBusy={setBusy} />}
      {open?.kind === "signature" && <SignatureForm mailbox={open.mailbox} close={close} busy={busy} setBusy={setBusy} />}
    </dialog>
  );
}
