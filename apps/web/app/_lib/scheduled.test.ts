import { describe, expect, it } from "vitest";
import type { ScheduledSend } from "./api";
import { newlyFailed } from "./scheduled";

const row = (id: string, state: ScheduledSend["state"]): ScheduledSend => ({ id, draftId: `d${id}`, mailboxId: "m", state, sendAt: "2026-12-14T07:00:00.000Z", errorCode: state === "failed" ? "smtp_auth" : null, subject: "", to: [], recipients: 1 });

describe("newlyFailed", () => {
  it("only rows this session saw waiting before they failed", () => {
    expect(newlyFailed(undefined, [row("1", "failed")])).toEqual([]); // the first answer: old failures are listed, not announced
    expect(newlyFailed([row("1", "scheduled"), row("2", "sending"), row("3", "failed")], [row("1", "failed"), row("2", "failed"), row("3", "failed"), row("4", "failed")]).map((r) => r.id)).toEqual(["1", "2"]);
    expect(newlyFailed([row("1", "scheduled")], [row("1", "scheduled")])).toEqual([]);
  });
});
