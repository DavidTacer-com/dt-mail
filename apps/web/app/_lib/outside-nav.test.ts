import { beforeEach, describe, expect, it, vi } from "vitest";
import { useCompose } from "./compose-store";
import { isAppPath, openFromOutside } from "./outside-nav";
import { useUi } from "./ui-store";
import { useSettings } from "../_components/SettingsDialog";

describe("openFromOutside (TASK-022b)", () => {
  beforeEach(() => {
    // No DOM in this project's unit tests: only the two calls the sweep makes.
    vi.stubGlobal("document", { querySelectorAll: () => [] });
    vi.stubGlobal("window", { dispatchEvent: () => true });
    useCompose.setState({ windows: [], expanded: null });
    useSettings.setState({ open: false });
    useUi.setState({ drawerOpen: false });
  });

  it("accepts only paths inside the app", () => {
    expect(isAppPath("/mail/inbox?thread=1")).toBe(true);
    for (const bad of ["//evil.example", "/\\evil.example", "https://evil.example", "mail", 3, undefined]) expect(isAppPath(bad)).toBe(false);
  });

  it("closes Settings and the drawer, minimises composers (kept), then navigates", () => {
    useSettings.getState().show();
    useUi.getState().setDrawerOpen(true);
    useCompose.getState().open({});
    const key = useCompose.getState().windows[0]!.key;
    useCompose.getState().setExpanded(key);
    const navigate = vi.fn();
    openFromOutside("/mail/inbox?thread=1", navigate);
    expect(useSettings.getState().open).toBe(false);
    expect(useUi.getState().drawerOpen).toBe(false);
    expect(useCompose.getState().windows).toMatchObject([{ key, minimized: true }]);
    expect(useCompose.getState().expanded).toBeNull();
    expect(navigate).toHaveBeenCalledWith("/mail/inbox?thread=1");
  });

  it("ignores a foreign url without touching anything", () => {
    useSettings.getState().show();
    const navigate = vi.fn();
    openFromOutside("//evil.example", navigate);
    expect(useSettings.getState().open).toBe(true);
    expect(navigate).not.toHaveBeenCalled();
  });
});
