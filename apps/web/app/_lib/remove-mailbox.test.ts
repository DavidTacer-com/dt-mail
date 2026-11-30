import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { canMakePrimary, canRemove, removeOutcome, withoutMailbox } from "./remove-mailbox";

describe("removing a mailbox (TASK-023-2)", () => {
  it("only further mailboxes can be removed", () => {
    expect(canRemove({ isPrimary: true })).toBe(false);
    expect(canRemove({ isPrimary: false })).toBe(true);
  });

  it("only a further mailbox on a known server can become the primary address (TASK-036)", () => {
    expect(canMakePrimary({ isPrimary: true, manual: false })).toBe(false);
    expect(canMakePrimary({ isPrimary: false, manual: true })).toBe(false);
    expect(canMakePrimary({ isPrimary: false, manual: false })).toBe(true);
  });

  it("drops the mailbox from the list without changing the cached one", () => {
    const list = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(withoutMailbox(list, "b")).toEqual([{ id: "a" }, { id: "c" }]);
    expect(list).toHaveLength(3);
    expect(withoutMailbox(list, "x")).toEqual(list);
    expect(withoutMailbox(undefined, "a")).toBeUndefined();
  });

  it("maps the api's answers: 404 is already gone, the primary is refused, the rest failed", () => {
    expect(removeOutcome(undefined)).toBe("removed");
    expect(removeOutcome(new ApiError(404, "not_found"))).toBe("removed");
    expect(removeOutcome(new ApiError(409, "conflict", [{ field: "id", issue: "primary_mailbox" }]))).toBe("primary");
    expect(removeOutcome(new ApiError(409, "conflict", [{ field: "id", issue: "other" }]))).toBe("failed");
    expect(removeOutcome(new ApiError(500, "internal"))).toBe("failed");
    expect(removeOutcome(new TypeError("Failed to fetch"))).toBe("failed");
  });
});
