import type { ImapFlow, ListResponse } from "imapflow";
import type { FolderSpecialUse, FolderSpecialUseSource } from "@dt-mail/db";

/** One folder as the server lists it, mapped to the `folders` columns. */
export interface ServerFolder {
  path: string;
  name: string;
  parentPath: string | null;
  delimiter: string | null;
  specialUse: FolderSpecialUse | null;
  specialUseSource: FolderSpecialUseSource | null;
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
 * pick and the role then stays empty); a name-matched role only at the top level of the personal namespace; a role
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

  // Server roles first, so a name match never takes a role the server assigned to another folder.
  const ordered = [...entries].sort((a, b) => sourceRank(a) - sourceRank(b));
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

    let specialUse: FolderSpecialUse | null = isInbox
      ? "inbox"
      : (FLAG_TO_SPECIAL_USE[entry.specialUse?.toLowerCase() ?? ""] ?? null);
    if (specialUse === "inbox" && !isInbox) specialUse = null; // XLIST localized inbox: INBOX itself wins
    // A name match deep in the tree ("Clients/Archive", "Projects/Trash") is a user folder, not the mailbox's role
    // folder: Archive and Delete would otherwise move mail into it.
    const nameMatched = !isInbox && entry.specialUseSource !== "extension" && entry.specialUseSource !== "user";
    if (specialUse && nameMatched && (entry.parentPath ?? "") !== topLevelParent) specialUse = null;
    if (specialUse && (!selectable || takenRoles.has(specialUse))) specialUse = null;
    if (specialUse) takenRoles.add(specialUse);

    folders.push({
      path: entry.path,
      name: entry.name || entry.path,
      parentPath: entry.parentPath ? entry.parentPath : null,
      delimiter: entry.delimiter ? entry.delimiter : null,
      specialUse,
      specialUseSource: specialUse ? (isInbox || entry.specialUseSource !== "extension" ? "name" : "server") : null,
      subscribed: isInbox || entry.subscribed === true,
      selectable,
    });
  }
  if (!hasInbox) throw new IncompleteFolderListError("no INBOX");
  return folders.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function sourceRank(entry: ListResponse): number {
  if (entry.path.toUpperCase() === "INBOX") return 0;
  if (entry.specialUseSource === "user") return 1;
  if (entry.specialUseSource === "extension") return 2;
  return 3;
}

/** LIST + subscription state of one mailbox's personal namespace. Read-only on the server. */
export async function listServerFolders(client: ImapFlow): Promise<ServerFolder[]> {
  const ns = client.namespaces;
  const foreignPrefixes = [...(ns?.shared || []), ...(ns?.other || [])].map((n) => n.prefix);
  return mapFolderList(await client.list(), { personalPrefix: client.namespace?.prefix ?? "", foreignPrefixes });
}
