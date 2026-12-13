"use client";
import { create } from "zustand";
import type { BlockedSender, Rule, RuleInput } from "./api/types";
import type { ThreadSummary } from "./api/threads";

// Rules (filters) and blocked senders in the web (TASK-060, ADR-079): the form's draft, prefill from a message, the
// sender a spam toast offers to block, and whether a sender is blocked. Pure, so unit-tested.

export type MoveChoice = "none" | "archive" | "spam" | "trash" | "folder";

/** What the rule form edits; text fields as typed. */
export interface RuleDraft {
  mailboxId: string | null;
  enabled: boolean;
  from: string;
  to: string;
  subject: string;
  hasAttachment: boolean;
  markRead: boolean;
  star: boolean;
  move: MoveChoice;
  folderId: string | null;
  applyToExisting: boolean;
}

export const emptyDraft = (prefill: { from?: string; mailboxId?: string | null } = {}): RuleDraft => ({
  mailboxId: prefill.mailboxId ?? null,
  enabled: true,
  from: prefill.from ?? "",
  to: "",
  subject: "",
  hasAttachment: false,
  markRead: false,
  star: false,
  // A rule made from a message: archive is the usual wish (Gmail's "Skip the Inbox").
  move: prefill.from ? "archive" : "none",
  folderId: null,
  applyToExisting: false,
});

export const draftOf = (r: Rule): RuleDraft => ({
  mailboxId: r.mailboxId,
  enabled: r.enabled,
  from: r.conditions.from ?? "",
  to: r.conditions.to ?? "",
  subject: r.conditions.subject ?? "",
  hasAttachment: r.conditions.hasAttachment,
  markRead: r.actions.markRead,
  star: r.actions.star,
  move: r.actions.moveTo ?? "none",
  folderId: r.actions.folderId,
  applyToExisting: false,
});

const text = (s: string) => (s.trim() ? s.trim() : null);

/** The api's input, or the first problem the form shows before sending (the api checks the same). */
export function inputOf(d: RuleDraft): { input: RuleInput } | { problem: "conditions" | "actions" | "mailbox" | "folder" } {
  if (!text(d.from) && !text(d.to) && !text(d.subject) && !d.hasAttachment) return { problem: "conditions" };
  if (!d.markRead && !d.star && d.move === "none") return { problem: "actions" };
  if (d.move === "folder" && !d.mailboxId) return { problem: "mailbox" };
  if (d.move === "folder" && !d.folderId) return { problem: "folder" };
  return {
    input: {
      mailboxId: d.mailboxId,
      enabled: d.enabled,
      conditions: { from: text(d.from), to: text(d.to), subject: text(d.subject), hasAttachment: d.hasAttachment },
      actions: { markRead: d.markRead, star: d.star, moveTo: d.move === "none" ? null : d.move, folderId: d.move === "folder" ? d.folderId : null },
    },
  };
}

/** A copy of the rule's input with only `enabled` changed (the on/off switch sends the whole rule). */
export const withEnabled = (r: Rule, enabled: boolean): RuleInput => ({ mailboxId: r.mailboxId, enabled, conditions: r.conditions, actions: r.actions });

/** The ids with `id` moved one place up (-1) or down (+1); unchanged at the ends. */
export function moved(ids: readonly string[], id: string, by: -1 | 1): string[] {
  const i = ids.indexOf(id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= ids.length) return [...ids];
  const out = [...ids];
  [out[i], out[j]] = [out[j]!, out[i]!];
  return out;
}

/** The one sender (not the user) of the given threads, lower case, or null when there is none or more than one. */
export function blockCandidate(threads: readonly Pick<ThreadSummary, "participants">[]): string | null {
  const senders = new Set(threads.flatMap((th) => th.participants.filter((p) => !p.isSelf).map((p) => p.address.trim().toLowerCase())));
  return senders.size === 1 ? [...senders][0]! : null;
}

/** The entry that blocks this address (the address itself, or its domain or a parent domain), if any. */
export function blockingEntry(list: readonly BlockedSender[], address: string): BlockedSender | null {
  const a = address.trim().toLowerCase();
  const domain = a.slice(a.lastIndexOf("@") + 1);
  return list.find((b) => (b.kind === "address" ? b.value === a : domain === b.value || domain.endsWith(`.${b.value}`))) ?? null;
}

/** "Ustvari pravilo iz tega sporočila": the form opens in Settings with this prefill (taken once). */
export const useRulePrefill = create<{ prefill: { from: string; mailboxId: string } | null; set(p: { from: string; mailboxId: string }): void; take(): { from: string; mailboxId: string } | null }>((set, get) => ({
  prefill: null,
  set: (prefill) => set({ prefill }),
  take: () => {
    const p = get().prefill;
    if (p) set({ prefill: null });
    return p;
  },
}));
