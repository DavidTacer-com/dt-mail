import type { Mailbox } from "../app/_lib/api";

/**
 * The three fixture mailboxes (they hold the fixture threads: info 2 unread, eva 1, prodaja 1) plus 12 more over six
 * domains in all. Primary: info@zgled-studio.si.
 */
export function manyMailboxes(base: Mailbox[]): Mailbox[] {
  const more = [
    "partners@zgled-studio.si",
    "Hello@Zgled-Studio.si",
    "racuni@zgled-studio.si",
    "podpora@primer.si",
    "novice@primer.si",
    "ana@vzorec.com",
    "info@vzorec.com",
    "blagajna@test-trgovina.si",
    "narocila@test-trgovina.si",
    "skladisce@test-trgovina.si",
    "office@demo.example",
    "zeta@alfa.example",
  ];
  return [...base, ...more.map((address, i) => ({ id: `00000000-0000-4000-8000-${String(104 + i).padStart(12, "0")}`, address, displayName: null, syncState: "ok" as const, lastSyncedAt: base[0]!.lastSyncedAt, isPrimary: false, signIn: false, manual: false, cachePurged: false }))];
}
