// Folder names a user types (TASK-067): one rule for the api (which refuses) and the clients (which explain before
// sending). The name is one segment of the folder's IMAP path; the server's hierarchy delimiter joins the segments.

/** Longest name, in characters (Unicode code points). Gmail allows 225 for a label; 100 keeps paths short. */
export const FOLDER_NAME_MAX = 100;
/** Longest full path (prefix, parents, delimiters and name), in characters. */
export const FOLDER_PATH_MAX = 250;

export type FolderNameIssue = "blank" | "too_long" | "delimiter" | "invalid_character" | "reserved";

/** NFC, outer spaces removed: what is stored and compared. */
export const cleanFolderName = (name: string): string => name.normalize("NFC").trim();

/** Case-insensitive key for duplicate checks ("Računi" and "RAČUNI" are the same folder name). */
export const folderNameKey = (name: string): string => cleanFolderName(name).toLocaleLowerCase("und");

// Control characters, and `*` and `%` (wildcards of IMAP LIST, RFC 3501 §6.3.8: a name with them cannot be listed alone).
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u001f\u007f*%]/u;

/**
 * Why `name` (after `cleanFolderName`) cannot be a folder name, or null. `delimiter`: the server's hierarchy delimiter
 * (null for a flat namespace); a name may not contain it, or it would make a subfolder. `topLevel`: INBOX is reserved
 * there (RFC 3501: INBOX is case-insensitive).
 */
export function folderNameIssue(name: string, delimiter: string | null, topLevel = false): FolderNameIssue | null {
  const n = cleanFolderName(name);
  if (!n.length) return "blank";
  if ([...n].length > FOLDER_NAME_MAX) return "too_long";
  if (delimiter && n.includes(delimiter)) return "delimiter";
  if (FORBIDDEN.test(n)) return "invalid_character";
  if (n === "." || n === "..") return "reserved";
  if (topLevel && n.toUpperCase() === "INBOX") return "reserved";
  return null;
}
