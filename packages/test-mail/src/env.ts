/** Connection settings for the local/CI mail services (TASK-002). Disposable test values only. */
export const mailEnv = {
  host: process.env.DT_TEST_MAIL_HOST ?? "127.0.0.1",
  imapPort: Number(process.env.DT_TEST_IMAP_PORT ?? 1143),
  submissionPort: Number(process.env.DT_TEST_SUBMISSION_PORT ?? 1587),
  mailpitUrl: process.env.DT_TEST_MAILPIT_URL ?? "http://127.0.0.1:8025",
  password: process.env.DT_TEST_MAIL_PASSWORD ?? "dtmail-local",
};
