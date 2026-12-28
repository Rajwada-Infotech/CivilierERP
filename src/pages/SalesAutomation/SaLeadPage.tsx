import React, { useState } from "react";
import { useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRightLeft, CheckCircle2, ClipboardList, Mail, MapPin, MessageCircle, Pencil, Phone, RotateCcw, StickyNote, Users, XCircle } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { fmtIstDateTime } from "@/lib/istTime";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshLeadActivity } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { getStatusLabel, StatusBadge } from "@/components/StatusBadge";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { LeadActionButtons, leadBtn, LeadConfirm } from "@/components/sa/LeadActions";
import { LEAD_CLOSED_STATUSES, sourceLabel, stageLabel } from "@/components/sa/leadStages";
import { dueIn, dueText, fmtDay, moneyText, StageCell } from "@/components/sa/saCells";

interface HistoryRow {
  Kind: "activity" | "visit" | "task" | "given" | "change";
  Id: number; At: string; ByName?: string; ForName?: string; Title?: string; Outcome?: string; Status?: string; Detail?: string;
  DurationSeconds?: number; DueDate?: string; DueTime?: string; Field?: string; OldValue?: string; NewValue?: string;
}

async function get(url: string, fallback: string) {
  const res = await fetchWithAuth(url);
  if (!res.ok) throw await failure(res, fallback);
  return res.json();
}

const ACTIVITY_ICONS: Record<string, React.ElementType> = { Call: Phone, Meeting: Users, Email: Mail, WhatsApp: MessageCircle, SMS: MessageCircle, Note: StickyNote, SiteVisit: MapPin };
const KIND_ICONS: Record<HistoryRow["Kind"], React.ElementType> = { activity: MessageCircle, visit: MapPin, task: ClipboardList, given: ArrowRightLeft, change: Pencil };
const FIELD_LABELS: Record<string, string> = { Status: "Stage", Classification: "Interest", AssignedTeamLeadId: "Team Lead", AssignedSalespersonId: "Salesperson", CustomerRemarks: "What the customer said", BudgetMin: "Budget From", BudgetMax: "Budget To", BhkPreference: "BHK", PurchaseTimeline: "Buying When", SourceType: "How they came" };
const fieldLabel = (f = "") => FIELD_LABELS[f] ?? f.replace(/Id$/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
const fieldValue = (f: string | undefined, v: string | undefined) => {
  if (!v) return "—";
  if (f === "Status") return stageLabel(v);
  if (f === "Classification") return getStatusLabel(v);
  if (f === "SourceType") return sourceLabel(v);
  return f === "BudgetMin" || f === "BudgetMax" ? moneyText(v) : v;
};

const HistoryItem: React.FC<{ h: HistoryRow }> = ({ h }) => {
  const Icon = (h.Kind === "activity" && ACTIVITY_ICONS[h.Title ?? ""]) || KIND_ICONS[h.Kind];
  const title =
    h.Kind === "change" ? `${fieldLabel(h.Field)}: ${fieldValue(h.Field, h.OldValue)} → ${fieldValue(h.Field, h.NewValue)}`
    : h.Kind === "given" ? `Assigned to ${h.ForName || "—"}`
    : h.Kind === "visit" ? ["Site visit", h.Title].filter(Boolean).join(" · ")
    : h.Kind === "task" ? `Task · ${h.Title}`
    : h.Title === "SiteVisit" ? "Site visit" : h.Title;
  const minutes = h.DurationSeconds ? `${Math.floor(h.DurationSeconds / 60)}m ${h.DurationSeconds % 60}s` : "";
  // A logged call's summary starts with its outcome, which is already shown.
  const detail = h.Outcome && h.Detail?.startsWith(h.Outcome) ? h.Detail.slice(h.Outcome.length).replace(/^ — /, "") : h.Detail;
  return (
    <li className="px-4 py-3 flex gap-3">
      <span className="mt-0.5 h-7 w-7 shrink-0 rounded-full bg-muted text-muted-foreground flex items-center justify-center"><Icon size={13} /></span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <p className="text-sm font-medium text-foreground break-words min-w-0">{title}</p>
          <p className="text-xs text-muted-foreground whitespace-nowrap">{fmtIstDateTime(h.At)}</p>
        </div>
        {(h.Status || h.Outcome || minutes) && (
          <p className="text-xs text-foreground flex flex-wrap items-center gap-2">{h.Status && <StatusBadge status={h.Status} />}{[h.Outcome, minutes].filter(Boolean).join(" · ")}</p>
        )}
        {detail && <p className="text-sm text-muted-foreground whitespace-pre-line break-words">{detail}</p>}
        {h.DueDate && (
          <p className="text-xs text-amber-700">{h.Kind === "activity" ? `Next reminder: ${fmtDay(h.DueDate)}` : h.Kind === "visit" ? `${fmtDay(h.DueDate)}${h.DueTime ? `, ${h.DueTime.slice(0, 5)}` : ""}` : `Due ${fmtDay(h.DueDate)}`}</p>
        )}
        <p className="text-xs text-muted-foreground">{[h.ByName || "System", h.ForName && h.Kind !== "given" ? `Assigned to ${h.ForName}` : ""].filter(Boolean).join(" · ")}</p>
      </div>
    </li>
  );
};

const SaLeadPage: React.FC = () => {
  usePageRights("sa-leads");
  const leadId = Number(useParams().id);
  const { canDoAction } = useAuth();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<"Send to CRM" | "Mark as Lost" | "Reopen Lead" | null>(null);
  const leadQuery = useQuery({ queryKey: ["sa-lead", leadId], queryFn: () => get(`/api/sa/leads/${leadId}`, "Couldn't load the lead.") });
  const historyQuery = useQuery<HistoryRow[]>({ queryKey: ["sa-lead", leadId, "history"], queryFn: () => get(`/api/sa/leads/${leadId}/history`, "Couldn't load the lead.") });
  const l = leadQuery.data;
  const crumbs = ["Sales Automation", "Leads", l?.CustomerName || l?.LeadUid || "Lead"];

  if (!l) return (
    <SalesAutoShell breadcrumbs={crumbs} title="Lead">
      <p className={`text-sm ${leadQuery.error ? "text-red-500" : "text-muted-foreground"}`}>{leadQuery.error ? (leadQuery.error as Error).message : "Loading…"}</p>
    </SalesAutoShell>
  );

  const closed = LEAD_CLOSED_STATUSES.includes(l.Status);
  const canManage = l.CanManage && canDoAction("sa-leads", "edit");
  const moves: Record<NonNullable<typeof asking>, [string, unknown]> = {
    "Send to CRM": [`/api/sa/leads/${leadId}/convert`, {}],
    "Mark as Lost": [`/api/sa/leads/${leadId}`, { Status: "Lost" }],
    "Reopen Lead": [`/api/sa/leads/${leadId}`, { Status: "FollowUp" }],
  };
  const change = async (url: string, body: unknown) => {
    setBusy(true);
    try {
      const res = await fetchWithAuth(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't update the lead.");
      toast.success(data.message || "Lead updated");
      await refreshLeadActivity(qc, leadId);
    } catch (e) {
      toast.error(translateError((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const budget = [l.BudgetMin, l.BudgetMax].filter((v) => Number(v) > 0).map(moneyText).join(" – ");
  const overdue = (dueIn(l.NextFollowupDate) ?? 0) < 0;
  const facts: [string, React.ReactNode][] = [
    ["Mobile", [l.Mobile, l.AltMobile].filter(Boolean).join(", ") || "—"],
    ["Stage", StageCell(l.Status)],
    ["Interest", l.Classification ? <StatusBadge status={l.Classification} /> : "—"],
    ["Salesperson", l.SalespersonName || "Not assigned"],
    ["Team Lead", l.TeamLeadName || "—"],
    ["Budget", budget || "—"],
    ["Next follow-up", closed ? "—" : <span className={overdue ? "text-red-600" : ""}>{dueText(l.NextFollowupDate)}</span>],
    ["Came from", [l.ChannelPartnerName || l.CampaignName, l.PlatformName || sourceLabel(l.SourceType)].filter((v) => v && v !== "—").join(" · ") || "—"],
    ["Requirement", [l.BhkPreference, l.PropertyType, l.PreferredLocation].filter(Boolean).join(" · ") || "—"],
    ["Email", l.Email || "—"],
  ];
  const history = historyQuery.data ?? [];

  return (
    <SalesAutoShell breadcrumbs={crumbs} title={l.CustomerName || l.LeadUid} subtitle={l.LeadUid}
      action={<RefreshButton dataUpdatedAt={leadQuery.dataUpdatedAt} isFetching={leadQuery.isFetching || historyQuery.isFetching} onRefresh={() => { leadQuery.refetch(); historyQuery.refetch(); }} />}>
      <div className="rounded-xl border border-border bg-card p-4 space-y-4">
        <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
          <LeadActionButtons lead={l} closed={closed} />
          {canManage && Boolean(l.ReadyForCrm) && (
            <button type="button" disabled={busy} onClick={() => setAsking("Send to CRM")} className={`${leadBtn} disabled:opacity-40`}><CheckCircle2 size={13} /> Send to CRM</button>
          )}
          {canManage && !closed && (
            <button type="button" disabled={busy} onClick={() => setAsking("Mark as Lost")} className={`${leadBtn} text-red-600 disabled:opacity-40`}><XCircle size={13} /> Mark as Lost</button>
          )}
          {canManage && l.Status === "Lost" && (
            <button type="button" disabled={busy} onClick={() => setAsking("Reopen Lead")} className={`${leadBtn} disabled:opacity-40`}><RotateCcw size={13} /> Reopen Lead</button>
          )}
        </div>
        <dl className="grid grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3 text-sm">
          {facts.map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{k}</dt>
              <dd className="font-medium text-foreground break-words">{v}</dd>
            </div>
          ))}
        </dl>
        {l.CustomerRemarks && <p className="text-sm text-muted-foreground bg-muted/30 rounded-lg p-3 whitespace-pre-line break-words">{l.CustomerRemarks}</p>}
      </div>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold text-foreground">History <span className="tabular-nums font-normal text-muted-foreground">{history.length || ""}</span></h2>
        <div className="rounded-xl border border-border bg-card">
          {historyQuery.error ? <p className="p-4 text-sm text-red-500">{(historyQuery.error as Error).message}</p>
            : historyQuery.isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
            : history.length === 0 ? <p className="p-6 text-center text-sm text-muted-foreground">No activity logged yet</p>
            : <ul className="divide-y divide-border">{history.map((h) => <HistoryItem key={`${h.Kind}-${h.Id}`} h={h} />)}</ul>}
        </div>
      </section>

      {asking && <LeadConfirm title={asking} lead={l} onClose={() => setAsking(null)} onConfirm={() => change(...moves[asking])} />}
    </SalesAutoShell>
  );
};

export default SaLeadPage;
