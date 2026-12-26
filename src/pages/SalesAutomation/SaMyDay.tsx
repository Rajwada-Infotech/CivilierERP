import React from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CalendarClock, CheckCircle2, ClipboardList, MapPin } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshLeadActivity } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { StatusBadge } from "@/components/StatusBadge";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { LeadActionButtons, leadBtn } from "@/components/sa/LeadActions";
import { LEAD_CLOSED_STATUSES } from "@/components/sa/leadStages";
import { dueIn, dueText, leadPath, StageCell } from "@/components/sa/saCells";

/** One thing to do today: a lead to call, a visit to take or a task to finish — always about one lead. */
interface Item {
  key: string;
  kind: "lead" | "visit" | "task";
  id: number;
  lead: { Id: number; CustomerName?: string; LeadUid?: string; Mobile?: string };
  what?: string;
  note?: string;
  when: string;
  late: boolean;
  /** The lead is lost or already with CRM: no new visit. */
  closed: boolean;
  days: number | null;
  status?: string;
  classification?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;
async function load(url: string, fallback: string): Promise<Row[]> {
  const res = await fetchWithAuth(url);
  if (!res.ok) throw await failure(res, fallback);
  return res.json();
}
const leadOf = (r: Row) => ({ Id: r.LeadId, CustomerName: r.CustomerName, LeadUid: r.LeadUid, Mobile: r.Mobile });
const time = (t: unknown) => (t ? `, ${String(t).slice(0, 5)}` : "");

const SaMyDay: React.FC = () => {
  usePageRights("sa-leads");
  const { canDoAction } = useAuth();
  const qc = useQueryClient();
  const seesVisits = canDoAction("sa-site-visits", "view");
  const leads = useQuery({ queryKey: ["sa-pending-followups", "mine"], staleTime: 30_000, queryFn: () => load("/api/sa/lead-activities/pending-followups?all=1&mine=1", "Couldn't load the leads.") });
  const visits = useQuery({ queryKey: ["sa-site-visits", "mine"], staleTime: 30_000, enabled: seesVisits, queryFn: () => load("/api/sa/site-visits?mine=1", "Couldn't load the site visits.") });
  const tasks = useQuery({ queryKey: ["sa-lead-tasks", "mine"], staleTime: 30_000, queryFn: () => load("/api/sa/lead-tasks/mine", "Couldn't load the lead tasks.") });
  const queries = seesVisits ? [leads, visits, tasks] : [leads, tasks];
  const failed = queries.find((q) => q.error)?.error;

  const item = (kind: Item["kind"], r: Row, date: unknown, extra: Partial<Item>): Item => {
    const days = dueIn(date);
    return { key: `${kind}-${r.Id ?? r.LeadId}-${r.LeadId}`, kind, id: r.Id, lead: leadOf(r), when: dueText(date), days, late: days !== null && days < 0, classification: r.Classification, closed: LEAD_CLOSED_STATUSES.includes(r.LeadStatus ?? r.Status), ...extra };
  };
  const leadItems = (leads.data ?? []).map((r) => {
    const fresh = !r.LastActivityAt && !r.NextFollowupDate;
    return item("lead", r, r.NextFollowupDate, { status: r.Status, note: r.Summary, ...(fresh ? { when: "Never contacted", late: true, days: 0 } : {}) });
  });
  const visitItems = (visits.data ?? [])
    .filter((r) => !["Completed", "Cancelled"].includes(r.Status))
    .map((r) => item("visit", r, r.PreferredDate, { what: `Site visit${r.ProjectName ? ` · ${r.ProjectName}` : ""}${time(r.PreferredTime)}${r.PickupRequired ? " · Pickup needed" : ""}`, note: r.CustomerNotes }));
  const taskItems = (tasks.data ?? [])
    .filter((r) => !["Done", "Cancelled"].includes(r.Status))
    .map((r) => item("task", r, r.DueDate, { what: r.Title, note: r.Description }));

  const all = [...leadItems, ...visitItems, ...taskItems];
  const byDays = (a: Item, b: Item) => (a.days ?? 0) - (b.days ?? 0);
  const today = (i: Item) => i.days === 0;
  const sections: { title: string; items: Item[] }[] = [
    // Never contacted first: a new enquiry goes cold fastest.
    { title: "Call now", items: leadItems.filter(today).sort((a, b) => Number(b.late) - Number(a.late)) },
    { title: "Overdue", items: all.filter((i) => i.days !== null && i.days < 0).sort(byDays) },
    { title: "Today's visits", items: visitItems.filter(today).sort((a, b) => (a.what ?? "").localeCompare(b.what ?? "")) },
    { title: "Today's tasks", items: taskItems.filter(today) },
    { title: "No date set", items: all.filter((i) => i.days === null) },
  ].filter((s) => s.items.length);
  const loading = queries.some((q) => q.isLoading);

  const finish = async (i: Item) => {
    const [url, Status, done, failure] = i.kind === "task"
      ? [`/api/sa/lead-tasks/${i.id}`, "Done", "Task completed", "Couldn't update the task."]
      : [`/api/sa/site-visits/${i.id}`, "Completed", `${i.lead.CustomerName}: visit marked as visited`, "Couldn't update the site visit."];
    try {
      const res = await fetchWithAuth(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ Status }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || failure);
      toast.success(done);
      await refreshLeadActivity(qc, i.lead.Id);
    } catch (e) {
      toast.error(translateError((e as Error).message));
    }
  };

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "My Day"]} title="My Day"
      subtitle={new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
      action={<RefreshButton dataUpdatedAt={leads.dataUpdatedAt} isFetching={queries.some((q) => q.isFetching)} onRefresh={() => queries.forEach((q) => q.refetch())} />}>
      {failed ? <p className="text-sm text-red-500">{(failed as Error).message}</p>
        : loading ? <p className="text-sm text-muted-foreground">Loading…</p>
        : sections.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-10 text-center text-sm text-muted-foreground">
            <CheckCircle2 size={20} className="mx-auto mb-2 text-emerald-600" />Nothing due. You're up to date.
          </div>
        ) : sections.map((s) => (
          <section key={s.title} className="space-y-2">
            <h2 className={`text-sm font-semibold ${s.title === "Overdue" ? "text-red-600" : "text-foreground"}`}>{s.title} <span className="tabular-nums font-normal text-muted-foreground">{s.items.length}</span></h2>
            <ul className="rounded-xl border border-border bg-card divide-y divide-border">
              {s.items.map((i) => (
                <li key={i.key} className="p-3 sm:px-4 flex flex-col lg:flex-row lg:items-center gap-3">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <Link to={leadPath(i.lead.Id)} className="text-sm font-semibold text-foreground hover:text-primary hover:underline">{i.lead.CustomerName || i.lead.LeadUid}</Link>
                      {i.classification && <StatusBadge status={i.classification} />}
                      {i.status && StageCell(i.status)}
                    </div>
                    <p className="text-xs text-muted-foreground">{[i.lead.Mobile, i.lead.LeadUid].filter(Boolean).join(" · ")}</p>
                    {i.what && (
                      <p className="text-sm text-foreground flex items-center gap-1.5">
                        {i.kind === "visit" ? <MapPin size={13} className="shrink-0" /> : <ClipboardList size={13} className="shrink-0" />}{i.what}
                      </p>
                    )}
                    {i.note && <p className="text-xs text-muted-foreground line-clamp-2">{i.note}</p>}
                    <p className={`text-xs font-medium flex items-center gap-1 ${i.late ? "text-red-600" : i.days === 0 ? "text-amber-600" : "text-muted-foreground"}`}>
                      <CalendarClock size={12} /> {i.when}
                    </p>
                  </div>
                  <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 shrink-0">
                    <LeadActionButtons lead={i.lead} closed={i.closed} />
                    {i.kind !== "lead" && canDoAction(i.kind === "task" ? "sa-lead-tasks" : "sa-site-visits", "edit") && (
                      <button type="button" onClick={() => finish(i)} className={leadBtn}><CheckCircle2 size={13} /> {i.kind === "task" ? "Mark done" : "Visited"}</button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
    </SalesAutoShell>
  );
};

export default SaMyDay;
