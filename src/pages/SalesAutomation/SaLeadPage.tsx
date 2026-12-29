import React, { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, ArrowRightLeft, Check, CheckCircle2, ClipboardList, Mail, MapPin, MessageCircle, Pencil, Phone, PhoneMissed, CalendarClock, Plus, RotateCcw, StickyNote, Users, XCircle } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { fmtIstDateTime } from "@/lib/istTime";
import { useAuth } from "@/contexts/AuthContext";
import { usePageRights } from "@/hooks/usePageRights";
import { refreshLeadActivity } from "@/hooks/useLeadActivities";
import { RefreshButton } from "@/components/ui/RefreshButton";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getStatusLabel, StatusBadge } from "@/components/StatusBadge";
import type { FieldDef } from "@/components/MasterPage";
import { SalesAutoShell } from "@/components/sa/SalesAutoShell";
import { FreeUnits, inputCls, isoDay, Labelled, LeadActionButtons, leadBtn, LeadConfirm, logMissedCall, LostDialog, RescheduleDialog, rupees, send, unitLine, useFreeUnits, type FreeUnit, type Movable } from "@/components/sa/LeadActions";
import { LEAD_CLOSED_STATUSES, LEAD_STAGES, sourceLabel, stageLabel } from "@/components/sa/leadStages";
import { dueIn, dueText, fmtDay, leadPath, moneyText } from "@/components/sa/saCells";
import { fields as LEAD_FIELDS } from "@/pages/SalesAutomation/SaLeadManagement";

// One customer from first enquiry to booking or loss: what to do next, what was learnt while selling, and, once sent to
// CRM, how the sale goes on there (GET /api/sa/leads/:id/journey).

interface HistoryRow {
  Kind: "activity" | "visit" | "task" | "given" | "change";
  Id: number; At: string; ByName?: string; ForName?: string; Title?: string; Outcome?: string; Status?: string; Detail?: string;
  DurationSeconds?: number; DueDate?: string; DueTime?: string; Field?: string; OldValue?: string; NewValue?: string;
}
interface ShownUnit extends Omit<FreeUnit, "Price"> { UnitId: number; ShownOn?: string; Reaction?: string; OfferedPrice?: number; Remarks?: string; Availability: "Free" | "Gone" | "Booked" }
interface Person { Id: number; Name: string; Relation?: string; Mobile?: string; VisitedOn?: string }
interface Concern { Id: number; Concern: string; SettledOn?: string; CreatedAt: string }
interface Visit { Id: number; ProjectName?: string; PreferredDate?: string; PreferredTime?: string; PickupRequired?: boolean; CustomerNotes?: string; Status: string; ExecutiveName?: string }
interface Journey {
  stages: Record<string, string | null>; units: ShownUnit[]; people: Person[]; concerns: Concern[]; visits: Visit[];
  tasks: { Id: number; Title: string; DueDate?: string; Priority?: string; AssignedToName?: string }[];
  figures: { Calls: number; Answered: number; VisitsDone: number };
  said: { Summary: string; Outcome?: string; CreatedAt: string; ByName?: string } | null;
  crm: null | {
    ApplicationId?: number; ApplicationNo?: string; ApplicationStatus?: string; AppliedAt?: string; BookingId?: number; BookingNo?: string; BookingDate?: string; BookingStatus?: string;
    WorkflowStage?: string; RejectedFromStage?: string; StageRemarks?: string; ProjectName?: string; BlockName?: string; UnitNo?: string; MoneyReceived?: number; BookingValue?: number; Received?: number;
  };
  commission: { Status: string; Amount?: number } | null;
  place: { Position: number; Total: number; PrevId?: number; NextId?: number } | null;
  lostReasons: string[];
}

async function get(url: string, fallback: string) {
  const res = await fetchWithAuth(url);
  if (!res.ok) throw await failure(res, fallback);
  return res.json();
}

const ACTIVITY_ICONS: Record<string, React.ElementType> = { Call: Phone, Meeting: Users, Email: Mail, WhatsApp: MessageCircle, SMS: MessageCircle, Note: StickyNote, SiteVisit: MapPin };
const KIND_ICONS: Record<HistoryRow["Kind"], React.ElementType> = { activity: MessageCircle, visit: MapPin, task: ClipboardList, given: ArrowRightLeft, change: Pencil };
const FIELD_LABELS: Record<string, string> = { Status: "Stage", Classification: "Interest", AssignedTeamLeadId: "Team Lead", AssignedSalespersonId: "Salesperson", CustomerRemarks: "What the customer said", BudgetMin: "Budget From", BudgetMax: "Budget To", BhkPreference: "BHK", PurchaseTimeline: "Buying When", SourceType: "How they came", LostReason: "Lost because", ContactAgainOn: "Contact again on", UnitShown: "Unit shown", WhoDecides: "Who decides", HoldingBack: "Holding it back" };
const LEARNT_FIELDS = ["UnitShown", "WhoDecides", "HoldingBack"];
const fieldLabel = (f = "") => FIELD_LABELS[f] ?? f.replace(/Id$/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
const fieldValue = (f: string | undefined, v: string | undefined) => {
  if (!v) return "—";
  if (f === "Status") return stageLabel(v);
  if (f === "Classification") return getStatusLabel(v);
  if (f === "SourceType") return sourceLabel(v);
  if (f === "ContactAgainOn") return fmtDay(v);
  return f === "BudgetMin" || f === "BudgetMax" ? moneyText(v) : v;
};

const HistoryItem: React.FC<{ h: HistoryRow }> = ({ h }) => {
  const Icon = (h.Kind === "activity" && ACTIVITY_ICONS[h.Title ?? ""]) || KIND_ICONS[h.Kind];
  const title =
    h.Kind === "change" && LEARNT_FIELDS.includes(h.Field ?? "") ? `${fieldLabel(h.Field)}${h.NewValue ? "" : " removed"}: ${h.NewValue ?? h.OldValue}`
    : h.Kind === "change" ? `${fieldLabel(h.Field)}: ${fieldValue(h.Field, h.OldValue)} → ${fieldValue(h.Field, h.NewValue)}`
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

// ── History, by kind and day ─────────────────────────────────────────────────
const kindOfHistory = (h: HistoryRow) =>
  h.Kind === "visit" || h.Title === "SiteVisit" ? "Visits" : h.Kind === "task" ? "Tasks" : h.Kind !== "activity" ? "Changes"
  : h.Title === "Call" || h.Title === "Meeting" ? "Calls" : h.Title === "Note" ? "Notes" : "Messages";
const HISTORY_KINDS = ["Calls", "Messages", "Visits", "Tasks", "Notes", "Changes"];
const FIRST = 30;

const History: React.FC<{ rows: HistoryRow[] }> = ({ rows }) => {
  const [kind, setKind] = useState("All");
  const [all, setAll] = useState(false);
  const chosen = kind === "All" ? rows : rows.filter((h) => kindOfHistory(h) === kind);
  const shown = all ? chosen : chosen.slice(0, FIRST);
  const days = new Map<string, HistoryRow[]>();
  for (const h of shown) {
    const day = new Date(h.At).toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    days.set(day, [...(days.get(day) ?? []), h]);
  }
  const chips = [["All", rows.length] as const, ...HISTORY_KINDS.map((k) => [k, rows.filter((h) => kindOfHistory(h) === k).length] as const).filter(([, n]) => n > 0)];
  return (
    <Card title="History" count={rows.length} action={rows.length > 0 && (
      <div className="flex flex-wrap gap-1.5">
        {chips.map(([k, n]) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setAll(false); }}
            className={`min-h-8 px-2.5 rounded-lg border text-xs transition-colors ${kind === k ? "border-primary text-primary bg-primary/10" : "border-border text-muted-foreground hover:bg-muted"}`}>{k} <span className="tabular-nums">{n}</span></button>
        ))}
      </div>
    )}>
      {rows.length === 0 ? <p className="p-6 text-center text-sm text-muted-foreground">No activity logged yet</p> : [...days].map(([day, list]) => (
        <div key={day}>
          <p className="px-4 py-1.5 bg-muted/40 text-xs font-medium text-muted-foreground border-b border-border">{day}</p>
          <ul className="divide-y divide-border border-b border-border last:border-b-0">{list.map((h) => <HistoryItem key={`${h.Kind}-${h.Id}`} h={h} />)}</ul>
        </div>
      ))}
      {chosen.length > shown.length && <div className="p-3 text-center"><button type="button" onClick={() => setAll(true)} className={leadBtn}>Show all {chosen.length}</button></div>}
    </Card>
  );
};

// ── Small parts ──────────────────────────────────────────────────────────────
const Card: React.FC<{ title: string; count?: number; action?: React.ReactNode; children: React.ReactNode }> = ({ title, count, action, children }) => (
  <section className="rounded-xl border border-border bg-card min-w-0 overflow-hidden">
    <header className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b border-border">
      <h2 className="text-sm font-semibold text-foreground">{title}{count !== undefined && <span className="ml-1.5 font-normal tabular-nums text-muted-foreground">{count}</span>}</h2>
      {action}
    </header>
    {children}
  </section>
);
const Empty: React.FC<{ children: React.ReactNode }> = ({ children }) => <p className="p-4 text-sm text-muted-foreground">{children}</p>;
const Facts: React.FC<{ rows: [string, React.ReactNode][] }> = ({ rows }) => (
  <dl className="divide-y divide-border px-4">
    {rows.map(([k, v]) => (
      <div key={k} className="flex justify-between gap-4 py-2 text-sm"><dt className="shrink-0 text-muted-foreground">{k}</dt><dd className="min-w-0 text-right font-medium text-foreground break-words whitespace-pre-line">{v || "—"}</dd></div>
    ))}
  </dl>
);
const Tag: React.FC<{ tone: "good" | "wait" | "bad" | "plain"; children: React.ReactNode }> = ({ tone, children }) => (
  <span className={`inline-block h-fit rounded-md px-2 py-0.5 text-xs font-medium whitespace-nowrap ${{ good: "bg-emerald-500/15 text-emerald-700", wait: "bg-amber-500/15 text-amber-700", bad: "bg-red-500/15 text-red-600", plain: "bg-muted text-muted-foreground" }[tone]}`}>{children}</span>
);
const small = "text-xs text-primary hover:underline min-h-8 px-1";
/** Interest on the dark band, where the usual badge colours can't be read. */
const INTEREST: Record<string, string> = { Hot: "bg-red-500/25 text-red-200", Warm: "bg-amber-500/25 text-amber-200", Cold: "bg-sky-500/25 text-sky-200" };
const REACTIONS: Record<string, [string, "good" | "wait" | "bad"]> = { Liked: ["Liked", "good"], Thinking: ["Thinking", "wait"], NotLiked: ["Not liked", "bad"] };
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const daysSince = (d: unknown) => Math.max(0, -(dueIn(d) ?? 0));

// ── Forms ────────────────────────────────────────────────────────────────────
type Values = Record<string, string>;
const FormDialog: React.FC<{ title: string; saveText?: string; canSave?: boolean; onSave: () => Promise<unknown>; done: string; leadId: number; onClose: () => void; onRemove?: () => Promise<unknown>; children: React.ReactNode }> =
  ({ title, saveText = "Save", canSave = true, onSave, done, leadId, onClose, onRemove, children }) => {
    const qc = useQueryClient();
    const [saving, setSaving] = useState(false);
    const run = async (work: () => Promise<unknown>, message: string) => {
      setSaving(true);
      try { await work(); toast.success(message); onClose(); await refreshLeadActivity(qc, leadId); }
      catch (e) { toast.error(translateError((e as Error).message)); }
      finally { setSaving(false); }
    };
    return (
      <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle className="font-heading text-base">{title}</DialogTitle></DialogHeader>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (canSave && !saving) run(onSave, done); }}>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{children}</div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
              {onRemove && <button type="button" disabled={saving} onClick={() => run(onRemove, "Removed")} className={`${leadBtn} mr-auto text-red-600`}>Remove</button>}
              <button type="button" onClick={onClose} className={leadBtn}>Cancel</button>
              <button type="submit" disabled={saving || !canSave} className="min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">{saving ? "Saving…" : saveText}</button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    );
  };

/** Adds or changes one thing learnt (a unit shown, a person, a concern). */
const saveLearnt = (leadId: number, kind: string, id: number | undefined, values: object) =>
  send(`/api/sa/leads/${leadId}/learnt/${kind}${id ? `/${id}` : ""}`, id ? "PUT" : "POST", values, "Couldn't save.");
const removeLearnt = (leadId: number, kind: string, id: number) => send(`/api/sa/leads/${leadId}/learnt/${kind}/${id}`, "DELETE", undefined, "Couldn't save.");
const ymd = (d: unknown) => String(d ?? "").slice(0, 10);

const UnitDialog: React.FC<{ leadId: number; row?: ShownUnit; start?: FreeUnit; onClose: () => void }> = ({ leadId, row, start, onClose }) => {
  const [unit, setUnit] = useState<FreeUnit | undefined>(start);
  const [f, setF] = useState<Values>({ ShownOn: row ? ymd(row.ShownOn) : isoDay(), Reaction: row?.Reaction ?? "", OfferedPrice: row?.OfferedPrice ? String(row.OfferedPrice) : "", Remarks: row?.Remarks ?? "" });
  const set = (k: string, v: string) => setF((x) => ({ ...x, [k]: v }));
  const of = row ?? unit;
  if (!of) return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg"><DialogHeader><DialogTitle className="font-heading text-base">Which unit was shown?</DialogTitle></DialogHeader><FreeUnits leadId={leadId} onPick={setUnit} /></DialogContent>
    </Dialog>
  );
  return (
    <FormDialog title={`Unit ${of.UnitName}`} leadId={leadId} done="Unit saved" onClose={onClose}
      onSave={() => saveLearnt(leadId, "units", row?.Id, { ...(row ? {} : { UnitId: unit!.Id }), ...f })} onRemove={row && (() => removeLearnt(leadId, "units", row.Id))}>
      <p className="sm:col-span-2 text-xs text-muted-foreground">{unitLine(of)}{unit?.Price ? ` · Listed at ${moneyText(unit.Price)}` : ""}</p>
      <div className="sm:col-span-2">
        <p className="text-xs text-muted-foreground mb-1">What did the customer think?</p>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(REACTIONS).map(([k, [label]]) => (
            <button key={k} type="button" aria-pressed={f.Reaction === k} onClick={() => set("Reaction", f.Reaction === k ? "" : k)}
              className={`min-h-9 px-3 rounded-lg border text-xs font-medium ${f.Reaction === k ? "border-primary text-primary bg-primary/10" : "border-border hover:bg-muted"}`}>{label}</button>
          ))}
        </div>
      </div>
      <Labelled text="Shown on"><DateInput value={f.ShownOn} onChange={(e) => set("ShownOn", e.target.value)} className={inputCls} /></Labelled>
      <Labelled text="Price offered (₹)"><input type="number" min="1" step="any" value={f.OfferedPrice} onChange={(e) => set("OfferedPrice", e.target.value)} className={inputCls} /></Labelled>
      <Labelled text="Remark" className="sm:col-span-2"><input value={f.Remarks} maxLength={500} onChange={(e) => set("Remarks", e.target.value)} className={inputCls} placeholder="Why they liked it, or not" /></Labelled>
      <p className="sm:col-span-2 text-xs text-muted-foreground">This is a record only. It doesn't hold the unit or change its price in CRM.</p>
    </FormDialog>
  );
};

const PersonDialog: React.FC<{ leadId: number; row?: Person; onClose: () => void }> = ({ leadId, row, onClose }) => {
  const [f, setF] = useState<Values>({ Name: row?.Name ?? "", Relation: row?.Relation ?? "", Mobile: row?.Mobile ?? "", VisitedOn: ymd(row?.VisitedOn) });
  const set = (k: string) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  return (
    <FormDialog title="Who decides" leadId={leadId} done="Person saved" canSave={!!f.Name.trim()} onClose={onClose} onSave={() => saveLearnt(leadId, "people", row?.Id, f)} onRemove={row && (() => removeLearnt(leadId, "people", row.Id))}>
      <Labelled text="Name"><input value={f.Name} maxLength={200} onChange={set("Name")} className={inputCls} /></Labelled>
      <Labelled text="Relation"><input value={f.Relation} maxLength={50} onChange={set("Relation")} className={inputCls} placeholder="Husband, mother, business partner…" /></Labelled>
      <Labelled text="Mobile"><input value={f.Mobile} onChange={set("Mobile")} inputMode="tel" className={inputCls} /></Labelled>
      <Labelled text="Visited the site on"><DateInput value={f.VisitedOn} onChange={set("VisitedOn")} className={inputCls} /></Labelled>
    </FormDialog>
  );
};

const ConcernDialog: React.FC<{ leadId: number; row?: Concern; onClose: () => void }> = ({ leadId, row, onClose }) => {
  const [text, setText] = useState(row?.Concern ?? "");
  return (
    <FormDialog title="Holding it back" leadId={leadId} done="Saved" canSave={!!text.trim()} onClose={onClose} onSave={() => saveLearnt(leadId, "concerns", row?.Id, { Concern: text })} onRemove={row && (() => removeLearnt(leadId, "concerns", row.Id))}>
      <Labelled text="What is holding the customer back?" className="sm:col-span-2"><input value={text} maxLength={300} onChange={(e) => setText(e.target.value)} className={inputCls} placeholder="Parking charge, home loan, possession date…" /></Labelled>
    </FormDialog>
  );
};

const TaskDialog: React.FC<{ leadId: number; onClose: () => void }> = ({ leadId, onClose }) => {
  const { currentUser } = useAuth();
  const [f, setF] = useState<Values>({ Title: "", DueDate: isoDay() });
  return (
    <FormDialog title="Add task" saveText="Add task" leadId={leadId} done="Task created" canSave={!!f.Title.trim()} onClose={onClose}
      onSave={() => send(`/api/sa/lead-tasks/lead/${leadId}`, "POST", { Title: f.Title.trim(), DueDate: f.DueDate || null, AssignedTo: currentUser?.id || null, Priority: "Normal" }, "Couldn't create the task.")}>
      <Labelled text="Task" className="sm:col-span-2"><input value={f.Title} onChange={(e) => setF({ ...f, Title: e.target.value })} className={inputCls} placeholder="Send the price sheet" /></Labelled>
      <Labelled text="Due on"><DateInput value={f.DueDate} onChange={(e) => setF({ ...f, DueDate: e.target.value })} className={inputCls} /></Labelled>
    </FormDialog>
  );
};

/** "3Months" and "JustExploring" as they are stored, in words. */
const spaced = (v: string) => getStatusLabel(v).replace(/([a-z\d])([A-Z])/g, "$1 $2");
type Option = { value: string; label: string };
const EditField: React.FC<{ field: FieldDef; value: string; onChange: (v: string) => void }> = ({ field, value, onChange }) => {
  const { data } = useQuery<Option[]>({ queryKey: ["sa-lead-field", field.name], queryFn: field.asyncOptions ?? (async () => []), enabled: !!field.asyncOptions, staleTime: 5 * 60_000 });
  const options = data ?? (field.options ?? []).map((o) => ({ value: o, label: spaced(o) }));
  const on = (e: { target: { value: string } }) => onChange(e.target.value);
  return (
    <Labelled text={field.prefix ? `${field.label} (${field.prefix})` : field.label} className={field.fullWidth ? "sm:col-span-2" : ""}>
      {field.type === "select" ? (
        <select value={value} onChange={on} className={inputCls}>
          <option value="">Not set</option>
          {value && !options.some((o) => o.value === value) && <option value={value}>{value}</option>}
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      ) : field.type === "textarea" ? <textarea rows={3} value={value} onChange={on} className={`${inputCls} resize-none`} />
        : field.type === "date" ? <DateInput value={value} onChange={on} className={inputCls} />
        : <input type={field.type === "number" ? "number" : "text"} value={value} onChange={on} className={inputCls} />}
    </Labelled>
  );
};
const REQUIREMENT = ["BhkPreference", "PropertyType", "PreferredLocation", "PurchaseTimeline", "BudgetMin", "BudgetMax", "Classification", "CustomerRemarks"];
const CONTACT = ["CustomerName", "Mobile", "AltMobile", "Email", "SourceType", "ChannelPartnerId", "PlatformId", "CampaignId", "AdId"];

/** Part of the lead's form (All Leads has the whole of it), with the same fields and choices. */
const EditDialog: React.FC<{ lead: Values & { Id: number }; title: string; names: string[]; onClose: () => void }> = ({ lead, title, names, onClose }) => {
  const [f, setF] = useState<Values>(() => Object.fromEntries(names.map((n) => [n, String((lead as Values)[n] ?? "")])));
  const changed = Object.fromEntries(names.filter((n) => f[n] !== String((lead as Values)[n] ?? "")).map((n) => [n, f[n]]));
  return (
    <FormDialog title={title} leadId={lead.Id} done="Lead updated" canSave={Object.keys(changed).length > 0} onClose={onClose} onSave={() => send(`/api/sa/leads/${lead.Id}`, "PUT", changed, "Couldn't update the lead.")}>
      {names.map((n) => LEAD_FIELDS.find((x) => x.name === n)!).map((x) => <EditField key={x.name} field={x} value={f[x.name]} onChange={(v) => setF((o) => ({ ...o, [x.name]: v }))} />)}
    </FormDialog>
  );
};

interface SalesUser { Id: number; Name: string; Email?: string; role: string; TeamLeadId?: number; TeamLeadName?: string }
/** Gives the lead to another salesperson, and with that to their team lead: a team lead within their own team. */
const OwnerDialog: React.FC<{ lead: { Id: number; AssignedSalespersonId?: number }; onlyTeamOf?: number; onClose: () => void }> = ({ lead, onlyTeamOf, onClose }) => {
  const [to, setTo] = useState(String(lead.AssignedSalespersonId ?? ""));
  const { data = [] } = useQuery<SalesUser[]>({ queryKey: ["sa-users-options"], queryFn: () => get("/api/sa/leads/users", "Couldn't load the salespeople."), staleTime: 60_000 });
  const people = data.filter((u) => u.role === "sales_person" && u.TeamLeadId && (!onlyTeamOf || u.TeamLeadId === onlyTeamOf));
  const teams = [...new Map(people.map((u) => [u.TeamLeadId!, u.TeamLeadName])).entries()];
  const chosen = people.find((u) => String(u.Id) === to);
  return (
    <FormDialog title="Change salesperson" leadId={lead.Id} done="Salesperson changed" canSave={!!chosen && chosen.Id !== lead.AssignedSalespersonId} onClose={onClose}
      onSave={() => send(`/api/sa/leads/${lead.Id}`, "PUT", { AssignedSalespersonId: chosen!.Id, AssignedTeamLeadId: chosen!.TeamLeadId }, "Couldn't update the lead.")}>
      <Labelled text="Salesperson" className="sm:col-span-2">
        <select value={chosen ? to : ""} onChange={(e) => setTo(e.target.value)} className={inputCls}>
          <option value="">Choose a salesperson</option>
          {teams.map(([id, name]) => <optgroup key={id} label={name}>{people.filter((u) => u.TeamLeadId === id).map((u) => <option key={u.Id} value={u.Id}>{u.Name}{u.Email ? ` · ${u.Email}` : ""}</option>)}</optgroup>)}
        </select>
      </Labelled>
    </FormDialog>
  );
};

// ── What to do next ──────────────────────────────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function nextStep(l: any, j: Journey): { text: string; notes: string[]; visit?: Visit } {
  const name = l.CustomerName || "the customer";
  const liked = j.units.find((u) => u.Reaction === "Liked" && u.Availability === "Free");
  const away = j.people.filter((p) => !p.VisitedOn).map((p) => p.Name);
  const open = j.concerns.filter((c) => !c.SettledOn).map((c) => c.Concern);
  const notes = [
    ...j.units.filter((u) => u.Reaction === "Liked" && u.Availability === "Gone").map((u) => `${u.UnitName}, which they liked, is no longer available.`),
    j.figures.VisitsDone > 0 && away.length ? `${away.join(" and ")} ${away.length === 1 ? "hasn't" : "haven't"} visited yet.` : "",
    open.length ? `Still open: ${open.join(", ")}.` : "",
  ].filter(Boolean);
  const visit = j.visits[0];
  const inDays = dueIn(visit?.PreferredDate);
  if (visit && inDays !== null && inDays <= 0)
    return { visit, notes, text: inDays === 0 ? `Site visit today${visit.PreferredTime ? ` at ${visit.PreferredTime.slice(0, 5)}` : ""}${visit.ProjectName ? `, ${visit.ProjectName}` : ""}.` : `The site visit of ${fmtDay(visit.PreferredDate)} is still open. Did ${name} come?` };
  const about = liked ? ` about ${liked.UnitName}` : "";
  const due = dueIn(l.NextFollowupDate);
  if (j.figures.Calls === 0 && !j.said && (due === null || due <= 0)) return { notes, text: `Make the first call to ${name}. Nobody has called yet.` };
  if (due !== null && due < 0) return { notes, text: `Call ${name}${about}. The follow-up is ${plural(-due, "day")} overdue.` };
  if (due === 0) return { notes, text: `Call ${name}${about} today.` };
  if (visit) return { notes, text: `Site visit on ${fmtDay(visit.PreferredDate)}${visit.PreferredTime ? ` at ${visit.PreferredTime.slice(0, 5)}` : ""}${visit.ProjectName ? `, ${visit.ProjectName}` : ""}.` };
  if (due !== null) return { notes, text: `Next call${about} on ${fmtDay(l.NextFollowupDate)}.` };
  return { notes, text: `No follow-up date is set. Call ${name}${about}, or choose a date.` };
}

const WAITING_WITH: Record<string, string> = { Review: "Being checked by the CRM team", MarketingHeadApproval: "Waiting for Marketing Head approval", DirectorApproval: "Waiting for Director approval" };
const CrmProgress: React.FC<{ j: Journey; sentAt?: string | null }> = ({ j, sentAt }) => {
  const c = j.crm!;
  const booked = c.WorkflowStage === "Confirmed" || c.BookingStatus === "Approved";
  const steps: [string, React.ReactNode, "good" | "wait" | "bad" | "plain", string][] = [
    ["Sent to CRM", sentAt ? fmtDay(sentAt) : "", "good", "Done"],
    ["Application", c.ApplicationNo ? `${c.ApplicationNo} · ${fmtDay(c.AppliedAt)}` : "The CRM team hasn't started it yet", c.ApplicationId ? "good" : "wait", c.ApplicationId ? getStatusLabel(c.ApplicationStatus ?? "Done") : "Waiting"],
    ["Booking", c.BookingId ? [c.BookingNo, c.ProjectName, c.UnitNo, fmtDay(c.BookingDate)].filter((v) => v && v !== "—").join(" · ") : "", !c.BookingId ? "plain" : booked ? "good" : c.RejectedFromStage ? "bad" : "wait",
      !c.BookingId ? "Not yet" : booked ? "Confirmed" : c.RejectedFromStage ? "Sent back" : WAITING_WITH[c.WorkflowStage ?? ""] ?? getStatusLabel(c.BookingStatus ?? "")],
    ["Payment", c.Received !== undefined && c.BookingId ? `${c.Received ? moneyText(c.Received) : "₹0"} of ${moneyText(c.BookingValue)}` : "", c.MoneyReceived ? "good" : "plain", c.MoneyReceived ? "Received" : "Not yet"],
    ["Commission", j.commission?.Amount ? moneyText(j.commission.Amount) : "", !j.commission ? "plain" : j.commission.Status === "Paid" ? "good" : "wait", j.commission ? getStatusLabel(j.commission.Status) : "Not yet"],
  ];
  return (
    <Card title="After Send to CRM">
      <ol className="divide-y divide-border">
        {steps.map(([name, sub, tone, state]) => (
          <li key={name} className="flex items-start justify-between gap-3 px-4 py-3">
            <div className="min-w-0"><p className="text-sm font-medium text-foreground">{name}</p>{sub && <p className="text-xs text-muted-foreground break-words">{sub}</p>}</div>
            <Tag tone={tone}>{state}</Tag>
          </li>
        ))}
      </ol>
      {c.StageRemarks && c.RejectedFromStage && !booked && <p className="px-4 pb-3 text-sm text-red-600">{c.StageRemarks}</p>}
    </Card>
  );
};

const FLOW = LEAD_STAGES.filter((s) => s.key !== "Lost");
const StageStrip: React.FC<{ status: string; stages: Journey["stages"] }> = ({ status, stages }) => {
  const at = FLOW.findIndex((s) => s.key === status);
  return (
    <ol className="rounded-xl border border-border bg-card p-4 grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-3">
      {FLOW.map((s, n) => {
        const here = n === at;
        const passed = at >= 0 ? n < at : !!stages[s.key];
        const when = passed || here ? stages[s.key] : null;
        return (
          <li key={s.key} aria-current={here ? "step" : undefined} className={`border-t-[3px] pt-1.5 text-xs ${here ? "border-primary" : passed ? "border-emerald-500" : "border-border"}`}>
            <p className={here ? "font-semibold text-primary" : passed ? "text-foreground" : "text-muted-foreground"}>{s.label}</p>
            <p className="text-muted-foreground">{here && when ? `${fmtDay(when)}${daysSince(when) ? `, ${plural(daysSince(when), "day")} here` : ""}` : when ? fmtDay(when) : passed ? "Skipped" : ""}</p>
          </li>
        );
      })}
    </ol>
  );
};

type Open = null | "Send to CRM" | "Reopen Lead" | "lost" | "task" | "requirement" | "contact" | "owner" | "unit" | "person" | "concern" | "units";

const SaLeadPage: React.FC = () => {
  usePageRights("sa-leads");
  const leadId = Number(useParams().id);
  return <LeadView key={leadId} leadId={leadId} />;
};

const LeadView: React.FC<{ leadId: number }> = ({ leadId }) => {
  const { canDoAction, currentUser } = useAuth();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const [unitRow, setUnitRow] = useState<ShownUnit>();
  const [picked, setPicked] = useState<FreeUnit>();
  const [person, setPerson] = useState<Person>();
  const [concern, setConcern] = useState<Concern>();
  const [moving, setMoving] = useState<Movable | null>(null);
  const leadQuery = useQuery({ queryKey: ["sa-lead", leadId], queryFn: () => get(`/api/sa/leads/${leadId}`, "Couldn't load the lead.") });
  const journeyQuery = useQuery<Journey>({ queryKey: ["sa-lead", leadId, "journey"], queryFn: () => get(`/api/sa/leads/${leadId}/journey`, "Couldn't load the lead.") });
  const historyQuery = useQuery<HistoryRow[]>({ queryKey: ["sa-lead", leadId, "history"], queryFn: () => get(`/api/sa/leads/${leadId}/history`, "Couldn't load the lead.") });
  const l = leadQuery.data;
  const j = journeyQuery.data;
  const closed = !l || LEAD_CLOSED_STATUSES.includes(l.Status);
  const suiting = useFreeUnits(leadId, "", !closed && !!l?.BhkPreference);
  const crumbs = ["Sales Automation", "Leads", l?.CustomerName || l?.LeadUid || "Lead"];
  const problem = leadQuery.error ?? journeyQuery.error;

  if (!l || !j) return (
    <SalesAutoShell breadcrumbs={crumbs} title="Lead">
      <p className={`text-sm ${problem ? "text-red-500" : "text-muted-foreground"}`}>{problem ? (problem as Error).message : "Loading…"}</p>
    </SalesAutoShell>
  );

  const lead = { Id: leadId, CustomerName: l.CustomerName, LeadUid: l.LeadUid, Mobile: l.Mobile };
  const canEdit = canDoAction("sa-leads", "edit");
  const canManage = l.CanManage && canEdit;
  const canLearn = canEdit && !closed;
  const canVisit = canDoAction("sa-site-visits", "edit");
  const canLog = canDoAction("sa-inquiry", "create") && !closed;
  const isTeamLead = currentUser?.role === "sales_team_lead";
  const close = () => { setOpen(null); setUnitRow(undefined); setPicked(undefined); setPerson(undefined); setConcern(undefined); };
  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try { await work(); toast.success(done); await refreshLeadActivity(qc, leadId); return true; }
    catch (e) { toast.error(translateError((e as Error).message)); return false; }
    finally { setBusy(false); }
  };
  const setVisit = async (v: Visit, Status: "Completed" | "Cancelled") => {
    const ok = await run(() => send(`/api/sa/site-visits/${v.Id}`, "PUT", { Status }, "Couldn't update the visit."), Status === "Completed" ? "Site visit completed" : "Site visit cancelled");
    // What was shown is fresh in mind right after the visit.
    if (ok && Status === "Completed" && canEdit) setOpen("unit");
  };

  const budget = [l.BudgetMin, l.BudgetMax].filter((v) => Number(v) > 0).map(rupees).join(" – ");
  const offered = j.units.find((u) => Number(u.OfferedPrice) > 0);
  const due = closed ? null : dueIn(l.NextFollowupDate);
  const here = daysSince(j.stages[l.Status]);
  const step = closed ? null : nextStep(l, j);
  const words = j.said && (j.said.Outcome && j.said.Summary.startsWith(`${j.said.Outcome} — `) ? j.said.Summary.slice(j.said.Outcome.length + 3) : j.said.Summary);
  const figures: [string, string, boolean?][] = [
    ["Budget", budget || "Not known"],
    ["Last price offered", offered ? moneyText(offered.OfferedPrice) : "None yet"],
    ["Calls answered", j.figures.Calls ? `${j.figures.Answered} of ${j.figures.Calls}` : "No calls yet"],
    ["Site visits completed", String(j.figures.VisitsDone)],
    ["Since the lead came", plural(daysSince(l.CreatedAt), "day")],
    ...(due !== null && due < 0 ? [["Follow-up overdue", plural(-due, "day"), true] as [string, string, boolean]] : []),
  ];
  const upcoming = j.visits.length + j.tasks.length + (l.NextFollowupDate && !closed ? 1 : 0);
  const visitButtons = (v: Visit) => canVisit && (
    <div className="flex flex-wrap gap-1.5">
      <button type="button" disabled={busy} onClick={() => setVisit(v, "Completed")} className={`${leadBtn} text-emerald-700`}><Check size={13} /> Visit completed</button>
      <button type="button" disabled={busy} onClick={() => setMoving({ kind: "visit", id: v.Id, lead, time: v.PreferredTime })} className={leadBtn}>Reschedule visit</button>
      <button type="button" disabled={busy} onClick={() => setVisit(v, "Cancelled")} className={leadBtn}>Cancel visit</button>
    </div>
  );
  const arrow = (id: number | undefined, label: string, icon: React.ReactNode) =>
    id ? <Link to={leadPath(id)} aria-label={label} title={label} className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-600 hover:bg-slate-800">{icon}</Link>
      : <span aria-hidden className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-slate-800 text-slate-600">{icon}</span>;

  const contact = (
    <Card title="Contact and source" action={canManage && <button type="button" onClick={() => setOpen("contact")} className={leadBtn}><Pencil size={13} /> Edit</button>}>
      <Facts rows={[["Mobile", l.Mobile], ["Other mobile", l.AltMobile], ["Email", l.Email], ["How they came", sourceLabel(l.SourceType)], ...(l.ChannelPartnerName ? [["Channel partner", l.ChannelPartnerName] as [string, string]] : []), ["Platform", l.PlatformName], ["Campaign", l.CampaignName || l.SourceCampaignName], ["Ad", l.AdName || l.SourceAdName], ["Came on", fmtDay(l.DateGenerated || l.CreatedAt)]]} />
    </Card>
  );

  return (
    <SalesAutoShell breadcrumbs={crumbs} title={l.CustomerName || l.LeadUid} subtitle={l.LeadUid}
      action={<RefreshButton dataUpdatedAt={journeyQuery.dataUpdatedAt} isFetching={leadQuery.isFetching || journeyQuery.isFetching || historyQuery.isFetching} onRefresh={() => { leadQuery.refetch(); journeyQuery.refetch(); historyQuery.refetch(); }} />}>
      <div className="rounded-xl bg-slate-900 text-white p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <p className="flex flex-wrap items-center gap-2 text-lg font-semibold">{l.CustomerName || l.LeadUid}{l.Classification && <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${INTEREST[l.Classification] ?? "bg-slate-700 text-slate-100"}`}>{getStatusLabel(l.Classification)}</span>}</p>
            <p className="text-sm text-slate-300">{[l.Mobile, stageLabel(l.Status) + (here && !closed ? `, ${plural(here, "day")} at this stage` : "")].filter(Boolean).join(" · ")}</p>
            <p className="text-sm text-slate-300">
              {[l.SalespersonName || "No salesperson", l.TeamLeadName && `team lead ${l.TeamLeadName}`].filter(Boolean).join(", ")}
              {canManage && !closed && currentUser?.role !== "sales_person" && <button type="button" onClick={() => setOpen("owner")} className="ml-2 underline underline-offset-2 hover:text-white">Change</button>}
            </p>
          </div>
          {j.place && (
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <span>Lead {j.place.Position.toLocaleString("en-IN")} of {j.place.Total.toLocaleString("en-IN")} open</span>
              {arrow(j.place.PrevId, "Previous lead", <ArrowLeft size={15} />)}{arrow(j.place.NextId, "Next lead", <ArrowRight size={15} />)}
            </div>
          )}
        </div>
        <dl className="mt-4 grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-4">
          {figures.map(([k, v, bad]) => <div key={k} className="flex flex-col-reverse justify-end"><dt className="text-xs text-slate-300">{k}</dt><dd className={`text-lg font-semibold tabular-nums ${bad ? "text-red-300" : ""}`}>{v}</dd></div>)}
        </dl>
      </div>

      <StageStrip status={l.Status} stages={j.stages} />

      {step && (
        <section className="rounded-xl border border-amber-400/60 bg-card p-4 space-y-3">
          <h2 className="text-sm font-semibold text-foreground">Next step</h2>
          <p className="text-base font-medium text-foreground">{step.text}</p>
          {step.notes.length > 0 && <ul className="list-disc pl-5 text-sm text-amber-700">{step.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          {words && <p className="text-sm text-muted-foreground break-words">Last call, {fmtDay(j.said!.CreatedAt)}: {words}</p>}
          {step.visit && visitButtons(step.visit)}
          <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
            <LeadActionButtons lead={lead} closed={closed} />
            {canLog && <button type="button" disabled={busy} onClick={() => run(() => logMissedCall(leadId, "Not Answered"), "Saved. Call again tomorrow.")} className={leadBtn}><PhoneMissed size={13} /> Not answered</button>}
            {canLog && <button type="button" onClick={() => setMoving({ kind: "lead", id: leadId, lead })} className={leadBtn}><CalendarClock size={13} /> Reschedule</button>}
            {canDoAction("sa-lead-tasks", "create") && <button type="button" onClick={() => setOpen("task")} className={leadBtn}><ClipboardList size={13} /> Add task</button>}
            {canManage && Boolean(l.ReadyForCrm) && <button type="button" disabled={busy} onClick={() => setOpen("Send to CRM")} className={`${leadBtn} text-emerald-700`}><CheckCircle2 size={13} /> Send to CRM</button>}
            {canManage && <button type="button" disabled={busy} onClick={() => setOpen("lost")} className={`${leadBtn} text-red-600`}><XCircle size={13} /> Mark as Lost</button>}
          </div>
        </section>
      )}

      {l.Status === "Lost" && (
        <Card title="This lead is lost" action={canManage && (
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setOpen("lost")} className={leadBtn}><Pencil size={13} /> {l.LostReason ? "Change reason" : "Add reason"}</button>
            <button type="button" disabled={busy} onClick={() => setOpen("Reopen Lead")} className={leadBtn}><RotateCcw size={13} /> Reopen Lead</button>
          </div>
        )}>
          <Facts rows={[["Why", l.LostReason || "No reason saved"], ["Lost on", fmtDay(j.stages.Lost)], ["Contact again on", l.ContactAgainOn ? fmtDay(l.ContactAgainOn) : "Not set"]]} />
        </Card>
      )}
      {j.crm && <CrmProgress j={j} sentAt={j.stages.Converted} />}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <div className="space-y-6 min-w-0">
          {upcoming > 0 && (
            <Card title="Coming up" count={upcoming}>
              <ul className="divide-y divide-border">
                {l.NextFollowupDate && !closed && <li className="flex justify-between gap-3 px-4 py-3 text-sm"><span>Follow-up call</span><span className={`shrink-0 ${(due ?? 0) < 0 ? "text-red-600 font-medium" : "text-muted-foreground"}`}>{dueText(l.NextFollowupDate)}</span></li>}
                {j.visits.map((v) => (
                  <li key={`v${v.Id}`} className="px-4 py-3 text-sm space-y-2">
                    <div className="flex justify-between gap-3">
                      <span className="min-w-0">Site visit{v.ProjectName ? `, ${v.ProjectName}` : ""}<span className="block text-xs text-muted-foreground">{[v.ExecutiveName && `with ${v.ExecutiveName}`, v.PickupRequired && "pickup needed", v.CustomerNotes].filter(Boolean).join(" · ")}</span></span>
                      <span className={`shrink-0 text-right ${(dueIn(v.PreferredDate) ?? 0) < 0 ? "text-red-600 font-medium" : "text-muted-foreground"}`}>{v.PreferredDate ? `${fmtDay(v.PreferredDate)}${v.PreferredTime ? `, ${v.PreferredTime.slice(0, 5)}` : ""}` : "No date set"}</span>
                    </div>
                    {step?.visit?.Id !== v.Id && visitButtons(v)}
                  </li>
                ))}
                {j.tasks.map((t) => (
                  <li key={`t${t.Id}`} className="flex items-start justify-between gap-3 px-4 py-3 text-sm">
                    <span className="min-w-0 break-words">Task: {t.Title}{t.AssignedToName && <span className="block text-xs text-muted-foreground">{t.AssignedToName}</span>}</span>
                    <span className="shrink-0 flex items-center gap-2">
                      <span className={(dueIn(t.DueDate) ?? 0) < 0 ? "text-red-600 font-medium" : "text-muted-foreground"}>{dueText(t.DueDate)}</span>
                      {canDoAction("sa-lead-tasks", "edit") && <button type="button" disabled={busy} onClick={() => run(() => send(`/api/sa/lead-tasks/${t.Id}`, "PUT", { Status: "Done" }, "Couldn't update the task."), "Task completed")} className={leadBtn}><Check size={13} /> Done</button>}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title="Units shown" count={j.units.length} action={canLearn && <button type="button" onClick={() => setOpen("unit")} className={leadBtn}><Plus size={13} /> Add unit</button>}>
            {j.units.length === 0 ? <Empty>No unit saved yet. Add each unit the customer was shown and what they thought of it.</Empty> : (
              <ul className="divide-y divide-border">
                {j.units.map((u) => (
                  <li key={u.Id} className="flex items-start justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">{u.UnitName}</p>
                      <p className="text-xs text-muted-foreground">{unitLine(u)}</p>
                      <p className="text-xs text-muted-foreground">{[u.ShownOn && `Shown ${fmtDay(u.ShownOn)}`, u.OfferedPrice && `offered ${moneyText(u.OfferedPrice)}`].filter(Boolean).join(" · ")}</p>
                      {u.Remarks && <p className="text-sm text-muted-foreground break-words">{u.Remarks}</p>}
                    </div>
                    <div className="shrink-0 flex flex-col items-end gap-1">
                      {u.Reaction && <Tag tone={REACTIONS[u.Reaction]?.[1] ?? "plain"}>{REACTIONS[u.Reaction]?.[0] ?? u.Reaction}</Tag>}
                      <span className={`text-xs ${u.Availability === "Gone" ? "text-red-600" : u.Availability === "Booked" ? "text-emerald-700" : "text-muted-foreground"}`}>{{ Free: "Available", Gone: "No longer available", Booked: "Booked by this customer" }[u.Availability]}</span>
                      {canLearn && <button type="button" aria-label={`Edit unit ${u.UnitName}`} onClick={() => { setUnitRow(u); setOpen("unit"); }} className={small}>Edit</button>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {!closed && (
            <Card title="Matching units" count={l.BhkPreference ? suiting.data?.total : undefined} action={<button type="button" onClick={() => setOpen("units")} className={leadBtn}>Search units</button>}>
              {!l.BhkPreference ? <Empty>Add the BHK the customer wants to see the units that suit them.</Empty>
                : suiting.isLoading ? <Empty>Loading…</Empty> : suiting.error ? <p className="p-4 text-sm text-red-600">{(suiting.error as Error).message}</p>
                : !suiting.data?.units.length ? <Empty>No available unit matches.</Empty> : (
                  <ul className="divide-y divide-border">
                    {suiting.data.units.filter((u) => !j.units.some((s) => s.UnitId === u.Id)).slice(0, 4).map((u) => (
                      <li key={u.Id} className="flex items-start justify-between gap-3 px-4 py-3">
                        <div className="min-w-0"><p className="text-sm font-medium text-foreground">{u.UnitName}</p><p className="text-xs text-muted-foreground">{unitLine(u)}</p></div>
                        <div className="shrink-0 text-right"><p className="text-sm font-medium tabular-nums">{u.Price ? moneyText(u.Price) : <span className="text-xs font-normal text-muted-foreground">Rate not set</span>}</p>
                          {canLearn && <button type="button" onClick={() => { setPicked(u); setOpen("unit"); }} aria-label={`Unit ${u.UnitName} was shown`} className={small}>Mark as shown</button>}</div>
                      </li>
                    ))}
                  </ul>
                )}
            </Card>
          )}

          {closed && contact}
        </div>

        <div className="space-y-6 min-w-0">
          <Card title="Who decides" count={j.people.length + 1} action={canLearn && <button type="button" onClick={() => setOpen("person")} className={leadBtn}><Plus size={13} /> Add person</button>}>
            <ul className="divide-y divide-border">
              <li className="flex justify-between gap-3 px-4 py-3 text-sm"><span className="font-medium">{l.CustomerName || l.LeadUid}<span className="block text-xs font-normal text-muted-foreground">Customer</span></span><Tag tone={j.figures.VisitsDone ? "good" : "plain"}>{j.figures.VisitsDone ? "Visited" : "Not visited yet"}</Tag></li>
              {j.people.map((p) => (
                <li key={p.Id} className="flex justify-between gap-3 px-4 py-3 text-sm">
                  <span className="min-w-0 font-medium break-words">{p.Name}<span className="block text-xs font-normal text-muted-foreground">{[p.Relation, p.Mobile].filter(Boolean).join(" · ")}</span></span>
                  <span className="shrink-0 flex flex-col items-end gap-1"><Tag tone={p.VisitedOn ? "good" : "plain"}>{p.VisitedOn ? `Visited ${fmtDay(p.VisitedOn)}` : "Not visited yet"}</Tag>
                    {canLearn && <button type="button" aria-label={`Edit ${p.Name}`} onClick={() => { setPerson(p); setOpen("person"); }} className={small}>Edit</button>}</span>
                </li>
              ))}
            </ul>
          </Card>

          <Card title="Holding it back" count={j.concerns.length} action={canLearn && <button type="button" onClick={() => setOpen("concern")} className={leadBtn}><Plus size={13} /> Add concern</button>}>
            {j.concerns.length === 0 ? <Empty>Nothing saved. Add what stops the customer from deciding, such as price, loan or parking.</Empty> : (
              <ul className="divide-y divide-border">
                {j.concerns.map((c) => (
                  <li key={c.Id} className="flex items-start justify-between gap-3 px-4 py-3 text-sm">
                    <span className="min-w-0 font-medium break-words">{c.Concern}</span>
                    <span className="shrink-0 flex flex-col items-end gap-1"><Tag tone={c.SettledOn ? "good" : "wait"}>{c.SettledOn ? `Settled ${fmtDay(c.SettledOn)}` : "Open"}</Tag>
                      {canLearn && <span className="flex gap-2">
                        <button type="button" disabled={busy} onClick={() => run(() => saveLearnt(leadId, "concerns", c.Id, { SettledOn: c.SettledOn ? null : isoDay() }), c.SettledOn ? "Open again" : "Marked as settled")} className={small}>{c.SettledOn ? "Open again" : "Settled"}</button>
                        <button type="button" aria-label={`Edit ${c.Concern}`} onClick={() => { setConcern(c); setOpen("concern"); }} className={small}>Edit</button>
                      </span>}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Requirement" action={canManage && <button type="button" onClick={() => setOpen("requirement")} className={leadBtn}><Pencil size={13} /> Edit</button>}>
            <Facts rows={[["BHK", l.BhkPreference], ["Property type", l.PropertyType], ["Location", l.PreferredLocation], ["Buying when", l.PurchaseTimeline && spaced(l.PurchaseTimeline)], ["Budget", [l.BudgetMin, l.BudgetMax].filter((v) => Number(v) > 0).map(moneyText).join(" – ")], ["What the customer said", l.CustomerRemarks]]} />
          </Card>
          {!closed && contact}
        </div>
      </div>

      {historyQuery.error ? <p className="text-sm text-red-500">{(historyQuery.error as Error).message}</p> : historyQuery.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : <History rows={historyQuery.data ?? []} />}

      {open === "Send to CRM" && <LeadConfirm title={open} lead={l} onClose={close} onConfirm={() => run(() => send(`/api/sa/leads/${leadId}/convert`, "PUT", {}, "Couldn't update the lead."), "Lead sent to CRM")} />}
      {open === "Reopen Lead" && <LeadConfirm title={open} lead={l} onClose={close} onConfirm={() => run(() => send(`/api/sa/leads/${leadId}`, "PUT", { Status: "FollowUp" }, "Couldn't update the lead."), "Lead reopened")} />}
      {open === "lost" && <LostDialog lead={{ ...lead, Status: l.Status, LostReason: l.LostReason, ContactAgainOn: l.ContactAgainOn }} reasons={j.lostReasons} onClose={close} />}
      {open === "task" && <TaskDialog leadId={leadId} onClose={close} />}
      {open === "requirement" && <EditDialog lead={l} title="Requirement" names={REQUIREMENT} onClose={close} />}
      {open === "contact" && <EditDialog lead={l} title="Contact and source" names={CONTACT} onClose={close} />}
      {open === "owner" && <OwnerDialog lead={l} onlyTeamOf={isTeamLead ? Number(currentUser?.id) : undefined} onClose={close} />}
      {open === "unit" && <UnitDialog leadId={leadId} row={unitRow} start={picked} onClose={close} />}
      {open === "person" && <PersonDialog leadId={leadId} row={person} onClose={close} />}
      {open === "concern" && <ConcernDialog leadId={leadId} row={concern} onClose={close} />}
      {open === "units" && (
        <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
          <DialogContent className="max-w-lg"><DialogHeader><DialogTitle className="font-heading text-base">Available units</DialogTitle></DialogHeader><FreeUnits leadId={leadId} /></DialogContent>
        </Dialog>
      )}
      {moving && <RescheduleDialog items={[moving]} onClose={() => setMoving(null)} />}
    </SalesAutoShell>
  );
};

export default SaLeadPage;
