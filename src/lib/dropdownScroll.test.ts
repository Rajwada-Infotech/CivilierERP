import { afterEach, describe, expect, it, vi } from "vitest";
import { letDropdownsScrollInPopups } from "./dropdownScroll";

letDropdownsScrollInPopups();
const lock = vi.fn((e: Event) => e.preventDefault()); // what an open popup does
document.addEventListener("wheel", lock, { passive: false });
document.addEventListener("touchmove", lock, { passive: false });
afterEach(() => { lock.mockClear(); document.body.innerHTML = ""; });
const cancelled = (selector: string, type = "wheel") => !document.querySelector(selector)!.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));

describe("dropdown lists inside popups", () => {
  it("a list's options are kept from the popup's scroll lock", () => {
    document.body.innerHTML = `<select><option id="a">A</option><optgroup id="g" label="G"><option id="b">B</option></optgroup></select>`;
    for (const s of ["#a", "#b", "#g"]) { expect(cancelled(s)).toBe(false); expect(cancelled(s, "touchmove")).toBe(false); }
    expect(lock).not.toHaveBeenCalled();
  });
  it("everything else is still locked", () => {
    document.body.innerHTML = `<p id="p">x</p><select id="s"><option>A</option></select><select multiple><option id="m">A</option></select>`;
    for (const s of ["#p", "#s", "#m"]) expect(cancelled(s)).toBe(true);
  });
  it("a list placed in the body scrolls until its end; the page and the backdrop stay locked", () => {
    const list = `<div class="l" style="overflow-y:auto"><p>x</p></div>`;
    document.body.innerHTML = `<div id="root">${list}</div><div id="pop">${list}</div><div id="backdrop"></div>`;
    document.querySelectorAll(".l").forEach((l) => Object.defineProperties(l, { clientHeight: { value: 200 }, scrollHeight: { value: 900 } }));
    const wheel = (selector: string, deltaY: number) => !document.querySelector(selector)!.dispatchEvent(Object.assign(new Event("wheel", { bubbles: true, cancelable: true }), { deltaX: 0, deltaY }));
    expect(wheel("#pop p", 100)).toBe(false);
    expect(wheel("#pop p", -100)).toBe(true); // already at the top
    document.querySelector("#pop .l")!.scrollTop = 700;
    expect(wheel("#pop p", 100)).toBe(true); // at the end
    expect(wheel("#pop p", -100)).toBe(false);
    expect(cancelled("#pop p", "touchmove")).toBe(false);
    expect(wheel("#root p", 100)).toBe(true);
    expect(wheel("#backdrop", 100)).toBe(true);
  });
});
