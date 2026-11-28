"use client";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { create } from "zustand";
import type { MessageKey } from "@dt-mail/i18n";
import type { Mailbox } from "../_lib/api";
import { useApi } from "../_lib/api-context";
import { useT } from "../_lib/i18n";
import { useToast } from "../_lib/toast";
import { waitUnit } from "../_lib/send";
import { addMailboxInput, mailboxOutcome, manualDefaults, tlsForPort, type MailboxField, type MailboxOutcome, type ManualFields } from "../_lib/add-mailbox";

/** Which mailbox dialog is open: adding one, or a new password for a mailbox the server refused (TASK-033-2). */
type Open = { kind: "add" } | { kind: "password"; mailbox: Pick<Mailbox, "id" | "address"> } | null;
export const useMailboxDialog = create<{ open: Open; show(open: Open): void }>((set) => ({ open: null, show: (open) => set({ open }) }));

/** Everything that shows a new or resumed mailbox: the switcher, identities (From), counts and lists. */
function refreshAfterMailboxChange(queryClient: ReturnType<typeof useQueryClient>) {
  for (const key of ["mailboxes", "identities", "views", "folders", "threads"]) void queryClient.invalidateQueries({ queryKey: [key] });
}

const field =
  "mt-1 min-h-11 w-full rounded-control border border-field bg-surface px-3 py-2 font-normal text-ink focus:outline-2 focus:outline-offset-1 focus:outline-ink aria-[invalid=true]:border-danger";
const primary = "min-h-11 rounded-control bg-ink px-5 font-semibold text-inverse hover:opacity-90 disabled:opacity-60";
const secondary = "min-h-11 rounded-control px-4 font-semibold underline underline-offset-4 disabled:opacity-60";

function useErrorText() {
  const { t, tn } = useT();
  return (o: Extract<MailboxOutcome, { kind: "error" }>) => {
    if (o.key !== "mailbox.error.rate") return t(o.key);
    if (o.retryAfter == null) return t("mailbox.error.rateLater");
    const w = waitUnit(o.retryAfter);
    return t("mailbox.error.rate", { wait: tn(w.unit === "minutes" ? "send.wait.minutes" : "send.wait.hours", w.count) });
  };
}

/** A labelled input; the error (when it points at this field) is its description. */
/** The message under the field it is about (the dialog-level line then stays empty). */
function FieldError({ id, text }: { id: string; text: string | null }) {
  return text ? (
    <span id={id} role="alert" className="mt-1 block font-normal text-danger">
      {text}
    </span>
  ) : null;
}

function Field({ label, hint, error, errorId, errorText = null, ...input }: { label: string; hint?: string; error: boolean; errorId: string; errorText?: string | null } & React.InputHTMLAttributes<HTMLInputElement>) {
  const hintId = useId();
  const described = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ") || undefined;
  return (
    <label className="block font-semibold">
      {label}
      <input {...input} aria-invalid={error || undefined} aria-describedby={described} className={field} />
      {error && <FieldError id={errorId} text={errorText} />}
      {hint && (
        <span id={hintId} className="mt-1 block text-sm font-normal text-muted">
          {hint}
        </span>
      )}
    </label>
  );
}

function Select<T extends string | number>({ label, value, options, onChange, error, errorId, errorText = null }: { label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; error?: boolean; errorId: string; errorText?: string | null }) {
  return (
    <label className="block font-semibold">
      {label}
      <select
        value={String(value)}
        aria-invalid={error || undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => onChange(options.find((o) => String(o.value) === e.target.value)!.value)}
        className={field}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
      {error && <FieldError id={errorId} text={errorText} />}
    </label>
  );
}

function PasswordInput({ label, hint, error, errorId, errorText = null, autoFocus }: { label: string; hint?: string; error: boolean; errorId: string; errorText?: string | null; autoFocus?: boolean }) {
  const { t } = useT();
  const [shown, setShown] = useState(false);
  const id = useId();
  const hintId = useId();
  const described = [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div>
      <label htmlFor={id} className="block font-semibold">
        {label}
      </label>
      <div className="relative">
        <input
          id={id}
          name="password"
          type={shown ? "text" : "password"}
          autoComplete="off"
          required
          maxLength={1024}
          autoFocus={autoFocus}
          aria-invalid={error || undefined}
          aria-describedby={described}
          className={`${field} pr-20`}
        />
        <button type="button" aria-controls={id} onClick={() => setShown((v) => !v)} className="absolute inset-y-0 right-0 mt-1 min-w-16 px-3 font-semibold underline underline-offset-4">
          {shown ? t("auth.hidePassword") : t("auth.showPassword")}
        </button>
      </div>
      {error && <FieldError id={errorId} text={errorText} />}
      {hint && (
        <span id={hintId} className="mt-1 block text-sm text-muted">
          {hint}
        </span>
      )}
    </div>
  );
}

/** One server block (IMAP or SMTP) of the server step. */
function ServerFields({ side, m, set, errorField, errorId, errorText }: { side: "imap" | "smtp"; m: ManualFields; set: (p: Partial<ManualFields>) => void; errorField: MailboxField | undefined; errorId: string; errorText: string | null }) {
  const { t } = useT();
  const host = side === "imap" ? "imapHost" : "smtpHost";
  const ports = side === "imap" ? ([993, 143] as const) : ([465, 587, 25] as const);
  const port = side === "imap" ? m.imapPort : m.smtpPort;
  const tls = side === "imap" ? m.imapTls : m.smtpTls;
  return (
    <fieldset className="flex flex-col gap-3 border-t border-line pt-4">
      <legend className="float-left mb-1 w-full font-read text-lg font-semibold">{t(side === "imap" ? "mailbox.add.imap" : "mailbox.add.smtp")}</legend>
      <Field
        label={t("mailbox.add.host")}
        name={host}
        value={m[host]}
        onChange={(e) => set({ [host]: e.target.value })}
        required
        maxLength={253}
        autoCapitalize="none"
        spellCheck={false}
        error={errorField === host}
        errorId={errorId}
        errorText={errorText}
      />
      <div className="grid grid-cols-2 gap-3">
        <Select
          label={t("mailbox.add.port")}
          value={port as number}
          options={ports.map((p) => ({ value: p as number, label: String(p) }))}
          onChange={(p) => set(side === "imap" ? { imapPort: p as 993 | 143, imapTls: tlsForPort(p) } : { smtpPort: p as 465 | 587 | 25, smtpTls: tlsForPort(p) })}
          error={errorField === (side === "imap" ? "imapPort" : "smtpPort")}
          errorId={errorId}
          errorText={errorText}
        />
        <Select
          label={t("mailbox.add.security")}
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

function ErrorLine({ id, text }: { id: string; text: string | null }) {
  // Always in the DOM (empty when fine), so a new message is announced.
  return (
    <p id={id} role="alert" className="text-danger empty:-mt-4">
      {text}
    </p>
  );
}

function AddForm({ close, setBusy, busy }: { close: () => void; setBusy: (b: boolean) => void; busy: boolean }) {
  const { t } = useT();
  const api = useApi();
  const queryClient = useQueryClient();
  const toast = useToast((s) => s.show);
  const errorText = useErrorText();
  const errorId = useId();
  const [email, setEmail] = useState("");
  const [manual, setManual] = useState<ManualFields | null>(null);
  const [error, setError] = useState<Extract<MailboxOutcome, { kind: "error" }> | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // The password stays in the form element, never in React state; it is read at submit time.
  const form = useRef<HTMLFormElement>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password") ?? "");
    setBusy(true);
    setError(null);
    try {
      await attempt(password, manual);
    } finally {
      setBusy(false);
    }
  }

  async function attempt(password: string, servers: ManualFields | null, retried = false): Promise<void> {
    try {
      const added = await api.addMailbox(addMailboxInput(email, password, servers), crypto.randomUUID());
      refreshAfterMailboxChange(queryClient);
      toast({ message: t("mailbox.add.done", { address: added.address }) });
      close();
    } catch (err) {
      const outcome = mailboxOutcome(err);
      if (outcome.kind === "manual") {
        setManual(manualDefaults(email));
        requestAnimationFrame(() => heading.current?.focus());
      } else if (outcome.kind === "automatic") {
        // The server became known meanwhile: send again without the server step (once).
        setManual(null);
        if (!retried) return attempt(password, null, true);
        setError({ kind: "error", key: "mailbox.error.other" });
      } else {
        setError(outcome);
        // A message about one field puts the focus there; a page-level one stays on the button.
        const target = outcome.field && form.current?.querySelector<HTMLElement>(`[name="${outcome.field === "email" ? "email" : outcome.field === "password" ? "password" : outcome.field}"]`);
        target?.focus();
      }
    }
  }

  const domain = email.split("@")[1]?.trim() || email;
  const message = error ? errorText(error) : null;
  const onField = message && error?.field ? message : null;
  return (
    <form ref={form} method="post" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-busy={busy}>
      {/* The credentials stay in the form on the server step (hidden), so going back keeps them. */}
      <div className={manual ? "hidden" : "flex flex-col gap-4"}>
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
          autoFocus
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          error={error?.field === "email"}
          errorId={errorId}
          errorText={onField}
        />
      </div>
      {/* One password field for both steps; on the server step it shows only when the server refused it. */}
      <div className={manual && error?.field !== "password" ? "hidden" : ""}>
        <PasswordInput label={t("mailbox.add.password")} hint={t("mailbox.add.passwordHint")} error={error?.field === "password"} errorId={errorId} errorText={onField} />
      </div>
      {manual && (
        <div className="flex flex-col gap-4">
          <h3 ref={heading} tabIndex={-1} className="font-read text-xl font-semibold outline-none">
            {t("mailbox.add.manualTitle")}
          </h3>
          <p className="text-muted">{t("mailbox.add.manualIntro", { domain })}</p>
          <ServerFields side="imap" m={manual} set={(p) => setManual({ ...manual, ...p })} errorField={error?.field} errorId={errorId} errorText={onField} />
          <ServerFields side="smtp" m={manual} set={(p) => setManual({ ...manual, ...p })} errorField={error?.field} errorId={errorId} errorText={onField} />
          <div className="border-t border-line pt-4">
            <Field
              label={t("mailbox.add.username")}
              hint={t("mailbox.add.usernameHint")}
              name="username"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={254}
              value={manual.username}
              onChange={(e) => setManual({ ...manual, username: e.target.value })}
              error={error?.field === "username"}
              errorId={errorId}
              errorText={onField}
            />
          </div>
        </div>
      )}
      {/* Messages without a field (limits, servers, network) here; field messages sit under their field. */}
      <ErrorLine id={`${errorId}-form`} text={onField ? null : message} />
      <Actions>
        {manual ? (
          <button type="button" disabled={busy} onClick={() => (setManual(null), setError(null))} className={secondary}>
            {t("mailbox.add.back")}
          </button>
        ) : (
          <button type="button" disabled={busy} onClick={close} className={secondary}>
            {t("mailbox.add.cancel")}
          </button>
        )}
        <button type="submit" disabled={busy} className={primary}>
          {busy ? t("mailbox.add.checking") : t("mailbox.add.submit")}
        </button>
      </Actions>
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
  const [error, setError] = useState<Extract<MailboxOutcome, { kind: "error" }> | null>(null);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const password = String(new FormData(e.currentTarget).get("password") ?? "");
    setBusy(true);
    setError(null);
    try {
      await api.updateMailbox(mailbox.id, { password });
      refreshAfterMailboxChange(queryClient);
      toast({ message: t("mailbox.password.done", { address: mailbox.address }) });
      close();
    } catch (err) {
      const outcome = mailboxOutcome(err);
      setError(outcome.kind === "error" ? outcome : { kind: "error", key: "mailbox.error.other" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form method="post" onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" aria-busy={busy}>
      <p className="text-muted">{t("mailbox.password.intro", { address: mailbox.address })}</p>
      <PasswordInput
        label={t("mailbox.add.password")}
        hint={t("mailbox.add.passwordHint")}
        error={error?.field === "password"}
        errorId={errorId}
        errorText={error?.field === "password" ? errorText(error) : null}
        autoFocus
      />
      <ErrorLine id={`${errorId}-form`} text={error && error.field !== "password" ? errorText(error) : null} />
      <Actions>
        <button type="button" disabled={busy} onClick={close} className={secondary}>
          {t("mailbox.add.cancel")}
        </button>
        <button type="submit" disabled={busy} className={primary}>
          {busy ? t("mailbox.add.checking") : t("mailbox.password.submit")}
        </button>
      </Actions>
    </form>
  );
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="sticky bottom-0 -mx-5 mt-2 flex justify-end gap-2 border-t border-line bg-surface px-5 py-3 md:-mx-6 md:px-6">{children}</div>;
}

/**
 * The add-mailbox and new-password dialogs, mounted once in the shell. A native modal `<dialog>`: the page behind is
 * inert, Escape closes it (not while a check runs) and focus returns to the button that opened it.
 */
export function MailboxDialog() {
  const { t } = useT();
  const { open, show } = useMailboxDialog();
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const close = () => show(null);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => (busy ? e.preventDefault() : close())}
      onClose={() => open && close()}
      className="m-auto max-h-[min(720px,calc(100dvh-2rem))] w-[min(520px,calc(100vw-2rem))] overflow-y-auto rounded-control border border-line bg-surface p-0 text-ink shadow-2xl backdrop:bg-[rgb(30_28_23/0.45)] max-md:h-dvh max-md:max-h-none max-md:w-screen max-md:max-w-none max-md:rounded-none max-md:border-0 dark:backdrop:bg-black/60"
    >
      {open && (
        <div className="px-5 pt-5 md:px-6 md:pt-6">
          <h2 id={titleId} className="mb-3 font-read text-2xl font-semibold">
            {t(open.kind === "add" ? "mailbox.add.title" : ("mailbox.password.title" satisfies MessageKey))}
          </h2>
          {open.kind === "add" ? (
            <AddForm close={close} busy={busy} setBusy={setBusy} />
          ) : (
            <PasswordForm mailbox={open.mailbox} close={close} busy={busy} setBusy={setBusy} />
          )}
        </div>
      )}
    </dialog>
  );
}
