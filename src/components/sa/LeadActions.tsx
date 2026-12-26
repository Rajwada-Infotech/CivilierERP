import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { MapPin, MessageCircle, MessageSquarePlus, Phone } from "lucide-react";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { toWhatsAppNumber } from "@/lib/phone";
import { useAuth } from "@/contexts/AuthContext";
import { CallDialog } from "@/components/crm/ContactActionBar";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DateInput } from "@/components/ui/date-input";
import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { getStatusLabel } from "@/components/StatusBadge";
import { LEAD_CLASSIFICATIONS } from "@/components/sa/leadStages";
import { refreshLeadActivity } from "@/hooks/useLeadActivities";

// What a salesperson does with a lead — call, WhatsApp, log the call, book a visit — the same on every Sales
// Automation page: Inquiries, Follow-Up, My Day and the lead's own page.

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

const OUTCOMES = ["Answered", "Not Answered", "Busy", "Switched Off", "Call Back Later", "Not Interested", "Interested"];
const EMPTY_CALL = { Outcome: "", Remarks: "", Classification: "", DurationSeconds: "", NextFollowupDate: "" };
const EMPTY_VISIT = { ProjectName: "", PreferredDate: "", PreferredTime: "", ExecutiveId: "", PickupRequired: "No", CustomerNotes: "" };
const inputCls = "w-full text-sm border border-border rounded px-2 py-1.5 bg-background";
const Labelled: React.FC<{ text: string; className?: string; children: React.ReactNode }> = ({ text, className, children }) => (
  <label className={`block ${className ?? ""}`}>
    <span className="text-xs text-muted-foreground block mb-1">{text}</span>
    {children}
  </label>
);

async function post(url: string, body: unknown, fallback: string) {
  const res = await fetchWithAuth(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || fallback);
}

export const LeadCallForm: React.FC<{ leadId: number; onLogged?: () => void }> = ({ leadId, onLogged }) => {
  const qc = useQueryClient();
  const [form, setForm] = useState({ ...EMPTY_CALL });
  const [saving, setSaving] = useState(false);
  const set = (key: keyof typeof EMPTY_CALL) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const empty = !form.Outcome && !form.Remarks.trim() && !form.Classification;

  const save = async () => {
    setSaving(true);
    try {
      await post(`/api/sa/inquiry/${leadId}/call`, {
        Outcome: form.Outcome || null,
        Remarks: form.Remarks || null,
        Classification: form.Classification || null,
        DurationSeconds: form.DurationSeconds ? parseInt(form.DurationSeconds) : null,
        NextFollowupDate: form.NextFollowupDate || null,
      }, "Couldn't log the call.");
      toast.success("Call logged");
      setForm({ ...EMPTY_CALL });
      onLogged?.();
      await refreshLeadActivity(qc, leadId);
    } catch (e) {
      toast.error(translateError((e as Error).message));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Labelled text="Outcome">
          <select value={form.Outcome} onChange={set("Outcome")} className={inputCls}>
            <option value="">Select outcome</option>
            {OUTCOMES.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
        </Labelled>
        <Labelled text="How interested?">
          <select value={form.Classification} onChange={set("Classification")} className={inputCls}>
            <option value="">No change</option>
            {LEAD_CLASSIFICATIONS.map((c) => <option key={c} value={c}>{getStatusLabel(c)}</option>)}
          </select>
        </Labelled>
        <Labelled text="Duration (seconds)">
          <input type="number" value={form.DurationSeconds} onChange={set("DurationSeconds")} className={inputCls} placeholder="e.g. 120" />
        </Labelled>
        <Labelled text="Next Reminder Date">
          <DateInput value={form.NextFollowupDate} onChange={set("NextFollowupDate")} className={inputCls} />
        </Labelled>
        <Labelled text="What they said" className="sm:col-span-2">
          <textarea value={form.Remarks} onChange={set("Remarks")} rows={2} className={`${inputCls} resize-none`} placeholder="Customer response..." />
        </Labelled>
      </div>
      <div className="flex items-center gap-3">
        <button type="button" onClick={save} disabled={saving || empty}
          className="px-4 py-2 btn-module text-white text-sm font-medium rounded-lg disabled:opacity-40 transition-colors">
          {saving ? "Saving…" : "Log call"}
        </button>
        {empty && <span className="text-xs text-muted-foreground">Choose an outcome or add a note first.</span>}
      </div>
    </div>
  );
};

const LeadLine: React.FC<{ lead: ActionLead }> = ({ lead }) => (
  <div className="rounded-lg border border-border bg-muted/30 px-3 py-2">
    <p className="text-sm font-medium text-foreground">{lead.CustomerName}</p>
    <p className="text-xs text-muted-foreground">{[lead.LeadUid, lead.Mobile].filter(Boolean).join(" · ")}</p>
  </div>
);

export const ScheduleVisitDialog: React.FC<{ lead: ActionLead; onClose: () => void; onScheduled?: () => void }> = ({ lead, onClose, onScheduled }) => {
  const qc = useQueryClient();
  const [form, setForm] = useState({ ...EMPTY_VISIT });
  const [saving, setSaving] = useState(false);
  const set = (key: keyof typeof EMPTY_VISIT) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));
  const { data: executives = [] } = useQuery({
    queryKey: ["sa-exec-options"],
    queryFn: async (): Promise<{ value: string; label: string }[]> => {
      const res = await fetchWithAuth("/api/sa/leads/users");
      if (!res.ok) return [];
      const data: { Id: number; Name: string; role: string }[] = await res.json().catch(() => []);
      return data.map((u) => ({ value: String(u.Id), label: `${u.Name} (${u.role.replace(/_/g, " ")})` }));
    },
    staleTime: 5 * 60_000,
  });

  const save = async () => {
    setSaving(true);
    try {
      await post("/api/sa/site-visits", {
        LeadId: lead.Id,
        ProjectName: form.ProjectName || null,
        PreferredDate: form.PreferredDate || null,
        PreferredTime: form.PreferredTime || null,
        ExecutiveId: form.ExecutiveId ? parseInt(form.ExecutiveId) : null,
        PickupRequired: form.PickupRequired === "Yes",
        CustomerNotes: form.CustomerNotes || null,
        Status: "Scheduled",
      }, "Couldn't schedule the visit.");
      toast.success("Site visit scheduled");
      onClose();
      onScheduled?.();
      await refreshLeadActivity(qc, lead.Id);
    } catch (e) {
      toast.error(translateError((e as Error).message));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle className="font-heading text-base">Schedule Site Visit</DialogTitle></DialogHeader>
        <LeadLine lead={lead} />
        <div className="grid grid-cols-2 gap-3">
          <Labelled text="Project Name"><input value={form.ProjectName} onChange={set("ProjectName")} className={inputCls} /></Labelled>
          <Labelled text="Preferred Date"><DateInput value={form.PreferredDate} onChange={set("PreferredDate")} className={inputCls} /></Labelled>
          <Labelled text="Preferred Time"><input type="time" value={form.PreferredTime} onChange={set("PreferredTime")} className={inputCls} /></Labelled>
          <Labelled text="Assigned Executive">
            <SearchableNativeSelect value={form.ExecutiveId} onChange={set("ExecutiveId")} className={inputCls}>
              <option value="">Select executive</option>
              {executives.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
            </SearchableNativeSelect>
          </Labelled>
          <Labelled text="Pickup Required">
            <select value={form.PickupRequired} onChange={set("PickupRequired")} className={inputCls}>
              <option value="No">No</option>
              <option value="Yes">Yes</option>
            </select>
          </Labelled>
          <Labelled text="Customer Notes" className="col-span-2">
            <textarea value={form.CustomerNotes} onChange={set("CustomerNotes")} rows={2} className={`${inputCls} resize-none`} placeholder="Any notes for the visit..." />
          </Labelled>
        </div>
        <div className="flex justify-end gap-2 pt-2 border-t border-border">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-lg text-xs border border-border text-muted-foreground hover:bg-muted transition-colors">Cancel</button>
          <button type="button" onClick={save} disabled={saving} className="px-4 py-1.5 rounded-lg text-xs font-semibold btn-module text-white disabled:opacity-40 transition-colors">
            {saving ? "Scheduling..." : "Schedule Visit"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
};

const btn = "inline-flex items-center justify-center gap-1.5 min-h-9 px-3 rounded-lg text-xs font-medium border transition-colors";
export const leadBtn = `${btn} border-border text-foreground hover:bg-muted`;

/** Call, WhatsApp, Log a call, Schedule Visit — each shown only to someone allowed to do it. */
export const LeadActionButtons: React.FC<{ lead: ActionLead; closed?: boolean }> = ({ lead, closed }) => {
  const { canDoAction } = useAuth();
  const [open, setOpen] = useState<"call" | "log" | "visit" | null>(null);
  const close = () => setOpen(null);
  // A phone dials straight away; a computer shows the number to dial or copy.
  const call = () => {
    if (window.matchMedia("(pointer: coarse)").matches) window.location.href = `tel:${lead.Mobile}`;
    else setOpen("call");
  };
  return (
    <>
      {lead.Mobile && (
        <>
          <button type="button" onClick={call} className={`${btn} bg-primary/10 text-primary border-primary/30 hover:bg-primary/20`}><Phone size={13} /> Call</button>
          <a href={`https://wa.me/${toWhatsAppNumber(lead.Mobile)}`} target="_blank" rel="noreferrer" className={leadBtn}><MessageCircle size={13} /> WhatsApp</a>
        </>
      )}
      {canDoAction("sa-inquiry", "create") && (
        <button type="button" onClick={() => setOpen("log")} className={leadBtn}><MessageSquarePlus size={13} /> Log a call</button>
      )}
      {!closed && canDoAction("sa-site-visits", "create") && (
        <button type="button" onClick={() => setOpen("visit")} className={`${btn} bg-emerald-500/10 text-emerald-600 border-emerald-500/30 hover:bg-emerald-500/20`}><MapPin size={13} /> Schedule Visit</button>
      )}

      {open === "call" && <CallDialog applicantName={lead.CustomerName || ""} mobile={lead.Mobile!} onClose={close} />}
      {open === "visit" && <ScheduleVisitDialog lead={lead} onClose={close} />}
      <Dialog open={open === "log"} onOpenChange={(o) => { if (!o) close(); }}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle className="font-heading text-base">Log a call</DialogTitle></DialogHeader>
          <LeadLine lead={lead} />
          <LeadCallForm leadId={lead.Id} onLogged={close} />
        </DialogContent>
      </Dialog>
    </>
  );
};
