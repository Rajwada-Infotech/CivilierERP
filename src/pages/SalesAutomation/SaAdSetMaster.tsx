import React from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { refreshSa } from "@/hooks/useLeadActivities";
import { toast } from "sonner";
import { Copy, Link2, Pencil, Plus, RefreshCw, Trash2 } from "lucide-react";
import { ago, DeleteDialog, Fig, FormDialog, GridBar, GridSelect, plural, RecordGrid, RecordName, RowMenu, StatusCell, type GridCol } from "@/components/sa/saCells";
import { ExportMenu } from "@/components/ExportMenu";
import { translateError } from "@/lib/translateError";
import { useAuth } from "@/contexts/AuthContext";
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
  Leads: number; NewLeads: number; Poor: number; Reached: number; Visited: number; Booked: number; FirstLeadAt: string | null; LastLeadAt: string | null;
};
type Report = { rows: ReportRow[]; noAdSetLeads: number };

async function fetchAdSets(campaignId?: string): Promise<AdSetRow[]> {
  const res = await fetchWithAuth(campaignId ? `${API}?campaignId=${campaignId}` : API);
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

const fieldsFor = (campaignId?: string): FieldDef[] => [
  { name: "campaignId", label: "Campaign", type: "select", required: true, asyncOptions: fetchCampaignOptions, defaultValue: campaignId },
  { name: "name", label: "Ad Set Name", type: "text", required: true, placeholder: "e.g. Pune 28–45 · Lookalike" },
  { name: "externalCampaignId", label: "Meta Campaign ID", type: "text", placeholder: "Campaign ID in Meta Ads Manager" },
  { name: "externalAdSetId", label: "Meta Ad Set ID", type: "text", placeholder: "Ad Set ID in Meta Ads Manager" },
  { name: "budget", label: "Budget", type: "number", prefix: "₹" },
  { name: "status", label: "Status", type: "select", options: ["Active", "Paused", "Completed"], defaultValue: "Active" },
];

const COUNTS = { Leads: 0, NewLeads: 0, Poor: 0, Reached: 0, Visited: 0, Booked: 0 };

const exportColumns: ExportColumn[] = [
  { header: "Ad Set", accessor: "name" },
  { header: "Campaign", accessor: "campaignName" },
  { header: "Platform", accessor: "platformName" },
  { header: "Meta Campaign ID", accessor: "externalCampaignId" },
  { header: "Meta Ad Set ID", accessor: "externalAdSetId" },
  { header: "Budget", accessor: "budget" },
  { header: "Ads", accessor: "totalAds" },
  { header: "Leads", accessor: "Leads" }, { header: "New", accessor: "NewLeads" }, { header: "Poor Leads", accessor: "Poor" },
  { header: "Reached", accessor: "Reached" }, { header: "Visited", accessor: "Visited" }, { header: "Booked", accessor: "Booked" }, { header: "Last Lead", accessor: "lastLeadAt" },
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

/** Ad sets, inside Campaigns: of one campaign, or of every campaign. */
const AdSetsPanel: React.FC<{ campaignId?: string; from?: string; to?: string }> = ({ campaignId, from = "", to = "" }) => {
  const { canDoAction } = useAuth();
  const queryClient = useQueryClient();
  const [form, setForm] = React.useState<{ id?: string } | null>(null);
  const [removing, setRemoving] = React.useState<RecordWithId | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [q, setQ] = React.useState(""); const [status, setStatus] = React.useState(""); const [campaign, setCampaign] = React.useState("");
  const [sort, setSort] = React.useState("-leads"); const [page, setPage] = React.useState(1);
  const [webhookFor, setWebhookFor] = React.useState<{ id: string; name: string } | null>(null);

  const { data, isLoading, error } = useQuery({ queryKey: ["sa-ad-sets", campaignId ?? ""], queryFn: () => fetchAdSets(campaignId), staleTime: 60 * 1000 });
  // The leads of the chosen dates, by ad set.
  const { data: report, error: reportError } = useQuery({ queryKey: ["sa-ad-set-report", from, to, campaignId ?? ""], queryFn: () => fetchReport(from, to, campaignId ?? ""), staleTime: 60 * 1000 });

  const mapped: RecordWithId[] = React.useMemo(() => (Array.isArray(data) ? data : []).map((s) => ({
    ...COUNTS, ...report?.rows.find((r) => r.AdSetId === s.Id),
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
    lastAt: s.LastLeadAt ?? "",
    lastLeadAt: s.LastLeadAt ? fmtDate(s.LastLeadAt, { time: true }) : "",
  })), [data, report]);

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
    if (event.action === "add") { await send(API, "POST", toPayload(event.record), "Couldn't add the ad set."); toast.info("Open its lead address to connect it to Meta"); }
    if (event.action === "update") { await send(`${API}/${event.id}`, "PUT", toPayload(event.record), "Couldn't update the ad set."); }
    if (event.action === "delete") { await send(`${API}/${event.id}`, "DELETE", null, "Couldn't delete the ad set."); toast.success("Ad set deleted"); }
    await refreshSa(queryClient);
  };

  const fields = React.useMemo(() => fieldsFor(campaignId), [campaignId]);
  const remove = async () => {
    setBusy(true);
    try { await handleDataEvent({ action: "delete", id: removing!._id } as DataChangeEvent); } catch (e) { toast.error(translateError((e as Error).message)); }
    setBusy(false); setRemoving(null);
  };
  const reset = (set: (v: string) => void) => (v: string) => { set(v); setPage(1); };
  const n = (r: RecordWithId, k: keyof typeof COUNTS) => Number(r[k] ?? 0);
  const list = mapped.filter((r) => (!status || r.status === status) && (!campaign || r.campaignId === campaign) && (!q.trim() || `${r.name} ${r.campaignName} ${r.externalAdSetId}`.toLowerCase().includes(q.trim().toLowerCase())));
  const total = (k: keyof typeof COUNTS) => list.reduce((t, r) => t + n(r, k), 0);
  const dates = `${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}`;
  const count = (k: keyof typeof COUNTS, key: string, label: string, result: string, width = "4.5rem"): GridCol<RecordWithId> => ({
    key, label, num: true, width, sort: (r) => n(r, k), total: total(k),
    cell: (r) => (n(r, k) && canDoAction("sa-leads", "view") ? <Link title="Open these leads" onClick={(e) => e.stopPropagation()} to={`/sales-automation/leads?adset=${r._id}${result && `&result=${result}`}${dates}`} className="hover:text-primary hover:underline">{n(r, k)}</Link> : <span className={n(r, k) ? "" : "text-muted-foreground"}>{n(r, k)}</span>),
  });
  const leadCol = count("Leads", "leads", "Leads", "");
  const canEdit = canDoAction("sa-ads", "edit");
  const address = (r: RecordWithId) => setWebhookFor({ id: String(r._id), name: String(r.name) });
  const cols: GridCol<RecordWithId>[] = [
    { key: "name", label: "Ad set", sort: (r) => String(r.name), total: plural(list.length, "ad set"), cell: (r) => <RecordName name={String(r.name)} sub={campaignId ? (r.externalAdSetId ? `Meta ID ${r.externalAdSetId}` : "No Meta ID") : `${r.campaignName}${r.externalAdSetId ? ` · ${r.externalAdSetId}` : ""}`} onOpen={canEdit ? () => setForm({ id: String(r._id) }) : undefined} /> },
    { key: "status", label: "Status", width: "6rem", cell: (r) => StatusCell(r.status) },
    { key: "ads", label: "Ads", num: true, width: "4rem", sort: (r) => Number(r.totalAds), cell: (r) => <Link to={`/sales-automation/campaigns?tab=ads&open=${r.campaignId}`} onClick={(e) => e.stopPropagation()} className="hover:text-primary hover:underline">{String(r.totalAds)}</Link> },
    { ...leadCol, cell: (r) => <Fig sub={n(r, "NewLeads") > 0 && `${n(r, "NewLeads")} new`}><b>{leadCol.cell(r)}</b></Fig> },
    { key: "share", label: "Share", num: true, width: "4.5rem", sort: (r) => n(r, "Leads"), cell: (r) => (total("Leads") ? `${Math.round((n(r, "Leads") / total("Leads")) * 100)}%` : "—") },
    count("Poor", "poor", "Poor", "Poor", "3.5rem"), count("Reached", "reached", "Reached", "Reached"), count("Visited", "visited", "Visited", "Visited"), count("Booked", "booked", "Booked", "Booked"),
    { key: "last", label: "Last lead", width: "6rem", sort: (r) => String(r.lastAt) || null, cell: (r) => <span title={String(r.lastLeadAt)} className={r.lastAt ? "" : "text-muted-foreground"}>{r.lastAt ? ago(r.lastAt) : "None yet"}</span> },
  ];
  const wrong = error ?? reportError;

  return (
    <section className="overflow-hidden rounded-lg border border-border bg-card">
      <GridBar search={q} onSearch={reset(setQ)} placeholder="Search ad sets" actions={<>
        <ExportMenu data={list} columns={exportColumns} title="Ad Sets" filename="ad-sets" disabled={!list.length} />
        {canDoAction("sa-ads", "create") && <button type="button" onClick={() => setForm({})} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-semibold btn-module text-white"><Plus size={14} /> New ad set</button>}
      </>}>
        <GridSelect label="Any status" value={status} onChange={reset(setStatus)} options={["Active", "Paused", "Completed"].map((x) => [x, x] as const)} />
        {!campaignId && <GridSelect label="Any campaign" value={campaign} onChange={reset(setCampaign)} options={[...new Map(mapped.map((r) => [String(r.campaignId), String(r.campaignName)] as const))]} />}
      </GridBar>
      {wrong ? <p className="p-6 text-sm text-red-600">{(wrong as Error).message}</p> : isLoading ? <p className="p-6 text-sm text-muted-foreground">Loading ad sets…</p> : (
        <RecordGrid rows={list} cols={cols} id={(r) => r._id} sort={sort} onSort={setSort} page={page} onPage={setPage} onOpen={canEdit ? (r) => setForm({ id: String(r._id) }) : undefined}
          empty={mapped.length ? "No ad sets match these filters." : "No ad sets yet. Add one, then paste its lead address into Meta so its leads arrive here on their own."}
          menu={(r) => <RowMenu name={String(r.name)} actions={[
            canEdit && { label: "Lead address", icon: Link2, onClick: () => address(r) },
            canEdit && { label: "Edit", icon: Pencil, onClick: () => setForm({ id: String(r._id) }) },
            canDoAction("sa-ads", "delete") && { label: "Delete", icon: Trash2, danger: true, onClick: () => setRemoving(r) },
          ]} />} />
      )}
      {!!report?.noAdSetLeads && <p className="border-t border-border bg-muted/30 px-4 py-2.5 text-xs text-muted-foreground"><b className="text-foreground tabular-nums">{report.noAdSetLeads}</b> more ad {report.noAdSetLeads === 1 ? "lead" : "leads"} came with no ad set (older leads, or sent without one).</p>}
      {form && <FormDialog title={form.id ? "Edit ad set" : "New ad set"} onClose={() => setForm(null)}>
        <MasterPage title="Ad Set" addWord="New" fields={fields} columns={[]} gridCols={3} hideTable initialData={mapped} onDataEvent={handleDataEvent} onFormClose={() => setForm(null)} requestEditId={form.id ?? null} requestEditKey={form.id ? Number(form.id) : null} />
      </FormDialog>}
      <DeleteDialog name={removing ? String(removing.name) : undefined} busy={busy} onClose={() => setRemoving(null)} onDelete={remove} note="It leaves this list and its lead address stops working. Its leads stay." />
      <WebhookDialog adSet={webhookFor} onClose={() => setWebhookFor(null)} canRegenerate={canEdit} />
    </section>
  );
};

export default AdSetsPanel;
