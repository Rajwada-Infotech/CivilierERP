import React, { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { refreshSa } from "@/hooks/useLeadActivities";
import { toast } from "sonner";
import { translateError } from "@/lib/translateError";
import {
  MasterPage,
  type DataChangeEvent,
  type RecordWithId,
  type FieldDef,
} from "@/components/MasterPage";
import type { ExportColumn } from "@/lib/export";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { Download, Image as ImageIcon, Pencil, Plus, RefreshCw, Trash2, Upload } from "lucide-react";
import { formatINR } from "@/utils/formatCurrency";
import { cost, DeleteDialog, each, Fig, fmtDay, fmtPct, FormDialog, GridBar, GridSelect, plural, RecordGrid, RecordName, Return, roiOf, RowMenu, rupees, StatusCell, type GridCol, type RowAction } from "@/components/sa/saCells";
import { leadBtn } from "@/components/sa/LeadActions";
import { ExportMenu } from "@/components/ExportMenu";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

const API = "/api/sa/ads";

async function fetchAds(filter: URLSearchParams): Promise<any[]> {
  const res = await fetchWithAuth(`${API}?${filter}`);
  if (!res.ok) throw await failure(res, "Couldn't load the ads.");
  return res.json().catch(() => []);
}

async function fetchCampaignOptions(): Promise<{ value: string; label: string }[]> {
  try {
    const res = await fetchWithAuth(`${API}/campaigns`);
    if (!res.ok) return [];
    const data: { Id: number; Name: string; CampaignCode: string }[] = await res.json();
    return data.map((c) => ({ value: String(c.Id), label: `${c.CampaignCode} - ${c.Name}` }));
  } catch { return []; }
}

async function fetchAdSetOptions(): Promise<{ value: string; label: string }[]> {
  try {
    const res = await fetchWithAuth("/api/sa/ad-sets");
    if (!res.ok) return [];
    const data: { Id: number; Name: string; CampaignName: string }[] = await res.json();
    return data.map((s) => ({ value: String(s.Id), label: `${s.CampaignName} › ${s.Name}` }));
  } catch { return []; }
}

// Grouped into sections so MasterPage shows the form as tabs (one concern
// per tab) instead of one long scroll.
const fieldsFor = (campaign?: string): FieldDef[] => [
  { name: "_basics", label: "Basics", type: "section" },
  {
    name: "campaignId",
    label: "Campaign",
    type: "select",
    required: true,
    asyncOptions: fetchCampaignOptions,
    defaultValue: campaign,
  },
  { name: "adSetId", label: "Ad Set", type: "select", asyncOptions: fetchAdSetOptions },
  { name: "name", label: "Ad Name", type: "text", required: true, placeholder: "e.g. Diwali 3BHK – Carousel" },
  {
    name: "adType",
    label: "Ad Type",
    type: "select",
    options: ["Image", "Video", "Carousel", "Story", "Reel", "Search", "Display", "Other"],
  },
  { name: "objective", label: "Objective", type: "select", options: ["Lead Generation", "Traffic", "Reach", "Awareness", "Engagement", "Conversions", "Sales"] },
  {
    name: "status",
    label: "Status",
    type: "select",
    options: ["Active", "Paused", "Completed", "Cancelled"],
    defaultValue: "Active",
  },
  // No "Active" switch: Status says whether the ad is live. IsActive is the
  // delete flag, set by Delete — an edit sends back the value it loaded.

  { name: "_creative", label: "Creative", type: "section" },
  { name: "headline", label: "Headline", type: "text", placeholder: "The first line people read" },
  { name: "ctaText", label: "Call to Action", type: "text", placeholder: "Book a Site Visit, Call Now…" },
  { name: "creativeRef", label: "Creative Reference", type: "text", placeholder: "Agency file name or code" },
  { name: "description", label: "Ad Copy", type: "textarea", fullWidth: true, placeholder: "The body text shown with the ad" },
  { name: "keypoints", label: "Talking Points", type: "textarea", fullWidth: true, placeholder: "One per line — key selling points this ad should hit" },
  { name: "imageUrl", label: "Image URL", type: "text", placeholder: "https://…" },
  { name: "videoUrl", label: "Video URL", type: "text", placeholder: "https://…" },
  { name: "mediaUrls", label: "More Media URLs", type: "textarea", fullWidth: true, placeholder: "One URL per line or comma-separated. Upload files with the ad's Creatives action." },

  { name: "_audience", label: "Audience", type: "section" },
  { name: "targetAgeMin", label: "Age From", type: "number", placeholder: "18" },
  { name: "targetAgeMax", label: "Age To", type: "number", placeholder: "65" },
  { name: "targetGender", label: "Gender", type: "select", options: ["All", "Male", "Female", "Other"] },
  { name: "targetLanguages", label: "Languages", type: "text", placeholder: "Bengali, Hindi, English" },
  { name: "targetRadiusKm", label: "Radius (km)", type: "number", placeholder: "Around each location" },
  { name: "targetLocations", label: "Locations", type: "textarea", fullWidth: true, placeholder: "Cities, areas or pin codes — one per line" },
  { name: "targetInterests", label: "Interests", type: "textarea", fullWidth: true, placeholder: "Real estate, home loans, interior design…" },
  { name: "targetBehaviors", label: "Behaviours", type: "textarea", fullWidth: true, placeholder: "Likely to move, first-time buyers, NRIs…" },

  { name: "_delivery", label: "Delivery", type: "section" },
  { name: "platformPlacement", label: "Placement", type: "text", placeholder: "Feed, Reels, Search, Display…" },
  { name: "scheduledStartAt", label: "Starts On", type: "date" },
  { name: "scheduledEndAt", label: "Ends On", type: "date" },
  { name: "runningSince", label: "Running Since", type: "date" },
  { name: "optimizationGoal", label: "Optimisation Goal", type: "text", placeholder: "Leads, link clicks…" },
  { name: "bidStrategy", label: "Bid Strategy", type: "text", placeholder: "Lowest cost, cost cap…" },
  { name: "destinationUrl", label: "Landing Page URL", type: "text", fullWidth: true, placeholder: "https://…" },
  { name: "utmParameters", label: "UTM Parameters", type: "textarea", fullWidth: true, placeholder: "{\"utm_source\":\"facebook\",\"utm_medium\":\"paid\"}" },

  { name: "_budget", label: "Budget", type: "section" },
  { name: "budget", label: "Total Budget", type: "number", prefix: "₹" },
  { name: "dailySpend", label: "Daily Spend", type: "number", prefix: "₹" },
  { name: "spent", label: "Manual Spend", type: "number", prefix: "₹", placeholder: "Used only when Finance has no bill for the campaign" },

  { name: "_sync", label: "Platform Sync", type: "section" },
  { name: "externalAdId", label: "Platform Ad ID", type: "text", placeholder: "ID on Meta / Google" },
  { name: "externalAdSetId", label: "Platform Ad Set ID", type: "text" },
  { name: "syncStatus", label: "Sync Status", type: "select", options: ["Pending", "Synced", "Failed"] },
];

const exportColumns: ExportColumn[] = [
  { header: "Ad Name", accessor: "name" },
  { header: "Campaign", accessor: "campaignName" },
  { header: "Ad Type", accessor: "adType" },
  { header: "Creative Ref", accessor: "creativeRef" },
  { header: "Headline", accessor: "headline" },
  { header: "CTA", accessor: "ctaText" },
  { header: "Placement", accessor: "platformPlacement" },
  { header: "Objective", accessor: "objective" },
  { header: "Target Locations", accessor: "targetLocations" },
  { header: "Radius Km", accessor: "targetRadiusKm" },
  { header: "External Ad ID", accessor: "externalAdId" },
  { header: "Sync Status", accessor: "syncStatus" },
  { header: "Budget", accessor: "budget" },
  { header: "Daily Spend", accessor: "dailySpend" },
  { header: "Fallback Spend", accessor: "spent" },
  { header: "Cost Spent", accessor: "costSpent" },
  { header: "Total Leads Generated", accessor: "totalLeadsGenerated" },
  { header: "Poor Leads", accessor: "poor" },
  { header: "Reached", accessor: "reached" },
  { header: "Visited", accessor: "visited" },
  { header: "Cost Per Lead", accessor: "costPerLead" },
  { header: "Conversion Rate", accessor: "conversionRate" },
  { header: "Booking Count", accessor: "bookingCount" },
  { header: "Revenue Generated", accessor: "revenueGenerated" },
  { header: "Received", accessor: "received" },
  { header: "ROI", accessor: "roi" },
  { header: "Running Since", accessor: "runningSince" },
  { header: "Status", accessor: "status" },
];

function toNumber(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

async function fetchCreatives(adId: string): Promise<any[]> {
  const res = await fetchWithAuth(`${API}/${adId}/creatives`);
  return res.ok ? res.json() : [];
}

// Upload/list/delete image & video creatives for one ad — a standalone
// dialog (not part of MasterPage's generic edit form, which has no file-
// upload extension point) triggered per-row.
const CreativesDialog: React.FC<{ adId: string; adName: string; onClose: () => void }> = ({ adId, adName, onClose }) => {
  const qc = useQueryClient();
  const [uploading, setUploading] = useState(false);
  const { data: creatives = [], isLoading } = useQuery({
    queryKey: ["sa-ad-creatives", adId],
    queryFn: () => fetchCreatives(adId),
  });

  const handleUpload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append("files", f));
      const res = await fetchWithAuth(`${API}/${adId}/creatives`, { method: "POST", body: fd });
      if (!res.ok) throw new Error((await res.json()).error || "Upload failed");
      toast.success("Creative(s) uploaded");
      qc.invalidateQueries({ queryKey: ["sa-ad-creatives", adId] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (creativeId: number) => {
    try {
      const res = await fetchWithAuth(`${API}/${adId}/creatives/${creativeId}`, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.json()).error || "Delete failed");
      toast.success("Creative removed");
      qc.invalidateQueries({ queryKey: ["sa-ad-creatives", adId] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="font-heading flex items-center gap-2"><ImageIcon size={16} className="text-primary" /> Creatives — {adName}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <label className="flex items-center justify-center gap-2 border-2 border-dashed border-border rounded-xl py-6 cursor-pointer hover:border-primary/40 hover:bg-muted/20 transition-colors">
            <Upload size={16} className="text-muted-foreground" />
            <span className="text-sm text-muted-foreground">{uploading ? "Uploading..." : "Click to upload image or video creatives (up to 100MB each)"}</span>
            <input type="file" multiple accept="image/*,video/*" className="hidden" disabled={uploading}
              onChange={(e) => { handleUpload(e.target.files); e.target.value = ""; }} />
          </label>

          {isLoading ? (
            <div className="py-6 text-center text-muted-foreground text-sm">Loading...</div>
          ) : creatives.length === 0 ? (
            <div className="py-6 text-center text-muted-foreground text-sm">No creatives uploaded yet</div>
          ) : (
            <div className="space-y-2">
              {(creatives as any[]).map((c) => (
                <div key={c.Id} className="flex items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[0.625rem] font-semibold px-1.5 py-0.5 rounded-full bg-primary/10 text-primary shrink-0">{c.MediaType}</span>
                    <div className="min-w-0">
                      <div className="text-sm font-medium truncate">{c.FileName}</div>
                      <div className="text-[0.6875rem] text-muted-foreground">{c.FileSize ? `${(c.FileSize / 1024).toFixed(0)} KB` : ""} · {c.UploadedByName || "—"}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <a href={`${API}/${adId}/creatives/file/${c.Id}`} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs hover:bg-muted text-muted-foreground"><Download size={13} /> Open</a>
                    <button onClick={() => handleDelete(c.Id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs hover:bg-rose-50 text-muted-foreground hover:text-rose-600">
                      <Trash2 size={13} /> Remove
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
};

/** Everything filled in on an ad, under the headings of its form. */
const AdDetails: React.FC<{ ad: RecordWithId; actions: (RowAction | false)[]; onClose: () => void }> = ({ ad, actions, onClose }) => {
  const groups: { label: string; items: [string, string][] }[] = [];
  fieldsFor().forEach((f) => {
    if (f.type === "section") { groups.push({ label: f.label, items: [] }); return; }
    const v = ad[{ campaignId: "campaignName", adSetId: "adSetName" }[f.name] ?? f.name];
    if (v === "" || v === null || v === undefined || (f.prefix && !Number(v))) return;
    groups[groups.length - 1].items.push([f.label, f.prefix ? formatINR(v) : f.type === "date" ? fmtDay(v) : String(v)]);
  });
  if (ad.lastSyncedAt) groups[groups.length - 1].items.push(["Last Synced", fmtDay(ad.lastSyncedAt)]);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[88vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="pr-8">{String(ad.name)}</DialogTitle><DialogDescription>{[ad.adCode, ad.campaignName].filter(Boolean).join(" · ")}</DialogDescription></DialogHeader>
        <div className="flex flex-wrap gap-2">{actions.map((a) => a && <button key={a.label} type="button" title={a.title} onClick={a.onClick} className={`${leadBtn} ${a.danger ? "text-red-600" : ""}`}><a.icon size={13} /> {a.label}</button>)}</div>
        {groups.filter((g) => g.items.length).map((g) => (
          <section key={g.label}>
            <h3 className="border-b border-border pb-1.5 text-sm font-semibold">{g.label}</h3>
            <dl className="mt-2.5 grid gap-x-6 gap-y-3 sm:grid-cols-3">
              {g.items.map(([k, v]) => <div key={k} className={`min-w-0 ${v.length > 60 ? "sm:col-span-3" : ""}`}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-sm whitespace-pre-line [overflow-wrap:anywhere]">{/^https?:\/\/\S+$/.test(v) ? <a href={v} target="_blank" rel="noreferrer" className="text-primary hover:underline">{v}</a> : v}</dd></div>)}
            </dl>
          </section>
        ))}
      </DialogContent>
    </Dialog>
  );
};

/** Ads, inside Campaigns: of one campaign, or of every campaign on the chosen platform. The dates pick the leads counted. */
const AdsPanel: React.FC<{ campaignId?: string; platformId?: string; platforms?: (readonly [string, string])[]; onPlatform?: (v: string) => void; from?: string; to?: string }> = ({ campaignId, platformId, platforms = [], onPlatform, from = "", to = "" }) => {
  const { canDoAction } = useAuth();
  const queryClient = useQueryClient();
  const [form, setForm] = useState<{ id?: string } | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<RecordWithId | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState(""); const [status, setStatus] = useState(""); const [campaign, setCampaign] = useState("");
  const [sort, setSort] = useState("-leads"); const [page, setPage] = useState(1);
  const [creativesFor, setCreativesFor] = useState<{ id: string; name: string } | null>(null);
  const fields = React.useMemo(() => fieldsFor(campaignId), [campaignId]);

  const { data: ads, isLoading, error } = useQuery({
    queryKey: ["sa-ads", campaignId ?? "", from, to],
    queryFn: () => fetchAds(new URLSearchParams(Object.entries({ campaignId, from, to }).filter((x): x is [string, string] => !!x[1]))),
    staleTime: 5 * 60 * 1000,
  });

  const allMappedData: RecordWithId[] = React.useMemo(() => {
    if (!Array.isArray(ads)) return [];
    return ads.map((item) => ({
      _id: String(item.Id),
      adId: String(item.Id),
      poor: item.Poor ?? 0,
      reached: item.Reached ?? 0,
      visited: item.Visited ?? 0,
      received: toNumber(item.Received),
      adCode: item.AdCode ?? "",
      campaignId: String(item.CampaignId ?? ""),
      adSetId: item.AdSetId != null ? String(item.AdSetId) : "",
      adSetName: item.AdSetName ?? "",
      campaignName: item.CampaignName ?? "",
      platformId: String(item.PlatformId ?? ""),
      name: item.Name ?? "",
      adType: item.AdType ?? "",
      creativeRef: item.CreativeRef ?? "",
      headline: item.Headline ?? "",
      description: item.Description ?? "",
      ctaText: item.CtaText ?? "",
      imageUrl: item.ImageUrl ?? "",
      videoUrl: item.VideoUrl ?? "",
      mediaUrls: item.MediaUrls ?? "",
      keypoints: item.Keypoints ?? "",
      targetAgeMin: item.TargetAgeMin ?? "",
      targetAgeMax: item.TargetAgeMax ?? "",
      targetGender: item.TargetGender ?? "",
      targetLocations: item.TargetLocations ?? "",
      targetRadiusKm: item.TargetRadiusKm ?? "",
      targetInterests: item.TargetInterests ?? "",
      targetBehaviors: item.TargetBehaviors ?? "",
      targetLanguages: item.TargetLanguages ?? "",
      scheduledStartAt: item.ScheduledStartAt ? String(item.ScheduledStartAt).slice(0, 10) : "",
      scheduledEndAt: item.ScheduledEndAt ? String(item.ScheduledEndAt).slice(0, 10) : "",
      platformPlacement: item.PlatformPlacement ?? "",
      objective: item.Objective ?? "",
      optimizationGoal: item.OptimizationGoal ?? "",
      bidStrategy: item.BidStrategy ?? "",
      destinationUrl: item.DestinationUrl ?? "",
      utmParameters: item.UtmParameters ?? "",
      externalAdId: item.ExternalAdId ?? "",
      externalAdSetId: item.ExternalAdSetId ?? "",
      syncStatus: item.SyncStatus ?? "",
      lastSyncedAt: item.LastSyncedAt ? String(item.LastSyncedAt).slice(0, 10) : "",
      budget: item.Budget ?? 0,
      dailySpend: item.DailySpend ?? 0,
      spent: item.Spent ?? 0,
      costSpent: toNumber(item.CostSpent),
      totalLeadsGenerated: item.TotalLeadsGenerated ?? 0,
      costPerLead: toNumber(item.CostPerLead),
      conversionRate: toNumber(item.ConversionRate),
      bookingCount: item.BookingCount ?? 0,
      revenueGenerated: toNumber(item.RevenueGenerated),
      roi: toNumber(item.ROI),
      runningSince: item.RunningSince ? String(item.RunningSince).slice(0, 10) : "",
      status: item.Status ?? "Active",
      isActive: Boolean(item.IsActive),
    }));
  }, [ads]);

  const mappedData = React.useMemo(() => (platformId ? allMappedData.filter((a) => a.platformId === platformId) : allMappedData), [allMappedData, platformId]);

  const toPayload = (r: Record<string, any>) => ({
    CampaignId: r.campaignId ? parseInt(r.campaignId) : null,
    AdSetId: r.adSetId ? parseInt(r.adSetId) : null,
    Name: r.name?.trim() || null,
    AdType: r.adType || null,
    CreativeRef: r.creativeRef || null,
    Headline: r.headline || null,
    Description: r.description || null,
    CtaText: r.ctaText || null,
    ImageUrl: r.imageUrl || null,
    VideoUrl: r.videoUrl || null,
    MediaUrls: r.mediaUrls || null,
    Keypoints: r.keypoints || null,
    TargetAgeMin: r.targetAgeMin ? parseInt(r.targetAgeMin) : null,
    TargetAgeMax: r.targetAgeMax ? parseInt(r.targetAgeMax) : null,
    TargetGender: r.targetGender || null,
    TargetLocations: r.targetLocations || null,
    TargetRadiusKm: r.targetRadiusKm ? parseFloat(r.targetRadiusKm) : null,
    TargetInterests: r.targetInterests || null,
    TargetBehaviors: r.targetBehaviors || null,
    TargetLanguages: r.targetLanguages || null,
    ScheduledStartAt: r.scheduledStartAt || null,
    ScheduledEndAt: r.scheduledEndAt || null,
    PlatformPlacement: r.platformPlacement || null,
    Objective: r.objective || null,
    OptimizationGoal: r.optimizationGoal || null,
    BidStrategy: r.bidStrategy || null,
    DestinationUrl: r.destinationUrl || null,
    UtmParameters: r.utmParameters || null,
    Budget: r.budget ? parseFloat(r.budget) : 0,
    DailySpend: r.dailySpend ? parseFloat(r.dailySpend) : 0,
    Spent: r.spent ? parseFloat(r.spent) : 0,
    RunningSince: r.runningSince || null,
    Status: r.status || "Active",
    ExternalAdId: r.externalAdId || null,
    ExternalAdSetId: r.externalAdSetId || null,
    SyncStatus: r.syncStatus || null,
    IsActive: r.isActive !== false,
  });

  const syncAd = async (row: RecordWithId) => {
    try {
      const res = await fetchWithAuth(`${API}/${row._id}/sync`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ Mode: "Preview" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't sync the ad.");
      toast.success(data.message || "Ad sync payload prepared");
      await refreshSa(queryClient);
    } catch (err: any) {
      toast.error(err.message || "Ad sync failed");
    }
  };

  const handleDataEvent = async (event: DataChangeEvent) => {
    if (event.action === "add") {
      const res = await fetchWithAuth(API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toPayload(event.record)),
      });
      if (!res.ok) throw new Error((await res.json()).error || "Couldn't add the ad.");
    }
    if (event.action === "update") {
      const res = await fetchWithAuth(`${API}/${event.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toPayload(event.record)),
      });
      if (!res.ok) throw new Error((await res.json()).error || "Couldn't update the ad.");
    }
    if (event.action === "delete") {
      const res = await fetchWithAuth(`${API}/${event.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.json()).error || "Couldn't delete the ad.");
      toast.success("Ad deleted");
    }
    await refreshSa(queryClient);
  };

  const remove = async () => {
    setBusy(true);
    try { await handleDataEvent({ action: "delete", id: removing!._id } as DataChangeEvent); } catch (e) { toast.error(translateError((e as Error).message)); }
    setBusy(false); setRemoving(null);
  };
  const reset = (set: (v: string) => void) => (v: string) => { set(v); setPage(1); };
  const list = mappedData.filter((r) => (!status || r.status === status) && (!campaign || r.campaignId === campaign) && (!q.trim() || `${r.name} ${r.adCode} ${r.headline} ${r.campaignName} ${r.adSetName}`.toLowerCase().includes(q.trim().toLowerCase())));
  const n = (r: RecordWithId, k: string) => Number(r[k] ?? 0);
  const total = (k: string) => list.reduce((t, r) => t + n(r, k), 0);
  const dates = `${from ? `&from=${from}` : ""}${to ? `&to=${to}` : ""}`;
  const money = (v: number) => (v > 0 ? rupees(v) : <span className="text-muted-foreground">—</span>);
  const count = (k: string, key: string, label: string, result = "", width = "4.5rem"): GridCol<RecordWithId> => ({
    key, label, num: true, width, sort: (r) => n(r, k), total: total(k),
    cell: (r) => (n(r, k) && canDoAction("sa-leads", "view") ? <Link title="Open these leads" onClick={(e) => e.stopPropagation()} to={`/sales-automation/leads?ad=${r._id}${result && `&result=${result}`}${dates}`} className="hover:text-primary hover:underline">{n(r, k)}</Link> : <span className={n(r, k) ? "" : "text-muted-foreground"}>{n(r, k)}</span>),
  });
  const leadCol = count("totalLeadsGenerated", "leads", "Leads"), bookCol = count("bookingCount", "booked", "Booked", "Booked");
  const cols: GridCol<RecordWithId>[] = [
    { key: "name", label: "Ad", sort: (r) => String(r.name), total: plural(list.length, "ad"), cell: (r) => <RecordName name={String(r.name)} sub={[r.adType, r.adSetName, !campaignId && r.campaignName].filter(Boolean).join(" · ") || String(r.adCode)} onOpen={() => setViewing(String(r._id))} /> },
    { key: "status", label: "Status", width: "6rem", cell: (r) => StatusCell(r.status) },
    { key: "spent", label: "Spent", num: true, width: "5.5rem", sort: (r) => n(r, "costSpent"), total: rupees(total("costSpent")), cell: (r) => <Fig sub={n(r, "budget") > 0 ? `of ${rupees(r.budget)}` : "No budget"}>{money(n(r, "costSpent"))}</Fig> },
    { ...leadCol, width: "5.25rem", total: <Fig sub={`${cost(each(total("costSpent"), total("totalLeadsGenerated")))} each`}>{total("totalLeadsGenerated")}</Fig>, cell: (r) => <Fig sub={n(r, "costPerLead") > 0 && `${cost(n(r, "costPerLead"))} each`}><b>{leadCol.cell(r)}</b></Fig> },
    count("poor", "poor", "Poor", "Poor", "3.5rem"), count("reached", "reached", "Reached", "Reached"), count("visited", "visited", "Visited", "Visited", "4rem"),
    { ...bookCol, cell: (r) => <Fig sub={n(r, "conversionRate") > 0 && fmtPct(n(r, "conversionRate"))}><b>{bookCol.cell(r)}</b></Fig> },
    { key: "value", label: "Value", num: true, width: "4.5rem", sort: (r) => n(r, "revenueGenerated"), total: rupees(total("revenueGenerated")), cell: (r) => <span title="Value of its bookings">{money(n(r, "revenueGenerated"))}</span> },
    { key: "roi", label: "ROI", num: true, width: "5rem", sort: (r) => roiOf(n(r, "costSpent"), n(r, "revenueGenerated")), total: <Return spent={total("costSpent")} value={total("revenueGenerated")} />, cell: (r) => <Return spent={n(r, "costSpent")} value={n(r, "revenueGenerated")} /> },
  ];
  const [canEdit, canDelete] = [canDoAction("sa-ads", "edit"), canDoAction("sa-ads", "delete")];
  const actions = (r: RecordWithId): (RowAction | false)[] => [
    { label: "Creatives", icon: ImageIcon, onClick: () => setCreativesFor({ id: String(r._id), name: String(r.name) }) },
    canEdit && { label: "Edit", icon: Pencil, onClick: () => { setViewing(null); setForm({ id: String(r._id) }); } },
    { label: "Sync", icon: RefreshCw, title: "Prepare external ad sync", onClick: () => void syncAd(r) },
    canDelete && { label: "Delete", icon: Trash2, danger: true, onClick: () => { setViewing(null); setRemoving(r); } },
  ];
  const view = mappedData.find((r) => r._id === viewing);

  return (
    <section className="overflow-hidden rounded-lg border border-border bg-card">
      <GridBar search={q} onSearch={reset(setQ)} placeholder="Search ads" actions={<>
        <ExportMenu data={list} columns={exportColumns} title="Ads" filename="ad-master" disabled={!list.length} />
        {canDoAction("sa-ads", "create") && <button type="button" onClick={() => setForm({})} className="inline-flex h-9 items-center gap-1.5 rounded-lg px-4 text-xs font-semibold btn-module text-white"><Plus size={14} /> New ad</button>}
      </>}>
        <GridSelect label="Any status" value={status} onChange={reset(setStatus)} options={["Active", "Paused", "Completed", "Cancelled"].map((x) => [x, x] as const)} />
        {onPlatform && <GridSelect label="Any platform" value={platformId ?? ""} onChange={onPlatform} options={platforms} />}
        {!campaignId && <GridSelect label="Any campaign" value={campaign} onChange={reset(setCampaign)} options={[...new Map(mappedData.map((r) => [String(r.campaignId), String(r.campaignName)] as const))]} />}
      </GridBar>
      {error ? <p className="p-6 text-sm text-red-600">{(error as Error).message}</p> : isLoading ? <p className="p-6 text-sm text-muted-foreground">Loading ads…</p> : (
        <RecordGrid rows={list} cols={cols} id={(r) => r._id} sort={sort} onSort={setSort} page={page} onPage={setPage} onOpen={(r) => setViewing(String(r._id))} menu={(r) => <RowMenu name={String(r.name)} actions={actions(r)} />}
          empty={mappedData.length ? "No ads match these filters." : "No ads yet. Add the first one to start counting its results."} />
      )}
      {view && <AdDetails ad={view} actions={actions(view)} onClose={() => setViewing(null)} />}
      {form && <FormDialog title={form.id ? "Edit ad" : "New ad"} onClose={() => setForm(null)}>
        <MasterPage title="Ad" addWord="New" fields={fields} columns={[]} gridCols={3} hideTable initialData={allMappedData} onDataEvent={handleDataEvent} onFormClose={() => setForm(null)} requestEditId={form.id ?? null} requestEditKey={form.id ? Number(form.id) : null} />
      </FormDialog>}
      <DeleteDialog name={removing ? String(removing.name) : undefined} busy={busy} onClose={() => setRemoving(null)} onDelete={remove} note="It leaves this list. Its leads stay." />
      {creativesFor && <CreativesDialog adId={creativesFor.id} adName={creativesFor.name} onClose={() => setCreativesFor(null)} />}
    </section>
  );
};

export default AdsPanel;
