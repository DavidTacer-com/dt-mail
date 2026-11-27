import { fixtureMailboxes, fixtureMe, fixtureViews } from "./fixtures";
import type { MailApi } from "./types";

export interface FakeOptions {
  /** Artificial latency in ms (default 0). */
  delay?: number;
  /** Make every call fail, to exercise error states. */
  fail?: boolean;
  now?: () => number;
  /** Tenant colour overrides returned by me(), to exercise white-label theming. */
  tenantTokens?: Record<string, string>;
}

/** In-memory MailApi for UI work without a backend (NEXT_PUBLIC_DT_API=fake) and unit tests. */
export function createFakeApi(options: FakeOptions = {}): MailApi {
  const { delay = 0, fail = false, now = Date.now, tenantTokens } = options;
  const respond = <T>(value: () => T) =>
    new Promise<T>((resolve, reject) =>
      setTimeout(() => (fail ? reject(new Error("fake api failure")) : resolve(structuredClone(value()))), delay),
    );
  const me = tenantTokens ? { ...fixtureMe, tenant: { ...fixtureMe.tenant, theme: { logoUrl: null, tokens: tenantTokens } } } : fixtureMe;
  return {
    me: () => respond(() => me),
    mailboxes: () => respond(() => fixtureMailboxes(now())),
    viewCounts: () => respond(() => fixtureViews),
    signIn: () => respond(() => ({ userId: me.userId, mailboxId: me.mailboxes[0]!.id, created: false, csrfToken: me.csrfToken ?? "" })),
    signOut: () => respond(() => undefined),
  };
}
