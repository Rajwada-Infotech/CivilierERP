/**
 * Lets dropdown lists scroll by wheel or finger while a popup is open.
 *
 * An open popup (Radix Dialog / Sheet) locks the page: a listener on the document cancels every wheel and touch move that
 * isn't inside the popup's own element. Two kinds of list are caught by that although they belong to the popup:
 *  - the browser's own <select> list (::picker(select) is not an element, so the lock can't see that it scrolls);
 *  - lists placed directly in <body> (popovers, account / item / company pickers).
 * Their events are stopped before they reach the lock. The page itself (#root) and the backdrop stay locked.
 */
const canScroll = (el: Element, e: Event) => {
  const { overflowX, overflowY } = getComputedStyle(el);
  const free = (overflow: string, pos: number, size: number, full: number, d: number) =>
    /auto|scroll/.test(overflow) && full > size && (d === 0 || (d > 0 ? pos + size < full - 1 : pos > 0));
  const { deltaX = 0, deltaY = 0 } = e as WheelEvent; // a touch move has none: any room will do
  const sideways = Math.abs(deltaX) > Math.abs(deltaY);
  return (!sideways && free(overflowY, el.scrollTop, el.clientHeight, el.scrollHeight, deltaY))
    || ((sideways || e.type === "touchmove") && free(overflowX, el.scrollLeft, el.clientWidth, el.scrollWidth, deltaX));
};

export function letDropdownsScrollInPopups(body: HTMLElement = document.body) {
  const keepFromLock = (e: Event) => {
    if (!(e.target instanceof Element)) return;
    if (e.target.closest("option, optgroup")?.closest("select:not([multiple]):not([size])")) return e.stopPropagation();
    if (e.target.closest("#root")) return;
    for (let el: Element | null = e.target; el && el !== body; el = el.parentElement) if (canScroll(el, e)) return e.stopPropagation();
  };
  body.addEventListener("wheel", keepFromLock, { passive: true });
  body.addEventListener("touchmove", keepFromLock, { passive: true });
}
