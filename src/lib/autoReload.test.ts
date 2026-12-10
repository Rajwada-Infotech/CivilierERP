import { beforeEach, describe, expect, it, vi } from "vitest";

describe("autoReload", () => {
  const reload = vi.fn();
  beforeEach(() => {
    vi.resetModules();
    sessionStorage.clear();
    reload.mockReset();
    Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, reload } });
  });

  it("marks its own reload, and the next load sees it once", async () => {
    const first = await import("./autoReload");
    expect(first.loadedByAutoReload()).toBe(false);
    first.autoReload();
    expect(reload).toHaveBeenCalledTimes(1);

    vi.resetModules(); // the page loads again
    const second = await import("./autoReload");
    expect(second.loadedByAutoReload()).toBe(true);

    vi.resetModules(); // and again (say the person pressed F5): that one is theirs
    const third = await import("./autoReload");
    expect(third.loadedByAutoReload()).toBe(false);
  });

  it("treats a reload the person did as manual", async () => {
    const mod = await import("./autoReload");
    expect(mod.loadedByAutoReload()).toBe(false);
  });
});
