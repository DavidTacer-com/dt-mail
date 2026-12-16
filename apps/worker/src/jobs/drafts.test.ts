import { describe, expect, it, vi } from "vitest";
import { findDraftsFolder } from "./drafts.js";

// The local Dovecot auto-creates Drafts for every user, so folder discovery without one is tested with a fake client.
const fake = (folders: { path: string; name: string; specialUse?: string; flags?: string[] }[]) => ({
  list: vi.fn(async () => folders.map((f) => ({ ...f, flags: new Set(f.flags ?? []) }))),
  mailboxCreate: vi.fn(async (p: string) => ({ path: `INBOX.${p}`, created: true })),
  mailboxSubscribe: vi.fn(async () => true),
});

describe("findDraftsFolder", () => {
  it("prefers the \\Drafts special-use folder, then a folder named Drafts at any level", async () => {
    expect(await findDraftsFolder(fake([{ path: "Entwürfe", name: "Entwürfe", specialUse: "\\Drafts" }, { path: "Drafts", name: "Drafts" }]) as never, true)).toBe("Entwürfe");
    expect(await findDraftsFolder(fake([{ path: "INBOX.Drafts", name: "Drafts" }]) as never, true)).toBe("INBOX.Drafts");
    expect(await findDraftsFolder(fake([{ path: "Drafts", name: "Drafts", flags: ["\\Noselect"] }]) as never, false)).toBeNull();
  });

  it("uses a flat INBOX.Drafts (a / server) instead of creating a second Drafts at the root (TASK-069)", async () => {
    const c = fake([{ path: "INBOX", name: "INBOX" }, { path: "INBOX.Drafts", name: "INBOX.Drafts" }]);
    expect(await findDraftsFolder(c as never, true)).toBe("INBOX.Drafts");
    expect(c.mailboxCreate).not.toHaveBeenCalled();
    expect(await findDraftsFolder(fake([{ path: "INBOX.Drafts", name: "INBOX.Drafts" }, { path: "Drafts", name: "Drafts" }]) as never, true)).toBe("Drafts");
  });

  it("creates (and subscribes) one only for an append, at the path the server reports", async () => {
    const c = fake([{ path: "INBOX", name: "INBOX" }]);
    expect(await findDraftsFolder(c as never, false)).toBeNull();
    expect(c.mailboxCreate).not.toHaveBeenCalled();
    expect(await findDraftsFolder(c as never, true)).toBe("INBOX.Drafts");
    expect(c.mailboxSubscribe).toHaveBeenCalledWith("INBOX.Drafts");
  });
});
