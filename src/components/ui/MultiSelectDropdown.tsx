import React, { useMemo, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Check, ChevronsUpDown, Search, X } from "lucide-react";
import { cn, naturalCompare } from "@/lib/utils";

export interface MultiSelectOption {
  /** Stable identity. Coerced to string internally — `value` is always string[]. */
  id: string | number;
  label: string;
  /** Optional secondary text shown dimmed after the label (code, count, etc.). */
  hint?: string | null;
  /** When any option in the list sets this, the panel renders as a nested
   *  (grouped) list — a sticky section header per distinct group, options
   *  without one falling under "Other". Omit entirely for a flat list. */
  group?: string | null;
}

interface MultiSelectDropdownProps {
  options: MultiSelectOption[];
  /** Selected ids as strings. Accepts unknown so it drops straight into MasterPage custom fields. */
  value: unknown;
  onChange: (next: string[]) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  /** Noun used in the summary line and empty states, e.g. "payment plan". */
  itemNoun?: string;
  /** Shown above the list inside the panel — used for cascade/scope explanations. */
  note?: string;
  /** Rendered in place of the whole control when there are no options at all. */
  emptyMessage?: string;
  disabled?: boolean;
  /** Collapsed trigger stops listing names past this count and shows "+N more". */
  maxChipsInTrigger?: number;
  className?: string;
}

/**
 * Searchable multi-select in a dropdown.
 *
 * Replaces the inline wrap-of-pills pattern used by earlier tag pickers, which
 * grew unbounded — at 20+ options the pills pushed the rest of the form off
 * screen, and at 50+ the field was unusable. Here the collapsed trigger stays a
 * single row whatever the option count, and the list itself scrolls inside a
 * fixed-height panel with a search box over it.
 *
 * Uses Popover (which portals) rather than an absolutely-positioned panel on
 * purpose: MasterPage's form card is `overflow-hidden`, so an in-flow panel
 * gets clipped at the card's bottom edge.
 */
export const MultiSelectDropdown: React.FC<MultiSelectDropdownProps> = ({
  options,
  value,
  onChange,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  itemNoun = "item",
  note,
  emptyMessage,
  disabled = false,
  maxChipsInTrigger = 3,
  className,
}) => {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [viewMode, setViewMode] = useState<"all" | "selected">("all");
  const [renderLimit, setRenderLimit] = useState(150);
  const searchRef = useRef<HTMLInputElement>(null);

  const selected: string[] = useMemo(
    () => (Array.isArray(value) ? (value as unknown[]).map(String) : []),
    [value],
  );

  // Only ids that still exist in options — a plan can be untagged upstream (or
  // the block/project cascade can narrow the list) after a unit already
  // referenced it, and counting a stale id would report a selection the user
  // cannot see or clear.
  const liveSelected = useMemo(() => {
    const ids = new Set(options.map((o) => String(o.id)));
    return selected.filter((id) => ids.has(id));
  }, [options, selected]);

  const effectiveMode = liveSelected.length === 0 ? "all" : viewMode;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base =
      effectiveMode === "selected"
        ? options.filter((o) => liveSelected.includes(String(o.id)))
        : options;
    if (!q) return base;
    return base.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        (o.hint ? o.hint.toLowerCase().includes(q) : false) ||
        (o.group ? o.group.toLowerCase().includes(q) : false),
    );
  }, [options, search, effectiveMode, liveSelected]);

  const hasGroups = useMemo(() => options.some((o) => o.group), [options]);

  // Sort grouped options by (group, label) BEFORE slicing renderLimit so
  // group headers stay contiguous and "Show more" never duplicates groups.
  const orderedFiltered = useMemo(() => {
    if (!hasGroups) return filtered;
    return [...filtered].sort((a, b) => {
      const ga = a.group || "Other";
      const gb = b.group || "Other";
      if (ga !== gb) {
        if (ga === "Other") return 1;
        if (gb === "Other") return -1;
        const gCmp = naturalCompare(ga, gb);
        if (gCmp !== 0) return gCmp;
      }
      return naturalCompare(a.label, b.label);
    });
  }, [hasGroups, filtered]);

  // Cap rendered DOM rows so 1,000+ option lists stay instant on open & typing.
  const visibleFiltered = useMemo(
    () => orderedFiltered.slice(0, renderLimit),
    [orderedFiltered, renderLimit],
  );
  const hiddenCount = Math.max(0, orderedFiltered.length - visibleFiltered.length);

  const toggle = (id: string) =>
    onChange(
      liveSelected.includes(id)
        ? liveSelected.filter((x) => x !== id)
        : [...liveSelected, id],
    );

  const groupedFiltered = useMemo(() => {
    if (!hasGroups) return null;
    const byGroup = new Map<string, MultiSelectOption[]>();
    for (const o of visibleFiltered) {
      const key = o.group || "Other";
      if (!byGroup.has(key)) byGroup.set(key, []);
      byGroup.get(key)!.push(o);
    }
    return Array.from(byGroup.entries());
  }, [hasGroups, visibleFiltered]);

  const allFilteredSelected =
    filtered.length > 0 && filtered.every((o) => liveSelected.includes(String(o.id)));

  const toggleAllFiltered = () => {
    const filteredIds = filtered.map((o) => String(o.id));
    if (allFilteredSelected) {
      onChange(liveSelected.filter((id) => !filteredIds.includes(id)));
    } else {
      onChange(Array.from(new Set([...liveSelected, ...filteredIds])));
    }
  };

  if (!options.length) {
    return (
      <p className="text-[0.6875rem] text-muted-foreground">
        {emptyMessage ?? `No ${itemNoun}s available.`}
      </p>
    );
  }

  const chosen = options.filter((o) => liveSelected.includes(String(o.id)));
  const shown = chosen.slice(0, maxChipsInTrigger);
  const overflow = chosen.length - shown.length;

  return (
    // modal: inside a Dialog the list is portaled outside it, and the dialog's
    // scroll lock swallows wheel/touch scrolling there. A modal popover takes
    // over the scroll lock, so its own list scrolls.
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) {
          setSearch("");
          setRenderLimit(150);
          setViewMode("all");
        }
      }}
      modal
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={placeholder}
          className={cn(
            "w-full flex items-center gap-2 min-h-9 px-2.5 py-1.5 border border-foreground/40 bg-card text-left text-xs",
            "transition-colors hover:border-foreground",
            "focus:outline-none focus-visible:border-foreground",
            "disabled:opacity-50 disabled:cursor-not-allowed",
            className,
          )}
        >
          <span className="flex-1 flex flex-wrap items-center gap-1.5 min-w-0">
            {chosen.length === 0 ? (
              <span className="text-muted-foreground">{placeholder}</span>
            ) : (
              <>
                {shown.map((o) => (
                  <span
                    key={o.id}
                    className="inline-flex items-center max-w-[14rem] px-2 py-0.5 bg-primary/10 text-primary border border-primary/25 font-heading text-[0.6875rem]"
                  >
                    <span className="truncate">{o.label}</span>
                  </span>
                ))}
                {overflow > 0 && (
                  <span className="text-[0.6875rem] text-muted-foreground font-heading">
                    +{overflow} more
                  </span>
                )}
              </>
            )}
          </span>
          {chosen.length > 0 && (
            <span
              role="button"
              tabIndex={0}
              aria-label={`Clear all selected ${itemNoun}s`}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onChange([]);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  onChange([]);
                }
              }}
              className="shrink-0 p-0.5 rounded text-muted-foreground hover:text-destructive focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
            >
              <X size={13} />
            </span>
          )}
          <ChevronsUpDown size={13} className="shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        className="w-[min(28rem,calc(100vw-2rem))] p-0 overflow-hidden rounded-none border border-foreground bg-card shadow-none"
        onOpenAutoFocus={(e) => {
          // Land the caret in the search box rather than the first row, so a
          // long list is filtered by typing instead of scrolled.
          e.preventDefault();
          searchRef.current?.focus();
        }}
      >
        {note && (
          <p className="px-3 pt-2.5 pb-1 text-[0.6875rem] text-muted-foreground">{note}</p>
        )}

        <div className="p-2 border-b border-foreground/30 space-y-1.5">
          <div className="relative">
            <Search
              size={13}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <input
              ref={searchRef}
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setRenderLimit(150);
              }}
              placeholder={searchPlaceholder}
              className="w-full pl-7 pr-2 py-1.5 text-xs bg-card border border-foreground/40 focus:outline-none focus:border-foreground"
            />
          </div>
          {liveSelected.length > 0 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  setViewMode("all");
                  setRenderLimit(150);
                }}
                className={cn(
                  "px-2 py-0.5 border border-foreground/30 text-[0.625rem] font-heading uppercase tracking-wide transition-colors",
                  effectiveMode === "all"
                    ? "bg-foreground text-card font-semibold"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted",
                )}
              >
                All ({options.length})
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode("selected");
                  setRenderLimit(150);
                }}
                className={cn(
                  "px-2 py-0.5 border border-foreground/30 text-[0.625rem] font-heading uppercase tracking-wide transition-colors",
                  effectiveMode === "selected"
                    ? "bg-foreground text-card font-semibold"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted",
                )}
              >
                Selected ({liveSelected.length})
              </button>
            </div>
          )}
        </div>

        <div className="max-h-64 overflow-y-auto thin-scroll py-1">
          {filtered.length === 0 ? (
            <p className="px-3 py-4 text-xs text-muted-foreground text-center">
              No {itemNoun} matches “{search}”.
            </p>
          ) : groupedFiltered ? (
            groupedFiltered.map(([groupName, groupOptions]) => (
              <div key={groupName}>
                <div className="sticky top-0 z-10 px-3 py-1 text-[0.625rem] font-heading font-semibold uppercase tracking-wide text-muted-foreground bg-muted">
                  {groupName}
                </div>
                {groupOptions.map((o) => (
                  <OptionRow key={o.id} option={o} selected={liveSelected.includes(String(o.id))} onToggle={toggle} />
                ))}
              </div>
            ))
          ) : (
            visibleFiltered.map((o) => (
              <OptionRow key={o.id} option={o} selected={liveSelected.includes(String(o.id))} onToggle={toggle} />
            ))
          )}
          {hiddenCount > 0 && (
            <div className="px-3 py-2 border-t border-border/60 text-center">
              <button
                type="button"
                onClick={() => setRenderLimit((n) => n + 150)}
                className="text-[0.6875rem] font-heading font-semibold text-primary hover:underline"
              >
                Showing {visibleFiltered.length} of {filtered.length} — Show {Math.min(150, hiddenCount)} more
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-3 py-2 border-t border-foreground/30">
          <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
            {liveSelected.length} of {options.length} selected
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={toggleAllFiltered}
              disabled={filtered.length === 0}
              className="px-2 py-1 text-[0.6875rem] font-heading text-primary hover:bg-primary/10 disabled:opacity-40 transition-colors"
            >
              {allFilteredSelected
                ? search
                  ? "Deselect matches"
                  : "Deselect all"
                : search
                  ? "Select matches"
                  : "Select all"}
            </button>
            {liveSelected.length > 0 && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="px-2 py-1 text-[0.6875rem] font-heading text-muted-foreground hover:text-destructive hover:bg-destructive/10 transition-colors"
              >
                Clear
              </button>
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
};

const OptionRow: React.FC<{ option: MultiSelectOption; selected: boolean; onToggle: (id: string) => void }> = ({
  option,
  selected,
  onToggle,
}) => (
  <button
    type="button"
    role="option"
    aria-selected={selected}
    onClick={() => onToggle(String(option.id))}
    className={cn(
      "w-full flex items-center gap-2.5 px-3 py-2 text-left text-xs transition-colors border-b border-foreground/10 last:border-b-0",
      "hover:bg-foreground/5 focus:outline-none focus-visible:bg-foreground/5",
      selected && "bg-primary/10",
    )}
  >
    <span
      className={cn(
        "shrink-0 w-4 h-4 border flex items-center justify-center transition-colors",
        selected ? "bg-primary border-primary text-primary-foreground" : "border-foreground/40",
      )}
    >
      {selected && <Check size={11} strokeWidth={3} />}
    </span>
    <span className="flex-1 min-w-0 truncate text-foreground">{option.label}</span>
    {option.hint && <span className="shrink-0 text-[0.6875rem] text-muted-foreground">{option.hint}</span>}
  </button>
);

export default MultiSelectDropdown;
