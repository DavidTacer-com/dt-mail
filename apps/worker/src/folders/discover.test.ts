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
    expect(folders.filter((f) => f.specialUse === "sent" && !f.specialUseSecondary).map((f) => f.path)).toEqual(["Outbox/Sent"]);
    // Further Sent folders stay in the Sent view as secondaries (ADR-075).
    expect(folders.filter((f) => f.specialUseSecondary).map((f) => f.path)).toEqual(["Other Sent", "Sent Items"]);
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

  describe("Sent folders of other clients (TASK-056, ADR-075)", () => {
    const sentOf = (folders: ReturnType<typeof mapFolderList>) => ({
      main: folders.filter((f) => f.specialUse === "sent" && !f.specialUseSecondary).map((f) => `${f.path}/${f.specialUseSource}`),
      secondary: folders.filter((f) => f.specialUseSecondary).map((f) => `${f.path}/${f.specialUseSource}`),
    });

    it("a server without SPECIAL-USE: Outlook's 'Sent Items' is the main Sent folder, our own plain 'Sent' secondary", () => {
      // imapflow gives the role to one of them by name (alphabetically "Sent"); the other has no role from it.
      const folders = mapFolderList([inbox, entry("Sent", { specialUse: "\\Sent", specialUseSource: "name" }), entry("Sent Items")]);
      expect(sentOf(folders)).toEqual({ main: ["Sent Items/name"], secondary: ["Sent/name"] });
    });

    it("the server's \\Sent stays main; folders of other clients named like Sent are secondary", () => {
      const folders = mapFolderList([
        inbox,
        entry("Sent", { flags: new Set(["\\Sent"]), specialUse: "\\Sent", specialUseSource: "extension" }),
        entry("Sent Items"),
        entry("Sent Messages"),
        entry("Projects"),
      ]);
      expect(sentOf(folders)).toEqual({ main: ["Sent/server"], secondary: ["Sent Items/name", "Sent Messages/name"] });
    });

    it.each(["Sent Items", "Sent Messages", "Sent Mail", "Poslano", "Poslana pošta", "Elementi poslani", "Poslani elementi", "Poslane poruke", "Gesendete Objekte", "Gesendet"])(
      "detects %s without any attribute, also under an INBOX. prefix and with any case",
      (name) => {
        expect(sentOf(mapFolderList([inbox, entry(name)])).main).toEqual([`${name}/name`]);
        const e = (path: string) => entry(path, { delimiter: ".", parentPath: path.split(".").slice(0, -1).join("."), name: path.split(".").pop()! });
        expect(sentOf(mapFolderList([e("INBOX"), e(`INBOX.${name.toUpperCase()}`)], { personalPrefix: "INBOX." })).main).toEqual([`INBOX.${name.toUpperCase()}/name`]);
        // Child of INBOX on a server whose personal namespace has no prefix, and INBOX. written into a flat name.
        expect(sentOf(mapFolderList([inbox, entry(`INBOX/${name}`)])).main).toEqual([`INBOX/${name}/name`]);
        expect(sentOf(mapFolderList([inbox, entry(`INBOX.${name}`, { delimiter: "", parentPath: "", parent: [], name: `INBOX.${name}` })])).main).toEqual([`INBOX.${name}/name`]);
      },
    );

    it("picks one main folder deterministically, whatever the listing order", () => {
      const list = [inbox, entry("Sent"), entry("Sent Messages"), entry("Sent Items"), entry("Poslano")];
      const a = sentOf(mapFolderList(list));
      const b = sentOf(mapFolderList([...list].reverse()));
      expect(a).toEqual(b);
      expect(a.main).toEqual(["Poslano/name"]);
      expect(a.secondary).toEqual(["Sent/name", "Sent Items/name", "Sent Messages/name"]);
    });

    it("a further folder the server marks \\Sent is secondary with source server", () => {
      const folders = mapFolderList([
        inbox,
        entry("Sent", { flags: new Set(["\\Sent"]), specialUse: "\\Sent", specialUseSource: "extension" }),
        entry("Old/Sent", { flags: new Set(["\\Sent"]) }),
      ]);
      expect(sentOf(folders)).toEqual({ main: ["Sent/server"], secondary: ["Old/Sent/server"] });
    });

    it("leaves user folders alone: nested, decorated, not selectable, or with another role of the server", () => {
      const folders = mapFolderList([
        inbox,
        entry("Clients/Sent Items"),
        entry("Sent to clients"),
        entry("Sent Items", { flags: new Set(["\\Noselect"]) }),
        entry("Poslano", { flags: new Set(["\\Archive"]), specialUse: "\\Archive", specialUseSource: "extension" }),
      ]);
      expect(sentOf(folders)).toEqual({ main: [], secondary: [] });
      expect(folders.find((f) => f.path === "Poslano")!.specialUse).toBe("archive");
    });

    it("a single Sent folder is main, never secondary", () => {
      expect(sentOf(mapFolderList([inbox, entry("Sent", { specialUse: "\\Sent", specialUseSource: "name" })]))).toEqual({ main: ["Sent/name"], secondary: [] });
    });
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
