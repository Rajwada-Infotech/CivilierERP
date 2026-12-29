import React, { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell, SheetMark, type MarkTone } from "@/components/sheet/Sheet";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { exportToXlsx, exportToPdf, type ExportColumn } from "@/lib/export";
import {
  Download,
  FileSpreadsheet,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Search,
  X,
  RotateCcw,
  Calendar,
  Megaphone,
  TrendingUp,
  Users,
  ClipboardList,
  BarChart3,
  Target,
  DollarSign,
  MapPin,
  UserCheck,
  Award,
  Activity,
  Layers,
  Building2,
  XCircle,
} from "lucide-react";
import { DateInput } from "@/components/ui/date-input";
import { sourceLabel } from "@/components/sa/leadStages";
import { formatINR } from "@/utils/formatCurrency";
import { fmtPct } from "@/components/sa/saCells";
import { getStatusLabel } from "@/components/StatusBadge";
import { naturalCompare } from "@/lib/utils";

interface ReportDef {
  key: string;
  label: string;
  shortLabel: string;
  desc: string;
  icon: React.ElementType;
  cols: string[];
  /** Primary label column & primary metric column for the top visual breakdown */
  labelCol: string;
  barCol: string;
  /** Cumulative reports read lifetime Spend/Budget fields and ignore date range */
  cumulative?: boolean;
}

interface ReportGroup {
  id: string;
  group: string;
  reports: ReportDef[];
}

const REPORT_GROUPS: ReportGroup[] = [
  {
    id: "marketing",
    group: "Marketing & Campaigns",
    reports: [
      {
        key: "lead-source",
        label: "Lead Source",
        shortLabel: "Lead Source",
        desc: "Leads, bookings, and losses by source platform",
        icon: Layers,
        cols: ["Platform", "TotalLeads", "Bookings", "Lost"],
        labelCol: "Platform",
        barCol: "TotalLeads",
      },
      {
        key: "campaign-performance",
        label: "Campaign Performance",
        shortLabel: "Campaigns",
        desc: "Spend, leads, and conversion per campaign",
        icon: Megaphone,
        cols: ["CampaignCode", "Name", "Budget", "Status", "TotalAds", "TotalLeads", "CostSpent", "Bookings", "ConversionPct"],
        labelCol: "Name",
        barCol: "TotalLeads",
        cumulative: true,
      },
      {
        key: "ad-performance",
        label: "Advertisement Performance",
        shortLabel: "Ads & ROI",
        desc: "Spend, leads, and ROI per ad",
        icon: BarChart3,
        cols: ["Name", "CampaignName", "Status", "Budget", "Spent", "LeadsGenerated", "Bookings", "CostPerLead", "ConversionRate", "RevenueGenerated", "RoiPercent"],
        labelCol: "Name",
        barCol: "LeadsGenerated",
        cumulative: true,
      },
      {
        key: "daily-ad-performance",
        label: "Daily Reach & Cost",
        shortLabel: "Daily Reach",
        desc: "Day-by-day reach and cost per ad",
        icon: Activity,
        cols: ["ReportDate", "AdName", "CampaignName", "DailyReach", "DailyCost", "CostPerLead"],
        labelCol: "AdName",
        barCol: "DailyReach",
      },
      {
        key: "cost-per-lead",
        label: "Cost Per Lead",
        shortLabel: "Cost / Lead",
        desc: "Spend-to-lead efficiency per campaign",
        icon: DollarSign,
        cols: ["CampaignName", "CampaignCode", "TotalSpent", "TotalLeads", "CostPerLead"],
        labelCol: "CampaignName",
        barCol: "TotalSpent",
        cumulative: true,
      },
      {
        key: "marketing-roi",
        label: "Marketing ROI",
        shortLabel: "Marketing ROI",
        desc: "Spend vs. revenue per campaign",
        icon: TrendingUp,
        cols: ["CampaignName", "CampaignCode", "Budget", "TotalSpent", "TotalLeads", "Bookings", "RevenueGenerated", "RoiPercent"],
        labelCol: "CampaignName",
        barCol: "RevenueGenerated",
        cumulative: true,
      },
    ],
  },
  {
    id: "sales",
    group: "Sales & Team",
    reports: [
      {
        key: "sales-performance",
        label: "Sales Performance",
        shortLabel: "Salespersons",
        desc: "Leads, calls, visits, and bookings per salesperson",
        icon: Users,
        cols: ["SalespersonName", "LeadsHandled", "CallsMade", "SiteVisits", "Bookings"],
        labelCol: "SalespersonName",
        barCol: "LeadsHandled",
      },
      {
        key: "team-leader-performance",
        label: "Team Leader Performance",
        shortLabel: "Team Leaders",
        desc: "Distribution and bookings per team lead",
        icon: Award,
        cols: ["TeamLeadName", "LeadsReceived", "LeadsDistributed", "PendingDistribution", "TeamBookings"],
        labelCol: "TeamLeadName",
        barCol: "LeadsReceived",
      },
      {
        key: "executive-performance",
        label: "Executive Performance",
        shortLabel: "Executives",
        desc: "Site visits assigned vs. completed per executive",
        icon: UserCheck,
        cols: ["ExecutiveName", "VisitsAssigned", "VisitsCompleted", "VisitsNoShow", "VisitsCancelled"],
        labelCol: "ExecutiveName",
        barCol: "VisitsCompleted",
      },
      {
        key: "booking-conversion",
        label: "Booking Conversion",
        shortLabel: "Conversion",
        desc: "Lead-to-booking conversion per campaign",
        icon: Target,
        cols: ["CampaignName", "CampaignCode", "TotalLeads", "Visited", "Booked", "ConversionPct"],
        labelCol: "CampaignName",
        barCol: "Booked",
      },
    ],
  },
  {
    id: "customers",
    group: "Customers",
    reports: [
      {
        key: "lost-reasons",
        label: "Lost Reasons",
        shortLabel: "Lost Reasons",
        desc: "Why leads were lost, and how many had already visited",
        icon: XCircle,
        cols: ["Reason", "LostLeads", "LostAfterVisit", "ToContactAgainCount"],
        labelCol: "Reason",
        barCol: "LostLeads",
      },
      {
        key: "units-shown",
        label: "Units Shown",
        shortLabel: "Units Shown",
        desc: "Units customers were shown, what they thought and the prices offered",
        icon: Building2,
        cols: ["UnitName", "BlockName", "ProjectName", "ShownCount", "LikedCount", "NotLikedCount", "Booked", "LowestOffered", "HighestOffered"],
        labelCol: "UnitName",
        barCol: "LikedCount",
      },
    ],
  },
  {
    id: "operations",
    group: "Operations",
    reports: [
      {
        key: "inquiry-status",
        label: "Inquiry Status",
        shortLabel: "Inquiry Status",
        desc: "Count of inquiries by current status",
        icon: ClipboardList,
        cols: ["Status", "Cnt"],
        labelCol: "Status",
        barCol: "Cnt",
      },
      {
        key: "site-visit",
        label: "Site Visit",
        shortLabel: "Site Visits",
        desc: "Scheduled and completed site visits",
        icon: MapPin,
        cols: ["CustomerName", "Mobile", "ProjectName", "ExecutiveName", "PreferredDate", "Status"],
        labelCol: "ProjectName",
        barCol: "",
      },
    ],
  },
];

const REPORTS = REPORT_GROUPS.flatMap((g) => g.reports);
const HIDDEN_ID_COLS = new Set(["Id", "UserId", "AdId"]);

async function fetchReport(key: string, from?: string, to?: string): Promise<any[]> {
  const params = new URLSearchParams();
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const qs = params.toString();
  const res = await fetchWithAuth(`/api/sa/reports/${key}${qs ? `?${qs}` : ""}`);
  if (!res.ok) throw await failure(res, "Couldn't load the report.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

// ── Column kinds & formatting ────────────────────────────────────────────────
type Kind = "money" | "unit_money" | "pct" | "date" | "count" | "status" | "text";

const kindOf = (col: string): Kind => {
  if (col === "Status") return "status";
  if (/(Pct|Percent|Rate$|^ROI$)/i.test(col)) return "pct";
  if (/^(CostPerLead|DailyCost|LowestOffered|HighestOffered)$/i.test(col)) return "unit_money";
  if (/(Budget|Spent|Spend|Cost|Revenue|Value|Amount)/i.test(col)) return "money";
  if (/(Date|At$)/.test(col)) return "date";
  if (/(Count|Cnt|Total|Leads|Bookings|Booked|Visits|Visited|Calls|Lost|Ads|Reach|Received|Distributed|Pending|Handled)/i.test(col)) return "count";
  return "text";
};

const HEADER_WORDS: Record<string, string> = { Cnt: "Count", Roi: "ROI", Pct: "%", Percent: "%" };
const formatHeader = (key: string) =>
  key.replace(/([a-z])([A-Z])/g, "$1 $2").split(" ").map((w) => HEADER_WORDS[w] ?? w).join(" ");

function formatCell(value: any, kind: Kind): string {
  if (value === null || value === undefined || value === "") return "—";
  if (kind === "status") return getStatusLabel(String(value));
  if (kind === "money" || kind === "unit_money") return formatINR(value);
  if (kind === "pct") return fmtPct(Number(value) || 0);
  if (kind === "date") {
    const d = new Date(value);
    return isNaN(d.getTime()) ? String(value) : d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
  }
  if (typeof value === "number") return Number.isInteger(value) ? value.toLocaleString("en-IN") : value.toFixed(2);
  return String(value);
}

function statusTone(raw: string): MarkTone {
  const s = String(raw || "").toLowerCase();
  if (/(active|completed|booked|converted|approved|paid)/.test(s)) return "done";
  if (/(lost|cancelled|rejected|paused|inactive)/.test(s)) return "stopped";
  if (/(pending|scheduled|rescheduled|followup|draft)/.test(s)) return "waiting";
  return "draft";
}

// ── Date presets ─────────────────────────────────────────────────────────────
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const PRESETS: { label: string; range: () => [string, string] }[] = [
  { label: "7D", range: () => { const t = new Date(); const f = new Date(); f.setDate(t.getDate() - 6); return [ymd(f), ymd(t)]; } },
  { label: "This Month", range: () => { const t = new Date(); return [ymd(new Date(t.getFullYear(), t.getMonth(), 1)), ymd(t)]; } },
  { label: "Last Month", range: () => { const t = new Date(); return [ymd(new Date(t.getFullYear(), t.getMonth() - 1, 1)), ymd(new Date(t.getFullYear(), t.getMonth(), 0))]; } },
  { label: "This FY", range: () => { const t = new Date(); const y = t.getMonth() >= 3 ? t.getFullYear() : t.getFullYear() - 1; return [ymd(new Date(y, 3, 1)), ymd(t)]; } },
];

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
const KEY = "font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 disabled:cursor-not-allowed";
const KEY_LINE = `${KEY} border border-foreground text-foreground hover:bg-primary/10`;
const RULE = "1px solid hsl(var(--foreground))";

const SaReports: React.FC = () => {
  usePageRights("sa-reports");
  const [searchParams, setSearchParams] = useSearchParams();

  const paramReport = searchParams.get("report");
  const selected = REPORTS.some((r) => r.key === paramReport) ? paramReport! : REPORTS[0].key;
  const dateFrom = searchParams.get("from") ?? "";
  const dateTo = searchParams.get("to") ?? "";
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null);
  const [showBreakdown, setShowBreakdown] = useState(true);

  const report = REPORTS.find((r) => r.key === selected) ?? REPORTS[0];
  const activeGroup = REPORT_GROUPS.find((g) => g.reports.some((r) => r.key === selected)) ?? REPORT_GROUPS[0];
  const supportsDate = !report.cumulative;
  const effectiveFrom = supportsDate ? dateFrom : "";
  const effectiveTo = supportsDate ? dateTo : "";

  const { data: rows = [], isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["sa-report", selected, effectiveFrom, effectiveTo],
    queryFn: () => fetchReport(selected, effectiveFrom || undefined, effectiveTo || undefined),
    staleTime: 60_000,
  });

  const columns = useMemo(() => {
    const rawCols = rows.length ? Object.keys(rows[0]) : report.cols;
    return rawCols.filter((c) => !HIDDEN_ID_COLS.has(c));
  }, [rows, report]);

  const kinds = useMemo(
    () => Object.fromEntries(columns.map((c) => [c, kindOf(c)])) as Record<string, Kind>,
    [columns],
  );

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    let out = q
      ? rows.filter((r) =>
          columns.some((c) => {
            const raw = String(r[c] ?? "").toLowerCase();
            const fmt = kinds[c] === "status" ? getStatusLabel(String(r[c] ?? "")).toLowerCase() : "";
            return raw.includes(q) || fmt.includes(q);
          }),
        )
      : rows;
    if (sort) {
      out = [...out].sort((a, b) => {
        const x = a[sort.col], y = b[sort.col];
        const nx = Number(x), ny = Number(y);
        const cmp =
          x != null && y != null && !isNaN(nx) && !isNaN(ny) && kinds[sort.col] !== "text" && kinds[sort.col] !== "status"
            ? nx - ny
            : naturalCompare(x, y);
        return cmp * sort.dir;
      });
    }
    return out;
  }, [rows, columns, kinds, search, sort]);

  // Totals only for additive amounts and counts — never for unit averages (CostPerLead), % or dates.
  const totals = useMemo(() => {
    if (shown.length === 0) return null;
    const t: Record<string, number> = {};
    columns.forEach((c) => {
      if (kinds[c] === "money" || kinds[c] === "count") {
        t[c] = shown.reduce((s, r) => s + (Number(r[c]) || 0), 0);
      }
    });
    return Object.keys(t).length ? t : null;
  }, [shown, columns, kinds]);

  // Derived + additive KPIs for the top statrow
  const kpiCards = useMemo(() => {
    const cards: { label: string; value: string; sub?: string }[] = [
      {
        label: "Records",
        value: String(shown.length),
        sub: search && rows.length !== shown.length ? `filtered from ${rows.length}` : report.cumulative ? "all-time" : "in range",
      },
    ];
    if (!totals) return cards;

    const leads = totals.TotalLeads ?? totals.LeadsGenerated ?? totals.LeadsHandled ?? totals.LeadsReceived;
    const bookings = totals.Bookings ?? totals.Booked ?? totals.TeamBookings;
    const spent = totals.TotalSpent ?? totals.CostSpent ?? totals.Spent;
    const rev = totals.RevenueGenerated;

    if (leads != null) cards.push({ label: "Total Leads", value: formatCell(leads, "count") });
    if (spent != null) cards.push({ label: "Total Spend", value: formatCell(spent, "money") });
    if (rev != null) cards.push({ label: "Total Revenue", value: formatCell(rev, "money") });
    if (bookings != null) {
      cards.push({
        label: "Bookings",
        value: formatCell(bookings, "count"),
        sub: leads && leads > 0 ? `${((bookings / leads) * 100).toFixed(1)}% conv.` : undefined,
      });
    }
    if (spent != null && spent > 0 && rev != null && cards.length < 4) {
      cards.push({ label: "Net ROI", value: fmtPct(((rev - spent) / spent) * 100) });
    } else if (spent != null && leads && leads > 0 && cards.length < 4) {
      cards.push({ label: "Avg Cost / Lead", value: formatINR(spent / leads) });
    }

    // Fill remaining slots (up to 4 total) from other additive totals
    const skip = new Set(["TotalLeads", "LeadsGenerated", "LeadsHandled", "LeadsReceived", "Bookings", "Booked", "TeamBookings", "TotalSpent", "CostSpent", "Spent", "RevenueGenerated"]);
    for (const k of Object.keys(totals)) {
      if (cards.length >= 4) break;
      if (!skip.has(k)) {
        cards.push({ label: formatHeader(k), value: formatCell(totals[k], kinds[k]) });
      }
    }
    return cards.slice(0, 4);
  }, [shown.length, rows.length, search, report.cumulative, totals, kinds]);

  // Top-5 horizontal bar breakdown for the active report
  const topBars = useMemo(() => {
    if (!report.barCol || shown.length === 0) return null;
    const items = shown
      .map((r) => ({
        label:
          kinds[report.labelCol] === "status"
            ? getStatusLabel(String(r[report.labelCol] ?? "—"))
            : sourceLabel(r[report.labelCol]),
        value: Number(r[report.barCol]) || 0,
      }))
      .filter((x) => x.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);
    if (items.length < 2) return null;
    const max = Math.max(1, ...items.map((x) => x.value));
    const total = items.reduce((s, x) => s + x.value, 0);
    return { items, max, total, metricLabel: formatHeader(report.barCol), kind: kinds[report.barCol] ?? "count" };
  }, [shown, report, kinds]);

  const setParam = (updates: Record<string, string | null>) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(updates)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      return next;
    }, { replace: true });
  };

  const pick = (key: string) => {
    setParam({ report: key });
    setSearch("");
    setSort(null);
  };

  const setRange = (from: string, to: string) => {
    setParam({ from: from || null, to: to || null });
  };

  const toggleSort = (col: string) =>
    setSort((s) => (s?.col !== col ? { col, dir: -1 } : s.dir === -1 ? { col, dir: 1 } : null));

  const exportCols: ExportColumn[] = columns.map((c) => ({ header: formatHeader(c), accessor: c === "Platform" ? (r) => sourceLabel(r[c]) : c }));
  const activePreset = supportsDate
    ? PRESETS.find((p) => { const [f, t] = p.range(); return f === dateFrom && t === dateTo; })?.label
    : undefined;
  const rangeText = !supportsDate
    ? "All-time cumulative"
    : dateFrom || dateTo
      ? `${dateFrom || "start"} to ${dateTo || "today"}`
      : "All dates";

  const ActiveIcon = report.icon;

  return (
    <>
      <Breadcrumbs items={["Dashboard", "Sales Automation", "Reports"]} />

      <SheetShell
        eyebrow="CivilierERP · Sales Automation"
        title="Reports"
        subtitle="Marketing efficiency, lead pipeline, team output and site visit registers."
        action={
          <div className="flex items-center gap-2">
            <button
              onClick={() => exportToXlsx(shown, exportCols, selected, report.label)}
              disabled={!shown.length}
              className={`${KEY_LINE} h-9 px-3.5`}
            >
              <FileSpreadsheet size={13} />
              Excel
            </button>
            <button
              onClick={() => exportToPdf(shown, exportCols, { title: report.label, filename: selected })}
              disabled={!shown.length}
              className={`${KEY_LINE} h-9 px-3.5`}
            >
              <Download size={13} />
              PDF
            </button>
          </div>
        }
      >
        <div className="bg-card" style={{ border: RULE }}>
          {/* 1. Category Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3 border-b border-foreground/20 bg-muted/15">
            <div className="flex items-center gap-1 overflow-x-auto">
              {REPORT_GROUPS.map((g) => {
                const isGroupActive = g.id === activeGroup.id;
                return (
                  <button
                    key={g.id}
                    onClick={() => pick(g.reports[0].key)}
                    className={`px-3.5 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] border-b-2 transition-colors whitespace-nowrap ${
                      isGroupActive
                        ? "border-foreground text-foreground"
                        : "border-transparent text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    {g.group}
                    <span className="ml-1.5 text-[0.5625rem] opacity-60 tabular-nums">({g.reports.length})</span>
                  </button>
                );
              })}
            </div>
            {topBars && (
              <button
                type="button"
                onClick={() => setShowBreakdown((v) => !v)}
                className="mb-1.5 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-muted-foreground hover:text-foreground"
              >
                {showBreakdown ? "Hide chart" : "Show chart"}
              </button>
            )}
          </div>

          {/* 2. Report Pills within active category */}
          <div className="px-4 py-3 border-b border-foreground/20 flex flex-wrap gap-1.5 bg-card">
            {activeGroup.reports.map((r) => {
              const on = r.key === selected;
              const Icon = r.icon;
              return (
                <button
                  key={r.key}
                  onClick={() => pick(r.key)}
                  aria-current={on ? "page" : undefined}
                  title={r.desc}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium border transition-colors ${
                    on
                      ? "bg-foreground text-card border-foreground"
                      : "bg-card text-foreground/80 border-foreground/25 hover:border-foreground hover:text-foreground"
                  }`}
                >
                  <Icon size={13} className={on ? "opacity-90" : "text-muted-foreground"} />
                  <span>{r.shortLabel}</span>
                  {r.cumulative && (
                    <span className={`font-heading text-[0.5rem] uppercase tracking-[0.08em] px-1 py-0.2 border ${on ? "border-card/40 text-card/80" : "border-foreground/25 text-muted-foreground"}`}>
                      All-time
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* 3. Active Report Header + KPI Stat Row */}
          <div className="px-5 py-4 border-b border-foreground/20 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="flex items-start gap-3 min-w-0">
              <div className="w-9 h-9 border border-foreground/30 flex items-center justify-center shrink-0 bg-muted/20">
                <ActiveIcon size={16} className="text-foreground" />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="font-heading text-base font-bold tracking-tight text-foreground">{report.label}</h2>
                  <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] px-1.5 py-0.5 border border-foreground/30 text-muted-foreground">
                    {rangeText}
                  </span>
                  {isFetching && !isLoading && (
                    <span className="text-[0.6875rem] text-muted-foreground">Updating…</span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground mt-0.5">{report.desc}</p>
              </div>
            </div>

            {!isLoading && !error && (
              <div className="grid grid-cols-2 sm:flex sm:items-center gap-4 sm:gap-6 pt-2 lg:pt-0 border-t lg:border-t-0 border-foreground/15">
                {kpiCards.map((kpi, idx) => (
                  <div key={kpi.label} className={idx > 0 ? "sm:pl-6 sm:border-l sm:border-foreground/15" : ""}>
                    <p className={LBL}>{kpi.label}</p>
                    <p className="font-heading text-lg font-bold tabular-nums text-foreground mt-0.5 leading-none">
                      {kpi.value}
                    </p>
                    {kpi.sub && <p className="text-[0.625rem] text-muted-foreground mt-1">{kpi.sub}</p>}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 4. Top-5 Visual Breakdown (collapsible) */}
          {showBreakdown && topBars && !isLoading && !error && (
            <div className="px-5 py-3.5 border-b border-foreground/20 bg-muted/10">
              <div className="flex items-center justify-between mb-2.5">
                <span className={LBL}>Top {topBars.items.length} by {topBars.metricLabel}</span>
                <span className="text-[0.6875rem] text-muted-foreground tabular-nums">
                  Top {topBars.items.length} total: {formatCell(topBars.total, topBars.kind)}
                </span>
              </div>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                {topBars.items.map((item) => {
                  const pct = (item.value / topBars.max) * 100;
                  return (
                    <div key={item.label} className="border border-foreground/20 bg-card px-3 py-2">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-xs font-medium text-foreground truncate" title={item.label}>
                          {item.label}
                        </span>
                        <span className="font-heading text-xs font-bold tabular-nums text-foreground shrink-0">
                          {formatCell(item.value, topBars.kind)}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full bg-foreground/10 overflow-hidden">
                        <div className="h-full bg-foreground transition-all" style={{ width: `${Math.max(4, pct)}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* 5. Filter & Date Toolbar */}
          <div className="px-5 py-2.5 border-b border-foreground/20 bg-card flex flex-wrap items-center gap-2.5">
            {supportsDate ? (
              <>
                <div className="inline-flex border border-foreground/45 divide-x divide-foreground/30">
                  {PRESETS.map((p) => {
                    const on = activePreset === p.label;
                    return (
                      <button
                        key={p.label}
                        onClick={() => { const [f, t] = p.range(); setRange(f, t); }}
                        className={`px-2.5 py-1.5 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] transition-colors ${
                          on ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground hover:bg-foreground/5"
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                  <button
                    onClick={() => setRange("", "")}
                    className={`px-2.5 py-1.5 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] transition-colors ${
                      !dateFrom && !dateTo ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground hover:bg-foreground/5"
                    }`}
                  >
                    All
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <Calendar size={13} className="text-muted-foreground hidden sm:block" />
                  <DateInput
                    value={dateFrom}
                    onChange={(e) => setRange(e.target.value, dateTo)}
                    aria-label="From date"
                    className="h-8 text-xs border border-foreground/35 focus:border-foreground px-2 bg-card outline-none"
                  />
                  <span className="text-xs text-muted-foreground">to</span>
                  <DateInput
                    value={dateTo}
                    onChange={(e) => setRange(dateFrom, e.target.value)}
                    aria-label="To date"
                    className="h-8 text-xs border border-foreground/35 focus:border-foreground px-2 bg-card outline-none"
                  />
                </div>
              </>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <Calendar size={13} />
                Cumulative campaign &amp; ad totals across all dates.
              </span>
            )}

            <div className="ml-auto flex items-center gap-2">
              <label className="flex items-center gap-1.5 h-8 border border-foreground/35 focus-within:border-foreground px-2.5 bg-card">
                <Search size={13} className="text-muted-foreground" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter rows…"
                  className="w-36 sm:w-48 bg-transparent text-xs outline-none text-foreground placeholder:text-muted-foreground/60"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="text-muted-foreground hover:text-foreground"
                    aria-label="Clear filter"
                  >
                    <X size={12} />
                  </button>
                )}
              </label>
            </div>
          </div>

          {/* 6. Full-width Data Table with sticky first column & sticky header/footer */}
          <div className="overflow-x-auto max-h-[62vh]">
            <table className="w-full text-sm border-collapse">
              <thead className="sticky top-0 z-20 bg-card border-b border-foreground/35">
                <tr>
                  {columns.map((c, idx) => {
                    const k = kinds[c];
                    const num = k !== "text" && k !== "date" && k !== "status";
                    const Icon = sort?.col !== c ? ArrowUpDown : sort.dir === 1 ? ArrowUp : ArrowDown;
                    return (
                      <th
                        key={c}
                        className={`p-0 ${HEAD} text-[0.5625rem] text-muted-foreground whitespace-nowrap ${num ? "text-right" : "text-left"} ${
                          idx === 0 ? "sticky left-0 z-30 bg-card border-r border-foreground/10" : ""
                        }`}
                      >
                        <button
                          onClick={() => toggleSort(c)}
                          className={`w-full inline-flex items-center gap-1.5 px-4 py-2.5 hover:text-foreground transition-colors ${num ? "justify-end" : ""}`}
                        >
                          {formatHeader(c)}
                          <Icon size={11} className={sort?.col === c ? "text-foreground" : "opacity-35"} />
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  Array.from({ length: 6 }).map((_, rIdx) => (
                    <tr key={rIdx} className="border-b border-foreground/10">
                      {columns.map((c) => (
                        <td key={c} className="px-4 py-3">
                          <div className="h-3.5 bg-foreground/10 animate-pulse rounded-sm w-20" />
                        </td>
                      ))}
                    </tr>
                  ))
                ) : error ? (
                  <tr>
                    <td colSpan={Math.max(columns.length, 1)} className="p-10 text-center">
                      <p className="text-sm text-destructive font-medium">Couldn't load this report.</p>
                      <p className="text-xs text-muted-foreground mt-1">Try again, or pick a different date range.</p>
                      <button onClick={() => refetch()} className={`${KEY_LINE} h-8 px-3 mt-3`}>
                        <RotateCcw size={12} />
                        Retry
                      </button>
                    </td>
                  </tr>
                ) : shown.length === 0 ? (
                  <tr>
                    <td colSpan={Math.max(columns.length, 1)} className="p-10 text-center">
                      <p className="text-sm text-muted-foreground">
                        {search
                          ? "No rows match your filter."
                          : effectiveFrom || effectiveTo
                            ? "No records in this date range."
                            : "No data for this report yet."}
                      </p>
                      {(search || effectiveFrom || effectiveTo) && (
                        <button
                          onClick={() => { setSearch(""); setRange("", ""); }}
                          className={`${KEY_LINE} h-8 px-3 mt-3`}
                        >
                          <RotateCcw size={12} />
                          Reset filters
                        </button>
                      )}
                    </td>
                  </tr>
                ) : (
                  shown.map((row: any, idx: number) => (
                    <tr key={idx} className="group border-b border-foreground/10 hover:bg-foreground/[0.025] transition-colors">
                      {columns.map((c, colIdx) => {
                        const k = kinds[c];
                        const val = row[c];
                        const numVal = Number(val);
                        const isNeg = (k === "pct" || k === "money" || k === "unit_money") && numVal < 0;
                        const isPosRoi = /^Roi/i.test(c) && numVal > 0;
                        const stickyFirst = colIdx === 0 ? "sticky left-0 z-10 bg-card group-hover:bg-muted/30 border-r border-foreground/10 font-medium" : "";

                        if (k === "status") {
                          return (
                            <td key={c} className={`px-4 py-2.5 whitespace-nowrap ${stickyFirst}`}>
                              {val ? <SheetMark text={getStatusLabel(String(val))} tone={statusTone(String(val))} /> : "—"}
                            </td>
                          );
                        }
                        return (
                          <td
                            key={c}
                            className={`px-4 py-2.5 whitespace-nowrap ${stickyFirst} ${
                              k === "text" || k === "date" ? "text-foreground" : "text-right tabular-nums"
                            } ${isNeg ? "text-destructive font-medium" : isPosRoi ? "text-emerald-600 dark:text-emerald-400 font-medium" : ""}`}
                          >
                            {formatCell(c === "Platform" ? sourceLabel(val) : val, k)}
                          </td>
                        );
                      })}
                    </tr>
                  ))
                )}
              </tbody>
              {totals && shown.length > 1 && !isLoading && !error && (
                <tfoot className="sticky bottom-0 z-20 bg-card border-t-2 border-foreground/40 text-xs font-semibold">
                  <tr>
                    {columns.map((c, i) => (
                      <td
                        key={c}
                        className={`px-4 py-2.5 whitespace-nowrap ${
                          i === 0 ? "sticky left-0 z-30 bg-card border-r border-foreground/10" : ""
                        } ${c in totals ? "text-right tabular-nums text-foreground" : "text-muted-foreground uppercase font-heading text-[0.5625rem] tracking-[0.12em]"}`}
                      >
                        {c in totals ? formatCell(totals[c], kinds[c]) : i === 0 ? "Total" : ""}
                      </td>
                    ))}
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      </SheetShell>
    </>
  );
};

export default SaReports;
