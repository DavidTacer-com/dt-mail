/**
 * Shapes of the /api/v1 endpoints the shell needs, as agreed with the coordinator (stream C → A/B, 2026-11-27).
 * Until they exist in the generated client, the web app runs against a fake with exactly these shapes.
 * When an endpoint lands, its type here is replaced by the generated `components["schemas"][...]` type.
 */
export const views = ["inbox", "starred", "sent", "drafts", "archive", "junk", "trash"] as const;
export type View = (typeof views)[number];

export function isView(value: unknown): value is View {
  return typeof value === "string" && (views as readonly string[]).includes(value);
}

/** GET /api/v1/me */
export interface Me {
  user: { id: string; name: string; email: string; locale: "sl" | "en" };
  tenant: { id: string; name: string; theme: { logoUrl: string | null; tokens: Record<string, string> } };
}

/** GET /api/v1/mailboxes → items */
export interface Mailbox {
  id: string;
  address: string;
  displayName: string | null;
  syncState: "ok" | "syncing" | "error";
  lastSyncedAt: string | null;
}

/** GET /api/v1/views → items (unified counts per role across the user's mailboxes) */
export interface ViewCount {
  view: View;
  unreadCount: number;
  totalCount: number;
}

export interface MailApi {
  me(): Promise<Me>;
  mailboxes(): Promise<Mailbox[]>;
  viewCounts(): Promise<ViewCount[]>;
}
