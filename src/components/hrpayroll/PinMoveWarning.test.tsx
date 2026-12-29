import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PinMoveError, updateWorkLocation, type PinMoveImpact } from "@/api/workLocationMasterApi";
import { PinMoveWarning } from "./PinMoveWarning";

const impact: PinMoveImpact = { name: "Phase 2", moved: 114, radiusFrom: 50, radiusTo: 70, closing: false, days: 30, punches: 3, outside: 3, assigned: 7, punchedIn: 1, people: [{ employeeId: 1, name: "Asha", punches: 2, outside: 2 }] };
const show = (o: Partial<PinMoveImpact> = {}) => {
  const onBack = vi.fn(), onConfirm = vi.fn();
  render(<PinMoveWarning impact={{ ...impact, ...o }} saving={false} onBack={onBack} onConfirm={onConfirm} />);
  return { onBack, onConfirm, text: () => screen.getByRole("dialog").textContent ?? "" };
};
beforeEach(() => vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} }));
afterEach(() => vi.unstubAllGlobals());

describe("PinMoveWarning", () => {
  it("says how far, how many and who", () => {
    const { text } = show();
    expect(text()).toContain("The pin moves 114 m and the radius goes from 50 m to 70 m. 3 of 3 punches made here in the last 30 days would be refused.");
    expect(text()).toContain("1 employee is punched in here now.");
    expect(text()).toContain("Asha2 of 2 refused");
  });
  it.each([[{ moved: 0, radiusTo: 10 }, "The radius goes from 50 m to 10 m."], [{ closing: true }, "It becomes inactive."], [{ punches: 0, outside: 0, people: [] }, "no punches from the last 30 days"]])("other changes %#", (o, want) => {
    expect(show(o).text()).toContain(want);
  });
  it("goes back or saves", () => {
    const { onBack, onConfirm } = show();
    fireEvent.click(screen.getByRole("button", { name: "Go back" }));
    expect([onBack.mock.calls.length, onConfirm.mock.calls.length]).toEqual([1, 0]);
    fireEvent.click(screen.getByRole("button", { name: "Save anyway" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
  it("the server's answer reaches the page as an impact, not a plain error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ code: "PIN_MOVE", error: "x", impact }), { status: 409 })));
    const e = await updateWorkLocation(2, { LocationName: "a", LocationCode: "b", Latitude: 1, Longitude: 1, Address: null, RadiusMeters: 70 }).catch((x) => x);
    expect(e).toBeInstanceOf(PinMoveError);
    expect(e.impact.moved).toBe(114);
  });
});
