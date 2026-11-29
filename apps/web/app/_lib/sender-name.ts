import type { Identity } from "./api";

/** The api's limit for `displayName` (UpdateMailboxDto). */
export const SENDER_NAME_MAX = 200;
/** As the api (TASK-037): control characters and line/paragraph separators make a From header unsafe. */
const NOT_SINGLE_LINE = /[\p{Cc}\u2028\u2029]/u;

/** What the dialog sends: the trimmed name, `null` for an empty field (recipients see only the address), or `invalid`. */
export function senderNameInput(raw: string): string | null | "invalid" {
  if (NOT_SINGLE_LINE.test(raw)) return "invalid";
  const name = raw.trim();
  if (name.length > SENDER_NAME_MAX) return "invalid";
  return name || null;
}

/** How the composer's "Od" shows a sender: `Name <address>`, or the address alone without a name. */
export function senderLabel(identity: Pick<Identity, "displayName" | "address">): string {
  return identity.displayName ? `${identity.displayName} <${identity.address}>` : identity.address;
}
