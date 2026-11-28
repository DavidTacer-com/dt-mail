import SMTPConnection from "nodemailer/lib/smtp-connection/index.js";
import type { Endpoint } from "./profiles.js";

// Checks a mailbox password against the SMTP server before a mailbox is added (TASK-007b): EHLO, STARTTLS where the
// endpoint asks for it, AUTH. No mail is sent. nodemailer's logger stays off (it would log the AUTH exchange).

export type SmtpLoginResult = "ok" | "invalid_credentials" | "unavailable";
export type SmtpLogin = (endpoint: Endpoint, username: string, password: string) => Promise<SmtpLoginResult>;

export const smtpLogin: SmtpLogin = async (endpoint, username, password) => {
  if (endpoint.tls === "none" && process.env.NODE_ENV === "production") return "unavailable";
  const conn = new SMTPConnection({
    host: endpoint.host,
    port: endpoint.port,
    secure: endpoint.tls === "implicit",
    requireTLS: endpoint.tls === "starttls",
    ignoreTLS: endpoint.tls === "none",
    ...(endpoint.servername ? { servername: endpoint.servername } : {}),
    tls: { minVersion: "TLSv1.2", ...(endpoint.servername ? { servername: endpoint.servername } : {}) },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
    logger: false,
    debug: false,
  });
  conn.on("error", () => undefined);
  try {
    await new Promise<void>((resolve, reject) => {
      conn.once("error", reject);
      conn.connect((err?: Error) => (err ? reject(err) : resolve()));
    });
    // A server that offers no AUTH here (port 25 of many hosts) cannot send for the user: settings, not password.
    if (!(conn as unknown as { allowsAuth?: boolean }).allowsAuth) return "unavailable";
    await new Promise<void>((resolve, reject) => conn.login({ user: username, pass: password }, (err?: Error | null) => (err ? reject(err) : resolve())));
    return "ok";
  } catch (error) {
    const e = (error ?? {}) as { code?: unknown; responseCode?: unknown };
    // 535 (credentials invalid) and 534/530 answers to AUTH; a 454 or no answer at all is the server's problem.
    if (e.code === "EAUTH" && (e.responseCode === undefined || e.responseCode === 535 || e.responseCode === 530 || e.responseCode === 534)) return "invalid_credentials";
    return "unavailable";
  } finally {
    try {
      conn.quit();
    } catch {
      conn.close();
    }
  }
};
