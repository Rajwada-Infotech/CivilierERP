import React, { useMemo, useState } from "react";
import { fmtIstIso } from "@/lib/istTime";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { translateError } from "@/lib/translateError";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { Phone, MapPin, Clock, AlertTriangle, Search } from "lucide-react";
import { LEAD_CLASSIFICATIONS } from "@/components/sa/leadStages";
import { StatusBadge, getStatusClasses, getStatusLabel } from "@/components/StatusBadge";
import { Link } from "react-router-dom";
import { ScheduleVisitDialog } from "@/components/sa/LeadActions";
import { dueIn, dueText, fmtDay, leadPath } from "@/components/sa/saCells";
import { LeadInteractionForm } from "@/components/sa/LeadInteractionForm";
import { LeadMessageForm } from "@/components/sa/LeadMessageForm";
import { useLeadActivityHistory } from "@/hooks/useLeadActivities";

const ACTIVITIES_API = "/api/sa/lead-activities";
const LEADS_API = "/api/sa/leads";


const QUEUE_FILTERS = [
  { key: "all", label: "All" },
  { key: "overdue", label: "Overdue" },
  { key: "today", label: "Due today" },
  { key: "new", label: "Never contacted" },
  { key: "undated", label: "No date set" },
] as const;
type QueueFilter = (typeof QUEUE_FILTERS)[number]["key"];

// Due follow-ups, plus the open leads nobody has set a next one for, so none sits unseen.
async function fetchPendingFollowups(): Promise<any[]> {
  const res = await fetchWithAuth(`${ACTIVITIES_API}/pending-followups?all=1`);
  if (!res.ok) throw await failure(res, "Couldn't load pending followups.");
  return res.json().catch(() => []);
}
const SaFollowups: React.FC = () => {
  usePageRights("sa-followups");
  const qc = useQueryClient();
  const [selectedLeadId, setSelectedLeadId] = useState<number | null>(null);
  const [visitDialogOpen, setVisitDialogOpen] = useState(false);
  const { data: pending = [], isLoading: loadingPending, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["sa-pending-followups"], queryFn: fetchPendingFollowups, staleTime: 30_000,
  });

  const queue = useMemo(() => {
    const rows = (pending as any[]).map((p) => {
      const days = dueIn(p.NextFollowupDate);
      return { ...p, days, hasReminder: days !== null || !!p.LastActivityAt };
    });
    // Never-contacted first, then most overdue, then due today and those with no date.
    const rank = (r: any) => (r.hasReminder ? r.days ?? 0 : -100000);
    return rows.sort((a, b) => rank(a) - rank(b));
  }, [pending]);

  const [filter, setFilter] = useState<QueueFilter>("all");
  const [search, setSearch] = useState("");
  const matches: Record<QueueFilter, (r: any) => boolean> = {
    all: () => true,
    overdue: (r) => r.hasReminder && r.days !== null && r.days < 0,
    today: (r) => r.hasReminder && r.days === 0,
    new: (r) => !r.hasReminder,
    undated: (r) => r.hasReminder && r.days === null,
  };
  const q = search.trim().toLowerCase();
  const shownQueue = queue.filter((r) => matches[filter](r)
    && (!q || [r.CustomerName, r.Mobile, r.LeadUid].some((v) => String(v ?? "").toLowerCase().includes(q))));

  const selected = queue.find((q) => q.LeadId === selectedLeadId);

  const { data: history = [] } = useLeadActivityHistory(selectedLeadId);

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["sa-pending-followups"] });
    qc.invalidateQueries({ queryKey: ["sa-leads"] });
  };

  const handleSetInterest = async (classification: string) => {
    if (!selectedLeadId) return;
    try {
      const res = await fetchWithAuth(`${LEADS_API}/${selectedLeadId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ Classification: classification }),
      });
      if (!res.ok) throw new Error((await res.json()).error || "Couldn't update the interest.");
      toast.success(`Marked as ${getStatusLabel(classification)}`);
      invalidateAll();
    } catch (e: any) {
      toast.error(translateError(e.message));
    }
  };

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Engagement", "Follow-Up"]} title="Follow-Up"
      subtitle={`${queue.length} lead${queue.length === 1 ? "" : "s"} need a call — ${queue.filter(matches.overdue).length} overdue, ${queue.filter(matches.today).length} due today, ${queue.filter(matches.new).length} never contacted`}
      action={<RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />}>
      <div className="grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)] lg:h-[calc(100vh-200px)]">
        <div className={`flex flex-col gap-2 min-h-0 ${selected ? "hidden lg:flex" : ""}`}>
          <div className="flex flex-wrap gap-1">
            {QUEUE_FILTERS.map((f) => {
              const n = queue.filter(matches[f.key]).length;
              return (
                <button key={f.key} onClick={() => setFilter(f.key)}
                  className={`px-2.5 py-1 rounded-md text-xs border transition-colors ${filter === f.key ? "bg-primary/10 border-primary/30 text-primary font-medium" : "border-border text-muted-foreground hover:bg-muted"}`}>
                  {f.label} <span className="tabular-nums opacity-70">{n}</span>
                </button>
              );
            })}
          </div>
          <label className="flex items-center gap-1.5 rounded-md border border-border px-2 py-1.5 bg-background">
            <Search size={13} className="text-muted-foreground" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, mobile or lead ID"
              className="flex-1 bg-transparent text-xs outline-none" />
          </label>
          <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-1 max-h-[70vh] lg:max-h-none">
            {loadingPending ? (
              <div className="p-4 text-center text-muted-foreground text-sm">Loading…</div>
            ) : queue.length === 0 ? (
              <div className="p-6 text-center text-muted-foreground text-sm">No follow-ups due — you're all caught up.</div>
            ) : shownQueue.length === 0 ? (
              <div className="p-6 text-center text-muted-foreground text-sm">No leads match.</div>
            ) : shownQueue.map((r) => {
              const when = r.hasReminder ? dueText(r.NextFollowupDate) : "Never contacted";
              const tone = !r.hasReminder || (r.days ?? 0) < 0 ? "text-red-600" : r.days === 0 ? "text-amber-600" : "text-muted-foreground";
              return (
                <button key={r.LeadId} onClick={() => setSelectedLeadId(r.LeadId)}
                  className={`w-full text-left p-3 rounded-lg border transition-colors ${selectedLeadId === r.LeadId ? "border-primary bg-primary/5" : "border-border hover:bg-accent"}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground truncate">{r.CustomerName}</span>
                    {r.Classification && <StatusBadge status={r.Classification} />}
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">{r.LeadUid} · {r.Mobile}</div>
                  <div className={`text-xs flex items-center gap-1 mt-0.5 font-medium ${tone}`}>
                    {(!r.hasReminder || (r.days ?? 0) < 0) ? <AlertTriangle size={11} /> : <Clock size={11} />} {when}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="min-h-0 overflow-y-auto space-y-4">
          {!selected ? (
            <div className="hidden lg:flex h-full flex-col items-center justify-center gap-1 text-center text-muted-foreground text-sm rounded-xl border border-dashed border-border">
              <Phone size={18} className="opacity-50" />
              Pick a lead on the left to call, log the conversation and set the next reminder.
            </div>
          ) : (
            <>
              <button onClick={() => setSelectedLeadId(null)} className="lg:hidden inline-flex items-center gap-1 text-xs text-primary">
                ← Back to the list
              </button>
              <div className="rounded-lg border border-border p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-foreground"><Link to={leadPath(selected.LeadId)} className="hover:text-primary hover:underline">{selected.CustomerName}</Link></h2>
                    <p className="text-xs text-muted-foreground font-mono">{selected.LeadUid} · {selected.Mobile}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {selected.Classification && <StatusBadge status={selected.Classification} />}
                    <a href={`tel:${selected.Mobile}`}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-primary/10 text-primary hover:bg-primary/20 border border-primary/30 transition-colors">
                      <Phone size={12} /> Call
                    </a>
                    <button onClick={() => setVisitDialogOpen(true)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 border border-emerald-500/30 transition-colors">
                      <MapPin size={12} /> Schedule Visit
                    </button>
                  </div>
                </div>

                <div>
                  <label className="text-xs text-muted-foreground block mb-1.5">How interested are they?</label>
                  <div className="flex gap-1.5 flex-wrap">
                    {LEAD_CLASSIFICATIONS.map((c) => (
                      <button key={c} onClick={() => handleSetInterest(c)}
                        className={`text-xs px-2.5 py-1 rounded-full border font-medium transition-colors ${
                          selected.Classification === c ? getStatusClasses(c) + " border-transparent" : "border-border text-muted-foreground hover:bg-muted"
                        }`}>
                        {getStatusLabel(c)}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="rounded-lg border border-border p-4 space-y-3">
                <h3 className="text-sm font-semibold text-foreground">Log Follow-Up</h3>
                <LeadInteractionForm leadId={selectedLeadId} variant="compact" submitLabel="Log Follow-Up" />
              </div>

              <div className="rounded-lg border border-border p-4 space-y-3">
                <h3 className="text-sm font-semibold text-foreground">Send Message</h3>
                <LeadMessageForm leadId={selectedLeadId} mobile={selected.Mobile} email={selected.Email} />
              </div>

              <div className="rounded-lg border border-border overflow-hidden">
                <div className="px-4 py-2.5 bg-muted/30 border-b border-border">
                  <h3 className="text-sm font-semibold text-foreground">History ({history.length})</h3>
                </div>
                {history.length === 0 ? (
                  <div className="p-4 text-center text-muted-foreground text-sm">No follow-up activity logged yet</div>
                ) : (history as any[]).map((h) => (
                  <div key={h.Id} className="px-4 py-3 border-b border-border last:border-0">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-foreground">{h.ActivityType}</span>
                      <span className="text-xs text-muted-foreground">{h.CreatedAt ? fmtIstIso(h.CreatedAt) : "—"}</span>
                    </div>
                    {h.Summary && <p className="text-xs text-muted-foreground mt-1">{h.Summary}</p>}
                    {h.NextFollowupDate && <p className="text-xs text-amber-600 mt-0.5">Next reminder: {fmtDay(h.NextFollowupDate)}</p>}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {visitDialogOpen && selected && (
        <ScheduleVisitDialog lead={{ ...selected, Id: selected.LeadId }} onClose={() => setVisitDialogOpen(false)} onScheduled={() => setSelectedLeadId(null)} />
      )}
    </SalesAutoShell>
  );
};

export default SaFollowups;
