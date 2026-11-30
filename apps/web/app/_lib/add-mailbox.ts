import type { MessageKey } from "@dt-mail/i18n";
import { ApiError, type AddMailboxInput } from "./api";

/** Fields of the add-mailbox and new-password forms an error can point at. */
export type MailboxField = "email" | "password" | "imapHost" | "smtpHost" | "imapPort" | "smtpPort" | "username" | "displayName";

/**
 * What the dialog does with a failed `POST /mailboxes` or `PATCH /mailboxes/:id` (api.md §Account, TASK-007b). Branches on
 * the error code and details only (ADR-022). `manual`: the address has no known server, show the server step;
 * `error`: a message, maybe on one field. `context`: the add dialog or the new-password dialog (other wording).
 */
export type MailboxOutcome = { kind: "manual" } | { kind: "error"; key: MessageKey; field?: MailboxField; retryAfter?: number | null };

const HOST: Record<string, MailboxField> = { "manual.imap.host": "imapHost", "manual.smtp.host": "smtpHost" };
const HOST_ISSUE: Record<string, MessageKey> = {
  not_allowed: "mailbox.error.hostNotAllowed",
  unresolvable: "mailbox.error.hostUnresolvable",
  invalid: "mailbox.error.hostInvalid",
};

export function mailboxOutcome(error: unknown, context: "add" | "password" | "primary" = "add"): MailboxOutcome {
  if (!(error instanceof ApiError)) return { kind: "error", key: "mailbox.error.network" };
  const has = (field: string, issue?: string) => error.details.some((d) => d.field === field && (!issue || d.issue === issue));
  if (error.status === 429) return { kind: "error", key: "mailbox.error.rate", retryAfter: error.retryAfter };
  // Switching the primary address (TASK-036): another account signs in with it, a manual server, a stale list.
  if (error.status === 409 && has("id", "sign_in_taken")) return { kind: "error", key: "mailbox.primary.taken" };
  if (error.status === 409 && has("id", "not_sign_in_server")) return { kind: "error", key: "mailbox.primary.notSignIn" };
  if (error.status === 409 && has("id", "already_primary")) return { kind: "error", key: "mailbox.primary.already" };
  // Removed a moment ago: its data is still being purged (TASK-023-2).
  if (error.status === 409 && has("email", "removing")) return { kind: "error", key: "mailbox.error.removing", field: "email" };
  if (error.status === 409 && has("email", "already_added")) return { kind: "error", key: "mailbox.error.alreadyAdded", field: "email" };
  if (error.status === 404) return { kind: "error", key: "mailbox.error.gone" };
  if (error.status === 503) {
    if (has("server", "dns")) return { kind: "error", key: "mailbox.error.dns" };
    const side = has("smtp") ? "smtp" : has("imap") ? "imap" : null;
    if (side && error.details.some((d) => d.issue === "tls")) return { kind: "error", key: "mailbox.error.tls" };
    if (side) return { kind: "error", key: side === "imap" ? "mailbox.error.imapUnreachable" : "mailbox.error.smtpUnreachable" };
    return { kind: "error", key: "mailbox.error.unavailable" };
  }
  if (error.status === 400) {
    if (has("server", "unknown_server")) return { kind: "manual" };
    // A manual host that is a known provider's, or a login name at a known provider: that address is added on its own.
    if (has("manual", "known_server")) return { kind: "error", key: "mailbox.error.knownServer", field: "imapHost" };
    if (has("manual.username", "known_server")) return { kind: "error", key: "mailbox.error.knownUsername", field: "username" };
    if (has("password", "invalid_credentials"))
      return { kind: "error", key: context === "add" ? "mailbox.error.credentials" : context === "primary" ? "mailbox.primary.wrongPassword" : "mailbox.error.passwordRefused", field: "password" };
    // PATCH: the mailbox's stored server is no longer allowed (e.g. its host now resolves to a private address).
    if (error.details.some((d) => d.field.startsWith("server."))) return { kind: "error", key: "mailbox.error.serverNotAllowed" };
    if (has("email", "too_many_mailboxes")) return { kind: "error", key: "mailbox.error.tooMany" };
    if (has("email")) return { kind: "error", key: "mailbox.error.email", field: "email" };
    for (const [field, target] of Object.entries(HOST)) {
      const d = error.details.find((x) => x.field === field);
      if (d) return { kind: "error", key: HOST_ISSUE[d.issue] ?? "mailbox.error.hostInvalid", field: target };
    }
    if (has("manual.imap.port")) return { kind: "error", key: "mailbox.error.port", field: "imapPort" };
    if (has("manual.smtp.port")) return { kind: "error", key: "mailbox.error.port", field: "smtpPort" };
    if (has("manual.username")) return { kind: "error", key: "mailbox.error.username", field: "username" };
  }
  return { kind: "error", key: context === "add" ? "mailbox.error.other" : context === "primary" ? "mailbox.primary.failed" : "mailbox.error.otherPassword" };
}

/** Server step defaults: implicit TLS on the usual ports (the common case for hosted mail). */
export interface ManualFields {
  imapHost: string;
  imapPort: 993 | 143;
  imapTls: "tls" | "starttls";
  smtpHost: string;
  smtpPort: 465 | 587 | 25;
  smtpTls: "tls" | "starttls";
  username: string;
}

/** Host suggestions from the address's domain (`imap.<domain>`, `smtp.<domain>`), editable. */
export function manualDefaults(email: string): ManualFields {
  const domain = email.split("@")[1]?.trim().toLowerCase() ?? "";
  return { imapHost: domain ? `imap.${domain}` : "", imapPort: 993, imapTls: "tls", smtpHost: domain ? `smtp.${domain}` : "", smtpPort: 465, smtpTls: "tls", username: "" };
}

/** The usual security for a port: 993/465 implicit TLS, 143/587/25 STARTTLS. */
export const tlsForPort = (port: number): "tls" | "starttls" => (port === 993 || port === 465 ? "tls" : "starttls");

/** The request body; `manual` only on the server step; the login name only when it differs from the address. */
export function addMailboxInput(email: string, password: string, manual: ManualFields | null): AddMailboxInput {
  const input: AddMailboxInput = { email: email.trim(), password };
  if (manual) {
    input.manual = {
      imap: { host: manual.imapHost.trim(), port: manual.imapPort, tls: manual.imapTls },
      smtp: { host: manual.smtpHost.trim(), port: manual.smtpPort, tls: manual.smtpTls },
    };
    const username = manual.username.trim();
    if (username && username.toLowerCase() !== email.trim().toLowerCase()) input.manual.username = username;
  }
  return input;
}
