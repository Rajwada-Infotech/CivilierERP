import React, { useState } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, Check, X } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { useAuth } from "@/contexts/AuthContext";
import { useCanApprove } from "@/hooks/useCanApprove";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshSa, useAddressFilters } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { StatusBadge } from "@/components/StatusBadge";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { LEAD_CLOSED_STATUSES } from "@/components/sa/leadStages";
import { inputCls, Labelled, leadBtn, send } from "@/components/sa/LeadActions";
import { ago, budgetText, daysAgo, dueIn, dueText, FigureButton, fmtDay, InterestTag, leadPath, Pager, plural, StageCell, SummaryBand } from "@/components/sa/saCells";

// Team leads asking to move leads to another team: which leads, and what it does to both teams' load.

const API = "/api/sa/lead-transfers";
const PAGE = 10;
const FIRST = 5;

interface TransferRequest {
  Id: number; Status: string; RequestNotes?: string; AdminNotes?: string; CreatedAt: string; ResolvedAt?: string; ResolvedByName?: string;
  FromTeamLeadName?: string; ToTeamLeadName?: string; TotalLeads: number; TransferredLeads: number;
  CanMove?: number; LeavingFrom?: number; JoiningTo?: number; FromOpen?: number; ToOpen?: number;
}
interface Item {
  Id: number; LeadId: number; Transferred: boolean; LeadUid?: string; CustomerName?: string; Mobile?: string; LeadStatus: string; Classification?: string;
  BudgetMin?: number; BudgetMax?: number; BhkPreference?: string; PropertyType?: string; CurrentSalesperson?: string; NextFollowupDate?: string; VisitDate?: string;
}
async function load<T>(url: string, fallback: string): Promise<T> {
  const res = await fetchWithAuth(url);
  if (!res.ok) throw await failure(res, fallback);
  return res.json();
}

const nextOf = (i: Item) => {
  if (LEAD_CLOSED_STATUSES.includes(i.LeadStatus)) return null;
  const n = dueIn(i.VisitDate);
  if (n !== null) return { text: n < 0 ? `Visit ${dueText(i.VisitDate)}` : `Visit ${n === 0 ? "today" : n === 1 ? "tomorrow" : fmtDay(i.VisitDate)}`, late: n < 0 };
  if (!i.NextFollowupDate) return { text: "No next call set", late: false };
  const d = dueIn(i.NextFollowupDate)!;
  return { text: d < 0 ? `Call ${dueText(i.NextFollowupDate)}` : `Call ${d === 0 ? "today" : d === 1 ? "tomorrow" : fmtDay(i.NextFollowupDate)}`, late: d < 0 };
};

const Load: React.FC<{ name?: string; now: number; after: number }> = ({ name, now, after }) => (
  <p className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">
    <span className="font-medium text-foreground">{name}'s team</span><br />
    <span className="tabular-nums">{plural(now, "open lead")} now, <span className="font-semibold text-foreground">{after}</span> after</span>
  </p>
);

const RequestCard: React.FC<{ r: TransferRequest; canApprove: boolean; onDecide: (approve: boolean) => void }> = ({ r, canApprove, onDecide }) => {
  const { canDoAction } = useAuth();
  const [all, setAll] = useState(false);
  const { data: items, error } = useQuery({ queryKey: ["sa-lead-transfers", "items", r.Id], queryFn: () => load<Item[]>(`${API}/${r.Id}/items`, "Couldn't load the leads."), staleTime: 30_000 });
  const waiting = r.Status === "Pending";
  const movable = r.CanMove ?? 0;
  return (
    <section className="rounded-xl border border-border bg-card overflow-hidden">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <h2 className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-foreground">{r.FromTeamLeadName} <ArrowRight size={14} className="text-muted-foreground" aria-label="to" /> {r.ToTeamLeadName}</h2>
          <p className="text-xs text-muted-foreground">
            {plural(r.TotalLeads, "lead")} · Asked {ago(r.CreatedAt)}
            {!waiting && r.ResolvedAt && ` · ${r.Status === "Approved" ? `${r.TransferredLeads} moved` : "Rejected"} ${fmtDay(r.ResolvedAt)}${r.ResolvedByName ? ` by ${r.ResolvedByName}` : ""}`}
          </p>
        </div>
        <StatusBadge status={r.Status} />
      </header>
      <div className="space-y-3 p-4">
        {r.RequestNotes && <p className="text-sm text-foreground break-words"><span className="text-muted-foreground">Reason: </span>{r.RequestNotes}</p>}
        {r.AdminNotes && <p className="text-sm text-foreground break-words"><span className="text-muted-foreground">Note: </span>{r.AdminNotes}</p>}
        {waiting && (
          <div className="grid gap-2 sm:grid-cols-2">
            <Load name={r.FromTeamLeadName} now={r.FromOpen ?? 0} after={(r.FromOpen ?? 0) - (r.LeavingFrom ?? 0)} />
            <Load name={r.ToTeamLeadName} now={r.ToOpen ?? 0} after={(r.ToOpen ?? 0) + (r.JoiningTo ?? 0)} />
          </div>
        )}
        {error && !items ? <p className="text-sm text-red-600">{(error as Error).message}</p> : !items ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <div className="rounded-lg border border-border">
            <ul className="divide-y divide-border">
              {(all ? items : items.slice(0, FIRST)).map((i) => {
                const next = nextOf(i);
                const name = i.CustomerName || i.LeadUid;
                return (
                  <li key={i.Id} className="grid gap-x-4 gap-y-0.5 px-3 py-2.5 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-x-2">{canDoAction("sa-leads", "view") ? <Link to={leadPath(i.LeadId)} className="text-sm font-medium text-foreground hover:text-primary hover:underline">{name}</Link> : <span className="text-sm font-medium text-foreground">{name}</span>}{InterestTag(i.Classification)}</p>
                      <p className="text-xs text-muted-foreground">{[i.BhkPreference || i.PropertyType, budgetText({ ...i })].filter(Boolean).join(" · ") || "Budget not known"}</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 sm:block">{StageCell(i.LeadStatus)}<p className="text-xs text-muted-foreground">{i.CurrentSalesperson ? `With ${i.CurrentSalesperson}` : "No salesperson"}</p></div>
                    <p className={`text-xs sm:text-right ${next?.late ? "font-medium text-red-600" : "text-foreground"}`}>
                      {r.Status === "Approved" ? (i.Transferred ? "Moved" : "Not moved") : next?.text ?? (waiting ? "Will not move" : "")}
                    </p>
                  </li>
                );
              })}
            </ul>
            {items.length > FIRST && <button type="button" onClick={() => setAll(!all)} className="w-full border-t border-border px-3 py-2 text-left text-xs text-primary hover:underline">{all ? "Show fewer" : `Show all ${items.length} leads`}</button>}
          </div>
        )}
        {waiting && canApprove && (
          <div className="flex flex-col sm:flex-row gap-2">
            <button type="button" onClick={() => onDecide(true)} className="inline-flex items-center justify-center gap-1.5 min-h-10 px-4 rounded-lg text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 text-white"><Check size={15} /> Approve and move {plural(movable, "lead")}</button>
            <button type="button" onClick={() => onDecide(false)} className={`${leadBtn} justify-center min-h-10 px-4 !text-sm`}><X size={15} /> Reject</button>
          </div>
        )}
        {waiting && !canApprove && <p className="text-xs text-muted-foreground">Waiting for approval.</p>}
      </div>
    </section>
  );
};

const VIEWS = [["Pending", "Waiting"], ["Approved", "Approved"], ["Rejected", "Rejected"], ["All", "All requests"]];

const SaLeadTransfers: React.FC = () => {
  usePageRights("sa-lead-transfers");
  const qc = useQueryClient();
  const { canDoAction } = useAuth();
  // Approval Setup decides who approves lead transfers (super admin always can) — the server says.
  const canApprove = useCanApprove("sa-lead-transfers") && canDoAction("sa-lead-transfers", "edit");
  const { get, change } = useAddressFilters();
  const status = VIEWS.some(([k]) => k === get("status")) ? get("status") : "Pending";
  const month = get("month") === "1" && (status === "Approved" || status === "Rejected");
  const page = Math.max(Number(get("page")) || 1, 1);
  const { data, error, isLoading, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["sa-lead-transfers", status, month, page],
    queryFn: () => load<{ rows: TransferRequest[]; total: number; figures: Record<string, number> & { Oldest?: string } }>(`${API}?status=${status}${month ? "&month=1" : ""}&page=${page}&pageSize=${PAGE}`, "Couldn't load the transfer requests."),
    staleTime: 30_000, placeholderData: keepPreviousData,
  });
  const [deciding, setDeciding] = useState<{ r: TransferRequest; approve: boolean } | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const show = (s: string, m = false) => change({ status: s === "Pending" ? "" : s, month: m ? "1" : "" });
  const decide = async () => {
    if (!deciding) return;
    const { r, approve } = deciding;
    setSaving(true);
    try {
      await send(`${API}/${r.Id}/${approve ? "approve" : "reject"}`, "POST", { AdminNotes: note.trim() || null }, "Couldn't save the decision.");
      toast.success(approve ? `Leads moved to ${r.ToTeamLeadName}` : "Request rejected");
      setDeciding(null);
      if (page > 1 && data?.rows.length === 1) change({ page: page > 2 ? String(page - 1) : "" });
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setSaving(false); }
  };
  const f = data?.figures;
  const rows = data?.rows ?? [];
  const oldest = f?.Oldest ? daysAgo(f.Oldest) : 0;

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Pipeline", "Transfers"]} title="Lead Transfers"
      action={<RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />}>
      {f && (
        <SummaryBand title={f.Pending ? `${plural(f.Pending, "request")} waiting, ${plural(f.PendingLeads, "lead")}` : "No requests waiting"}
          lines={[f.Pending > 0 && (oldest > 0 ? `Oldest has waited ${plural(oldest, "day")}` : "All came today")]}>
          <FigureButton value={f.Pending} label="Waiting" tone="text-amber-300" on={status === "Pending"} onClick={() => show("Pending")} />
          <FigureButton value={f.ApprovedMonth} label="Approved this month" on={status === "Approved" && month} onClick={() => show("Approved", true)} />
          <FigureButton value={f.RejectedMonth} label="Rejected this month" on={status === "Rejected" && month} onClick={() => show("Rejected", true)} />
        </SummaryBand>
      )}
      <div className="flex w-full sm:w-fit rounded-lg border border-border bg-card overflow-hidden">
        {VIEWS.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={status === k && !month} onClick={() => show(k)}
            className={`flex-1 min-h-9 px-3 text-xs font-medium border-r last:border-r-0 border-border whitespace-nowrap ${status === k && !month ? "bg-primary/10 text-primary" : "text-foreground hover:bg-muted"}`}>{label}</button>
        ))}
      </div>
      {error && !data ? <p className="rounded-xl border border-border bg-card p-6 text-sm text-red-600">{(error as Error).message}</p>
        : isLoading ? <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">Loading…</p>
        : !rows.length ? <p className="rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">{status === "Pending" ? "Nothing waiting for approval." : "No requests here."}</p>
        : <div className="space-y-4">{rows.map((r) => <RequestCard key={r.Id} r={r} canApprove={canApprove} onDecide={(approve) => { setNote(""); setDeciding({ r, approve }); }} />)}</div>}
      <Pager page={page} size={PAGE} total={data?.total ?? 0} onPage={(p) => change({ page: p > 1 ? String(p) : "" })} />

      {deciding && (
        <Dialog open onOpenChange={(o) => { if (!o) setDeciding(null); }}>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle className="font-heading text-base">{deciding.approve ? "Approve transfer" : "Reject transfer"}</DialogTitle></DialogHeader>
            <p className="text-sm text-foreground">
              {deciding.approve ? `${plural(deciding.r.CanMove ?? 0, "lead")} will move from ${deciding.r.FromTeamLeadName} to ${deciding.r.ToTeamLeadName}, who gives them to a salesperson.` : `The leads stay with ${deciding.r.FromTeamLeadName}.`}
            </p>
            <Labelled text="Note (optional)"><textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={1000} className={`${inputCls} resize-none`} /></Labelled>
            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              <button type="button" onClick={() => setDeciding(null)} className={leadBtn}>Cancel</button>
              <button type="button" onClick={decide} disabled={saving} className={`px-4 py-1.5 rounded-lg text-xs font-semibold text-white disabled:opacity-40 ${deciding.approve ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"}`}>{saving ? "Saving…" : deciding.approve ? "Approve and move" : "Reject"}</button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </SalesAutoShell>
  );
};

export default SaLeadTransfers;
