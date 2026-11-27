import type { Mailbox, Me, ViewCount } from "./types";

/** Synthetic data only (DEVELOPMENT-RULES: no real mail in fixtures). Shared by the fake API and the e2e mocks. */
export const fixtureMe: Me = {
  userId: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-0000000000aa",
  locale: "sl",
  csrfToken: "fixture-csrf-token",
  mailboxes: [{ id: "00000000-0000-4000-8000-000000000101", address: "info@zgled-studio.si", status: "active", primary: true }],
  user: { id: "00000000-0000-4000-8000-000000000001", name: "Eva Zgled", email: "info@zgled-studio.si", locale: "sl" },
  tenant: { id: "00000000-0000-4000-8000-0000000000aa", name: "DT", theme: { logoUrl: null, tokens: {} } },
};

export function fixtureMailboxes(now: number): Mailbox[] {
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();
  return [
    { id: "00000000-0000-4000-8000-000000000101", address: "info@zgled-studio.si", displayName: "Zgled studio", syncState: "ok", lastSyncedAt: at(60_000) },
    { id: "00000000-0000-4000-8000-000000000102", address: "eva@zgled-studio.si", displayName: "Eva Zgled", syncState: "ok", lastSyncedAt: at(90_000) },
    { id: "00000000-0000-4000-8000-000000000103", address: "prodaja@primer.si", displayName: null, syncState: "ok", lastSyncedAt: at(120_000) },
  ];
}

export const fixtureViews: ViewCount[] = [
  { view: "inbox", unreadCount: 4, totalCount: 1284 },
  { view: "starred", unreadCount: 0, totalCount: 12 },
  { view: "sent", unreadCount: 0, totalCount: 640 },
  { view: "drafts", unreadCount: 0, totalCount: 2 },
  { view: "archive", unreadCount: 0, totalCount: 5310 },
  { view: "junk", unreadCount: 3, totalCount: 3 },
  { view: "trash", unreadCount: 0, totalCount: 41 },
];
