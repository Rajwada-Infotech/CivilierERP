import React, { useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ArrowRight, MapPin, MessageCircle, MessageSquarePlus, Phone, Plus } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { toWhatsAppNumber } from "@/lib/phone";
import { useAuth } from "@/contexts/AuthContext";
import { CallDialog } from "@/components/crm/ContactActionBar";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DateInput, DateTimeInput } from "@/components/ui/date-input";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { getStatusLabel } from "@/components/StatusBadge";
import { LEAD_CLASSIFICATIONS, LEAD_CLOSED_STATUSES } from "@/components/sa/leadStages";
import { fmtDay, moneyText, plural } from "@/components/sa/saCells";
import { LeadMessageForm } from "@/components/sa/LeadMessageForm";
import { CALL_OUTCOMES, fetchLeadList, MISSED_CALLS, refreshSa, useSaMessagingStatus, type LeadMessageChannel } from "@/hooks/useLeadActivities";

// What a salesperson does with a lead — call, WhatsApp, log the call, book a visit — the same on every Sales
// Automation page: Calls, All Leads, My Day and the lead's own page.

/** Asks before a lead is sent to CRM, lost or reopened. The title is also the button. */
export const LeadConfirm: React.FC<{ title: string; lead: object; onConfirm: () => void; onClose: () => void }> = ({ title, lead, onConfirm, onClose }) => (
  <AlertDialog open onOpenChange={(o) => { if (!o) onClose(); }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{[(lead as ActionLead).CustomerName, (lead as ActionLead).Mobile].filter(Boolean).join(" · ")}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction onClick={onConfirm}>{title}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
);

export interface ActionLead { Id: number; CustomerName?: string; LeadUid?: string; Mobile?: string }

const EMPTY_CALL = { Type: "Call", Outcome: "", Remarks: "", Classification: "", Minutes: "", NextFollowupDate: "" };
export const inputCls = "w-full text-sm border border-border rounded px-2 py-1.5 bg-background";
export const Labelled: React.FC<{ text: string; className?: string; children: React.ReactNode }> = ({ text, className, children }) => (
  <label className={`block ${className ?? ""}`}>
    <span className="text-xs text-muted-foreground block mb-1">{text}</span>
    {children}
  </label>
);

export async function send(url: string, method: "POST" | "PUT" | "DELETE", body: unknown, fallback: string) {
  const res = await fetchWithAuth(url, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || fallback);
}

/** One choice out of a few, as buttons. */
const Choices: React.FC<{ label: string; hideLabel?: boolean; options: { value: string; label: string }[]; value: string; onPick: (v: string) => void; children?: React.ReactNode }> = ({ label, hideLabel, options, value, onPick, children }) => (
  <fieldset className="min-w-0">
    <legend className={hideLabel ? "sr-only" : "text-xs text-muted-foreground mb-1.5"}>{label}</legend>
    <div className="flex flex-wrap items-center gap-1.5">
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onPick(o.value)}
          className={`${btn} ${value === o.value ? "border-primary text-primary bg-primary/10" : "border-border text-foreground hover:bg-muted"}`}>{o.label}</button>
      ))}
      {children}
    </div>
  </fieldset>
);
const same = (list: string[]) => list.map((v) => ({ value: v, label: v }));
// What an outcome says about interest. A call back later doesn't replace an interest already known.
const interestFrom = (outcome: string, now?: string) =>
  outcome === "Not Interested" ? "NotInterested" : outcome === "Call Back Later" && !now ? "CallBackLater" : "";
export const CONTACT_TYPES = ["Call", "WhatsApp", "Meeting", "Email", "SMS", "Note"];
const nextDays = () => [["Tomorrow", 1], ["In 3 days", 3], ["Next week", 7]].map(([label, days]) => ({ label: String(label), value: isoDay(Number(days)) }));

/** The one form for what happened with a customer: what it was, what they said, how interested they are and when to call
 *  next, in one save. `interest` is the lead's interest now. `onNext` adds "Save and next", `onSkip` adds "Skip". */
export const LeadCallForm: React.FC<{ leadId: number; interest?: string; onLogged?: () => void; onNext?: () => void; onSkip?: () => void }> = ({ leadId, interest, onLogged, onNext, onSkip }) => {
  const qc = useQueryClient();
  const { canDoAction } = useAuth();
  const canCall = canDoAction("sa-inquiry", "create");
  const canNote = canDoAction("sa-lead-activities", "create");
  const canRate = canCall || canDoAction("sa-leads", "edit");
  const [form, setForm] = useState({ ...EMPTY_CALL });
  const [saving, setSaving] = useState(false);
  const [logged, setLogged] = useState(false);
  const put = (patch: Partial<typeof EMPTY_CALL>) => setForm((f) => ({ ...f, ...patch }));
  const isCall = form.Type === "Call";
  const words = form.Remarks.trim();
  const empty = isCall ? !form.Outcome && !words && !form.Classification : !words;
  const missed = isCall && MISSED_CALLS.includes(form.Outcome);

  const rated = form.Classification || (canRate ? interestFrom(form.Outcome, interest) : "");
  const seconds = isCall ? Math.round(Number(form.Minutes) * 60) || null : null;
  const hint = empty && (isCall ? "Choose an outcome or add a note first." : "Write what was said first.");

  const save = async (then?: () => void) => {
    setSaving(true);
    try {
      if (isCall && canCall) {
        await send(`/api/sa/inquiry/${leadId}/call`, "POST", {
          Outcome: form.Outcome || null,
          Remarks: form.Remarks || null,
          Classification: rated || null,
          DurationSeconds: seconds,
          NextFollowupDate: form.NextFollowupDate || null,
        }, "Couldn't log the call.");
      } else {
        await send(`/api/sa/lead-activities/lead/${leadId}`, "POST", {
          ActivityType: form.Type, Direction: "Outbound",
          Outcome: (isCall && form.Outcome) || null,
          Summary: words || form.Outcome || "Call logged",
          Classification: rated || null,
          DurationSeconds: seconds,
          NextFollowupDate: form.NextFollowupDate || null,
        }, "Couldn't log the activity.");
      }
      toast.success(isCall ? "Call logged" : "Logged");
      setForm({ ...EMPTY_CALL });
      setLogged(true);
      onLogged?.();
      then?.();
      await refreshSa(qc);
    } catch (e) {
      toast.error(translateError((e as Error).message));
    } finally {
      setSaving(false);
    }
  };

  if (!canCall && !canNote) return <p className="text-sm text-muted-foreground">You can read this lead but not log calls.</p>;
  return (
    <div className="space-y-4">
      {canNote && <Choices label="Type" hideLabel options={same(CONTACT_TYPES)} value={form.Type} onPick={(Type) => put({ Type, Outcome: "", Minutes: "" })} />}
      {isCall && <Choices label="Outcome" options={same(CALL_OUTCOMES)} value={form.Outcome} onPick={(o) => put({ Outcome: form.Outcome === o ? "" : o })} />}
      <Labelled text="What they said">
        <textarea value={form.Remarks} onChange={(e) => put({ Remarks: e.target.value })} rows={2} className={`${inputCls} resize-none`} placeholder="Customer response..." />
      </Labelled>
      {canRate && (
        <Choices label="How interested?" options={LEAD_CLASSIFICATIONS.map((c) => ({ value: c, label: getStatusLabel(c) }))} value={rated || interest || ""}
          onPick={(c) => put({ Classification: form.Classification === c ? "" : c })} />
      )}
      <Choices label="Next call" options={nextDays()} value={form.NextFollowupDate || (missed ? isoDay(1) : "")} onPick={(d) => put({ NextFollowupDate: form.NextFollowupDate === d ? "" : d })}>
        <span className="w-40"><DateInput aria-label="Next call date" value={form.NextFollowupDate} onChange={(e) => put({ NextFollowupDate: e.target.value })} className={inputCls} /></span>
      </Choices>
      <div className={`flex flex-wrap items-end gap-2 ${onNext ? "max-lg:contents" : ""}`}>
        {isCall && <Labelled text="Duration (minutes)" className={`w-36 ${onNext ? "max-lg:mt-4" : ""}`}><input type="number" min={0} step="any" inputMode="decimal" value={form.Minutes} onChange={(e) => put({ Minutes: e.target.value })} className={inputCls} placeholder="e.g. 2" /></Labelled>}
        {/* Going through a list on a phone, the buttons stay in view above the app's bottom bar. */}
        <div className={onNext ? "max-lg:sticky max-lg:mt-4 bottom-[calc(4rem+env(safe-area-inset-bottom))] md:bottom-0 max-lg:-mx-4 max-lg:px-4 max-lg:py-2 max-lg:border-t border-border max-lg:bg-card lg:ml-auto flex flex-wrap items-center justify-end gap-2" : "ml-auto flex flex-wrap items-center justify-end gap-2"}>
          {hint && <span className={`text-xs text-muted-foreground ${onNext ? "max-lg:w-full max-lg:text-right" : ""}`}>{hint}</span>}
          {onSkip && <button type="button" onClick={onSkip} disabled={saving} className={leadBtn}>{logged ? "Next" : "Skip"}</button>}
          <button type="button" onClick={() => save()} disabled={saving || empty}
            className={onNext ? `${leadBtn} disabled:opacity-40` : "min-h-9 px-4 btn-module text-white text-sm font-medium rounded-lg disabled:opacity-40 transition-colors"}>
            {saving && !onNext ? "Saving…" : onNext ? "Save" : isCall ? "Log call" : "Save"}
          </button>
          {onNext && (
            <button type="button" onClick={() => save(onNext)} disabled={saving || empty}
              className="inline-flex items-center gap-1.5 min-h-9 px-4 btn-module text-white text-sm font-medium rounded-lg disabled:opacity-40 transition-colors">
              {saving ? "Saving…" : "Save and next"} <ArrowRight size={14} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

/** Logs what happened with a lead. Without one it asks for the lead first. */
export const LogDialog: React.FC<{ lead?: ActionLead & { Classification?: string }; onClose: () => void }> = ({ lead, onClose }) => {
  const [picked, setPicked] = useState(lead);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="font-heading text-base">{!picked ? "Which lead is it for?" : lead ? "Log a call" : "Log activity"}</DialogTitle></DialogHeader>
        {picked ? <><LeadLine lead={picked} /><LeadCallForm leadId={picked.Id} interest={picked.Classification} onLogged={onClose} /></> : <PickLead closed onPick={setPicked} />}
      </DialogContent>
    </Dialog>
  );
};

const LeadLine: React.FC<{ lead: ActionLead }> = ({ lead }) => (
  <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
    <p className="text-sm font-medium text-foreground">{lead.CustomerName}</p>
    <p className="text-xs text-muted-foreground">{[lead.LeadUid, lead.Mobile].filter(Boolean).join(" · ")}</p>
  </div>
);

const btn = "inline-flex items-center justify-center gap-1.5 min-h-9 px-3 rounded-lg text-xs font-medium border transition-colors";
export const leadBtn = `${btn} border-border text-foreground hover:bg-muted`;

/** Call, WhatsApp, Log a call, Schedule Visit — each shown only to someone allowed to do it. `compact` is for a row of
 *  a list: icons only, and no Schedule Visit (the row's menu has it). `noLog` where the call form is already open. */
export const LeadActionButtons: React.FC<{ lead: ActionLead & { Classification?: string }; closed?: boolean; compact?: boolean; noLog?: boolean }> = ({ lead, closed, compact, noLog }) => {
  const { canDoAction } = useAuth();
  const [open, setOpen] = useState<"call" | "log" | "visit" | null>(null);
  const close = () => setOpen(null);
  // A phone dials straight away; a computer shows the number to dial or copy.
  const call = () => {
    if (window.matchMedia("(pointer: coarse)").matches) window.location.href = `tel:${lead.Mobile}`;
    else setOpen("call");
  };
  const small = compact ? "w-9 !px-0" : "";
  const text = (words: string) => (compact ? <span className="sr-only">{words}</span> : words);
  return (
    <>
      {lead.Mobile && (
        <>
          <button type="button" onClick={call} title="Call" className={`${btn} ${small} bg-primary/10 text-primary border-primary/30 hover:bg-primary/20`}><Phone size={13} /> {text("Call")}</button>
          <a href={`https://wa.me/${toWhatsAppNumber(lead.Mobile)}`} target="_blank" rel="noreferrer" title="WhatsApp" className={`${leadBtn} ${small}`}><MessageCircle size={13} /> {text("WhatsApp")}</a>
        </>
      )}
      {!noLog && canDoAction("sa-inquiry", "create") && (
        <button type="button" onClick={() => setOpen("log")} title="Log a call" className={`${leadBtn} ${small}`}><MessageSquarePlus size={13} /> {text("Log a call")}</button>
      )}
      {!closed && !compact && canDoAction("sa-site-visits", "create") && (
        <button type="button" onClick={() => setOpen("visit")} className={`${btn} bg-emerald-500/10 text-emerald-600 border-emerald-500/30 hover:bg-emerald-500/20`}><MapPin size={13} /> Schedule Visit</button>
      )}

      {open === "call" && <CallDialog applicantName={lead.CustomerName || ""} mobile={lead.Mobile!} onClose={close} />}
      {open === "visit" && <ScheduleVisitDialog lead={lead} onClose={close} />}
      {open === "log" && <LogDialog lead={lead} onClose={close} />}
    </>
  );
};

export interface FreeUnit { Id: number; UnitName: string; FloorNo?: number; UnitType?: string; AreaSqFt?: number; BlockName?: string; ProjectName?: string; Price?: number }
export const unitLine = (u: Omit<FreeUnit, "Id" | "UnitName">) =>
  [u.ProjectName, u.BlockName, u.FloorNo != null && `Floor ${u.FloorNo}`, u.UnitType, Number(u.AreaSqFt) > 0 && `${Number(u.AreaSqFt).toLocaleString("en-IN")} sq ft`].filter(Boolean).join(" · ");

/** Units still for sale that suit the lead's BHK and budget, or that match the typed words. */
export const useFreeUnits = (leadId: number, q = "", enabled = true) =>
  useQuery<{ total: number; units: FreeUnit[] }>({
    queryKey: ["sa-lead", leadId, "free-units", q],
    queryFn: async () => {
      const res = await fetchWithAuth(`/api/sa/leads/${leadId}/free-units${q ? `?q=${encodeURIComponent(q)}` : ""}`);
      if (!res.ok) throw await failure(res, "Couldn't load the matching units.");
      return res.json();
    },
    enabled, placeholderData: keepPreviousData,
  });

/** The list of matching units with a search box; `onPick` makes every unit a button. */
export const FreeUnits: React.FC<{ leadId: number; onPick?: (u: FreeUnit) => void }> = ({ leadId, onPick }) => {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  React.useEffect(() => { const t = setTimeout(() => setQ(typed.trim()), 300); return () => clearTimeout(t); }, [typed]);
  const { data, isLoading, error } = useFreeUnits(leadId, q);
  return (
    <div className="space-y-3">
      <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search by unit, block or project" aria-label="Search units" className={inputCls} />
      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p>
        : error ? <p className="text-sm text-red-600">{(error as Error).message}</p>
        : !data?.units.length ? <p className="text-sm text-muted-foreground">No available unit matches.</p>
        : (
          <>
            <ul className="divide-y divide-border rounded-lg border border-border max-h-[45vh] overflow-y-auto">
              {data.units.map((u) => {
                const row = (
                  <>
                    <span className="min-w-0 text-left"><span className="block text-sm font-medium text-foreground">{u.UnitName}</span><span className="block text-xs text-muted-foreground">{unitLine(u)}</span></span>
                    <span className="shrink-0 text-sm font-medium tabular-nums">{u.Price ? moneyText(u.Price) : <span className="text-xs font-normal text-muted-foreground">Rate not set</span>}</span>
                  </>
                );
                const cls = "flex w-full items-start justify-between gap-3 px-3 py-2";
                return <li key={u.Id}>{onPick ? <button type="button" onClick={() => onPick(u)} className={`${cls} hover:bg-muted`}>{row}</button> : <div className={cls}>{row}</div>}</li>;
              })}
            </ul>
            <p className="text-xs text-muted-foreground">Showing {data.units.length} of {data.total}. Prices are area × rate, before GST and charges.</p>
          </>
        )}
    </div>
  );
};

// ── What is learnt while selling: units shown, who decides ───────────────────
export interface SavedUnit extends Omit<FreeUnit, "Price"> { UnitId: number; ShownOn?: string; Reaction?: string; OfferedPrice?: number; Remarks?: string }
export interface Person { Id: number; Name: string; Relation?: string; Mobile?: string; VisitedOn?: string }
export const REACTIONS: Record<string, [string, "good" | "wait" | "bad"]> = { Liked: ["Liked", "good"], Thinking: ["Thinking", "wait"], NotLiked: ["Not liked", "bad"] };
export type Values = Record<string, string>;
export const FormDialog: React.FC<{ title: string; saveText?: string; canSave?: boolean; onSave: () => Promise<unknown>; done: string; leadId: number; onClose: () => void; onRemove?: () => Promise<unknown>; children: React.ReactNode }> =
  ({ title, saveText = "Save", canSave = true, onSave, done, leadId, onClose, onRemove, children }) => {
    const qc = useQueryClient();
    const [saving, setSaving] = useState(false);
    const run = async (work: () => Promise<unknown>, message: string) => {
      setSaving(true);
      try { await work(); toast.success(message); onClose(); await refreshSa(qc); }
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
export const saveLearnt = (leadId: number, kind: string, id: number | undefined, values: object) =>
  send(`/api/sa/leads/${leadId}/learnt/${kind}${id ? `/${id}` : ""}`, id ? "PUT" : "POST", values, "Couldn't save.");
export const removeLearnt = (leadId: number, kind: string, id: number) => send(`/api/sa/leads/${leadId}/learnt/${kind}/${id}`, "DELETE", undefined, "Couldn't save.");
export const ymd = (d: unknown) => String(d ?? "").slice(0, 10);

export const UnitDialog: React.FC<{ leadId: number; row?: SavedUnit; start?: FreeUnit; on?: string; onClose: () => void }> = ({ leadId, row, start, on, onClose }) => {
  const [unit, setUnit] = useState<FreeUnit | undefined>(start);
  const [f, setF] = useState<Values>({ ShownOn: row ? ymd(row.ShownOn) : on ?? isoDay(), Reaction: row?.Reaction ?? "", OfferedPrice: row?.OfferedPrice ? String(row.OfferedPrice) : "", Remarks: row?.Remarks ?? "" });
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

export const PersonDialog: React.FC<{ leadId: number; row?: Person; on?: string; onClose: () => void }> = ({ leadId, row, on, onClose }) => {
  const [f, setF] = useState<Values>({ Name: row?.Name ?? "", Relation: row?.Relation ?? "", Mobile: row?.Mobile ?? "", VisitedOn: row ? ymd(row.VisitedOn) : on ?? "" });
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

// ── Site visits ──────────────────────────────────────────────────────────────
export interface SiteVisit {
  Id: number; LeadId: number; LeadUid?: string; CustomerName?: string; Mobile?: string; Email?: string; Classification?: string; LeadStatus: string;
  ProjectName?: string; PreferredDate?: string; PreferredTime?: string; ExecutiveId?: number; ExecutiveName?: string; SalespersonName?: string;
  PickupRequired?: boolean; CustomerNotes?: string; Status: string; BhkPreference?: string; PropertyType?: string; BudgetMin?: number; BudgetMax?: number;
}
const VISITS = "/api/sa/site-visits";
export const VISIT_STATUSES = ["Scheduled", "Confirmed", "Rescheduled", "Completed", "NoShow", "Cancelled"];
export const isVisitOpen = (v: { Status: string }) => !["Completed", "Cancelled", "NoShow"].includes(v.Status);

/** The projects a visit can be to, and the project names on visits so far. */
export const useVisitProjects = () =>
  useQuery<{ projects: string[]; used: string[] }>({
    queryKey: ["sa-visit-projects"],
    queryFn: async () => {
      const res = await fetchWithAuth(`${VISITS}/projects`);
      if (!res.ok) throw await failure(res, "Couldn't load the projects.");
      return res.json();
    },
    staleTime: 5 * 60_000,
  });

/** Finds the lead a new visit or task is for: open leads only, unless `closed`. */
const PickLead: React.FC<{ onPick: (l: ActionLead) => void; closed?: boolean }> = ({ onPick, closed }) => {
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  React.useEffect(() => { const t = setTimeout(() => setQ(typed.trim()), 300); return () => clearTimeout(t); }, [typed]);
  const { data, error } = useQuery({
    queryKey: ["sa-lead-list", "pick", q],
    queryFn: () => fetchLeadList<{ rows: (ActionLead & { Status: string; SalespersonName?: string })[] }>(`q=${encodeURIComponent(q)}&pageSize=20`),
    placeholderData: keepPreviousData,
  });
  const open = (data?.rows ?? []).filter((l) => closed || !LEAD_CLOSED_STATUSES.includes(l.Status)).slice(0, 8);
  return (
    <div className="space-y-3">
      <input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, mobile or lead ID" aria-label="Search leads" className={inputCls} />
      {error ? <p className="text-sm text-red-600">{(error as Error).message}</p> : !data ? <p className="text-sm text-muted-foreground">Loading…</p>
        : !open.length ? <p className="text-sm text-muted-foreground">{closed ? "No leads match." : "No open lead matches."}</p> : (
          <ul className="divide-y divide-border rounded-lg border border-border max-h-[50vh] overflow-y-auto">
            {open.map((l) => (
              <li key={l.Id}><button type="button" onClick={() => onPick(l)} className="flex w-full items-start justify-between gap-3 px-3 py-2 text-left hover:bg-muted">
                <span><span className="block text-sm font-medium text-foreground">{l.CustomerName}</span><span className="block text-xs text-muted-foreground">{[l.LeadUid, l.Mobile].filter(Boolean).join(" · ")}</span></span>
                <span className="shrink-0 text-xs text-muted-foreground">{l.SalespersonName || "Not given out"}</span>
              </button></li>
            ))}
          </ul>
        )}
    </div>
  );
};

/** Books a visit, or changes one (`visit`). Without a lead it asks for one first. */
export const ScheduleVisitDialog: React.FC<{ lead?: ActionLead; visit?: SiteVisit; project?: string; day?: string; onClose: () => void }> = ({ lead, visit, project, day, onClose }) => {
  const qc = useQueryClient();
  const { canDoAction } = useAuth();
  const [picked, setPicked] = useState<ActionLead | undefined>(visit ? { Id: visit.LeadId, CustomerName: visit.CustomerName, LeadUid: visit.LeadUid, Mobile: visit.Mobile } : lead);
  const [form, setForm] = useState({
    ProjectName: visit?.ProjectName ?? project ?? "", PreferredDate: visit ? ymd(visit.PreferredDate) : day ?? "", PreferredTime: visit?.PreferredTime?.slice(0, 5) ?? "",
    ExecutiveId: String(visit?.ExecutiveId ?? ""), PickupRequired: visit?.PickupRequired ? "Yes" : "No", CustomerNotes: visit?.CustomerNotes ?? "", Status: visit?.Status ?? "Scheduled",
  });
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const { data: users = [] } = useSalesUsers();
  const { data: names } = useVisitProjects();
  // An older visit keeps the project name it was saved with.
  const projects = [...new Set([...(names?.projects ?? []), form.ProjectName].filter(Boolean))];

  const run = async (work: () => Promise<unknown>, done: string) => {
    setSaving(true);
    try { await work(); toast.success(done); onClose(); await refreshSa(qc); }
    catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setSaving(false); }
  };
  const save = () => run(() => send(visit ? `${VISITS}/${visit.Id}` : VISITS, visit ? "PUT" : "POST", {
    ...(visit ? {} : { LeadId: picked!.Id }),
    ProjectName: form.ProjectName || null,
    PreferredDate: form.PreferredDate || null,
    PreferredTime: form.PreferredTime || null,
    ExecutiveId: form.ExecutiveId ? parseInt(form.ExecutiveId) : null,
    PickupRequired: form.PickupRequired === "Yes",
    CustomerNotes: form.CustomerNotes || null,
    Status: form.Status,
  }, visit ? "Couldn't update the visit." : "Couldn't schedule the visit."), visit ? "Site visit updated" : "Site visit scheduled");

  if (removing) return <LeadConfirm title="Remove visit" lead={picked!} onClose={() => setRemoving(false)} onConfirm={() => run(() => send(`${VISITS}/${visit!.Id}`, "DELETE", undefined, "Couldn't remove the visit."), "Site visit removed")} />;
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="font-heading text-base">{!picked ? "Who is visiting?" : visit ? "Edit Site Visit" : "Schedule Site Visit"}</DialogTitle></DialogHeader>
        {!picked ? <PickLead onPick={setPicked} /> : (
          <>
            <LeadLine lead={picked} />
            <div className="grid grid-cols-2 gap-3">
              <Labelled text="Project Name" className="col-span-2 sm:col-span-1">
                <select value={form.ProjectName} onChange={set("ProjectName")} className={inputCls}>
                  <option value="">Select project</option>
                  {projects.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </Labelled>
              <Labelled text="Assigned Executive" className="col-span-2 sm:col-span-1">
                <SearchableNativeSelect value={form.ExecutiveId} onChange={set("ExecutiveId")} className={inputCls}>
                  <option value="">Select executive</option>
                  {users.map((u) => <option key={u.Id} value={String(u.Id)}>{`${u.Name} (${u.role.replace(/_/g, " ")})`}</option>)}
                </SearchableNativeSelect>
              </Labelled>
              <Labelled text="Preferred Date"><DateInput value={form.PreferredDate} min={visit ? undefined : isoDay()} onChange={set("PreferredDate")} className={inputCls} /></Labelled>
              <Labelled text="Preferred Time"><input type="time" value={form.PreferredTime} onChange={set("PreferredTime")} className={inputCls} /></Labelled>
              <Labelled text="Pickup Required">
                <select value={form.PickupRequired} onChange={set("PickupRequired")} className={inputCls}>
                  <option value="No">No</option>
                  <option value="Yes">Yes</option>
                </select>
              </Labelled>
              {visit && (
                <Labelled text="Status">
                  <select value={form.Status} onChange={set("Status")} className={inputCls}>{VISIT_STATUSES.map((s) => <option key={s} value={s}>{getStatusLabel(s)}</option>)}</select>
                </Labelled>
              )}
              <Labelled text="Customer Notes" className="col-span-2">
                <textarea value={form.CustomerNotes} onChange={set("CustomerNotes")} rows={2} className={`${inputCls} resize-none`} placeholder="Pickup address, who is coming, what they want to see…" />
              </Labelled>
            </div>
            <div className="flex justify-end gap-2 pt-2 border-t border-border">
              {visit && canDoAction("sa-site-visits", "delete") && <button type="button" disabled={saving} onClick={() => setRemoving(true)} className={`${leadBtn} mr-auto text-red-600`}>Remove</button>}
              <button type="button" onClick={onClose} className={leadBtn}>Cancel</button>
              <button type="button" onClick={save} disabled={saving} className="min-h-9 px-4 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40 transition-colors">{saving ? "Saving…" : visit ? "Save" : "Schedule Visit"}</button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};

/** One visit with who else decides and the units shown that day. */
export const useVisit = (id: number) =>
  useQuery<SiteVisit & { people: Person[]; units: SavedUnit[] }>({
    queryKey: ["sa-visit", id],
    queryFn: async () => {
      const res = await fetchWithAuth(`${VISITS}/${id}`);
      if (!res.ok) throw await failure(res, "Couldn't load the visit.");
      return res.json();
    },
  });

/** How a visit went, in one save: whether they came, who came along, what they said, interest and the next call. Units
 *  and new people are saved as they are added. Nothing is required. */
export const VisitResultForm: React.FC<{ visitId: number; came?: boolean; onSaved: () => void }> = ({ visitId, came: start = true, onSaved }) => {
  const qc = useQueryClient();
  const { canDoAction } = useAuth();
  const { data: v, error } = useVisit(visitId);
  const [came, setCame] = useState(start);
  const [people, setPeople] = useState<number[]>([]);
  const [form, setForm] = useState({ Remarks: "", Classification: "", NextFollowupDate: "" });
  const [adding, setAdding] = useState<"unit" | "person" | SavedUnit | null>(null);
  const [again, setAgain] = useState(false);
  const [saving, setSaving] = useState(false);
  React.useEffect(() => setCame(start), [start, visitId]);
  if (error) return <p className="text-sm text-red-600">{(error as Error).message}</p>;
  if (!v) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const put = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const canLearn = canDoAction("sa-leads", "edit");
  const canRate = canLearn || canDoAction("sa-inquiry", "create");
  const lead = { Id: v.LeadId, CustomerName: v.CustomerName, LeadUid: v.LeadUid, Mobile: v.Mobile };
  const day = ymd(v.PreferredDate);
  const on = day && day <= isoDay() ? day : isoDay();
  const wasThere = (p: Person) => people.includes(p.Id) || ymd(p.VisitedOn) === on;
  const save = async (then?: () => void) => {
    setSaving(true);
    try {
      await send(`${VISITS}/${visitId}/result`, "PUT", {
        Came: came, People: people, Remarks: form.Remarks, Classification: form.Classification || null, NextFollowupDate: form.NextFollowupDate || null,
      }, "Couldn't save the visit.");
      toast.success(`${v.CustomerName}: ${came ? "visit saved" : "didn't come, saved"}`);
      await refreshSa(qc);
      (then ?? onSaved)();
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setSaving(false); }
  };
  const add = (what: "unit" | "person", text: string) => canLearn && <button type="button" onClick={() => setAdding(what)} className={leadBtn}><Plus size={13} /> {text}</button>;
  if (again) return <ScheduleVisitDialog lead={lead} project={v.ProjectName} onClose={onSaved} />;
  return (
    <div className="space-y-4">
      <Choices label="Did they come?" hideLabel options={[{ value: "yes", label: "Came" }, { value: "no", label: "Didn't come" }]} value={came ? "yes" : "no"} onPick={(x) => setCame(x === "yes")} />
      {came && (v.people.length > 0 || canLearn) && (
        <fieldset>
          <legend className="text-xs text-muted-foreground mb-1.5">Who came with them?</legend>
          <div className="flex flex-wrap gap-1.5">
            {v.people.map((p) => (
              <button key={p.Id} type="button" disabled={ymd(p.VisitedOn) === on} aria-pressed={wasThere(p)} onClick={() => setPeople((x) => (x.includes(p.Id) ? x.filter((n) => n !== p.Id) : [...x, p.Id]))}
                className={`${btn} ${wasThere(p) ? "border-primary text-primary bg-primary/10" : "border-border text-foreground hover:bg-muted"}`}>{p.Name}{p.Relation ? ` (${p.Relation})` : ""}</button>
            ))}
            {add("person", "Add person")}
          </div>
        </fieldset>
      )}
      {came && (v.units.length > 0 || canLearn) && (
        <fieldset>
          <legend className="text-xs text-muted-foreground mb-1.5">Units shown</legend>
          <div className="flex flex-wrap gap-1.5">
            {v.units.map((u) => <button key={u.Id} type="button" disabled={!canLearn} onClick={() => setAdding(u)} title={unitLine(u)} className={`${btn} border-primary text-primary bg-primary/10`}>{[u.UnitName, u.Reaction && REACTIONS[u.Reaction]?.[0]].filter(Boolean).join(" · ")}</button>)}
            {add("unit", "Add unit")}
          </div>
        </fieldset>
      )}
      <Labelled text="What they said">
        <textarea value={form.Remarks} onChange={(e) => put({ Remarks: e.target.value })} rows={2} className={`${inputCls} resize-none`} placeholder={came ? "What they liked, what they asked for…" : "Why they didn't come…"} />
      </Labelled>
      {canRate && (
        <Choices label="How interested?" options={LEAD_CLASSIFICATIONS.map((c) => ({ value: c, label: getStatusLabel(c) }))} value={form.Classification || v.Classification || ""}
          onPick={(c) => put({ Classification: form.Classification === c ? "" : c })} />
      )}
      <Choices label="Next call" options={nextDays()} value={form.NextFollowupDate || (came ? "" : isoDay(1))} onPick={(d) => put({ NextFollowupDate: form.NextFollowupDate === d ? "" : d })}>
        <span className="w-40"><DateInput aria-label="Next call date" value={form.NextFollowupDate} min={isoDay()} onChange={(e) => put({ NextFollowupDate: e.target.value })} className={inputCls} /></span>
      </Choices>
      <div className="flex flex-wrap justify-end gap-2">
        {canDoAction("sa-site-visits", "create") && !LEAD_CLOSED_STATUSES.includes(v.LeadStatus) && <button type="button" disabled={saving} onClick={() => save(() => setAgain(true))} className={`${leadBtn} disabled:opacity-40`}>{came ? "Save and book second visit" : "Save and book again"}</button>}
        <button type="button" disabled={saving} onClick={() => save()} className="min-h-9 px-5 btn-module text-white text-sm font-medium rounded-lg disabled:opacity-40 transition-colors">{saving ? "Saving…" : "Save"}</button>
      </div>
      {adding === "person" && <PersonDialog leadId={v.LeadId} on={on} onClose={() => setAdding(null)} />}
      {adding && adding !== "person" && <UnitDialog leadId={v.LeadId} row={adding === "unit" ? undefined : adding} on={on} onClose={() => setAdding(null)} />}
    </div>
  );
};

export const VisitResultDialog: React.FC<{ visitId: number; came?: boolean; onClose: () => void }> = ({ visitId, came, onClose }) => (
  <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
    <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
      <DialogHeader><DialogTitle className="font-heading text-base">How did the visit go?</DialogTitle></DialogHeader>
      <VisitResultForm visitId={visitId} came={came} onSaved={onClose} />
    </DialogContent>
  </Dialog>
);

/** Available units that suit what the customer wants. */
export const MatchingUnitsDialog: React.FC<{ lead: ActionLead; wants: string; onClose: () => void }> = ({ lead, wants, onClose }) => (
  <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
    <DialogContent className="max-w-lg">
      <DialogHeader><DialogTitle className="font-heading text-base">Matching units</DialogTitle></DialogHeader>
      <p className="text-sm text-muted-foreground">{lead.CustomerName} · {wants}</p>
      <FreeUnits leadId={lead.Id} />
    </DialogContent>
  </Dialog>
);

/** Marks a lead Lost, or fills in the reason later. Both answers can be left out. */
export const LostDialog: React.FC<{ lead: ActionLead & { Status?: string; LostReason?: string; ContactAgainOn?: string }; reasons: string[]; onClose: () => void }> = ({ lead, reasons, onClose }) => {
  const qc = useQueryClient();
  const already = lead.Status === "Lost";
  // Lost again after being reopened: asked afresh, not with the last reason already picked.
  const [reason, setReason] = useState((already && lead.LostReason) || "");
  const [again, setAgain] = useState(String((already && lead.ContactAgainOn) || "").slice(0, 10));
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await send(`/api/sa/leads/${lead.Id}`, "PUT", { Status: "Lost", LostReason: reason || null, ContactAgainOn: again || null }, "Couldn't update the lead.");
      toast.success(already ? "Reason saved" : "Lead marked as lost");
      onClose();
      await refreshSa(qc);
    } catch (e) { toast.error(translateError((e as Error).message)); }
    finally { setSaving(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle className="font-heading text-base">{already ? "Why was it lost?" : "Mark as Lost"}</DialogTitle></DialogHeader>
        <LeadLine lead={lead} />
        <fieldset>
          <legend className="text-xs text-muted-foreground mb-1">Why was it lost? (optional)</legend>
          <div className="flex flex-wrap gap-1.5">
            {reasons.map((r) => (
              <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(reason === r ? "" : r)}
                className={`${btn} ${reason === r ? "border-primary text-primary bg-primary/10" : "border-border text-foreground hover:bg-muted"}`}>{r}</button>
            ))}
          </div>
        </fieldset>
        <Labelled text="Contact again on (optional)"><DateInput value={again} min={isoDay()} onChange={(e) => setAgain(e.target.value)} className={inputCls} /></Labelled>
        <div className="flex justify-end gap-2 pt-2 border-t border-border">
          <button type="button" onClick={onClose} className={leadBtn}>Cancel</button>
          <button type="button" onClick={save} disabled={saving} className="px-4 py-1.5 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">{saving ? "Saving…" : already ? "Save" : "Mark as Lost"}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

/** Local date as yyyy-mm-dd, `days` from today, or from another such date. */
export const isoDay = (days = 0, from?: string) => {
  const d = from ? new Date(`${from}T00:00`) : new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Runs one save per lead, a few at a time, and says how many went through. */
export async function forEachLead<T>(list: T[], run: (item: T) => Promise<unknown>) {
  let done = 0;
  let error = "";
  for (let i = 0; i < list.length; i += 5) {
    const results = await Promise.allSettled(list.slice(i, i + 5).map(run));
    for (const r of results) {
      if (r.status === "fulfilled") done++;
      else error = (r.reason as Error).message;
    }
  }
  return { done, failed: list.length - done, error };
}

/** "Nobody picked up": logged as a call, and the server sets the next one for tomorrow. */
export const logMissedCall = (leadId: number, Outcome: "Not Answered" | "Busy") =>
  send(`/api/sa/inquiry/${leadId}/call`, "POST", { Outcome }, "Couldn't log the call.");

export interface SalesUser { Id: number; Name: string; Email?: string; role: string; SalesKind?: "lead" | "person" | null; TeamLeadId?: number; TeamLeadName?: string }
/** What the signed-in person is in sales, from the Approval Setup switches. Until it is known nobody is a `manager`. */
export const useSalesKind = () => {
  const { data, isPending } = useQuery<Pick<SalesUser, "SalesKind">>({
    queryKey: ["sa-sales-kind"],
    queryFn: async () => {
      const res = await fetchWithAuth("/api/sa/leads/me");
      if (!res.ok) throw await failure(res, "Couldn't load the salespeople.");
      return res.json();
    },
    staleTime: 60_000,
  });
  const kind = data?.SalesKind;
  return { ready: !isPending, lead: kind === "lead", person: kind === "person", manager: !!data && kind !== "person" };
};
export const useSalesUsers = (enabled = true) =>
  useQuery<SalesUser[]>({
    queryKey: ["sa-users-options"],
    queryFn: async () => {
      const res = await fetchWithAuth("/api/sa/leads/users");
      if (!res.ok) throw await failure(res, "Couldn't load the salespeople.");
      return res.json();
    },
    enabled, staleTime: 60_000,
  });
/** Campaigns to filter by; none for someone who may not see them. */
/** The salespeople this person gives leads to: a team lead, only their own team. */
export const useSalespeople = (enabled = true) => {
  const { currentUser } = useAuth();
  const { data = [] } = useSalesUsers(enabled);
  const team = useSalesKind().lead ? Number(currentUser?.id) : null;
  return data.filter((u) => u.SalesKind === "person" && u.TeamLeadId && (!team || u.TeamLeadId === team));
};

/** Gives one or several leads to a salesperson, and with that to their team lead. */
export const OwnerDialog: React.FC<{ leads: (ActionLead & { AssignedSalespersonId?: number })[]; onClose: () => void; onDone?: () => void }> = ({ leads, onClose, onDone }) => {
  const qc = useQueryClient();
  const only = leads.length === 1 ? leads[0] : null;
  const now = Number(only?.AssignedSalespersonId) || null;
  const [to, setTo] = useState(String(now ?? ""));
  const [saving, setSaving] = useState(false);
  const people = useSalespeople();
  const { data: users } = useSalesUsers();
  const noTeams = !!users && !users.some((u) => u.SalesKind === "person" && u.TeamLeadId);
  const teams = [...new Map(people.map((u) => [u.TeamLeadId!, u.TeamLeadName])).entries()];
  const chosen = people.find((u) => String(u.Id) === to);
  const canSave = !!chosen && chosen.Id !== now && !saving;
  const save = async () => {
    if (!chosen) return;
    setSaving(true);
    const r = await forEachLead(leads, (l) => send(`/api/sa/leads/${l.Id}`, "PUT", { AssignedSalespersonId: chosen.Id, AssignedTeamLeadId: chosen.TeamLeadId }, "Couldn't update the lead."));
    setSaving(false);
    if (r.done) toast.success(only ? (now ? "Salesperson changed" : `Given to ${chosen.Name}`) : `${plural(r.done, "lead")} given to ${chosen.Name}`);
    if (r.failed) toast.error(only ? translateError(r.error) : `${plural(r.failed, "lead")} not given. ${translateError(r.error)}`);
    if (r.done) { onDone?.(); onClose(); }
    await refreshSa(qc);
  };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle className="font-heading text-base">{now ? "Change salesperson" : "Give to a salesperson"}</DialogTitle></DialogHeader>
        {only ? <LeadLine lead={only} /> : <p className="text-sm text-muted-foreground">{leads.length} leads selected</p>}
        <Labelled text="Salesperson">
          <select value={chosen ? to : ""} onChange={(e) => setTo(e.target.value)} className={inputCls}>
            <option value="">Choose a salesperson</option>
            {teams.map(([id, name]) => <optgroup key={id} label={name}>{people.filter((u) => u.TeamLeadId === id).map((u) => <option key={u.Id} value={u.Id}>{u.Name}{u.Email ? ` · ${u.Email}` : ""}</option>)}</optgroup>)}
          </select>
        </Labelled>
        {noTeams && <p className="text-xs text-muted-foreground">No salesperson is in a team yet. Add them in Setup &gt; Teams.</p>}
        <div className="flex justify-end gap-2 pt-2 border-t border-border">
          <button type="button" onClick={onClose} className={leadBtn}>Cancel</button>
          <button type="button" onClick={save} disabled={!canSave} className="px-4 py-1.5 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">{saving ? "Saving…" : "Save"}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

export interface LeadTask {
  Id: number; LeadId: number; Title: string; Description?: string; AssignedTo?: number; DueDate?: string; Priority: string; Status: string; CompletedAt?: string; Section: string;
  CreatedBy?: number; CreatedAt?: string; AssigneeName?: string; CreatedByName?: string; LeadUid?: string; CustomerName?: string; Mobile?: string; LeadStatus: string; Classification?: string;
}
export const TASKS = "/api/sa/lead-tasks";
export const TASK_PRIORITIES = ["Low", "Normal", "High", "Urgent"];
/** The clock time a task is due, as "16:00", or nothing when only a day was given. */
export const taskTime = (due: unknown) => { const t = String(due ?? "").slice(11, 16); return t > "00:00" ? t : ""; };
/** Adds a task, or changes one (`task`). Without a lead it asks for one first. */
export const TaskDialog: React.FC<{ lead?: ActionLead; task?: LeadTask; onClose: () => void }> = ({ lead, task, onClose }) => {
  const { currentUser } = useAuth();
  const { data: users = [] } = useSalesUsers();
  const [picked, setPicked] = useState<ActionLead | undefined>(task ? { Id: task.LeadId, CustomerName: task.CustomerName, LeadUid: task.LeadUid, Mobile: task.Mobile } : lead);
  const [f, setF] = useState<Values>({
    Title: task?.Title ?? "", AssignedTo: String(task?.AssignedTo ?? currentUser?.id ?? ""), DueDate: task ? `${ymd(task.DueDate)}${taskTime(task.DueDate) && `T${taskTime(task.DueDate)}`}` : isoDay(),
    Priority: task?.Priority ?? "Normal", Description: task?.Description ?? "",
  });
  const set = (key: string) => (e: { target: { value: string } }) => setF((v) => ({ ...v, [key]: e.target.value }));
  // Whoever has it now stays in the list, even without a sales role.
  const holder = f.AssignedTo && !users.some((u) => String(u.Id) === f.AssignedTo);
  if (!picked) return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="font-heading text-base">Which lead is it for?</DialogTitle></DialogHeader>
        <PickLead closed onPick={setPicked} />
      </DialogContent>
    </Dialog>
  );
  return (
    <FormDialog title={task ? "Edit task" : "New task"} saveText={task ? "Save" : "Add task"} leadId={picked.Id} done={task ? "Task updated" : "Task created"} canSave={!!f.Title.trim()} onClose={onClose}
      onSave={() => send(task ? `${TASKS}/${task.Id}` : `${TASKS}/lead/${picked.Id}`, task ? "PUT" : "POST", { ...f, Title: f.Title.trim(), AssignedTo: f.AssignedTo || null, DueDate: f.DueDate || null }, task ? "Couldn't update the task." : "Couldn't create the task.")}>
      <div className="sm:col-span-2"><LeadLine lead={picked} /></div>
      <Labelled text="Task" className="sm:col-span-2"><input value={f.Title} maxLength={200} onChange={set("Title")} className={inputCls} placeholder="Send the price sheet" /></Labelled>
      <Labelled text="Assign to">
        <SearchableNativeSelect value={f.AssignedTo} onChange={set("AssignedTo")} className={inputCls}>
          {holder && <option value={f.AssignedTo}>{task?.AssigneeName ?? "Me"}</option>}
          {users.map((u) => <option key={u.Id} value={String(u.Id)}>{String(u.Id) === String(currentUser?.id) ? `${u.Name} (me)` : u.Name}</option>)}
        </SearchableNativeSelect>
      </Labelled>
      <Labelled text="Due"><DateTimeInput value={f.DueDate} onChange={set("DueDate")} className={inputCls} /></Labelled>
      <Labelled text="Priority"><select value={f.Priority} onChange={set("Priority")} className={inputCls}>{TASK_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}</select></Labelled>
      <Labelled text="Notes" className="sm:col-span-2"><textarea rows={2} value={f.Description} onChange={set("Description")} className={`${inputCls} resize-none`} placeholder="Anything the assignee should know" /></Labelled>
    </FormDialog>
  );
};

export type Movable = { kind: "lead" | "visit" | "task"; id: number; lead: ActionLead; time?: string };

const moveTo = (m: Movable, date: string, time: string, reason: string) =>
  m.kind === "visit" ? send(`/api/sa/site-visits/${m.id}`, "PUT", { PreferredDate: date, PreferredTime: time || null, Status: "Rescheduled" }, "Couldn't reschedule the visit.")
  : m.kind === "task" ? send(`/api/sa/lead-tasks/${m.id}`, "PUT", { DueDate: time ? `${date}T${time}` : date }, "Couldn't reschedule the task.")
  // A call has no record of its own: a note with the new date is what moves it, so every move shows in the lead's history.
  : send(`/api/sa/lead-activities/lead/${m.lead.Id}`, "POST", { ActivityType: "Note", Summary: `Follow-up moved to ${fmtDay(date)}${reason.trim() ? ` — ${reason.trim()}` : ""}`, NextFollowupDate: date }, "Couldn't reschedule the call.");

/** Moves one call, visit or task, or several calls, to another day. */
export const RescheduleDialog: React.FC<{ items: Movable[]; onClose: () => void; onDone?: () => void }> = ({ items, onClose, onDone }) => {
  const qc = useQueryClient();
  const [date, setDate] = useState(isoDay(1));
  const [time, setTime] = useState(items[0]?.time?.slice(0, 5) ?? "");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const only = items.length === 1 ? items[0] : null;
  const past = !date || date < isoDay();

  const save = async () => {
    setSaving(true);
    const r = await forEachLead(items, (m) => moveTo(m, date, only ? time : m.time ?? "", reason));
    setSaving(false);
    if (r.done) toast.success(only ? `Moved to ${fmtDay(date)}` : `${r.done} moved to ${fmtDay(date)}`);
    if (r.failed) toast.error(only ? translateError(r.error) : `${r.failed} not moved. ${translateError(r.error)}`);
    if (r.done) { onDone?.(); onClose(); }
    await refreshSa(qc);
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle className="font-heading text-base">Reschedule</DialogTitle></DialogHeader>
        {only ? <LeadLine lead={only.lead} /> : <p className="text-sm text-muted-foreground">{plural(items.length, items[0]?.kind === "task" ? "task" : "lead")} selected</p>}
        <div className="flex flex-wrap gap-1.5">
          {nextDays().map(({ label, value }) => (
            <button key={label} type="button" aria-pressed={date === value} onClick={() => setDate(value)}
              className={`${btn} ${date === value ? "border-primary text-primary bg-primary/10" : "border-border text-foreground hover:bg-muted"}`}>{label}</button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Labelled text="New date"><DateInput value={date} min={isoDay()} onChange={(e) => setDate(e.target.value)} className={inputCls} /></Labelled>
          {only && only.kind !== "lead" && <Labelled text="Time"><input type="time" value={time} onChange={(e) => setTime(e.target.value)} className={inputCls} /></Labelled>}
          {items.every((m) => m.kind === "lead") && (
            <Labelled text="Reason (optional)" className="col-span-2"><input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} className={inputCls} /></Labelled>
          )}
        </div>
        {past && <p className="text-xs text-red-600">Choose today or a later date.</p>}
        <div className="flex justify-end gap-2 pt-2 border-t border-border">
          <button type="button" onClick={onClose} className={leadBtn}>Cancel</button>
          <button type="button" onClick={save} disabled={saving || past} className="px-4 py-1.5 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">{saving ? "Moving…" : "Reschedule"}</button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

/** One message to one or several leads. Asks again before several go out, since they can't be taken back. */
export const MessageDialog: React.FC<{ leads: (ActionLead & { Email?: string })[]; onClose: () => void; onDone?: () => void }> = ({ leads, onClose, onDone }) => {
  const qc = useQueryClient();
  const { data: channels = [], isLoading } = useSaMessagingStatus();
  const [channel, setChannel] = useState<LeadMessageChannel | "">("");
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [sure, setSure] = useState(false);
  const [sending, setSending] = useState(false);
  const only = leads.length === 1 ? leads[0] : null;
  const ready = channels.filter((c) => c.ready);
  const picked = channel || ready[0]?.type || "";
  const reachable = leads.filter((l) => (picked === "Email" ? l.Email : l.Mobile));
  const canSend = !!picked && !!text.trim() && (picked !== "Email" || !!subject.trim()) && reachable.length > 0;

  const go = async () => {
    if (!only && !sure) { setSure(true); return; }
    setSending(true);
    const r = await forEachLead(reachable, (l) => send(`/api/sa/lead-activities/lead/${l.Id}/send`, "POST", { channel: picked, subject: subject.trim() || undefined, text: text.trim() }, "Message not sent"));
    setSending(false);
    if (r.done) toast.success(only ? `${picked} sent — recorded in the lead's history` : `${r.done} sent — recorded in each lead's history`);
    if (r.failed) toast.error(`${r.failed} not sent. ${translateError(r.error)}`);
    if (r.done) { onDone?.(); onClose(); }
    await refreshSa(qc);
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle className="font-heading text-base">Send a message</DialogTitle></DialogHeader>
        {only ? <><LeadLine lead={only} /><LeadMessageForm leadId={only.Id} mobile={only.Mobile} email={only.Email} /></>
          : isLoading ? <p className="text-xs text-muted-foreground">Checking messaging channels…</p>
          : ready.length === 0 ? <p className="text-sm text-muted-foreground">SMS, WhatsApp and email are not set up. Ask an admin to set them up in Admin → Integrations.</p>
          : (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {ready.map((c) => (
                  <button key={c.type} type="button" aria-pressed={picked === c.type} onClick={() => { setChannel(c.type); setSure(false); }}
                    className={`${btn} ${picked === c.type ? "border-primary text-primary bg-primary/10" : "border-border text-foreground hover:bg-muted"}`}>{c.type}</button>
                ))}
              </div>
              {picked === "Email" && <input value={subject} onChange={(e) => { setSubject(e.target.value); setSure(false); }} placeholder="Subject" aria-label="Subject" className={inputCls} />}
              <textarea value={text} onChange={(e) => { setText(e.target.value); setSure(false); }} rows={4} placeholder="Write the message" aria-label="Message" className={`${inputCls} resize-none`} />
              <p className="text-xs text-muted-foreground">
                {reachable.length} of {leads.length} leads can be reached by {picked}.
              </p>
              {sure && <p role="alert" className="text-sm text-amber-700">This goes to {reachable.length} customers and can't be taken back.</p>}
              <div className="flex justify-end gap-2 pt-2 border-t border-border">
                <button type="button" onClick={onClose} className={leadBtn}>Cancel</button>
                <button type="button" onClick={go} disabled={sending || !canSend} className="px-4 py-1.5 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40">
                  {sending ? "Sending…" : sure ? `Yes, send to ${reachable.length}` : `Send to ${reachable.length}`}
                </button>
              </div>
            </div>
          )}
      </DialogContent>
    </Dialog>
  );
};
