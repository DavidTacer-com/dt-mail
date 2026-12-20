import { describe, expect, it } from "vitest";
import { canDragFrom, DROP_VIEWS, dropState, roleDropAction, type DragSession, type DropTarget } from "./drag-move";

const session = (extra: Partial<DragSession> = {}): DragSession => ({ ids: ["t1"], mailboxIds: ["mb-1"], view: "inbox", folderId: undefined, folderMoves: true, perform: () => undefined, ...extra });
const folder = (id: string, mailboxId = "mb-1"): DropTarget => ({ kind: "folder", folder: { id, name: id, mailboxId } });
const role = (view: (typeof DROP_VIEWS)[number]): DropTarget => ({ kind: "role", view });

describe("roleDropAction", () => {
  it("maps a role folder to the action the bulk bar offers in that view", () => {
    expect(roleDropAction("inbox", "archive")).toBe("archive");
    expect(roleDropAction("inbox", "trash")).toBe("trash");
    expect(roleDropAction("inbox", "junk")).toBe("spam");
    expect(roleDropAction("archive", "inbox")).toBe("moveToInbox");
    expect(roleDropAction("trash", "inbox")).toBe("untrash");
    expect(roleDropAction("junk", "inbox")).toBe("notSpam");
    expect(roleDropAction("folder", "inbox")).toBe("moveToInbox");
  });

  it("refuses the folder the conversations are already in and moves the bulk bar does not offer", () => {
    expect(roleDropAction("inbox", "inbox")).toBeNull();
    expect(roleDropAction("archive", "archive")).toBeNull();
    expect(roleDropAction("trash", "trash")).toBeNull();
    expect(roleDropAction("junk", "junk")).toBeNull();
    expect(roleDropAction("trash", "archive")).toBeNull();
    expect(roleDropAction("trash", "junk")).toBeNull();
    expect(roleDropAction("junk", "archive")).toBeNull();
    // The Unread view lists Inbox conversations: Prejeto is where they already are.
    expect(roleDropAction("unread", "inbox")).toBeNull();
    expect(roleDropAction("unread", "archive")).toBe("archive");
  });

  it("offers nothing from Drafts", () => {
    for (const v of DROP_VIEWS) expect(roleDropAction("drafts", v)).toBeNull();
  });
});

describe("canDragFrom", () => {
  it("is false only where no target accepts the conversations", () => {
    expect(canDragFrom("drafts", false)).toBe(false);
    expect(canDragFrom("inbox", true)).toBe(true);
    expect(canDragFrom("trash", false)).toBe(true); // Koš → Prejeto
    expect(canDragFrom("junk", false)).toBe(true);
  });
});

describe("dropState", () => {
  it("accepts a user folder of the conversations' mailbox", () => {
    expect(dropState(session(), folder("f1"))).toBe("ok");
  });

  it("refuses the folder being shown", () => {
    expect(dropState(session({ view: "folder", folderId: "f1" }), folder("f1"))).toBe("no");
    expect(dropState(session({ view: "folder", folderId: "f1" }), folder("f2"))).toBe("ok");
  });

  it("refuses a folder of another mailbox", () => {
    expect(dropState(session(), folder("f1", "mb-2"))).toBe("no");
  });

  it("unified inbox: conversations of several mailboxes fit no user folder but any role folder", () => {
    const mixed = session({ mailboxIds: ["mb-1", "mb-2"] });
    expect(dropState(mixed, folder("f1", "mb-1"))).toBe("no");
    expect(dropState(mixed, folder("f2", "mb-2"))).toBe("no");
    expect(dropState(mixed, role("archive"))).toBe("ok");
    expect(dropState(mixed, role("trash"))).toBe("ok");
  });

  it("refuses user folders from Trash and Junk (no Premakni v there) and role folders by view", () => {
    expect(dropState(session({ view: "trash", folderMoves: false }), folder("f1"))).toBe("no");
    expect(dropState(session({ view: "trash", folderMoves: false }), role("inbox"))).toBe("ok");
    expect(dropState(session({ view: "inbox" }), role("inbox"))).toBe("no");
  });

  it("refuses everything without a drag", () => {
    expect(dropState(null, folder("f1"))).toBe("no");
  });
});
