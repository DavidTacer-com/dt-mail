import { describe, expect, it } from "vitest";
import { ApiError, type DraftInput } from "./api";
import { createFakeApi } from "./api/fake";
import { parseRetryAfter } from "./api/live";
import { failureKey, pollDelay, sendErrorOf, waitUnit } from "./send";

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
    const { outboxId, sendAt } = await api.sendDraft(draft.id, 10);
    expect(Date.parse(sendAt)).toBe(now + 10_000);
    await expect(api.updateDraft(draft.id, { ...input, version: draft.version })).rejects.toMatchObject({ status: 409, details: [{ field: "id", issue: "sending" }] });
    await expect(api.sendDraft(draft.id, 10)).rejects.toMatchObject({ status: 409 });
    await api.cancelSend(outboxId);
    expect((await api.outbox(outboxId)).state).toBe("cancelled");
    await expect(api.cancelSend(outboxId)).rejects.toMatchObject({ details: [{ field: "id", issue: "cancelled" }] });
    const again = await api.sendDraft(draft.id, 5);
    now += 5_000;
    await expect(api.cancelSend(again.outboxId)).rejects.toMatchObject({ details: [{ field: "id", issue: "sending" }] });
    now += 1_000;
    expect(await api.outbox(again.outboxId)).toMatchObject({ state: "sent", errorCode: null });
    await expect(api.draft(draft.id)).rejects.toMatchObject({ status: 404 });
  });
  it("a draft without recipients is refused", async () => {
    const api = createFakeApi();
    const draft = await api.createDraft({ ...input, to: [] });
    await expect(api.sendDraft(draft.id, 10)).rejects.toMatchObject({ status: 400, details: [{ field: "to", issue: "required" }] });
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
