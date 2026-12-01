import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import {
  CheckCircle2,
  Download,
  ExternalLink,
  IndianRupee,
  Loader2,
  Lock,
  Pencil,
  Plus,
  RefreshCw,
} from "lucide-react";
import { ApprovalActions } from "@/components/ApprovalActions";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { ApplicantNames } from "@/components/crm/ApplicantNames";
import { CrmCompanyProjectBlockFilter, type CrmCompanyProjectBlockValue } from "@/components/crm/CrmCompanyProjectBlockFilter";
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
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CrmStatus } from "@/constants/crmStatuses";
import { useTds } from "@/contexts/TdsContext";
import { useCanApprove } from "@/hooks/useCanApprove";
import type { CrmSort } from "@/hooks/useCrmListState";
import { usePageRights } from "@/hooks/usePageRights";
import { useSearchAsYouType } from "@/hooks/useSearchAsYouType";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { panDisplay } from "@/lib/panDisplay";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";
import { API, fmt, trancheText } from "./brokerage/config";
import { BAND_DOT, CollectionBar, MoneyBand, personName } from "./payments/parts";

const BKG_API = "/api/crm/bookings";
const BROKER_API = "/api/account-head?type=BR";
const EMPTY_FORM = {
  BookingId: "",
  BrokerId: "",
  BrokerFirm: "",
  RateType: "Percentage",
  RateValue: "",
  ComputedAmount: "",
  TDSId: "",
  Notes: "",
};

const STATUS_TABS = [
  { value: "", label: "All" },
  { value: CrmStatus.PENDING, label: "Pending" },
  { value: CrmStatus.APPROVED, label: "With Finance" },
  { value: CrmStatus.PAID, label: "Paid" },
];

type StatusCounts = Record<string, { count: number; net: number }>;

interface BrokerageRow {
  Id: number;
  BookingId: number;
  BookingNo: string;
  ApplicationId?: number | null;
  ProjectName?: string | null;
  UnitNo?: string | null;
  ApplicantName?: string | null;
  BrokerId: number;
  BrokerName: string;
  BrokerFirm?: string | null;
  RateType: string;
  RateValue: number;
  ComputedAmount: number;
  TDSId?: number | null;
  TDSPercentage?: number | null;
  TDSAmount?: number | null;
  NetPayable?: number | null;
  Status: string;
  IsLocked?: boolean | number;
  TrancheNo?: number | null;
  TotalTranches?: number | null;
  MilestoneName?: string | null;
  FinancePaymentId?: number | null;
  FinancePaymentDocNo?: string | null;
  Notes?: string | null;
}

interface ListFilters {
  search: string;
  status: string;
  companyId: string;
  projectId: string;
  blockId: string;
}

async function fetchBrokerageList(
  f: ListFilters,
  page: number,
  pageSize: number,
  sort: CrmSort,
): Promise<{ rows: BrokerageRow[]; total: number; statusCounts: StatusCounts }> {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
    sortKey: sort.key,
    sortDir: sort.dir,
  });
  for (const k of ["search", "status", "companyId", "projectId", "blockId"] as const) {
    if (f[k]) params.set(k, f[k]);
  }
  const r = await fetchWithAuth(`${API}?${params}`);
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error(d?.error || "Could not load the brokerage records.");
  return { rows: d.rows || [], total: d.total || 0, statusCounts: d.statusCounts || {} };
}

async function fetchBookings(): Promise<any[]> {
  try {
    const r = await fetchWithAuth(BKG_API);
    return r.ok ? r.json() : [];
  } catch {
    return [];
  }
}

async function fetchBrokers(): Promise<any[]> {
  try {
    const r = await fetchWithAuth(BROKER_API);
    return r.ok ? r.json() : [];
  } catch {
    return [];
  }
}

function BrokeragePill({ r }: { r: BrokerageRow }) {
  if (r.IsLocked) return <GridStatusPill status="Draft" label="Locked" />;
  if (r.Status === CrmStatus.PAID) return <GridStatusPill status="Completed" label="Paid" />;
  if (r.Status === CrmStatus.APPROVED) return <GridStatusPill status="Approved" label="With Finance" />;
  if (r.Status === CrmStatus.REJECTED) return <GridStatusPill status="Cancelled" label="Rejected" />;
  return <GridStatusPill status="Pending" label="Pending" />;
}

const CrmBrokerage: React.FC = () => {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const rights = usePageRights("crm-brokerage");
  const isApprover = useCanApprove("crm-brokerage");
  const [searchParams, setSearchParams] = useSearchParams();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [editing, setEditing] = useState<BrokerageRow | null>(null);
  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [cpb, setCpb] = useState<CrmCompanyProjectBlockValue>({ companyId: "", projectId: "", blockId: "" });
  const [sort, setSort] = useState<CrmSort>({ key: "CreatedAt", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const reset = <T,>(setter: (v: T) => void) => (v: T) => {
    setter(v);
    setPage(1);
  };
  useSearchAsYouType(searchInput, (v) => reset(setSearch)(v));

  const listFilters: ListFilters = useMemo(
    () => ({ search, status, companyId: cpb.companyId, projectId: cpb.projectId, blockId: cpb.blockId }),
    [search, status, cpb],
  );

  const { data: listResult, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["crm-brokerage", listFilters, page, pageSize, sort],
    queryFn: () => fetchBrokerageList(listFilters, page, pageSize, sort),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });

  const records = listResult?.rows ?? [];
  const total = listResult?.total ?? 0;
  const counts = listResult?.statusCounts ?? {};

  const { data: bookings = [] } = useQuery({
    queryKey: ["crm-bookings"],
    queryFn: fetchBookings,
    staleTime: 5 * 60_000,
    enabled: dialogOpen && !editing,
  });
  const { data: brokers = [] } = useQuery({
    queryKey: ["broker-master"],
    queryFn: fetchBrokers,
    staleTime: 5 * 60_000,
    enabled: dialogOpen,
  });
  const { tdsRecords } = useTds();
  const selectedBroker = useMemo(
    () => (brokers as any[]).find((b: any) => String(b.LHeadId) === form.BrokerId) || null,
    [brokers, form.BrokerId],
  );

  const closeDialog = () => {
    setDialogOpen(false);
    setForm({ ...EMPTY_FORM });
    setEditing(null);
  };
  const openCreate = () => {
    setEditing(null);
    setForm({ ...EMPTY_FORM });
    setDialogOpen(true);
  };
  const openEdit = (r: BrokerageRow) => {
    setEditing(r);
    setForm({
      BookingId: String(r.BookingId || ""),
      BrokerId: String(r.BrokerId || ""),
      BrokerFirm: r.BrokerFirm || "",
      RateType: r.RateType || "Percentage",
      RateValue: r.RateValue != null ? String(r.RateValue) : "",
      ComputedAmount: r.ComputedAmount != null ? String(r.ComputedAmount) : "",
      TDSId: r.TDSId != null ? String(r.TDSId) : "",
      Notes: r.Notes || "",
    });
    setDialogOpen(true);
  };

  const viewId = searchParams.get("view");
  useEffect(() => {
    if (!viewId) return;
    let cancelled = false;
    (async () => {
      try {
        const r = await fetchWithAuth(`${API}/${encodeURIComponent(viewId)}`);
        const d = await r.json().catch(() => null);
        if (!r.ok) throw new Error(d?.error || "Brokerage record not found");
        if (cancelled) return;
        if (rights.canEdit && d.brokerage.Status === CrmStatus.PENDING && !d.brokerage.IsLocked) openEdit(d.brokerage);
        else setSearchInput(d.brokerage.BookingNo || "");
      } catch (e: any) {
        if (!cancelled) toast.error(e.message);
      } finally {
        if (!cancelled) {
          setSearchParams(
            (sp) => {
              sp.delete("view");
              return sp;
            },
            { replace: true },
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewId]);

  const handleApprove = async () => {
    if (!editing) return;
    setApproving(true);
    try {
      const res = await fetchWithAuth(`${API}/${editing.Id}/approve`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 207) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.financeHandoffError) toast.warning(data.financeHandoffError);
      else toast.success("Brokerage approved and sent to Finance");
      closeDialog();
      qc.invalidateQueries({ queryKey: ["crm-brokerage"] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setApproving(false);
    }
  };

  const handleSave = async () => {
    if (!editing && (!form.BookingId || !form.BrokerId || !form.RateValue)) {
      toast.warning("Booking, broker and rate are required");
      return;
    }
    if (editing && (!form.RateValue || !form.ComputedAmount)) {
      toast.warning("Rate and approved amount are required");
      return;
    }
    if (!(Number(form.RateValue) > 0)) {
      toast.warning("Enter a rate above zero");
      return;
    }
    setSaving(true);
    try {
      const res = await fetchWithAuth(editing ? `${API}/${editing.Id}` : API, {
        method: editing ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          BookingId: form.BookingId ? parseInt(form.BookingId, 10) : undefined,
          BrokerId: form.BrokerId ? parseInt(form.BrokerId, 10) : undefined,
          RateValue: form.RateValue ? Number(form.RateValue) : undefined,
          ComputedAmount: form.ComputedAmount ? Number(form.ComputedAmount) : undefined,
          TDSId: form.TDSId ? parseInt(form.TDSId, 10) : null,
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error);
      toast.success(editing ? "Brokerage updated" : "Brokerage recorded");
      closeDialog();
      qc.invalidateQueries({ queryKey: ["crm-brokerage"] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setSaving(false);
    }
  };

  const c = (k: string) => counts[k] ?? { count: 0, net: 0 };
  const allCount = Object.values(counts).reduce((s, x) => s + x.count, 0);
  const totalNet = c(CrmStatus.PENDING).net + c(CrmStatus.APPROVED).net + c(CrmStatus.PAID).net;
  const paidPct = totalNet > 0 ? Math.round((c(CrmStatus.PAID).net / totalNet) * 100) : 0;
  const tdsAllowed = selectedBroker?.IsTdsApplicable !== false;

  const toggleSort = (key: string) => {
    setPage(1);
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const columns: GridCol<BrokerageRow>[] = useMemo(
    () => [
      {
        id: "booking",
        label: "Booking",
        sortKey: "BookingNo",
        csv: (r) => `${r.BookingNo}${r.ApplicantName ? ` (${personName(r.ApplicantName)})` : ""}`,
        cell: (r) => (
          <div>
            <div className="font-mono text-xs font-semibold text-foreground">{r.BookingNo}</div>
            {r.ApplicantName && (
              <div className="mt-0.5 text-xs text-muted-foreground truncate max-w-[200px]">
                <ApplicantNames name={personName(r.ApplicantName)} bookingId={r.BookingId} applicationId={r.ApplicationId ?? undefined} />
              </div>
            )}
            {(r.ProjectName || r.UnitNo) && (
              <div className="text-[0.6875rem] text-muted-foreground mt-0.5">
                {[r.ProjectName, r.UnitNo].filter(Boolean).join(" · ")}
              </div>
            )}
          </div>
        ),
      },
      {
        id: "broker",
        label: "Broker",
        sortKey: "BrokerName",
        csv: (r) => [r.BrokerName, r.BrokerFirm].filter(Boolean).join(" · "),
        cell: (r) => (
          <div>
            <div className="font-medium text-foreground">{r.BrokerName}</div>
            {r.BrokerFirm && <div className="text-[0.6875rem] text-muted-foreground mt-0.5">{r.BrokerFirm}</div>}
          </div>
        ),
      },
      {
        id: "rate",
        label: "Rate · Tranche",
        csv: (r) => `${r.RateType === "Percentage" ? `${r.RateValue}%` : fmt(r.RateValue)} · ${trancheText(r)}`,
        cell: (r) => (
          <div>
            <div className="font-mono text-xs font-medium text-foreground">
              {r.RateType === "Percentage" ? `${r.RateValue}%` : fmt(r.RateValue)}
            </div>
            <div className="mt-0.5 text-[0.6875rem] text-muted-foreground inline-flex items-center gap-1">
              {Boolean(r.IsLocked) && <Lock size={10} />}
              {trancheText(r)}
            </div>
          </div>
        ),
      },
      {
        id: "amount",
        label: "Net Payable",
        align: "right",
        sortKey: "ComputedAmount",
        csv: (r) => String(r.NetPayable ?? r.ComputedAmount ?? 0),
        cell: (r) => {
          const gross = Number(r.ComputedAmount || 0);
          const tds = Number(r.TDSAmount || 0);
          const net = Number(r.NetPayable ?? gross);
          return (
            <div className="tabular-nums">
              <div className="font-semibold text-foreground">{fmt(net)}</div>
              <div className="text-[0.6875rem] text-muted-foreground mt-0.5">
                {fmt(gross)}
                {tds > 0 ? ` − TDS ${r.TDSPercentage}%` : ""}
              </div>
            </div>
          );
        },
      },
      {
        id: "state",
        label: "State",
        sortKey: "Status",
        csv: (r) => (r.IsLocked ? "Locked" : r.Status),
        cell: (r) => <BrokeragePill r={r} />,
      },
      {
        id: "actions",
        label: "",
        locked: true,
        align: "right",
        cell: (r) => (
          <div className="inline-flex items-center gap-2 justify-end" onClick={(e) => e.stopPropagation()}>
            {r.IsLocked ? (
              <span className="text-[0.6875rem] text-muted-foreground whitespace-nowrap">Unlocks at agreement</span>
            ) : (
              <>
                <ApprovalActions
                  status={r.Status}
                  recordId={r.Id}
                  endpoint={API}
                  submitOnly
                  sheet
                  onSuccess={() => qc.invalidateQueries({ queryKey: ["crm-brokerage"] })}
                />
                <CrmRowMenu
                  items={[
                    ...(rights.canEdit && r.Status === CrmStatus.PENDING
                      ? [{ label: "Customise amount", icon: Pencil, onClick: () => openEdit(r) }]
                      : []),
                    ...(r.Status === CrmStatus.APPROVED
                      ? [
                          {
                            label: r.FinancePaymentDocNo ? `Finance ${r.FinancePaymentDocNo}` : "Open in Finance",
                            icon: ExternalLink,
                            onClick: () => navigate(r.FinancePaymentId != null ? `/payments?view=${r.FinancePaymentId}` : "/payments"),
                          },
                        ]
                      : []),
                    {
                      label: "View Booking",
                      icon: ExternalLink,
                      onClick: () => navigate(`/crm/bookings?bookingId=${r.BookingId}`),
                    },
                  ]}
                />
              </>
            )}
          </div>
        ),
      },
    ],
    [navigate, qc, rights.canEdit],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-brokerage", columns);

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
      <Breadcrumbs items={[{ label: "CRM" }, { label: "Brokerage" }]} />

      <MoneyBand
        eyebrow="CRM · Finance"
        title="Brokerage"
        sub="Each booking's broker and the brokerage owed — approved here and handed off to Finance for payment."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => refetch()} disabled={isFetching} className={GRID_BTN} aria-label="Refresh brokerage">
              <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} /> Refresh
            </button>
            <button type="button" onClick={() => navigate("/crm/broker-payments")} className={GRID_BTN}>
              <IndianRupee size={13} /> Broker payments
            </button>
            {rights.canCreate && (
              <button type="button" onClick={openCreate} className={GRID_BTN_BRAND}>
                <Plus size={13} /> Add broker
              </button>
            )}
          </div>
        }
        lead={totalNet > 0 ? `${paidPct}%` : `${allCount}`}
        leadNote={
          totalNet > 0
            ? `${fmt(c(CrmStatus.PAID).net)} paid out of ${fmt(totalNet)} unlocked brokerage`
            : `${allCount} brokerage tranche${allCount === 1 ? "" : "s"} tracked`
        }
        bar={
          <CollectionBar
            onDark
            due={totalNet || 1}
            collected={c(CrmStatus.PAID).net}
            finance={c(CrmStatus.APPROVED).net}
            recorded={c(CrmStatus.PENDING).net}
          />
        }
        figures={[
          {
            label: "Pending",
            value: isLoading && !listResult ? "…" : fmt(c(CrmStatus.PENDING).net),
            note: `${c(CrmStatus.PENDING).count} to approve`,
            dot: BAND_DOT.recorded,
          },
          {
            label: "With Finance",
            value: isLoading && !listResult ? "…" : fmt(c(CrmStatus.APPROVED).net),
            note: `${c(CrmStatus.APPROVED).count} approved, being paid`,
            dot: BAND_DOT.finance,
          },
          {
            label: "Paid",
            value: isLoading && !listResult ? "…" : fmt(c(CrmStatus.PAID).net),
            note: `${c(CrmStatus.PAID).count} paid out`,
            dot: BAND_DOT.collected,
          },
          {
            label: "Locked",
            value: isLoading && !listResult ? "…" : String(c("Locked").count),
            note: "Unlock at agreement",
            dot: BAND_DOT.notDue,
          },
        ]}
      />

      <div className={GRID_CARD}>
        <GridTabs
          label="Brokerage status"
          active={status}
          onChange={reset(setStatus)}
          tabs={STATUS_TABS.map((t) => ({
            key: t.value,
            label: t.label,
            count: t.value ? c(t.value).count : allCount,
          }))}
        />

        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-2.5">
          <GridSearch
            value={searchInput}
            onChange={setSearchInput}
            placeholder="Search customer, booking, broker…"
          />
          <CrmCompanyProjectBlockFilter value={cpb} onChange={reset(setCpb)} />
          <div className="ml-auto flex items-center gap-2">
            <GridColumnChooser cols={columns} prefs={prefs} onChange={setPrefs} />
            <button
              type="button"
              onClick={() => exportGrid(records, columns, "crm-brokerage.csv")}
              disabled={!records.length}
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
          rows={records}
          rowKey={(r) => r.Id}
          loading={isLoading && !listResult}
          fetching={isFetching}
          error={isError ? (error as Error)?.message || "Could not load brokerage" : null}
          onRetry={() => refetch()}
          sort={sort}
          onSort={toggleSort}
          onRowClick={(r) => {
            if (!r.IsLocked && rights.canEdit && r.Status === CrmStatus.PENDING) openEdit(r);
          }}
          activeKey={editing?.Id ?? null}
          page={page}
          pageSize={pageSize}
          total={total}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          empty={search || status || cpb.projectId ? "No brokerage matches." : "No brokerage recorded yet."}
          mobileCardRenderer={(r) => {
            const gross = Number(r.ComputedAmount || 0);
            const net = Number(r.NetPayable ?? gross);
            return (
              <div
                onClick={() => {
                  if (!r.IsLocked && rights.canEdit && r.Status === CrmStatus.PENDING) openEdit(r);
                }}
                className="rounded-xl border border-border bg-card p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-mono text-xs font-semibold text-primary">{r.BookingNo}</div>
                    <div className="font-medium text-sm text-foreground mt-0.5">{r.BrokerName}</div>
                  </div>
                  <BrokeragePill r={r} />
                </div>
                <div className="text-xs text-muted-foreground">
                  {r.ApplicantName ? personName(r.ApplicantName) : "—"} · {r.RateType === "Percentage" ? `${r.RateValue}%` : fmt(r.RateValue)} · {trancheText(r)}
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-border text-xs tabular-nums">
                  <span className="text-muted-foreground">Net payable</span>
                  <span className="font-semibold text-foreground">{fmt(net)}</span>
                </div>
              </div>
            );
          }}
        />
      </div>

      <Dialog open={dialogOpen} onOpenChange={(o) => { if (!o) closeDialog(); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl border border-border bg-card p-6 gap-4 shadow-2xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-bold">
              {editing ? "Customise Brokerage" : "Add Broker to Booking"}
            </DialogTitle>
            {editing && (
              <DialogDescription className="text-xs tabular-nums">
                {editing.BookingNo} · {editing.BrokerName} · {trancheText(editing)}
              </DialogDescription>
            )}
          </DialogHeader>

          <div className="space-y-4">
            {!editing && (
              <>
                <div>
                  <label className={cn("block mb-1", GRID_LABEL)}>Booking *</label>
                  <SearchableNativeSelect
                    value={form.BookingId}
                    searchPlaceholder="Search booking, customer…"
                    onChange={(e) => setForm((f) => ({ ...f, BookingId: e.target.value }))}
                    className={cn(GRID_INPUT, "h-9")}
                  >
                    <option value="">Select booking</option>
                    {(bookings as any[]).map((b: any) => (
                      <option key={b.Id} value={String(b.Id)}>
                        {`${b.BookingNo} — ${b.ApplicantName} (${fmt(b.TotalValue)})`}
                      </option>
                    ))}
                  </SearchableNativeSelect>
                </div>

                <div>
                  <label className={cn("block mb-1", GRID_LABEL)}>Broker * (from Broker Master)</label>
                  <SearchableNativeSelect
                    value={form.BrokerId}
                    searchPlaceholder="Search broker…"
                    onChange={(e) => {
                      const broker = (brokers as any[]).find((b: any) => String(b.LHeadId) === e.target.value);
                      setForm((f) => ({
                        ...f,
                        BrokerId: e.target.value,
                        TDSId: broker && !broker.IsTdsApplicable ? "" : f.TDSId,
                      }));
                    }}
                    className={cn(GRID_INPUT, "h-9")}
                  >
                    <option value="">Select broker</option>
                    {(brokers as any[]).map((b: any) => (
                      <option key={b.LHeadId} value={String(b.LHeadId)}>
                        {`${b.LHeadName}${b.LHeadPhone ? ` — ${b.LHeadPhone}` : ""}`}
                      </option>
                    ))}
                  </SearchableNativeSelect>
                  {!brokers.length && <p className="mt-1 text-xs text-muted-foreground">No brokers yet — add one in Broker Master first.</p>}
                </div>
              </>
            )}

            {selectedBroker && (
              <div className="rounded-xl border border-border bg-muted/25 grid grid-cols-2 gap-x-4 gap-y-2 p-3 text-xs">
                {selectedBroker.LHeadPhone && (
                  <div>
                    <span className="text-muted-foreground">Phone </span>
                    <span className="tabular-nums font-medium">{selectedBroker.LHeadPhone}</span>
                  </div>
                )}
                {selectedBroker.LHeadPan && (
                  <div>
                    <span className="text-muted-foreground">PAN </span>
                    <span className="font-mono tabular-nums font-medium">{panDisplay(selectedBroker.LHeadPan)}</span>
                  </div>
                )}
                {selectedBroker.LHeadRera && (
                  <div>
                    <span className="text-muted-foreground">RERA </span>
                    <span className="font-mono tabular-nums font-medium">{selectedBroker.LHeadRera}</span>
                  </div>
                )}
                {selectedBroker.LHeadPaymentTerms && (
                  <div>
                    <span className="text-muted-foreground">Terms </span>
                    <span className="font-medium">{selectedBroker.LHeadPaymentTerms}</span>
                  </div>
                )}
                <div className="col-span-2">
                  <span className="text-muted-foreground">TDS </span>
                  <span className="font-medium">{tdsAllowed ? "Applicable (s.194H)" : "Not applicable"}</span>
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3.5">
              <div>
                <label className={cn("block mb-1", GRID_LABEL)}>Firm (this deal)</label>
                <input
                  value={form.BrokerFirm}
                  onChange={(e) => setForm((f) => ({ ...f, BrokerFirm: e.target.value }))}
                  className={cn(GRID_INPUT, "h-9")}
                />
              </div>
              <div>
                <label className={cn("block mb-1", GRID_LABEL)}>Rate type</label>
                <select
                  value={form.RateType}
                  onChange={(e) => setForm((f) => ({ ...f, RateType: e.target.value }))}
                  className={cn(GRID_INPUT, "h-9")}
                >
                  <option value="Percentage">Percentage</option>
                  <option value="Amount">Fixed amount</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3.5">
              <div>
                <label className={cn("block mb-1", GRID_LABEL)}>Rate * ({form.RateType === "Percentage" ? "%" : "₹"})</label>
                <input
                  type="number"
                  value={form.RateValue}
                  onChange={(e) => setForm((f) => ({ ...f, RateValue: e.target.value }))}
                  className={cn(GRID_INPUT, "h-9 tabular-nums")}
                />
              </div>
              <div>
                <label className={cn("block mb-1", GRID_LABEL)}>TDS (s.194H)</label>
                <select
                  value={form.TDSId}
                  onChange={(e) => setForm((f) => ({ ...f, TDSId: e.target.value }))}
                  disabled={!tdsAllowed}
                  className={cn(GRID_INPUT, "h-9 disabled:opacity-50")}
                >
                  <option value="">None / nil certificate</option>
                  {tdsRecords
                    .filter((t) => t.status)
                    .map((t) => (
                      <option key={t.id} value={t.id}>{`${t.name} (${t.percentage}%)`}</option>
                    ))}
                </select>
              </div>
            </div>

            {editing && (
              <div>
                <label className={cn("block mb-1", GRID_LABEL)}>Approved amount *</label>
                <input
                  type="number"
                  value={form.ComputedAmount}
                  onChange={(e) => setForm((f) => ({ ...f, ComputedAmount: e.target.value }))}
                  className={cn(GRID_INPUT, "h-9 tabular-nums")}
                />
              </div>
            )}

            <div>
              <label className={cn("block mb-1", GRID_LABEL)}>Notes</label>
              <textarea
                value={form.Notes}
                onChange={(e) => setForm((f) => ({ ...f, Notes: e.target.value }))}
                rows={2}
                className="w-full rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 pt-3 border-t border-border">
            <button type="button" onClick={closeDialog} className={GRID_BTN}>Cancel</button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving || approving}
              className={editing ? GRID_BTN : GRID_BTN_BRAND}
            >
              {saving && <Loader2 size={13} className="animate-spin" />}
              {saving ? "Saving…" : editing ? "Save changes" : "Add"}
            </button>
            {editing && editing.Status === CrmStatus.PENDING && isApprover && (
              <button type="button" onClick={handleApprove} disabled={saving || approving} className={GRID_BTN_BRAND}>
                {approving ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
                {approving ? "Approving…" : "Approve & send to Finance"}
              </button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CrmBrokerage;
