import { cleanFolderName, folderNameIssue, folderNameKey } from "@dt-mail/core";
import { signatureBlock, signatureText } from "@dt-mail/mail-html/signature-shared";
import { applyAction, inView, MOVES, type Location, type Page, type SearchQuery, type ThreadAction, type ThreadQuery, type ThreadSummary } from "./threads";
import type { ActionResult, AddMailboxInput, ContactSuggestion, Draft, DraftAttachment, DraftInput, Folder, Identity, Invitation, Mailbox, MessageBody, MessageMeta, Me, Nudge, Outbox, ReplyPartstat, RespondResult, ScheduledSend, SendResult, SendWhen, Signature, SignatureInput, SignatureMode, SignaturePreview, SyncNow, ThreadDetail, Unsubscribe, UnsubscribeMethod, Upload, ViewCount } from "./types";

/** Synthetic data only (DEVELOPMENT-RULES: no real mail in fixtures). Shared by the fake API and the e2e mocks. */
export const fixtureMe: Me = {
  userId: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-0000000000aa",
  locale: "sl",
  csrfToken: "fixture-csrf-token",
  mailboxes: [{ id: "00000000-0000-4000-8000-000000000101", address: "info@zgled-studio.si", status: "active", primary: true }],
  user: { id: "00000000-0000-4000-8000-000000000001", name: "Eva Zgled", email: "info@zgled-studio.si", locale: "sl" },
  tenant: { id: "00000000-0000-4000-8000-0000000000aa", name: "DT", theme: { logoUrl: null, tokens: {} } },
};

export function fixtureMailboxes(now: number): Mailbox[] {
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();
  return [
    { id: "00000000-0000-4000-8000-000000000101", address: "info@zgled-studio.si", displayName: "Zgled studio", syncState: "ok", lastSyncedAt: at(60_000), isPrimary: true, signIn: true, manual: false, cachePurged: false },
    { id: "00000000-0000-4000-8000-000000000102", address: "eva@zgled-studio.si", displayName: "Eva Zgled", syncState: "ok", lastSyncedAt: at(90_000), isPrimary: false, signIn: false, manual: false, cachePurged: false },
    { id: "00000000-0000-4000-8000-000000000103", address: "prodaja@primer.si", displayName: null, syncState: "ok", lastSyncedAt: at(120_000), isPrimary: false, signIn: false, manual: false, cachePurged: false },
  ];
}

export const fixtureViews: ViewCount[] = [
  { view: "inbox", unreadCount: 4, totalCount: 1284 },
  { view: "starred", unreadCount: 0, totalCount: 12 },
  { view: "sent", unreadCount: 0, totalCount: 640 },
  { view: "drafts", unreadCount: 0, totalCount: 2 },
  { view: "archive", unreadCount: 0, totalCount: 5310 },
  { view: "junk", unreadCount: 0, totalCount: 3 },
  { view: "trash", unreadCount: 0, totalCount: 41 },
];

/** The one fixture thread with four messages, Cc on the middle two (TASK-016g: act on any message). */
export const LONG_THREAD = 98;

interface StoredThread extends ThreadSummary {
  location: Location;
  /** The user folder (TASK-067) while `location` is `folder`. */
  folder?: string | null;
  sent: boolean;
  /** The one draft of a draft-only thread (a new message), as the api makes it (TASK-047); fixture threads use the fixture draft. */
  draftId?: string;
  /** Starred messages after a star on one message (TASK-082); unset: the thread's star is on its last message. */
  flaggedIds?: string[];
}

const SAMPLES: [name: string, address: string, subject: string, snippet: string][] = [
  ["Mojca Kranjc", "mojca@notranje-oprema.si", "Ponudba za prenovo pisarne – popravljena različica", "V prilogi je nova različica ponudbe. Sejna miza je zdaj krajša za 40 cm, zato se rok dobave skrajša."],
  ["Računovodstvo Zgled", "racuni@zgled-racunovodstvo.si", "Obračun za oktober", "Pošiljamo obračun DDV za oktober. Prosimo za potrditev do petka."],
  ["Tomaž Vidmar", "tomaz@klima-servis.si", "Re: Termin za servis klime", "Lahko pridem v četrtek ob desetih, če vam ustreza. Ključ pustite pri recepciji."],
  ["Kurirska služba", "obvestila@kurir-primer.si", "Vaš paket bo dostavljen jutri", "Dostava je predvidena med 8. in 12. uro. Spremembo termina uredite v sledenju."],
  ["Nina Golob", "nina@foto-golob.si", "Fotografije z odprtja razstave", "Tukaj je povezava do vseh fotografij. Izbrala sem dvajset najboljših za splet."],
  ["Kolesarsko društvo", "info@kd-primer.si", "Nedeljska tura: Bled–Pokljuka", "Zbor ob 8.00 pri jezeru. Vzemite toplo jakno, zgoraj je pod ničlo."],
  ["Ana Zupan", "ana@zupan-svetovanje.si", "Pogodba – podpisana", "V prilogi vračam podpisano pogodbo. Hvala za hitro urejanje in lep dan."],
  ["Spletna trgovina Polica", "narocila@polica-primer.si", "Potrdilo naročila 20417", "Hvala za nakup. Naročilo pripravljamo in ga odpošljemo v dveh delovnih dneh."],
  ["Marko Jereb", "marko@jereb.si", "Kosilo naslednji teden?", "V sredo ali četrtek sem v mestu. Javi, kaj ti bolj paše."],
  ["Eva Kos", "eva.kos@zgled-studio.si", "Zapisnik sestanka", "Povzetek dogovorov in naloge do naslednjega tedna so v dokumentu."],
];

/**
 * 126 synthetic threads, newest first; the first 4 unread; spread over the three fixture mailboxes. 100 in the Inbox,
 * 20 in Archive, the oldest 6 in Trash (one of them unread).
 */
export function fixtureThreads(now: number): StoredThread[] {
  const boxes = fixtureMailboxes(now).map((m) => m.id);
  return Array.from({ length: 126 }, (_, i) => {
    const [name, address, subject, snippet] = SAMPLES[i % SAMPLES.length]!;
    const round = Math.floor(i / SAMPLES.length);
    const location: Location = i >= 120 ? "trash" : i >= 100 ? "archive" : "inbox";
    return {
      id: `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`,
      mailboxId: boxes[i % boxes.length]!,
      subject: round ? `${subject} (${round + 1})` : subject,
      snippet,
      lastMessageAt: new Date(now - (i * 3 + 1) * 3_600_000 - i * 60_000).toISOString(),
      messageCount: i === LONG_THREAD ? 4 : 1 + (i % 3),
      unreadCount: i < 4 || i === 121 ? 1 : 0,
      draftCount: i === 9 ? 1 : 0,
      flagged: i % 11 === 4,
      hasAttachments: i % 4 === 0,
      participants: [{ name, address, isSelf: false }],
      folderIds: [],
      location,
      sent: i % 13 === 7,
      snoozedUntil: null,
      wokeAt: null,
    };
  });
}

/** Stateful thread store behind the fake API and the e2e mock: same filtering, paging and actions as agreed. */
export class ThreadStore {
  readonly threads: StoredThread[];
  /**
   * A mailbox's domain, as the api resolves `domain=` (ADR-049): set by the fake api and the e2e mock from their mailbox
   * list. Unset, a domain scope matches nothing.
   */
  domainOf: (mailboxId: string) => string | undefined = () => undefined;
  constructor(now: number) {
    this.threads = fixtureThreads(now);
  }
  /** Whether a thread is in the scope: one mailbox, a domain group, or all. */
  inScope(t: { mailboxId: string }, scope: { mailboxId?: string | undefined; domain?: string | undefined }): boolean {
    if (scope.mailboxId) return t.mailboxId === scope.mailboxId;
    if (scope.domain) return this.domainOf(t.mailboxId) === scope.domain.toLowerCase();
    return true;
  }
  list({ view, mailboxId, domain, unread, folderId, cursor, limit = 50 }: ThreadQuery): Page<ThreadSummary> {
    // Snoozed (TASK-059): soonest wake first, one page (the fixture never has many).
    if (view === "snoozed")
      return { items: this.inList({ view, mailboxId, domain, unread }).sort((a, b) => a.snoozedUntil!.localeCompare(b.snoozedUntil!) || a.id.localeCompare(b.id)).map(strip), nextCursor: null };
    const all = this.threads
      .filter((t) => inView(view, t) && (view !== "folder" || t.folder === folderId) && this.inScope(t, { mailboxId, domain }) && (!unread || t.unreadCount > 0))
      .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt) || b.id.localeCompare(a.id));
    // Keyset, as the contract (api.md §Pagination): the cursor is the last row's (lastMessageAt, id).
    const after = cursor ? (JSON.parse(atob(cursor)) as { at: string; id: string }) : null;
    const rest = after ? all.filter((t) => t.lastMessageAt < after.at || (t.lastMessageAt === after.at && t.id < after.id)) : all;
    const page = rest.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rest.length > limit && last ? btoa(JSON.stringify({ at: last.lastMessageAt, id: last.id })) : null;
    return { items: page.map(strip), nextCursor };
  }
  /**
   * A stand-in for `GET /search` (the fake api and the e2e mock): every word, without diacritics and case, must be in
   * the subject, snippet, a sender's name or address; operators are not understood; Trash and Spam are left out as by
   * the api; `view` (TASK-080) keeps only the threads that view lists. The real language is tested against the api
   * (`apps/api/src/search`).
   */
  search({ q, mailboxId, domain, view, folderId, cursor, limit = 50 }: SearchQuery): Page<ThreadSummary> {
    const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    const words = fold(q).split(/\s+/).filter(Boolean);
    if (!words.length) return { items: [], nextCursor: null };
    const hits = this.threads.filter((t) => {
      if (!this.inScope(t, { mailboxId, domain })) return false;
      if (view ? !inView(view, t) || (view === "folder" && t.folder !== folderId) : t.location === "trash" || t.location === "junk") return false;
      const text = fold([t.subject ?? "", t.snippet ?? "", ...t.participants.flatMap((p) => [p.name ?? "", p.address])].join(" "));
      return words.every((w) => text.includes(w));
    });
    return this.page(hits, cursor, limit);
  }
  private page(rows: StoredThread[], cursor: string | null | undefined, limit: number): Page<ThreadSummary> {
    const all = [...rows].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt) || b.id.localeCompare(a.id));
    const after = cursor ? (JSON.parse(atob(cursor)) as { at: string; id: string }) : null;
    const rest = after ? all.filter((t) => t.lastMessageAt < after.at || (t.lastMessageAt === after.at && t.id < after.id)) : all;
    const page = rest.slice(0, limit);
    const last = page.at(-1);
    const nextCursor = rest.length > limit && last ? btoa(JSON.stringify({ at: last.lastMessageAt, id: last.id })) : null;
    return { items: page.map(strip), nextCursor };
  }
  detail(id: string): ThreadDetail | null {
    const t = this.threads.find((x) => x.id === id);
    return t ? fixtureDetail(t, this.unsubscribed) : null;
  }
  message(id: string): MessageMeta | null {
    for (const t of this.threads) {
      const m = fixtureDetail(t, this.unsubscribed).messages.find((x) => x.id === id);
      if (m) return m;
    }
    return null;
  }
  /**
   * `POST /messages/actions` with star / unstar (TASK-082): only those messages change; the thread is starred while any
   * of its messages is. Unknown message → throws.
   */
  starMessages(messageIds: string[], star: boolean): MessageMeta[] {
    const owners = messageIds.map((id) => this.threads.find((t) => fixtureDetail(t).messages.some((m) => m.id === id)));
    if (owners.some((t) => !t)) throw new Error("not_found");
    for (const t of new Set(owners as StoredThread[])) {
      const ids = new Set(fixtureDetail(t).messages.filter((m) => m.flagged).map((m) => m.id));
      for (const id of messageIds) if (fixtureDetail(t).messages.some((m) => m.id === id)) {
        if (star) ids.add(id);
        else ids.delete(id);
      }
      t.flaggedIds = [...ids];
      t.flagged = ids.size > 0;
    }
    return messageIds.map((id) => this.message(id)!);
  }
  /** Messages the user unsubscribed from (TASK-061): message id → when and how. */
  readonly unsubscribed = new Map<string, { at: string; via: UnsubscribeMethod }>();
  /** `POST /messages/:id/unsubscribe` as the api answers it; null: unknown message, "none": nothing to unsubscribe from. */
  unsubscribe(messageId: string, now = Date.now()): { via: UnsubscribeMethod; unsubscribedAt: string } | "none" | null {
    const m = this.message(messageId);
    if (!m) return null;
    if (!m.unsubscribe) return "none";
    const done = this.unsubscribed.get(messageId) ?? { at: new Date(now).toISOString(), via: m.unsubscribe.method };
    this.unsubscribed.set(messageId, done);
    return { via: done.via, unsubscribedAt: done.at };
  }
  /** Reply reminders (TASK-064): thread id → reminder id and days since the user's message (fake api and e2e mock). */
  readonly nudged = new Map<string, { id: string; days: number }>();
  /** `GET /nudges`: the reminders of threads outside Trash and Spam, in scope, newest first (as the api answers). */
  nudges(scope: { mailboxId?: string | undefined; domain?: string | undefined }, now = Date.now()): Nudge[] {
    return [...this.nudged].flatMap(([threadId, n], i) => {
      const t = this.threads.find((x) => x.id === threadId);
      if (!t || t.location === "trash" || t.location === "junk" || !this.inScope(t, scope)) return [];
      const last = fixtureDetail(t).messages.filter((m) => !m.draft).at(-1)!;
      return [{ id: n.id, messageId: last.id, sentAt: new Date(now - n.days * 86_400_000).toISOString(), dueAt: new Date(now - i * 60_000).toISOString(), thread: strip(t) }];
    });
  }
  /** `PUT /nudges/:id/dismissal`; false = unknown. */
  dismissNudge(id: string): boolean {
    for (const [threadId, n] of this.nudged) if (n.id === id) return this.nudged.delete(threadId);
    return false;
  }
  /** Undo snapshots (ADR-031): token → the earlier value of each field the action changed; single use. */
  readonly snapshots = new Map<string, { id: string; fields: Partial<Pick<StoredThread, "location" | "folder" | "unreadCount" | "flagged" | "snoozedUntil" | "wokeAt" | "lastMessageAt">> }[]>();
  /** User folders (TASK-067), as `POST /folders` made them; none at first. */
  readonly userFolders: UserFolder[] = [];
  private folderSeq = 0;
  private undoSeq = 0;
  /** `POST /threads/actions` as the api answers it: the new state and an undo token when something changed. */
  perform(threadIds: string[], action: ThreadAction, now = Date.now(), messageIds?: string[]): ActionResult {
    if (action === "deleteForever") return { items: this.expunge(threadIds), undo: null };
    if (action === "discardDrafts") return { items: this.discard(threadIds), undo: null };
    const before = threadIds.map((id) => this.threads.find((t) => t.id === id)).filter((t): t is StoredThread => !!t).map((t) => ({ ...t }));
    const items = action === "markRead" && messageIds ? this.readMessages(threadIds, messageIds) : this.act(threadIds, action);
    // As the api (ADR-082): taking a conversation out of the Inbox closes its reply reminder.
    if (action === "archive" || action === "trash" || action === "spam") for (const id of threadIds) this.nudged.delete(id);
    const changed = before.flatMap((b) => {
      const after = this.threads.find((t) => t.id === b.id)!;
      const fields: Partial<Pick<StoredThread, "location" | "folder" | "unreadCount" | "flagged" | "snoozedUntil">> = {};
      if (after.location !== b.location || after.folder !== b.folder) Object.assign(fields, { location: b.location, folder: b.folder ?? null });
      if (after.unreadCount !== b.unreadCount) fields.unreadCount = b.unreadCount;
      if (after.flagged !== b.flagged) fields.flagged = b.flagged;
      if ((after.snoozedUntil ?? null) !== (b.snoozedUntil ?? null)) fields.snoozedUntil = b.snoozedUntil ?? null;
      return Object.keys(fields).length ? [{ id: b.id, fields }] : [];
    });
    if (!changed.length) return { items, undo: null };
    const token = `undo-${++this.undoSeq}`;
    this.snapshots.set(token, changed);
    return { items, undo: { token, expiresAt: new Date(now + 600_000).toISOString() } };
  }
  /**
   * Snooze (TASK-059) as the api answers it: `until` hides the threads from the Inbox until then, null unsnoozes them (back
   * on top of the Inbox: the fixture moves `lastMessageAt` to now, as the api's wake time sorts). Trash and spam end a
   * snooze in the api; the fixture's `act` does the same.
   */
  snooze(threadIds: string[], until: string | null, now = Date.now()): ActionResult {
    const found = threadIds.map((id) => this.threads.find((t) => t.id === id));
    if (found.some((t) => !t)) throw new Error("not_found");
    const changed = (found as StoredThread[]).filter((t) => (t.snoozedUntil ?? null) !== until);
    const snapshot = changed.map((t) => ({ id: t.id, fields: { snoozedUntil: t.snoozedUntil ?? null, wokeAt: t.wokeAt, lastMessageAt: t.lastMessageAt } }));
    for (const t of changed) {
      if (!until) t.lastMessageAt = new Date(now).toISOString();
      t.wokeAt = until ? null : new Date(now).toISOString();
      t.snoozedUntil = until;
    }
    const items = (found as StoredThread[]).map(strip);
    if (!snapshot.length) return { items, undo: null };
    const token = `undo-${++this.undoSeq}`;
    this.snapshots.set(token, snapshot);
    return { items, undo: { token, expiresAt: new Date(now + 600_000).toISOString() } };
  }
  /** The worker's wake (TASK-059): due snoozes end, the thread comes back unread and on top. */
  wakeDue(now = Date.now()): number {
    let woken = 0;
    for (const t of this.threads) {
      if (!t.snoozedUntil || Date.parse(t.snoozedUntil) > now) continue;
      t.lastMessageAt = t.snoozedUntil;
      t.wokeAt = t.snoozedUntil;
      t.snoozedUntil = null;
      t.unreadCount = Math.max(1, t.unreadCount);
      woken++;
    }
    return woken;
  }
  /** `action: "restore"`: puts back only the fields the token's action changed; unknown or used → not found. */
  restore(token: string): ThreadSummary[] | "not_found" {
    const snapshot = this.snapshots.get(token);
    if (!snapshot) return "not_found";
    this.snapshots.delete(token);
    return snapshot.map(({ id, fields }) => {
      const t = this.threads.find((x) => x.id === id)!;
      Object.assign(t, fields);
      return strip(t);
    });
  }
  /**
   * Delete forever (TASK-023-1): the Trash copies go for good, nothing to undo. A fixture thread has one location, so a
   * thread in Trash goes entirely; one elsewhere is unchanged (the api keeps copies outside Trash). Answers what is left.
   */
  expunge(threadIds: string[]): ThreadSummary[] {
    const found = threadIds.map((id) => this.threads.find((t) => t.id === id));
    if (found.some((t) => !t)) throw new Error("not_found");
    this.remove((t) => t.location === "trash" && threadIds.includes(t.id));
    return (found as StoredThread[]).filter((t) => this.threads.includes(t)).map(strip);
  }
  /** Discard drafts (TASK-018h): the threads lose their drafts, nothing else changes (location, read state, star). */
  discard(threadIds: string[]): ThreadSummary[] {
    const found = threadIds.map((id) => this.threads.find((t) => t.id === id));
    if (found.some((t) => !t)) throw new Error("not_found");
    return (found as StoredThread[]).map((t) => {
      t.draftCount = 0;
      return strip(t);
    });
  }
  /**
   * A new message's draft is a conversation of its own (only that draft in it), listed in Drafts. `dropDraftThreads`
   * takes it away again once the draft is gone (sent or discarded): the api then answers 404 for that conversation.
   */
  addDraftThread(draft: { id: string; mailboxId: string; subject: string }, now = Date.now()): StoredThread {
    const thread: StoredThread = {
      id: `00000000-0000-4000-8000-${String(900_000 + this.threads.length).padStart(12, "0")}`,
      mailboxId: draft.mailboxId, subject: draft.subject || null, snippet: "", lastMessageAt: new Date(now).toISOString(), messageCount: 1, unreadCount: 0,
      draftCount: 1, flagged: false, hasAttachments: false, participants: [{ name: "Eva Zgled", address: "info@zgled-studio.si", isSelf: true }],
      folderIds: [], location: "inbox", sent: false, draftId: draft.id, snoozedUntil: null, wokeAt: null,
    };
    this.threads.push(thread);
    return thread;
  }
  dropDraftThreads(exists: (draftId: string) => boolean): number {
    return this.remove((t) => !!t.draftId && !exists(t.draftId));
  }
  /** Messages in Trash (one mailbox's or all), the count the api gives as Trash's `totalCount` (TASK-023-1). */
  trashMessages(mailboxId?: string): number {
    return this.threads.filter((t) => t.location === "trash" && (!mailboxId || t.mailboxId === mailboxId)).reduce((n, t) => n + t.messageCount, 0);
  }
  /** `GET /views` from the fixtures, Trash's total following the store. */
  viewCounts(): ViewCount[] {
    return fixtureViews.map((v) => (v.view === "trash" ? { ...v, totalCount: this.trashMessages() } : v));
  }
  /** `POST /views/trash/empty`: every thread in Trash of one mailbox, a domain group, or all; answers how many went. */
  emptyTrash(scope: { mailboxId?: string | undefined; domain?: string | undefined } = {}): { removed: number } {
    return { removed: this.remove((t) => t.location === "trash" && this.inScope(t, scope)) };
  }
  /** `GET /threads/count` (TASK-045): the list's threads over all pages, those with unread mail, and the time. */
  count(query: ThreadQuery, now = Date.now()): { threads: number; unreadThreads: number; asOf: string } {
    const all = this.inList(query);
    return { threads: all.length, unreadThreads: all.filter((t) => t.unreadCount > 0).length, asOf: new Date(now).toISOString() };
  }
  /** `POST /threads/actions/all` (TASK-045): read or unread on every thread the list has; answers what changed. */
  markAll(action: "markRead" | "markUnread", query: ThreadQuery): { threads: number; changed: number } {
    const hit = this.inList(query).filter((t) => (action === "markRead" ? t.unreadCount > 0 : t.unreadCount === 0));
    for (const t of hit) Object.assign(t, applyAction(t, action));
    return { threads: hit.length, changed: hit.length };
  }
  private inList({ view, mailboxId, domain, unread }: ThreadQuery): StoredThread[] {
    return this.threads.filter((t) => inView(view, t) && this.inScope(t, { mailboxId, domain }) && (!unread || t.unreadCount > 0));
  }
  /** A removed mailbox's threads go with it (the api hides them at once; the worker purges them). */
  removeMailbox(mailboxId: string): number {
    return this.remove((t) => t.mailboxId === mailboxId);
  }
  private remove(match: (t: StoredThread) => boolean): number {
    const before = this.threads.length;
    const kept = this.threads.filter((t) => !match(t));
    this.threads.splice(0, this.threads.length, ...kept);
    return before - kept.length;
  }
  /**
   * `markRead` with `messageIds` (TASK-058): only those messages are read. The fixture's unread messages are the newest
   * ones of a thread, so what stays unread is counted (exact while the read ones are older than the rest, as when a
   * message arrives after the conversation was opened).
   */
  readMessages(threadIds: string[], messageIds: string[]): ThreadSummary[] {
    const found = threadIds.map((id) => this.threads.find((t) => t.id === id));
    if (found.some((t) => !t)) throw new Error("not_found");
    const read = new Set(messageIds);
    return (found as StoredThread[]).map((t) => {
      t.unreadCount = fixtureDetail(t).messages.filter((m) => !m.seen && !read.has(m.id)).length;
      return strip(t);
    });
  }
  /** A new unread message arrives in a thread (the sync brought it): the newest of the conversation. */
  arrive(threadId: string, now = Date.now()): StoredThread {
    const t = this.threads.find((x) => x.id === threadId);
    if (!t) throw new Error("not_found");
    t.messageCount += 1;
    t.unreadCount += 1;
    t.lastMessageAt = new Date(now).toISOString();
    return t;
  }
  /** `action: "move"` into a user folder (TASK-067), with an undo token as the api. */
  moveToFolder(threadIds: string[], folderId: string, now = Date.now()): ActionResult | FixtureError {
    const folder = this.userFolders.find((f) => f.id === folderId);
    const found = threadIds.map((id) => this.threads.find((t) => t.id === id));
    if (!folder || found.some((t) => !t || t.mailboxId !== folder.mailboxId)) return fail(404, "not_found", "folderId", "unknown");
    const snapshot = (found as StoredThread[]).map((t) => ({ id: t.id, fields: { location: t.location, folder: t.folder ?? null } }));
    for (const t of found as StoredThread[]) Object.assign(t, { location: "folder", folder: folderId, snoozedUntil: null });
    const token = `undo-${++this.undoSeq}`;
    this.snapshots.set(token, snapshot);
    return { items: (found as StoredThread[]).map(strip), undo: { token, expiresAt: new Date(now + 600_000).toISOString() } };
  }
  /** `POST /folders` as the api validates it (TASK-067, ADR-084): names, duplicates in any case, user-folder parents. */
  createFolder(input: { mailboxId: string; name: string; parentId?: string | null }): Folder | FixtureError {
    const parent = input.parentId ? this.userFolders.find((f) => f.id === input.parentId && f.mailboxId === input.mailboxId) : undefined;
    if (input.parentId && !parent) return fail(400, "validation_failed", "parentId", "unknown");
    const name = cleanFolderName(input.name);
    const issue = folderNameIssue(name, "/", !parent);
    if (issue) return fail(400, "validation_failed", "name", issue);
    const path = parent ? `${parent.path}/${name}` : name;
    if (this.taken(input.mailboxId, path)) return fail(409, "conflict", "folder", "folder_exists");
    const folder: UserFolder = { id: `f7000000-0000-4000-8000-${String(++this.folderSeq).padStart(12, "0")}`, mailboxId: input.mailboxId, name, path, parentPath: parent?.path ?? null };
    this.userFolders.push(folder);
    return this.folderDto(folder);
  }
  renameFolder(id: string, rawName: string): Folder | FixtureError {
    const folder = this.userFolders.find((f) => f.id === id);
    if (!folder) return fail(404, "not_found", "id", "unknown");
    const name = cleanFolderName(rawName);
    const issue = folderNameIssue(name, "/", folder.parentPath === null);
    if (issue) return fail(400, "validation_failed", "name", issue);
    const path = folder.parentPath ? `${folder.parentPath}/${name}` : name;
    if (this.taken(folder.mailboxId, path, id)) return fail(409, "conflict", "folder", "folder_exists");
    const old = folder.path;
    for (const f of this.userFolders.filter((x) => x.mailboxId === folder.mailboxId && x.path.startsWith(`${old}/`))) {
      f.path = `${path}${f.path.slice(old.length)}`;
      f.parentPath = `${path}${f.parentPath!.slice(old.length)}`;
    }
    Object.assign(folder, { name, path });
    return this.folderDto(folder);
  }
  /** Only an empty folder without subfolders (ADR-084). */
  deleteFolder(id: string): true | FixtureError {
    const folder = this.userFolders.find((f) => f.id === id);
    if (!folder) return fail(404, "not_found", "id", "unknown");
    if (this.userFolders.some((f) => f.mailboxId === folder.mailboxId && f.parentPath === folder.path)) return fail(409, "conflict", "folder", "folder_has_subfolders");
    if (this.threads.some((t) => t.location === "folder" && t.folder === id)) return fail(409, "conflict", "folder", "folder_not_empty");
    this.userFolders.splice(this.userFolders.indexOf(folder), 1);
    return true;
  }
  folderDto(f: UserFolder): Folder {
    const here = this.threads.filter((t) => t.location === "folder" && t.folder === f.id);
    return { ...f, delimiter: "/", specialUse: null, manageable: true, unreadCount: here.filter((t) => t.unreadCount > 0).length, totalCount: here.length };
  }
  private taken(mailboxId: string, path: string, except?: string): boolean {
    const roles = ["INBOX", "Drafts", "Sent", "Archive", "Junk", "Trash"];
    return roles.some((r) => folderNameKey(r) === folderNameKey(path)) || this.userFolders.some((f) => f.id !== except && f.mailboxId === mailboxId && folderNameKey(f.path) === folderNameKey(path));
  }
  act(threadIds: string[], action: ThreadAction): ThreadSummary[] {
    const found = threadIds.map((id) => this.threads.find((t) => t.id === id));
    if (found.some((t) => !t)) throw new Error("not_found");
    return (found as StoredThread[]).map((t) => {
      Object.assign(t, applyAction(t, action));
      // A thread's star or unstar takes all its messages, as the api does.
      if (action === "star" || action === "unstar") delete t.flaggedIds;
      const target = MOVES[action];
      if (target) t.location = target;
      if (target === "trash" || target === "junk") t.snoozedUntil = null;
      return strip(t);
    });
  }
}

/** One folder per location: the fixture thread lives in one place, so its folder id says where it is. */
const folderOf = (location: Location) => `f0000000-0000-4000-8000-${location.padEnd(12, "0")}`;

function strip(thread: StoredThread): ThreadSummary {
  const summary: Partial<StoredThread> = { ...thread };
  summary.folderIds = [thread.location === "folder" && thread.folder ? thread.folder : folderOf(thread.location)];
  delete summary.location;
  delete summary.folder;
  delete summary.sent;
  delete summary.flaggedIds;
  // The api names the wake only while the conversation is still in the Inbox (TASK-075).
  if (thread.location !== "inbox") summary.wokeAt = null;
  return summary as ThreadSummary;
}

/** A pixel served by the e2e mock for proxied images (1×1 transparent PNG). */
export const PIXEL_PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const ME_ADDR = { name: "Eva Zgled", address: "info@zgled-studio.si" };

/** Cc of the middle messages of the long fixture thread. */
const ccOf = (k: number) => (k === 1 ? [{ name: "Peter Novak", address: "peter@primer.si" }] : k === 2 ? [{ name: "Peter Novak", address: "peter@primer.si" }, { name: null, address: "ana@primer.si" }] : []);

/** List-Unsubscribe of the senders that are mailing lists (TASK-061): one of each method. */
const UNSUBSCRIBE_OF: Record<string, Pick<Unsubscribe, "method" | "url" | "address">> = {
  "narocila@polica-primer.si": { method: "one_click", url: null, address: null },
  "obvestila@kurir-primer.si": { method: "mailto", url: null, address: "odjava@kurir-primer.si" },
  "info@kd-primer.si": { method: "link", url: "https://kd-primer.si/odjava?u=fixture", address: null },
};

/** Messages of a stored thread, oldest first; the last one carries the thread's snippet. Synthetic. */
export function fixtureDetail(t: StoredThread, unsubscribed: ReadonlyMap<string, { at: string; via: UnsubscribeMethod }> = new Map()): ThreadDetail {
  const from = t.participants[0]!;
  const messages: MessageMeta[] = Array.from({ length: t.messageCount }, (_, k) => {
    const last = k === t.messageCount - 1;
    const draft = last && t.draftCount > 0;
    const self = draft || (!last && k % 2 === 1);
    const at = new Date(Date.parse(t.lastMessageAt) - (t.messageCount - 1 - k) * 86_400_000).toISOString();
    const id = `10000000-0000-4000-8000-${t.id.slice(-8)}${String(k).padStart(4, "0")}`;
    const list = self ? undefined : UNSUBSCRIBE_OF[from.address];
    const done = unsubscribed.get(id);
    return {
      id,
      threadId: t.id,
      from: self ? ME_ADDR : { name: from.name, address: from.address },
      to: [self ? { name: from.name, address: from.address } : ME_ADDR],
      cc: t.id.endsWith(String(1000 + LONG_THREAD)) ? ccOf(k) : [],
      bcc: [],
      replyTo: [],
      sentAt: at,
      receivedAt: at,
      seen: !(t.unreadCount > 0 && k >= t.messageCount - t.unreadCount),
      flagged: t.flaggedIds ? t.flaggedIds.includes(id) : last && t.flagged,
      answered: false,
      draft,
      draftId: draft ? (t.draftId ?? FIXTURE_DRAFT_ID) : null,
      isSelf: self,
      ownCopy: self,
      unsubscribe: list ? { ...list, unsubscribedAt: done?.at ?? null, unsubscribedVia: done?.via ?? null } : null,
      snippet: draft ? "Hvala za zapisnik. Dodala bi še …" : last ? t.snippet : self ? "Hvala, se slišimo." : "Pošiljam še nekaj podrobnosti.",
      bodyState: "fetched",
      hasRemoteImages: last && t.id.endsWith("1000"),
      attachments: last && t.hasAttachments
        ? [{
            id: `20000000-0000-4000-8000-${t.id.slice(-12)}`, filename: "Ponudba_v2.pdf", mime: "application/pdf", size: 254_000, inline: false, contentId: null,
            downloadUrl: `/api/v1/attachments/20000000-0000-4000-8000-${t.id.slice(-12)}/content?disposition=attachment&t=fixture-token`,
            previewUrl: null,
            previewKind: "pdf" as const,
          },
          ...(t.flagged
            ? [{
                id: `30000000-0000-4000-8000-${t.id.slice(-12)}`, filename: "Tloris.png", mime: "image/png", size: 48_200, inline: false, contentId: null,
                downloadUrl: `/api/v1/attachments/30000000-0000-4000-8000-${t.id.slice(-12)}/content?disposition=attachment&t=fixture-token`,
                previewUrl: `/api/v1/attachments/30000000-0000-4000-8000-${t.id.slice(-12)}/content?disposition=inline&t=fixture-token`,
                previewKind: "image" as const,
              }]
            : [])]
        : [],
    };
  });
  return { id: t.id, mailboxId: t.mailboxId, subject: t.subject, folderIds: [t.location === "folder" && t.folder ? t.folder : folderOf(t.location)], snoozedUntil: t.snoozedUntil ?? null, wokeAt: t.location === "inbox" ? t.wokeAt : null, messages };
}

/** Body of a fixture message: the first thread's latest message is HTML with a remote image; the rest is text. */
export function fixtureBody(meta: MessageMeta, images: "blocked" | "shown", origin = ""): MessageBody {
  if (!meta.hasRemoteImages)
    return { state: "fetched", html: null, text: `Pozdravljeni,\n\n${meta.snippet ?? ""}\n\nLep pozdrav`, remoteImages: 0, truncated: false };
  const img = images === "shown"
    ? `<img src="${origin}/api/v1/img/fixture-token" alt="Tloris pisarne" width="120" height="80">`
    : `<img data-dt-src="https://sledilnik.primer.si/p.png" alt="Tloris pisarne" width="120" height="80">`;
  return {
    state: "fetched",
    text: null,
    html: `<p>Pozdravljeni,</p><p>v prilogi je nova različica ponudbe. Sejna miza je zdaj krajša za 40&nbsp;cm, zato se rok dobave skrajša na tri tedne.</p><p>${img}</p><p>Podrobnosti so na <a href="https://notranje-oprema.primer.si/ponudba" target="_blank" rel="noopener noreferrer nofollow">spletni strani</a>.</p><p>Lep pozdrav,<br>Mojca</p>`,
    remoteImages: 1,
    truncated: false,
  };
}

/** An api error as data: the fake throws it as `ApiError`, the e2e mock answers it as JSON. */
export interface FixtureError {
  status: number;
  code: string;
  details: { field: string; issue: string }[];
}
const fail = (status: number, code: string, field: string, issue: string): FixtureError => ({ status, code, details: [{ field, issue }] });

/** Domains with a preconfigured server profile in the fixtures; any other domain needs `manual`. */
export const KNOWN_DOMAINS = ["zgled-studio.si", "primer.si"];
/** The only password the fixture servers accept for a new mailbox or a new password. */
export const FIXTURE_MAILBOX_PASSWORD = "pravilno-geslo";

/**
 * The user's mailboxes with the add / new-password rules of TASK-007b (api.md §Account), for the fake api and the e2e
 * mock. A new mailbox is `syncing` and turns `ok` after `syncAfter` reads of the list (the worker's first sync).
 */
export class MailboxStore {
  readonly mailboxes: Mailbox[];
  private readonly pending = new Map<string, number>();
  private seq = 0;
  constructor(initial: Mailbox[], private readonly syncAfter = 2) {
    this.mailboxes = initial.map((m) => ({ ...m }));
  }
  list(): Mailbox[] {
    for (const [id, left] of this.pending) {
      if (left > 1) this.pending.set(id, left - 1);
      else {
        this.pending.delete(id);
        const m = this.mailboxes.find((x) => x.id === id);
        if (m) Object.assign(m, { syncState: "ok", lastSyncedAt: new Date().toISOString() });
      }
    }
    return this.mailboxes.map((m) => ({ ...m }));
  }
  /**
   * "Preveri novo pošto" (TASK-071): the mailboxes in sync are checked by the next list (their `lastSyncedAt` becomes
   * now); paused ones (`syncState: "error"`) are listed in `paused`. Another user's mailbox: 404.
   */
  syncNow(mailboxId?: string): SyncNow | FixtureError {
    if (mailboxId && !this.mailboxes.some((m) => m.id === mailboxId)) return fail(404, "not_found", "mailboxId", "unknown");
    const asked = this.mailboxes.filter((m) => !mailboxId || m.id === mailboxId);
    const active = asked.filter((m) => m.syncState !== "error");
    for (const m of active) if (!this.pending.has(m.id)) this.pending.set(m.id, 1);
    return { requestedAt: new Date().toISOString(), mailboxIds: active.map((m) => m.id), paused: asked.filter((m) => m.syncState === "error").map((m) => m.id), coalesced: false };
  }
  /** Test hook (e2e): a sync-now that has not run yet keeps the old `lastSyncedAt`. */
  unpend(ids: readonly string[]): void {
    for (const id of ids) this.pending.delete(id);
  }
  private hostIssue(host: string): string | null {
    if (host === "localhost" || host.endsWith(".local")) return "not_allowed";
    if (/^[\d.]+$/.test(host) || host.includes(":") || !host.includes(".")) return "invalid";
    if (host.endsWith(".invalid")) return "unresolvable";
    return null;
  }
  add(input: AddMailboxInput): Mailbox | FixtureError {
    const email = input.email.trim().toLowerCase();
    const at = email.lastIndexOf("@");
    if (at < 1 || at === email.length - 1) return fail(400, "validation_failed", "email", "invalid");
    if (this.mailboxes.length >= 30) return fail(400, "validation_failed", "email", "too_many_mailboxes");
    const known = KNOWN_DOMAINS.includes(email.slice(at + 1));
    if (known && input.manual) return fail(400, "validation_failed", "email", "known_server");
    if (!known && !input.manual) return fail(400, "validation_failed", "server", "unknown_server");
    if (input.manual) {
      const knownHost = (h: string) => KNOWN_DOMAINS.some((d) => h === d || h.endsWith(`.${d}`));
      if (knownHost(input.manual.imap.host) || knownHost(input.manual.smtp.host)) return fail(400, "validation_failed", "manual", "known_server");
      if (input.manual.username && KNOWN_DOMAINS.some((d) => input.manual!.username!.toLowerCase().endsWith(`@${d}`)))
        return fail(400, "validation_failed", "manual.username", "known_server");
      for (const side of ["imap", "smtp"] as const) {
        const issue = this.hostIssue(input.manual[side].host);
        if (issue) return fail(400, "validation_failed", `manual.${side}.host`, issue);
      }
      if (input.manual.imap.host.startsWith("nedosegljiv.")) return fail(503, "unavailable", "imap", "unreachable");
    }
    if (input.password !== FIXTURE_MAILBOX_PASSWORD) return fail(400, "validation_failed", "password", "invalid_credentials");
    if ((this.removing.get(email) ?? 0) > Date.now()) return fail(409, "conflict", "email", "removing");
    if (this.mailboxes.some((m) => m.address.toLowerCase() === email)) return fail(409, "conflict", "email", "already_added");
    const id = `00000000-0000-4000-8000-${String(900 + ++this.seq).padStart(12, "0")}`;
    const mailbox: Mailbox = { id, address: email, displayName: input.displayName ?? null, syncState: "syncing", lastSyncedAt: null, isPrimary: false, signIn: false, manual: !!input.manual, cachePurged: false };
    this.mailboxes.push(mailbox);
    this.pending.set(id, this.syncAfter);
    return { ...mailbox };
  }
  /** Addresses removed a moment ago (TASK-023-2): adding one again answers 409 `email`/`removing` until the purge ends. */
  private readonly removing = new Map<string, number>();
  /** `DELETE /mailboxes/:id`: never the primary (409 `id`/`primary_mailbox`); unknown or removed → 404. */
  remove(id: string, purgeMs = 5_000): true | FixtureError {
    const m = this.mailboxes.find((x) => x.id === id);
    if (!m) return fail(404, "not_found", "id", "not_found");
    if (m.isPrimary) return fail(409, "conflict", "id", "primary_mailbox");
    // An earlier primary can go: its address stops signing in (TASK-036).
    this.mailboxes.splice(this.mailboxes.indexOf(m), 1);
    this.pending.delete(id);
    this.removing.set(m.address.toLowerCase(), Date.now() + purgeMs);
    return true;
  }
  /**
   * `POST /mailboxes/:id/primary` (TASK-036): refusals without a password test first (already primary, manual), then the
   * password; the old primary stays a sign-in identity. `sign_in_taken` is not modelled (the e2e mock forces it).
   */
  makePrimary(id: string, password: string): Mailbox | FixtureError {
    const m = this.mailboxes.find((x) => x.id === id);
    if (!m) return fail(404, "not_found", "id", "not_found");
    if (m.isPrimary) return fail(409, "conflict", "id", "already_primary");
    if (m.manual) return fail(409, "conflict", "id", "not_sign_in_server");
    if (password !== FIXTURE_MAILBOX_PASSWORD) return fail(400, "validation_failed", "password", "invalid_credentials");
    for (const other of this.mailboxes) if (other.isPrimary) other.isPrimary = false;
    Object.assign(m, { isPrimary: true, signIn: true, syncState: m.syncState === "error" ? "ok" : m.syncState });
    return { ...m };
  }
  update(id: string, input: { password?: string; displayName?: string | null }): Mailbox | FixtureError {
    const m = this.mailboxes.find((x) => x.id === id);
    if (!m) return fail(404, "not_found", "id", "not_found");
    if (input.password !== undefined) {
      if (input.password !== FIXTURE_MAILBOX_PASSWORD) return fail(400, "validation_failed", "password", "invalid_credentials");
      Object.assign(m, { syncState: "ok", lastSyncedAt: new Date().toISOString() });
    }
    // As the api (TASK-037): one line only, trimmed, empty is no name.
    if (typeof input.displayName === "string" && /[\p{Cc}\u2028\u2029]/u.test(input.displayName)) return fail(400, "validation_failed", "displayName", "single_line");
    if (input.displayName !== undefined) m.displayName = input.displayName?.trim() || null;
    return { ...m };
  }
  /** Signatures set in this session (TASK-041); the others are `fixtureSignature`'s. */
  readonly signatures = new Map<string, Signature>();
  signature(id: string): Signature | FixtureError {
    if (!this.mailboxes.some((x) => x.id === id)) return fail(404, "not_found", "id", "not_found");
    return fixtureSignature(this.mailboxes, id, this.signatures);
  }
  /**
   * As the api: blank HTML is no signature, over 10 240 (simple) or 32 768 (HTML) bytes is 400 `html`/`too_large`, the
   * mode and options left out stay. `clean` stands in for the api's sanitiser (the e2e mock passes the real one; the
   * in-browser fake only trims).
   */
  setSignature(id: string, input: SignatureInput, clean: SignatureCleaner = trimOnly): Signature | FixtureError {
    const current = this.signature(id);
    if ("status" in current) return current;
    const mode = input.mode ?? current.mode;
    const cleaned = input.html ? clean(input.html, mode).html : "";
    const html = cleaned && !/^(\s|<p>(\s|&nbsp;|<br\s*\/?>)*<\/p>)*$/.test(cleaned) ? cleaned : null;
    if (html && new TextEncoder().encode(html).length > (mode === "html" ? 32_768 : 10_240)) return fail(400, "validation_failed", "html", "too_large");
    const next: Signature = { html, mode, onNew: input.onNew ?? current.onNew, onReply: input.onReply ?? current.onReply };
    this.signatures.set(id, next);
    return { ...next };
  }
  /** As `POST /mailboxes/:id/signature/preview`: what `setSignature` would store, nothing stored. */
  previewSignature(id: string, html: string, mode: SignatureMode, clean: SignatureCleaner = trimOnly): SignaturePreview | FixtureError {
    const current = this.signature(id);
    if ("status" in current) return current;
    const out = clean(html, mode);
    return { html: out.html, bytes: new TextEncoder().encode(out.html).length, maxBytes: mode === "html" ? 32_768 : 10_240, removed: mode === "html" ? out.removed : null };
  }
}

/**
 * One mailbox's role folders with counts that follow the store (threads stand in for messages), as
 * `GET /folders?mailboxId` answers them; ids are stable per mailbox and role.
 */
export function fixtureFolders(mailboxId: string, store: ThreadStore): Folder[] {
  const roles = ["inbox", "drafts", "sent", "archive", "junk", "trash"] as const;
  const own = store.userFolders.filter((f) => f.mailboxId === mailboxId).map((f) => store.folderDto(f));
  return [...roles.map((role, i): Folder => ({
    id: `f${String(i)}${mailboxId.slice(2)}`,
    mailboxId,
    name: role === "inbox" ? "INBOX" : role[0]!.toUpperCase() + role.slice(1),
    path: role === "inbox" ? "INBOX" : role[0]!.toUpperCase() + role.slice(1),
    parentPath: null,
    delimiter: "/",
    specialUse: role,
    manageable: false,
    unreadCount: role === "drafts" ? 0 : store.list({ view: role, mailboxId, unread: true, limit: 1000 }).items.length,
    totalCount: role === "trash" ? store.trashMessages(mailboxId) : store.list({ view: role, mailboxId, limit: 1000 }).items.length,
  })), ...own];
}

/** A user folder of the fixture store (TASK-067); `/` is its delimiter. */
export interface UserFolder {
  id: string;
  mailboxId: string;
  name: string;
  path: string;
  parentPath: string | null;
}

/** Synthetic address book of the fake api and the e2e mock (TASK-039); best first, as the api answers. */
export const fixtureContacts: ContactSuggestion[] = [
  { address: "ana.novak@primer.example.test", name: "Ana Novak" },
  { address: "zan.kovac@primer.example.test", name: "Žan Kovač" },
  { address: "anja.zupan@primer.example.test", name: "Anja Zupan" },
  { address: "borut.ana@primer.example.test", name: "Borut Ana" },
  { address: "marko@drugje.example.test", name: null },
  { address: "dora.horvat@delo.example.test", name: "Dora Horvat" },
  { address: "ales.kos@delo.example.test", name: "Aleš Kos" },
  { address: "alenka.golob@delo.example.test", name: "Alenka Golob" },
  { address: "alja.mlakar@delo.example.test", name: "Alja Mlakar" },
  { address: "alojz.rep@delo.example.test", name: "Alojz Rep" },
  { address: "ambroz.vidmar@delo.example.test", name: "Ambrož Vidmar" },
];

const fold = (text: string) => text.normalize("NFD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The api's matching rule on a list: the start of the address or of any word of the name, ignoring case and accents. */
export function matchContacts(list: readonly ContactSuggestion[], q: string, limit = 8): ContactSuggestion[] {
  const address = q.trim().toLowerCase();
  const word = fold(q);
  if (!address) return [];
  return list.filter((c) => c.address.startsWith(address) || (word !== "" && ` ${fold(c.name ?? "")}`.includes(` ${word}`))).slice(0, limit);
}

/** The draft behind the fixture thread with `draftCount: 1` (a reply in progress). */
export const FIXTURE_DRAFT_ID = "40000000-0000-4000-8000-000000000001";

/** The api's signature cleaning, or a stand-in for it (TASK-041b). */
export type SignatureCleaner = (html: string, mode: SignatureMode) => { html: string; removed: NonNullable<SignaturePreview["removed"]> };
const NOTHING_REMOVED = { tags: [], attributes: [], styles: [], images: 0, links: 0 };
/** The in-browser fake has no sanitiser: it only trims (the e2e mock uses the real one). */
const trimOnly: SignatureCleaner = (html) => ({ html: html.trim(), removed: NOTHING_REMOVED });

/** The fixture signature of the first mailbox (synthetic). */
export const FIXTURE_SIGNATURE = "<p>Eva Zgled<br>Zgled studio</p>";

/** A mailbox's signature as `GET /mailboxes/:id/signature` answers it: the first mailbox has one, the others none. */
export function fixtureSignature(mailboxes: Mailbox[], id: string, stored?: ReadonlyMap<string, Signature>): Signature {
  return stored?.get(id) ?? { html: mailboxes[0]?.id === id ? FIXTURE_SIGNATURE : null, mode: "simple", onNew: true, onReply: true };
}

export function fixtureIdentities(now: number, mailboxes: Mailbox[] = fixtureMailboxes(now), signatures?: ReadonlyMap<string, Signature>): Identity[] {
  return mailboxes.map((m, i) => {
    const sig = fixtureSignature(mailboxes, m.id, signatures);
    return { mailboxId: m.id, address: m.address, displayName: m.displayName, isDefault: i === 0, signatureHtml: sig.html, signatureMode: sig.mode, signatureOnNew: sig.onNew, signatureOnReply: sig.onReply };
  });
}

/** In-memory drafts and uploads with the api's version rule (PUT with another version → conflict). */
/** A stored attachment; a forwarded copy turns ready at `readyAt` (the worker's IMAP fetch) unless it `fails`. */
type StoredAttachment = DraftAttachment & { readyAt?: number; fails?: string };

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export class DraftStore {
  readonly drafts = new Map<string, Draft>();
  readonly uploads = new Map<string, StoredAttachment>();
  /** Forwarded copies are ready this long after the forward (TASK-018d). */
  forwardMs = 1500;
  /** Copies of attachments with these file names fail (`unavailable`) instead of turning ready. */
  readonly forwardFails = new Set<string>();
  private seq = 0;
  constructor(private readonly now: () => number, mailboxId: string) {
    const at = new Date(now() - 3_600_000).toISOString();
    this.drafts.set(FIXTURE_DRAFT_ID, {
      id: FIXTURE_DRAFT_ID, mailboxId, version: 3, replyToMessageId: null, forwardOfMessageId: null,
      to: [{ name: "Eva Kos", address: "eva.kos@zgled-studio.si" }], cc: [], bcc: [],
      subject: "Re: Zapisnik sestanka", html: "<p>Hvala za zapisnik. Dodala bi še …</p>", text: "Hvala za zapisnik. Dodala bi še …",
      attachmentIds: [], attachments: [], forwardedHtml: "", forwardedText: "", createdAt: at, updatedAt: at,
    });
  }
  /** The attachment as the api reports it now. */
  private current(u: StoredAttachment): DraftAttachment {
    const { readyAt, fails, ...a } = u;
    if (a.state !== "pending" || readyAt === undefined || this.now() < readyAt) return a;
    return fails ? { ...a, state: "failed", errorCode: fails } : { ...a, state: "ready" };
  }
  private withAttachments(d: Draft): Draft {
    return { ...d, attachments: d.attachmentIds.map((id) => this.current(this.uploads.get(id)!)) };
  }
  private fill(base: Pick<Draft, "id" | "version" | "createdAt" | "forwardedHtml" | "forwardedText">, input: DraftInput): Draft {
    const attachments = input.attachmentIds.map((id) => {
      const u = this.uploads.get(id);
      if (!u) throw new Error("unknown_upload");
      return this.current(u);
    });
    return {
      ...base,
      mailboxId: input.mailboxId,
      replyToMessageId: input.replyToMessageId ?? null,
      forwardOfMessageId: input.forwardOfMessageId ?? null,
      to: input.to.map((a) => ({ name: a.name ?? null, address: a.address })),
      cc: input.cc.map((a) => ({ name: a.name ?? null, address: a.address })),
      bcc: input.bcc.map((a) => ({ name: a.name ?? null, address: a.address })),
      subject: input.subject, html: input.html, text: input.text,
      attachmentIds: [...input.attachmentIds], attachments,
      updatedAt: new Date(this.now()).toISOString(),
    };
  }
  get(id: string): Draft | "not_found" {
    const d = this.drafts.get(id);
    return d ? this.withAttachments(d) : "not_found";
  }
  /** POST /messages/:id/forward (TASK-018d): a draft with the forwarded part and pending copies of the files. */
  forward(meta: MessageMeta, body: MessageBody, subject: string | null, mailboxId: string, signatureHtml: string | null = null, signatureMode: SignatureMode = "simple"): Draft {
    const id = `40000000-0000-4000-8000-${String(100 + ++this.seq).padStart(12, "0")}`;
    const at = this.now();
    const ids = meta.attachments
      .filter((a) => !a.inline)
      .map((a) => {
        const copy = `50000000-0000-4000-8000-${String(++this.seq).padStart(12, "0")}`;
        this.uploads.set(copy, { id: copy, filename: a.filename ?? "attachment", mime: a.mime, size: a.size, state: "pending", errorCode: null, inline: false, readyAt: at + this.forwardMs, ...(this.forwardFails.has(a.filename ?? "") ? { fails: "unavailable" } : {}) });
        return copy;
      });
    const who = (list: { name: string | null; address: string }[]) => list.map((a) => (a.name ? `${a.name} <${a.address}>` : a.address)).join(", ");
    const lines = [`Od: ${who(meta.from ? [meta.from] : [])}`, `Datum: ${new Date(meta.sentAt ?? meta.receivedAt).toUTCString()}`, `Zadeva: ${subject ?? ""}`, `Za: ${who(meta.to)}`, ...(meta.cc.length ? [`Kp: ${who(meta.cc)}`] : [])];
    const original = body.html ? `<div class="dt-forwarded">${body.html}</div>` : `<div class="dt-forwarded" style="white-space: pre-wrap">${escapeHtml(body.text ?? "")}</div>`;
    const draft: Draft = {
      id, mailboxId, version: 1, replyToMessageId: null, forwardOfMessageId: meta.id, to: [], cc: [], bcc: [],
      subject: /^\s*(fw|fwd|posl\.?)\s*:/i.test(subject ?? "") ? subject! : `Fwd: ${(subject ?? "").replace(/^\s*((re|odg)\s*:\s*)+/i, "")}`.trim(),
      // As the api: an empty line, then the signature (TASK-041; an HTML one in its marked block, TASK-041b) and its text.
      html: `<p></p>${signatureHtml ? signatureBlock(signatureHtml, signatureMode) : ""}`, text: signatureHtml ? signatureText(signatureHtml) : "",
      forwardedHtml: `<div class="dt-forward"><div class="dt-forward-header">---------- Posredovano sporočilo ----------<br>${lines.map(escapeHtml).join("<br>")}</div><br>${original}</div>`,
      forwardedText: ["---------- Posredovano sporočilo ----------", ...lines, "", body.text ?? ""].join("\n"),
      attachmentIds: ids, attachments: [], createdAt: new Date(at).toISOString(), updatedAt: new Date(at).toISOString(),
    };
    this.drafts.set(id, draft);
    return this.withAttachments(draft);
  }
  /** Send outcomes after the undo window (TASK-019 contract): `sent`, or `failed` with an error code. */
  sendOutcome: { state: "sent" } | { state: "failed"; errorCode: string } = { state: "sent" };
  /** How long a due send stays `sending` before its outcome. */
  sendingMs = 600;
  readonly outbox = new Map<string, { id: string; draftId: string; sendAt: number; cancelled: boolean; outcome: { state: "sent" } | { state: "failed"; errorCode: string }; scheduled?: boolean }>();
  /** The outbox row as the api would report it now; a sent draft is removed (the worker deletes it). */
  outboxRow(id: string): Outbox | "not_found" {
    const row = this.outbox.get(id);
    if (!row) return "not_found";
    const t = this.now();
    const state = row.cancelled ? "cancelled" : t < row.sendAt ? "scheduled" : t < row.sendAt + this.sendingMs ? "sending" : row.outcome.state;
    if (state === "sent") this.drafts.delete(row.draftId);
    return {
      id: row.id, draftId: row.draftId, state, sendAt: new Date(row.sendAt).toISOString(),
      sentAt: state === "sent" ? new Date(row.sendAt + this.sendingMs).toISOString() : null,
      errorCode: state === "failed" && row.outcome.state === "failed" ? row.outcome.errorCode : null,
    };
  }
  /** `sending` / `sent`: the draft has an active or finished send (api: 409 with that issue). */
  frozen(draftId: string): "sending" | "sent" | null {
    for (const row of this.outbox.values()) {
      if (row.draftId !== draftId) continue;
      const r = this.outboxRow(row.id);
      if (r !== "not_found" && (r.state === "scheduled" || r.state === "sending")) return "sending";
      if (r !== "not_found" && r.state === "sent") return "sent";
    }
    return null;
  }
  /** A chosen send time as the api checks it (TASK-065): up to 60 s past is now, at most 365 days ahead. */
  private scheduleTime(at: string): number | "past" | "too_far" {
    const t = Date.parse(at);
    if (t < this.now() - 60_000) return "past";
    if (t > this.now() + 365 * 86_400_000) return "too_far";
    return Math.max(t, this.now());
  }
  /** Načrtovano: scheduled rows waiting, being sent, or failed with the draft still there and not sent again. */
  scheduledList(): ScheduledSend[] {
    const rows = [...this.outbox.values()].filter((r) => r.scheduled);
    const out: ScheduledSend[] = [];
    for (const row of rows) {
      const r = this.outboxRow(row.id);
      const d = this.drafts.get(row.draftId);
      if (r === "not_found" || !d || (r.state !== "scheduled" && r.state !== "sending" && r.state !== "failed")) continue;
      if (r.state === "failed" && rows.some((x) => x.draftId === row.draftId && x.id > row.id)) continue;
      const to = [...d.to, ...d.cc, ...d.bcc];
      out.push({ id: row.id, draftId: row.draftId, mailboxId: d.mailboxId, state: r.state, sendAt: r.sendAt, errorCode: r.errorCode, subject: d.subject, to: to.slice(0, 3).map((a) => ({ name: a.name ?? null, address: a.address })), recipients: to.length });
    }
    return out.sort((a, b) => Date.parse(a.sendAt) - Date.parse(b.sendAt));
  }
  /** A new time (or now) for a scheduled send still waiting. */
  reschedule(id: string, at: string | "now"): Outbox | "not_found" | "past" | "too_far" | "not_scheduled" | "expired" | "sending" | "sent" | "failed" | "cancelled" {
    const r = this.outboxRow(id);
    if (r === "not_found") return r;
    const time = at === "now" ? this.now() : this.scheduleTime(at);
    if (typeof time !== "number") return time;
    if (r.state !== "scheduled") return r.state;
    if (this.now() >= Date.parse(r.sendAt)) return "expired";
    const row = this.outbox.get(id)!;
    if (!row.scheduled) return "not_scheduled";
    row.sendAt = time;
    return this.outboxRow(id) as Outbox;
  }
  send(draftId: string, when: SendWhen): SendResult | "not_found" | "required" | "sending" | "sent" | "attachments_pending" | "attachments_failed" | "attachments_too_large" | "past" | "too_far" {
    const stored = this.drafts.get(draftId);
    if (!stored) return "not_found";
    const draft = this.withAttachments(stored);
    const frozen = this.frozen(draftId);
    if (frozen) return frozen;
    if (!draft.to.length && !draft.cc.length && !draft.bcc.length) return "required";
    if (draft.attachments.some((a) => a.state === "pending")) return "attachments_pending";
    if (draft.attachments.some((a) => a.state === "failed")) return "attachments_failed";
    if (draft.attachments.reduce((n, a) => n + a.size, 0) > 25 * 1024 * 1024) return "attachments_too_large";
    const sendAt = "sendAt" in when ? this.scheduleTime(when.sendAt) : this.now() + when.undoSeconds * 1000;
    if (typeof sendAt !== "number") return sendAt;
    const id = `60000000-0000-4000-8000-${String(++this.seq).padStart(12, "0")}`;
    this.outbox.set(id, { id, draftId, sendAt, cancelled: false, outcome: this.sendOutcome, scheduled: "sendAt" in when });
    return { outboxId: id, sendAt: new Date(sendAt).toISOString() };
  }
  /** Undo: only while scheduled and before sendAt, else the current state as the 409 issue. */
  cancel(id: string): true | "not_found" | "expired" | "sending" | "sent" | "failed" | "cancelled" {
    const r = this.outboxRow(id);
    if (r === "not_found") return r;
    if (r.state !== "scheduled") return r.state;
    if (this.now() >= Date.parse(r.sendAt)) return "expired";
    this.outbox.get(id)!.cancelled = true;
    return true;
  }
  create(input: DraftInput): Draft {
    const id = `40000000-0000-4000-8000-${String(100 + ++this.seq).padStart(12, "0")}`;
    const draft = this.fill({ id, version: 1, createdAt: new Date(this.now()).toISOString(), forwardedHtml: "", forwardedText: "" }, input);
    this.drafts.set(id, draft);
    return draft;
  }
  update(id: string, input: DraftInput & { version: number; dropForwarded?: boolean }): Draft | "not_found" | "conflict" | "sending" | "sent" {
    const current = this.drafts.get(id);
    if (!current) return "not_found";
    const frozen = this.frozen(id);
    if (frozen) return frozen;
    if (current.version !== input.version) return "conflict";
    const { version, dropForwarded, ...rest } = input;
    // As the api (TASK-078): the forwarded part and its inline images go, the files stay.
    if (dropForwarded) rest.attachmentIds = rest.attachmentIds.filter((a) => !this.uploads.get(a)?.inline);
    const kept = dropForwarded ? { forwardedHtml: "", forwardedText: "" } : { forwardedHtml: current.forwardedHtml, forwardedText: current.forwardedText };
    const draft = this.fill({ id, version: version + 1, createdAt: current.createdAt, ...kept }, rest);
    this.drafts.set(id, draft);
    return draft;
  }
  remove(id: string): boolean | "sending" {
    if (this.frozen(id) === "sending") return "sending";
    return this.drafts.delete(id);
  }
  upload(filename: string, mime: string, size: number): Upload {
    const id = `50000000-0000-4000-8000-${String(++this.seq).padStart(12, "0")}`;
    const upload = { id, filename, mime: mime || "application/octet-stream", size };
    this.uploads.set(id, { ...upload, state: "ready", errorCode: null, inline: false });
    return upload;
  }
}

/** A synthetic invitation (TASK-063) as the api reads it; `over` changes any field. */
export function fixtureInvitation(over: Partial<Invitation> = {}): Invitation {
  return {
    method: "REQUEST",
    attachmentId: "70000000-0000-4000-8000-000000000001",
    summary: "Pregled ponudbe za sejno sobo",
    location: "Sejna soba, 2. nadstropje",
    start: { allDay: false, at: "2026-12-16T09:00:00.000Z", local: "2026-12-16T10:00:00", timeZone: "Europe/Ljubljana", iana: "Europe/Ljubljana" },
    end: { allDay: false, at: "2026-12-16T10:00:00.000Z", local: "2026-12-16T11:00:00", timeZone: "Europe/Ljubljana", iana: "Europe/Ljubljana" },
    cancelled: false,
    organizer: { name: "Mojca Primer", address: "mojca@primer.si" },
    attendeeCount: 3,
    recurrence: null,
    occurrence: false,
    answers: [],
    canRespond: true,
    respondAs: { mailboxId: fixtureMailboxes(0)[0]!.id, address: ME_ADDR.address },
    response: null,
    ...over,
  };
}

/** Invitations of fixture messages and the answers sent through the drafts' outbox, as the api keeps them (TASK-063). */
export class InvitationStore {
  readonly invitations = new Map<string, Invitation>();
  private readonly answers = new Map<string, { partstat: ReplyPartstat; outboxId: string }[]>();
  constructor(private readonly drafts: DraftStore) {}
  /** The invitation with the latest answer whose send was not undone and did not fail. */
  get(messageId: string): Invitation | "not_found" {
    const inv = this.invitations.get(messageId);
    if (!inv) return "not_found";
    for (const a of [...(this.answers.get(messageId) ?? [])].reverse()) {
      const row = this.drafts.outboxRow(a.outboxId);
      if (row === "not_found" || row.state === "cancelled" || row.state === "failed") continue;
      return { ...inv, response: { partstat: a.partstat, state: row.state, outboxId: a.outboxId } };
    }
    return inv;
  }
  /** An answer: an earlier one still in its undo window is cancelled; the new one goes through the outbox. */
  respond(messageId: string, partstat: ReplyPartstat, undoSeconds: number): RespondResult | "not_found" | "not_invited" {
    const inv = this.invitations.get(messageId);
    if (!inv) return "not_found";
    if (!inv.canRespond || !inv.respondAs || !inv.organizer) return "not_invited";
    const list = this.answers.get(messageId) ?? [];
    for (const a of list) this.drafts.cancel(a.outboxId);
    const draft = this.drafts.create({ mailboxId: inv.respondAs.mailboxId, to: [inv.organizer], cc: [], bcc: [], subject: `${partstat}: ${inv.summary ?? ""}`, html: "", text: "", attachmentIds: [] });
    const sent = this.drafts.send(draft.id, { undoSeconds }) as SendResult;
    // Hidden like the api's: never a draft the user sees.
    this.drafts.drafts.delete(draft.id);
    list.push({ partstat, outboxId: sent.outboxId });
    this.answers.set(messageId, list);
    return { ...sent, partstat };
  }
}
