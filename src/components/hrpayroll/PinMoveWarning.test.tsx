import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PinMoveError, updateWorkLocation, type PinMoveImpact } from "@/api/workLocationMasterApi";
import { PinMoveWarning } from "./PinMoveWarning";

const impact: PinMoveImpact = { risk: true, name: "Phase 2", from: { lat: 22.421963, lng: 88.404092 }, to: { lat: 22.42286, lng: 88.404638 }, moved: 114, radiusFrom: 50, radiusTo: 70, closing: false, days: 30, punches: 3, outside: 3, assigned: 7, punchedIn: 1, people: [{ employeeId: 1, name: "Asha", punches: 2, outside: 2 }] };
const show = (o: Partial<PinMoveImpact> = {}) => {
  const onBack = vi.fn(), onConfirm = vi.fn();
  render(<PinMoveWarning impact={{ ...impact, ...o }} saving={false} onBack={onBack} onConfirm={onConfirm} />);
  return { onBack, onConfirm, text: () => screen.getByRole("dialog").textContent ?? "" };
};
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} }));
afterEach(() => vi.unstubAllGlobals());

describe("PinMoveWarning", () => {
  it("shows old and new, how many and who", () => {
    const { text } = show();
    expect(text()).toContain("Pin22.421963, 88.40409222.422860, 88.404638Radius50 m70 m");
    expect(text()).toContain("The pin moves 114 m. 3 of 3 punches made here in the last 30 days would be refused.");
    expect(text()).toContain("1 employee is punched in here now");
    expect(text()).toContain("Asha2 of 2 refused");
  });
  it("a risky change can't be confirmed before the tick", () => {
    const { onBack, onConfirm } = show();
    const yes = screen.getByRole("button", { name: "Yes, move the pin" });
    fireEvent.click(yes);
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(yes);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
  it("a harmless move is a plain question", () => {
    const { text, onConfirm } = show({ risk: false, moved: 23, outside: 0, people: [] });
    expect(text()).toContain("Move this location by 23 m?");
    expect(text()).not.toContain("refused");
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Yes, move the pin" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
  it.each([[{ risk: false, moved: 0, radiusTo: 100 }, "Change this location?"], [{ closing: true }, "StatusActiveInactive"], [{ punches: 0, outside: 0, people: [] }, "no punches from the last 30 days"]])("other changes %#", (o, want) => {
    expect(show(o).text()).toContain(want);
  });
  it("the server's answer reaches the page as an impact, not a plain error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ code: "PIN_MOVE", error: "x", impact }), { status: 409 })));
    const e = await updateWorkLocation(2, { LocationName: "a", LocationCode: "b", Latitude: 1, Longitude: 1, Address: null, RadiusMeters: 70 }).catch((x) => x);
    expect(e).toBeInstanceOf(PinMoveError);
    expect(e.impact.moved).toBe(114);
  });
});
