import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { toast } from "sonner";
import { ArrowRightLeft, CalendarClock, Clock, Filter, Kanban, MoreHorizontal, Plus, Printer, Search, Send, Upload, UserPlus, X } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import type { ExportColumn } from "@/lib/export";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchLeadList, refreshSa, useAddressFilters, useLeadActivityHistory, useCampaignNames } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { DataTable } from "@/components/ui/DataTable";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ExportMenu } from "@/components/ExportMenu";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { MasterPage, type DataChangeEvent, type RecordWithId, type FieldDef } from "@/components/MasterPage";
import { CrmSideDrawer } from "@/components/crm/CrmSideDrawer";
import { getStatusClasses, getStatusLabel, StatusBadge } from "@/components/StatusBadge";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { inputCls, Labelled, LeadActionButtons, leadBtn, LeadCallForm, LeadConfirm, MessageDialog, OwnerDialog, RescheduleDialog, ScheduleVisitDialog, send, useSalespeople, useSalesUsers, type ActionLead } from "@/components/sa/LeadActions";
import { LeadMessageForm } from "@/components/sa/LeadMessageForm";
import { LeadImportDialog } from "@/components/sa/LeadImportDialog";
import { LEAD_CLASSIFICATIONS, LEAD_CLOSED_STATUSES, LEAD_SOURCES, LEAD_STAGES, LEAD_START_KEYS, LEAD_STATUS_KEYS, sourceLabel, stageLabel } from "@/components/sa/leadStages";
import { budgetText, fmtDay, leadPath, MoneyView, nextCall, plural, rupees, StageCell } from "@/components/sa/saCells";

const API = "/api/sa/leads";

let unitOptionsPromise: Promise<{ kinds: { Code: string; Name: string }[]; layouts: string[] }> | null = null;
const fetchUnitOptions = () => {
  unitOptionsPromise ??= fetchWithAuth("/api/project-master/unit-options")
    .then((r) => (r.ok ? r.json() : { kinds: [], layouts: [] }))
    .catch(() => ({ kinds: [], layouts: [] }));
  return unitOptionsPromise;
};
async function fetchTeamLeadOptions(): Promise<{ value: string; label: string }[]> {
  try {
    const res = await fetchWithAuth(`${API}/users`);
    if (!res.ok) return [];
    const data: { Id: number; Name: string; role: string }[] = await res.json();
    return data
      .filter((u) => u.role === "sales_team_lead")
      .map((u) => ({ value: String(u.Id), label: u.Name }));
  } catch { return []; }
}
async function fetchSalespersonOptions(): Promise<{ value: string; label: string }[]> {
  try {
    const res = await fetchWithAuth(`${API}/users`);
    if (!res.ok) return [];
    const data: { Id: number; Name: string; role: string }[] = await res.json();
    return data
      .filter((u) => u.role === "sales_person")
      .map((u) => ({ value: String(u.Id), label: u.Name }));
  } catch { return []; }
}
async function fetchPlatformOptions(): Promise<{ value: string; label: string }[]> {
  try {
    const res = await fetchWithAuth("/api/sa/social-media");
    if (!res.ok) return [];
    const data: { Id: number; Name: string }[] = await res.json();
    return data.map((p) => ({ value: String(p.Id), label: p.Name }));
  } catch { return []; }
}
async function fetchCampaignOptions(): Promise<{ value: string; label: string }[]> {
  try {
    const res = await fetchWithAuth("/api/sa/campaigns/dropdown");
    if (!res.ok) return [];
    const data: { Id: number; Name: string; CampaignCode: string; PlatformId?: number }[] = await res.json();
    return data.map((c) => ({ value: String(c.Id), label: `${c.CampaignCode} - ${c.Name}${c.PlatformId ? ` (Platform ${c.PlatformId})` : ""}` }));
  } catch { return []; }
}
async function fetchAdOptions(): Promise<{ value: string; label: string }[]> {
  try {
    const res = await fetchWithAuth("/api/sa/ads/dropdown");
    if (!res.ok) return [];
    const data: { Id: number; Name: string; CampaignName?: string; PlatformName?: string }[] = await res.json();
    return data.map((a) => ({ value: String(a.Id), label: `${a.Name}${a.CampaignName ? ` - ${a.CampaignName}` : ""}${a.PlatformName ? ` (${a.PlatformName})` : ""}` }));
  } catch { return []; }
}
async function fetchChannelPartnerOptions(): Promise<{ value: string; label: string }[]> {
  try {
    const res = await fetchWithAuth("/api/sa/channel-partners");
    if (!res.ok) return [];
    const data: { Id: number; Name: string; PartnerCode?: string }[] = await res.json();
    return data.map((cp) => ({ value: String(cp.Id), label: cp.PartnerCode ? `${cp.PartnerCode} - ${cp.Name}` : cp.Name }));
  } catch { return []; }
}

// Sections -> MasterPage shows the form as tabs instead of one long scroll.
// Also read by a lead's own page, so both forms have the same fields.
export const fields: FieldDef[] = [
  { name: "_customer", label: "Customer", type: "section" },
  { name: "CustomerName", label: "Customer Name", type: "text", required: true },
  { name: "Mobile", label: "Mobile Number", type: "text", required: true, placeholder: "98765 43210, or +971 50 123 4567 from abroad" },
  { name: "AltMobile", label: "Other Mobile", type: "text" },
  { name: "Email", label: "Email", type: "text" },
  { name: "DateGenerated", label: "Received On", type: "date" },
  { name: "CustomerRemarks", label: "What the customer said", type: "textarea", fullWidth: true },

  { name: "_need", label: "Requirement", type: "section" },
  { name: "BudgetMin", label: "Budget From", type: "number", prefix: "₹" },
  { name: "BudgetMax", label: "Budget To", type: "number", prefix: "₹" },
  // From the masters: unit kinds (Unit Master › Unit kinds) and layouts (Unit Composition).
  { name: "PropertyType", label: "Property Type", type: "select", asyncOptions: async () => (await fetchUnitOptions()).kinds.map((k) => ({ value: k.Name, label: k.Name })) },
  { name: "BhkPreference", label: "BHK", type: "select", asyncOptions: async () => (await fetchUnitOptions()).layouts.map((l) => ({ value: l, label: l })) },
  { name: "PreferredLocation", label: "Preferred Location", type: "text" },
  { name: "PurchaseTimeline", label: "Buying When", type: "select", options: ["Immediate","3Months","6Months","1Year","JustExploring"] },

  { name: "_owner", label: "Stage & Owner", type: "section" },
  { name: "Status", label: "Stage", type: "select", defaultValue: "New",
    optionsProvider: (_rows, editingId) => (editingId ? LEAD_STATUS_KEYS : LEAD_START_KEYS).map((k) => ({ value: k, label: stageLabel(k) })) },
  { name: "Classification", label: "Interest", type: "select", options: LEAD_CLASSIFICATIONS },
  { name: "AssignedTeamLeadId", label: "Team Lead", type: "select", asyncOptions: fetchTeamLeadOptions },
  { name: "AssignedSalespersonId", label: "Salesperson", type: "select", asyncOptions: fetchSalespersonOptions },

  { name: "_source", label: "Source", type: "section" },
  { name: "SourceType", label: "How they came", type: "select", asyncOptions: async () => LEAD_SOURCES },
  { name: "PlatformId", label: "Platform", type: "select", asyncOptions: fetchPlatformOptions },
  { name: "CampaignId", label: "Campaign", type: "select", asyncOptions: fetchCampaignOptions },
  { name: "AdId", label: "Ad", type: "select", asyncOptions: fetchAdOptions },
  { name: "ChannelPartnerId", label: "Channel Partner", type: "select", asyncOptions: fetchChannelPartnerOptions },

  { name: "_tracking", label: "Tracking", type: "section" },
  { name: "ExternalLeadId", label: "External Lead ID", type: "text" },
  { name: "LeadFormName", label: "Lead Form Name", type: "text" },
  { name: "SourceCampaignName", label: "Source Campaign Name", type: "text" },
  { name: "SourceAdName", label: "Source Ad Name", type: "text" },
  { name: "SourcePlacement", label: "Source Placement", type: "text" },
  { name: "LeadCaptureUrl", label: "Lead Capture URL", type: "text" },
  { name: "UtmSource", label: "UTM Source", type: "text" },
  { name: "UtmMedium", label: "UTM Medium", type: "text" },
  { name: "UtmCampaign", label: "UTM Campaign", type: "text" },
  { name: "UtmContent", label: "UTM Content", type: "text" },
  { name: "UtmTerm", label: "UTM Term", type: "text" },
  { name: "CapturedAt", label: "Captured At", type: "date" },
];

// The lead form's source fields, reused by Import from file to tag a whole file at once.
export const IMPORT_SOURCE_FIELDS = fields.filter((f) => ["SourceType", "PlatformId", "CampaignId", "AdId", "ChannelPartnerId"].includes(f.name));
// Offered as a dropdown in the import template.
export const IMPORT_LIST_FIELDS = fields.filter((f) => ["PropertyType", "BhkPreference"].includes(f.name));

const exportColumns: ExportColumn[] = [
  { header: "Lead ID", accessor: "LeadUid" },
  { header: "Customer Name", accessor: "CustomerName" },
  { header: "Mobile", accessor: "Mobile" },
  { header: "Email", accessor: "Email" },
  { header: "Source", accessor: "PlatformName" },
  { header: "Source Type", accessor: "SourceType" },
  { header: "Channel Partner", accessor: "ChannelPartnerName" },
  { header: "Campaign", accessor: "CampaignName" },
  { header: "Ad Set", accessor: "AdSetName" },
  { header: "Ad", accessor: "AdName" },
  { header: "Facebook Campaign ID", accessor: "ExternalCampaignId" },
  { header: "Facebook Ad Set ID", accessor: "ExternalAdSetId" },
  { header: "Facebook Ad ID", accessor: "ExternalAdId" },
  { header: "External Lead ID", accessor: "ExternalLeadId" },
  { header: "Lead Form", accessor: "LeadFormName" },
  { header: "Source Campaign Name", accessor: "SourceCampaignName" },
  { header: "Source Ad Name", accessor: "SourceAdName" },
  { header: "Source Placement", accessor: "SourcePlacement" },
  { header: "Lead Capture URL", accessor: "LeadCaptureUrl" },
  { header: "UTM Source", accessor: "UtmSource" },
  { header: "UTM Medium", accessor: "UtmMedium" },
  { header: "UTM Campaign", accessor: "UtmCampaign" },
  { header: "UTM Content", accessor: "UtmContent" },
  { header: "UTM Term", accessor: "UtmTerm" },
  { header: "Captured At", accessor: "CapturedAt" },
  { header: "Budget Min", accessor: "BudgetMin" },
  { header: "Budget Max", accessor: "BudgetMax" },
  { header: "Property Type", accessor: "PropertyType" },
  { header: "BHK Preference", accessor: "BhkPreference" },
  { header: "Preferred Location", accessor: "PreferredLocation" },
  { header: "Purchase Timeline", accessor: "PurchaseTimeline" },
  { header: "Lead Score", accessor: "LeadScore" },
  { header: "Date Generated", accessor: "DateGenerated" },
  { header: "Status", accessor: "Status" },
  { header: "Classification", accessor: "Classification" },
  { header: "Team Lead", accessor: "TeamLeadName" },
  { header: "Salesperson", accessor: "SalespersonName" },
];

const fmtWhen = (d: unknown) =>
  d ? new Date(String(d)).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "—";

// A lead as GET /api/sa/leads/list sends it: empty fields are left out.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Lead = ActionLead & Record<string, any>;
interface LeadList { rows: Lead[]; total: number; everyStage: number; stages: Record<string, number>; figures: Record<string, number | null> }

/** A lead as the form, the details panel and the export read it. */
const toRecord = (l: Lead): RecordWithId => ({

    _id: String(l.Id),
    LeadUid: l.LeadUid ?? "",
    CustomerName: l.CustomerName ?? "",
    Mobile: l.Mobile ?? "",
    AltMobile: l.AltMobile ?? "",
    Email: l.Email ?? "",
    DateGenerated: l.DateGenerated ? String(l.DateGenerated).slice(0, 10) : "",
    PlatformId: String(l.PlatformId ?? ""),
    PlatformName: l.PlatformName ?? "",
    SourceType: l.SourceType ?? "",
    ChannelPartnerId: String(l.ChannelPartnerId ?? ""),
    ChannelPartnerName: l.ChannelPartnerName ?? "",
    CampaignId: String(l.CampaignId ?? ""),
    CampaignName: l.CampaignName ?? "",
    AdId: String(l.AdId ?? ""),
    AdName: l.AdName ?? "",
    AdSetName: l.AdSetName ?? "",
    ExternalCampaignId: l.ExternalCampaignId ?? "",
    ExternalAdSetId: l.ExternalAdSetId ?? "",
    ExternalAdId: l.ExternalAdId ?? "",
    ExternalLeadId: l.ExternalLeadId ?? "",
    LeadFormName: l.LeadFormName ?? "",
    SourceCampaignName: l.SourceCampaignName ?? "",
    SourceAdName: l.SourceAdName ?? "",
    SourcePlacement: l.SourcePlacement ?? "",
    LeadCaptureUrl: l.LeadCaptureUrl ?? "",
    UtmSource: l.UtmSource ?? "",
    UtmMedium: l.UtmMedium ?? "",
    UtmCampaign: l.UtmCampaign ?? "",
    UtmContent: l.UtmContent ?? "",
    UtmTerm: l.UtmTerm ?? "",
    CapturedAt: l.CapturedAt ? String(l.CapturedAt).slice(0, 10) : "",
    Status: l.Status ?? "New",
    Classification: l.Classification ?? "",
    BudgetMin: l.BudgetMin ?? "",
    BudgetMax: l.BudgetMax ?? "",
    PropertyType: l.PropertyType ?? "",
    BhkPreference: l.BhkPreference ?? "",
    PreferredLocation: l.PreferredLocation ?? "",
    PurchaseTimeline: l.PurchaseTimeline ?? "",
    LastActivityAt: l.LastActivityAt ? String(l.LastActivityAt).slice(0, 10) : "",
    LeadScore: l.LeadScore ?? 0,
    ReadyForCrm: Boolean(l.ReadyForCrm),
    CustomerRemarks: l.CustomerRemarks ?? "",
    AssignedTeamLeadId: String(l.AssignedTeamLeadId ?? ""),
    TeamLeadName: l.TeamLeadName ?? "",
    AssignedSalespersonId: String(l.AssignedSalespersonId ?? ""),
    SalespersonName: l.SalespersonName ?? "",
    FollowupCustomerId: l.CrmApplicationId ?? "",
    BookingId: l.CrmBookingId ?? "",
});

const toPayload = (r: Record<string, any>) => ({
  CustomerName: r.CustomerName?.trim() || null,
  Mobile: r.Mobile?.trim() || null,
  AltMobile: r.AltMobile || null,
  Email: r.Email || null,
  DateGenerated: r.DateGenerated || null,
  PlatformId: r.PlatformId ? parseInt(r.PlatformId) : null,
  SourceType: r.SourceType || null,
  ChannelPartnerId: r.ChannelPartnerId ? parseInt(r.ChannelPartnerId) : null,
  CampaignId: r.CampaignId ? parseInt(r.CampaignId) : null,
  AdId: r.AdId ? parseInt(r.AdId) : null,
  ExternalLeadId: r.ExternalLeadId || null,
  LeadFormName: r.LeadFormName || null,
  SourceCampaignName: r.SourceCampaignName || null,
  SourceAdName: r.SourceAdName || null,
  SourcePlacement: r.SourcePlacement || null,
  LeadCaptureUrl: r.LeadCaptureUrl || null,
  UtmSource: r.UtmSource || null,
  UtmMedium: r.UtmMedium || null,
  UtmCampaign: r.UtmCampaign || null,
  UtmContent: r.UtmContent || null,
  UtmTerm: r.UtmTerm || null,
  CapturedAt: r.CapturedAt || null,
  Status: r.Status || "New",
  Classification: r.Classification || null,
  BudgetMin: r.BudgetMin !== "" && r.BudgetMin != null ? parseFloat(r.BudgetMin) : null,
  BudgetMax: r.BudgetMax !== "" && r.BudgetMax != null ? parseFloat(r.BudgetMax) : null,
  PropertyType: r.PropertyType || null,
  BhkPreference: r.BhkPreference || null,
  PreferredLocation: r.PreferredLocation || null,
  PurchaseTimeline: r.PurchaseTimeline || null,
  CustomerRemarks: r.CustomerRemarks || null,
  AssignedTeamLeadId: r.AssignedTeamLeadId ? parseInt(r.AssignedTeamLeadId) : null,
  AssignedSalespersonId: r.AssignedSalespersonId ? parseInt(r.AssignedSalespersonId) : null,
});

/** Everything kept on a lead, for the details panel. */
const DETAILS: { key: string; label: string; render?: (v: unknown) => React.ReactNode }[] = [
  { key: "LeadUid", label: "Lead ID" },
  { key: "CustomerName", label: "Customer Name" },
  { key: "Mobile", label: "Mobile" },
  { key: "AltMobile", label: "Alternate Mobile" },
  { key: "Email", label: "Email" },
  { key: "PlatformName", label: "Source Platform" },
  { key: "SourceType", label: "Source Type", render: (v) => <p className="text-sm">{sourceLabel(v)}</p> },
  { key: "ChannelPartnerName", label: "Channel Partner" },
  { key: "CampaignName", label: "Campaign" },
  { key: "AdSetName", label: "Ad Set" },
  { key: "AdName", label: "Advertisement" },
  { key: "ExternalCampaignId", label: "Facebook Campaign ID" },
  { key: "ExternalAdSetId", label: "Facebook Ad Set ID" },
  { key: "ExternalAdId", label: "Facebook Ad ID" },
  { key: "ExternalLeadId", label: "External Lead ID" },
  { key: "LeadFormName", label: "Lead Form Name" },
  { key: "SourceCampaignName", label: "Source Campaign Name" },
  { key: "SourceAdName", label: "Source Ad Name" },
  { key: "SourcePlacement", label: "Source Placement" },
  { key: "LeadCaptureUrl", label: "Lead Capture URL" },
  { key: "UtmSource", label: "UTM Source" },
  { key: "UtmMedium", label: "UTM Medium" },
  { key: "UtmCampaign", label: "UTM Campaign" },
  { key: "UtmContent", label: "UTM Content" },
  { key: "UtmTerm", label: "UTM Term" },
  { key: "CapturedAt", label: "Captured At" },
  { key: "DateGenerated", label: "Date Generated" },
  { key: "Status", label: "Stage", render: (v) => StageCell(v) },
  { key: "Classification", label: "Interest", render: (v) => (v ? <StatusBadge status={String(v)} /> : <p className="text-sm">—</p>) },
  { key: "LeadScore", label: "Lead Score" },
  { key: "BudgetMin", label: "Budget From", render: MoneyView },
  { key: "BudgetMax", label: "Budget To", render: MoneyView },
  { key: "PropertyType", label: "Property Type" },
  { key: "BhkPreference", label: "BHK Preference" },
  { key: "PreferredLocation", label: "Preferred Location" },
  { key: "PurchaseTimeline", label: "Purchase Timeline" },
  { key: "LastActivityAt", label: "Last Activity" },
  { key: "TeamLeadName", label: "Team Lead" },
  { key: "SalespersonName", label: "Salesperson" },
  { key: "FollowupCustomerId", label: "CRM Application ID" },
  { key: "BookingId", label: "Booking ID" },
  { key: "CustomerRemarks", label: "Remarks" },
];

// The figures above the list; the keys are the server's (LEAD_FIGURES in backend/routes/saLeads.js).
const FIGURES: { key: string; label: string; tone: string }[] = [
  { key: "Overdue", label: "Overdue calls", tone: "text-red-300" },
  { key: "Today", label: "Calls today", tone: "text-amber-300" },
  { key: "Never", label: "Never contacted", tone: "text-red-300" },
  { key: "Hot", label: "Hot", tone: "text-white" },
  { key: "NotGiven", label: "Not given out", tone: "text-amber-300" },
  { key: "Ready", label: "Ready for CRM", tone: "text-emerald-300" },
];
const CRM_FILTERS = [{ key: "app", label: "In CRM App", figure: "InCrm" }, { key: "booked", label: "Booked", figure: "Booked" }];
const SORTS = [["next", "Next call: earliest"], ["newest", "Newest first"], ["score", "Highest score"], ["budget", "Highest budget"], ["name", "Name A to Z"]];
const LAKH = 100_000;
/** "from-to" in rupees; an open end is left empty. */
const BUDGETS = [[0, 50], [50, 100], [100, 200], [200, 0]].map(([from, to]) => ({
  value: `${from ? from * LAKH : ""}-${to ? to * LAKH : ""}`,
  label: !from ? `Up to ${rupees(to * LAKH)}` : !to ? `Above ${rupees(from * LAKH)}` : `${rupees(from * LAKH)} – ${rupees(to * LAKH)}`,
}));
// Filters that come with a link from Campaigns, a report or the dashboard: how far the lead got, its ad, the days it came.
const LINKED = ["result", "ad", "adset", "team", "reason", "from", "to", "bookedFrom", "bookedTo", "lostFrom", "lostTo", "source", "home", "partner", "project", "firstCall"];
// Figures only the Dashboard opens: they have no button above the list.
const LINKED_FIGURES: Record<string, string> = { OpenLeads: "Open leads", GoingCold: "Interested, going cold", NotCalled: "Never called" };
const FIRST_CALLS: Record<string, string> = { quick: "Called quickly", day: "Called the same day", days: "Called in the next days", later: "Called late", never: "Never called" };
const RESULTS: Record<string, string> = { Reached: "Spoken to", Visited: "Visited", Booked: "Booked", Cancelled: "Booking cancelled", Lost: "Lost", Poor: "Poor leads" };
const FILTER_KEYS = ["q", "stage", "crm", "figure", "interest", "salesperson", "campaign", "budget", ...LINKED];

const isClosed = (l: Lead) => LEAD_CLOSED_STATUSES.includes(l.Status);
const nameOf = (l: Lead) => l.CustomerName || l.LeadUid || "Lead";

const inCrm = (l: Lead) => (l.CrmBookingId ? "Booked" : l.CrmApplicationId ? "In CRM App" : l.Status === "Converted" ? "In CRM Leads Pool" : "");

const LeadName: React.FC<{ l: Lead }> = ({ l }) => (
  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
    <Link to={leadPath(l.Id)} className="font-semibold text-foreground hover:text-primary hover:underline">{nameOf(l)}</Link>
    {l.Classification && <span className={`rounded-md border px-1.5 py-px text-[0.6875rem] font-medium whitespace-nowrap ${getStatusClasses(l.Classification)}`}>{getStatusLabel(l.Classification)}</span>}
  </div>
);
const Wants: React.FC<{ l: Lead }> = ({ l }) => (
  <>
    <p className={budgetText(l) ? "font-semibold tabular-nums" : "text-muted-foreground"}>{budgetText(l) || "Budget not known"}</p>
    <p className="text-xs text-muted-foreground">{[l.BhkPreference || l.PropertyType, l.PreferredLocation].filter(Boolean).join(" · ")}</p>
  </>
);
const NextCall: React.FC<{ l: Lead }> = ({ l }) => {
  const n = nextCall(l);
  return (
    <>
      {n.text && <p className={`font-medium ${n.tone}`}>{n.text}</p>}
      <p className="text-xs text-muted-foreground line-clamp-2">{n.note}</p>
    </>
  );
};

/** A team lead asks for their leads to go to another team; the request waits for approval. */
const TransferDialog: React.FC<{ leads: Lead[]; onClose: () => void; onDone: () => void }> = ({ leads, onClose, onDone }) => {
  const { currentUser } = useAuth();
  const qc = useQueryClient();
  const { data: users = [] } = useSalesUsers();
  const [to, setTo] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    try {
      await send("/api/sa/lead-transfers", "POST", { ToTeamLeadId: Number(to), LeadIds: leads.map((l) => l.Id), RequestNotes: notes || null }, "Couldn't send the request.");
      toast.success("Transfer request submitted. Waiting for admin approval.");
      onDone();
      onClose();
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setSaving(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle className="font-heading text-base">Request Lead Transfer</DialogTitle></DialogHeader>
        <Labelled text="Transfer To Team Lead">
          <SearchableNativeSelect value={to} onChange={(e) => setTo(e.target.value)} className={inputCls}>
            <option value="">Select destination TL...</option>
            {users.filter((u) => u.role === "sales_team_lead" && u.Id !== Number(currentUser?.id)).map((u) => <option key={u.Id} value={u.Id}>{u.Name}</option>)}
          </SearchableNativeSelect>
        </Labelled>
        <Labelled text="Notes (optional)"><input value={notes} onChange={(e) => setNotes(e.target.value)} className={inputCls} placeholder="Reason for transfer..." /></Labelled>
        <ul className="max-h-48 overflow-y-auto divide-y divide-border rounded-lg border border-border">
          {leads.map((l) => <li key={l.Id} className="flex justify-between gap-3 px-3 py-2 text-sm"><span>{nameOf(l)}</span><span className="text-xs text-muted-foreground tabular-nums">{l.Mobile}</span></li>)}
        </ul>
        <div className="flex justify-end gap-2 pt-2 border-t border-border">
          <button type="button" onClick={onClose} className={leadBtn}>Cancel</button>
          <button type="button" onClick={submit} disabled={saving || !to} className="px-4 py-1.5 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">
            {saving ? "Submitting..." : `Submit Request (${plural(leads.length, "lead")})`}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

type Open =
  | { what: "give" | "move" | "message" | "transfer"; leads: Lead[]; bulk?: boolean }
  | { what: "visit" | "crm" | "log" | "history" | "details"; leads: [Lead] };

const SaLeadManagement: React.FC = () => {
  usePageRights("sa-leads");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { currentUser, canDoAction } = useAuth();
  const isTL = currentUser?.role === "sales_team_lead";
  const isSalesperson = currentUser?.role === "sales_person";
  const canCreate = canDoAction("sa-leads", "create");
  const canEdit = canDoAction("sa-leads", "edit");
  const canGive = canEdit && !isSalesperson;
  const canNote = canDoAction("sa-lead-activities", "create");
  const canVisit = canDoAction("sa-site-visits", "create");
  const canPick = canGive || canNote || isTL;

  const { params, get, change, typed, setTyped } = useAddressFilters();
  const only = (patch: Record<string, string>) => { setTyped(patch.q ?? ""); change({ ...Object.fromEntries(FILTER_KEYS.map((k) => [k, ""])), ...patch }); };
  const [showFilters, setShowFilters] = useState(false);
  const [picked, setPicked] = useState<Map<number, Lead>>(new Map());
  const [open, setOpen] = useState<Open | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [form, setForm] = useState<{ lead?: Lead; partner?: string } | null>(null);
  const formRef = useRef<HTMLDivElement>(null);
  // Channel Partners opens a new lead with its partner chosen.
  const addFor = get("addFor");
  useEffect(() => {
    if (!addFor) return;
    if (canCreate) setForm(addFor === "new" ? {} : { partner: addFor }); // "new": Add lead on the Stage Board
    change({ addFor: "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addFor]);
  const formFields = useMemo(() => fields.map((x) => {
    if (x.name !== "ChannelPartnerId") return x;
    const id = String(form?.lead?.ChannelPartnerId ?? "");
    // A lead keeps a partner you have stopped working with.
    const asyncOptions = async () => { const o = await fetchChannelPartnerOptions(); return !id || o.some((p) => p.value === id) ? o : [{ value: id, label: String(form?.lead?.ChannelPartnerName ?? id) }, ...o]; };
    return { ...x, asyncOptions, ...(form?.partner && { defaultValue: form.partner }) };
  }), [form]);
  useEffect(() => { if (form) formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [form]);

  const page = Math.max(Number(get("page")) || 1, 1);
  const pageSize = Number(get("pageSize")) || 25;
  const filters = useMemo(() => {
    const out = new URLSearchParams();
    for (const k of [...FILTER_KEYS, "sort"]) {
      const v = params.get(k);
      if (!v) continue;
      if (k !== "budget") { out.set(k, v); continue; }
      const [from, to] = v.split("-");
      if (from) out.set("budgetFrom", from);
      if (to) out.set("budgetTo", to);
    }
    return out.toString();
  }, [params]);
  const load = (query: string) => fetchLeadList<LeadList>(query);
  const { data, error, isLoading, isFetching, dataUpdatedAt, refetch } = useQuery({
    queryKey: ["sa-lead-list", filters, page, pageSize],
    queryFn: () => load(`${filters}&page=${page}&pageSize=${pageSize}`),
    staleTime: 30_000, placeholderData: keepPreviousData,
  });
  // The last lead of the last page may have moved out of the filter.
  useEffect(() => {
    if (data && !isFetching && data.total > 0 && !data.rows.length) change({ page: String(Math.ceil(data.total / pageSize)) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, isFetching]);

  const salespeople = useSalespeople(!isSalesperson);
  const { data: campaigns = [] } = useCampaignNames();
  const { data: pendingTransfers = 0 } = useQuery<number>({
    queryKey: ["sa-my-transfer-requests"],
    queryFn: async () => { const r = await fetchWithAuth("/api/sa/lead-transfers?pageSize=1"); return r.ok ? (await r.json()).figures.Pending : 0; },
    staleTime: 60_000, enabled: isTL,
  });
  const historyOf = open?.what === "history" ? open.leads[0].Id : null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: auditLog = [] } = useQuery<any[]>({
    queryKey: ["sa-lead-audit", historyOf],
    queryFn: async () => { const r = await fetchWithAuth(`${API}/${historyOf}/audit`); return r.ok ? r.json() : []; },
    enabled: !!historyOf, staleTime: 0,
  });

  const saveForm = async (event: DataChangeEvent) => {
    if (event.action === "add") await send(API, "POST", toPayload(event.record), "Couldn't add the lead.");
    if (event.action === "update") await send(`${API}/${event.id}`, "PUT", toPayload(event.record), "Couldn't update the lead.");
    await refreshSa(queryClient);
  };
  const sendToCrm = async (lead: Lead) => {
    try {
      const res = await fetchWithAuth(`${API}/${lead.Id}/promote-followup`, { method: "POST" });
      const answer = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(answer.error || "Couldn't send the lead to CRM.");
      toast.success(answer.message || "Lead sent to CRM");
      await refreshSa(queryClient);
    } catch (e) { toast.error(translateError((e as Error).message)); }
  };

  const rows = data?.rows ?? [];
  const f = data?.figures;
  const chosen = [...picked.values()];
  const openChosen = chosen.filter((l) => !isClosed(l));
  const allPicked = rows.length > 0 && rows.every((l) => picked.has(l.Id));
  const pick = (list: Lead[], on: boolean) => setPicked((now) => {
    const next = new Map(now);
    list.forEach((l) => (on ? next.set(l.Id, l) : next.delete(l.Id)));
    return next;
  });
  const tick = (l: Lead) => canPick && (
    <input type="checkbox" checked={picked.has(l.Id)} onChange={(e) => pick([l], e.target.checked)} aria-label={`Select ${nameOf(l)}`} className="h-4 w-4 accent-primary" />
  );
  const filtersOn = ["interest", "salesperson", "campaign", "budget"].filter((k) => get(k)).length;
  const anyFilter = FILTER_KEYS.some((k) => get(k));

  const menu = (l: Lead, className = "") => {
    const closed = isClosed(l);
    const item = (show: unknown, text: string, onSelect: () => void) => show ? <DropdownMenuItem onSelect={onSelect}>{text}</DropdownMenuItem> : null;
    return (
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger aria-label={`More for ${nameOf(l)}`} title="More" className={`${leadBtn} ${className}`}><MoreHorizontal size={15} /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {item(l.ReadyForCrm && !l.CrmApplicationId, "Send to CRM", () => setOpen({ what: "crm", leads: [l] }))}
          {item(l.CrmApplicationId, "Open in CRM", () => window.open("/crm/applications", "_blank"))}
          {item(!closed && canVisit, "Schedule a visit", () => setOpen({ what: "visit", leads: [l] }))}
          {item(!closed && canNote, "Move next call", () => setOpen({ what: "move", leads: [l] }))}
          {item(!closed && canGive, l.AssignedSalespersonId ? "Change salesperson" : "Give to a salesperson", () => setOpen({ what: "give", leads: [l] }))}
          {item(canNote, "Calls and messages", () => setOpen({ what: "log", leads: [l] }))}
          <DropdownMenuSeparator />
          {item(canEdit, "Edit lead", () => setForm({ lead: l }))}
          {item(true, "All details", () => setOpen({ what: "details", leads: [l] }))}
          {item(true, "Change history", () => setOpen({ what: "history", leads: [l] }))}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };
  const giveButton = (l: Lead) => canGive && !isClosed(l) && !l.AssignedSalespersonId && (
    <button type="button" onClick={() => setOpen({ what: "give", leads: [l] })} className={`${leadBtn} whitespace-nowrap`}><UserPlus size={13} /> Give to</button>
  );

  const columns: ColumnDef<Lead, unknown>[] = [
    ...(canPick ? [{ id: "pick", size: 44, header: () => <input type="checkbox" checked={allPicked} onChange={(e) => pick(rows, e.target.checked)} aria-label="Select this page" className="h-4 w-4 accent-primary" />, cell: ({ row }) => tick(row.original) } as ColumnDef<Lead, unknown>] : []),
    { id: "lead", header: "Lead", size: 165, cell: ({ row: { original: l } }) => <><LeadName l={l} /><p className="text-xs text-muted-foreground tabular-nums">{l.Mobile || l.LeadUid}</p></> },
    { id: "wants", header: "Wants", size: 150, cell: ({ row }) => <Wants l={row.original} /> },
    { id: "stage", header: "Stage", size: 125, cell: ({ row: { original: l } }) => <>{StageCell(l.Status)}<p className="text-xs text-muted-foreground">{inCrm(l) || <>Score <span className="tabular-nums">{l.LeadScore ?? 0}</span></>}</p></> },
    { id: "next", header: "Next call", size: 150, cell: ({ row }) => <NextCall l={row.original} /> },
    { id: "with", header: "With", size: 125, cell: ({ row: { original: l } }) => <><p className={l.SalespersonName ? "" : "font-medium text-amber-600"}>{l.SalespersonName || "Not given out"}</p>{l.TeamLeadName && <p className="text-xs text-muted-foreground">TL {l.TeamLeadName}</p>}</> },
    { id: "actions", header: "Actions", size: 194, cell: ({ row: { original: l } }) => (
      <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
        {giveButton(l) || <LeadActionButtons lead={l} compact />}
        {menu(l, "w-9 !px-0")}
      </div>
    ) },
  ].map((c) => ({ ...c, enableSorting: false }) as ColumnDef<Lead, unknown>);

  const phoneCard = (l: Lead) => {
    const n = nextCall(l);
    return (
      <div className="rounded-xl border border-border bg-card p-3.5 space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">{canPick && <span className="mt-0.5">{tick(l)}</span>}<LeadName l={l} /></div>
          <span className="shrink-0">{StageCell(l.Status)}</span>
        </div>
        <p className="text-sm">{[budgetText(l), l.BhkPreference || l.PropertyType, l.PreferredLocation].filter(Boolean).join(" · ") || "Budget not known"}</p>
        <p className="text-sm text-muted-foreground line-clamp-2">{n.text && <span className={`font-medium ${n.tone}`}>{n.text}</span>}{n.text && " · "}{n.note}</p>
        <p className="text-xs text-muted-foreground">{[l.SalespersonName || "Not given out", l.TeamLeadName && `TL ${l.TeamLeadName}`, inCrm(l)].filter(Boolean).join(" · ")}</p>
        {giveButton(l) && <div className="grid [&>*]:min-h-11">{giveButton(l)}</div>}
        <div className="flex gap-1.5 [&>*]:min-h-11 [&>*]:flex-1 [&>*]:!px-1.5 [&>*]:whitespace-nowrap">
          <LeadActionButtons lead={l} closed />
          {menu(l, "max-w-11")}
        </div>
      </div>
    );
  };

  const select = (key: string, all: string, options: { value: string; label: string }[]) => (
    <select value={get(key)} onChange={(e) => change({ [key]: e.target.value })} aria-label={all}
      className={`min-h-9 min-w-0 rounded-lg border bg-background px-2 text-xs sm:max-w-[11rem] ${get(key) ? "border-primary text-primary" : "border-border text-foreground"}`}>
      <option value="">{all}</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
  const chip = (on: boolean) => `shrink-0 inline-flex items-center gap-1.5 min-h-8 px-2.5 rounded-lg text-xs border ${on ? "bg-primary/10 border-primary/30 text-primary font-medium" : "border-border text-foreground hover:bg-muted"}`;
  const close = () => setOpen(null);
  const done = () => { if (open && "bulk" in open && open.bulk) setPicked(new Map()); };

  return (
    <SalesAutoShell breadcrumbs={["Sales Automation", "Leads", "All Leads"]} title="All leads"
      action={
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <RefreshButton dataUpdatedAt={dataUpdatedAt} isFetching={isFetching} onRefresh={refetch} />
          {canCreate && <button type="button" onClick={() => setImportOpen(true)} className={leadBtn}><Upload size={13} /> Import</button>}
          <ExportMenu data={rows} fetchData={async () => (await load(`${filters}&all=1`)).rows.map(toRecord)} columns={exportColumns} title="Lead Management" filename="lead-management" disabled={!data?.total} />
          <button type="button" onClick={() => window.print()} className={`${leadBtn} max-sm:hidden`}><Printer size={13} /> Print</button>
          <Link to="/sales-automation/pipeline" className={leadBtn}><Kanban size={13} /> Stage board</Link>
          {isTL && (
            <>
              <button type="button" onClick={() => (chosen.length ? setOpen({ what: "transfer", leads: chosen, bulk: true }) : toast.info("Tick the leads to transfer first."))} className={leadBtn}><ArrowRightLeft size={13} /> Transfer Leads</button>
              <Link to="/sales-automation/lead-transfers" className={leadBtn}><Clock size={13} /> My Transfer Requests{pendingTransfers > 0 && <span className="text-amber-600">{pendingTransfers} pending</span>}</Link>
            </>
          )}
          {canCreate && <button type="button" onClick={() => setForm({})} className="inline-flex items-center gap-1.5 min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white"><Plus size={14} /> Add lead</button>}
        </div>
      }>
      <style>{`@media print { nav, header, aside, .print\\:hidden { display: none !important; } }`}</style>

      {form && (
        <div ref={formRef} className="scroll-mt-20">
          <MasterPage key={form.lead?.Id ?? "new"} title="Lead" fields={formFields} columns={[]} gridCols={3} hideTable
            canCreate={canCreate} canEdit={canEdit} canDelete={false /* leads are a permanent record: edited, never deleted */}
            initialData={form.lead ? [toRecord(form.lead)] : []} requestEditId={form.lead ? String(form.lead.Id) : null} requestEditKey={form.lead?.Id ?? null}
            onDataEvent={saveForm} onFormClose={() => setForm(null)} />
        </div>
      )}

      {f && (
        <div className="rounded-xl bg-slate-900 text-white border border-slate-700 p-4 sm:p-5 flex flex-wrap items-center gap-x-8 gap-y-4">
          <div>
            <p className="text-lg font-semibold">{plural(f.OpenLeads ?? 0, "open lead")}</p>
            <p className="text-sm text-slate-300">Budget of open leads {rupees(f.OpenBudget ?? 0)}</p>
          </div>
          <div className="grid grid-cols-3 sm:flex sm:flex-wrap gap-2 w-full sm:w-auto sm:flex-1 lg:justify-end">
            {FIGURES.filter((x) => x.key !== "NotGiven" || !isSalesperson).map((x) => {
              const on = get("figure") === x.key;
              return (
                <button key={x.key} type="button" aria-pressed={on} onClick={() => only(on ? {} : { figure: x.key })}
                  className={`text-left rounded-lg px-3 py-2 border ${on ? "border-white bg-slate-800" : "border-slate-700 hover:bg-slate-800"}`}>
                  <span className={`block text-xl font-semibold tabular-nums ${f[x.key] ? x.tone : "text-slate-400"}`}>{f[x.key] ?? 0}</span>
                  <span className="block text-xs text-slate-300">{x.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <section className="rounded-xl border border-border bg-card overflow-hidden">
        <div className="p-3 sm:p-4 space-y-3 border-b border-border print:hidden">
          <div className="flex gap-1.5 overflow-x-auto sm:flex-wrap thin-scroll">
            <button type="button" aria-pressed={!get("stage")} onClick={() => change({ stage: "" })} className={chip(!get("stage"))}>All <span className="tabular-nums opacity-70">{data?.everyStage ?? ""}</span></button>
            {LEAD_STAGES.map((s) => (
              <button key={s.key} type="button" aria-pressed={get("stage") === s.key} title={s.hint} onClick={() => change({ stage: get("stage") === s.key ? "" : s.key })} className={chip(get("stage") === s.key)}>
                <span className="w-2 h-2 rounded-full" style={{ background: s.hex }} />{s.label} <span className="tabular-nums opacity-70">{data?.stages[s.key] ?? 0}</span>
              </button>
            ))}
            <span className="shrink-0 w-px my-1 bg-border" />
            {CRM_FILTERS.map((c) => (
              <button key={c.key} type="button" aria-pressed={get("crm") === c.key} onClick={() => change({ crm: get("crm") === c.key ? "" : c.key })} className={chip(get("crm") === c.key)}>{c.label} <span className="tabular-nums opacity-70">{f?.[c.figure] ?? 0}</span></button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative flex-1 min-w-[12rem]">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, mobile or lead ID" aria-label="Search leads" className="w-full min-h-9 rounded-lg border border-border bg-background pl-8 pr-2 text-sm" />
            </label>
            <button type="button" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)} className={`${leadBtn} sm:hidden`}><Filter size={13} /> Filters{filtersOn ? ` (${filtersOn})` : ""}</button>
            <div className={`${showFilters ? "grid grid-cols-2 w-full" : "hidden"} sm:flex sm:w-auto flex-wrap gap-2`}>
              {select("interest", "Any interest", LEAD_CLASSIFICATIONS.map((c) => ({ value: c, label: getStatusLabel(c) })))}
              {!isSalesperson && select("salesperson", "Any salesperson", salespeople.map((u) => ({ value: String(u.Id), label: u.Name })))}
              {select("campaign", "Any campaign", campaigns.map((c) => ({ value: String(c.Id), label: c.Name })))}
              {select("budget", "Any budget", BUDGETS)}
              <select value={get("sort") || "next"} onChange={(e) => change({ sort: e.target.value === "next" ? "" : e.target.value })} aria-label="Sort by" className="min-h-9 min-w-0 rounded-lg border border-border bg-background px-2 text-xs">
                {SORTS.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
              </select>
            </div>
            {anyFilter && <button type="button" onClick={() => only({})} className="inline-flex items-center gap-1 min-h-9 px-2 text-xs text-primary hover:underline"><X size={13} /> Clear</button>}
          </div>
          {(LINKED.some((k) => get(k)) || LINKED_FIGURES[get("figure")] || get("interest") === "none" || get("campaign") === "none") && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-muted-foreground">Showing</span>
              {([
                ["result", RESULTS[get("result")]], ["ad", get("ad") && (get("ad") === "none" ? "No ad" : "Leads of one ad")], ["adset", get("adset") && "Leads of one ad set"],
                ["figure", LINKED_FIGURES[get("figure")]], ["interest", get("interest") === "none" && "Not rated"], ["team", get("team") && "Leads of one team"],
                ["reason", get("reason") && (get("reason") === "none" ? "No reason given" : get("reason"))], ["lostFrom", get("lostFrom") && `Lost from ${fmtDay(get("lostFrom"))}`], ["lostTo", get("lostTo") && `Lost up to ${fmtDay(get("lostTo"))}`],
                ["source", get("source") && (get("source") === "none" ? "Source not noted" : sourceLabel(get("source")))], ["home", get("home") && (get("home") === "none" ? "Home not noted" : get("home"))],
                ["partner", get("partner") && (get("partner") === "none" ? "No channel partner" : get("partner").includes(",") ? `Leads of ${get("partner").split(",").length} channel partners` : "Leads of one channel partner")], ["campaign", get("campaign") === "none" && "No campaign"],
                ["project", get("project") && "Leads of one project"], ["firstCall", FIRST_CALLS[get("firstCall")]],
                ["bookedFrom", get("bookedFrom") && `Booked from ${fmtDay(get("bookedFrom"))}`], ["bookedTo", get("bookedTo") && `Booked up to ${fmtDay(get("bookedTo"))}`],
                ["from", get("from") && `Came from ${fmtDay(get("from"))}`], ["to", get("to") && `Came up to ${fmtDay(get("to"))}`],
              ] as const).map(([k, text]) => text && (
                <button key={k} type="button" onClick={() => change({ [k]: "" })} title="Remove this filter" className="inline-flex items-center gap-1 min-h-8 rounded-lg border border-primary bg-primary/10 px-2.5 font-medium text-primary">{text} <X size={12} /></button>
              ))}
            </div>
          )}
          {chosen.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2">
              <span className="text-sm font-semibold mr-1">{chosen.length} selected</span>
              {canGive && <button type="button" disabled={!openChosen.length} onClick={() => setOpen({ what: "give", leads: openChosen, bulk: true })} className={`${leadBtn} disabled:opacity-40`}><UserPlus size={13} /> Give to</button>}
              {canNote && <button type="button" disabled={!openChosen.length} onClick={() => setOpen({ what: "move", leads: openChosen, bulk: true })} className={`${leadBtn} disabled:opacity-40`}><CalendarClock size={13} /> Move next call</button>}
              {canNote && <button type="button" onClick={() => setOpen({ what: "message", leads: chosen, bulk: true })} className={leadBtn}><Send size={13} /> Message</button>}
              {isTL && <button type="button" onClick={() => setOpen({ what: "transfer", leads: chosen, bulk: true })} className={leadBtn}><ArrowRightLeft size={13} /> Request transfer</button>}
              {openChosen.length < chosen.length && <span className="text-xs text-muted-foreground">{plural(chosen.length - openChosen.length, "finished lead")} can't be given or moved</span>}
              <button type="button" onClick={() => setPicked(new Map())} className="ml-auto text-xs text-primary hover:underline">Clear selection</button>
            </div>
          )}
        </div>
        {error && !data ? <p className="p-6 text-sm text-red-600">{(error as Error).message}</p> : (
          <DataTable data={rows} columns={columns} searchable={false} loading={isLoading} getRowId={(l) => String(l.Id)}
            onRowClick={(row) => navigate(leadPath(row.original.Id))} rowClassName={(row) => (picked.has(row.original.Id) ? "bg-primary/5" : "")}
            mobileCardRenderer={phoneCard} emptyMessage={anyFilter ? "No leads match these filters." : "No leads yet."} pageSizeOptions={[25, 50, 100, 200]}
            serverPagination={{ page, pageSize, total: data?.total ?? 0, onPageChange: (n) => change({ page: n > 1 ? String(n) : "" }), onPageSizeChange: (n) => change({ pageSize: n === 25 ? "" : String(n) }) }} />
        )}
      </section>

      {open?.what === "give" && <OwnerDialog leads={open.leads as (Lead & { AssignedSalespersonId?: number })[]} onClose={close} onDone={done} />}
      {open?.what === "move" && <RescheduleDialog items={open.leads.map((l) => ({ kind: "lead", id: l.Id, lead: l }))} onClose={close} onDone={done} />}
      {open?.what === "message" && <MessageDialog leads={open.leads} onClose={close} onDone={done} />}
      {open?.what === "transfer" && <TransferDialog leads={open.leads} onClose={close} onDone={done} />}
      {open?.what === "visit" && <ScheduleVisitDialog lead={open.leads[0]} onClose={close} />}
      {open?.what === "crm" && <LeadConfirm title="Send to CRM" lead={open.leads[0]} onClose={close} onConfirm={() => sendToCrm(open.leads[0])} />}
      <CrmSideDrawer open={open?.what === "log"} onClose={close} title="Log or Send" subtitle={open?.leads[0].LeadUid}>
        {open?.what === "log" && <LeadInteractionPanelContent leadId={open.leads[0].Id} interest={open.leads[0].Classification} mobile={open.leads[0].Mobile} email={open.leads[0].Email} />}
      </CrmSideDrawer>
      <CrmSideDrawer open={open?.what === "details"} onClose={close} title="Lead Details" subtitle={open?.leads[0].LeadUid}>
        {open?.what === "details" && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
            {DETAILS.map((d) => {
              const v = toRecord(open.leads[0])[d.key];
              return <div key={d.key} className="min-w-0"><dt className="text-xs text-muted-foreground">{d.label}</dt><dd className="text-sm break-words">{d.render ? d.render(v) : String(v || "—")}</dd></div>;
            })}
          </dl>
        )}
      </CrmSideDrawer>
      <CrmSideDrawer open={open?.what === "history"} onClose={close} title="Audit Trail" subtitle={open?.leads[0].LeadUid}>
      {auditLog.length === 0 ? (
        <div className="p-6 text-center text-sm text-muted-foreground">No changes recorded yet</div>
      ) : (
        <table className="w-full text-sm">
          <thead className="bg-muted/20">
            <tr>
              {["Field", "Old Value", "New Value", "Changed By", "When"].map((h) => (
                <th key={h} className="p-2 text-left text-xs font-medium text-muted-foreground">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(auditLog as any[]).map((row: any) => (
              <tr key={row.Id} className="border-t border-border">
                <td className="p-2 font-medium text-foreground text-xs">{row.Field}</td>
                <td className="p-2 text-xs text-muted-foreground">{row.OldValue ?? <span className="italic opacity-50">—</span>}</td>
                <td className="p-2 text-xs text-foreground">{row.NewValue ?? <span className="italic opacity-50">—</span>}</td>
                <td className="p-2 text-xs text-muted-foreground">{row.ChangedByName ?? "System"}</td>
                <td className="p-2 text-xs text-muted-foreground whitespace-nowrap">{fmtWhen(row.ChangedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      </CrmSideDrawer>
      {importOpen && <LeadImportDialog onClose={() => setImportOpen(false)} sourceFields={IMPORT_SOURCE_FIELDS} listFields={IMPORT_LIST_FIELDS} canEdit={canEdit} />}
    </SalesAutoShell>
  );
};

// Calls and messages of one lead, for the side panel above.
const LeadInteractionPanelContent: React.FC<{ leadId: number; interest?: string; mobile?: string; email?: string }> = ({ leadId, interest, mobile, email }) => {
  const { data: history = [] } = useLeadActivityHistory(leadId);
  return (
    <div className="space-y-4">
      <LeadCallForm leadId={leadId} interest={interest} />
      <div className="rounded-lg border border-border p-3 space-y-2">
        <h3 className="text-xs font-semibold text-foreground">Send message</h3>
        <LeadMessageForm leadId={leadId} mobile={mobile} email={email} />
      </div>
      <div className="rounded-lg border border-border overflow-hidden">
        <div className="px-3 py-2 bg-muted/30 border-b border-border">
          <h3 className="text-xs font-semibold text-foreground">History ({history.length})</h3>
        </div>
        {history.length === 0 ? (
          <div className="p-4 text-center text-muted-foreground text-xs">No activity logged yet</div>
        ) : (history as any[]).map((h) => (
          <div key={h.Id} className="px-3 py-2.5 border-b border-border last:border-0">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-foreground">{h.ActivityType}</span>
              <span className="text-xs text-muted-foreground">{fmtWhen(h.CreatedAt)}</span>
            </div>
            {h.Summary && <p className="text-xs text-muted-foreground mt-1">{h.Summary}</p>}
            {h.NextFollowupDate && <p className="text-xs text-amber-600 mt-0.5">Next reminder: {fmtDay(h.NextFollowupDate)}</p>}
          </div>
        ))}
      </div>
    </div>
  );
};

export default SaLeadManagement;
