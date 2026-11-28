/**
 * Senders whose mail the reader wants in its original colours in the dark theme (TASK-016c). Best effort in
 * localStorage (`dt.mailColours`): a list of short hashes of the sender addresses (not the addresses in plain text), newest
 * last, at most `MAX_SENDERS`. Every access is in try/catch: private mode or blocked storage only forgets the choice.
 */
export const COLOUR_KEY = "dt.mailColours";
export const MAX_SENDERS = 500;

/** FNV-1a (32 bit) of the lower-cased address, base 36: enough to tell senders apart, not to read them back. */
export function senderKey(address: string): string {
  let h = 0x811c9dc5;
  for (const ch of address.trim().toLowerCase()) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

function load(storage: Storage | undefined): string[] {
  try {
    const list: unknown = JSON.parse(storage?.getItem(COLOUR_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const browserStorage = () => {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
};

export function prefersOriginal(address: string | undefined, storage = browserStorage()): boolean {
  return !!address && load(storage).includes(senderKey(address));
}

export function rememberOriginal(address: string | undefined, original: boolean, storage = browserStorage()): void {
  if (!address) return;
  const key = senderKey(address);
  const list = load(storage).filter((k) => k !== key);
  if (original) list.push(key);
  try {
    storage?.setItem(COLOUR_KEY, JSON.stringify(list.slice(-MAX_SENDERS)));
  } catch {
    // storage full or blocked: the choice holds for this view only
  }
}
