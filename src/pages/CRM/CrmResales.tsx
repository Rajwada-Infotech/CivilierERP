import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ArrowRightLeft,
  Building2,
  Download,
  ExternalLink,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  Undo2,
  XCircle,
} from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SearchableSelect } from "@/components/SearchableSelect";
import { fmtRupees } from "@/components/crm/FinancialStatusBar";
import {
  CrmGrid,
  CrmRowMenu,
  GridColumnChooser,
  GridSearch,
  GridStatusPill,
  GridTabs,
  exportGrid,
  useGridPrefs,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GRID_LABEL,
  type GridCol,
} from "@/components/crm/CrmDataTable";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { CrmSort } from "@/hooks/useCrmListState";
import { usePageRights } from "@/hooks/usePageRights";
import { useUrlParam } from "@/hooks/useUrlParam";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";
import { BAND_DOT, CollectionBar, MoneyBand, personName } from "./payments/parts";
import { localDay } from "./salesDeed/config";

const API = "/api/crm/resales";

const fmt = (n: any) => (n == null || n === "" ? "—" : fmtRupees(Number(n)));

interface Deal {
  Id: number;
  Kind: "Resale" | "BuyBack" | null;
  BookingIds: string | null;
  PlotName: string | null;
  PlotNo: string | null;
  UnitName: string | null;
  Property?: string | null;
  PlotIds?: string | null;
  FromBookingNo: string | null;
  FromCustomerName: string | null;
  ToCustomerName: string | null;
  ResaleDate: string | null;
  AgreedValue: number | null;
  OriginalValue: number | null;
  PaidAtTransfer: number | null;
  DeveloperFeeAmount: number | null;
  DeveloperFeeGstAmount: number | null;
  TdsAmount: number | null;
  BuyBackGstAmount: number | null;
  StampDutyAmount: number | null;
  Status: string;
  RejectionNote: string | null;
  Notes: string | null;
  ProjectId: number | null;
  PayoutNewPaymentId: number | null;
  StageLabel?: string | null;
  StageNo?: number | null;
  StageCount?: number | null;
  StageTodo?: number;
}

interface Holding {
  BookingId: number;
  BookingIds: number[];
  BookingNos: string;
  UnitNo: string;
  Kind: string;
  ProjectName: string | null;
  BlockName: string | null;
  CustomerId: number;
  CustomerName: string | null;
  Mobile: string | null;
  TotalValue: number;
  Paid: number;
  OpenDeal: { Id: number; Kind: string; Status: string } | null;
  Conveyed?: boolean;
  Plots?: {
    PlotId: number;
    PlotName: string;
    AreaSqFt: number | null;
    AllocatedValue: number;
    OpenDeal: { Id: number; Kind: string; Status: string } | null;
  }[];
}

const getJson = async (url: string) => {
  const r = await fetchWithAuth(url);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Could not load");
  return r.json();
};

const emptyForm = () => ({
  Kind: "Resale" as "Resale" | "BuyBack",
  FromBookingId: "",
  ToCustomerId: "",
  AgreedValue: "",
  DeveloperFeeAmount: "",
  TdsAmount: "",
  BuyBackGstAmount: "",
  StampDutyAmount: "",
  ResaleDate: localDay(),
  Notes: "",
  PlotIds: [] as number[],
});

const statusText = (d: Deal) =>
  d.Status === "Draft"
    ? "Being prepared"
    : d.Status === "Rejected"
      ? "Sent back"
      : d.Status === "Pending"
        ? "Awaiting approval"
        : d.Status === "Approved" && d.Kind === "BuyBack" && d.PayoutNewPaymentId
          ? "With Finance"
          : d.Status;

function ResaleStatusPill({ d }: { d: Deal }) {
  const text = statusText(d);
  if (d.Status === "Completed") return <GridStatusPill status="Completed" label={text} />;
  if (d.Status === "Rejected") return <GridStatusPill status="Cancelled" label={text} />;
  if (d.Status === "Cancelled") return <GridStatusPill status="Draft" label={text} />;
  if (d.Status === "Approved") return <GridStatusPill status="Approved" label={text} />;
  return <GridStatusPill status="Pending" label={text} />;
}

const RESALE_TABS = ["all", "progress", "resale", "buyback", "completed", "cancelled"] as const;
type ResaleTab = (typeof RESALE_TABS)[number];

const TABS: { id: ResaleTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "progress", label: "In progress" },
  { id: "resale", label: "Resales" },
  { id: "buyback", label: "Buy-backs" },
  { id: "completed", label: "Completed" },
  { id: "cancelled", label: "Cancelled" },
];

const CrmResales: React.FC = () => {
  const rights = usePageRights("crm-resales");
  const nav = useNavigate();
  const qc = useQueryClient();

  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [cancelFor, setCancelFor] = useState<Deal | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelling, setCancelling] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [tab, setTab] = useUrlParam<ResaleTab>("tab", "all", RESALE_TABS);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CrmSort>({ key: "Id", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [sp, setSp] = useSearchParams();
  useEffect(() => {
    const kind = sp.get("newCase");
    const from = sp.get("fromBooking");
    if (!kind || !from || !rights.canCreate) return;
    if (kind === "Resale" || kind === "BuyBack") {
      setForm({ ...emptyForm(), Kind: kind, FromBookingId: from });
      setOpen(true);
    }
    setSp(
      (p) => {
        p.delete("newCase");
        p.delete("fromBooking");
        return p;
      },
      { replace: true },
    );
  }, [sp, setSp, rights.canCreate]);

  const { data: deals = [], isLoading, isError, error, isFetching, refetch } = useQuery<Deal[]>({
    queryKey: ["crm-resales"],
    queryFn: () => getJson(API),
  });
  const { data: holdings = [] } = useQuery<Holding[]>({
    queryKey: ["crm-resale-holdings"],
    queryFn: () => getJson(`${API}/holdings`),
    enabled: open,
  });
  const { data: customers = [] } = useQuery<any[]>({
    queryKey: ["crm-customers-dropdown"],
    queryFn: () => getJson("/api/crm/customers"),
    enabled: open,
    staleTime: 60_000,
  });

  useEffect(() => {
    setPage(1);
  }, [tab, search, sort]);

  const groups = useMemo(
    () => ({
      all: deals,
      progress: deals.filter((d) => !["Completed", "Cancelled"].includes(d.Status)),
      resale: deals.filter((d) => d.Kind === "Resale"),
      buyback: deals.filter((d) => d.Kind === "BuyBack"),
      completed: deals.filter((d) => d.Status === "Completed"),
      cancelled: deals.filter((d) => d.Status === "Cancelled"),
    }),
    [deals],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = groups[tab].filter((d) => {
      if (!q) return true;
      return [
        d.UnitName,
        d.Property,
        d.PlotName,
        d.PlotNo,
        d.FromBookingNo,
        d.FromCustomerName,
        d.ToCustomerName,
        d.StageLabel,
        statusText(d),
      ].some((v) => String(v || "").toLowerCase().includes(q));
    });
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (sort.key) {
        case "Kind":
          return String(a.Kind || "").localeCompare(String(b.Kind || "")) * dir;
        case "Property":
          return String(a.UnitName || a.Property || a.PlotName || "").localeCompare(String(b.UnitName || b.Property || b.PlotName || "")) * dir;
        case "FromCustomerName":
          return String(a.FromCustomerName || "").localeCompare(String(b.FromCustomerName || "")) * dir;
        case "AgreedValue":
          return (Number(a.AgreedValue || 0) - Number(b.AgreedValue || 0)) * dir;
        case "Status":
          return String(a.Status || "").localeCompare(String(b.Status || "")) * dir;
        case "Id":
        default:
          return (a.Id - b.Id) * dir;
      }
    });
  }, [groups, tab, search, sort]);

  const pagedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, page, pageSize]);

  const completedPct = deals.length > 0 ? Math.round((groups.completed.length / deals.length) * 100) : 0;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["crm-resales"] });
    qc.invalidateQueries({ queryKey: ["crm-resale-holdings"] });
  };

  const holding = useMemo(() => holdings.find((h) => String(h.BookingId) === form.FromBookingId), [holdings, form.FromBookingId]);
  const freePlots = useMemo(() => (holding?.Plots || []).filter((p) => !p.OpenDeal), [holding]);
  const choosesPlots = form.Kind === "Resale" && (holding?.Plots?.length || 0) > 1;
  const freePlotKey = `${holding?.BookingId ?? ""}:${freePlots.map((p) => p.PlotId).join(",")}`;
  useEffect(() => {
    setForm((f) => ({ ...f, PlotIds: freePlots.map((p) => p.PlotId) }));
  }, [freePlotKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const plotSale = useMemo(() => {
    if (!choosesPlots || !holding?.Plots) return null;
    const all = holding.Plots.reduce((t, p) => t + Number(p.AllocatedValue || 0), 0);
    const sold = holding.Plots.filter((p) => form.PlotIds.includes(p.PlotId)).reduce((t, p) => t + Number(p.AllocatedValue || 0), 0);
    if (!(all > 0) || form.PlotIds.length === holding.Plots.length) return null;
    return { price: sold, paid: Math.round(Number(holding.Paid || 0) * (sold / all) * 100) / 100 };
  }, [choosesPlots, holding, form.PlotIds]);

  const feeGstQ = useQuery<{ gstAmount: number; rate: number }>({
    queryKey: ["crm-resale-fee-gst", form.DeveloperFeeAmount, holding?.Kind],
    queryFn: () => getJson(`${API}/fee-gst?amount=${encodeURIComponent(form.DeveloperFeeAmount)}&plot=${holding?.Kind === "Plot" ? 1 : 0}`),
    enabled: open && form.Kind === "Resale" && Number(form.DeveloperFeeAmount) > 0,
  });

  const premium = form.Kind === "BuyBack" && holding && Number(form.AgreedValue) > 0 ? Number(form.AgreedValue) - Number(holding.Paid || 0) : null;
  const tdsHint = form.Kind === "BuyBack" && Number(form.AgreedValue) >= 5000000;

  const cancelCase = async () => {
    if (!cancelFor || !cancelReason.trim()) return;
    setCancelling(true);
    try {
      const r = await fetchWithAuth(`${API}/${cancelFor.Id}/cancel`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: cancelReason.trim() }),
      });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || "Could not cancel it");
      toast.success(out.message || "Cancelled");
      if (out.ledgerWarning) toast.warning(out.ledgerWarning);
      setCancelFor(null);
      refresh();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setCancelling(false);
    }
  };

  const save = async () => {
    if (!form.FromBookingId) return toast.warning("Choose the property that is changing hands");
    if (choosesPlots && !form.PlotIds.length) return toast.warning("Choose the plots being sold");
    if (form.Kind === "Resale" && !form.ToCustomerId) return toast.warning("Choose the new buyer");
    if (form.Kind === "Resale" && holding && String(form.ToCustomerId) === String(holding.CustomerId)) {
      return toast.error("The seller and the buyer can't be the same customer");
    }
    if (!(Number(form.AgreedValue) > 0)) {
      return toast.error(form.Kind === "BuyBack" ? "Enter the agreed buy-back price" : "Enter the price the buyers agreed");
    }
    setSaving(true);
    try {
      const body = { ...form, PlotIds: choosesPlots ? form.PlotIds : undefined };
      const r = await fetchWithAuth(`${API}/deal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || "Could not record it");
      toast.success(out.message || "Recorded");
      setOpen(false);
      setForm(emptyForm());
      refresh();
      if (out.id) nav(`/crm/resales/${out.id}`);
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setSaving(false);
    }
  };

  const toggleSort = (key: string) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const columns: GridCol<Deal>[] = useMemo(
    () => [
      {
        id: "type",
        label: "Type",
        sortKey: "Kind",
        csv: (d) => (d.Kind === "BuyBack" ? "Buy-back" : "Resale"),
        cell: (d) => (
          <span
            className={cn(
              "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[0.6875rem] font-semibold border",
              d.Kind === "BuyBack"
                ? "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25"
                : "bg-primary/10 text-primary border-primary/25",
            )}
          >
            {d.Kind === "BuyBack" ? <Undo2 size={11} /> : <ArrowRightLeft size={11} />}
            {d.Kind === "BuyBack" ? "Buy-back" : "Resale"}
          </span>
        ),
      },
      {
        id: "property",
        label: "Property",
        sortKey: "Property",
        csv: (d) => `${d.UnitName || d.Property || d.PlotName || d.PlotNo || ""} (${d.FromBookingNo || ""})`,
        cell: (d) => (
          <div>
            <div className="font-medium text-foreground">{d.UnitName || d.Property || d.PlotName || d.PlotNo || "—"}</div>
            <div className="text-[0.6875rem] font-mono text-muted-foreground mt-0.5">{d.FromBookingNo || "—"}</div>
          </div>
        ),
      },
      {
        id: "parties",
        label: "From → To",
        sortKey: "FromCustomerName",
        csv: (d) => `${personName(d.FromCustomerName)} -> ${d.Kind === "BuyBack" ? "Us (buy-back)" : personName(d.ToCustomerName)}`,
        cell: (d) => (
          <div className="text-xs leading-relaxed">
            <span className="font-medium text-foreground">{d.FromCustomerName ? personName(d.FromCustomerName) : "—"}</span>
            <ArrowRightLeft size={11} className="inline mx-1.5 text-muted-foreground" />
            <span className="font-medium text-foreground">
              {d.Kind === "BuyBack" ? "Us (buy-back)" : d.ToCustomerName ? personName(d.ToCustomerName) : "—"}
            </span>
          </div>
        ),
      },
      {
        id: "money",
        label: "Money",
        align: "right",
        sortKey: "AgreedValue",
        csv: (d) => String(d.AgreedValue ?? 0),
        cell: (d) => (
          <div className="text-xs tabular-nums space-y-0.5">
            <div className="font-semibold text-foreground">
              {d.Kind === "BuyBack" ? "Buy-back " : "Agreed "}
              {fmt(d.AgreedValue)}
            </div>
            <div className="text-[0.6875rem] text-muted-foreground">
              Paid {fmt(d.PaidAtTransfer ?? d.OriginalValue)}
              {d.Kind !== "BuyBack" && Number(d.DeveloperFeeAmount) > 0 ? ` · Fee ${fmt(d.DeveloperFeeAmount)}` : ""}
            </div>
          </div>
        ),
      },
      {
        id: "stage",
        label: "Where it stands",
        csv: (d) => (d.StageLabel && d.StageCount ? `Step ${d.StageNo} of ${d.StageCount}: ${d.StageLabel}` : "—"),
        cell: (d) =>
          !d.StageLabel || !d.StageCount ? (
            <span className="text-xs text-muted-foreground">—</span>
          ) : (
            <div className="min-w-[170px] space-y-1">
              <div className="text-xs font-medium text-foreground leading-snug">
                <span className="font-mono text-[0.6875rem] text-primary">
                  Step {d.StageNo}/{d.StageCount}
                </span>{" "}
                · {d.StageLabel}
              </div>
              <div className="h-1.5 rounded-full bg-muted overflow-hidden">
                <div
                  className="h-full bg-primary transition-all"
                  style={{ width: `${Math.round(((d.StageNo! - 1) / d.StageCount) * 100)}%` }}
                />
              </div>
              {!!d.StageTodo && (
                <div className="text-[0.6875rem] text-muted-foreground">
                  {d.StageTodo} item{d.StageTodo === 1 ? "" : "s"} left
                </div>
              )}
            </div>
          ),
      },
      {
        id: "status",
        label: "Status",
        sortKey: "Status",
        csv: (d) => statusText(d),
        cell: (d) => (
          <div title={d.RejectionNote || undefined}>
            <ResaleStatusPill d={d} />
          </div>
        ),
      },
      {
        id: "actions",
        label: "",
        locked: true,
        align: "right",
        cell: (d) => {
          const live = Boolean(d.BookingIds && !["Completed", "Cancelled"].includes(d.Status));
          const canCancel = live && rights.canEdit && !(d.Kind === "BuyBack" && d.PayoutNewPaymentId);
          return (
            <div className="inline-flex items-center gap-1.5 justify-end" onClick={(e) => e.stopPropagation()}>
              {d.BookingIds && (
                <button
                  type="button"
                  onClick={() => nav(`/crm/resales/${d.Id}`)}
                  className={cn(live ? GRID_BTN_BRAND : GRID_BTN, "h-7 px-2.5 text-xs")}
                >
                  {live ? "Open case" : "View"}
                </button>
              )}
              <CrmRowMenu
                items={[
                  ...(d.BookingIds
                    ? [
                        {
                          label: live ? "Open Case Workspace" : "View Case Details",
                          icon: FolderOpen,
                          onClick: () => nav(`/crm/resales/${d.Id}`),
                        },
                      ]
                    : []),
                  ...(canCancel
                    ? [
                        {
                          label: "Cancel Case",
                          icon: XCircle,
                          onClick: () => {
                            setCancelFor(d);
                            setCancelReason("");
                          },
                        },
                      ]
                    : []),
                ]}
              />
            </div>
          );
        },
      },
    ],
    [nav, rights.canEdit],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-resales", columns);

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
      <Breadcrumbs items={[{ label: "CRM" }, { label: "Resale" }, { label: "Resale Cases" }]} />

      <MoneyBand
        eyebrow="CRM · Resale"
        title="Resale Cases"
        sub="A sold property passing to a new buyer (once the seller is clear, the buyer is set up, the fee is paid and the deed of assignment is registered), or bought back by us at an agreed price and returned to stock."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => refetch()} disabled={isFetching} className={GRID_BTN} aria-label="Refresh resale cases">
              <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} /> Refresh
            </button>
            {rights.canCreate && (
              <button
                type="button"
                onClick={() => {
                  setForm(emptyForm());
                  setOpen(true);
                }}
                className={GRID_BTN_BRAND}
              >
                <Plus size={13} /> New resale or buy-back
              </button>
            )}
          </div>
        }
        lead={deals.length > 0 ? `${completedPct}%` : "0"}
        leadNote={
          deals.length > 0
            ? `${groups.completed.length} of ${deals.length} cases completed · ${groups.progress.length} open`
            : "No resale or buy-back cases yet"
        }
        bar={
          <CollectionBar
            due={deals.length || 1}
            collected={groups.completed.length}
            finance={groups.progress.length}
            recorded={0}
            overdue={groups.cancelled.length}
          />
        }
        figures={[
          {
            label: "In progress",
            value: isLoading ? "…" : String(groups.progress.length),
            note: "Open cases",
            dot: BAND_DOT.finance,
          },
          {
            label: "Resales",
            value: isLoading ? "…" : String(groups.resale.length),
            note: "To another buyer",
            dot: BAND_DOT.recorded,
          },
          {
            label: "Buy-backs",
            value: isLoading ? "…" : String(groups.buyback.length),
            note: "Bought back by us",
            dot: BAND_DOT.held,
          },
          {
            label: "Completed",
            value: isLoading ? "…" : String(groups.completed.length),
            note: `${groups.cancelled.length} cancelled`,
            dot: BAND_DOT.collected,
          },
        ]}
      />

      <div className={GRID_CARD}>
        <GridTabs
          label="Resale case filter"
          active={tab}
          onChange={(k) => setTab(k as ResaleTab)}
          tabs={TABS.map((t) => ({
            key: t.id,
            label: t.label,
            count: groups[t.id].length,
          }))}
        />

        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-2.5">
          <GridSearch
            value={search}
            onChange={setSearch}
            placeholder="Search property, booking, seller, buyer, stage…"
          />
          <div className="ml-auto flex items-center gap-2">
            <GridColumnChooser cols={columns} prefs={prefs} onChange={setPrefs} />
            <button
              type="button"
              onClick={() => exportGrid(filtered, columns, "crm-resales.csv")}
              disabled={!filtered.length}
              className={GRID_BTN}
            >
              <Download size={13} /> Export
            </button>
          </div>
        </div>

        <CrmGrid
          cols={columns}
          prefs={prefs}
          onPrefs={setPrefs}
          rows={pagedRows}
          rowKey={(d) => d.Id}
          loading={isLoading}
          fetching={isFetching}
          error={isError ? (error as Error)?.message || "Could not load resale cases" : null}
          onRetry={() => refetch()}
          sort={sort}
          onSort={toggleSort}
          onRowClick={(d) => {
            if (d.BookingIds) nav(`/crm/resales/${d.Id}`);
          }}
          page={page}
          pageSize={pageSize}
          total={filtered.length}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          empty={deals.length ? "No case matches this filter." : "No resale or buy-back cases yet."}
          mobileCardRenderer={(d) => (
            <div
              onClick={() => {
                if (d.BookingIds) nav(`/crm/resales/${d.Id}`);
              }}
              className="rounded-xl border border-border bg-card p-4 space-y-2.5 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-medium text-sm text-foreground">{d.UnitName || d.Property || d.PlotName || d.PlotNo || "—"}</div>
                  <div className="font-mono text-xs text-muted-foreground mt-0.5">{d.FromBookingNo}</div>
                </div>
                <ResaleStatusPill d={d} />
              </div>
              <div className="text-xs text-muted-foreground">
                {d.FromCustomerName ? personName(d.FromCustomerName) : "—"} →{" "}
                {d.Kind === "BuyBack" ? "Us (buy-back)" : d.ToCustomerName ? personName(d.ToCustomerName) : "—"}
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-border text-xs tabular-nums">
                <span className="text-muted-foreground">{d.Kind === "BuyBack" ? "Buy-back" : "Agreed"}</span>
                <span className="font-semibold text-foreground">{fmt(d.AgreedValue)}</span>
              </div>
            </div>
          )}
        />
      </div>

      {/* New Resale / Buy-back Dialog */}
      <Dialog open={open} onOpenChange={(o) => { if (!o) setOpen(false); }}>
        <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-border bg-card p-6 gap-4 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">
              {form.Kind === "BuyBack" ? "Buy back a property" : "Resell a property"}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-1 w-full sm:w-auto" role="tablist">
              {(["Resale", "BuyBack"] as const).map((k) => {
                const active = form.Kind === k;
                return (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setForm((f) => ({ ...f, Kind: k }))}
                    className={cn(
                      "flex-1 sm:flex-initial px-3.5 py-1.5 rounded-md text-xs font-medium transition-colors",
                      active ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {k === "Resale" ? "Resale to another buyer" : "Buy-back by us"}
                  </button>
                );
              })}
            </div>

            <div className="space-y-1.5">
              <label className={cn("block", GRID_LABEL)}>Property</label>
              <SearchableSelect
                sheet
                value={form.FromBookingId}
                onChange={(v) => setForm((f) => ({ ...f, FromBookingId: v }))}
                placeholder="Choose a sold property"
                searchPlaceholder="Search unit, booking or owner…"
                options={holdings
                  .filter((h) => (!h.OpenDeal || h.Plots?.some((p) => !p.OpenDeal)) && !h.Conveyed)
                  .map((h) => ({
                    value: String(h.BookingId),
                    label: [h.UnitNo, h.Kind, h.CustomerName, h.BookingNos, h.ProjectName].filter(Boolean).join(" · "),
                  }))}
              />
              {holding ? (
                <div className="mt-2 rounded-xl border border-border bg-muted/25 p-3 text-xs grid grid-cols-2 gap-x-4 gap-y-1.5">
                  <span className="col-span-2 flex items-center gap-1.5 font-semibold text-foreground">
                    <Building2 size={13} className="text-primary" /> {holding.UnitNo} · {holding.Kind}
                  </span>
                  <span className="text-muted-foreground">Owner</span>
                  <span className="font-medium text-foreground">{holding.CustomerName}</span>
                  <span className="text-muted-foreground">Price</span>
                  <span className="font-medium tabular-nums">{fmt(holding.TotalValue)}</span>
                  <span className="text-muted-foreground">Paid so far</span>
                  <span className="font-medium tabular-nums">{fmt(holding.Paid)}</span>
                  <span className="text-muted-foreground">Still due</span>
                  <span className="font-semibold tabular-nums text-foreground">{fmt(Math.max(0, holding.TotalValue - holding.Paid))}</span>
                  {plotSale && (
                    <>
                      <span className="text-muted-foreground">Plots sold — price</span>
                      <span className="font-medium tabular-nums">{fmt(plotSale.price)}</span>
                      <span className="text-muted-foreground">Share of paid</span>
                      <span className="font-medium tabular-nums">{fmt(plotSale.paid)}</span>
                    </>
                  )}
                </div>
              ) : (
                <p className="text-[0.6875rem] text-muted-foreground">
                  Not listed? It has an open case, or its sale deed is registered — use Ownership Changes.
                </p>
              )}
            </div>

            {choosesPlots && holding?.Plots && (
              <div className="space-y-1.5">
                <label className={cn("block", GRID_LABEL)}>Plots being sold</label>
                <div className="rounded-xl border border-border divide-y divide-border overflow-hidden">
                  {holding.Plots.map((p) => {
                    const on = form.PlotIds.includes(p.PlotId);
                    return (
                      <label
                        key={p.PlotId}
                        className={cn(
                          "flex items-center gap-2.5 px-3 py-2 text-xs",
                          p.OpenDeal ? "opacity-60" : "cursor-pointer hover:bg-primary/5",
                        )}
                      >
                        <input
                          type="checkbox"
                          className="h-3.5 w-3.5 accent-primary"
                          disabled={!!p.OpenDeal}
                          checked={on}
                          onChange={() =>
                            setForm((f) => ({
                              ...f,
                              PlotIds: on ? f.PlotIds.filter((x) => x !== p.PlotId) : [...f.PlotIds, p.PlotId],
                            }))
                          }
                        />
                        <span className="font-medium">{p.PlotName}</span>
                        {p.AreaSqFt ? (
                          <span className="text-muted-foreground tabular-nums">{Number(p.AreaSqFt).toLocaleString("en-IN")} sq ft</span>
                        ) : null}
                        <span className="ml-auto font-medium tabular-nums">{fmt(p.AllocatedValue)}</span>
                        {p.OpenDeal && <span className="text-[0.6875rem] text-muted-foreground">On case #{p.OpenDeal.Id}</span>}
                      </label>
                    );
                  })}
                </div>
                <p className="text-[0.6875rem] text-muted-foreground">
                  Each plot goes at its own booked price; what was paid is shared by those prices. Plots sold leave this booking for a new booking in the buyer&apos;s name.
                </p>
              </div>
            )}

            {form.Kind === "Resale" ? (
              <>
                <div className="space-y-1.5">
                  <label className={cn("block", GRID_LABEL)}>New buyer</label>
                  <SearchableSelect
                    sheet
                    value={form.ToCustomerId}
                    onChange={(v) => setForm((f) => ({ ...f, ToCustomerId: v }))}
                    placeholder="Choose the new buyer"
                    searchPlaceholder="Search name, mobile or customer no…"
                    options={customers
                      .filter((c: any) => !holding || c.Id !== holding.CustomerId)
                      .map((c: any) => ({
                        value: String(c.Id),
                        label: [c.CustomerName, c.Mobile, c.CustomerNo].filter(Boolean).join(" · "),
                      }))}
                  />
                  <p className="text-[0.6875rem] text-muted-foreground">
                    Not listed? Add them in{" "}
                    <a href="/crm/customers" target="_blank" rel="noreferrer" className="underline underline-offset-2 text-primary">
                      Customers <ExternalLink size={10} className="inline" />
                    </a>{" "}
                    first.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className={cn("block mb-1", GRID_LABEL)}>Price agreed between buyers *</label>
                    <input
                      type="number"
                      min={0}
                      value={form.AgreedValue}
                      onChange={(e) => setForm((f) => ({ ...f, AgreedValue: e.target.value }))}
                      className={cn(GRID_INPUT, "h-9 tabular-nums")}
                      placeholder="Goes on the transfer"
                    />
                  </div>
                  <div>
                    <label className={cn("block mb-1", GRID_LABEL)}>Our transfer fee</label>
                    <input
                      type="number"
                      min={0}
                      value={form.DeveloperFeeAmount}
                      onChange={(e) => setForm((f) => ({ ...f, DeveloperFeeAmount: e.target.value }))}
                      className={cn(GRID_INPUT, "h-9 tabular-nums")}
                      placeholder="Paid by the new buyer"
                    />
                    {feeGstQ.data && (
                      <p className="text-[0.6875rem] text-muted-foreground tabular-nums mt-1">
                        + GST {fmt(feeGstQ.data.gstAmount)} ({feeGstQ.data.rate}%)
                      </p>
                    )}
                    {feeGstQ.error && <p className="text-[0.6875rem] text-destructive mt-1">{(feeGstQ.error as Error).message}</p>}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className={cn("block mb-1", GRID_LABEL)}>Agreed buy-back price *</label>
                    <input
                      type="number"
                      min={0}
                      value={form.AgreedValue}
                      onChange={(e) => setForm((f) => ({ ...f, AgreedValue: e.target.value }))}
                      className={cn(GRID_INPUT, "h-9 tabular-nums")}
                    />
                    {premium != null && (
                      <p className="text-[0.6875rem] text-muted-foreground tabular-nums mt-1">
                        {premium >= 0 ? `${fmt(premium)} above what was paid` : `${fmt(-premium)} below what was paid`}
                      </p>
                    )}
                  </div>
                  <div>
                    <label className={cn("block mb-1", GRID_LABEL)}>TDS</label>
                    <input
                      type="number"
                      min={0}
                      value={form.TdsAmount}
                      onChange={(e) => setForm((f) => ({ ...f, TdsAmount: e.target.value }))}
                      className={cn(GRID_INPUT, "h-9 tabular-nums")}
                    />
                    {tdsHint && (
                      <p className="text-[0.6875rem] text-muted-foreground mt-1">
                        ₹50 lakh or more: 1% TDS (sec. 194-IA) — confirm with your CA
                      </p>
                    )}
                  </div>
                  <div>
                    <label className={cn("block mb-1", GRID_LABEL)}>GST (as advised)</label>
                    <input
                      type="number"
                      min={0}
                      value={form.BuyBackGstAmount}
                      onChange={(e) => setForm((f) => ({ ...f, BuyBackGstAmount: e.target.value }))}
                      className={cn(GRID_INPUT, "h-9 tabular-nums")}
                    />
                  </div>
                  <div>
                    <label className={cn("block mb-1", GRID_LABEL)}>Stamp duty (as advised)</label>
                    <input
                      type="number"
                      min={0}
                      value={form.StampDutyAmount}
                      onChange={(e) => setForm((f) => ({ ...f, StampDutyAmount: e.target.value }))}
                      className={cn(GRID_INPUT, "h-9 tabular-nums")}
                    />
                  </div>
                </div>
                <p className="text-[0.6875rem] text-muted-foreground">
                  Any unpaid milestones are cancelled; we pay only the agreed price. Earlier invoices stay as they are.
                </p>
              </>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className={cn("block mb-1", GRID_LABEL)}>Date</label>
                <DateInput
                  value={form.ResaleDate}
                  onChange={(e) => setForm((f) => ({ ...f, ResaleDate: e.target.value }))}
                  className={cn(GRID_INPUT, "h-9")}
                />
              </div>
              <div>
                <label className={cn("block mb-1", GRID_LABEL)}>Notes</label>
                <input
                  value={form.Notes}
                  onChange={(e) => setForm((f) => ({ ...f, Notes: e.target.value }))}
                  className={cn(GRID_INPUT, "h-9")}
                />
              </div>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-border">
            <button type="button" onClick={() => setOpen(false)} className={GRID_BTN}>Close</button>
            <button type="button" onClick={save} disabled={saving} className={GRID_BTN_BRAND}>
              {saving && <Loader2 size={13} className="animate-spin" />}
              {saving ? "Saving…" : "Open case"}
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Cancel Case Dialog */}
      <Dialog open={!!cancelFor} onOpenChange={(o) => !o && setCancelFor(null)}>
        <DialogContent className="max-w-md rounded-2xl border border-border bg-card p-6 gap-4 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">
              Cancel {cancelFor?.Kind === "BuyBack" ? "buy-back" : "resale"} case #{cancelFor?.Id}?
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <p className="text-muted-foreground leading-relaxed">
              The property stays with its current owner and the case stops. Its unsigned transfer deed is cancelled with it, and the buyer&apos;s draft application is closed. A signed or registered deed, a fee invoice or payment, or a payout with Finance has to be settled first — you&apos;ll be told which.
            </p>
            <div>
              <label className={cn("block mb-1", GRID_LABEL)}>Reason *</label>
              <textarea
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                rows={3}
                placeholder="Why is it being cancelled?"
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button type="button" onClick={() => setCancelFor(null)} className={GRID_BTN}>Keep it</button>
            <button
              type="button"
              disabled={!cancelReason.trim() || cancelling}
              onClick={cancelCase}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-destructive text-destructive-foreground text-xs font-medium hover:bg-destructive/90 disabled:opacity-50"
            >
              {cancelling && <Loader2 size={13} className="animate-spin" />}
              {cancelling ? "Cancelling…" : "Cancel the case"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CrmResales;
