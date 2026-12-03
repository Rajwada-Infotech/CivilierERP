import React, { useMemo, useRef, useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ChevronDown, Search } from "lucide-react";

export interface LinkedTagItem {
  id: string | number;
  label: string;
  hint?: string | null;
  badge?: string | null;
}

interface LinkedTagsCellProps {
  items: LinkedTagItem[];
  noun: string;
  nounPlural?: string;
  emptyText?: string;
}

/**
 * Compact, single-line table cell for many-to-many tags (e.g. Suppliers on
 * an Item, or Supplied Items on a Supplier). Keeps row height uniform even
 * when a record has 50–500+ linked tags, and opens a searchable popover on
 * click when there is more than one tag.
 */
export const LinkedTagsCell: React.FC<LinkedTagsCellProps> = ({
  items,
  noun,
  nounPlural = `${noun}s`,
  emptyText = "—",
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(100);
  const searchRef = useRef<HTMLInputElement>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        (it.hint ? it.hint.toLowerCase().includes(q) : false) ||
        (it.badge ? it.badge.toLowerCase().includes(q) : false),
    );
  }, [items, query]);

  if (items.length === 0) {
    return <span className="text-xs text-muted-foreground/50">{emptyText}</span>;
  }

  if (items.length === 1) {
    const only = items[0];
    return (
      <span
        className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[0.6875rem] border border-foreground/30 bg-muted/40 text-foreground max-w-[160px]"
        title={only.hint ? `${only.label} (${only.hint})` : only.label}
      >
        <span className="truncate">{only.label}</span>
        {only.badge && (
          <span className="shrink-0 text-[0.5625rem] font-heading uppercase text-muted-foreground">
            {only.badge}
          </span>
        )}
      </span>
    );
  }

  const first = items[0];
  const remaining = items.length - 1;
  const visible = filtered.slice(0, limit);
  const hiddenCount = Math.max(0, filtered.length - visible.length);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setQuery("");
          setLimit(100);
        }
      }}
      modal
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={(e) => e.stopPropagation()}
          className="inline-flex items-center gap-1 max-w-full text-left group focus:outline-none"
          title={`View all ${items.length} ${nounPlural}`}
        >
          <span className="inline-flex items-center px-1.5 py-0.5 text-[0.6875rem] border border-foreground/30 bg-muted/40 text-foreground max-w-[115px] truncate group-hover:border-foreground transition-colors">
            {first.label}
          </span>
          <span className="inline-flex items-center gap-0.5 shrink-0 px-1.5 py-0.5 text-[0.625rem] font-heading font-semibold tabular-nums border border-foreground/40 bg-card text-foreground group-hover:bg-foreground group-hover:text-card transition-colors">
            +{remaining}
            <ChevronDown size={10} />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-72 p-0 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          searchRef.current?.focus();
        }}
      >
        <div className="px-3 py-2 border-b border-border bg-muted/40 flex items-center justify-between">
          <span className="font-heading text-[0.625rem] font-bold uppercase tracking-[0.1em] text-foreground">
            {items.length} {nounPlural}
          </span>
        </div>
        {items.length > 5 && (
          <div className="relative p-2 border-b border-border">
            <Search
              size={12}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
            />
            <input
              ref={searchRef}
              type="text"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setLimit(100);
              }}
              placeholder={`Search ${nounPlural}…`}
              className="w-full pl-6 pr-2 py-1 text-xs rounded bg-background border border-border focus:outline-none focus:ring-1 focus:ring-foreground"
            />
          </div>
        )}
        <div className="max-h-60 overflow-y-auto thin-scroll divide-y divide-border/50">
          {visible.length === 0 ? (
            <p className="px-3 py-4 text-xs text-muted-foreground text-center">
              No {noun} matches “{query}”.
            </p>
          ) : (
            visible.map((it) => (
              <div key={it.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                <span className="text-foreground truncate">{it.label}</span>
                <span className="shrink-0 flex items-center gap-1.5">
                  {it.hint && (
                    <span className="text-[0.6875rem] text-muted-foreground font-heading tabular-nums">
                      {it.hint}
                    </span>
                  )}
                  {it.badge && (
                    <span className="px-1.5 py-0.5 text-[0.5625rem] font-heading uppercase border border-foreground/30 text-foreground">
                      {it.badge}
                    </span>
                  )}
                </span>
              </div>
            ))
          )}
          {hiddenCount > 0 && (
            <div className="px-3 py-2 text-center bg-muted/20">
              <button
                type="button"
                onClick={() => setLimit((n) => n + 100)}
                className="text-[0.6875rem] font-heading font-semibold text-primary hover:underline"
              >
                Show {Math.min(100, hiddenCount)} more ({hiddenCount} remaining)
              </button>
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};

interface LinkedTagsPanelProps {
  items: LinkedTagItem[];
  noun: string;
  nounPlural?: string;
  emptyText?: string;
}

/**
 * Bounded, searchable list for View Detail modals/drawers so even 200+
 * linked items/suppliers never blow out modal height or force endless scrolling.
 */
export const LinkedTagsPanel: React.FC<LinkedTagsPanelProps> = ({
  items,
  noun,
  nounPlural = `${noun}s`,
  emptyText = "—",
}) => {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(80);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.label.toLowerCase().includes(q) ||
        (it.hint ? it.hint.toLowerCase().includes(q) : false) ||
        (it.badge ? it.badge.toLowerCase().includes(q) : false),
    );
  }, [items, query]);

  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyText}</p>;
  }

  const visible = filtered.slice(0, limit);
  const hiddenCount = Math.max(0, filtered.length - visible.length);

  return (
    <div className="space-y-2">
      {items.length > 6 && (
        <div className="relative">
          <Search
            size={12}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(80);
            }}
            placeholder={`Filter ${items.length} ${nounPlural}…`}
            className="w-full pl-7 pr-2.5 py-1.5 text-xs bg-card border border-foreground/30 focus:border-foreground focus:outline-none"
          />
        </div>
      )}
      <div className="max-h-44 overflow-y-auto thin-scroll border border-foreground/20 p-2 bg-muted/10">
        {visible.length === 0 ? (
          <p className="py-3 text-xs text-muted-foreground text-center">
            No {noun} matches “{query}”.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {visible.map((it) => (
              <span
                key={it.id}
                className="inline-flex items-center gap-1 px-2 py-0.5 text-xs border border-foreground/35 bg-card text-foreground"
              >
                <span>{it.label}</span>
                {it.hint && (
                  <span className="text-[0.625rem] text-muted-foreground">
                    ({it.hint})
                  </span>
                )}
                {it.badge && (
                  <span className="text-[0.5625rem] font-heading uppercase text-muted-foreground">
                    · {it.badge}
                  </span>
                )}
              </span>
            ))}
          </div>
        )}
        {hiddenCount > 0 && (
          <div className="pt-2 text-center">
            <button
              type="button"
              onClick={() => setLimit((n) => n + 80)}
              className="text-[0.6875rem] font-heading font-semibold text-primary hover:underline"
            >
              Show {Math.min(80, hiddenCount)} more ({hiddenCount} remaining)
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
