import { describe, expect, it } from "vitest";
import { ApiError, type Folder } from "./api";
import { createFakeApi } from "./api/fake";
import { folderErrorKey, folderHref, folderTree } from "./folders";

const folder = (path: string, extra: Partial<Folder> = {}): Folder => {
  const cut = path.lastIndexOf("/");
  return {
    id: `id-${path}`,
    mailboxId: "mb-1",
    name: cut >= 0 ? path.slice(cut + 1) : path,
    path,
    parentPath: cut >= 0 ? path.slice(0, cut) : null,
    delimiter: "/",
    specialUse: null,
    manageable: true,
    unreadCount: 0,
    totalCount: 0,
    ...extra,
  };
};

describe("folderTree", () => {
  it("lists user folders as a tree by name, subfolders under their parent; role folders and INBOX are left out", () => {
    const rows = folderTree([
      folder("INBOX", { specialUse: "inbox", manageable: false }),
      folder("Zeta"),
      folder("Računi/2026"),
      folder("Archive", { specialUse: "archive", manageable: false }),
      folder("alfa"),
      folder("Računi"),
      folder("Računi/2025"),
    ]);
    expect(rows.map((r) => [r.folder.path, r.depth])).toEqual([
      ["alfa", 0],
      ["Računi", 0],
      ["Računi/2025", 1],
      ["Računi/2026", 1],
      ["Zeta", 0],
    ]);
  });
  it("a folder whose parent is not a user folder (INBOX on an INBOX. server, a \\Noselect level) is at the top", () => {
    const rows = folderTree([folder("INBOX/Clients", { parentPath: "INBOX" }), folder("Hidden/Inner")]);
    expect(rows.map((r) => [r.folder.path, r.depth])).toEqual([
      ["INBOX/Clients", 0],
      ["Hidden/Inner", 0],
    ]);
  });
});

describe("folderErrorKey", () => {
  it("maps the api's issues to messages; 503 and unknown errors to their own", () => {
    expect(folderErrorKey(new ApiError(409, "conflict", [{ field: "folder", issue: "folder_exists" }]))).toBe("folders.error.folder_exists");
    expect(folderErrorKey(new ApiError(400, "validation_failed", [{ field: "name", issue: "delimiter" }]))).toBe("folders.error.delimiter");
    expect(folderErrorKey(new ApiError(409, "conflict", [{ field: "folder", issue: "parent_protected" }]))).toBe("folders.error.folder_protected");
    expect(folderErrorKey(new ApiError(503, "unavailable"))).toBe("folders.error.unavailable");
    expect(folderErrorKey(new ApiError(409, "conflict", [{ field: "folder", issue: "something_new" }]))).toBe("folders.error.failed");
    expect(folderErrorKey(new TypeError("network"))).toBe("folders.error.failed");
  });
});

describe("folderHref", () => {
  it("is the folder page scoped to its mailbox", () => {
    expect(folderHref({ id: "f1", mailboxId: "mb1" })).toBe("/mail/folder?mailbox=mb1&folder=f1");
  });
});

describe("fake api folders (as the api, TASK-067)", () => {
  it("creates, nests, renames, refuses duplicates and non-empty deletes, moves with undo, turns rules off", async () => {
    const api = createFakeApi();
    const [box] = await api.mailboxes();
    const mailboxId = box!.id;
    const top = await api.createFolder({ mailboxId, name: "  Računi " });
    expect([top.name, top.path, top.manageable]).toEqual(["Računi", "Računi", true]);
    const sub = await api.createFolder({ mailboxId, name: "2026", parentId: top.id });
    expect(sub.path).toBe("Računi/2026");
    await expect(api.createFolder({ mailboxId, name: "RAČUNI" })).rejects.toMatchObject({ status: 409, details: [{ issue: "folder_exists" }] });
    await expect(api.createFolder({ mailboxId, name: "a/b" })).rejects.toMatchObject({ status: 400, details: [{ issue: "delimiter" }] });
    const renamed = await api.renameFolder(top.id, "Plačano");
    expect(renamed.path).toBe("Plačano");
    expect((await api.folders(mailboxId)).find((f) => f.id === sub.id)?.path).toBe("Plačano/2026");
    await expect(api.deleteFolder(top.id)).rejects.toMatchObject({ details: [{ issue: "folder_has_subfolders" }] });

    const { items } = await api.threads({ view: "inbox", mailboxId });
    const moved = await api.moveThreads([items[0]!.id], sub.id);
    expect((await api.threads({ view: "folder", folderId: sub.id, mailboxId })).items.map((th) => th.id)).toEqual([items[0]!.id]);
    await expect(api.deleteFolder(sub.id)).rejects.toMatchObject({ details: [{ issue: "folder_not_empty" }] });
    await api.restoreThreads(moved.undo!.token);
    expect((await api.threads({ view: "folder", folderId: sub.id, mailboxId })).items).toEqual([]);

    await api.createRule({ mailboxId, enabled: true, conditions: { from: "x", to: null, subject: null, hasAttachment: false }, actions: { markRead: false, star: false, moveTo: "folder", folderId: sub.id } });
    expect(await api.deleteFolder(sub.id)).toEqual({ disabledRules: 1 });
    expect((await api.rules()).map((r) => [r.enabled, r.folderMissing])).toEqual([[false, true]]);
  });
});
