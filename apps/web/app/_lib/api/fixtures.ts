import { applyAction, type Page, type ThreadAction, type ThreadQuery, type ThreadSummary } from "./threads";
import type { Mailbox, Me, View, ViewCount } from "./types";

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
    { id: "00000000-0000-4000-8000-000000000101", address: "info@zgled-studio.si", displayName: "Zgled studio", syncState: "ok", lastSyncedAt: at(60_000) },
    { id: "00000000-0000-4000-8000-000000000102", address: "eva@zgled-studio.si", displayName: "Eva Zgled", syncState: "ok", lastSyncedAt: at(90_000) },
    { id: "00000000-0000-4000-8000-000000000103", address: "prodaja@primer.si", displayName: null, syncState: "ok", lastSyncedAt: at(120_000) },
  ];
}

export const fixtureViews: ViewCount[] = [
  { view: "inbox", unreadCount: 4, totalCount: 1284 },
  { view: "starred", unreadCount: 0, totalCount: 12 },
  { view: "sent", unreadCount: 0, totalCount: 640 },
  { view: "drafts", unreadCount: 0, totalCount: 2 },
  { view: "archive", unreadCount: 0, totalCount: 5310 },
  { view: "junk", unreadCount: 3, totalCount: 3 },
  { view: "trash", unreadCount: 0, totalCount: 41 },
];

type Location = "inbox" | "archive" | "trash" | "junk" | "sent";
interface StoredThread extends ThreadSummary {
  location: Location;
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

/** 120 synthetic threads, newest first; the first 4 unread; spread over the three fixture mailboxes. */
export function fixtureThreads(now: number): StoredThread[] {
  const boxes = fixtureMailboxes(now).map((m) => m.id);
  return Array.from({ length: 120 }, (_, i) => {
    const [name, address, subject, snippet] = SAMPLES[i % SAMPLES.length]!;
    const round = Math.floor(i / SAMPLES.length);
    const location: Location = i % 13 === 7 ? "sent" : i >= 100 ? "archive" : "inbox";
    return {
      id: `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`,
      mailboxId: boxes[i % boxes.length]!,
      subject: round ? `${subject} (${round + 1})` : subject,
      snippet,
      lastMessageAt: new Date(now - (i * 3 + 1) * 3_600_000 - i * 60_000).toISOString(),
      messageCount: 1 + (i % 3),
      unreadCount: i < 4 ? 1 : 0,
      draftCount: i === 9 ? 1 : 0,
      flagged: i % 11 === 4,
      hasAttachments: i % 4 === 0,
      participants: [{ name, address, isSelf: false }],
      folderIds: [],
      location,
    };
  });
}

const inView = (t: StoredThread, view: View) =>
  view === "starred" ? t.flagged && t.location !== "trash" : view === "drafts" ? t.draftCount > 0 : t.location === view;

/** Stateful thread store behind the fake API and the e2e mock: same filtering, paging and actions as agreed. */
export class ThreadStore {
  readonly threads: StoredThread[];
  constructor(now: number) {
    this.threads = fixtureThreads(now);
  }
  list({ view, mailboxId, unread, cursor, limit = 50 }: ThreadQuery): Page<ThreadSummary> {
    const all = this.threads
      .filter((t) => inView(t, view) && (!mailboxId || t.mailboxId === mailboxId) && (!unread || t.unreadCount > 0))
      .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt) || b.id.localeCompare(a.id));
    const start = cursor ? Number(cursor.replace(/^o/, "")) : 0;
    const items = all.slice(start, start + limit).map(strip);
    return { items, nextCursor: start + limit < all.length ? `o${start + limit}` : null };
  }
  act(threadIds: string[], action: ThreadAction): ThreadSummary[] {
    const found = threadIds.map((id) => this.threads.find((t) => t.id === id));
    if (found.some((t) => !t)) throw new Error("not_found");
    return (found as StoredThread[]).map((t) => {
      Object.assign(t, applyAction(t, action));
      const move: Partial<Record<ThreadAction, Location>> = { archive: "archive", moveToInbox: "inbox", trash: "trash", untrash: "inbox", spam: "junk", notSpam: "inbox" };
      if (move[action]) t.location = move[action]!;
      return strip(t);
    });
  }
}

function strip(thread: StoredThread): ThreadSummary {
  const summary: Partial<StoredThread> = { ...thread };
  delete summary.location;
  return summary as ThreadSummary;
}
