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
    // Unread counts with the Inbox; Snoozed has no count (TASK-059, like Gmail).
    expect(counts.map((c) => c.view).sort()).toEqual(views.filter((v) => v !== "unread" && v !== "snoozed").sort());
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

  it("empties Trash with the mailbox in a mailbox scope and an empty body for All inboxes", async () => {
    const seen: Request[] = [];
    const fetchMock = vi.fn(async (req: Request) => {
      seen.push(req);
      return req.url.endsWith("/sign-in") ? json(200, { userId: "u", mailboxId: "m", created: false, csrfToken: "tok" }) : json(200, { removed: 3 });
    });
    const api = createLiveApi("https://mail.test", fetchMock);
    await api.signIn("a@b.si", "pw");
    expect(await api.emptyTrash({ mailboxId: "00000000-0000-4000-8000-000000000102" })).toEqual({ removed: 3 });
    await api.emptyTrash();
    for (const req of seen.slice(1)) {
      expect([req.method, req.url, req.headers.get("X-CSRF-Token")]).toEqual(["POST", "https://mail.test/api/v1/views/trash/empty", "tok"]);
      expect(req.headers.get("Idempotency-Key")).toBeTruthy();
    }
    expect(await seen[1]!.json()).toEqual({ mailboxId: "00000000-0000-4000-8000-000000000102" });
    expect(await seen[2]!.json()).toEqual({});
  });
});

describe("fake api: delete forever and empty Trash (TASK-023-1)", () => {
  const EVA = "00000000-0000-4000-8000-000000000102";
  it("deletes only Trash threads for good, with no undo", async () => {
    const api = createFakeApi();
    const trash = (await api.threads({ view: "trash" })).items;
    const inbox = (await api.threads({ view: "inbox" })).items[0]!;
    expect(trash).toHaveLength(6);
    const r = await api.threadAction([trash[0]!.id, inbox.id], "deleteForever");
    expect(r.undo).toBeNull();
    expect(r.items.map((t) => t.id)).toEqual([inbox.id]); // outside Trash nothing changes
    expect((await api.threads({ view: "trash" })).items.map((t) => t.id)).toEqual(trash.slice(1).map((t) => t.id));
    expect((await api.threads({ view: "inbox" })).items[0]!.id).toBe(inbox.id);
  });

  it("empties one mailbox's Trash or every Trash; a foreign mailbox is 404", async () => {
    const api = createFakeApi();
    expect(await api.emptyTrash({ mailboxId: EVA })).toEqual({ removed: 2 });
    const left = (await api.threads({ view: "trash" })).items;
    expect(left).toHaveLength(4);
    expect(left.every((t) => t.mailboxId !== EVA)).toBe(true);
    await expect(api.emptyTrash({ mailboxId: "00000000-0000-4000-8000-000000000999" })).rejects.toMatchObject({ status: 404 });
    expect(await api.emptyTrash()).toEqual({ removed: 4 });
    expect((await api.threads({ view: "trash" })).items).toEqual([]);
    expect((await api.threads({ view: "archive", limit: 100 })).items).toHaveLength(20);
  });
});

describe("fake api: a domain group scope (TASK-035-2, ADR-049)", () => {
  const INFO = "00000000-0000-4000-8000-000000000101";
  const PRODAJA = "00000000-0000-4000-8000-000000000103";
  const EVA = "00000000-0000-4000-8000-000000000102";
  it("lists and searches only the mailboxes of the domain (any case); a domain without a mailbox is 404", async () => {
    const api = createFakeApi();
    const group = (await api.threads({ view: "inbox", domain: "zgled-studio.si", limit: 100 })).items;
    expect(new Set(group.map((t) => t.mailboxId))).toEqual(new Set([INFO, EVA]));
    expect((await api.threads({ view: "inbox", domain: "Zgled-Studio.SI", limit: 100 })).items).toEqual(group);
    expect((await api.threads({ view: "inbox", domain: "primer.si", limit: 100 })).items.every((t) => t.mailboxId === PRODAJA)).toBe(true);
    const found = (await api.search({ q: "obračun", domain: "zgled-studio.si" })).items;
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((t) => t.mailboxId !== PRODAJA)).toBe(true);
    await expect(api.threads({ view: "inbox", domain: "nowhere.si" })).rejects.toMatchObject({ status: 404 });
  });

  it("empties the group's Trash only", async () => {
    const api = createFakeApi();
    expect(await api.emptyTrash({ domain: "zgled-studio.si" })).toEqual({ removed: 4 });
    expect((await api.threads({ view: "trash" })).items.every((t) => t.mailboxId === PRODAJA)).toBe(true);
    await expect(api.emptyTrash({ domain: "nowhere.si" })).rejects.toMatchObject({ status: 404 });
  });
});

describe("fake api: removing a mailbox (TASK-023-2)", () => {
  const EVA = "00000000-0000-4000-8000-000000000102";
  it("removes a further mailbox with its threads, refuses the primary, 404 for a removed one, blocks re-adding briefly", async () => {
    const api = createFakeApi();
    const boxes = await api.mailboxes();
    const primary = boxes.find((m) => m.isPrimary)!;
    await expect(api.removeMailbox(primary.id)).rejects.toMatchObject({ status: 409, details: [{ field: "id", issue: "primary_mailbox" }] });
    await api.removeMailbox(EVA);
    expect((await api.mailboxes()).map((m) => m.id)).not.toContain(EVA);
    expect((await api.threads({ view: "inbox", limit: 200 })).items.some((t) => t.mailboxId === EVA)).toBe(false);
    await expect(api.removeMailbox(EVA)).rejects.toMatchObject({ status: 404 });
    await expect(api.addMailbox({ email: "eva@zgled-studio.si", password: "pravilno-geslo" })).rejects.toMatchObject({
      status: 409,
      details: [{ field: "email", issue: "removing" }],
    });
  });
});

describe("fake api: the primary address (TASK-036)", () => {
  const EVA = "00000000-0000-4000-8000-000000000102";
  it("moves the primary with the right password; the old one keeps signing in and can be removed; /me follows", async () => {
    const api = createFakeApi();
    const old = (await api.mailboxes()).find((m) => m.isPrimary)!;
    await expect(api.makePrimary(EVA, "napacno")).rejects.toMatchObject({ status: 400, details: [{ field: "password", issue: "invalid_credentials" }] });
    await expect(api.makePrimary(old.id, "pravilno-geslo")).rejects.toMatchObject({ status: 409, details: [{ field: "id", issue: "already_primary" }] });
    expect(await api.makePrimary(EVA, "pravilno-geslo")).toMatchObject({ id: EVA, isPrimary: true, signIn: true });
    const after = await api.mailboxes();
    expect(after.filter((m) => m.isPrimary).map((m) => m.id)).toEqual([EVA]);
    expect(after.find((m) => m.id === old.id)).toMatchObject({ isPrimary: false, signIn: true });
    expect((await api.me()).user.email).toBe("eva@zgled-studio.si");
    await api.removeMailbox(old.id);
    expect((await api.mailboxes()).map((m) => m.id)).not.toContain(old.id);
  });
});
