import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, Search } from "lucide-react";

export interface SearchableOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface Props {
  options: SearchableOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  className?: string;
  /** The drawing-sheet look (the default everywhere); false keeps the old rounded one. */
  sheet?: boolean;
}

const GAP = 6;
const MAX_PANEL = 320;
const SEARCH_BAR = 46;

// A searchable dropdown that is aware of where it sits on screen. The panel
// portals to the nearest open Radix Dialog's own content element when one
// exists, `document.body` otherwise — NOT always straight to body, which
// is what broke this inside a dialog: Radix's focus trap and scroll lock
// both decide what's "inside" the dialog by DOM containment
// (`dialogContentEl.contains(target)`), and a plain `createPortal(...,
// document.body)` panel is a sibling of the dialog's own portal, not a
// descendant — so the trap kept yanking focus back out of the search
// input (typing didn't register) and the scroll lock refused to let the
// list scroll (see react-remove-scroll's handleScroll, which walks up
// from the event target and only allows it through if that walk stays
// inside the locked ref). Portaling into the dialog's own content element
// makes the panel a genuine descendant, so both mechanisms treat it as
// part of the dialog and leave it alone. Position math then has to be
// relative to that container's own box, not the viewport — DialogContent
// carries a CSS transform (its centering translate), which makes it the
// containing block for any `position: fixed` descendant, the same way it
// already was for the viewport when portaled to a plain `document.body`.
function findPositioningContainer(el: HTMLElement | null): HTMLElement {
  return (el?.closest('[role="dialog"]') as HTMLElement | null) ?? document.body;
}
export function SearchableSelect({
  options,
  value,
  onChange,
  placeholder = "— Select —",
  searchPlaceholder = "Search…",
  disabled,
  className = "",
  sheet = true,
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [renderLimit, setRenderLimit] = useState(150);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const updateRect = useCallback(() => {
    if (triggerRef.current) setRect(triggerRef.current.getBoundingClientRect());
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    setQuery("");
    setRenderLimit(150);
  }, []);

  useEffect(() => {
    if (!open) return;
    updateRect();
    window.addEventListener("scroll", updateRect, true);
    window.addEventListener("resize", updateRect);
    return () => {
      window.removeEventListener("scroll", updateRect, true);
      window.removeEventListener("resize", updateRect);
    };
  }, [open, updateRect]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || panelRef.current?.contains(t)) return;
      close();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open, close]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => o.label.toLowerCase().includes(q)) : options;
  }, [options, query]);

  useEffect(() => setActive(0), [query, open]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const selected = options.find((o) => o.value === value);

  const pick = (o: SearchableOption | undefined) => {
    if (!o || o.disabled) return;
    onChange(o.value);
    close();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
      triggerRef.current?.focus();
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, filtered.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(filtered[active]);
    }
  };

  let panel: React.ReactNode = null;
  if (open && rect) {
    const containerEl = findPositioningContainer(triggerRef.current);
    const inDialog = containerEl !== document.body;
    // Bounds of whatever position:fixed actually resolves against — the
    // dialog's own box when portaled into one (see findPositioningContainer's
    // comment on why that's the containing block once a transform is
    // involved), or the plain viewport otherwise.
    const bounds = inDialog
      ? containerEl.getBoundingClientRect()
      : ({ top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight } as DOMRect);

    const relTop = rect.top - bounds.top;
    const relBottom = rect.bottom - bounds.top;
    const relLeft = rect.left - bounds.left;

    const spaceBelow = bounds.height - relBottom - GAP - 8;
    const spaceAbove = relTop - GAP - 8;
    // Open toward whichever side actually has more room — a trigger near
    // the bottom of a scrolled dialog (e.g. right after "Add Item" scrolls
    // a new row into view) could have "enough" room by a fixed threshold
    // while still being cramped compared to the space above.
    const openUp = spaceAbove > spaceBelow;
    // No floor here — clamping to a minimum used to let the panel claim
    // more height than physically exists on that side, rendering it past
    // the container's edge with no way to reach the clipped part (nothing
    // scrolls a `position: fixed` element into view). Worst case now is a
    // shorter-than-ideal but fully reachable list.
    const available = Math.max(60, openUp ? spaceAbove : spaceBelow);
    const panelMax = Math.min(MAX_PANEL, available);
    const width = Math.max(rect.width, 260);
    const left = Math.min(Math.max(8, relLeft), Math.max(8, bounds.width - width - 8));

    panel = createPortal(
      <div
        ref={panelRef}
        style={{
          position: "fixed",
          left,
          width,
          zIndex: 9999,
          ...(openUp ? { bottom: bounds.height - relTop + GAP } : { top: relBottom + GAP }),
        }}
        className={sheet ? "border border-foreground bg-card text-foreground overflow-hidden" : "rounded-lg border border-border bg-popover text-popover-foreground shadow-2xl overflow-hidden"}
      >
        <div className={sheet ? "p-1.5 border-b border-foreground/30" : "p-1.5 border-b border-border"}>
          <div className="relative">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              autoFocus
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setRenderLimit(150);
              }}
              onKeyDown={onKeyDown}
              placeholder={searchPlaceholder}
              className={sheet ? "w-full pl-7 pr-2 py-1.5 border border-foreground/40 focus:border-foreground bg-card text-sm outline-none" : "w-full pl-7 pr-2 py-1.5 rounded-md border border-border bg-background text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"}
            />
          </div>
        </div>
        <div ref={listRef} style={{ maxHeight: Math.max(80, panelMax - SEARCH_BAR) }} className={sheet ? "overflow-y-auto" : "overflow-y-auto p-1"}>
          {filtered.length === 0 ? (
            <p className="px-3 py-3 text-xs text-muted-foreground text-center">No matches</p>
          ) : (
            <>
              {filtered.slice(0, renderLimit).map((o, i) => (
                <button
                  key={o.value}
                  type="button"
                  data-idx={i}
                  disabled={o.disabled}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(o)}
                  className={`w-full flex items-center gap-2 text-left px-2.5 py-1.5 ${sheet ? "min-h-8 border-b border-foreground/10 last:border-b-0" : "rounded-md"} text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                    sheet
                      ? `${o.value === value ? "bg-primary/10 text-primary font-semibold" : i === active ? "bg-foreground/5 text-foreground" : "text-foreground"}`
                      : `${i === active ? "ss-opt-active text-foreground" : "text-foreground"} ${o.value === value ? "font-medium" : ""}`
                  }`}
                >
                  <span className="flex-1 truncate">{o.label}</span>
                  {o.value === value && <Check size={13} className={sheet ? "shrink-0" : "mod-text shrink-0"} />}
                </button>
              ))}
              {filtered.length > renderLimit && (
                <button
                  type="button"
                  onClick={() => setRenderLimit((n) => n + 150)}
                  className="w-full px-2.5 py-1.5 text-center text-xs font-medium text-primary hover:underline"
                >
                  Showing {renderLimit} of {filtered.length} — Show {Math.min(150, filtered.length - renderLimit)} more
                </button>
              )}
            </>
          )}
        </div>
      </div>,
      containerEl,
    );
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => (open ? close() : setOpen(true))}
        className={`w-full flex items-center justify-between gap-2 text-sm text-left disabled:opacity-50 ${sheet
          ? "h-9 px-2.5 border border-foreground/40 hover:border-foreground focus:border-foreground bg-card outline-none"
          : "px-3 py-2 rounded-lg border border-border bg-background focus:outline-none focus:ring-2 focus:ring-primary/30"} ${className}`}
      >
        <span className={`truncate ${selected ? "text-foreground" : "text-muted-foreground"}`}>
          {selected ? selected.label : placeholder}
        </span>
        <ChevronDown size={14} className="shrink-0 text-muted-foreground" />
      </button>
      {panel}
    </>
  );
}
