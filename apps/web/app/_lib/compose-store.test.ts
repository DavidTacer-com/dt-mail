import { beforeEach, describe, expect, it } from "vitest";
import { MAX_WINDOWS, useCompose } from "./compose-store";

describe("compose windows", () => {
  beforeEach(() => useCompose.setState({ windows: [], expanded: null, openThread: null }));
  const keys = () => useCompose.getState().windows.map((w) => w.key);

  it("beyond the limit the oldest saved window gives way, never one with unsaved changes", () => {
    const { open, setUnsaved } = useCompose.getState();
    for (let i = 0; i < MAX_WINDOWS; i++) expect(open({})).toBe(true);
    const [first, second] = keys();
    setUnsaved(first!, true);
    expect(open({})).toBe(true);
    expect(keys()).not.toContain(second);
    expect(keys()).toContain(first);
    for (const k of keys()) setUnsaved(k, true);
    expect(open({})).toBe(false);
    expect(keys()).toHaveLength(MAX_WINDOWS);
  });

  it("reopening an open draft brings that window to the front instead of a second copy", () => {
    const { open, setMinimized, setDraftId } = useCompose.getState();
    open({ draftId: "d1" });
    open({});
    const [draftWin] = keys();
    setMinimized(draftWin!, true);
    open({ draftId: "d1" });
    const windows = useCompose.getState().windows;
    expect(windows).toHaveLength(2);
    expect(windows.at(-1)).toMatchObject({ key: draftWin, minimized: false });
    setDraftId(windows[0]!.key, "d2");
    open({ draftId: "d2" });
    expect(useCompose.getState().windows.at(-1)!.draftId).toBe("d2");
  });

  it("closing the expanded window clears the expanded state", () => {
    const { open, setExpanded, close } = useCompose.getState();
    open({});
    setExpanded(keys()[0]!);
    close(keys()[0]!);
    expect(useCompose.getState().expanded).toBeNull();
  });
});
