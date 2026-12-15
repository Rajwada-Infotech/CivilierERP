import React, { useMemo, useState } from "react";
import { sumMoney } from "@/lib/crmPriceQuote";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  ArrowRightLeft,
  Calendar,
  Download,
  ExternalLink,
  ListChecks,
  Loader2,
  RefreshCw,
  X,
} from "lucide-react";
import { CrmCompanyProjectBlockFilter, type CrmCompanyProjectBlockValue } from "@/components/crm/CrmCompanyProjectBlockFilter";
import { DateInput } from "@/components/ui/date-input";
import { ApplicantNames } from "@/components/crm/ApplicantNames";
import { useSearchAsYouType } from "@/hooks/useSearchAsYouType";
import type { CrmSort } from "@/hooks/useCrmListState";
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
import { BAND_DOT, CollectionBar, MoneyBand, personName } from "./payments/parts";
import { daysLate } from "./payments/config";
import { fmtRupees } from "@/components/crm/FinancialStatusBar";
import { cn } from "@/lib/utils";

const API = "/api/crm/payments";

type DepositStatus = "Unapplied" | "PartiallyApplied" | "Applied" | "Bounced";

interface Deposit {
  Id: number;
  ReceiptNo: string | null;
  BookingId: number;
  Amount: number;
  AppliedAmount: number;
  AvailableBalance: number;
  Status: DepositStatus;
  ReceivedDate: string;
  PaymentMode: string | null;
  TransactionRef: string | null;
  Notes: string | null;
  CreatedAt: string;
  DepositBankId: number | null;
  DepositBankName: string | null;
  SourceReceivedPaymentId: number | null;
  BookingNo: string;
  ProjectId: number | null;
  ProjectName: string | null;
  UnitNo: string | null;
  GrandTotal: number | null;
  ApplicantName: string;
  Mobile: string | null;
  CreatedByName: string | null;
}

interface Summary {
  TotalCount: number;
  TotalReceived: number;
  TotalAvailable: number;
  TotalApplied: number;
  UnappliedCount: number;
  PartialCount: number;
  AppliedCount: number;
  UnappliedBalance: number;
  PartialBalance: number;
  BouncedCount?: number;
}

interface Milestone {
  Id: number;
  MilestoneNo: number;
  MilestoneName: string;
  AmountDue: number;
  AmountPaid: number;
  Status: string;
  DueDate: string | null;
  VirtuallyCovered?: boolean;
  DemandStatus?: string;
}

interface BookingDetail {
  booking: {
    BookingNo: string;
    ApplicantName: string;
    ProjectName: string;
    UnitNo: string;
    GrandTotal: number;
    OnAccountTotalReceived?: number;
    OnAccountAvailable?: number;
  };
  milestones: Milestone[];
  summary: {
    totalDue: number;
    totalPaid: number;
    balance: number;
    overdue: number;
    waivedDue?: number;
    waivedCount?: number;
  };
}

interface Filters {
  search: string;
  status: string;
  mode: string;
  dateFrom: string;
  dateTo: string;
}

const EMPTY: Filters = { search: "", status: "", mode: "", dateFrom: "", dateTo: "" };
const MODES = ["Cash", "Cheque", "NEFT", "RTGS", "UPI", "IMPS", "Online"];
const STATUS_TABS: { value: string; label: string }[] = [
  { value: "", label: "All" },
  { value: "Unapplied", label: "Unapplied" },
  { value: "PartiallyApplied", label: "Partly applied" },
  { value: "Applied", label: "Applied" },
  { value: "Bounced", label: "Bounced" },
];
const UNAVAILABLE = ["Bounced", "Held", "Void", "Cancelled", "Refunded"];

const fmt = (v?: number | null) => (v == null ? "—" : fmtRupees(Number(v)));
const fd = (d?: string | null) =>
  d ? new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";

function DepositPill({ s }: { s: DepositStatus }) {
  if (s === "Bounced") return <GridStatusPill status="Cancelled" label="Bounced" />;
  if (s === "Applied") return <GridStatusPill status="Approved" label="Applied" />;
  if (s === "PartiallyApplied") return <GridStatusPill status="Sent" label="Partly applied" />;
  return <GridStatusPill status="Pending" label="Unapplied" />;
}

function MilestonePill({ m }: { m: Milestone }) {
  const overdue = daysLate(m) > 0 && m.Status !== "Paid" && m.Status !== "Waived";
  if (m.Status === "Paid") return <GridStatusPill status="Approved" label="Paid" />;
  if (m.Status === "Waived") return <GridStatusPill status="Draft" label="Waived" />;
  if (m.VirtuallyCovered) return <GridStatusPill status="Approved" label="Covered on account" />;
  if (overdue) return <GridStatusPill status="Cancelled" label="Overdue" />;
  return <GridStatusPill status="Pending" label="Pending" />;
}

async function fetchBooking(bookingId: number): Promise<BookingDetail> {
  const r = await fetchWithAuth(`${API}/booking/${bookingId}`);
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new Error(data?.error || "Couldn't load the booking's milestones.");
  return data;
}

// ── Adjust dialog ─────────────────────────────────────────────────────────────

function AdjustDialog({ deposit, onClose, onDone }: { deposit: Deposit; onClose(): void; onDone(): void }) {
  const [selId, setSelId] = useState<number | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);

  const { data: bk, isLoading, isError, error } = useQuery<BookingDetail>({
    queryKey: ["bk-milestones", deposit.BookingId],
    queryFn: () => fetchBooking(deposit.BookingId),
    staleTime: 30_000,
  });

  const nextMilestone = useMemo(
    () =>
      [...(bk?.milestones || [])]
        .sort((a, b) => Number(a.MilestoneNo) - Number(b.MilestoneNo))
        .find((m) => m.Status !== "Paid" && m.Status !== "Waived"),
    [bk],
  );
  const outstanding = useMemo(
    () =>
      nextMilestone && Number(nextMilestone.AmountDue) - Number(nextMilestone.AmountPaid) > 0 && nextMilestone.DemandStatus !== "Pending"
        ? [nextMilestone]
        : [],
    [nextMilestone],
  );

  const bookingRequired = bk?.milestones?.length ? Number(bk.summary.totalDue || 0) : Number(bk?.booking?.GrandTotal) || 0;
  const bookingFunded = Number(bk?.summary?.totalPaid || 0) + Number(bk?.booking?.OnAccountAvailable || 0);
  const notFullyPaid = bookingRequired > 0 && bookingFunded + 0.005 < bookingRequired;
  const shortfall = Math.max(0, Math.round((bookingRequired - bookingFunded) * 100) / 100);
  const bounced = deposit.Status === "Bounced";

  const sel = outstanding.find((m) => m.Id === selId);
  const maxAmt = sel
    ? Math.max(0, Math.min(Number(deposit.AvailableBalance), Number(sel.AmountDue) - Number(sel.AmountPaid)))
    : Number(deposit.AvailableBalance);

  async function apply() {
    if (bounced) { toast.error("This deposit was bounced and cannot be applied"); return; }
    if (notFullyPaid) { toast.error(`${fmt(shortfall)} more must be received before adjustment`); return; }
    if (!outstanding.length) { toast.warning("The next milestone must be eligible and have its Demand raised before adjustment"); return; }
    if (selId == null) { toast.warning("Select a milestone first"); return; }
    if (!sel) { toast.error("The selected milestone is no longer eligible. Refresh and select the next outstanding milestone."); return; }
    const n = amt ? parseFloat(amt) : undefined;
    if (n !== undefined && (isNaN(n) || n <= 0)) { toast.warning("Enter a valid amount"); return; }
    if (n && n > maxAmt) { toast.error(`At most ${fmt(maxAmt)}`); return; }
    setBusy(true);
    try {
      const res = await fetchWithAuth(`${API}/on-account/${deposit.Id}/apply`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ MilestoneId: selId, ...(n ? { Amount: n } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(data.error || "Couldn't apply this payment to the milestone."); return; }
      toast.success(`${fmt(data.applied)} applied · ${fmt(data.remaining)} left`);
      onDone();
    } catch {
      toast.error("Can't reach the server. Check your internet connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl rounded-2xl border border-border bg-card p-6 gap-4 shadow-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg font-bold">
            <ArrowRightLeft size={16} className="text-primary" />
            Adjust {deposit.ReceiptNo || `deposit #${deposit.Id}`}
          </DialogTitle>
          <DialogDescription className="text-xs">
            <ApplicantNames name={personName(deposit.ApplicantName)} bookingId={deposit.BookingId} /> ·{" "}
            <span className="font-mono font-semibold">{deposit.BookingNo}</span>
            {deposit.ProjectName ? ` · ${deposit.ProjectName}` : ""}
            {deposit.UnitNo ? ` · ${deposit.UnitNo}` : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-3 rounded-xl border border-border bg-muted/25 divide-x divide-border">
          {[
            { label: "Deposited", val: deposit.Amount },
            { label: "Applied", val: deposit.AppliedAmount },
            { label: "Available", val: deposit.AvailableBalance },
          ].map(({ label, val }) => (
            <div key={label} className="px-3.5 py-2.5">
              <div className={GRID_LABEL}>{label}</div>
              <div className="mt-1 text-sm font-bold tabular-nums text-foreground">{fmt(val)}</div>
            </div>
          ))}
        </div>

        {notFullyPaid && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 space-y-2">
            <div className="flex items-center justify-between gap-3 text-xs">
              <span className="font-semibold text-foreground">Held on account — settles automatically once fully funded</span>
              <span className="text-muted-foreground tabular-nums shrink-0">{fmt(bookingFunded)} of {fmt(bookingRequired)}</span>
            </div>
            <div className="h-1.5 rounded-full bg-muted overflow-hidden">
              <div
                className="h-full bg-primary transition-all"
                style={{ width: `${bookingRequired > 0 ? Math.min(100, (bookingFunded / bookingRequired) * 100) : 0}%` }}
              />
            </div>
            <p className="text-[0.6875rem] text-muted-foreground tabular-nums">
              {fmt(shortfall)} more in valid payments funds the remaining dues; eligible milestones then settle in order. Manual apply is only a fallback.
            </p>
          </div>
        )}

        {bounced && (
          <p className="rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-2.5 text-xs text-destructive">
            This deposit bounced — it cannot be applied.
          </p>
        )}

        {!notFullyPaid && !bounced && nextMilestone?.DemandStatus === "Pending" && (
          <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200">
            Raise the Demand for <span className="font-semibold">{nextMilestone.MilestoneName}</span> before applying on-account money.
          </p>
        )}

        <div>
          <div className={cn(GRID_LABEL, "mb-1.5")}>Milestone to apply against (manual fallback)</div>
          {isError ? (
            <p className="rounded-xl border border-border py-5 text-center text-sm text-destructive">{(error as Error)?.message}</p>
          ) : isLoading ? (
            <p className="rounded-xl border border-border py-5 text-center text-sm text-muted-foreground">Loading…</p>
          ) : outstanding.length === 0 ? (
            <p className="rounded-xl border border-border py-5 text-center text-sm text-muted-foreground">
              {nextMilestone ? "The next milestone isn't open to adjustment yet." : "No outstanding milestones on this booking."}
            </p>
          ) : (
            <div className="max-h-52 overflow-y-auto rounded-xl border border-border divide-y divide-border">
              {outstanding.map((m) => {
                const due = Number(m.AmountDue) - Number(m.AmountPaid);
                const on = selId === m.Id;
                return (
                  <button
                    key={m.Id}
                    type="button"
                    disabled={notFullyPaid || bounced}
                    onClick={() => {
                      setSelId(m.Id);
                      setAmt(String(Math.min(deposit.AvailableBalance, due)));
                    }}
                    className={cn(
                      "w-full text-left px-3.5 py-2.5 flex items-center gap-3 transition-colors disabled:opacity-50 disabled:cursor-not-allowed",
                      on ? "bg-primary/10" : "hover:bg-primary/5",
                    )}
                  >
                    <span className="font-mono text-xs tabular-nums text-muted-foreground w-6">#{m.MilestoneNo}</span>
                    <div className="flex-1 min-w-0">
                      <div className="text-sm font-medium truncate text-foreground">{m.MilestoneName}</div>
                      <div className="mt-0.5 text-[0.6875rem] text-muted-foreground tabular-nums">
                        {m.DueDate ? `Due ${fd(m.DueDate)}` : "No due date"}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="text-sm font-semibold tabular-nums text-foreground">{fmt(due)}</div>
                      <div className="text-[0.6875rem] text-muted-foreground tabular-nums">of {fmt(m.AmountDue)}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {selId !== null && !notFullyPaid && !bounced && (
          <div>
            <label className={cn("block mb-1", GRID_LABEL)}>
              Amount to apply <span className="normal-case tracking-normal font-normal">(blank = {fmt(maxAmt)})</span>
            </label>
            <input
              type="number"
              value={amt}
              onChange={(e) => setAmt(e.target.value)}
              min={0}
              max={maxAmt}
              step={0.01}
              className={cn(GRID_INPUT, "tabular-nums")}
            />
          </div>
        )}

        <DialogFooter className="gap-2">
          <button type="button" onClick={onClose} className={GRID_BTN}>Cancel</button>
          {notFullyPaid ? (
            <span className={cn(GRID_BTN, "opacity-60 cursor-not-allowed")} title={`${fmt(shortfall)} more on account settles this by itself`}>
              Settles once fully funded
            </span>
          ) : (
            <button
              type="button"
              onClick={apply}
              disabled={selId == null || !sel || busy || bounced || outstanding.length === 0}
              className={GRID_BTN_BRAND}
              title="The booking is fully funded and should settle by itself — this is a manual fallback"
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <ArrowRightLeft size={13} />}
              {busy ? "Applying…" : "Apply manually"}
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ── Deposit schedule detail dialog ────────────────────────────────────────────

function DepositScheduleDialog({
  deposit,
  canAdjust,
  onAdjust,
  onOpenBooking,
  onClose,
}: {
  deposit: Deposit;
  canAdjust: boolean;
  onAdjust(): void;
  onOpenBooking(): void;
  onClose(): void;
}) {
  const { data: bk, isLoading, isError, error } = useQuery<BookingDetail>({
    queryKey: ["bk-milestones", deposit.BookingId],
    queryFn: () => fetchBooking(deposit.BookingId),
    staleTime: 60_000,
  });

  const meta = [
    fd(deposit.ReceivedDate),
    deposit.PaymentMode,
    deposit.TransactionRef && `Ref ${deposit.TransactionRef}`,
    deposit.DepositBankName,
    deposit.CreatedByName && `By ${deposit.CreatedByName}`,
  ].filter(Boolean).join(" · ");

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[88vh] overflow-y-auto rounded-2xl border border-border bg-card p-0 shadow-2xl">
        <DialogHeader className="px-6 py-4 border-b border-border bg-card sticky top-0 z-10">
          <div className="flex flex-wrap items-start justify-between gap-3 pr-6">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold text-primary bg-primary/10 px-2 py-0.5 rounded-md">
                  {deposit.ReceiptNo || `Deposit #${deposit.Id}`}
                </span>
                <DepositPill s={deposit.Status} />
              </div>
              <DialogTitle className="mt-1.5 text-lg font-bold tracking-tight text-foreground">
                {personName(deposit.ApplicantName)}
              </DialogTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                {deposit.BookingNo}
                {deposit.ProjectName ? ` · ${deposit.ProjectName}` : ""}
                {deposit.UnitNo ? ` · ${deposit.UnitNo}` : ""}
              </p>
            </div>
            <button type="button" onClick={onOpenBooking} className={cn(GRID_BTN, "h-8 text-xs")}>
              <ExternalLink size={12} /> Open booking
            </button>
          </div>
        </DialogHeader>

        <div className="p-6 space-y-5">
          <div className="grid grid-cols-3 rounded-xl border border-border bg-muted/25 divide-x divide-border">
            <div className="px-4 py-3">
              <div className={GRID_LABEL}>Deposited</div>
              <div className={cn("mt-1 text-base font-bold tabular-nums", deposit.Status === "Bounced" ? "text-destructive line-through" : "text-foreground")}>
                {fmt(deposit.Amount)}
              </div>
            </div>
            <div className="px-4 py-3">
              <div className={GRID_LABEL}>Applied</div>
              <div className="mt-1 text-base font-bold tabular-nums text-foreground">{deposit.AppliedAmount > 0 ? fmt(deposit.AppliedAmount) : "—"}</div>
            </div>
            <div className="px-4 py-3">
              <div className={GRID_LABEL}>Available Balance</div>
              <div className="mt-1 text-base font-bold tabular-nums text-foreground">{deposit.AvailableBalance > 0 ? fmt(deposit.AvailableBalance) : "—"}</div>
            </div>
          </div>

          {(meta || deposit.Notes) && (
            <div className="rounded-xl border border-border bg-muted/15 px-4 py-2.5 text-xs text-muted-foreground tabular-nums">
              {meta}
              {deposit.Notes ? <span className="italic"> · &ldquo;{deposit.Notes}&rdquo;</span> : null}
            </div>
          )}

          <div className="rounded-xl border border-border overflow-hidden">
            <div className="px-4 py-2.5 border-b border-border bg-muted/30 flex items-center justify-between">
              <span className={GRID_LABEL}>Payment schedule — {deposit.BookingNo}</span>
              {bk?.summary && (
                <span className="text-xs font-medium tabular-nums text-muted-foreground">
                  {fmt(bk.summary.totalPaid)} of {fmt(bk.summary.totalDue)} paid
                </span>
              )}
            </div>
            {isError ? (
              <p className="p-4 text-xs text-destructive">{(error as Error)?.message}</p>
            ) : isLoading ? (
              <div className="p-6 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 size={14} className="animate-spin" /> Loading schedule…
              </div>
            ) : !bk?.milestones?.length ? (
              <p className="p-4 text-xs text-muted-foreground">No milestones generated for this booking yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/20 text-left text-muted-foreground">
                      <th className="px-3 py-2 font-medium w-10">#</th>
                      <th className="px-3 py-2 font-medium">Milestone</th>
                      <th className="px-3 py-2 font-medium">Due Date</th>
                      <th className="px-3 py-2 font-medium text-right">Paid / Due</th>
                      <th className="px-3 py-2 font-medium text-right">Balance</th>
                      <th className="px-3 py-2 font-medium">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {bk.milestones.map((m) => {
                      const bal = Number(m.AmountDue) - Number(m.AmountPaid);
                      return (
                        <tr key={m.Id} className="hover:bg-primary/[0.03]">
                          <td className="px-3 py-2 font-mono tabular-nums text-muted-foreground">{m.MilestoneNo}</td>
                          <td className="px-3 py-2 font-medium text-foreground">{m.MilestoneName}</td>
                          <td className="px-3 py-2 tabular-nums text-muted-foreground">{fd(m.DueDate)}</td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {fmt(m.AmountPaid)} <span className="text-muted-foreground">of {fmt(m.AmountDue)}</span>
                          </td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums">{bal > 0 ? fmt(bal) : "—"}</td>
                          <td className="px-3 py-2"><MilestonePill m={m} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        <div className="px-6 py-4 border-t border-border bg-card sticky bottom-0 flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} className={GRID_BTN}>Close</button>
          {canAdjust && (
            <button type="button" onClick={onAdjust} className={GRID_BTN_BRAND}>
              <ArrowRightLeft size={13} /> Adjust to Milestone
            </button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

// ── Page ──────────────────────────────────────────────────────────────────────

export default function CrmOnAccount() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { canEdit } = usePageRights("crm-payments");

  const [searchInput, setSearchInput] = useState("");
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [cpb, setCpb] = useState<CrmCompanyProjectBlockValue>({ companyId: "", projectId: "", blockId: "" });
  const [sort, setSort] = useState<CrmSort>({ key: "ReceivedDate", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [detailDeposit, setDetailDeposit] = useState<Deposit | null>(null);
  const [adjusting, setAdjusting] = useState<Deposit | null>(null);

  const patch = (p: Partial<Filters>) => { setFilters((f) => ({ ...f, ...p })); setPage(1); };
  useSearchAsYouType(searchInput, (v) => patch({ search: v }));
  const hasFilters = Boolean(
    filters.search || filters.status || filters.mode || filters.dateFrom || filters.dateTo || cpb.companyId || cpb.projectId || cpb.blockId,
  );
  const clearAll = () => {
    setSearchInput("");
    setFilters(EMPTY);
    setCpb({ companyId: "", projectId: "", blockId: "" });
    setPage(1);
  };

  const query = useMemo(() => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...filters, companyId: cpb.companyId, projectId: cpb.projectId, blockId: cpb.blockId })) {
      if (v) q.set(k, v);
    }
    return q;
  }, [filters, cpb]);

  const { data, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["crm-on-account", query.toString(), page, pageSize],
    queryFn: async () => {
      const q = new URLSearchParams(query);
      q.set("page", String(page));
      q.set("pageSize", String(pageSize));
      const r = await fetchWithAuth(`${API}/on-account?${q}`);
      const body = await r.json().catch(() => null);
      if (!r.ok) throw new Error(body?.error || "Couldn't load deposits");
      return body as { deposits: Deposit[]; total: number };
    },
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });

  const summaryQuery = useMemo(() => {
    const q = new URLSearchParams(query);
    q.delete("status");
    return q.toString();
  }, [query]);

  const { data: summary, refetch: refetchSummary } = useQuery({
    queryKey: ["crm-on-account-summary", summaryQuery],
    queryFn: async () => {
      const r = await fetchWithAuth(`${API}/on-account/summary?${summaryQuery}`);
      const body = await r.json().catch(() => null);
      if (!r.ok) throw new Error(body?.error || "Couldn't load the totals");
      return body as Summary;
    },
    placeholderData: (prev) => prev,
    staleTime: 30_000,
  });

  const deposits = useMemo(() => {
    const list = [...(data?.deposits || [])];
    const dir = sort.dir === "asc" ? 1 : -1;
    return list.sort((a, b) => {
      switch (sort.key) {
        case "ReceiptNo":
          return String(a.ReceiptNo || "").localeCompare(String(b.ReceiptNo || "")) * dir;
        case "ApplicantName":
          return String(a.ApplicantName || "").localeCompare(String(b.ApplicantName || "")) * dir;
        case "Amount":
          return (Number(a.Amount) - Number(b.Amount)) * dir;
        case "AppliedAmount":
          return (Number(a.AppliedAmount) - Number(b.AppliedAmount)) * dir;
        case "AvailableBalance":
          return (Number(a.AvailableBalance) - Number(b.AvailableBalance)) * dir;
        case "ReceivedDate":
        default:
          return String(a.ReceivedDate || "").localeCompare(String(b.ReceivedDate || "")) * dir;
      }
    });
  }, [data?.deposits, sort]);

  const total = data?.total || 0;
  const pageCR = deposits.reduce((s, d) => s + (UNAVAILABLE.includes(d.Status) ? 0 : Number(d.Amount)), 0);
  const pageDR = sumMoney(deposits, (d) => (UNAVAILABLE.includes(d.Status) ? 0 : d.AppliedAmount));
  const pageBAL = sumMoney(deposits, (d) => d.AvailableBalance);
  const util = summary && summary.TotalReceived > 0 ? Math.round((summary.TotalApplied / summary.TotalReceived) * 100) : 0;

  function onAdjustDone() {
    setAdjusting(null);
    setDetailDeposit(null);
    for (const k of ["crm-on-account", "crm-on-account-summary", "bk-milestones", "crm-booking-on-account", "crm-booking-detail"]) {
      qc.invalidateQueries({ queryKey: [k], exact: false });
    }
  }

  const tabCount = (v: string) =>
    (v === ""
      ? summary?.TotalCount
      : v === "Unapplied"
        ? summary?.UnappliedCount
        : v === "PartiallyApplied"
          ? summary?.PartialCount
          : v === "Bounced"
            ? summary?.BouncedCount
            : summary?.AppliedCount) ?? 0;

  const toggleSort = (key: string) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const canAdjustDeposit = (d: Deposit) => Boolean(canEdit && d.Status !== "Applied" && d.Status !== "Bounced" && d.AvailableBalance > 0);

  const columns: GridCol<Deposit>[] = useMemo(
    () => [
      {
        id: "receipt",
        label: "Receipt",
        sortKey: "ReceiptNo",
        csv: (d) => d.ReceiptNo || `Deposit #${d.Id}`,
        cell: (d) => (
          <div>
            <div className="font-mono text-xs font-semibold tabular-nums text-foreground">
              {d.ReceiptNo || <span className="italic font-normal text-muted-foreground">Pending</span>}
            </div>
            <div className="mt-0.5 text-[0.6875rem] text-muted-foreground tabular-nums">
              {[fd(d.ReceivedDate), d.PaymentMode].filter(Boolean).join(" · ")}
            </div>
            {d.TransactionRef && (
              <div className="text-[0.6875rem] text-muted-foreground tabular-nums truncate max-w-[160px]">{d.TransactionRef}</div>
            )}
          </div>
        ),
      },
      {
        id: "customer",
        label: "Customer · Booking",
        sortKey: "ApplicantName",
        csv: (d) => `${personName(d.ApplicantName)} (${d.BookingNo})`,
        cell: (d) => (
          <div>
            <div className="font-medium text-foreground">
              <ApplicantNames name={personName(d.ApplicantName)} bookingId={d.BookingId} />
            </div>
            <div className="mt-0.5 text-[0.6875rem] text-muted-foreground">
              <span className="font-mono">{d.BookingNo}</span>
              {d.ProjectName ? ` · ${d.ProjectName}` : ""}
              {d.UnitNo ? ` · ${d.UnitNo}` : ""}
            </div>
          </div>
        ),
      },
      {
        id: "status",
        label: "Status",
        csv: (d) => d.Status,
        cell: (d) => <DepositPill s={d.Status} />,
      },
      {
        id: "deposited",
        label: "Deposited",
        align: "right",
        sortKey: "Amount",
        csv: (d) => String(d.Amount ?? 0),
        cell: (d) => (
          <span className={cn("font-semibold tabular-nums", d.Status === "Bounced" ? "text-destructive line-through" : "text-foreground")}>
            {fmt(d.Amount)}
          </span>
        ),
      },
      {
        id: "applied",
        label: "Applied",
        align: "right",
        sortKey: "AppliedAmount",
        csv: (d) => String(d.AppliedAmount ?? 0),
        cell: (d) => (
          <span className="tabular-nums text-muted-foreground">
            {d.AppliedAmount > 0 ? fmt(d.AppliedAmount) : "—"}
          </span>
        ),
      },
      {
        id: "balance",
        label: "Balance",
        align: "right",
        sortKey: "AvailableBalance",
        csv: (d) => String(d.AvailableBalance ?? 0),
        cell: (d) => (
          <span className="font-semibold tabular-nums text-foreground">
            {d.AvailableBalance > 0 ? fmt(d.AvailableBalance) : "—"}
          </span>
        ),
      },
      {
        id: "actions",
        label: "",
        locked: true,
        align: "right",
        cell: (d) => (
          <div className="inline-flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
            {canAdjustDeposit(d) && (
              <button type="button" onClick={() => setAdjusting(d)} className={cn(GRID_BTN, "h-7 px-2.5 text-xs")}>
                Adjust
              </button>
            )}
            <CrmRowMenu
              items={[
                {
                  label: "View schedule",
                  icon: ListChecks,
                  onClick: () => setDetailDeposit(d),
                },
                ...(canAdjustDeposit(d)
                  ? [{ label: "Adjust to milestone", icon: ArrowRightLeft, onClick: () => setAdjusting(d) }]
                  : []),
                {
                  label: "Open booking",
                  icon: ExternalLink,
                  onClick: () => navigate(`/crm/bookings?view=${d.BookingId}`),
                },
              ]}
            />
          </div>
        ),
      },
    ],
    [canEdit, navigate],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-on-account", columns);

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
      <Breadcrumbs items={[{ label: "CRM" }, { label: "On Account" }]} />

      <MoneyBand
        eyebrow="CRM · Finance"
        title="On Account"
        sub="Customers' advance deposits: every rupee received, applied to milestones, and still available, across the bookings."
        actions={
          <button
            type="button"
            onClick={() => {
              refetch();
              refetchSummary();
            }}
            disabled={isFetching}
            className={GRID_BTN}
            aria-label="Refresh on-account deposits"
          >
            <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
            Refresh
          </button>
        }
        lead={summary ? `${util}%` : "—"}
        leadNote={
          summary
            ? `${fmt(summary.TotalAvailable)} available across ${(summary.UnappliedCount ?? 0) + (summary.PartialCount ?? 0)} open deposits`
            : "Loading deposit summary…"
        }
        bar={
          <CollectionBar
            onDark
            due={summary?.TotalReceived || 0}
            collected={summary?.TotalApplied || 0}
            finance={summary?.TotalAvailable || 0}
            recorded={0}
          />
        }
        figures={[
          {
            label: "Received",
            value: summary ? fmt(summary.TotalReceived) : "…",
            note: `${summary?.TotalCount ?? 0} deposits${summary?.BouncedCount ? ` · ${summary.BouncedCount} bounced` : ""}`,
            dot: BAND_DOT.recorded,
          },
          {
            label: "Applied",
            value: summary ? fmt(summary.TotalApplied) : "…",
            note: `${summary?.AppliedCount ?? 0} fully applied`,
            dot: BAND_DOT.collected,
          },
          {
            label: "Available",
            value: summary ? fmt(summary.TotalAvailable) : "…",
            note: `${(summary?.UnappliedCount ?? 0) + (summary?.PartialCount ?? 0)} open · ${fmt(summary?.UnappliedBalance ?? 0)} unapplied`,
            dot: BAND_DOT.held,
          },
          {
            label: "Partly applied left",
            value: summary ? fmt(summary.PartialBalance) : "…",
            note: `${summary?.PartialCount ?? 0} partly applied`,
            dot: BAND_DOT.finance,
          },
        ]}
      />

      <div className={GRID_CARD}>
        <GridTabs
          label="Deposit status"
          active={filters.status}
          onChange={(k) => patch({ status: k })}
          tabs={STATUS_TABS.map((t) => ({
            key: t.value,
            label: t.label,
            count: summary ? tabCount(t.value) : null,
          }))}
        />

        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-2.5">
          <GridSearch
            value={searchInput}
            onChange={setSearchInput}
            placeholder="Search customer, booking, receipt, project, unit…"
          />
          <select
            value={filters.mode}
            onChange={(e) => patch({ mode: e.target.value })}
            aria-label="Payment mode"
            className={cn(GRID_INPUT, "w-32")}
          >
            <option value="">All modes</option>
            {MODES.map((m) => (
              <option key={m} value={m}>{m}</option>
            ))}
          </select>
          <CrmCompanyProjectBlockFilter value={cpb} onChange={(v) => { setCpb(v); setPage(1); }} />
          <div className="flex items-center gap-1.5">
            <Calendar size={13} className="text-muted-foreground hidden sm:inline" />
            <div className="w-36">
              <DateInput
                value={filters.dateFrom}
                onChange={(e) => patch({ dateFrom: e.target.value })}
                aria-label="Received from"
                placeholder="Received from"
                className={cn(GRID_INPUT, "tabular-nums")}
              />
            </div>
            <span className="text-xs text-muted-foreground">–</span>
            <div className="w-36">
              <DateInput
                value={filters.dateTo}
                onChange={(e) => patch({ dateTo: e.target.value })}
                aria-label="Received to"
                placeholder="Received to"
                className={cn(GRID_INPUT, "tabular-nums")}
              />
            </div>
          </div>
          {hasFilters && (
            <button type="button" onClick={clearAll} className={GRID_BTN}>
              <X size={12} /> Clear
            </button>
          )}
          <div className="ml-auto flex items-center gap-2">
            <GridColumnChooser cols={columns} prefs={prefs} onChange={setPrefs} />
            <button
              type="button"
              onClick={() => exportGrid(deposits, columns, "crm-on-account.csv")}
              disabled={!deposits.length}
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
          rows={deposits}
          rowKey={(d) => d.Id}
          loading={isLoading && !data}
          fetching={isFetching}
          error={isError ? (error as Error)?.message || "Couldn't load deposits" : null}
          onRetry={() => refetch()}
          sort={sort}
          onSort={toggleSort}
          onRowClick={(d) => setDetailDeposit(d)}
          activeKey={detailDeposit?.Id ?? null}
          page={page}
          pageSize={pageSize}
          total={total}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          empty={hasFilters ? "No deposit matches these filters." : "No on-account deposits yet."}
          mobileCardRenderer={(d) => (
            <div
              onClick={() => setDetailDeposit(d)}
              className="rounded-xl border border-border bg-card p-4 space-y-2.5 hover:border-primary/40 transition-colors cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-xs font-semibold text-primary">
                    {d.ReceiptNo || `Deposit #${d.Id}`}
                  </div>
                  <div className="font-medium text-sm text-foreground mt-0.5">{personName(d.ApplicantName)}</div>
                </div>
                <DepositPill s={d.Status} />
              </div>
              <div className="text-xs text-muted-foreground">
                {d.BookingNo}
                {d.ProjectName ? ` · ${d.ProjectName}` : ""}
                {d.UnitNo ? ` · ${d.UnitNo}` : ""}
              </div>
              <div className="grid grid-cols-3 gap-2 pt-2 border-t border-border text-xs tabular-nums">
                <div>
                  <div className="text-[0.6875rem] text-muted-foreground">Deposited</div>
                  <div className={cn("font-semibold", d.Status === "Bounced" && "text-destructive line-through")}>{fmt(d.Amount)}</div>
                </div>
                <div>
                  <div className="text-[0.6875rem] text-muted-foreground">Applied</div>
                  <div className="font-medium">{d.AppliedAmount > 0 ? fmt(d.AppliedAmount) : "—"}</div>
                </div>
                <div>
                  <div className="text-[0.6875rem] text-muted-foreground">Balance</div>
                  <div className="font-semibold text-foreground">{d.AvailableBalance > 0 ? fmt(d.AvailableBalance) : "—"}</div>
                </div>
              </div>
            </div>
          )}
        />

        {deposits.length > 0 && (
          <div className="px-4 py-2.5 border-t border-border bg-muted/20 flex flex-wrap items-center justify-between gap-3 text-xs tabular-nums">
            <span className="text-muted-foreground font-medium">
              This page · {deposits.length} deposit{deposits.length === 1 ? "" : "s"}
            </span>
            <div className="flex flex-wrap items-center gap-4">
              <span>Deposited <strong className="text-foreground">{fmt(pageCR)}</strong></span>
              <span>Applied <strong className="text-foreground">{pageDR > 0 ? fmt(pageDR) : "—"}</strong></span>
              <span>Balance <strong className="text-foreground">{pageBAL > 0 ? fmt(pageBAL) : "—"}</strong></span>
            </div>
          </div>
        )}
      </div>

      {detailDeposit && (
        <DepositScheduleDialog
          deposit={detailDeposit}
          canAdjust={canAdjustDeposit(detailDeposit)}
          onAdjust={() => setAdjusting(detailDeposit)}
          onOpenBooking={() => navigate(`/crm/bookings?view=${detailDeposit.BookingId}`)}
          onClose={() => setDetailDeposit(null)}
        />
      )}

      {adjusting && (
        <AdjustDialog
          deposit={adjusting}
          onClose={() => setAdjusting(null)}
          onDone={onAdjustDone}
        />
      )}
    </div>
  );
}
