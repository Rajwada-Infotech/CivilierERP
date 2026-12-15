// CRM Unit Changes: a buyer moving from their booking's unit to another unit, in the same project or another one.
// One list; one page per request with the money first, its steps and the one next action. Raised from the booking →
// approved in Approval Setup ("CRM Unit Change") → on approval the old booking closes as Unit Changed, a new booking
// opens on the new unit for the same buyer, and every rupee received moves to it in full. Between companies the money
// waits for Finance's Fund Transfer approval. The server decides every rule.
import React, { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { useNavigate } from "react-router-dom";
import { usePageRights } from "@/hooks/usePageRights";
import { useUrlParam } from "@/hooks/useUrlParam";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { cn, naturalCompare } from "@/lib/utils";
import { ArrowLeft, ArrowRightLeft, Download, FileText, Home, Info, RefreshCw, RotateCcw, ShieldCheck, Wallet, XCircle } from "lucide-react";
import { ApprovalActions } from "@/components/ApprovalActions";
import { ApprovalTrailTimeline } from "@/components/ApprovalStatusChain";
import {
  CrmGrid, GridColumnChooser, GridDialog, GridFields, GridFormField, GridRelated, GridSearch, GridStatusPill, GridTabs, exportGrid, useGridPrefs,
  GRID_BTN, GRID_BTN_BRAND, GRID_CARD, GRID_INPUT, type GridCol,
} from "@/components/crm/CrmDataTable";
import type { CrmSort } from "@/hooks/useCrmListState";
import { fmtRupees } from "@/components/crm/FinancialStatusBar";
import { BAND_DOT, BAND_KEY, BandNext, MoneyBand, StepBar, asName, personName, type StepState } from "./payments/parts";
import { fmtShort } from "./payments/config";

const API = "/api/crm/bookings/unit-changes";
const TABS = ["Open", "Draft", "Pending", "MovingMoney", "Failed", "Completed", "Rejected", "Withdrawn", "All"];
const STATUS_TEXT: Record<string, string> = {
  Open: "Open", Draft: "Application in progress", Pending: "Awaiting approval", Approved: "Being carried out", MovingMoney: "Money on its way", Failed: "Stopped part-way",
  Completed: "Completed", Rejected: "Rejected", Withdrawn: "Withdrawn", All: "All",
};
const statusText = (s: string) => STATUS_TEXT[s] ?? s;
const fmt = (n: number | null | undefined) => (n != null ? fmtRupees(Number(n)) : "—");
const dt = (v: any) => (v ? new Date(v).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const addOnsOf = (r: any): any[] => { try { return JSON.parse(r.AddOnsJson || "[]"); } catch { return []; } };
const received = (r: any) => Number(r.ClearedAtRequest || 0) + Number(r.AvailableCreditAtRequest || 0);

async function putJson(url: string, body: any) {
  const res = await fetchWithAuth(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || "The server didn't accept this request. Please try again.");
  return d;
}

/** The request's steps: application, approval, new booking, money moved. */
function changeBar(r: any): { label: string; state: StepState }[] {
  const dropped = r.Status === "Rejected" || r.Status === "Withdrawn";
  const approved = ["Approved", "MovingMoney", "Failed", "Completed"].includes(r.Status);
  const draft = r.Status === "Draft";
  return [
    { label: "Application", state: draft ? "active" : "done" },
    { label: "Approval", state: approved ? "done" : dropped ? "stopped" : draft ? "off" : "active" },
    { label: "New booking", state: r.TargetBookingId ? "done" : r.Status === "Failed" ? "stopped" : approved ? "active" : "off" },
    { label: "Money moved", state: r.Status === "Completed" ? "done" : r.Status === "Failed" && r.TargetBookingId ? "stopped" : r.TargetBookingId ? "active" : "off" },
  ];
}

const COLS: GridCol<any>[] = [
  { id: "customer", label: "Customer", sortKey: "customer", locked: true, csv: (r) => `${asName(r.CustomerName)}${r.RequestNo ? ` (${r.RequestNo})` : ""}`, cell: (r) => (
    <span className="block py-1.5 min-w-0">
      <span className="block font-semibold capitalize truncate max-w-[16rem]" title={r.CustomerName}>{asName(r.CustomerName)}</span>
      <span className="block text-xs text-muted-foreground tabular-nums">{r.RequestNo}</span>
    </span>
  ) },
  { id: "from", label: "From", sortKey: "from", csv: (r) => [r.SourceBookingNo, r.SourceProjectName, r.SourceUnitName].filter(Boolean).join(" · "), cell: (r) => <span className="block py-1.5"><span className="block tabular-nums">{r.SourceBookingNo || "—"}</span><span className="block text-xs text-muted-foreground truncate max-w-[14rem]">{[r.SourceProjectName, r.SourceUnitName].filter(Boolean).join(" · ")}</span></span> },
  { id: "to", label: "To", sortKey: "to", csv: (r) => [r.TargetBookingNo || "New booking on approval", r.TargetProjectName, r.TargetUnitName].filter(Boolean).join(" · "), cell: (r) => <span className="block py-1.5"><span className="block tabular-nums">{r.TargetBookingNo || "New booking on approval"}</span><span className="block text-xs text-muted-foreground truncate max-w-[14rem]">{[r.TargetProjectName, r.TargetUnitName].filter(Boolean).join(" · ")}</span></span> },
  { id: "progress", label: "Progress", cell: (r) => <span className="block min-w-[15rem] py-1.5"><StepBar steps={changeBar(r)} /></span> },
  { id: "status", label: "Status", sortKey: "status", csv: (r) => statusText(r.Status), cell: (r) => <GridStatusPill status={r.Status} label={statusText(r.Status)} /> },
  { id: "received", label: "Received", sortKey: "received", align: "right", csv: (r) => (r.ClearedAtRequest == null ? "" : received(r)), cell: (r) => <span className="tabular-nums">{r.ClearedAtRequest == null ? "—" : fmt(received(r))}</span> },
  { id: "estimate", label: "New price", sortKey: "estimate", align: "right", csv: (r) => r.TargetEstimateAtRequest ?? "", cell: (r) => <span className="tabular-nums">{fmt(r.TargetEstimateAtRequest)}</span> },
  { id: "raised", label: "Raised", sortKey: "raised", csv: (r) => dt(r.CreatedAt), cell: (r) => <span className="tabular-nums">{dt(r.CreatedAt)}</span> },
];

// ── One request ────────────────────────────────────────────────────────────────────────────────────────────────────
function UnitChangeRecord({ id, canEdit, onBack, onWithdraw }: { id: number; canEdit: boolean; onBack: () => void; onWithdraw: (r: any) => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [retrying, setRetrying] = useState(false);
  const { data: r, isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["crm-unit-change", id], staleTime: 15_000, retry: false,
    queryFn: async () => { const res = await fetchWithAuth(`${API}/${id}`); const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(d.error); return d; },
  });
  if (isLoading) return <div className={cn(GRID_CARD, "py-16 text-center text-sm text-muted-foreground")}>Loading…</div>;
  if (isError || !r) return <div className={cn(GRID_CARD, "py-16 text-center text-sm text-destructive")}>{translateError((error as Error)?.message) || "Couldn't load this unit change."}</div>;

  const refreshAll = () => { refetch(); ["crm-unit-changes", "crm-bookings"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); };
  const retry = async () => {
    setRetrying(true);
    try { await putJson(`${API}/${r.Id}/retry`, {}); toast.success("Unit change resumed — the money transfer is running again"); }
    catch (e: any) { toast.error(translateError(e.message)); }
    finally { setRetrying(false); refreshAll(); }
  };
  const go = (key: string) => () => document.getElementById(`uc-${key}`)?.scrollIntoView({ block: "start" });
  const addOns = addOnsOf(r);

  let next = ""; let action: { label: string; run: () => void } | null = null; let finished = false;
  if (r.Status === "Draft") { next = `Started: the buyer's application ${r.TargetApplicationNo || ""} for ${r.TargetUnitName} is being filled in. Agree the rate and set the payment plan, parking and extra charges there, then submit it for approval. The rate starts at the unit's current rate and can be changed.`; action = r.TargetApplicationId ? { label: "Continue in Application", run: () => navigate(`/crm/applications?edit=${r.TargetApplicationId}&step=1`) } : null; }
  else if (r.Status === "Pending") { next = `Waiting for approval (Approval Inbox). ${r.TargetUnitName} is held for it; the booking carries on as it is until then.`; action = { label: "Go to Approval", run: go("approval") }; }
  else if (r.Status === "MovingMoney") { next = r.FundTransferDocNo ? `New booking ${r.TargetBookingNo} is open. ${fmt(r.MoneyStillToMove)} moves to it once Finance approves Fund Transfer ${r.FundTransferDocNo}.` : `New booking ${r.TargetBookingNo} is open, and ${fmt(r.MoneyStillToMove)} is still held without an active Fund Transfer${r.Note ? ` (${r.Note})` : ""}. Retry to raise a new transfer.`; action = !r.FundTransferDocNo && r.canApprove ? { label: retrying ? "Retrying…" : "Retry", run: retry } : r.TargetBookingId ? { label: "Open New Booking", run: () => navigate(`/crm/bookings?view=${r.TargetBookingId}`) } : null; }
  else if (r.Status === "Failed") { next = `Approved, but it stopped part-way: ${r.Note || "see the details"}. Fix the cause, then Retry${r.TargetBookingId ? "" : ", or Withdraw it (nothing has changed yet)"}.`; action = r.canApprove ? { label: retrying ? "Retrying…" : "Retry", run: retry } : null; }
  else if (r.Status === "Completed") { next = `Done: booking ${r.SourceBookingNo} is closed and the sale carries on in ${r.TargetBookingNo}, with ${fmt(r.CreditCarriedAmount)} moved to it.`; action = r.TargetBookingId ? { label: "Open New Booking", run: () => navigate(`/crm/bookings?view=${r.TargetBookingId}`) } : null; finished = true; }
  else if (r.Status === "Rejected" || r.Status === "Withdrawn") { next = `${statusText(r.Status)}${r.Note ? `: ${r.Note}` : ""}. The booking carries on as it was; a new request can be raised.`; finished = true; }

  return (
    <div className="space-y-4">
      <MoneyBand eyebrow={`Unit change · ${r.RequestNo}`} title={<span className="capitalize">{asName(r.CustomerName)}</span>}
        status={<span className="inline-flex items-center h-5 px-2 rounded-full border border-border text-[0.6875rem] font-semibold text-foreground">{statusText(r.Status)}</span>}
        sub={`${[r.SourceProjectName, r.SourceUnitName].filter(Boolean).join(" · ")} → ${[r.TargetProjectName, r.TargetUnitName].filter(Boolean).join(" · ")}`}
        actions={<>
          <button type="button" onClick={onBack} className={BAND_KEY}><ArrowLeft size={13} /> All Unit Changes</button>
          {r.SourceBookingId && <button type="button" onClick={() => navigate(`/crm/bookings?view=${r.SourceBookingId}`)} className={BAND_KEY}><Home size={13} /> Old Booking</button>}
          {r.TargetBookingId && <button type="button" onClick={() => navigate(`/crm/bookings?view=${r.TargetBookingId}`)} className={BAND_KEY}><Home size={13} /> New Booking</button>}
          {r.TargetApplicationId && <button type="button" onClick={() => navigate(r.Status === "Draft" ? `/crm/applications?edit=${r.TargetApplicationId}&step=1` : `/crm/applications?id=${r.TargetApplicationId}`)} className={BAND_KEY}><FileText size={13} /> Application</button>}
          {canEdit && (r.Status === "Draft" || r.Status === "Pending" || (r.Status === "Failed" && !r.TargetBookingId)) && <button type="button" onClick={() => onWithdraw(r)} className={cn(BAND_KEY, "!text-destructive")}><XCircle size={13} /> Withdraw</button>}
          {r.canApprove && ["Failed", "MovingMoney"].includes(r.Status) && <button type="button" onClick={retry} disabled={retrying} className={BAND_KEY}><RotateCcw size={13} /> Retry</button>}
          <button type="button" onClick={() => refetch()} disabled={isFetching} className={cn(BAND_KEY, "w-9 !px-0")} title="Refresh" aria-label="Refresh"><RefreshCw size={13} className={isFetching ? "animate-spin" : ""} /></button>
        </>}
        lead={r.ClearedAtRequest == null ? "—" : fmtShort(received(r))} leadNote="Received (moves in full)"
        bar={<StepBar steps={changeBar(r)} onDark />}
        figures={[
          { label: "Old price", value: fmtShort(Number(r.SourceGrandTotalAtRequest || 0)), exact: fmt(r.SourceGrandTotalAtRequest), note: "incl. GST" },
          { label: "New price", dot: BAND_DOT.collected, value: fmtShort(Number(r.TargetEstimateAtRequest || 0)), exact: fmt(r.TargetEstimateAtRequest), note: `${Number(r.RatePerSqFt || 0).toLocaleString("en-IN")}/sq ft · incl. GST` },
          { label: "Moved", dot: BAND_DOT.finance, value: fmtShort(Number(r.CreditCarriedAmount || 0)), exact: fmt(r.CreditCarriedAmount), note: Number(r.MoneyStillToMove) > 0.009 ? `${fmt(r.MoneyStillToMove)} to move` : "" },
          { label: "With Finance", value: fmtShort(Number(r.PendingFinanceAtRequest || 0)), exact: fmt(r.PendingFinanceAtRequest), note: "follows when verified" },
        ]}
        footer={<BandNext text={next} finished={finished} action={action} />} />

      <div id="uc-approval" className="scroll-mt-4">
        <GridRelated icon={ShieldCheck} title="Approval history">
          <div className="px-4 py-3 space-y-3 text-xs">
            {r.Status === "Pending" && <div className="flex flex-wrap items-center gap-2"><ApprovalActions status={r.Status} recordId={r.Id} endpoint={API} module="crm-unit-change" onSuccess={refreshAll} /></div>}
            <ApprovalTrailTimeline table="CrmPropertyChangeRequest" recordId={r.Id} refreshKey={`${r.Status}|${r.UpdatedAt}`}
              empty={<span className="text-muted-foreground">{r.Status === "Pending" ? "Waiting in the Approval Inbox. No level has acted yet." : "No approval steps recorded."}</span>} />
          </div>
        </GridRelated>
      </div>

      <GridRelated icon={Wallet} title="Money">
        <GridFields fields={[
          { label: "Settled on milestones", value: <span className="tabular-nums">{fmt(r.ClearedAtRequest)}</span> },
          { label: "On account", value: <span className="tabular-nums">{fmt(r.AvailableCreditAtRequest)}</span> },
          { label: "With Finance", value: <span className="tabular-nums">{fmt(r.PendingFinanceAtRequest)} <span className="text-muted-foreground">· moves when Finance verifies it</span></span> },
          { label: "Receipts not sent to Finance", value: <span className="tabular-nums">{fmt(r.PendingCrmReceiptAtRequest)} <span className="text-muted-foreground">· move to the new booking</span></span> },
          { label: "Moved to the new booking", value: <span className="tabular-nums font-semibold">{fmt(r.CreditCarriedAmount)}</span> },
          { label: "Still to move", value: <span className="tabular-nums">{fmt(r.MoneyStillToMove)}{r.FundTransferDocNo ? <span className="text-muted-foreground"> · Fund Transfer {r.FundTransferDocNo}</span> : null}</span> },
        ]} />
      </GridRelated>

      <GridRelated icon={ArrowRightLeft} title="Parking and extra charges">
        {addOns.length === 0 ? <p className="px-4 py-4 text-xs text-muted-foreground">No parking or extra charges.</p> : (
          <GridFields fields={addOns.map((a: any) => ({
            label: `${a.kind === "Parking" ? "Parking" : "Extra charge"} · ${a.label}`,
            value: <span className="tabular-nums">{fmt(a.amount)} before GST · {a.change === "kept" ? "kept from the old booking" : a.change === "added" ? "added on the application" : "dropped: stays with the old booking"}</span>,
          }))} />
        )}
      </GridRelated>

      <GridRelated icon={FileText} title="Invoices of the old booking">
        {(r.creditNotes ?? []).length > 0 ? (
          <GridFields fields={(r.creditNotes as any[]).map((n) => ({
            label: `Invoice ${n.AgainstRef}`,
            value: <span className="tabular-nums">{fmt(n.TotalAmount)} · {n.Status === "TimeBarred" ? `past the credit note deadline (${dt(n.DeadlineDate)})` : `credit note ${n.DocNo}`}</span>,
          }))} />
        ) : (r.pendingInvoices ?? []).length > 0 ? (
          <GridFields fields={(r.pendingInvoices as any[]).map((i) => ({
            label: `Invoice ${i.invoiceNo}`,
            value: <span className="tabular-nums">{fmt(i.amount)} · {i.timeBarred ? `past the credit note deadline (${i.deadline})` : "credit note on approval"}</span>,
          }))} />
        ) : <p className="px-4 py-4 text-xs text-muted-foreground">No invoices issued on the old booking.</p>}
      </GridRelated>

      <GridRelated icon={FileText} title="Details">
        <GridFields fields={[
          { label: "Reason", value: r.Reason || "—", wide: true },
          ...(r.Note ? [{ label: r.Status === "Failed" ? "Stopped at" : "Note", value: <span className="whitespace-pre-line">{r.Note}</span>, wide: true }] : []),
          { label: "Old booking", value: <span className="tabular-nums">{r.SourceBookingNo || "—"}</span> },
          { label: "New booking", value: <span className="tabular-nums">{r.TargetBookingNo || "Opens on approval"}</span> },
          { label: "New unit", value: [r.TargetProjectName, r.TargetUnitName].filter(Boolean).join(" · ") || "—" },
          { label: "Payment plan", value: r.PaymentPlanName || "—" },
          { label: "Raised by", value: r.CreatedByName ? `${r.CreatedByName} · ${dt(r.CreatedAt)}` : dt(r.CreatedAt) },
          { label: "Approved by", value: r.ApprovedByName ? `${r.ApprovedByName} · ${dt(r.ApprovedAt)}` : "—" },
        ]} />
      </GridRelated>

      <section className={cn(GRID_CARD, "px-4 py-3 text-xs text-muted-foreground flex gap-2")}>
        <Info size={14} className="shrink-0 mt-0.5 text-primary" />
        <p>No charge is taken on a unit change: every rupee received moves to the new booking. If the new unit costs less, the extra stays on account there as the buyer's credit.</p>
      </section>
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export default function CrmUnitChanges() {
  const rights = usePageRights("crm-bookings");
  const qc = useQueryClient();
  const [idParam, setIdParam] = useUrlParam("id");
  const openId = idParam ? Number(idParam) : null;
  const [status, setStatus] = useState("Open");
  const [searchInput, setSearchInput] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [withdrawing, setWithdrawing] = useState<any | null>(null);
  const [withdrawReason, setWithdrawReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [sort, setSort] = useState<CrmSort>({ key: "raised", dir: "desc" });
  const toggleSort = (k: string) => {
    setPage(1);
    setSort((s) => (s.key === k ? { key: k, dir: s.dir === "asc" ? "desc" : "asc" } : { key: k, dir: "asc" }));
  };
  const search = searchInput.trim();
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: ["crm-unit-changes", status, search, page, pageSize, sort.key, sort.dir], enabled: openId == null, staleTime: 20_000,
    queryFn: async () => {
      const q = new URLSearchParams({ status, page: String(page), pageSize: String(pageSize), sortKey: sort.key, sortDir: sort.dir });
      if (search) q.set("search", search);
      const res = await fetchWithAuth(`${API}?${q}`); const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(d.error); return d;
    },
  });
  const [prefs, setPrefs] = useGridPrefs("crm-unit-changes-cols", COLS);
  const sortedRows = useMemo(() => {
    const list = [...(data?.rows ?? [])];
    const dir = sort.dir === "asc" ? 1 : -1;
    const val = (r: any): string | number => {
      switch (sort.key) {
        case "customer": return asName(r.CustomerName);
        case "from": return r.SourceBookingNo || "";
        case "to": return r.TargetBookingNo || r.TargetUnitName || "";
        case "status": return statusText(r.Status);
        case "received": return Number(r.ClearedAtRequest ?? -1);
        case "estimate": return Number(r.TargetEstimateAtRequest ?? -1);
        case "raised": return r.CreatedAt || "";
        default: return r.Id;
      }
    };
    list.sort((a, b) => {
      const va = val(a); const vb = val(b);
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * dir;
      return naturalCompare(String(va), String(vb)) * dir;
    });
    return list;
  }, [data?.rows, sort]);
  const renderMobileCard = (r: any) => (
    <article className="rounded-lg border border-border bg-card p-3.5 text-sm shadow-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground tabular-nums">{r.RequestNo}</p>
          <p className="font-semibold text-foreground truncate">{personName(r.CustomerName)}</p>
        </div>
        <GridStatusPill status={r.Status} label={statusText(r.Status)} />
      </div>
      <div className="mt-2.5 grid grid-cols-2 gap-2 text-xs">
        <div>
          <span className="block text-[0.625rem] uppercase tracking-wider text-muted-foreground">From</span>
          <span className="font-medium tabular-nums">{r.SourceBookingNo || "—"}</span>
          <span className="block text-muted-foreground truncate">{[r.SourceProjectName, r.SourceUnitName].filter(Boolean).join(" · ")}</span>
        </div>
        <div>
          <span className="block text-[0.625rem] uppercase tracking-wider text-muted-foreground">To</span>
          <span className="font-medium tabular-nums">{r.TargetBookingNo || "Pending approval"}</span>
          <span className="block text-muted-foreground truncate">{[r.TargetProjectName, r.TargetUnitName].filter(Boolean).join(" · ")}</span>
        </div>
      </div>
      <div className="mt-2.5 pt-2 border-t border-border/70 flex items-center justify-between text-xs text-muted-foreground tabular-nums">
        <span>Received: {r.ClearedAtRequest == null ? "—" : fmt(received(r))}</span>
        <span>New price: {fmt(r.TargetEstimateAtRequest)}</span>
      </div>
    </article>
  );
  const counts: Record<string, number> = data?.counts ?? {};
  const openCount = (counts.Draft ?? 0) + (counts.Pending ?? 0) + (counts.Approved ?? 0) + (counts.MovingMoney ?? 0) + (counts.Failed ?? 0);
  const allCount = Object.values(counts).reduce((n, v) => n + Number(v), 0);
  const tabs = TABS.map((k) => ({ key: k, label: statusText(k), count: data ? (k === "Open" ? openCount : k === "All" ? allCount : counts[k] ?? 0) : null }));
  const doWithdraw = async () => {
    setBusy(true);
    try { await putJson(`${API}/${withdrawing.Id}/withdraw`, { reason: withdrawReason.trim() }); setWithdrawing(null); ["crm-unit-changes", "crm-unit-change", "crm-bookings"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); }
    catch (e: any) { toast.error(translateError(e.message)); }
    finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <Breadcrumbs items={openId ? ["Dashboard", "CRM", "Unit Changes", "Record"] : ["Dashboard", "CRM", "Unit Changes"]} />
      {openId != null ? (
        <UnitChangeRecord key={openId} id={openId} canEdit={rights.canEdit} onBack={() => setIdParam("")} onWithdraw={(r) => { setWithdrawing(r); setWithdrawReason(""); }} />
      ) : (
        <>
          <MoneyBand eyebrow="CRM · Buyers & Bookings" title="Unit Changes"
            sub="Start from the booking, then complete the buyer's application for the new unit: agree its rate, payment plan, parking and extra charges. Approval opens the new booking; received money follows the linked change. No separate unit-change fee is charged."
            actions={<button type="button" onClick={() => refetch()} disabled={isFetching} className={cn(BAND_KEY, "w-9 !px-0")} title="Refresh" aria-label="Refresh"><RefreshCw size={13} className={isFetching ? "animate-spin" : ""} /></button>}
            lead={String(openCount)} leadNote="Open"
            bar={<StepBar steps={[{ label: "Awaiting approval", state: counts.Pending ? "active" : "off" }, { label: "Money on its way", state: counts.MovingMoney ? "active" : "off" }, { label: "Completed", state: counts.Completed ? "done" : "off" }]} onDark />}
            figures={[
              { label: "Awaiting approval", dot: BAND_DOT.finance, value: String(counts.Pending ?? 0), note: "" },
              { label: "Money on its way", value: String(counts.MovingMoney ?? 0), note: "" },
              { label: "Stopped part-way", dot: BAND_DOT.overdue, value: String(counts.Failed ?? 0), note: "", alert: (counts.Failed ?? 0) > 0 },
              { label: "Completed", dot: BAND_DOT.collected, value: String(counts.Completed ?? 0), note: "" },
            ]} />
          <div className={cn(GRID_CARD, "rounded-xl overflow-hidden")}>
            <GridTabs label="Status" tabs={tabs} active={status} onChange={(k) => { setStatus(k); setPage(1); }} />
            <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-border">
              <GridSearch value={searchInput} onChange={(v) => { setSearchInput(v); setPage(1); }} placeholder="Search customer, booking, unit, request no." />
              <div className="ml-auto flex items-center gap-2">
                <GridColumnChooser cols={COLS} prefs={prefs} onChange={setPrefs} />
                {rights.canExport && (
                  <button type="button" onClick={() => exportGrid(sortedRows, COLS.filter((c) => c.locked || !prefs.hidden.includes(c.id)), "unit-changes")} disabled={!sortedRows.length} className={GRID_BTN} title="Export to Excel">
                    <Download size={13} /> <span className="hidden md:inline">Export</span>
                  </button>
                )}
              </div>
            </div>
            <CrmGrid cols={COLS} prefs={prefs} onPrefs={setPrefs} rows={sortedRows} rowKey={(r) => r.Id} noRowNumbers mobileCardRenderer={renderMobileCard}
              loading={isLoading} fetching={isFetching} error={error ? translateError((error as Error).message) : null} onRetry={() => refetch()}
              sort={sort} onSort={toggleSort} onRowClick={(r) => setIdParam(String(r.Id))}
              empty={search ? "No unit change matches this search." : "No unit changes here."}
              page={page} pageSize={pageSize} total={data?.total ?? 0} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
          </div>
        </>
      )}

      {withdrawing && (
        <GridDialog onClose={() => setWithdrawing(null)} icon={XCircle} width="max-w-xl" title="Withdraw Unit Change" description={`${withdrawing.RequestNo} · ${personName(withdrawing.CustomerName)}`}
          footer={<><button type="button" onClick={() => setWithdrawing(null)} className={GRID_BTN}>Keep It</button><button type="button" onClick={doWithdraw} disabled={busy || !withdrawReason.trim()} className={cn(GRID_BTN_BRAND, "!bg-destructive !border-destructive")}>{busy ? "Withdrawing…" : "Withdraw Request"}</button></>}>
          <p className="mb-3 text-sm text-muted-foreground">The request stays on record as Withdrawn. The new unit's hold is released and the booking carries on as it was.</p>
          <GridFormField label="Why it is withdrawn" required wide>
            <textarea value={withdrawReason} onChange={(e) => setWithdrawReason(e.target.value)} rows={3} autoFocus className={cn(GRID_INPUT, "h-auto py-2 resize-none")} />
          </GridFormField>
        </GridDialog>
      )}
    </div>
  );
}
