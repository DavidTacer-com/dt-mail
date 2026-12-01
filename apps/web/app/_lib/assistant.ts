"use client";
import { create } from "zustand";
import type { AssistantDone, AssistantEvent, AssistantRequest, ProposalAction } from "./api";

// The assistant's conversation (TASK-029, ADR-062): kept only in this tab's memory, never stored by the api. Pure
// helpers (unit-tested) turn the stream's events into the panel's state and the state back into the next request.

export interface Step {
  name: string;
  done: boolean;
  ok: boolean;
}
export type Source = Extract<AssistantEvent, { type: "source" }>;
export type PreparedDraft = Extract<AssistantEvent, { type: "draft" }>;
export type Proposal = Extract<AssistantEvent, { type: "proposal" }> & { state: "pending" | "running" | "done" | "cancelled" | "failed" };

export type Entry =
  | { id: string; role: "user"; text: string }
  | {
      id: string;
      role: "assistant";
      text: string;
      steps: Step[];
      sources: Source[];
      drafts: PreparedDraft[];
      proposals: Proposal[];
      status: "streaming" | "done" | "stopped" | "error";
      limit: AssistantDone["limit"];
      error?: unknown;
    };
export type AssistantEntry = Extract<Entry, { role: "assistant" }>;

export const emptyAnswer = (id: string): AssistantEntry => ({ id, role: "assistant", text: "", steps: [], sources: [], drafts: [], proposals: [], status: "streaming", limit: null });

/** One stream event applied to the answer being written. A thread read twice is cited once. */
export function applyEvent(a: AssistantEntry, e: AssistantEvent): AssistantEntry {
  switch (e.type) {
    case "tool":
      if (e.phase === "start") return { ...a, steps: [...a.steps, { name: e.name, done: false, ok: true }] };
      {
        let i = a.steps.length - 1;
        while (i >= 0 && (a.steps[i]!.name !== e.name || a.steps[i]!.done)) i -= 1;
        if (i === -1) return a;
        const steps = [...a.steps];
        steps[i] = { ...steps[i]!, done: true, ok: e.ok !== false };
        return { ...a, steps };
      }
    case "source":
      return a.sources.some((s) => s.threadId === e.threadId) ? a : { ...a, sources: [...a.sources, e] };
    case "draft":
      return { ...a, drafts: [...a.drafts, e] };
    case "proposal":
      return { ...a, proposals: [...a.proposals, { ...e, state: "pending" }] };
    default:
      return a;
  }
}

/** Longest conversation sent (the api allows 30 messages); older turns are dropped first, starting at a question. */
export const MAX_SENT = 30;
const MAX_CHARS = 8_000;

/** The request's messages: the user's questions and the assistant's finished answers (text only), oldest first. */
export function conversation(entries: readonly Entry[]): AssistantRequest["messages"] {
  const out: AssistantRequest["messages"] = [];
  for (const e of entries) {
    const text = e.text.trim();
    if (!text) continue;
    if (e.role === "assistant" && e.status === "error") continue;
    // Two in a row of one role (an answer that failed): keep the newer.
    if (out.at(-1)?.role === e.role) out.pop();
    out.push({ role: e.role, text: text.slice(0, MAX_CHARS) });
  }
  let start = Math.max(0, out.length - MAX_SENT);
  while (start < out.length && out[start]!.role !== "user") start += 1;
  return out.slice(start);
}

/** Status line of a tool step: the i18n key (unknown names are refused calls). */
const TOOLS = ["search_mail", "get_thread", "list_mailboxes", "list_folders", "prepare_draft", "propose_action"] as const;
type ToolKey = (typeof TOOLS)[number] | "unknown";
/** Status line of a tool step: the i18n key, running ("Iščem po pošti …") or done ("Iskanje po pošti"); unknown names are refused calls. */
export function stepKey(name: string, done = false): `assistant.${"step" | "stepDone"}.${ToolKey}` {
  const tool: ToolKey = (TOOLS as readonly string[]).includes(name) ? (name as ToolKey) : "unknown";
  return `assistant.${done ? "stepDone" : "step"}.${tool}`;
}

export const proposalKey = (action: ProposalAction) => `assistant.proposal.${action}` as const;

interface AssistantState {
  open: boolean;
  entries: Entry[];
  setOpen: (open: boolean) => void;
  push: (entry: Entry) => void;
  update: (id: string, fn: (a: AssistantEntry) => AssistantEntry) => void;
  setProposal: (answerId: string, proposalId: string, state: Proposal["state"]) => void;
  clear: () => void;
}

export const useAssistant = create<AssistantState>((set) => ({
  open: false,
  entries: [],
  setOpen: (open) => set({ open }),
  push: (entry) => set((s) => ({ entries: [...s.entries, entry] })),
  update: (id, fn) => set((s) => ({ entries: s.entries.map((e) => (e.id === id && e.role === "assistant" ? fn(e) : e)) })),
  setProposal: (answerId, proposalId, state) =>
    set((s) => ({
      entries: s.entries.map((e) => (e.id === answerId && e.role === "assistant" ? { ...e, proposals: e.proposals.map((p) => (p.id === proposalId ? { ...p, state } : p)) } : e)),
    })),
  clear: () => set({ entries: [] }),
}));
