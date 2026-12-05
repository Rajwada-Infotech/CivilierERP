import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Eye,
  Mail,
  MapPin,
  Phone,
  RefreshCw,
  UserCheck,
  UserPlus,
  Users,
} from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  CrmAppPage,
  CrmGrid,
  CrmRowMenu,
  exportGrid,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GridColumnChooser,
  GridSearch,
  GridTabs,
  GridToneMark,
  useGridPrefs,
  type GridCol,
} from "@/components/crm/CrmDataTable";
import { type CrmSort } from "@/hooks/useCrmListState";
import { cn } from "@/lib/utils";

interface PoolLead {
  Id: number;
  LeadUid: string;
  CustomerName: string;
  Mobile: string | null;
  AltMobile: string | null;
  Email: string | null;
  DateGenerated: string | null;
  SourceType: string | null;
  ChannelPartnerName?: string | null;
  PropertyType: string | null;
  BhkPreference: string | null;
  PreferredLocation: string | null;
  BudgetMin: number | null;
  BudgetMax: number | null;
  SalespersonName: string | null;
  CustomerId: number | null;
  CustomerNo: string | null;
  CustomerCreatedAt: string | null;
  ApplicationCount?: number;
  LatestApplicationId?: number | null;
  LatestApplicationNo?: string | null;
}

type LeadFilterTab = "waiting" | "overdue" | "made" | "this_month" | "all";

const NUM = "tabular-nums";
const fmtDate = (d: string | null) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
const lakh = (n: number) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} Cr` : `₹${(n / 1e5).toFixed(1)} L`);
const formatBudget = (l: PoolLead) =>
  l.BudgetMin || l.BudgetMax
    ? [l.BudgetMin, l.BudgetMax].filter(Boolean).map((n) => lakh(Number(n))).join(" – ")
    : "";
const daysSince = (d: string | null) => (d ? Math.floor((Date.now() - new Date(d).getTime()) / 86_400_000) : null);

function initialsOf(name: string): string {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "LD";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

async function fetchPool(): Promise<PoolLead[]> {
  const res = await fetchWithAuth("/api/crm/leads");
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || `Couldn't load the leads (${res.status}).`);
  return Array.isArray(body) ? body : [];
}

export default function CrmLeads() {
  const rights = usePageRights("crm-leads");
  const customerRights = usePageRights("crm-customers");
  const appRights = usePageRights("crm-applications");
  const navigate = useNavigate();

  const [tab, setTab] = useState<LeadFilterTab>("waiting");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CrmSort>({ key: "DateGenerated", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<Map<string | number, PoolLead>>(() => new Map());
  const [viewLead, setViewLead] = useState<PoolLead | null>(null);

  const {
    data: leads = [],
    isLoading,
    isError,
    error,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: ["crm-leads-pool"],
    queryFn: fetchPool,
    staleTime: 30_000,
  });

  const stats = useMemo(() => {
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);

    const waiting = leads.filter((l) => !l.CustomerId);
    const overdue = waiting.filter((l) => (daysSince(l.DateGenerated) ?? 0) > 7);
    const made = leads.filter((l) => Boolean(l.CustomerId));
    const withApp = made.filter((l) => (l.ApplicationCount ?? 0) > 0);
    const thisMonth = made.filter((l) => l.CustomerCreatedAt && new Date(l.CustomerCreatedAt) >= monthStart);
    const convPct = leads.length > 0 ? Math.round((made.length / leads.length) * 100) : 0;

    return {
      all: leads.length,
      waiting: waiting.length,
      overdue: overdue.length,
      made: made.length,
      withApp: withApp.length,
      thisMonth: thisMonth.length,
      convPct,
    };
  }, [leads]);

  const filtered = useMemo(() => {
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    const q = search.trim().toLowerCase();

    return leads.filter((l) => {
      if (tab === "waiting" && l.CustomerId) return false;
      if (tab === "overdue" && (l.CustomerId || (daysSince(l.DateGenerated) ?? 0) <= 7)) return false;
      if (tab === "made" && !l.CustomerId) return false;
      if (tab === "this_month" && (!l.CustomerId || !l.CustomerCreatedAt || new Date(l.CustomerCreatedAt) < monthStart)) {
        return false;
      }
      if (!q) return true;
      return (
        l.CustomerName.toLowerCase().includes(q) ||
        (l.LeadUid ?? "").toLowerCase().includes(q) ||
        (l.Mobile ?? "").toLowerCase().includes(q) ||
        (l.Email ?? "").toLowerCase().includes(q) ||
        (l.PreferredLocation ?? "").toLowerCase().includes(q) ||
        (l.PropertyType ?? "").toLowerCase().includes(q) ||
        (l.BhkPreference ?? "").toLowerCase().includes(q) ||
        (l.SourceType ?? "").toLowerCase().includes(q) ||
        (l.SalespersonName ?? "").toLowerCase().includes(q) ||
        (l.ChannelPartnerName ?? "").toLowerCase().includes(q) ||
        (l.CustomerNo ?? "").toLowerCase().includes(q)
      );
    });
  }, [leads, tab, search]);

  const sorted = useMemo(() => {
    const list = [...filtered];
    const dir = sort.dir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      if (sort.key === "DateGenerated") {
        const da = a.DateGenerated ? new Date(a.DateGenerated).getTime() : 0;
        const db = b.DateGenerated ? new Date(b.DateGenerated).getTime() : 0;
        return (da - db) * dir;
      }
      if (sort.key === "CustomerId") {
        return (Number(Boolean(a.CustomerId)) - Number(Boolean(b.CustomerId))) * dir;
      }
      const va = String((a as unknown as Record<string, unknown>)[sort.key] ?? "");
      const vb = String((b as unknown as Record<string, unknown>)[sort.key] ?? "");
      return va.localeCompare(vb, "en", { sensitivity: "base" }) * dir;
    });
    return list;
  }, [filtered, sort]);

  const cols: GridCol<PoolLead>[] = useMemo(
    () => [
      {
        id: "CustomerName",
        label: "Lead",
        locked: true,
        sortKey: "CustomerName",
        csv: (l) => `${l.LeadUid} · ${l.CustomerName}`,
        cell: (l) => {
          const age = daysSince(l.DateGenerated);
          const isOverdue = !l.CustomerId && age != null && age > 7;
          return (
            <div className="flex items-center gap-3 py-0.5">
              <div className="h-8 w-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center text-xs font-bold shrink-0">
                {initialsOf(l.CustomerName)}
              </div>
              <div className="min-w-0">
                <div className="font-semibold text-foreground truncate">{l.CustomerName}</div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span className={cn("font-mono", NUM)}>{l.LeadUid}</span>
                  <span>· {fmtDate(l.DateGenerated)}</span>
                  {!l.CustomerId && age != null && (
                    <span
                      className={cn(
                        "inline-flex items-center rounded-full px-1.5 py-0.2 text-[10px] font-medium",
                        isOverdue
                          ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {age === 0 ? "Today" : `${age}d`}
                    </span>
                  )}
                </div>
              </div>
            </div>
          );
        },
      },
      {
        id: "Mobile",
        label: "Contact",
        sortKey: "Mobile",
        csv: (l) => [l.Mobile, l.Email].filter(Boolean).join(" / "),
        cell: (l) => (
          <div className="space-y-0.5 text-xs">
            <div className={cn("text-foreground", NUM)}>{l.Mobile || "—"}</div>
            {l.Email && <div className="text-[11px] text-muted-foreground truncate max-w-[180px]">{l.Email}</div>}
          </div>
        ),
      },
      {
        id: "PropertyType",
        label: "Requirement & Budget",
        sortKey: "PropertyType",
        csv: (l) => [l.BhkPreference, l.PropertyType, l.PreferredLocation, formatBudget(l)].filter(Boolean).join(" · "),
        cell: (l) => {
          const pref = [l.BhkPreference, l.PropertyType].filter(Boolean).join(" ");
          const locBudget = [l.PreferredLocation, formatBudget(l)].filter(Boolean).join(" · ");
          return (
            <div className="space-y-0.5 text-xs">
              <div className="font-medium text-foreground">{pref || "—"}</div>
              {locBudget && <div className="text-[11px] text-muted-foreground truncate max-w-[210px]">{locBudget}</div>}
            </div>
          );
        },
      },
      {
        id: "SourceType",
        label: "Source & Owner",
        sortKey: "SourceType",
        csv: (l) => [l.SourceType, l.ChannelPartnerName, l.SalespersonName].filter(Boolean).join(" · "),
        cell: (l) => (
          <div className="space-y-0.5 text-xs">
            <div className="font-medium text-foreground">
              {l.SourceType || "—"}
              {l.ChannelPartnerName ? ` · ${l.ChannelPartnerName}` : ""}
            </div>
            {l.SalespersonName && <div className="text-[11px] text-muted-foreground">{l.SalespersonName}</div>}
          </div>
        ),
      },
      {
        id: "CustomerId",
        label: "CRM Stage",
        sortKey: "CustomerId",
        csv: (l) => (l.CustomerNo ? `${l.CustomerNo}${l.ApplicationCount ? ` (${l.ApplicationCount} app)` : ""}` : "Waiting"),
        cell: (l) =>
          l.CustomerId ? (
            <div className="space-y-1">
              <GridToneMark tone="done" text={l.CustomerNo || "Customer"} />
              {(l.ApplicationCount ?? 0) > 0 && (
                <div className="text-[11px] text-muted-foreground">
                  {l.LatestApplicationNo || `${l.ApplicationCount} Application(s)`}
                </div>
              )}
            </div>
          ) : (
            <GridToneMark tone="draft" text="Waiting for Customer" />
          ),
      },
      {
        id: "actions",
        label: "",
        align: "right",
        locked: true,
        cell: (l) => (
          <div className="flex items-center justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
            {l.CustomerId ? (
              (l.ApplicationCount ?? 0) === 0 && appRights.canCreate ? (
                <button
                  type="button"
                  onClick={() => navigate(`/crm/applications?new=1&customerId=${l.CustomerId}`)}
                  className={cn(GRID_BTN, "h-7 px-2.5 text-xs")}
                >
                  <ExternalLink className="h-3 w-3" />
                  New Application
                </button>
              ) : l.LatestApplicationId && appRights.canView ? (
                <button
                  type="button"
                  onClick={() => navigate(`/crm/applications?id=${l.LatestApplicationId}`)}
                  className={cn(GRID_BTN, "h-7 px-2.5 text-xs")}
                >
                  <ExternalLink className="h-3 w-3" />
                  View Application
                </button>
              ) : (
                customerRights.canView && (
                  <button
                    type="button"
                    onClick={() => navigate(`/crm/customers?customerId=${l.CustomerId}`)}
                    className={cn(GRID_BTN, "h-7 px-2.5 text-xs")}
                  >
                    <ExternalLink className="h-3 w-3" />
                    Customer
                  </button>
                )
              )
            ) : (
              customerRights.canCreate && (
                <button
                  type="button"
                  onClick={() => navigate(`/crm/customers?leadId=${l.Id}`)}
                  className={cn(GRID_BTN_BRAND, "h-7 px-2.5 text-xs")}
                >
                  <UserPlus className="h-3 w-3" />
                  Create Customer
                </button>
              )
            )}
            <CrmRowMenu
              items={[
                {
                  label: "View Lead Details",
                  icon: Eye,
                  onClick: () => setViewLead(l),
                },
                ...(!l.CustomerId && customerRights.canCreate
                  ? [
                      {
                        label: "Create Customer",
                        icon: UserPlus,
                        onClick: () => navigate(`/crm/customers?leadId=${l.Id}`),
                      },
                    ]
                  : []),
                    ...(l.CustomerId && (l.ApplicationCount ?? 0) === 0 && appRights.canCreate
                      ? [
                          {
                            label: "Start Application",
                            icon: ExternalLink,
                            onClick: () => navigate(`/crm/applications?new=1&customerId=${l.CustomerId}`),
                          },
                        ]
                      : l.CustomerId && l.LatestApplicationId && appRights.canView
                        ? [
                            {
                              label: "View Application",
                              icon: ExternalLink,
                              onClick: () => navigate(`/crm/applications?id=${l.LatestApplicationId}`),
                            },
                          ]
                        : []),
                    ...(l.CustomerId && customerRights.canView
                  ? [
                      {
                        label: "Open Customer Profile",
                        icon: ExternalLink,
                        onClick: () => navigate(`/crm/customers?customerId=${l.CustomerId}`),
                      },
                    ]
                  : []),
              ]}
            />
          </div>
        ),
      },
    ],
    [customerRights.canCreate, customerRights.canView, appRights.canCreate, appRights.canView, navigate],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-leads-pool", cols);
  const paged = sorted.slice((page - 1) * pageSize, page * pageSize);

  return (
    <div className="space-y-4">
      <Breadcrumbs items={["CRM", "Leads"]} />

      <CrmAppPage
        icon={Users}
        section="CRM · Pipeline"
        title="Converted Leads"
        subtitle="Leads handed over from Sales Automation, ready to become CRM customers and move into Applications."
        actions={
          <>
            <button type="button" onClick={() => refetch()} disabled={isFetching} className={GRID_BTN}>
              <RefreshCw className={cn("h-3.5 w-3.5", isFetching && "animate-spin")} />
              Refresh
            </button>
            <Link to="/crm/customers" className={GRID_BTN}>
              <ExternalLink className="h-3.5 w-3.5" />
              Customers
            </Link>
            {rights.canExport && (
              <button
                type="button"
                onClick={() => exportGrid(sorted, cols, "crm-leads")}
                disabled={sorted.length === 0}
                className={GRID_BTN}
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>
            )}
          </>
        }
      >
        {/* Interactive KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            onClick={() => {
              setTab("waiting");
              setPage(1);
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              tab === "waiting" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Waiting for Customer</span>
              <span className="h-8 w-8 rounded-lg bg-primary/10 flex items-center justify-center text-primary">
                <Clock size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.waiting.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Ready to convert to CRM customer</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setTab("overdue");
              setPage(1);
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              tab === "overdue" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Waiting &gt; 7 Days</span>
              <span
                className={cn(
                  "h-8 w-8 rounded-lg flex items-center justify-center",
                  stats.overdue > 0 ? "bg-amber-500/15 text-amber-600 dark:text-amber-400" : "bg-muted text-muted-foreground",
                )}
              >
                <CalendarClock size={15} />
              </span>
            </div>
            <div>
              <div
                className={cn(
                  "text-2xl font-bold tracking-tight",
                  stats.overdue > 0 ? "text-amber-600 dark:text-amber-400" : "text-foreground",
                  NUM,
                )}
              >
                {isLoading ? "…" : stats.overdue.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Older than 1 week</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setTab("made");
              setPage(1);
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              tab === "made" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Made Customers</span>
              <span className="h-8 w-8 rounded-lg bg-emerald-500/10 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.made.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Already in CRM Customers</p>
            </div>
          </button>

          <button
            type="button"
            onClick={() => {
              setTab("this_month");
              setPage(1);
            }}
            className={cn(
              "text-left rounded-xl border bg-card p-4 shadow-sm flex flex-col justify-between gap-2 transition-all hover:border-primary/50 hover:shadow-md",
              tab === "this_month" ? "border-primary ring-1 ring-primary/30" : "border-border",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Converted This Month</span>
              <span className="h-8 w-8 rounded-lg bg-blue-500/10 flex items-center justify-center text-blue-600 dark:text-blue-400">
                <UserCheck size={15} />
              </span>
            </div>
            <div>
              <div className={cn("text-2xl font-bold tracking-tight text-foreground", NUM)}>
                {isLoading ? "…" : stats.thisMonth.toLocaleString("en-IN")}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Customers created this month</p>
            </div>
          </button>
        </div>

        {/* Pipeline Handoff Progress Bar */}
        {!isLoading && stats.all > 0 && (
          <div className={cn(GRID_CARD, "px-4 py-3 flex flex-wrap items-center justify-between gap-4")}>
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-primary" />
                <span className="text-muted-foreground">SA Converted:</span>
                <span className={cn("font-semibold text-foreground", NUM)}>{stats.all}</span>
              </div>
              <span className="text-muted-foreground">→</span>
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
                <span className="text-muted-foreground">CRM Customers:</span>
                <span className={cn("font-semibold text-foreground", NUM)}>{stats.made}</span>
                <span className="text-muted-foreground">({stats.convPct}%)</span>
              </div>
              <span className="text-muted-foreground">→</span>
              <div className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full bg-blue-500" />
                <span className="text-muted-foreground">Applications Started:</span>
                <span className={cn("font-semibold text-foreground", NUM)}>{stats.withApp}</span>
              </div>
            </div>
            <div className="w-40 h-2 rounded-full bg-muted overflow-hidden shrink-0" title={`${stats.convPct}% converted to CRM customer`}>
              <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${stats.convPct}%` }} />
            </div>
          </div>
        )}

        {/* Main Workspace Card */}
        <div className={cn(GRID_CARD, "p-4 space-y-3")}>
          <GridTabs
            active={tab}
            label="Leads stage filter"
            onChange={(v) => {
              setTab(v as LeadFilterTab);
              setPage(1);
            }}
            tabs={[
              { key: "waiting", label: "Waiting", count: stats.waiting },
              { key: "overdue", label: "Overdue (> 7d)", count: stats.overdue },
              { key: "made", label: "Made Customers", count: stats.made },
              { key: "this_month", label: "This Month", count: stats.thisMonth },
              { key: "all", label: "All Leads", count: stats.all },
            ]}
          />

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex-1 min-w-[240px] max-w-md">
              <GridSearch
                value={search}
                onChange={(v) => {
                  setSearch(v);
                  setPage(1);
                }}
                placeholder="Search name, mobile, lead ID, location, salesperson…"
              />
            </div>
            <GridColumnChooser cols={cols} prefs={prefs} onChange={setPrefs} />
          </div>

          {!rights.canView && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive">
              You don&apos;t have permission to view this page.
            </div>
          )}

          {isError && (
            <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3.5 py-2.5 text-xs text-destructive flex items-center justify-between">
              <span>{(error as Error)?.message || "Couldn't load converted leads."}</span>
              <button type="button" onClick={() => refetch()} className={GRID_BTN}>
                Retry
              </button>
            </div>
          )}

          <CrmGrid
            rows={paged}
            cols={cols}
            prefs={prefs}
            onPrefs={setPrefs}
            rowKey={(l) => l.Id}
            onRowClick={(l) => setViewLead(l)}
            loading={isLoading}
            fetching={isFetching}
            sort={sort}
            onSort={(k) =>
              setSort((prev) => ({ key: k, dir: prev.key === k && prev.dir === "asc" ? "desc" : "asc" }))
            }
            selected={selected}
            onSelect={setSelected}
            page={page}
            pageSize={pageSize}
            total={sorted.length}
            onPage={setPage}
            onPageSize={(n) => {
              setPageSize(n);
              setPage(1);
            }}
            empty={
              <div className="space-y-1">
                <p className="text-sm font-medium text-foreground">
                  {search ? "No matching leads" : tab === "waiting" ? "No converted leads waiting" : "No leads in this view"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {search
                    ? "Try clearing your search or switching tabs."
                    : "Leads appear here once they are marked Converted in Sales Automation."}
                </p>
              </div>
            }
          />
        </div>
      </CrmAppPage>

      {/* Lead Inspector Modal */}
      <Dialog open={!!viewLead} onOpenChange={(o) => { if (!o) setViewLead(null); }}>
        <DialogContent className="sm:max-w-lg">
          {viewLead && (
            <>
              <DialogHeader>
                <div className="flex flex-wrap items-center gap-3 pr-6">
                  <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center text-sm font-bold shrink-0">
                    {initialsOf(viewLead.CustomerName)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <DialogTitle className="flex flex-wrap items-center gap-2">
                      <span className="truncate">{viewLead.CustomerName}</span>
                      <GridToneMark
                        tone={viewLead.CustomerId ? "done" : "draft"}
                        text={viewLead.CustomerId ? viewLead.CustomerNo || "Customer Created" : "Waiting for Customer"}
                      />
                    </DialogTitle>
                    <DialogDescription className="flex flex-wrap items-center gap-3 mt-1 text-xs">
                      <span className="font-mono">{viewLead.LeadUid}</span>
                      {viewLead.Mobile && (
                        <span className="inline-flex items-center gap-1">
                          <Phone className="h-3 w-3" /> {viewLead.Mobile}
                        </span>
                      )}
                      {viewLead.Email && (
                        <span className="inline-flex items-center gap-1">
                          <Mail className="h-3 w-3" /> {viewLead.Email}
                        </span>
                      )}
                    </DialogDescription>
                  </div>
                </div>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-3.5 rounded-xl border border-border p-4 text-xs">
                <div>
                  <div className="text-muted-foreground">Converted Date</div>
                  <div className={cn("mt-1 font-medium text-foreground", NUM)}>{fmtDate(viewLead.DateGenerated)}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Alternate Mobile</div>
                  <div className={cn("mt-1 font-medium text-foreground", NUM)}>{viewLead.AltMobile || "—"}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Requirement</div>
                  <div className="mt-1 font-medium text-foreground">
                    {[viewLead.BhkPreference, viewLead.PropertyType].filter(Boolean).join(" ") || "—"}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Budget</div>
                  <div className={cn("mt-1 font-medium text-foreground", NUM)}>{formatBudget(viewLead) || "—"}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Preferred Location</div>
                  <div className="mt-1 font-medium text-foreground inline-flex items-center gap-1">
                    {viewLead.PreferredLocation ? (
                      <>
                        <MapPin className="h-3 w-3 text-muted-foreground" />
                        {viewLead.PreferredLocation}
                      </>
                    ) : (
                      "—"
                    )}
                  </div>
                </div>
                <div>
                  <div className="text-muted-foreground">Salesperson</div>
                  <div className="mt-1 font-medium text-foreground">{viewLead.SalespersonName || "—"}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Lead Source</div>
                  <div className="mt-1 font-medium text-foreground">{viewLead.SourceType || "—"}</div>
                </div>
                <div>
                  <div className="text-muted-foreground">Channel Partner</div>
                  <div className="mt-1 font-medium text-foreground">{viewLead.ChannelPartnerName || "—"}</div>
                </div>
                {viewLead.CustomerId && (
                  <div className="col-span-2 pt-2 border-t border-border flex items-center justify-between">
                    <div>
                      <div className="text-muted-foreground">CRM Customer &amp; Applications</div>
                      <div className="mt-0.5 font-semibold text-foreground">
                        {viewLead.CustomerNo}
                        {(viewLead.ApplicationCount ?? 0) > 0
                          ? ` · ${viewLead.LatestApplicationNo || `${viewLead.ApplicationCount} Application(s)`}`
                          : " · No application yet"}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <DialogFooter>
                <button type="button" onClick={() => setViewLead(null)} className={GRID_BTN}>
                  Close
                </button>
                {viewLead.CustomerId ? (
                  customerRights.canView && (
                    <button
                      type="button"
                      onClick={() => {
                        const cid = viewLead.CustomerId;
                        setViewLead(null);
                        navigate(`/crm/customers?customerId=${cid}`);
                      }}
                      className={GRID_BTN_BRAND}
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Open Customer Profile
                    </button>
                  )
                ) : (
                  customerRights.canCreate && (
                    <button
                      type="button"
                      onClick={() => {
                        const lid = viewLead.Id;
                        setViewLead(null);
                        navigate(`/crm/customers?leadId=${lid}`);
                      }}
                      className={GRID_BTN_BRAND}
                    >
                      <UserPlus className="h-3.5 w-3.5" />
                      Create Customer
                    </button>
                  )
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
