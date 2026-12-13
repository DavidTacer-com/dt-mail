import { describe, expect, it } from "vitest";
import { ApiError, type DraftInput } from "./api";
import { createFakeApi } from "./api/fake";
import { parseRetryAfter } from "./api/live";
import { failureKey, isTransient, pollDelay, retryDelay, SEND_RETRY_BUDGET_MS, sendErrorOf, waitUnit, withRetries } from "./send";

describe("sendErrorOf", () => {
  it("maps the api's refusals to what the composer says", () => {
    expect(sendErrorOf(new ApiError(429, "rate_limited", [], 90))).toEqual({ kind: "rateLimited", retryAfter: 90 });
    expect(sendErrorOf(new ApiError(429, "rate_limited"))).toEqual({ kind: "rateLimited", retryAfter: null });
    expect(sendErrorOf(new ApiError(400, "validation_failed", [{ field: "to", issue: "required" }]))).toEqual({ kind: "required" });
    expect(sendErrorOf(new ApiError(400, "validation_failed", [{ field: "to", issue: "too_many" }]))).toEqual({ kind: "tooMany" });
    expect(sendErrorOf(new ApiError(400, "validation_failed", [{ field: "undoSeconds", issue: "max" }]))).toEqual({ kind: "rejected" });
    expect(sendErrorOf(new ApiError(409, "conflict", [{ field: "id", issue: "sending" }]))).toEqual({ kind: "sending" });
    expect(sendErrorOf(new ApiError(409, "conflict", [{ field: "id", issue: "sent" }]))).toEqual({ kind: "sent" });
    expect(sendErrorOf(new ApiError(404, "not_found"))).toEqual({ kind: "gone" });
    expect(sendErrorOf(new ApiError(503, "unavailable"))).toEqual({ kind: "failed" });
    expect(sendErrorOf(new TypeError("Failed to fetch"))).toEqual({ kind: "failed" });
  });
  it("a key still in progress is not 'already sending' (TASK-018c: nothing may be sending at all)", () => {
    expect(sendErrorOf(new ApiError(409, "idempotency_in_progress"))).toEqual({ kind: "failed" });
    expect(sendErrorOf(new ApiError(409, "conflict"))).toEqual({ kind: "failed" });
    expect(sendErrorOf(new ApiError(422, "idempotency_key_reuse"))).toEqual({ kind: "failed" });
  });
});

describe("send retries (TASK-018c)", () => {
  it("retries only what may have failed on the way", () => {
    for (const e of [new TypeError("Failed to fetch"), new ApiError(0, "internal"), new ApiError(408, "timeout"), new ApiError(500, "internal"), new ApiError(502, "internal"), new ApiError(503, "unavailable"), new ApiError(504, "internal"), new ApiError(409, "idempotency_in_progress")])
      expect(isTransient(e), String(e)).toBe(true);
    for (const e of [new ApiError(400, "validation_failed"), new ApiError(401, "unauthenticated"), new ApiError(403, "forbidden"), new ApiError(404, "not_found"), new ApiError(409, "conflict", [{ field: "id", issue: "sending" }]), new ApiError(422, "idempotency_key_reuse"), new ApiError(429, "rate_limited", [], 60)])
      expect(isTransient(e), String(e)).toBe(false);
  });
  it("backs off 1, 2, 4, 8 s, then every 15 s; the budget covers a deploy and the 120 s in-progress lease", () => {
    expect([1, 2, 3, 4, 5, 6, 20].map(retryDelay)).toEqual([1000, 2000, 4000, 8000, 15_000, 15_000, 15_000]);
    expect(SEND_RETRY_BUDGET_MS).toBeGreaterThan(120_000);
  });
  it("repeats a transient failure until it succeeds and reports each retry", async () => {
    const waits: number[] = [];
    const retries: number[] = [];
    let calls = 0;
    const result = await withRetries(
      async () => {
        calls++;
        if (calls === 1) throw new TypeError("Failed to fetch");
        if (calls === 2) throw new ApiError(503, "unavailable");
        if (calls === 3) throw new ApiError(409, "idempotency_in_progress");
        return "scheduled";
      },
      { onRetry: (n) => retries.push(n), sleep: async (ms) => void waits.push(ms) },
    );
    expect(result).toBe("scheduled");
    expect(calls).toBe(4);
    expect(retries).toEqual([1, 2, 3]);
    expect(waits).toEqual([1000, 2000, 4000]);
  });
  it("a refusal is not repeated", async () => {
    let calls = 0;
    const refused = new ApiError(409, "conflict", [{ field: "id", issue: "sent" }]);
    await expect(withRetries(async () => { calls++; throw refused; }, { sleep: async () => undefined })).rejects.toBe(refused);
    expect(calls).toBe(1);
  });
  it("gives up with the last error once the next attempt would start after the budget", async () => {
    let calls = 0;
    const realNow = Date.now;
    let now = 0;
    Date.now = () => now;
    try {
      const last = new ApiError(502, "internal");
      await expect(withRetries(async () => { calls++; throw last; }, { budgetMs: 10_000, sleep: async (ms) => void (now += ms) })).rejects.toBe(last);
      // 0, 1, 3, 7 s; the next would start at 15 s > 10 s.
      expect(calls).toBe(4);
      calls = 0;
      now = 0;
      await expect(withRetries(async () => { calls++; throw last; }, { budgetMs: 0, sleep: async () => undefined })).rejects.toBe(last);
      expect(calls).toBe(1);
    } finally {
      Date.now = realNow;
    }
  });
});

describe("helpers", () => {
  it("Retry-After: delta seconds, an HTTP date, or unknown", () => {
    expect(parseRetryAfter("120")).toBe(120);
    expect(parseRetryAfter(new Date(10_000 + 30_500).toUTCString(), 10_000)).toBe(30);
    expect(parseRetryAfter("soon")).toBeNull();
    expect(parseRetryAfter(null)).toBeNull();
  });
  it("waits round up: minutes below two hours, then hours", () => {
    expect(waitUnit(1)).toEqual({ unit: "minutes", count: 1 });
    expect(waitUnit(61)).toEqual({ unit: "minutes", count: 2 });
    expect(waitUnit(7140)).toEqual({ unit: "minutes", count: 119 });
    expect(waitUnit(7200)).toEqual({ unit: "hours", count: 2 });
    expect(waitUnit(86_400)).toEqual({ unit: "hours", count: 24 });
  });
  it("polls quickly at first, then slower", () => {
    expect(pollDelay(0)).toBe(1500);
    expect(pollDelay(30_000)).toBe(5000);
    expect(pollDelay(5 * 60_000)).toBe(15_000);
  });
  it("names each worker failure code, anything else is generic", () => {
    expect(failureKey("smtp_rejected")).toBe("send.failed.rejected");
    expect(failureKey("smtp_auth")).toBe("send.failed.auth");
    expect(failureKey("message_too_large")).toBe("send.failed.tooLarge");
    expect(failureKey("smtp_unknown")).toBe("send.failed.unknown");
    expect(failureKey("imap_command")).toBe("send.failed.other");
    expect(failureKey(null)).toBe("send.failed.other");
  });
});

describe("fake api: send and undo (TASK-019 contract)", () => {
  const input: DraftInput = { mailboxId: "00000000-0000-4000-8000-000000000101", to: [{ name: null, address: "ana@primer.si" }], cc: [], bcc: [], subject: "S", html: "<p>x</p>", text: "x", attachmentIds: [] };
  it("freezes the draft while scheduled, undo unfreezes, a due send goes out and removes the draft", async () => {
    let now = 1_000_000;
    const api = createFakeApi({ now: () => now });
    const draft = await api.createDraft(input);
    const { outboxId, sendAt } = await api.sendDraft(draft.id, { undoSeconds: 10 });
    expect(Date.parse(sendAt)).toBe(now + 10_000);
    await expect(api.updateDraft(draft.id, { ...input, version: draft.version })).rejects.toMatchObject({ status: 409, details: [{ field: "id", issue: "sending" }] });
    await expect(api.sendDraft(draft.id, { undoSeconds: 10 })).rejects.toMatchObject({ status: 409 });
    await api.cancelSend(outboxId);
    expect((await api.outbox(outboxId)).state).toBe("cancelled");
    await expect(api.cancelSend(outboxId)).rejects.toMatchObject({ details: [{ field: "id", issue: "cancelled" }] });
    const again = await api.sendDraft(draft.id, { undoSeconds: 5 });
    now += 5_000;
    await expect(api.cancelSend(again.outboxId)).rejects.toMatchObject({ details: [{ field: "id", issue: "sending" }] });
    now += 1_000;
    expect(await api.outbox(again.outboxId)).toMatchObject({ state: "sent", errorCode: null });
    await expect(api.draft(draft.id)).rejects.toMatchObject({ status: 404 });
  });
  it("a draft without recipients is refused", async () => {
    const api = createFakeApi();
    const draft = await api.createDraft({ ...input, to: [] });
    await expect(api.sendDraft(draft.id, { undoSeconds: 10 })).rejects.toMatchObject({ status: 400, details: [{ field: "to", issue: "required" }] });
  });
});

describe("toast queue", () => {
  it("a countdown is only replaced by another countdown; a sticky failure waits behind a new countdown", async () => {
    const { useToast, waits } = await import("./toast");
    const now = 1000;
    expect(waits({ id: 1, message: "a", until: now + 5 }, { message: "b" }, now)).toBe(true);
    expect(waits({ id: 1, message: "a", until: now + 5 }, { message: "b", until: now + 9 }, now)).toBe(false);
    expect(waits({ id: 1, message: "a", until: now - 1 }, { message: "b" }, now)).toBe(false);
    expect(waits({ id: 1, message: "a", error: true, sticky: true }, { message: "b" }, now)).toBe(true);
    expect(waits({ id: 1, message: "a", error: true, sticky: true }, { message: "b", error: true }, now)).toBe(false);

    const s = useToast.getState();
    const countdown = s.show({ message: "countdown", until: Date.now() + 60_000 });
    const outcome = s.show({ message: "sent" });
    expect(useToast.getState().toast?.message).toBe("countdown");
    s.dismiss(countdown);
    expect(useToast.getState().toast?.id).toBe(outcome);
    const failure = s.show({ message: "failed", error: true, sticky: true });
    s.show({ message: "next countdown", until: Date.now() + 60_000 });
    s.dismiss(useToast.getState().toast!.id);
    expect(useToast.getState().toast?.id).toBe(failure);
  });
});
