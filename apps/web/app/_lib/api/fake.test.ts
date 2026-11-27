import { describe, expect, it } from "vitest";
import { createApi, isView, views } from "./index";

describe("fake api", () => {
  it("serves the agreed shapes", async () => {
    const api = createApi();
    const [me, boxes, counts] = await Promise.all([api.me(), api.mailboxes(), api.viewCounts()]);
    expect(me.user.locale).toBe("sl");
    expect(boxes.map((b) => b.address)).toContain("info@zgled-studio.si");
    expect(counts.map((c) => c.view).sort()).toEqual([...views].sort());
  });

  it("fails on ?fake=fail", async () => {
    await expect(createApi("?fake=fail").me()).rejects.toThrow("fake api failure");
  });

  it("returns copies, so callers cannot mutate the fixtures", async () => {
    const api = createApi();
    (await api.viewCounts())[0]!.unreadCount = 99;
    expect((await api.viewCounts())[0]!.unreadCount).toBe(4);
  });

  it("validates views", () => {
    expect(isView("inbox")).toBe(true);
    expect(isView("../etc")).toBe(false);
  });
});
