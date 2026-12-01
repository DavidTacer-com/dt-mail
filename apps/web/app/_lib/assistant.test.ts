import { describe, expect, it } from "vitest";
import { applyEvent, conversation, emptyAnswer, MAX_SENT, stepKey, type Entry } from "./assistant";

// TASK-029: the panel's state from the stream's events, and the next request from the state (synthetic text only).

describe("applyEvent", () => {
  it("tool steps start and end in order; a refused (unknown) tool ends not ok", () => {
    let a = emptyAnswer("a");
    a = applyEvent(a, { type: "tool", name: "search_mail", phase: "start" });
    a = applyEvent(a, { type: "tool", name: "search_mail", phase: "end", ok: true });
    a = applyEvent(a, { type: "tool", name: "unknown", phase: "start" });
    a = applyEvent(a, { type: "tool", name: "unknown", phase: "end", ok: false });
    a = applyEvent(a, { type: "tool", name: "get_thread", phase: "start" });
    expect(a.steps).toEqual([
      { name: "search_mail", done: true, ok: true },
      { name: "unknown", done: true, ok: false },
      { name: "get_thread", done: false, ok: true },
    ]);
    // An end without a start changes nothing.
    expect(applyEvent(a, { type: "tool", name: "list_folders", phase: "end" })).toBe(a);
  });

  it("cites a thread once; keeps drafts and proposals (pending)", () => {
    let a = emptyAnswer("a");
    const source = { type: "source" as const, threadId: "t1", mailboxId: "m1", subject: "Ponudba", from: "Ana", date: null };
    a = applyEvent(applyEvent(a, source), source);
    a = applyEvent(a, { type: "draft", draftId: "d1", mailboxId: "m1", replyToMessageId: null, to: ["x@example.test"], subject: "Re", excerpt: "Pozdravljeni", newRecipients: [] });
    a = applyEvent(a, { type: "proposal", id: "p1", action: "archive", threadIds: ["t1"], threads: [{ threadId: "t1", subject: "Ponudba", from: "Ana" }], folderId: null, folderName: null });
    expect(a.sources).toHaveLength(1);
    expect(a.drafts.map((d) => d.draftId)).toEqual(["d1"]);
    expect(a.proposals).toEqual([expect.objectContaining({ id: "p1", state: "pending" })]);
  });
});

describe("conversation", () => {
  const user = (text: string): Entry => ({ id: text, role: "user", text });
  const answer = (text: string, status: "done" | "error" | "stopped" = "done"): Entry => ({ ...emptyAnswer(text), text, status });

  it("sends questions and finished answers as text; failed and empty answers are left out", () => {
    expect(conversation([user("Kaj je novega?"), answer("Nič."), user("Pa včeraj?"), answer("", "stopped"), answer("napaka", "error"), user(" In danes? ")])).toEqual([
      { role: "user", text: "Kaj je novega?" },
      { role: "assistant", text: "Nič." },
      { role: "user", text: "In danes?" },
    ]);
  });

  it("keeps at most the newest messages and starts with a question", () => {
    const entries: Entry[] = [];
    for (let i = 0; i < 40; i++) entries.push(user(`q${i}`), answer(`a${i}`));
    entries.push(user("zadnje"));
    const out = conversation(entries);
    expect(out.length).toBeLessThanOrEqual(MAX_SENT);
    expect(out[0]!.role).toBe("user");
    expect(out.at(-1)).toEqual({ role: "user", text: "zadnje" });
  });
});

describe("stepKey", () => {
  it("names known tools, anything else is a refused step", () => {
    expect(stepKey("search_mail")).toBe("assistant.step.search_mail");
    expect(stepKey("send_mail")).toBe("assistant.step.unknown");
    expect(stepKey("get_thread", true)).toBe("assistant.stepDone.get_thread");
  });
});
