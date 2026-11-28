export { smtpLogin, type SmtpLogin } from "@dt-mail/mail-servers";

/** Injection token of the SMTP AUTH check (TASK-007b); tests replace it. */
export const SMTP_LOGIN = Symbol("SMTP_LOGIN");
