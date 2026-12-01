import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Download, ExternalLink, FileText, Loader2, RefreshCw, RotateCcw } from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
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
  GRID_CARD,
  type GridCol,
} from "@/components/crm/CrmDataTable";
import { CrmStatus } from "@/constants/crmStatuses";
import type { CrmSort } from "@/hooks/useCrmListState";
import { usePageRights } from "@/hooks/usePageRights";
import { useUrlParam } from "@/hooks/useUrlParam";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { API, fmt } from "./brokerage/config";
import { BAND_DOT, CollectionBar, MoneyBand, personName } from "./payments/parts";

interface BrokerPaymentRow {
  Id: number;
  BookingId: number;
  BookingNo: string;
  ApplicationId?: number | null;
  ProjectName?: string | null;
  UnitNo?: string | null;
  ApplicantName?: string | null;
  BrokerName: string;
  BrokerFirm?: string | null;
  RateType: string;
  RateValue: number;
  ComputedAmount: number;
  TDSAmount?: number | null;
  NetPayable?: number | null;
  Status: string;
  IsLocked?: boolean | number;
  TotalPaid?: number | null;
  FinancePaymentId?: number | null;
  FinancePaymentDocNo?: string | null;
  FinancePaymentStatus?: string | null;
}

async function fetchBrokerages(cpb: CrmCompanyProjectBlockValue): Promise<BrokerPaymentRow[]> {
  const params = new URLSearchParams();
  if (cpb.companyId) params.set("companyId", cpb.companyId);
  if (cpb.projectId) params.set("projectId", cpb.projectId);
  if (cpb.blockId) params.set("blockId", cpb.blockId);
  const r = await fetchWithAuth(`${API}${params.toString() ? `?${params}` : ""}`);
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error(body?.error || `Could not load the broker records (${r.status})`);
  return Array.isArray(body) ? body : [];
}

const net = (r: BrokerPaymentRow) => Number((r.NetPayable ?? r.ComputedAmount) || 0);
const handoffFailed = (r: BrokerPaymentRow) => r.Status === CrmStatus.APPROVED && !r.FinancePaymentId;

const TABS = [
  { k: "", l: "All" },
  { k: CrmStatus.PENDING, l: "Pending approval" },
  { k: CrmStatus.APPROVED, l: "With Finance" },
  { k: CrmStatus.PAID, l: "Paid" },
  { k: "failed", l: "Hand-off failed" },
];

function BrokerageStatusPill({ r }: { r: BrokerPaymentRow }) {
  if (r.IsLocked) return <GridStatusPill status="Draft" label="Locked" />;
  if (r.Status === CrmStatus.PAID) return <GridStatusPill status="Completed" label="Paid" />;
  if (r.Status === CrmStatus.APPROVED) return <GridStatusPill status="Approved" label="With Finance" />;
  if (r.Status === CrmStatus.REJECTED) return <GridStatusPill status="Cancelled" label="Rejected" />;
  return <GridStatusPill status="Pending" label="Pending" />;
}

const CrmBrokerPayments: React.FC = () => {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const rights = usePageRights("crm-brokerage");

  const [search, setSearch] = useState("");
  const [tab, setTab] = useUrlParam<string>("tab", "", TABS.map((t) => t.k));
  const [cpb, setCpb] = useState<CrmCompanyProjectBlockValue>({ companyId: "", projectId: "", blockId: "" });
  const [sort, setSort] = useState<CrmSort>({ key: "BookingNo", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [retrying, setRetrying] = useState<number | null>(null);

  const { data: records = [], isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["crm-broker-payments", cpb],
    queryFn: () => fetchBrokerages(cpb),
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });

  useEffect(() => {
    setPage(1);
  }, [search, tab, cpb, sort]);

  const searched = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q
      ? records.filter((r) =>
          [r.ApplicantName, r.BrokerName, r.BookingNo, r.BrokerFirm, r.ProjectName, r.UnitNo, r.FinancePaymentDocNo]
            .some((v) => String(v || "").toLowerCase().includes(q)),
        )
      : records;
  }, [records, search]);

  const inTab = (r: BrokerPaymentRow, k: string) =>
    !k || (k === "failed" ? handoffFailed(r) : r.Status === k && !r.IsLocked);

  const sorted = useMemo(() => {
    const list = searched.filter((r) => inTab(r, tab));
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (sort.key) {
        case "BrokerName":
          return String(a.BrokerName || "").localeCompare(String(b.BrokerName || "")) * dir;
        case "NetPayable":
          return (net(a) - net(b)) * dir;
        case "Status":
          return String(a.Status || "").localeCompare(String(b.Status || "")) * dir;
        case "BookingNo":
        default:
          return String(a.BookingNo || "").localeCompare(String(b.BookingNo || "")) * dir;
      }
    });
  }, [searched, tab, sort]);

  const pagedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return sorted.slice(start, start + pageSize);
  }, [sorted, page, pageSize]);

  const totalOf = (k: string) => searched.filter((r) => inTab(r, k)).reduce((s, r) => s + net(r), 0);
  const countOf = (k: string) => searched.filter((r) => inTab(r, k)).length;

  const pendingNet = totalOf(CrmStatus.PENDING);
  const approvedNet = totalOf(CrmStatus.APPROVED);
  const paidNet = totalOf(CrmStatus.PAID);
  const totalNet = pendingNet + approvedNet + paidNet;
  const paidPct = totalNet > 0 ? Math.round((paidNet / totalNet) * 100) : 0;
  const failedCount = countOf("failed");

  const retry = async (r: BrokerPaymentRow) => {
    setRetrying(r.Id);
    try {
      const res = await fetchWithAuth(`${API}/${r.Id}/retry-finance-handoff`, { method: "PUT" });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || "Retry failed");
      toast.success(`Sent to Finance${d.financePayment?.DocNo ? ` — ${d.financePayment.DocNo}` : ""}`);
      qc.invalidateQueries({ queryKey: ["crm-broker-payments"] });
      qc.invalidateQueries({ queryKey: ["crm-brokerage"] });
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setRetrying(null);
    }
  };

  const toggleSort = (key: string) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const columns: GridCol<BrokerPaymentRow>[] = useMemo(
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
            <div className="mt-0.5 text-[0.6875rem] text-muted-foreground tabular-nums">
              {r.BrokerFirm ? `${r.BrokerFirm} · ` : ""}
              {r.RateType === "Percentage" ? `${r.RateValue}%` : fmt(r.RateValue)}
            </div>
          </div>
        ),
      },
      {
        id: "amount",
        label: "Net Payable",
        align: "right",
        sortKey: "NetPayable",
        csv: (r) => String(net(r)),
        cell: (r) => {
          const gross = Number(r.ComputedAmount || 0);
          const tds = Number(r.TDSAmount || 0);
          return (
            <div className="tabular-nums">
              <div className="font-semibold text-foreground">{fmt(net(r))}</div>
              <div className="text-[0.6875rem] text-muted-foreground mt-0.5">
                {fmt(gross)}
                {tds > 0 ? ` − TDS ${fmt(tds)}` : ""}
              </div>
            </div>
          );
        },
      },
      {
        id: "brokerage",
        label: "Brokerage",
        sortKey: "Status",
        csv: (r) => (r.IsLocked ? "Locked" : r.Status),
        cell: (r) => <BrokerageStatusPill r={r} />,
      },
      {
        id: "finance",
        label: "Finance Payment",
        csv: (r) =>
          r.Status === CrmStatus.PENDING
            ? "Awaiting approval"
            : r.Status === CrmStatus.PAID
              ? `Paid ${fmt(r.TotalPaid)}`
              : handoffFailed(r)
                ? "Hand-off failed"
                : r.FinancePaymentDocNo || `#${r.FinancePaymentId}`,
        cell: (r) => {
          const failed = handoffFailed(r);
          if (r.Status === CrmStatus.PENDING) {
            return <span className="text-xs text-muted-foreground">Awaiting approval</span>;
          }
          if (r.Status === CrmStatus.PAID) {
            return (
              <div>
                <GridStatusPill status="Completed" label="Paid" />
                {Number(r.TotalPaid) > 0 && (
                  <div className="mt-0.5 text-[0.6875rem] font-medium tabular-nums text-foreground">{fmt(r.TotalPaid)}</div>
                )}
              </div>
            );
          }
          if (failed) {
            return <GridStatusPill status="Cancelled" label="Hand-off failed" />;
          }
          return (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                navigate(`/payments?view=${r.FinancePaymentId}`);
              }}
              className="inline-flex items-center gap-1.5 text-xs font-mono font-medium text-primary hover:underline"
            >
              <span>{r.FinancePaymentDocNo || `#${r.FinancePaymentId}`}</span>
              {r.FinancePaymentStatus && <span className="font-sans text-muted-foreground">· {r.FinancePaymentStatus}</span>}
              <ExternalLink size={11} />
            </button>
          );
        },
      },
      {
        id: "actions",
        label: "",
        locked: true,
        align: "right",
        cell: (r) => {
          const failed = handoffFailed(r);
          return (
            <div className="inline-flex items-center gap-1.5 justify-end" onClick={(e) => e.stopPropagation()}>
              {failed && rights.canEdit && (
                <button
                  type="button"
                  onClick={() => retry(r)}
                  disabled={retrying === r.Id}
                  className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-destructive/40 bg-destructive/10 text-destructive text-xs font-medium hover:bg-destructive/15 disabled:opacity-50"
                >
                  {retrying === r.Id ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />}
                  {retrying === r.Id ? "Sending…" : "Retry"}
                </button>
              )}
              <CrmRowMenu
                items={[
                  {
                    label: r.Status === CrmStatus.PENDING ? "Review in Brokerage" : "View in Brokerage",
                    icon: FileText,
                    onClick: () => navigate(`/crm/brokerage?view=${r.Id}`),
                  },
                  ...(r.FinancePaymentId
                    ? [
                        {
                          label: "Open Finance Payment",
                          icon: ExternalLink,
                          onClick: () => navigate(`/payments?view=${r.FinancePaymentId}`),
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
    [navigate, retrying, rights.canEdit],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-broker-payments", columns);

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
      <Breadcrumbs items={[{ label: "CRM" }, { label: "Broker Payments" }]} />

      <MoneyBand
        eyebrow="CRM · Finance"
        title="Broker Payments"
        sub="Brokerage approved on the Brokerage page goes to Finance as a payment; when Finance pays it, the status here follows."
        actions={
          <button type="button" onClick={() => refetch()} disabled={isFetching} className={GRID_BTN} aria-label="Refresh broker payments">
            <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} /> Refresh
          </button>
        }
        lead={totalNet > 0 ? `${paidPct}%` : String(records.length)}
        leadNote={
          totalNet > 0
            ? `${fmt(paidNet)} paid out of ${fmt(totalNet)} total brokerage`
            : `${records.length} broker record${records.length === 1 ? "" : "s"} tracked`
        }
        bar={
          <CollectionBar
            onDark
            due={totalNet || 1}
            collected={paidNet}
            finance={approvedNet}
            recorded={pendingNet}
          />
        }
        figures={[
          {
            label: "Pending approval",
            value: isLoading ? "…" : fmt(pendingNet),
            note: `${countOf(CrmStatus.PENDING)} to approve`,
            dot: BAND_DOT.recorded,
          },
          {
            label: "With Finance",
            value: isLoading ? "…" : fmt(approvedNet),
            note: `${countOf(CrmStatus.APPROVED)} being paid`,
            dot: BAND_DOT.finance,
          },
          {
            label: "Paid",
            value: isLoading ? "…" : fmt(paidNet),
            note: `${countOf(CrmStatus.PAID)} paid out`,
            dot: BAND_DOT.collected,
          },
          {
            label: "Hand-off failed",
            value: isLoading ? "…" : String(failedCount),
            note: "Approved, not yet in Finance",
            dot: BAND_DOT.overdue,
            alert: failedCount > 0,
          },
        ]}
      />

      <div className={GRID_CARD}>
        <GridTabs
          label="Broker payment status"
          active={tab}
          onChange={setTab}
          tabs={TABS.map((t) => ({
            key: t.k,
            label: t.l,
            count: countOf(t.k),
          }))}
        />

        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-2.5">
          <GridSearch value={search} onChange={setSearch} placeholder="Search broker, customer, booking…" />
          <CrmCompanyProjectBlockFilter value={cpb} onChange={setCpb} />
          <div className="ml-auto flex items-center gap-2">
            <GridColumnChooser cols={columns} prefs={prefs} onChange={setPrefs} />
            <button
              type="button"
              onClick={() => exportGrid(sorted, columns, "crm-broker-payments.csv")}
              disabled={!sorted.length}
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
          rowKey={(r) => r.Id}
          loading={isLoading}
          fetching={isFetching}
          error={isError ? (error as Error)?.message || "Could not load broker payments" : null}
          onRetry={() => refetch()}
          sort={sort}
          onSort={toggleSort}
          onRowClick={(r) => navigate(`/crm/brokerage?view=${r.Id}`)}
          page={page}
          pageSize={pageSize}
          total={sorted.length}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          empty={records.length ? "No broker record matches." : "No brokerage recorded yet."}
          mobileCardRenderer={(r) => (
            <div
              onClick={() => navigate(`/crm/brokerage?view=${r.Id}`)}
              className="rounded-xl border border-border bg-card p-4 space-y-2.5 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-xs font-semibold text-primary">{r.BookingNo}</div>
                  <div className="font-medium text-sm text-foreground mt-0.5">{r.BrokerName}</div>
                </div>
                <BrokerageStatusPill r={r} />
              </div>
              <div className="text-xs text-muted-foreground">
                {r.ApplicantName ? personName(r.ApplicantName) : "—"}
                {r.BrokerFirm ? ` · ${r.BrokerFirm}` : ""}
              </div>
              <div className="flex items-center justify-between pt-2 border-t border-border text-xs tabular-nums">
                <span className="text-muted-foreground">Net payable</span>
                <span className="font-semibold text-foreground">{fmt(net(r))}</span>
              </div>
            </div>
          )}
        />
      </div>
    </div>
  );
};

export default CrmBrokerPayments;
