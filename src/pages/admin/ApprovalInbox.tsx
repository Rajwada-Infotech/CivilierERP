import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getSocket } from "@/lib/socket";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { SheetShell } from "@/components/sheet/Sheet";
import { ClipboardCheck, Receipt, RefreshCw, Inbox, SlidersHorizontal, ArrowDownWideNarrow, ArrowUpWideNarrow, Search, X, ChevronDown, ChevronRight } from "lucide-react";
import { MultiSelectDropdown, type MultiSelectOption } from "@/components/ui/MultiSelectDropdown";
import { InboxItem, MODULE_CONFIG, ALL_MODULES, CATEGORY_META, CATEGORY_ORDER, categoryOf, DISPLAY_GROUP, MODULE_ORDER, moduleOrderOf, fetchInbox } from "./approvalInbox/config";
import { InboxRow } from "./approvalInbox/InboxRow";

// The module catalogue and helpers live in ./approvalInbox/config; re-exported here because
// ApprovalReviewPanel (and anything older) imports them from this file.
export * from "./approvalInbox/config";

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const RULE = "1px solid hsl(var(--foreground))";
const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
const ACT = "w-7 h-7 flex items-center justify-center border border-transparent text-muted-foreground hover:text-foreground hover:border-foreground transition-colors";
const TAG = "inline-flex items-center gap-1 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] px-1.5 py-0.5 border whitespace-nowrap";
const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";

const CHUNK_SIZE = 50;

// Document search: lower-cased text plus the same with every separator dropped, so "PAY 2026 00078" or
// "pay202600078" still finds PAY-2026-00078.
const bare = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "");
const searchText = (t: string) => `${t.toLowerCase()}\u0001${bare(t)}`;

// The project filter's key for a record: its project's name, or NO_PROJECT when it resolves to none.
const NO_PROJECT = "\u0000none";
const projectKey = (item: { ProjectName?: string | null }) => item.ProjectName?.trim() || NO_PROJECT;

const ChunkedModuleRows: React.FC<{
  items: InboxItem[];
  groupKey: string;
  onActionDone: () => void;
  onOptimisticUpdate: (recordId: string, module: string) => void;
}> = ({ items, groupKey, onActionDone, onOptimisticUpdate }) => {
  const [limit, setLimit] = useState(CHUNK_SIZE);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setLimit(CHUNK_SIZE);
  }, [groupKey]);

  const hasMore = limit < items.length;

  useEffect(() => {
    const el = sentinelRef.current;
    if (!hasMore || !el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setLimit((prev) => Math.min(items.length, prev + CHUNK_SIZE));
        }
      },
      { rootMargin: "300px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, items.length]);

  const visible = hasMore ? items.slice(0, limit) : items;

  return (
    <>
      {visible.map((item) => (
        <InboxRow
          key={`${item.Module}-${item.RecordId}`}
          item={item}
          onActionDone={onActionDone}
          onOptimisticUpdate={onOptimisticUpdate}
        />
      ))}
      {hasMore && (
        <div
          ref={sentinelRef}
          className="flex items-center justify-between gap-3 px-4 py-2.5 bg-muted/20 border-b border-foreground/15"
        >
          <span className={LBL}>
            Showing {visible.length.toLocaleString("en-IN")} of {items.length.toLocaleString("en-IN")}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setLimit((prev) => Math.min(items.length, prev + CHUNK_SIZE))}
              className={`${KEY} h-7 px-2.5 border border-foreground/40 text-foreground hover:border-foreground`}
            >
              Load {Math.min(CHUNK_SIZE, items.length - visible.length)} more
            </button>
            <button
              type="button"
              onClick={() => setLimit(items.length)}
              className={`${KEY} h-7 px-2.5 border border-foreground text-foreground hover:bg-primary/10`}
            >
              Show all ({items.length.toLocaleString("en-IN")})
            </button>
          </div>
        </div>
      )}
    </>
  );
};

// ─── Main Page ────────────────────────────────────────────────────────────────

const ApprovalInbox: React.FC = () => {
  const queryClient = useQueryClient();
  const rights = usePageRights("approval-inbox");
  // Multi-select, nested-by-category filter — replaces the old single-select
  // module tabs so an approver can pick e.g. "PO + GRN + Payment" at once
  // instead of flipping between one module at a time. Empty = every module.
  const [activeModules, setActiveModules] = useState<string[]>([]);
  // Projects to show (by the project each record resolves to); empty = every project. NO_PROJECT picks the records
  // that have none (journals, transfers between companies, ...).
  const [activeProjects, setActiveProjects] = useState<string[]>([]);
  const [dateSort, setDateSort] = useState<"desc" | "asc">("desc");
  // Free-text search over each item's own document number — separate from
  // the module-type filter above, which only ever matched module *names*
  // (e.g. "Journal Voucher"), not a document's Reference like
  // "JV-2026-00067". Typing a doc number into that filter's search box
  // matched nothing, which is what "document search isn't working" meant.
  const [docSearch, setDocSearch] = useState("");
  const deferredDocSearch = useDeferredValue(docSearch);
  // Which module groups (Material Request, Purchase Order, GRN, ...) are
  // expanded — collapsed by default, same reasoning as Work Allocation's
  // dependency chains: 64 flat rows across a dozen module types was the
  // actual complaint, not any one type's own row count. Keyed by category+
  // module so two different categories' same-named module (there are none
  // today, but nothing should assume it) can never collide.
  const [expandedModuleGroups, setExpandedModuleGroups] = useState<Set<string>>(new Set());
  const toggleModuleGroup = useCallback((key: string) => {
    setExpandedModuleGroups((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const {
    data: allItems = [],
    dataUpdatedAt,
    isLoading,
    isRefetching,
    refetch,
  } = useQuery({
    queryKey: ["approval-inbox"],
    queryFn: fetchInbox,
    refetchInterval: 60_000,
    staleTime: 30_000,
  });

  useEffect(() => {
    const invalidate = () => {
      queryClient.invalidateQueries({ queryKey: ["approval-inbox"] });
    };
    window.addEventListener("approval-action", invalidate);
    let socket: ReturnType<typeof getSocket> | null = null;
    try {
      socket = getSocket();
      socket.on("approval-action", invalidate);
      socket.on("approval-workflows:updated", invalidate);
      socket.on("permissions:updated", invalidate);
    } catch {
      /* socket unavailable */
    }
    return () => {
      window.removeEventListener("approval-action", invalidate);
      if (socket) {
        socket.off("approval-action", invalidate);
        socket.off("approval-workflows:updated", invalidate);
        socket.off("permissions:updated", invalidate);
      }
    };
  }, [queryClient]);

  const [removedKeys, setRemovedKeys] = useState<Set<string>>(new Set());

  // Approving/rejecting hides a row immediately (before the refetch this
  // same action triggers has actually landed) by key, keyed on Module +
  // RecordId. For most modules RecordId is stable forever once acted on,
  // so that's fine — but civilworkdpr-approval's RecordId is the RUNG id,
  // which is deliberately the SAME across every rework attempt of that
  // rung (see approvalInbox.js's own comment on that module). Without
  // this reset, rejecting attempt 1 permanently hid every later attempt
  // of the same rung from this session's inbox — including a fully
  // legitimate attempt 2 that QC re-approved and that genuinely needs
  // review — since removedKeys never had a reason to forget that key.
  // Any fresh fetch is authoritative for what's actually pending right
  // now, so it's always safe to drop the whole overlay once one lands.
  const lastClearedFetchRef = useRef(dataUpdatedAt);
  useEffect(() => {
    if (dataUpdatedAt !== lastClearedFetchRef.current) {
      lastClearedFetchRef.current = dataUpdatedAt;
      setRemovedKeys(new Set());
    }
  }, [dataUpdatedAt]);

  // Single O(N) pre-index pass per fetched payload: counts per module, pre-parsed
  // numeric timestamps, and pre-lowercased search strings. Eliminates O(M*N) filter
  // scans and thousands of Date allocations during filtering/sorting/toggling.
  const indexed = useMemo(() => {
    const countsByModule = new Map<string, number>();
    const countsByProject = new Map<string, number>();
    const metaByItem = new WeakMap<InboxItem, { ts: number; searchStr: string; key: string }>();
    for (const item of allItems) {
      countsByModule.set(item.Module, (countsByModule.get(item.Module) ?? 0) + 1);
      const pk = projectKey(item);
      countsByProject.set(pk, (countsByProject.get(pk) ?? 0) + 1);
      metaByItem.set(item, {
        // When the record was entered (its document date only where a module keeps no created time): the Date column
        // shows it, the date sort and "Oldest waiting" go by it.
        ts: (item.CreatedAt || item.RecordDate) ? new Date((item.CreatedAt || item.RecordDate)!).getTime() || 0 : 0,
        searchStr: searchText(`${item.Reference ?? ""}\0${String(item.RecordId)}\0${item.SourceTransferDocNo ?? ""}`),
        key: `${item.Module}-${item.RecordId}`,
      });
    }
    return { countsByModule, countsByProject, typesCount: countsByModule.size, metaByItem };
  }, [allItems]);

  const activeModuleSet = useMemo(() => new Set(activeModules), [activeModules]);
  const activeProjectSet = useMemo(() => new Set(activeProjects), [activeProjects]);

  const items = useMemo(() => {
    const q = deferredDocSearch.trim().toLowerCase();
    const qBare = bare(q);
    const hasFilter = activeModuleSet.size > 0;
    const filtered: InboxItem[] = [];
    for (const item of allItems) {
      if (hasFilter && !activeModuleSet.has(item.Module)) continue;
      if (activeProjectSet.size > 0 && !activeProjectSet.has(projectKey(item))) continue;
      const meta = indexed.metaByItem.get(item);
      if (meta && removedKeys.has(meta.key)) continue;
      if (q && !(meta && (meta.searchStr.includes(q) || (qBare && meta.searchStr.includes(qBare))))) continue;
      filtered.push(item);
    }
    filtered.sort((a, b) => {
      const moduleDelta = moduleOrderOf(a.Module) - moduleOrderOf(b.Module);
      if (moduleDelta !== 0) return moduleDelta;
      const da = indexed.metaByItem.get(a)?.ts ?? 0;
      const db = indexed.metaByItem.get(b)?.ts ?? 0;
      return dateSort === "desc" ? db - da : da - db;
    });
    return filtered;
  }, [allItems, activeModuleSet, activeProjectSet, removedKeys, deferredDocSearch, dateSort, indexed]);

  // Group into Category -> Module buckets in a single O(N) pass, preserving the
  // fixed CATEGORY_ORDER and within-category sorted order.
  const groupedItems = useMemo(() => {
    const byCat = new Map<string, { items: InboxItem[]; byModule: Map<string, InboxItem[]> }>();
    for (const item of items) {
      const cat = categoryOf(item.Module);
      let bucket = byCat.get(cat);
      if (!bucket) {
        bucket = { items: [], byModule: new Map() };
        byCat.set(cat, bucket);
      }
      bucket.items.push(item);
      const displayMod = DISPLAY_GROUP[item.Module] ?? item.Module;
      let modList = bucket.byModule.get(displayMod);
      if (!modList) {
        modList = [];
        bucket.byModule.set(displayMod, modList);
      }
      modList.push(item);
    }
    return CATEGORY_ORDER
      .filter((cat) => byCat.has(cat))
      .map((cat) => {
        const b = byCat.get(cat)!;
        return {
          cat,
          items: b.items,
          modules: Array.from(b.byModule.entries()),
        };
      });
  }, [items]);

  // A search opens every group holding a match: the groups start collapsed, so a found document sat hidden inside
  // its closed group and the search looked as if it had found nothing. Runs when the query changes, so a group the
  // user then closes stays closed; clearing the search puts the groups back as they were.
  const preSearchGroups = useRef<Set<string> | null>(null);
  const lastQuery = useRef("");
  useEffect(() => {
    const q = deferredDocSearch.trim();
    if (q === lastQuery.current) return;
    lastQuery.current = q;
    if (!q) {
      if (preSearchGroups.current) setExpandedModuleGroups(preSearchGroups.current);
      preSearchGroups.current = null;
      return;
    }
    setExpandedModuleGroups((prev) => {
      if (!preSearchGroups.current) preSearchGroups.current = prev;
      const next = new Set(prev);
      for (const g of groupedItems) for (const [mod] of g.modules) next.add(`${g.cat}:${mod}`);
      return next;
    });
  }, [deferredDocSearch, groupedItems]);

  // Feeds the nested filter dropdown — every module, grouped by its business
  // category, with an O(1) live pending-count hint per option.
  const moduleFilterOptions: MultiSelectOption[] = useMemo(
    () =>
      ALL_MODULES.map((mod) => ({
        id: mod,
        label: MODULE_CONFIG[mod].label,
        group: CATEGORY_META[categoryOf(mod)].label,
        hint: String(indexed.countsByModule.get(mod) || ""),
      })),
    [indexed],
  );

  // Every project that has something waiting, A–Z, with its count; "No project" last.
  const projectFilterOptions: MultiSelectOption[] = useMemo(() => {
    const names = Array.from(indexed.countsByProject.keys()).filter((k) => k !== NO_PROJECT).sort((a, b) => a.localeCompare(b));
    const opts = names.map((name) => ({ id: name, label: name, hint: String(indexed.countsByProject.get(name) || "") }));
    if (indexed.countsByProject.has(NO_PROJECT)) opts.push({ id: NO_PROJECT, label: "No project", hint: String(indexed.countsByProject.get(NO_PROJECT) || "") });
    return opts;
  }, [indexed]);

  const handleOptimisticUpdate = useCallback((recordId: string, module: string) => {
    setRemovedKeys((prev) => new Set(prev).add(`${module}-${recordId}`));
  }, []);

  const handleActionDone = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["approval-inbox"] });
    queryClient.invalidateQueries({ queryKey: ["payments"], exact: false });
    queryClient.invalidateQueries({ queryKey: ["boqs"], exact: false });
    // CRM booking financial data — milestone AmountPaid, money receipts, and
    // on-account balance all update when Finance approves a Received Payment
    // or Money Receipt. Without these, a booking detail open in another tab
    // shows stale figures (e.g. milestone still showing balance after payment clears).
    queryClient.invalidateQueries({ queryKey: ["crm-booking-detail"], exact: false });
    queryClient.invalidateQueries({ queryKey: ["crm-booking-money-receipts"], exact: false });
    queryClient.invalidateQueries({ queryKey: ["crm-booking-on-account"], exact: false });
    queryClient.invalidateQueries({ queryKey: ["crm-milestones"], exact: false });
    queryClient.invalidateQueries({ queryKey: ["crm-on-account"], exact: false });
    // Signal sidebar to immediately re-poll the pending-count badge.
    window.dispatchEvent(new CustomEvent("approval-action"));
  }, [queryClient]);

  const totalCount = allItems.length;

  // The record that has waited longest, for the "Oldest waiting" figure: counted from when it was entered, not its
  // document date (a backlog receipt dated 2024 but keyed in last week has waited a week). Falls back to the
  // document date where a module has no created time.
  const oldest = useMemo(() => {
    let best: InboxItem | null = null;
    let bestTs = Infinity;
    for (const item of allItems) {
      const t = indexed.metaByItem.get(item)?.ts ?? 0;
      if (t > 0 && t < bestTs) {
        bestTs = t;
        best = item;
      }
    }
    if (!best) return null;
    const days = Math.max(0, Math.floor((Date.now() - bestTs) / 86_400_000));
    return { days, ref: best.Reference || `${MODULE_CONFIG[best.Module]?.label ?? best.Module} #${best.RecordId}` };
  }, [allItems, indexed]);

  return (
    <>
      <Breadcrumbs items={["Approvals", "Inbox"]} />

      <SheetShell
        eyebrow="CivilierERP · Approvals"
        title="Approval inbox"
        subtitle="Every record waiting on your approval, across all modules, grouped by the kind of document."
        action={
          <button
            onClick={() => refetch()}
            disabled={isRefetching}
            className={`${KEY} h-9 px-4 border border-foreground text-foreground hover:bg-primary/10 shrink-0`}
            title="Refresh"
          >
            <RefreshCw size={12} className={isRefetching ? "animate-spin" : ""} />
            Refresh
          </button>
        }
      >
        <div className="bg-card" style={{ border: RULE }}>
          <div className="statrow" style={{ padding: "16px 16px 18px" }}>
            {[
              { label: "Waiting", value: totalCount, note: totalCount ? "records for you to act on" : "nothing waiting", red: false },
              {
                label: "Oldest waiting",
                value: oldest ? `${oldest.days} day${oldest.days === 1 ? "" : "s"}` : "—",
                note: oldest ? oldest.ref : "nothing waiting",
              },
              { label: "Showing", value: items.length, note: activeModules.length || activeProjects.length || docSearch.trim() ? "after search and filter" : "everything" },
            ].map((x) => (
              <div key={x.label}>
                <p className="label">{x.label}</p>
                <p className="figure" style={{ fontSize: "clamp(18px, 2vw, 26px)", marginTop: 9 }}>{isLoading ? "…" : typeof x.value === "number" ? x.value.toLocaleString("en-IN") : x.value}</p>
                <p className="truncate" title={x.note} style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.note}</p>
              </div>
            ))}
          </div>
        </div>
        {/* One compact bar: document search, type filter (nested by category, multi-select), project filter
            (multi-select) and the date-sort key. On a wide screen they sit on one line; narrower, they wrap. */}
        <div className="bg-card p-3 grid gap-2 grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)_auto] items-center" style={{ border: RULE }}>
          <div className="relative sm:col-span-2 xl:col-span-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={docSearch}
              onChange={(e) => setDocSearch(e.target.value)}
              placeholder="Search document number (e.g. JV-2026-00067)…"
              aria-label="Search by document number"
              className="w-full pl-9 pr-8 h-9 text-xs bg-card border border-foreground/40 focus:border-foreground text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
            />
            {docSearch && (
              <button
                type="button"
                onClick={() => setDocSearch("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-muted-foreground hover:text-foreground transition-colors" aria-label="Clear search"
                title="Clear search"
              >
                <X size={13} />
              </button>
            )}
          </div>
          <MultiSelectDropdown
            options={moduleFilterOptions}
            value={activeModules}
            onChange={setActiveModules}
            placeholder="All approval types"
            searchPlaceholder="Search PO, GRN, Payment…"
            itemNoun="type"
          />
          <MultiSelectDropdown
            className="sm:col-span-2 xl:col-span-1"
            options={projectFilterOptions}
            value={activeProjects}
            onChange={setActiveProjects}
            placeholder="All projects"
            searchPlaceholder="Search projects…"
            itemNoun="project"
          />
          <button
            onClick={() => setDateSort((s) => (s === "desc" ? "asc" : "desc"))}
            className={`${KEY} h-9 px-3 border border-foreground/40 text-muted-foreground hover:text-foreground hover:border-foreground whitespace-nowrap sm:row-start-1 sm:col-start-3 xl:col-start-4`}
            title="Toggle date sort order"
          >
            {dateSort === "desc" ? <ArrowDownWideNarrow size={12} /> : <ArrowUpWideNarrow size={12} />}
            {dateSort === "desc" ? "Newest first" : "Oldest first"}
          </button>
        </div>

        {/* Content */}
        <div className="bg-card" style={{ border: RULE }}>
          {isLoading ? (
            <div className="divide-y divide-foreground/10">
              {Array.from({ length: 5 }).map((_, i) => (
                <div
                  key={i}
                  className="flex items-center gap-4 px-4 py-3.5 animate-pulse"
                >
                  <div className="w-8 h-8 bg-muted shrink-0" />
                  <div className="flex-1 space-y-1.5">
                    <div className="h-3 w-32 rounded bg-muted" />
                    <div className="h-2.5 w-24 rounded bg-muted" />
                  </div>
                  <div className="h-6 w-20 bg-muted" />
                  <div className="h-7 w-24 bg-muted" />
                </div>
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center px-4">
              <p className="font-heading text-base font-bold tracking-tight text-foreground">
                {docSearch.trim()
                  ? `No document matches "${docSearch.trim()}"`
                  : activeModules.length > 0 || activeProjects.length > 0
                    ? "No pending items for the selected filter"
                    : "All clear"}
              </p>
              <p className="text-xs text-muted-foreground mt-1">
                {docSearch.trim()
                  ? "Clear the search to see the full inbox"
                  : activeModules.length > 0 || activeProjects.length > 0
                    ? "Clear the filters to see the full inbox"
                    : "No records are awaiting approval right now"}
              </p>
            </div>
          ) : (
            <div className="ai-wrap">
              {/* Desktop table header */}
              <div className="ai-head hidden items-center" style={{ borderBottom: RULE }}>
                <div className="ai-row ai-row-head flex-1 grid gap-2 pl-3 pr-4 py-2.5">
                {[
                  "Module / Ref",
                  "Entered",
                  "Created by",
                  "Party / Transfer",
                  "Project",
                  "Amount",
                  "Approved / Rejected By",
                  "Status",
                  "Actions",
                ].map((h) => (
                  <p
                    key={h}
                    className={LBL}
                  >
                    {h}
                  </p>
                ))}
                </div>
              </div>

              <div>
                {groupedItems.map(({ cat, items: catItems, modules }) => (
                  <div key={cat}>
                    {/* Category section header — only worth showing when the
                        current result set spans more than one category; a
                        filter narrow enough to leave just one category on
                        screen makes the header redundant. */}
                    {groupedItems.length > 1 && (
                      <div className="sticky top-0 z-[1] flex items-baseline gap-2 px-4 py-2 bg-card" style={{ boxShadow: "inset 0 -1px 0 hsl(var(--foreground))" }}>
                        <span className={HEAD}>{CATEGORY_META[cat].label}</span>
                        <span className="font-heading text-[0.6875rem] tabular-nums text-muted-foreground">{catItems.length}</span>
                      </div>
                    )}
                    {modules.map(([mod, modItems]) => {
                      const groupKey = `${cat}:${mod}`;
                      const expanded = expandedModuleGroups.has(groupKey);
                      const cfg = MODULE_CONFIG[mod];
                      const Icon = cfg?.icon ?? ClipboardCheck;
                      return (
                        <div key={groupKey}>
                          <button
                            type="button"
                            onClick={() => toggleModuleGroup(groupKey)}
                            className="w-full flex items-center gap-2.5 px-4 py-2.5 text-left hover:bg-primary/5 transition-colors border-b border-foreground/15"
                            aria-expanded={expanded}
                          >
                            {expanded ? (
                              <ChevronDown size={13} className="text-muted-foreground shrink-0" />
                            ) : (
                              <ChevronRight size={13} className="text-muted-foreground shrink-0" />
                            )}
                            <div className="w-7 h-7 flex items-center justify-center border border-foreground/40 text-foreground shrink-0">
                              <Icon size={13} />
                            </div>
                            <span className="text-sm font-semibold text-foreground">
                              {cfg?.label ?? mod}
                            </span>
                            <span className="font-heading text-[0.6875rem] font-semibold tabular-nums text-muted-foreground">
                              {modItems.length}
                            </span>
                          </button>
                          {expanded && (
                            <ChunkedModuleRows
                              items={modItems}
                              groupKey={groupKey}
                              onActionDone={handleActionDone}
                              onOptimisticUpdate={handleOptimisticUpdate}
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>

              <div className="px-4 py-2.5" style={{ borderTop: RULE }}>
                <p className={LBL}>
                  {items.length} record{items.length !== 1 ? "s" : ""} pending
                  approval
                  {activeModules.length > 0 &&
                    ` — ${activeModules.map((m) => MODULE_CONFIG[m]?.label ?? m).join(", ")}`}
                </p>
              </div>
            </div>
          )}
        </div>
      </SheetShell>
    </>
  );
};

export default ApprovalInbox;
