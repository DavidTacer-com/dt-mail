import type { ImapFlow, ListResponse } from "imapflow";
import { specialUse as nameSpecialUse } from "imapflow/lib/special-use.js";
import type { FolderSpecialUse, FolderSpecialUseSource } from "@dt-mail/db";

/** One folder as the server lists it, mapped to the `folders` columns. */
export interface ServerFolder {
  path: string;
  name: string;
  parentPath: string | null;
  delimiter: string | null;
  specialUse: FolderSpecialUse | null;
  specialUseSource: FolderSpecialUseSource | null;
  /** A further Sent folder (ADR-075): its mail is in the Sent view, but DT Mail files its own copies in the main one. */
  specialUseSecondary: boolean;
  subscribed: boolean;
  selectable: boolean;
}

/** The LIST answer cannot be trusted as the full folder set (no INBOX, duplicates): nothing is applied. */
export class IncompleteFolderListError extends Error {
  constructor(reason: string) {
    super(`folder list rejected: ${reason}`);
    this.name = "IncompleteFolderListError";
  }
}

const FLAG_TO_SPECIAL_USE: Readonly<Record<string, FolderSpecialUse>> = {
  "\\inbox": "inbox",
  "\\drafts": "drafts",
  "\\sent": "sent",
  "\\trash": "trash",
  "\\junk": "junk",
  "\\archive": "archive",
  "\\all": "all",
  "\\flagged": "flagged",
};

/**
 * Maps imapflow's LIST entries to folder rows.
 *
 * Special-use detection is imapflow's (2.12): RFC 6154 attributes when the server has SPECIAL-USE (`extension`),
 * otherwise known localized names incl. Slovenian ones (`name`), one folder per role, best source first. This
 * function adds the rules of our schema: INBOX is always `inbox`; a folder that cannot be selected never gets a
 * role (known gap: on a server without SPECIAL-USE a `\Noselect` container named "Archive" takes imapflow's archive
 * pick and the role then stays empty); a name-matched role only at the top level of the personal namespace, or after it
 * directly under INBOX or in a flat `INBOX.` name (`roleByName`); a role
 * is taken once even if the input repeats it; folders of shared/other namespaces and over-long paths are left out.
 */
export interface MapOptions {
  /** Personal namespace prefix (`""`, or `"INBOX."` on some servers). Name-matched roles only go to its top level. */
  personalPrefix?: string;
  /** Prefixes of shared / other users' namespaces; their folders are not this mailbox's and are left out. */
  foreignPrefixes?: readonly string[];
}

/** Longer paths or names are skipped (the column check is 1000): one odd folder must not block the whole mailbox. */
export const MAX_PATH_LENGTH = 1000;

export function mapFolderList(entries: readonly ListResponse[], options: MapOptions = {}): ServerFolder[] {
  const topLevelParent = (options.personalPrefix ?? "").replace(/[^A-Za-z0-9]$/, "");
  const foreign = (options.foreignPrefixes ?? []).filter((p) => p !== "");
  const folders: ServerFolder[] = [];
  const seenPaths = new Set<string>();
  const takenRoles = new Set<FolderSpecialUse>();
  let hasInbox = false;

  // Server roles first, so a name match never takes a role the server assigned to another folder; then name matches at
  // the top level of the personal namespace, then those directly under INBOX or in a flat `INBOX.` name (TASK-069).
  const ordered = [...entries].sort((a, b) => sourceRank(a, topLevelParent) - sourceRank(b, topLevelParent));
  const sent = sentFolders(ordered, topLevelParent);
  for (const entry of ordered) {
    if (!entry.path || entry.path.length > MAX_PATH_LENGTH || (entry.name ?? "").length > MAX_PATH_LENGTH) continue;
    if (foreign.some((prefix) => entry.path.startsWith(prefix) || entry.pathAsListed?.startsWith(prefix))) continue;
    if (seenPaths.has(entry.path)) throw new IncompleteFolderListError("duplicate path");
    seenPaths.add(entry.path);

    const flags = new Set([...entry.flags].map((f) => f.toLowerCase()));
    const selectable = !flags.has("\\noselect") && !flags.has("\\nonexistent");
    const isInbox = entry.path.toUpperCase() === "INBOX";
    if (isInbox) {
      if (!selectable) throw new IncompleteFolderListError("INBOX is not selectable");
      hasInbox = true;
    }

    const nameMatched = !isInbox && entry.specialUseSource !== "extension" && entry.specialUseSource !== "user";
    let specialUse: FolderSpecialUse | null = isInbox
      ? "inbox"
      : (FLAG_TO_SPECIAL_USE[(nameMatched ? roleByName(entry, topLevelParent) : entry.specialUse)?.toLowerCase() ?? ""] ?? null);
    if (specialUse === "inbox" && !isInbox) specialUse = null; // XLIST localized inbox: INBOX itself wins
    // Sent is decided over all folders at once (ADR-075): one main Sent folder, further ones secondary.
    let secondary = false;
    if (specialUse === "sent") specialUse = null;
    if (sent.main === entry) specialUse = "sent";
    else if (!specialUse && sent.secondary.has(entry)) {
      specialUse = "sent";
      secondary = true;
    }
    if (specialUse && !secondary && (!selectable || takenRoles.has(specialUse))) specialUse = null;
    if (specialUse && !secondary) takenRoles.add(specialUse);

    folders.push({
      path: entry.path,
      name: entry.name || entry.path,
      parentPath: entry.parentPath ? entry.parentPath : null,
      delimiter: entry.delimiter ? entry.delimiter : null,
      specialUse,
      specialUseSource: specialUse ? (isInbox || !serverSent(entry, specialUse) ? "name" : "server") : null,
      specialUseSecondary: secondary,
      subscribed: isInbox || entry.subscribed === true,
      selectable,
    });
  }
  if (!hasInbox) throw new IncompleteFolderListError("no INBOX");
  return folders.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The role came from the server: its RFC 6154 attribute (imapflow's pick, or a further folder the server marks `\Sent`). */
function serverSent(entry: ListResponse, role: FolderSpecialUse): boolean {
  if (entry.specialUseSource === "extension") return true;
  return role === "sent" && hasSentFlag(entry);
}

const hasSentFlag = (entry: ListResponse) => [...entry.flags].some((f) => f.toLowerCase() === "\\sent");

/**
 * Leaf names other clients and providers give their Sent folder (English, Slovenian, Croatian, German), normalised:
 * lower case, NFKC, single spaces. imapflow's own name table covers many more languages; a folder it maps to Sent by name
 * counts too. Exact names only: "Sent to clients" is a user folder.
 */
export const SENT_NAMES: ReadonlySet<string> = new Set(
  [
    "sent",
    "sent items",
    "sent messages",
    "sent mail",
    "sent-mail",
    "sent email",
    "sent e-mail",
    "poslano",
    "poslana pošta",
    "poslana posta",
    "poslani elementi",
    "elementi poslani",
    "poslana sporočila",
    "poslana sporocila",
    "poslani",
    "poslane",
    "poslane poruke",
    "poslane stavke",
    "odposlano",
    "odposlana pošta",
    "gesendet",
    "gesendete objekte",
    "gesendete elemente",
    "gesendete nachrichten",
    "gesendete e-mails",
  ].map(normalizeName),
);

function normalizeName(name: string): string {
  return name.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The leaf name without an `INBOX.` / `INBOX/` written into the name itself (flat namespaces). */
function leafName(entry: ListResponse): string {
  return normalizeName(entry.name || entry.path).replace(/^inbox[./]/, "");
}

/**
 * The Sent folders of one listing (ADR-075). Main: the folder imapflow gave `\Sent` from the server's attribute (or a
 * user hint); otherwise, among the folders named like a Sent folder at the top level (directly under INBOX counts as top
 * level), one not named plain "Sent" first (that is the name DT Mail itself creates when there is none, so another name
 * is the one the user's other clients file into), then the shallower, then by path. Secondary: every other folder the
 * server marks `\Sent` or that is named like one at the top level. Never INBOX, a folder that cannot be selected, or a
 * folder the server or user gave another role.
 */
export function sentFolders(entries: readonly ListResponse[], topLevelParent: string): { main: ListResponse | null; secondary: Set<ListResponse> } {
  const strong = (e: ListResponse) => e.specialUseSource === "extension" || e.specialUseSource === "user";
  const candidates = entries.filter((e) => {
    if (!e.path || e.path.toUpperCase() === "INBOX") return false;
    const flags = new Set([...e.flags].map((f) => f.toLowerCase()));
    if (flags.has("\\noselect") || flags.has("\\nonexistent")) return false;
    const role = e.specialUse?.toLowerCase();
    if (role && role !== "\\sent" && strong(e)) return false; // the server's or the user's other role wins
    if (role === "\\sent" && strong(e)) return true;
    if (hasSentFlag(e)) return true;
    const parent = e.parentPath ?? "";
    const topLevel = parent === topLevelParent || parent.toUpperCase() === "INBOX";
    if (!topLevel) return false;
    // A name imapflow mapped to another role (by name) is not ours to take.
    if (role && role !== "\\sent") return false;
    return role === "\\sent" || SENT_NAMES.has(leafName(e));
  });
  const depth = (e: ListResponse) => (e.parentPath ? e.parentPath.split(e.delimiter || "/").length : 0);
  const main =
    candidates.find((e) => e.specialUse?.toLowerCase() === "\\sent" && strong(e)) ??
    [...candidates].sort(
      (a, b) =>
        Number(leafName(a) === "sent") - Number(leafName(b) === "sent") ||
        depth(a) - depth(b) ||
        (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
    )[0] ??
    null;
  return { main, secondary: new Set(candidates.filter((e) => e !== main)) };
}

function sourceRank(entry: ListResponse, topLevelParent: string): number {
  if (entry.path.toUpperCase() === "INBOX") return 0;
  if (entry.specialUseSource === "user") return 1;
  if (entry.specialUseSource === "extension") return 2;
  return (entry.parentPath ?? "") === topLevelParent && !FLAT_INBOX.test(entry.name ?? "") ? 3 : 4;
}

/** `INBOX.` / `INBOX/` written into a top-level name (a flat copy of an `INBOX.`-prefixed tree, e.g. after a migration). */
const FLAT_INBOX = /^inbox[./](?=.)/i;

/**
 * Where a name may give a role (TASK-069): a folder at the top level of the personal namespace ("Trash", or "INBOX.Trash"
 * with prefix `INBOX.`); else one directly under INBOX ("INBOX.Trash" on a server whose NAMESPACE says no prefix, or that
 * has none) or a top-level name with `INBOX.` written into it on a server whose delimiter is not "." — both rank after
 * the top level, so they never take a role from a folder there. Never deeper ("Clients/Archive", "Projects/Trash" are
 * user folders: Archive and Delete would otherwise move mail into them). The names are imapflow's own table (the same
 * one its LIST uses); no other localized names are guessed. Returns imapflow's flag (`\Trash`), or null.
 */
export function roleByName(entry: Pick<ListResponse, "name" | "parentPath" | "flags" | "specialUse">, topLevelParent: string): string | null {
  const parent = entry.parentPath ?? "";
  const name = entry.name ?? "";
  if (parent === topLevelParent && !FLAT_INBOX.test(name)) return entry.specialUse ?? null;
  if (parent.toUpperCase() === "INBOX") return entry.specialUse ?? nameSpecialUse(false, { name, flags: entry.flags }).flag;
  if (parent === topLevelParent && FLAT_INBOX.test(name)) return nameSpecialUse(false, { name: name.replace(FLAT_INBOX, ""), flags: entry.flags }).flag;
  return null;
}

/** LIST + subscription state of one mailbox's personal namespace. Read-only on the server. */
export async function listServerFolders(client: ImapFlow): Promise<ServerFolder[]> {
  const ns = client.namespaces;
  const foreignPrefixes = [...(ns?.shared || []), ...(ns?.other || [])].map((n) => n.prefix);
  return mapFolderList(await client.list(), { personalPrefix: client.namespace?.prefix ?? "", foreignPrefixes });
}
