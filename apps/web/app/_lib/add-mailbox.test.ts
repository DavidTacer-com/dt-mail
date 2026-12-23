import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { addMailboxInput, isServerError, mailboxOutcome, manualDefaults, providerSettings, tlsForPort } from "./add-mailbox";

const err = (status: number, code: string, field?: string, issue?: string, retryAfter: number | null = null) =>
  new ApiError(status, code, field ? [{ field, issue: issue ?? "x" }] : [], retryAfter);

describe("mailboxOutcome", () => {
  it.each([
    [err(400, "validation_failed", "server", "unknown_server"), { kind: "manual" }],
    [err(400, "validation_failed", "manual", "known_server"), { kind: "error", key: "mailbox.error.knownServer", field: "imapHost" }],
    [err(400, "validation_failed", "email", "known_server"), { kind: "error", key: "mailbox.error.knownAddress", field: "email" }],
    [err(400, "validation_failed", "manual.username", "known_server"), { kind: "error", key: "mailbox.error.knownUsername", field: "username" }],
    [err(400, "validation_failed", "password", "invalid_credentials"), { kind: "error", key: "mailbox.error.credentials", field: "password" }],
    [err(400, "validation_failed", "email", "too_many_mailboxes"), { kind: "error", key: "mailbox.error.tooMany" }],
    [err(400, "validation_failed", "email", "invalid"), { kind: "error", key: "mailbox.error.email", field: "email" }],
    [err(400, "validation_failed", "manual.imap.host", "not_allowed"), { kind: "error", key: "mailbox.error.hostNotAllowed", field: "imapHost" }],
    [err(400, "validation_failed", "manual.smtp.host", "unresolvable"), { kind: "error", key: "mailbox.error.hostUnresolvable", field: "smtpHost" }],
    [err(400, "validation_failed", "manual.imap.host", "invalid"), { kind: "error", key: "mailbox.error.hostInvalid", field: "imapHost" }],
    [err(400, "validation_failed", "manual.smtp.port", "is_in"), { kind: "error", key: "mailbox.error.port", field: "smtpPort" }],
    [err(409, "conflict", "email", "already_added"), { kind: "error", key: "mailbox.error.alreadyAdded", field: "email" }],
    [err(409, "conflict", "email", "removing"), { kind: "error", key: "mailbox.error.removing", field: "email" }],
    [err(429, "rate_limited", undefined, undefined, 90), { kind: "error", key: "mailbox.error.rate", retryAfter: 90 }],
    [err(503, "unavailable", "server", "dns"), { kind: "error", key: "mailbox.error.dns" }],
    [err(503, "unavailable", "imap", "unreachable"), { kind: "error", key: "mailbox.error.imapUnreachable" }],
    [err(503, "unavailable", "smtp", "unreachable"), { kind: "error", key: "mailbox.error.smtpUnreachable" }],
    [err(503, "unavailable", "imap", "tls"), { kind: "error", key: "mailbox.error.tls" }],
    [err(404, "not_found"), { kind: "error", key: "mailbox.error.gone" }],
    [err(500, "internal"), { kind: "error", key: "mailbox.error.other" }],
    [new TypeError("Failed to fetch"), { kind: "error", key: "mailbox.error.network" }],
  ])("%s", (error, outcome) => {
    expect(mailboxOutcome(error)).toEqual(outcome);
  });

  it("words the new-password dialog's errors for a password, not for adding", () => {
    expect(mailboxOutcome(err(400, "validation_failed", "password", "invalid_credentials"), "password")).toEqual({ kind: "error", key: "mailbox.error.passwordRefused", field: "password" });
    expect(mailboxOutcome(err(400, "validation_failed", "server.imap", "not_allowed"), "password")).toEqual({ kind: "error", key: "mailbox.error.serverNotAllowed" });
    expect(mailboxOutcome(err(500, "internal"), "password")).toEqual({ kind: "error", key: "mailbox.error.otherPassword" });
  });
});

describe("mailboxOutcome: making a mailbox the primary address (TASK-036)", () => {
  const conflict = (issue: string) => new ApiError(409, "conflict", [{ field: "id", issue }]);
  it("names each refusal; a wrong password is on the field; anything else is the dialog's own failure", () => {
    expect(mailboxOutcome(conflict("sign_in_taken"), "primary")).toEqual({ kind: "error", key: "mailbox.primary.taken" });
    expect(mailboxOutcome(conflict("not_sign_in_server"), "primary")).toEqual({ kind: "error", key: "mailbox.primary.notSignIn" });
    expect(mailboxOutcome(conflict("already_primary"), "primary")).toEqual({ kind: "error", key: "mailbox.primary.already" });
    expect(mailboxOutcome(new ApiError(400, "validation_failed", [{ field: "password", issue: "invalid_credentials" }]), "primary")).toEqual({ kind: "error", key: "mailbox.primary.wrongPassword", field: "password" });
    expect(mailboxOutcome(new ApiError(404, "not_found"), "primary")).toEqual({ kind: "error", key: "mailbox.error.gone" });
    expect(mailboxOutcome(new ApiError(500, "internal"), "primary")).toEqual({ kind: "error", key: "mailbox.primary.failed" });
  });
});

describe("addMailboxInput", () => {
  it("sends only the address and password without the server step", () => {
    expect(addMailboxInput(" ana@primer.si ", "geslo", null)).toEqual({ email: "ana@primer.si", password: "geslo" });
  });

  it("sends the servers, and the login name only when it is not the address", () => {
    const manual = { ...manualDefaults("Ana@Domena.si"), imapHost: " imap.domena.si ", username: "ana@domena.si" };
    expect(addMailboxInput("Ana@Domena.si", "g", manual)).toEqual({
      email: "Ana@Domena.si",
      password: "g",
      manual: { imap: { host: "imap.domena.si", port: 993, tls: "tls" }, smtp: { host: "smtp.domena.si", port: 465, tls: "tls" } },
    });
    expect(addMailboxInput("ana@domena.si", "g", { ...manual, username: "ana" }).manual?.username).toBe("ana");
  });

  it("suggests hosts from the domain; empty for an address without one", () => {
    expect(manualDefaults("ana@primer.si")).toMatchObject({ imapHost: "imap.primer.si", smtpHost: "smtp.primer.si" });
    expect(manualDefaults("ana")).toMatchObject({ imapHost: "", smtpHost: "" });
  });

  it("knows the usual security per port", () => {
    expect([993, 143, 465, 587, 25].map(tlsForPort)).toEqual(["tls", "starttls", "tls", "starttls", "starttls"]);
  });
});

describe("providers (TASK-077)", () => {
  it("the default provider sends no settings: the api finds the server", () => {
    expect(providerSettings("default", "ana@firma.si")).toBeNull();
  });

  it("Domenca.com: mail.<domain> for both, IMAP 993 and SMTP 465 with SSL, the address as login name", () => {
    expect(providerSettings("domenca", "Info@Firma.SI")).toEqual({ imapHost: "mail.firma.si", imapPort: 993, imapTls: "tls", smtpHost: "mail.firma.si", smtpPort: 465, smtpTls: "tls", username: "" });
    expect(addMailboxInput("info@firma.si", "pw", providerSettings("domenca", "info@firma.si"))).toEqual({
      email: "info@firma.si",
      password: "pw",
      manual: { imap: { host: "mail.firma.si", port: 993, tls: "tls" }, smtp: { host: "mail.firma.si", port: 465, tls: "tls" } },
    });
  });

  it("another provider starts from the usual imap./smtp. suggestions", () => {
    expect(providerSettings("other", "ana@firma.si")).toEqual(manualDefaults("ana@firma.si"));
  });

  it("server errors are the ones fixed on the server step", () => {
    expect(isServerError(mailboxOutcome(err(400, "validation_failed", "manual.imap.host", "unresolvable")))).toBe(true);
    expect(isServerError(mailboxOutcome(err(503, "unavailable", "imap", "tls")))).toBe(true);
    expect(isServerError(mailboxOutcome(err(503, "unavailable", "smtp", "unreachable")))).toBe(true);
    expect(isServerError(mailboxOutcome(err(400, "validation_failed", "password", "invalid_credentials")))).toBe(false);
    expect(isServerError(mailboxOutcome(err(400, "validation_failed", "email", "known_server")))).toBe(false);
    expect(isServerError(mailboxOutcome(err(429, "rate_limited")))).toBe(false);
  });
});
