import { describe, expect, it } from "vitest";
import { mayMarkRead, unreadShown } from "./mark-read";

const msgs = [
  { id: "a", seen: true },
  { id: "b", seen: false },
  { id: "c", seen: false },
];

describe("unreadShown (TASK-058)", () => {
  it("the whole conversation: every unread message, in order", () => {
    expect(unreadShown(msgs)).toEqual(["b", "c"]);
  });
  it("nothing unread: nothing to mark", () => {
    expect(unreadShown([{ id: "a", seen: true }])).toEqual([]);
    expect(unreadShown([])).toEqual([]);
  });
  it("one message asked for: only that one, and only when it is unread", () => {
    expect(unreadShown(msgs, "c")).toEqual(["c"]);
    expect(unreadShown(msgs, "a")).toEqual([]);
  });
  it("a message no longer in the conversation: the whole conversation is shown, so its unread ones", () => {
    expect(unreadShown(msgs, "gone")).toEqual(["b", "c"]);
  });
});

describe("mayMarkRead (TASK-058)", () => {
  const base = { loaded: true, visible: true, autoOpened: false, engaged: false };
  it("opened by the reader, loaded and visible: marks at once", () => {
    expect(mayMarkRead(base)).toBe(true);
  });
  it("not before the messages are there", () => {
    expect(mayMarkRead({ ...base, loaded: false })).toBe(false);
  });
  it("never while the page is hidden (background tab, minimised window, PWA in the background)", () => {
    expect(mayMarkRead({ ...base, visible: false })).toBe(false);
    expect(mayMarkRead({ ...base, visible: false, autoOpened: true, engaged: true })).toBe(false);
  });
  it("opened by the app itself (after an action): only once the reader does something in it", () => {
    expect(mayMarkRead({ ...base, autoOpened: true })).toBe(false);
    expect(mayMarkRead({ ...base, autoOpened: true, engaged: true })).toBe(true);
  });
});
