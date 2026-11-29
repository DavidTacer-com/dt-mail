import { describe, expect, it, vi } from "vitest";
import { createFakeApi } from "./fake";
import { createLiveApi } from "./live";
import { ApiError, isUnauthenticated, isView, views } from "./index";

describe("fake api", () => {
  it("serves the generated shapes", async () => {
    const api = createFakeApi();
    const [me, boxes, counts] = await Promise.all([api.me(), api.mailboxes(), api.viewCounts()]);
    expect(me.user.locale).toBe("sl");
    expect(boxes.map((b) => b.address)).toContain("info@zgled-studio.si");
    expect(counts.map((c) => c.view).sort()).toEqual(views.filter((v) => v !== "unread").sort());
  });

  it("fails when asked and returns copies", async () => {
    await expect(createFakeApi({ fail: true }).me()).rejects.toThrow("fake api failure");
    const api = createFakeApi();
    (await api.viewCounts())[0]!.unreadCount = 99;
    expect((await api.viewCounts())[0]!.unreadCount).toBe(4);
  });

  it("validates views", () => {
    expect(isView("inbox")).toBe(true);
    expect(isView("../etc")).toBe(false);
  });
});

describe("live api", () => {
  const json = (status: number, body: unknown) =>
    new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  it("maps error bodies to ApiError with the code", async () => {
    const fetchMock = vi.fn(async () => json(401, { error: { code: "unauthenticated", message: "x", requestId: "r" } }));
    const err = await createLiveApi("https://mail.test", fetchMock).me().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(isUnauthenticated(err)).toBe(true);
    expect((err as ApiError).code).toBe("unauthenticated");
  });

  it("sends the CSRF token from sign-in on sign-out", async () => {
    const seen: Request[] = [];
    const fetchMock = vi.fn(async (req: Request) => {
      seen.push(req);
      return req.url.endsWith("/sign-in") ? json(200, { userId: "u", mailboxId: "m", created: false, csrfToken: "tok" }) : json(204, null);
    });
    const api = createLiveApi("https://mail.test", fetchMock);
    await api.signIn("a@b.si", "pw");
    await api.signOut();
    expect(seen[0]!.url).toBe("https://mail.test/api/v1/auth/sign-in");
    expect(await seen[0]!.json()).toEqual({ email: "a@b.si", password: "pw" });
    expect(seen[1]!.headers.get("X-CSRF-Token")).toBe("tok");
  });
});
