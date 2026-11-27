import type { Page, Route } from "@playwright/test";
import { fixtureMailboxes, fixtureMe, fixtureViews } from "../app/_lib/api/fixtures";

export interface MockOptions {
  /** Start signed in (default true). */
  signedIn?: boolean;
  /** Every data call answers 500. */
  fail?: boolean;
  tenantTokens?: Record<string, string>;
  /** The only password sign-in accepts (default "pravilno-geslo"). */
  password?: string;
  /** Sign-in answers this error instead (or the connection fails). */
  signInError?: { status: number; code: string } | "network";
  /** Sign-out answers 500. */
  signOutFails?: boolean;
}

export interface MockState {
  signedIn: boolean;
  /** CSRF header seen on each sign-out. */
  signOutCsrf: (string | null)[];
  /** Number of GET /me requests. */
  meCalls: number;
  /** Address of the signed-in user (sign-in switches it, to catch data from a previous user). */
  email: string;
}

const error = (route: Route, status: number, code: string) =>
  route.fulfill({ status, json: { error: { code, message: code, requestId: "00000000-0000-4000-8000-000000000000" } } });

/** Answers /api/v1 in the browser with the shared fixtures, so e2e runs the real (live) client without a backend. */
export async function mockApi(page: Page, options: MockOptions = {}): Promise<MockState> {
  const state: MockState = { signedIn: options.signedIn ?? true, signOutCsrf: [], meCalls: 0, email: fixtureMe.user.email ?? "" };
  const password = options.password ?? "pravilno-geslo";
  await page.route("**/api/v1/**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/v1/auth/sign-in" && req.method() === "POST") {
      const body = req.postDataJSON() as { email: string; password: string };
      if (options.signInError === "network") return route.abort("connectionrefused");
      if (options.signInError) return error(route, options.signInError.status, options.signInError.code);
      if (body.password !== password) return error(route, 401, "unauthenticated");
      state.signedIn = true;
      state.email = body.email;
      return route.fulfill({ json: { userId: fixtureMe.userId, mailboxId: fixtureMe.mailboxes[0]!.id, created: false, csrfToken: fixtureMe.csrfToken } });
    }
    if (path === "/api/v1/me") state.meCalls++;
    if (!state.signedIn) return error(route, 401, "unauthenticated");
    if (path === "/api/v1/auth/sign-out" && req.method() === "POST") {
      state.signOutCsrf.push(req.headers()["x-csrf-token"] ?? null);
      if (options.signOutFails) return error(route, 500, "internal");
      state.signedIn = false;
      return route.fulfill({ status: 204 });
    }
    if (options.fail) return error(route, 500, "internal");
    if (path === "/api/v1/me") {
      const theme = { logoUrl: null, tokens: options.tenantTokens ?? {} };
      const user = { ...fixtureMe.user, email: state.email };
      return route.fulfill({ json: { ...fixtureMe, user, tenant: { ...fixtureMe.tenant, theme } } });
    }
    if (path === "/api/v1/mailboxes") return route.fulfill({ json: { items: fixtureMailboxes(Date.now()) } });
    if (path === "/api/v1/views") return route.fulfill({ json: { items: fixtureViews } });
    return error(route, 404, "not_found");
  });
  return state;
}
