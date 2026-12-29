import React, { useState } from "react";
import { toast } from "sonner";
import { translateError } from "@/lib/translateError";
import { DateInput } from "@/components/ui/date-input";
import { CALL_OUTCOMES, useLogLeadActivity, type LeadActivityPayload } from "@/hooks/useLeadActivities";

const ACTIVITY_TYPES = ["Call", "WhatsApp", "Email", "Meeting", "Note", "SMS", "SiteVisit"];

const EMPTY: LeadActivityPayload = { ActivityType: "Call", Direction: "Outbound", Outcome: "", Summary: "", NextFollowupDate: "" };

interface LeadInteractionFormProps {
  leadId: number | null;
  onLogged?: () => void;
  submitLabel?: string;
}

/** Logs any kind of activity against a lead, with its direction: the Activities page. Elsewhere it is LeadCallForm. */
export const LeadInteractionForm: React.FC<LeadInteractionFormProps> = ({
  leadId, onLogged, submitLabel = "Log",
}) => {
  const [form, setForm] = useState<LeadActivityPayload>({ ...EMPTY });
  const { logActivity, saving } = useLogLeadActivity();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!leadId) return toast.warning("Select a lead");
    // A call's outcome is enough by itself ("Not Answered" has nothing more to say).
    const isCall = form.ActivityType === "Call";
    const Summary = form.Summary.trim() || (isCall && form.Outcome) || "";
    if (!Summary) return toast.warning(isCall ? "Choose an outcome or add a note" : "Add a summary");
    try {
      await logActivity(leadId, { ...form, Summary });
      toast.success(form.NextFollowupDate ? "Logged — next reminder set" : "Logged");
      setForm({ ...EMPTY });
      onLogged?.();
    } catch (err: any) {
      toast.error(translateError(err.message));
    }
  };

  // Switching to or from Call clears the outcome: a call picks from the list, anything else is typed.
  const setType = (e: React.ChangeEvent<HTMLSelectElement>) => setForm((f) => ({ ...f, ActivityType: e.target.value, Outcome: "" }));
  return (
    <form onSubmit={submit} className="grid grid-cols-1 md:grid-cols-5 gap-3">
      <select value={form.ActivityType} onChange={setType}
        className="border border-border rounded-md bg-background px-3 py-2 text-sm">
        {ACTIVITY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
      </select>
      <select value={form.Direction || "Outbound"} onChange={(e) => setForm((f) => ({ ...f, Direction: e.target.value }))}
        className="border border-border rounded-md bg-background px-3 py-2 text-sm">
        <option value="Outbound">Outbound</option>
        <option value="Inbound">Inbound</option>
      </select>
      {form.ActivityType === "Call" ? (
        <select aria-label="Outcome" value={form.Outcome || ""} onChange={(e) => setForm((f) => ({ ...f, Outcome: e.target.value }))} className="border border-border rounded-md bg-background px-3 py-2 text-sm">
          <option value="">Select outcome</option>
          {CALL_OUTCOMES.map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : (
        <input value={form.Outcome || ""} onChange={(e) => setForm((f) => ({ ...f, Outcome: e.target.value }))}
          placeholder="Outcome" className="border border-border rounded-md bg-background px-3 py-2 text-sm" />
      )}
      <DateInput value={form.NextFollowupDate || ""} onChange={(e) => setForm((f) => ({ ...f, NextFollowupDate: e.target.value }))}
        className="border border-border rounded-md bg-background px-3 py-2 text-sm" />
      <button disabled={saving} className="inline-flex items-center justify-center gap-2 h-10 rounded-md btn-module text-white px-4 text-sm font-medium shadow-sm disabled:opacity-40">
        {saving ? "Logging..." : submitLabel}
      </button>
      <textarea value={form.Summary} onChange={(e) => setForm((f) => ({ ...f, Summary: e.target.value }))}
        placeholder="Conversation summary" className="md:col-span-5 min-h-20 border border-border rounded-md bg-background px-3 py-2 text-sm" />
    </form>
  );
};
