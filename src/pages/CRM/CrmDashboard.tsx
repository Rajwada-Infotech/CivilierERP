import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, RefreshCw, Send, X } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SearchableSelect } from "@/components/SearchableSelect";
import { GRID_BTN, GRID_CARD, GRID_KEY_BRAND } from "@/components/crm/CrmDataTable";
import { SENT_BACK_STATE, SentBackPanel, useSentBack } from "@/components/crm/CrmListToolbar";
import { crmNavItems } from "@/components/layout/sidebars/CrmSidebar";
import { fmtInt, money, n0, share } from "@/components/sheet/Sheet";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { cn } from "@/lib/utils";
import {
  CollectionProgressStrip,
  MonthlyTrendCard,
  PipelineFunnelCard,
  TONE_AMBER_TEXT,
  TONE_EMERALD_TEXT,
  TONE_ROSE_TEXT,
  fmtPct,
  type TrendRow,
} from "./dashboard/CrmDashboardCharts";
import {
  AttentionQueueCard,
  LookaheadCard,
  ProjectCollectionCard,
  RegistersGrid,
  type AttentionItem,
  type ProjectCollectionRow,
  type RegisterSpec,
  type WeekDayRow,
} from "./dashboard/CrmDashboardOps";

const API = "/api/crm/dashboard";

const sumVal = (rows: { TotalValue?: number }[] = []) =>
  rows.reduce((s, r) => s + n0(r.TotalValue), 0);

const sumRefund = (rows: { TotalRefund?: number }[] = []) =>
  rows.reduce((s, r) => s + n0(r.TotalRefund), 0);

const CrmDashboard: React.FC = () => {
  usePageRights("crm-dashboard");
  const qc = useQueryClient();
  const [projectId, setProjectId] = useState<string>(
    () => localStorage.getItem("crm_dash_project") || "",
  );
  const [updatedAt, setUpdatedAt] = useState<Date>(new Date());

  const { data, isLoading, isFetching, isError } = useQuery({
    queryKey: ["crm-dashboard", projectId],
    queryFn: async () => {
      const r = await fetchWithAuth(projectId ? `${API}?projectId=${projectId}` : API);
      if (!r.ok) throw new Error(`Dashboard request failed (${r.status})`);
      return r.json();
    },
    staleTime: 30_000,
    refetchInterval: 5 * 60_000,
  });

  useEffect(() => {
    if (data) setUpdatedAt(new Date());
  }, [data]);

  const refresh = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["crm-dashboard"] });
  }, [qc]);

  const pickProject = useCallback((value: string) => {
    setProjectId(value);
    if (value) localStorage.setItem("crm_dash_project", value);
    else localStorage.removeItem("crm_dash_project");
  }, []);

  const alerts = useMemo(() => data?.alerts ?? {}, [data]);
  const metrics = data?.metrics ?? {};
  const payments = data?.payments ?? {};
  const projects: { Id: number; Name: string }[] = useMemo(
    () => data?.projects ?? [],
    [data],
  );
  const trend: TrendRow[] = data?.monthlyTrend ?? [];
  const week: WeekDayRow[] = useMemo(() => data?.thisWeek ?? [], [data]);
  const perProject: ProjectCollectionRow[] = metrics.collectionPerProject ?? [];

  const due = n0(payments.TotalDue);
  const paid = n0(payments.TotalPaid);
  const withFinance = n0(payments.WithFinance);
  const outstanding = Math.max(0, due - paid - withFinance);
  const paidPct = share(paid, due);
  const next30 = n0(metrics.forwardDue30Days);
  const next30Count = n0(metrics.forwardDueCount);
  const overdueCount = n0(payments.OverdueCount);
  const unitsThisMonth = n0(metrics.unitsSoldThisMonth);
  const revenueThisMonth = n0(metrics.revenueThisMonth);

  const totalBookingsCount = useMemo(
    () => (data?.bookings ?? []).reduce((s: number, r: { Count?: number }) => s + n0(r.Count), 0),
    [data],
  );

  const { data: sentBack } = useSentBack();
  const sentBackItems: AttentionItem[] = useMemo(() => {
    const labelOf = new Map<string, string>();
    for (const it of crmNavItems as { path?: string; label?: string; children?: { path?: string; label?: string }[] }[]) {
      for (const c of [it, ...(it.children || [])]) {
        if (c.path && c.label) labelOf.set(c.path, c.label);
      }
    }
    const out: AttentionItem[] = [];
    for (const state of ["SentBack", "Resubmitted"] as const) {
      const byPath = new Map<string, { State: string; path: string; area?: string; Reason?: string; RecordNo?: string }[]>();
      for (const r of (sentBack?.rows || []) as { State: string; path: string; area?: string; Reason?: string; RecordNo?: string }[]) {
        if (r.State === state) byPath.set(r.path, [...(byPath.get(r.path) || []), r]);
      }
      for (const [path, rows] of byPath) {
        const first = rows[0];
        out.push({
          key: `${state}-${path}`,
          path,
          hot: state === "SentBack",
          kind: state,
          count: rows.length,
          label: `${labelOf.get(path) || first.area || "CRM"} — ${SENT_BACK_STATE[state].label.toLowerCase()}`,
          note: `${SENT_BACK_STATE[state].note[0].toUpperCase()}${SENT_BACK_STATE[state].note.slice(1)} · ${first.Reason ? `“${first.Reason}”` : first.RecordNo || first.area || ""}`,
        });
      }
    }
    return out;
  }, [sentBack]);

  const attention = useMemo(() => {
    const items: AttentionItem[] = [
      ...[
        { key: "overduePayments", label: "Overdue payments", note: "Milestones past due date", path: "/crm/payments", hot: true, kind: "Alert" as const },
        { key: "disputedNotices", label: "Disputed handovers", note: "Possession notices contested", path: "/crm/possession", hot: true, kind: "Alert" as const },
        { key: "urgentTickets", label: "Urgent service tickets", note: "High priority open issues", path: "/crm/service-tickets", hot: true, kind: "Alert" as const },
        { key: "welcomeCallPending", label: "Welcome calls pending", note: "Approved bookings with no call", path: "/crm/welcome-calls", hot: false, kind: "Alert" as const },
        { key: "agreementsPending", label: "Agreements need action", note: "Not started or draft > 5 days", path: "/crm/agreements", hot: false, kind: "Alert" as const },
        { key: "deedsAwaitingCustomer", label: "Deeds awaiting customer", note: "Portal approval pending", path: "/crm/sales-deed", hot: false, kind: "Alert" as const },
        { key: "deedsAwaitingDirector", label: "Deeds awaiting director", note: "Pending management sign-off", path: "/crm/sales-deed", hot: false, kind: "Alert" as const },
        { key: "nocsNotIssued", label: "NOCs not issued", note: "Approved, awaiting dispatch", path: "/crm/noc", hot: false, kind: "Alert" as const },
        { key: "cancellationsPending", label: "Cancellations pending", note: "Awaiting approval workflow", path: "/crm/cancellations", hot: false, kind: "Alert" as const },
        { key: "handoversThisWeek", label: "Handovers this week", note: "Scheduled in next 7 days", path: "/crm/possession", hot: false, kind: "Alert" as const },
      ].map((i): AttentionItem => ({ ...i, count: n0(alerts[i.key]) })),
      ...sentBackItems,
    ];

    const open = items
      .filter((i) => i.count > 0)
      .sort((a, b) => Number(b.hot) - Number(a.hot) || b.count - a.count);
    return {
      open,
      clear: items.filter((i) => i.count === 0),
      urgentCount: open.filter((i) => i.hot).reduce((s, i) => s + i.count, 0),
      totalItems: open.reduce((s, i) => s + i.count, 0),
    };
  }, [alerts, sentBackItems]);

  const projectOptions = useMemo(
    () => [
      { value: "", label: "All projects" },
      ...[...projects]
        .sort((a, b) => a.Name.localeCompare(b.Name))
        .map((p) => ({ value: String(p.Id), label: p.Name })),
    ],
    [projects],
  );

  const selectedProjectName = projects.find((p) => String(p.Id) === projectId)?.Name;

  const weekSummary = useMemo(() => {
    const h = week.reduce((s, d) => s + n0(d.Handovers), 0);
    const r = week.reduce((s, d) => s + n0(d.Registries), 0);
    const m = week.reduce((s, d) => s + n0(d.MilestonesDue), 0);
    return `${h} handovers · ${r} registries · ${m} dues`;
  }, [week]);

  const registers: RegisterSpec[] = useMemo(() => {
    const bkgRows = data?.bookings ?? [];
    const canRows = data?.cancellations ?? [];
    const totalBkgVal = sumVal(bkgRows);
    const totalRefund = sumRefund(canRows);
    return [
      { name: "Applications", rows: data?.applications ?? [], path: "/crm/applications" },
      {
        name: "Bookings",
        rows: bkgRows,
        path: "/crm/bookings",
        extraMeta: totalBkgVal > 0 ? `Agreed ${money(totalBkgVal)}` : null,
      },
      { name: "Service tickets", rows: data?.serviceTickets ?? [], path: "/crm/service-tickets" },
      { name: "Handovers", rows: data?.handovers ?? [], path: "/crm/possession" },
      {
        name: "Cancellations",
        rows: canRows,
        path: "/crm/cancellations",
        extraMeta: totalRefund > 0 ? `Refunds ${money(totalRefund)}` : null,
      },
    ];
  }, [data]);

  const syncedLabel = updatedAt.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <div className="space-y-4">
      <Breadcrumbs items={["Dashboard", "CRM"]} />

      {/* ── Pure Minimalist Page Header (CrmApplication / CrmBooking / CrmWelcomeCall style) ── */}
      <section className="rounded-xl border border-border bg-card px-5 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
            CivilierERP · CRM
          </p>
          <div className="flex flex-wrap items-center gap-2 mt-0.5">
            <h1 className="text-xl font-semibold tracking-tight text-foreground">
              Sales & collection register
            </h1>
            {selectedProjectName && (
              <span className="inline-flex items-center gap-1 h-5 px-2 rounded-full border border-primary/35 bg-primary/10 text-[0.6875rem] font-medium text-primary">
                {selectedProjectName}
                <button
                  type="button"
                  onClick={() => pickProject("")}
                  aria-label="Clear project filter"
                  className="hover:text-foreground"
                >
                  <X size={11} />
                </button>
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Live collections, deal velocity, project recovery, and pending queues across active CRM workflows.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-48 sm:w-52">
            <SearchableSelect
              options={projectOptions}
              value={projectId}
              onChange={pickProject}
              placeholder="All projects"
              searchPlaceholder="Search project…"
              className="!h-9 !py-0 !rounded-md !text-xs !bg-card"
            />
          </div>
          <button
            type="button"
            onClick={refresh}
            disabled={isFetching}
            className={cn(GRID_BTN, "w-9 !px-0")}
            title={`Synced ${syncedLabel} — Refresh`}
            aria-label="Refresh"
          >
            <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
          </button>
          <Link to="/crm/payments" className={cn(GRID_KEY_BRAND, "h-9 px-3")}>
            <Send size={13} /> Payments Desk
          </Link>
          <span className="ml-1 text-xs text-muted-foreground tabular-nums hidden sm:inline">
            {isFetching ? "Syncing…" : `Synced ${syncedLabel}`}
          </span>
        </div>
      </section>

      {isError && (
        <div
          role="alert"
          className={cn(GRID_CARD, "rounded-xl px-4 py-3 border-rose-500/40 bg-rose-500/[0.06] flex flex-wrap items-center justify-between gap-3 text-xs")}
        >
          <span className="flex items-center gap-2 text-rose-400 [[data-theme]_&]:text-rose-700 font-medium">
            <AlertTriangle size={15} />
            Could not refresh live CRM telemetry. Showing last cached values if available.
          </span>
          <button type="button" onClick={refresh} className={cn(GRID_BTN, "h-7 px-2.5")}>
            Retry
          </button>
        </div>
      )}

      <SentBackPanel />

      {/* ── Unified Executive Figures + Collection Ribbon ── */}
      <section className={cn(GRID_CARD, "rounded-xl overflow-hidden")} aria-label="Key figures">
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-border">
          <Link to="/crm/payments" className="px-5 py-4 text-left transition-colors hover:bg-muted/30 min-w-0 block">
            <p className="text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
              Total demanded
            </p>
            <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums text-foreground">
              {isLoading ? "…" : money(due)}
            </p>
            <p className="text-xs text-muted-foreground tabular-nums mt-0.5">
              {isLoading ? "Loading…" : `${fmtPct(paidPct)} verified · ${fmtInt(totalBookingsCount)} bookings`}
            </p>
          </Link>

          <Link to="/crm/payments" className="px-5 py-4 text-left transition-colors hover:bg-muted/30 min-w-0 block">
            <p className="text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
              Verified collected
            </p>
            <p className={cn("mt-1 text-2xl font-semibold tracking-tight tabular-nums", isLoading ? "text-muted-foreground" : TONE_EMERALD_TEXT)}>
              {isLoading ? "…" : money(paid)}
            </p>
            <p className="text-xs text-muted-foreground tabular-nums mt-0.5">
              {isLoading
                ? "Loading…"
                : `${withFinance > 0 ? `${money(withFinance)} with Finance · ` : ""}${money(outstanding)} balance`}
            </p>
          </Link>

          <Link to="/crm/bookings" className="px-5 py-4 text-left transition-colors hover:bg-muted/30 min-w-0 block">
            <p className="text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
              This month sales
            </p>
            <p className={cn("mt-1 text-2xl font-semibold tracking-tight tabular-nums", revenueThisMonth > 0 ? "text-foreground" : "text-muted-foreground")}>
              {isLoading ? "…" : money(revenueThisMonth)}
            </p>
            <p className="text-xs text-muted-foreground tabular-nums mt-0.5">
              {isLoading
                ? "Loading…"
                : `${fmtInt(unitsThisMonth)} booked · ${money(next30)} due 30d (${fmtInt(next30Count)})`}
            </p>
          </Link>

          <Link
            to={overdueCount > 0 ? "/crm/payments" : "/crm/bookings"}
            className="px-5 py-4 text-left transition-colors hover:bg-muted/30 min-w-0 block"
          >
            <p className="text-[0.6875rem] font-medium uppercase tracking-wide text-muted-foreground">
              Attention required
            </p>
            <p
              className={cn(
                "mt-1 text-2xl font-semibold tracking-tight tabular-nums",
                isLoading
                  ? "text-muted-foreground"
                  : attention.urgentCount > 0 || overdueCount > 0
                    ? TONE_ROSE_TEXT
                    : attention.totalItems > 0
                      ? TONE_AMBER_TEXT
                      : TONE_EMERALD_TEXT,
              )}
            >
              {isLoading ? "…" : `${fmtInt(attention.totalItems)} open`}
            </p>
            <p className={cn("text-xs tabular-nums mt-0.5", overdueCount > 0 ? TONE_ROSE_TEXT : "text-muted-foreground")}>
              {isLoading
                ? "Loading…"
                : overdueCount > 0
                  ? `${fmtInt(overdueCount)} overdue milestone${overdueCount === 1 ? "" : "s"}`
                  : `${attention.open.length} queue${attention.open.length === 1 ? "" : "s"} active`}
            </p>
          </Link>
        </div>

        <CollectionProgressStrip
          due={due}
          paid={paid}
          withFinance={withFinance}
          next30={next30}
          overdueCount={overdueCount}
          loading={isLoading}
        />
      </section>

      {/* ── Focus Queue Tiles ── */}
      <AttentionQueueCard
        open={attention.open}
        clear={attention.clear}
        totalItems={attention.totalItems}
        loading={isLoading}
      />

      {/* ── Analytics Pair: Monthly Chart + Deal Pipeline ── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-7 flex flex-col [&>*]:flex-1">
          <MonthlyTrendCard trend={trend} loading={isLoading} />
        </div>
        <div className="lg:col-span-5 flex flex-col [&>*]:flex-1">
          <PipelineFunnelCard funnel={data?.funnel ?? {}} loading={isLoading} />
        </div>
      </div>

      {/* ── Operations Pair: Project Collections Table + 7-Day Schedule ── */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        <div className="lg:col-span-7 flex flex-col [&>*]:flex-1">
          <ProjectCollectionCard
            rows={perProject}
            projects={projects}
            selectedProjectId={projectId}
            onSelectProject={pickProject}
            loading={isLoading}
          />
        </div>
        <div className="lg:col-span-5 flex flex-col [&>*]:flex-1">
          <LookaheadCard week={week} summaryText={weekSummary} loading={isLoading} />
        </div>
      </div>

      {/* ── Unified Operational Registers ── */}
      <RegistersGrid registers={registers} loading={isLoading} />
    </div>
  );
};

export default CrmDashboard;
