import type { ListResponse } from "imapflow";
import { describe, expect, it } from "vitest";
import { IncompleteFolderListError, mapFolderList } from "./discover.js";

function entry(path: string, extra: Partial<ListResponse> = {}): ListResponse {
  const parts = path.split("/");
  const name = parts.pop()!;
  return {
    path,
    pathAsListed: path,
    name,
    delimiter: "/",
    parent: parts,
    parentPath: parts.join("/"),
    flags: new Set<string>(),
    subscribed: true,
    listed: true,
    ...extra,
  } as ListResponse;
}

const inbox = entry("INBOX", { specialUse: "\\Inbox", specialUseSource: "name" });

describe("mapFolderList", () => {
  it("maps server special-use attributes to roles with source server", () => {
    const folders = mapFolderList([
      inbox,
      entry("Sent", { flags: new Set(["\\Sent"]), specialUse: "\\Sent", specialUseSource: "extension" }),
      entry("Trash", { flags: new Set(["\\Trash"]), specialUse: "\\Trash", specialUseSource: "extension" }),
      entry("All Mail", { flags: new Set(["\\All"]), specialUse: "\\All", specialUseSource: "extension" }),
      entry("Projects"),
    ]);
    expect(folders.map((f) => [f.path, f.specialUse, f.specialUseSource])).toEqual([
      ["All Mail", "all", "server"],
      ["INBOX", "inbox", "name"],
      ["Projects", null, null],
      ["Sent", "sent", "server"],
      ["Trash", "trash", "server"],
    ]);
  });

  it("keeps name-based roles of a server without SPECIAL-USE (localized names) with source name", () => {
    const folders = mapFolderList([
      inbox,
      entry("Poslano", { specialUse: "\\Sent", specialUseSource: "name" }),
      entry("Smeti", { specialUse: "\\Trash", specialUseSource: "name" }),
      entry("Osnutki", { specialUse: "\\Drafts", specialUseSource: "name" }),
    ]);
    expect(Object.fromEntries(folders.map((f) => [f.path, `${f.specialUse}/${f.specialUseSource}`]))).toEqual({
      INBOX: "inbox/name",
      Osnutki: "drafts/name",
      Poslano: "sent/name",
      Smeti: "trash/name",
    });
  });

  it("gives each role to one folder only, the server's attribute before a name match", () => {
    const folders = mapFolderList([
      inbox,
      entry("Sent Items", { specialUse: "\\Sent", specialUseSource: "name" }),
      entry("Outbox/Sent", { specialUse: "\\Sent", specialUseSource: "extension" }),
      entry("Other Sent", { specialUse: "\\Sent", specialUseSource: "extension" }),
    ]);
    expect(folders.filter((f) => f.specialUse === "sent").map((f) => f.path)).toEqual(["Outbox/Sent"]);
  });

  it("never gives a role to a folder that cannot be selected", () => {
    const folders = mapFolderList([
      inbox,
      entry("Archive", { flags: new Set(["\\Noselect", "\\HasChildren"]), specialUse: "\\Archive", specialUseSource: "extension" }),
      entry("Gone", { flags: new Set(["\\NonExistent"]) }),
    ]);
    expect(folders.find((f) => f.path === "Archive")).toMatchObject({ specialUse: null, specialUseSource: null, selectable: false });
    expect(folders.find((f) => f.path === "Gone")).toMatchObject({ selectable: false });
  });

  it("only INBOX is the inbox (XLIST localized inbox flag on another folder is ignored)", () => {
    const folders = mapFolderList([inbox, entry("Posteingang", { specialUse: "\\Inbox", specialUseSource: "extension" })]);
    expect(folders.find((f) => f.path === "Posteingang")!.specialUse).toBeNull();
  });

  it("keeps hierarchy and subscription; INBOX is always subscribed; a flat namespace has no delimiter", () => {
    const folders = mapFolderList([
      entry("INBOX", { subscribed: false, delimiter: "" as string, specialUse: "\\Inbox", specialUseSource: "name" }),
      entry("Projects/Alpha", { subscribed: false }),
    ]);
    expect(folders).toEqual([
      expect.objectContaining({ path: "INBOX", subscribed: true, delimiter: null, parentPath: null }),
      expect.objectContaining({ path: "Projects/Alpha", name: "Alpha", parentPath: "Projects", subscribed: false }),
    ]);
  });

  it("gives a name-matched role only to a top-level folder; a server role may be nested", () => {
    const folders = mapFolderList([
      inbox,
      entry("Clients/Archive", { specialUse: "\\Archive", specialUseSource: "name" }),
      entry("Mail/Trash", { flags: new Set(["\\Trash"]), specialUse: "\\Trash", specialUseSource: "extension" }),
    ]);
    expect(folders.find((f) => f.path === "Clients/Archive")!.specialUse).toBeNull();
    expect(folders.find((f) => f.path === "Mail/Trash")!.specialUse).toBe("trash");
  });

  it("with personal prefix INBOX. a name-matched role goes to INBOX.Sent", () => {
    const e = (path: string, x: Partial<ListResponse> = {}) => entry(path, { delimiter: ".", parentPath: path.split(".").slice(0, -1).join("."), name: path.split(".").pop()!, ...x });
    const folders = mapFolderList(
      [e("INBOX", { specialUse: "\\Inbox" }), e("INBOX.Sent", { specialUse: "\\Sent", specialUseSource: "name" })],
      { personalPrefix: "INBOX." },
    );
    expect(folders.find((f) => f.path === "INBOX.Sent")!.specialUse).toBe("sent");
  });

  it("leaves out shared-namespace folders and over-long paths", () => {
    const folders = mapFolderList([inbox, entry("shared/team"), entry("x".repeat(1001)), entry("Keep")], { foreignPrefixes: ["shared/", ""] });
    expect(folders.map((f) => f.path)).toEqual(["INBOX", "Keep"]);
  });

  it.each([
    ["no INBOX", [entry("Sent")]],
    ["an empty list", []],
    ["a duplicate path", [inbox, entry("Sent"), entry("Sent")]],
    ["a non-selectable INBOX", [entry("INBOX", { flags: new Set(["\\Noselect"]) })]],
  ])("rejects %s, so nothing is applied", (_label, list) => {
    expect(() => mapFolderList(list)).toThrow(IncompleteFolderListError);
  });
});
