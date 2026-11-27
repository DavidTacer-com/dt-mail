import type { MailApi, Mailbox, Me, ViewCount } from "./types";

/** Synthetic data only (DEVELOPMENT-RULES: no real mail in fixtures). */
const me: Me = {
  user: { id: "00000000-0000-4000-8000-000000000001", name: "Eva Zgled", email: "eva@zgled-studio.si", locale: "sl" },
  tenant: { id: "00000000-0000-4000-8000-0000000000aa", name: "DT", theme: { logoUrl: null, tokens: {} } },
};

function mailboxes(now: number): Mailbox[] {
  return [
    { id: "00000000-0000-4000-8000-000000000101", address: "info@zgled-studio.si", displayName: "Zgled studio", syncState: "ok", lastSyncedAt: new Date(now - 60_000).toISOString() },
    { id: "00000000-0000-4000-8000-000000000102", address: "eva@zgled-studio.si", displayName: "Eva Zgled", syncState: "ok", lastSyncedAt: new Date(now - 90_000).toISOString() },
    { id: "00000000-0000-4000-8000-000000000103", address: "prodaja@primer.si", displayName: null, syncState: "ok", lastSyncedAt: new Date(now - 120_000).toISOString() },
  ];
}

const counts: ViewCount[] = [
  { view: "inbox", unreadCount: 4, totalCount: 1284 },
  { view: "starred", unreadCount: 0, totalCount: 12 },
  { view: "sent", unreadCount: 0, totalCount: 640 },
  { view: "drafts", unreadCount: 0, totalCount: 2 },
  { view: "archive", unreadCount: 0, totalCount: 5310 },
  { view: "junk", unreadCount: 3, totalCount: 3 },
  { view: "trash", unreadCount: 0, totalCount: 41 },
];

export interface FakeOptions {
  /** Artificial latency in ms (default 0). */
  delay?: number;
  /** Make every call fail, to exercise error states. */
  fail?: boolean;
  now?: () => number;
  /** Tenant colour overrides returned by me(), to exercise white-label theming. */
  tenantTokens?: Record<string, string>;
}

export function createFakeApi(options: FakeOptions = {}): MailApi {
  const { delay = 0, fail = false, now = Date.now, tenantTokens } = options;
  const respond = <T>(value: () => T) =>
    new Promise<T>((resolve, reject) =>
      setTimeout(() => (fail ? reject(new Error("fake api failure")) : resolve(structuredClone(value()))), delay),
    );
  return {
    me: () => respond(() => (tenantTokens ? { ...me, tenant: { ...me.tenant, theme: { logoUrl: null, tokens: tenantTokens } } } : me)),
    mailboxes: () => respond(() => mailboxes(now())),
    viewCounts: () => respond(() => counts),
  };
}
