import React from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Copy, Layers, Link2, RefreshCw, Users } from "lucide-react";
import { SalesAutoShell, SalesAutoGlassCard } from "@/components/sa/SalesAutoShell";
import { CodeCell, CountCell, MoneyCell, StatusCell, TitleCell } from "@/components/sa/saCells";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { MasterPage, type DataChangeEvent, type FieldDef, type RecordWithId } from "@/components/MasterPage";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { ExportColumn } from "@/lib/export";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { fmtDate } from "@/lib/format";

const API = "/api/sa/ad-sets";

type AdSetRow = {
  Id: number; CampaignId: number; CampaignName: string; PlatformName: string | null; Name: string;
  ExternalCampaignId: string | null; ExternalAdSetId: string | null; Budget: number; Status: string;
  LastLeadAt: string | null; TotalAds: number; TotalLeads: number;
};
type ReportRow = {
  AdSetId: number; AdSetName: string; ExternalAdSetId: string | null; ExternalCampaignId: string | null; AdSetStatus: string;
  CampaignId: number; CampaignName: string; PlatformName: string | null;
  Leads: number; NewLeads: number; Booked: number; FirstLeadAt: string | null; LastLeadAt: string | null;
};
type Report = { rows: ReportRow[]; noAdSetLeads: number };

async function fetchAdSets(): Promise<AdSetRow[]> {
  const res = await fetchWithAuth(API);
  if (!res.ok) throw await failure(res, "Couldn't load the ad sets.");
  return res.json().catch(() => []);
}
async function fetchReport(from: string, to: string, campaignId: string): Promise<Report> {
  const q = new URLSearchParams();
  if (from) q.set("from", from);
  if (to) q.set("to", to);
  if (campaignId) q.set("campaignId", campaignId);
  const res = await fetchWithAuth(`${API}/report?${q}`);
  if (!res.ok) throw await failure(res, "Couldn't load the ad set report.");
  return res.json();
}
async function fetchCampaignOptions(): Promise<{ value: string; label: string }[]> {
  try {
    const res = await fetchWithAuth("/api/sa/ads/campaigns");
    if (!res.ok) return [];
    const data: { Id: number; Name: string; CampaignCode: string }[] = await res.json();
    return data.map((c) => ({ value: String(c.Id), label: `${c.CampaignCode} - ${c.Name}` }));
  } catch { return []; }
}

const fields: FieldDef[] = [
  { name: "campaignId", label: "Campaign", type: "select", required: true, asyncOptions: fetchCampaignOptions },
  { name: "name", label: "Ad Set Name", type: "text", required: true, placeholder: "e.g. Pune 28–45 · Lookalike" },
  { name: "externalCampaignId", label: "Meta Campaign ID", type: "text", placeholder: "Campaign ID in Meta Ads Manager" },
  { name: "externalAdSetId", label: "Meta Ad Set ID", type: "text", placeholder: "Ad Set ID in Meta Ads Manager" },
  { name: "budget", label: "Budget", type: "number", prefix: "₹" },
  { name: "status", label: "Status", type: "select", options: ["Active", "Paused", "Completed"], defaultValue: "Active" },
];

const columns = [
  { key: "name", label: "Ad Set" },
  { key: "campaignName", label: "Campaign", hideOnMobile: true },
  { key: "externalAdSetId", label: "Meta Ad Set ID", hideOnMobile: true },
  { key: "totalAds", label: "Ads", hideOnMobile: true },
  { key: "totalLeads", label: "Leads" },
  { key: "lastLeadAt", label: "Last Lead", hideOnMobile: true },
  { key: "status", label: "Status" },
];

const exportColumns: ExportColumn[] = [
  { header: "Ad Set", accessor: "name" },
  { header: "Campaign", accessor: "campaignName" },
  { header: "Platform", accessor: "platformName" },
  { header: "Meta Campaign ID", accessor: "externalCampaignId" },
  { header: "Meta Ad Set ID", accessor: "externalAdSetId" },
  { header: "Budget", accessor: "budget" },
  { header: "Ads", accessor: "totalAds" },
  { header: "Leads", accessor: "totalLeads" },
  { header: "Status", accessor: "status" },
];

/** The full https address Meta (or a connector) posts the ad set's leads to. */
const leadUrl = (path: string) => `${window.location.origin}${path}`;

const CopyBox: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div>
    <p className="text-xs font-medium text-muted-foreground mb-1">{label}</p>
    <div className="flex items-stretch gap-2">
      <input readOnly value={value} onFocus={(e) => e.currentTarget.select()}
        className="flex-1 min-w-0 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs font-mono" />
      <button type="button" title="Copy"
        onClick={() => navigator.clipboard.writeText(value).then(() => toast.success("Copied"), () => toast.error("Couldn't copy — select the text and copy it"))}
        className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 text-xs hover:bg-muted">
        <Copy size={13} /> Copy
      </button>
    </div>
  </div>
);

/** An ad set's own lead address, with how to use it in Meta. */
const WebhookDialog: React.FC<{ adSet: { id: string; name: string } | null; onClose: () => void; canRegenerate: boolean }> = ({ adSet, onClose, canRegenerate }) => {
  const [path, setPath] = React.useState<string | null>(null);
  const [error, setError] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    setPath(null); setError("");
    if (!adSet) return;
    let live = true;
    fetchWithAuth(`${API}/${adSet.id}/webhook`)
      .then(async (r) => { if (!r.ok) throw await failure(r, "Couldn't load the lead address."); return r.json(); })
      .then((d) => { if (live) setPath(d.path); })
      .catch((e) => { if (live) setError(e.message || "Couldn't load the lead address."); });
    return () => { live = false; };
  }, [adSet]);

  const regenerate = async () => {
    if (!adSet) return;
    if (!window.confirm("Create a new address? The current one stops working immediately — paste the new one into Meta, or this ad set's leads will not arrive.")) return;
    setBusy(true);
    try {
      const r = await fetchWithAuth(`${API}/${adSet.id}/regenerate-token`, { method: "POST" });
      if (!r.ok) throw await failure(r, "Couldn't create a new address.");
      setPath((await r.json()).path);
      toast.success("New address created — update it in Meta");
    } catch (e: any) { toast.error(e.message || "Couldn't create a new address."); } finally { setBusy(false); }
  };

  const url = path ? leadUrl(path) : "";
  return (
    <Dialog open={!!adSet} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Lead address · {adSet?.name}</DialogTitle>
          <DialogDescription>Leads sent to this address are saved against this ad set automatically.</DialogDescription>
        </DialogHeader>
        {error ? <p className="text-sm text-red-500">{error}</p> : !path ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <div className="space-y-4">
            <CopyBox label="Webhook URL for this ad set" value={url} />
            <ol className="list-decimal pl-5 space-y-1.5 text-sm text-muted-foreground">
              <li>In Meta, open this ad set's lead form connection (Meta Business Suite → Leads Center → CRM setup, or your connector such as Zapier / Make / Pabbly).</li>
              <li>Choose <em>Webhook</em> / <em>Custom CRM</em> and paste the URL above. Use a separate URL for every ad set.</li>
              <li>Send the lead's fields: <code>full_name</code>, <code>phone_number</code>, <code>email</code> — and, if your connector can, <code>campaign_id</code>, <code>adset_id</code>, <code>ad_id</code>. Anything else (city, budget…) is kept in the lead's remarks.</li>
              <li>The <em>Last Lead</em> column on the ad set list shows the time of the latest lead received.</li>
            </ol>
            <p className="text-xs text-muted-foreground">Anyone with this URL can add leads to this ad set — share it only with Meta or your connector.</p>
            {canRegenerate && (
              <button type="button" onClick={regenerate} disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-md border border-border px-3 py-1.5 text-xs hover:bg-muted disabled:opacity-50">
                <RefreshCw size={13} className={busy ? "animate-spin" : ""} /> Create a new address
              </button>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

const dt = (v: string | null) => (v ? fmtDate(v, { time: true }) : "—");

/** Leads per ad set, for a date range. */
const LeadReport: React.FC<{ campaigns: { value: string; label: string }[] }> = ({ campaigns }) => {
  const [from, setFrom] = React.useState("");
  const [to, setTo] = React.useState("");
  const [campaignId, setCampaignId] = React.useState("");
  const { data, isLoading, error } = useQuery({
    queryKey: ["sa-ad-set-report", from, to, campaignId],
    queryFn: () => fetchReport(from, to, campaignId),
    staleTime: 60 * 1000,
  });
  const rows = data?.rows ?? [];
  const total = rows.reduce((s, r) => s + r.Leads, 0) + (data?.noAdSetLeads ?? 0);
  const input = "rounded-md border border-border bg-background px-2.5 py-1.5 text-sm";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted-foreground">From<input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className={`${input} block mt-1`} /></label>
        <label className="text-xs text-muted-foreground">To<input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className={`${input} block mt-1`} /></label>
        <label className="text-xs text-muted-foreground">Campaign
          <select value={campaignId} onChange={(e) => setCampaignId(e.target.value)} className={`${input} block mt-1 min-w-[12rem]`}>
            <option value="">All campaigns</option>
            {campaigns.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
        {(from || to || campaignId) && (
          <button type="button" onClick={() => { setFrom(""); setTo(""); setCampaignId(""); }} className="text-xs text-primary hover:underline pb-2">Clear</button>
        )}
        <p className="ml-auto text-sm text-muted-foreground pb-1.5"><span className="font-semibold text-foreground tabular-nums">{total}</span> lead{total === 1 ? "" : "s"} in this view</p>
      </div>
      {error ? <p className="text-sm text-red-500">Couldn't load the report. Refresh to try again.</p> : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                {["Ad Set", "Campaign", "Meta Ad Set ID", "Leads", "Share", "New", "Booked", "Last Lead"].map((h, i) => (
                  <th key={h} className={`px-3 py-2.5 font-semibold whitespace-nowrap ${i >= 3 && i <= 6 ? "text-right" : "text-left"}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {isLoading ? <tr><td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">Loading…</td></tr>
                : !rows.length && !data?.noAdSetLeads ? <tr><td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">No ad sets yet. Add one on the Ad Sets tab.</td></tr>
                : <>
                  {rows.map((r) => (
                    <tr key={r.AdSetId} className="border-t border-border">
                      <td className="px-3 py-2.5 font-medium">{r.AdSetName}{r.AdSetStatus !== "Active" && <span className="ml-2 text-xs text-muted-foreground">{r.AdSetStatus}</span>}</td>
                      <td className="px-3 py-2.5 text-muted-foreground">{r.CampaignName}</td>
                      <td className="px-3 py-2.5 font-mono text-xs text-muted-foreground">{r.ExternalAdSetId || "—"}</td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{r.Leads}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{total ? `${((r.Leads / total) * 100).toFixed(0)}%` : "—"}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{r.NewLeads}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{r.Booked}</td>
                      <td className="px-3 py-2.5 text-muted-foreground whitespace-nowrap">{dt(r.LastLeadAt)}</td>
                    </tr>
                  ))}
                  {!!data?.noAdSetLeads && (
                    <tr className="border-t border-border bg-muted/30">
                      <td className="px-3 py-2.5 italic text-muted-foreground" colSpan={3}>Ad leads with no ad set (older leads, or sent without an ad set)</td>
                      <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{data.noAdSetLeads}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{total ? `${((data.noAdSetLeads / total) * 100).toFixed(0)}%` : "—"}</td>
                      <td colSpan={3} />
                    </tr>
                  )}
                </>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

const SaAdSetMaster: React.FC = () => {
  usePageRights("sa-ads");
  const { canDoAction } = useAuth();
  const queryClient = useQueryClient();
  const [tab, setTab] = React.useState<"sets" | "report">("sets");
  const [webhookFor, setWebhookFor] = React.useState<{ id: string; name: string } | null>(null);

  const { data, isLoading, error } = useQuery({ queryKey: ["sa-ad-sets"], queryFn: fetchAdSets, staleTime: 60 * 1000 });
  const { data: campaignOptions = [] } = useQuery({ queryKey: ["sa-ad-set-campaigns"], queryFn: fetchCampaignOptions, staleTime: 5 * 60 * 1000 });

  const mapped: RecordWithId[] = React.useMemo(() => (Array.isArray(data) ? data : []).map((s) => ({
    _id: String(s.Id),
    name: s.Name,
    campaignId: String(s.CampaignId),
    campaignName: s.CampaignName,
    platformName: s.PlatformName ?? "",
    externalCampaignId: s.ExternalCampaignId ?? "",
    externalAdSetId: s.ExternalAdSetId ?? "",
    budget: s.Budget ?? 0,
    status: s.Status,
    totalAds: s.TotalAds ?? 0,
    totalLeads: s.TotalLeads ?? 0,
    lastLeadAt: s.LastLeadAt ? fmtDate(s.LastLeadAt, { time: true }) : "—",
  })), [data]);

  const toPayload = (r: Record<string, any>) => ({
    CampaignId: r.campaignId ? parseInt(r.campaignId) : null,
    Name: r.name?.trim() || null,
    ExternalCampaignId: r.externalCampaignId?.trim() || null,
    ExternalAdSetId: r.externalAdSetId?.trim() || null,
    Budget: r.budget ? parseFloat(r.budget) : 0,
    Status: r.status || "Active",
  });

  const handleDataEvent = async (event: DataChangeEvent) => {
    const send = async (url: string, method: string, body: unknown, fallback: string) => {
      const res = await fetchWithAuth(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || fallback);
    };
    if (event.action === "add") { await send(API, "POST", toPayload(event.record), "Couldn't add the ad set."); toast.success("Ad set added — open its lead address to connect it to Meta"); }
    if (event.action === "update") { await send(`${API}/${event.id}`, "PUT", toPayload(event.record), "Couldn't update the ad set."); toast.success("Ad set updated"); }
    if (event.action === "delete") { await send(`${API}/${event.id}`, "DELETE", null, "Couldn't delete the ad set."); toast.success("Ad set deleted"); }
    await queryClient.invalidateQueries({ queryKey: ["sa-ad-sets"] });
    await queryClient.invalidateQueries({ queryKey: ["sa-ad-set-report"] });
  };

  const totalLeads = mapped.reduce((s, r) => s + Number(r.totalLeads ?? 0), 0);
  const live = mapped.filter((r) => r.status === "Active").length;
  const tabBtn = (key: "sets" | "report", label: string) => (
    <button type="button" onClick={() => setTab(key)}
      className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${tab === key ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
      {label}
    </button>
  );

  return (
    <SalesAutoShell
      breadcrumbs={["Sales Automation", "Ad Sets"]}
      title="Ad Sets"
      subtitle="Each ad set has its own lead address — paste it into the matching ad set in Meta and its leads arrive here on their own, tagged with the campaign, ad set and ad."
    >
      <div className="space-y-6">
        <div className="grid grid-cols-2 lg:grid-cols-3 gap-3">
          <SalesAutoGlassCard label="Ad sets" value={mapped.length} sub={`${live} active`} icon={Layers} accentColor="#2563eb" />
          <SalesAutoGlassCard label="Leads from ad sets" value={totalLeads} icon={Users} accentColor="#7c3aed" />
          <SalesAutoGlassCard label="Campaigns" value={new Set(mapped.map((r) => r.campaignId)).size} icon={Link2} accentColor="#0891b2" />
        </div>
        <div className="flex gap-1 border-b border-border">{tabBtn("sets", "Ad Sets")}{tabBtn("report", "Lead Report")}</div>
        {tab === "report" ? <LeadReport campaigns={campaignOptions} /> : isLoading || error ? (
          <div className={`p-6 text-sm ${error ? "text-red-500" : "text-muted-foreground"}`}>{error ? "Couldn't load ad sets. Refresh the page to try again." : "Loading ad sets…"}</div>
        ) : (
          <MasterPage
            title="Ad Set"
            fields={fields}
            columns={columns}
            collapsibleAddForm
            gridCols={3}
            columnRenderers={{
              name: (v, row) => TitleCell(v, row.platformName),
              externalAdSetId: (v) => CodeCell(v),
              totalLeads: CountCell,
              budget: MoneyCell,
              status: StatusCell,
              totalAds: (v, row) => (
                <Link to={`/sales-automation/ads?campaignId=${row.campaignId}`} className="text-primary hover:underline whitespace-nowrap">{String(v)} →</Link>
              ),
            }}
            canCreate={canDoAction("sa-ads", "create")}
            canEdit={canDoAction("sa-ads", "edit")}
            canDelete={canDoAction("sa-ads", "delete")}
            initialData={mapped}
            onDataEvent={handleDataEvent}
            rowActions={canDoAction("sa-ads", "edit") ? (row) => (
              <button type="button" onClick={() => setWebhookFor({ id: String(row._id), name: String(row.name) })}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                title="Show this ad set's lead address for Meta">
                <Link2 size={13} /> Lead address
              </button>
            ) : undefined}
            exportConfig={{ title: "Ad Sets", filename: "ad-sets", columns: exportColumns }}
            viewConfig={{
              title: "Ad Set Details",
              fields: [
                { key: "name", label: "Ad Set" },
                { key: "campaignName", label: "Campaign" },
                { key: "platformName", label: "Platform" },
                { key: "externalCampaignId", label: "Meta Campaign ID" },
                { key: "externalAdSetId", label: "Meta Ad Set ID" },
                { key: "totalAds", label: "Ads" },
                { key: "totalLeads", label: "Leads" },
                { key: "lastLeadAt", label: "Last Lead" },
                { key: "status", label: "Status", render: (v) => StatusCell(v) },
              ],
            }}
          />
        )}
      </div>
      <WebhookDialog adSet={webhookFor} onClose={() => setWebhookFor(null)} canRegenerate={canDoAction("sa-ads", "edit")} />
    </SalesAutoShell>
  );
};

export default SaAdSetMaster;
