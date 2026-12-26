import React, { useState, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { MapPin, Phone, Search } from "lucide-react";
import { Link } from "react-router-dom";
import { LeadCallForm, ScheduleVisitDialog } from "@/components/sa/LeadActions";
import { leadPath } from "@/components/sa/saCells";
import { StatusBadge } from "@/components/StatusBadge";
import { LEAD_STATUS_KEYS, stageLabel } from "@/components/sa/leadStages";

const API = "/api/sa/inquiry";
const LEADS_API = "/api/sa/leads";

async function fetchLeads(): Promise<any[]> {
  const res = await fetchWithAuth(LEADS_API);
  if (!res.ok) throw await failure(res, "Couldn't load the leads.");
  return res.json().catch(() => []);
}
async function fetchLeadDetail(leadId: number): Promise<any> {
  const res = await fetchWithAuth(`${API}/lead/${leadId}`);
  if (!res.ok) throw await failure(res, "Couldn't load the lead detail.");
  return res.json().catch(() => ({}));
}
const STATUSES = LEAD_STATUS_KEYS;

const fmtDay = (d: unknown) =>
  d ? new Date(String(d)).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—";
const fmtWhen = (d: unknown) =>
  d ? new Date(String(d)).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—";

const SaInquiryDashboard: React.FC = () => {
  usePageRights("sa-inquiry");
  const [selectedLeadId, setSelectedLeadId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [visitDialogOpen, setVisitDialogOpen] = useState(false);

  const { data: leads = [], isLoading, dataUpdatedAt, isFetching, refetch } = useQuery({ queryKey: ["sa-leads"], queryFn: fetchLeads, staleTime: 30_000 });
  const { data: detail, isLoading: loadingDetail, error: detailError } = useQuery({
    queryKey: ["sa-inquiry-detail", selectedLeadId],
    queryFn: () => fetchLeadDetail(selectedLeadId!),
    enabled: !!selectedLeadId,
    staleTime: 30_000,
  });

  const filteredLeads = useMemo(() => {
    return (leads as any[]).filter((l: any) => {
      const q = search.trim().toLowerCase();
      const matchSearch = !q || [l.CustomerName, l.Mobile, l.LeadUid].some((v) => String(v ?? "").toLowerCase().includes(q));
      const matchStatus = statusFilter === "All" || l.Status === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [leads, search, statusFilter]);

  const selectedLead = useMemo(() =>
    (leads as any[]).find((l: any) => l.Id === selectedLeadId || parseInt(l._id) === selectedLeadId),
    [leads, selectedLeadId]
  );

  const alreadyScheduled = selectedLead?.Status === "VisitScheduled" || selectedLead?.Status === "Visited";
  const countFor = (s: string) => (leads as any[]).filter((l: any) => s === "All" || l.Status === s).length;
  const newCount = countFor("New") + countFor("Assigned");

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Leads", "Inquiries"]} title="Inquiries"
      subtitle={`${(leads as any[]).length} leads · ${newCount} not called yet. Pick one to call, log what they said and book a visit.`}
      action={<RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />}>
      <div className="grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)] lg:h-[calc(100vh-200px)]">

        {/* Lead list panel */}
        <div className={`flex flex-col gap-2 min-h-0 ${selectedLeadId ? "hidden lg:flex" : ""}`}>
          <label className="flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-2 bg-background">
            <Search size={14} className="text-muted-foreground" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, mobile or lead ID"
              className="flex-1 bg-transparent text-sm outline-none" />
          </label>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-border rounded-lg bg-background">
            <option value="All">All stages ({countFor("All")})</option>
            {STATUSES.map((s) => <option key={s} value={s}>{stageLabel(s)} ({countFor(s)})</option>)}
          </select>
          <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5 pr-1 max-h-[70vh] lg:max-h-none">
            {isLoading ? <div className="p-4 text-center text-muted-foreground text-sm">Loading…</div> :
              filteredLeads.length === 0 ? <div className="p-6 text-center text-muted-foreground text-sm">{search || statusFilter !== "All" ? "No leads match." : "No inquiries yet."}</div> :
              filteredLeads.map((l: any) => (
                <button key={l._id || l.Id} onClick={() => setSelectedLeadId(l.Id || parseInt(l._id))}
                  className={`w-full text-left p-3 rounded-lg border transition-colors ${selectedLeadId === (l.Id || parseInt(l._id)) ? "border-primary bg-primary/5" : "border-border hover:bg-accent"}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground truncate">{l.CustomerName}</span>
                    {l.Classification && <StatusBadge status={l.Classification} />}
                  </div>
                  <div className="text-xs text-muted-foreground mt-0.5">{l.LeadUid} · {l.Mobile}</div>
                  <div className="text-xs text-muted-foreground">{stageLabel(l.Status)} · {l.CampaignName || l.PlatformName || "no source"}</div>
                </button>
              ))
            }
          </div>
        </div>

        {/* Detail panel */}
        <div className="min-h-0 overflow-y-auto space-y-4">
          {!selectedLeadId ? (
            <div className="hidden lg:flex h-full flex-col items-center justify-center gap-1 text-center text-muted-foreground text-sm rounded-xl border border-dashed border-border">
              <Phone size={18} className="opacity-50" />
              Pick a lead on the left to see their details and call history.
            </div>
          ) : loadingDetail ? (
            <div className="p-8 text-center text-muted-foreground text-sm">Loading…</div>
          ) : detailError || !detail ? (
            <div className="p-8 text-center text-red-500 text-sm">
              Couldn't load this lead. <button onClick={() => setSelectedLeadId(null)} className="underline">Back to the list</button>
            </div>
          ) : (
            <>
              <button onClick={() => setSelectedLeadId(null)} className="lg:hidden inline-flex items-center gap-1 text-xs text-primary">
                ← Back to the list
              </button>
              {/* Customer info card */}
              <div className="rounded-lg border border-border p-4 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-lg font-bold text-foreground"><Link to={leadPath(selectedLeadId)} className="hover:text-primary hover:underline">{detail.lead?.CustomerName}</Link></h2>
                    <p className="text-xs text-muted-foreground font-mono">{detail.lead?.LeadUid}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {detail.lead?.Classification && <StatusBadge status={detail.lead.Classification} />}
                    {detail.lead?.Mobile && (
                      <a href={`tel:${detail.lead.Mobile}`}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-primary/10 text-primary hover:bg-primary/20 border border-primary/30 transition-colors">
                        <Phone size={12} /> Call
                      </a>
                    )}
                    {/* Schedule Visit button */}
                    {!alreadyScheduled ? (
                      <button
                        onClick={() => setVisitDialogOpen(true)}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20 border border-emerald-500/30 transition-colors"
                      >
                        <MapPin size={12} /> Schedule Visit
                      </button>
                    ) : (
                      <span className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-muted text-muted-foreground border border-border">
                        <MapPin size={12} /> {detail.lead?.Status === "Visited" ? "Visited" : "Visit Scheduled"}
                      </span>
                    )}
                  </div>
                </div>
                <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  {[
                    ["Mobile", detail.lead?.Mobile || "—"],
                    ["Other mobile", detail.lead?.AltMobile || "—"],
                    ["Email", detail.lead?.Email || "—"],
                    ["Stage", stageLabel(detail.lead?.LeadStatus || detail.lead?.Status)],
                    ["Came from", [detail.lead?.CampaignName, detail.lead?.PlatformName].filter(Boolean).join(" · ") || "—"],
                    ["Received", fmtDay(detail.lead?.DateGenerated)],
                    ["Salesperson", detail.lead?.SalespersonName || "Not assigned"],
                  ].map(([k, v]) => (
                    <div key={k} className="min-w-0">
                      <dt className="text-[0.6875rem] uppercase tracking-widest text-muted-foreground">{k}</dt>
                      <dd className="text-foreground font-medium break-words">{v}</dd>
                    </div>
                  ))}
                </dl>
                {detail.lead?.CustomerRemarks && (
                  <div className="text-xs text-muted-foreground bg-muted/30 rounded p-2">{detail.lead.CustomerRemarks}</div>
                )}
              </div>

              {/* Log call form */}
              <div className="rounded-lg border border-border p-4 space-y-3">
                <h3 className="text-sm font-semibold text-foreground">Log a call</h3>
                <LeadCallForm leadId={selectedLeadId} />
              </div>

              {/* Call history */}
              <div className="rounded-lg border border-border overflow-hidden">
                <div className="px-4 py-2.5 bg-muted/30 border-b border-border">
                  <h3 className="text-sm font-semibold text-foreground">Call History ({detail.calls?.length || 0})</h3>
                </div>
                {!detail.calls?.length ? (
                  <div className="p-4 text-center text-muted-foreground text-sm">No calls logged yet</div>
                ) : detail.calls.map((c: any) => (
                  <div key={c.Id} className="px-4 py-3 border-b border-border last:border-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <span className="text-xs font-medium text-foreground">{c.Outcome || "No outcome"}</span>
                        {c.Classification && <StatusBadge status={c.Classification} />}
                      </span>
                      <span className="text-xs text-muted-foreground">{fmtWhen(c.CallTime)}</span>
                    </div>
                    {c.Remarks && <p className="text-xs text-muted-foreground mt-1">{c.Remarks}</p>}
                    <p className="text-xs text-muted-foreground">
                      {c.DurationSeconds ? `${Math.floor(c.DurationSeconds / 60)}m ${c.DurationSeconds % 60}s · ` : ""}{c.SalespersonName || "—"}
                    </p>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>

      {visitDialogOpen && selectedLead && <ScheduleVisitDialog lead={selectedLead} onClose={() => setVisitDialogOpen(false)} />}
    </SalesAutoShell>
  );
};

export default SaInquiryDashboard;
