import { describe, expect, it } from "vitest";
import { listKey, moveTo, nearEnd, SCOPE, SHIELDED, TYPING, whereIs, type KeyInput } from "./list-keys";

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({
  key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, keyCode: 0, repeat: false, defaultPrevented: false, ...extra,
});

/** A fake element inside the given selector groups (the real `closest` is the browser's). */
const el = (tagName: string, ...inside: string[]) => ({ tagName, closest: (s: string) => (inside.includes(s) ? {} : null) });

describe("whereIs", () => {
  it("<body>, <html> and nothing focused are the page", () => {
    expect(whereIs(null)).toBe("page");
    expect(whereIs(el("BODY"))).toBe("page");
    expect(whereIs(el("HTML"))).toBe("page");
  });

  it("a row's link or checkbox, the reading pane's buttons and the list title are the scope", () => {
    expect(whereIs(el("A", SCOPE))).toBe("scope");
    expect(whereIs(el("H1", SCOPE))).toBe("scope");
  });

  it("text entry (the search field, the TipTap composer, inputs, textareas) is typing, also inside the scope", () => {
    expect(whereIs(el("INPUT", TYPING, SCOPE))).toBe("typing");
    expect(whereIs(el("DIV", TYPING))).toBe("typing");
  });

  it("dialogs and composers are shielded, also their buttons and an inline reply inside the reading pane", () => {
    expect(whereIs(el("BUTTON", SHIELDED))).toBe("typing");
    expect(whereIs(el("BUTTON", SHIELDED, SCOPE))).toBe("typing");
  });

  it("the sidebar and other controls outside the two panes are elsewhere", () => {
    expect(whereIs(el("A"))).toBe("elsewhere");
  });

  it("the selectors name what they guard", () => {
    for (const s of ["input:not([type=checkbox])", "textarea", "[contenteditable]:not([contenteditable=false])", "[role=textbox]", "select"]) expect(TYPING).toContain(s);
    for (const s of ["dialog", "[role=dialog]", "[role=alertdialog]", "[data-composer]"]) expect(SHIELDED).toContain(s);
  });
});

describe("listKey", () => {
  it("maps the seven keys in the scope and on the page", () => {
    for (const where of ["scope", "page"] as const) {
      expect(listKey(key("ArrowUp"), where, false)).toBe("up");
      expect(listKey(key("ArrowRight"), where, false)).toBe("expand");
      expect(listKey(key("ArrowLeft"), where, false)).toBe("collapse");
      expect(listKey(key("ArrowDown"), where, false)).toBe("down");
      expect(listKey(key("Home"), where, false)).toBe("first");
      expect(listKey(key("End"), where, false)).toBe("last");
      expect(listKey(key("Backspace"), where, false)).toBe("trash");
      expect(listKey(key("Delete"), where, false)).toBe("trash");
      expect(listKey(key("Escape"), where, false)).toBe("close");
    }
  });

  it("! reports spam (TASK-070): with or without Shift, in the scope and on the page, never while typing, in a modal, held down or with Ctrl/⌘/Alt", () => {
    for (const where of ["scope", "page"] as const) {
      expect(listKey(key("!", { shiftKey: true }), where, false)).toBe("spam");
      expect(listKey(key("!"), where, false)).toBe("spam");
    }
    expect(listKey(key("!", { shiftKey: true }), "typing", false)).toBeNull();
    expect(listKey(key("!", { shiftKey: true }), "elsewhere", false)).toBeNull();
    expect(listKey(key("!", { shiftKey: true }), "scope", true)).toBeNull();
    expect(listKey(key("!", { shiftKey: true, repeat: true }), "scope", false)).toBeNull();
    for (const mod of ["ctrlKey", "metaKey", "altKey"] as const) expect(listKey(key("!", { shiftKey: true, [mod]: true }), "scope", false)).toBeNull();
    expect(listKey(key("!", { shiftKey: true, isComposing: true }), "scope", false)).toBeNull();
    expect(listKey(key("!", { shiftKey: true, defaultPrevented: true }), "scope", false)).toBeNull();
    // Other Shift keys stay unhandled.
    expect(listKey(key("1", { shiftKey: true }), "scope", false)).toBeNull();
  });

  it("s stars (TASK-034c): in the scope and on the page, never while typing, with a modifier or held down", () => {
    for (const where of ["scope", "page"] as const) expect(listKey(key("s"), where, false)).toBe("star");
    expect(listKey(key("S"), "scope", false)).toBe("star"); // Caps Lock
    expect(listKey(key("s"), "typing", false)).toBeNull();
    expect(listKey(key("s"), "elsewhere", false)).toBeNull();
    expect(listKey(key("s"), "scope", true)).toBeNull();
    for (const mod of ["ctrlKey", "metaKey", "altKey", "shiftKey"] as const) expect(listKey(key("s", { [mod]: true }), "scope", false)).toBeNull();
    expect(listKey(key("s", { repeat: true }), "scope", false)).toBeNull();
    expect(listKey(key("s", { isComposing: true }), "scope", false)).toBeNull();
  });

  it("ignores every other key", () => {
    for (const k of ["Enter", "a", "z", "#", "PageDown", "Tab"]) expect(listKey(key(k), "scope", false)).toBeNull();
  });

  it("never acts while typing, in a dialog or composer, or outside the panes", () => {
    for (const k of ["Backspace", "Delete", "ArrowDown", "Escape"]) {
      expect(listKey(key(k), "typing", false)).toBeNull();
      expect(listKey(key(k), "elsewhere", false)).toBeNull();
    }
  });

  it("never acts while a modal is open", () => {
    expect(listKey(key("Backspace"), "page", true)).toBeNull();
    expect(listKey(key("ArrowDown"), "scope", true)).toBeNull();
  });

  it("never acts with a modifier, Shift included (Shift with ↑/↓ alone is the one exception)", () => {
    for (const mod of ["ctrlKey", "metaKey", "altKey", "shiftKey"] as const) {
      expect(listKey(key("Backspace", { [mod]: true }), "scope", false)).toBeNull();
      expect(listKey(key("Home", { [mod]: true }), "page", false)).toBeNull();
      expect(listKey(key(" ", { [mod]: true }), "scope", false)).toBeNull();
    }
    for (const mod of ["ctrlKey", "metaKey", "altKey"] as const) expect(listKey(key("ArrowDown", { [mod]: true }), "page", false)).toBeNull();
    expect(listKey(key("ArrowDown", { shiftKey: true, ctrlKey: true }), "scope", false)).toBeNull();
    expect(listKey(key("ArrowUp", { shiftKey: true, altKey: true }), "scope", false)).toBeNull();
  });

  it("Shift+↑/↓ extend the selection; Space toggles the focused row", () => {
    expect(listKey(key("ArrowDown", { shiftKey: true }), "scope", false)).toBe("extendDown");
    expect(listKey(key("ArrowUp", { shiftKey: true }), "page", false)).toBe("extendUp");
    expect(listKey(key("ArrowDown", { shiftKey: true, repeat: true }), "scope", false)).toBe("extendDown");
    expect(listKey(key(" "), "scope", false)).toBe("toggle");
    expect(listKey(key(" ", { repeat: true }), "scope", false)).toBeNull();
  });

  it("the Shift exception still never applies while typing, in a dialog, a modal, IME or a handled key", () => {
    const s = { shiftKey: true };
    expect(listKey(key("ArrowDown", s), "typing", false)).toBeNull();
    expect(listKey(key("ArrowDown", s), "elsewhere", false)).toBeNull();
    expect(listKey(key("ArrowDown", s), "scope", true)).toBeNull();
    expect(listKey(key("ArrowDown", { ...s, isComposing: true }), "scope", false)).toBeNull();
    expect(listKey(key("ArrowDown", { ...s, keyCode: 229 }), "scope", false)).toBeNull();
    expect(listKey(key("ArrowUp", { ...s, defaultPrevented: true }), "scope", false)).toBeNull();
    expect(listKey(key(" "), "typing", false)).toBeNull();
    for (const k of ["ArrowLeft", "Home", "End", "Backspace", "Delete", "Escape"]) expect(listKey(key(k, s), "scope", false)).toBeNull();
  });

  it("never acts during IME composition (isComposing or key code 229)", () => {
    expect(listKey(key("Backspace", { isComposing: true }), "page", false)).toBeNull();
    expect(listKey(key("Backspace", { keyCode: 229 }), "page", false)).toBeNull();
    expect(listKey(key("ArrowDown", { keyCode: 229 }), "scope", false)).toBeNull();
  });

  it("leaves a key another handler already took", () => {
    expect(listKey(key("Escape", { defaultPrevented: true }), "scope", false)).toBeNull();
    expect(listKey(key("Delete", { defaultPrevented: true }), "scope", false)).toBeNull();
  });

  it("Backspace and Delete never repeat; arrows do", () => {
    expect(listKey(key("Backspace", { repeat: true }), "scope", false)).toBeNull();
    expect(listKey(key("Delete", { repeat: true }), "page", false)).toBeNull();
    expect(listKey(key("ArrowDown", { repeat: true }), "scope", false)).toBe("down");
  });
});

describe("moveTo", () => {
  it("steps one row and holds at both ends", () => {
    expect(moveTo("down", 0, 3)).toBe(1);
    expect(moveTo("down", 2, 3)).toBe(2);
    expect(moveTo("up", 1, 3)).toBe(0);
    expect(moveTo("up", 0, 3)).toBe(0);
  });

  it("starts at the first row when no row is focused or open", () => {
    expect(moveTo("down", -1, 3)).toBe(0);
    expect(moveTo("up", -1, 3)).toBe(0);
    expect(moveTo("down", 7, 3)).toBe(0);
  });

  it("Home and End go to the first and last loaded row", () => {
    expect(moveTo("first", 2, 3)).toBe(0);
    expect(moveTo("last", 0, 3)).toBe(2);
    expect(moveTo("last", -1, 1)).toBe(0);
  });

  it("an empty list has nowhere to go", () => {
    expect(moveTo("down", -1, 0)).toBeNull();
    expect(moveTo("last", 0, 0)).toBeNull();
  });
});

describe("nearEnd", () => {
  it("asks for the next page from the fifth row before the end", () => {
    expect(nearEnd(44, 50)).toBe(false);
    expect(nearEnd(45, 50)).toBe(true);
    expect(nearEnd(49, 50)).toBe(true);
    expect(nearEnd(0, 3)).toBe(true);
  });
});
