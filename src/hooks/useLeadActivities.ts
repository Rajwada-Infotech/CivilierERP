import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

// What the Sales Automation pages share: reading and logging a lead's activities, the paged lead list and its filters.
// A call is logged through /api/sa/inquiry (LeadCallForm), anything else through this endpoint.
const ACTIVITIES_API = "/api/sa/lead-activities";

export interface LeadActivityPayload {
  ActivityType: string;
  Direction?: string | null;
  Outcome?: string | null;
  Summary: string;
  NextFollowupDate?: string | null;
}

export function useLeadActivityHistory(leadId: number | null | undefined) {
  return useQuery({
    queryKey: ["sa-lead-activity-history", leadId],
    queryFn: async () => {
      const res = await fetchWithAuth(`${ACTIVITIES_API}/lead/${leadId}`);
      if (!res.ok) return [];
      return res.json().catch((): never[] => []);
    },
    enabled: !!leadId,
  });
}

/** One part of the Sales Automation dashboard's figures; null when this person may not see it. The module's menu reads
 *  "attention" for its counts, so both show the same numbers. */
export const saDashboardPart = (key: string) => ({
  queryKey: ["sa-dashboard", key],
  queryFn: async () => {
    const r = await fetchWithAuth(`/api/sa/dashboard/${key}`);
    return r.ok ? r.json() : null;
  },
  staleTime: 60_000,
  refetchInterval: 5 * 60_000,
});

// The one refresh after saving anything in Sales Automation: every list and count of the module is read again, so no
// page keeps an old figure. Only what is on screen reloads now; the rest reloads when it is opened.
export const refreshSa = (qc: QueryClient) =>
  qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("sa-") });

// What a call can end in. "Not Answered", "Busy" and "Switched Off" set the next call for tomorrow when no date is given.
export const CALL_OUTCOMES = ["Answered", "Not Answered", "Busy", "Switched Off", "Call Back Later", "Not Interested", "Interested"];
// Those where nobody was spoken to.
export const MISSED_CALLS = ["Not Answered", "Busy", "Switched Off"];

/** A list's filters kept in the address, so Back returns to the same list and a view can be shared. Changing a filter
 *  goes back to page 1. `typed` is the search box; it reaches the address as `q` when typing stops. */
export function useAddressFilters() {
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? "";
  // The address as last set: a search still waiting to be sent must not bring back filters cleared meanwhile.
  const latest = useRef(params);
  useEffect(() => { latest.current = params; }, [params]);
  const change = (patch: Record<string, string>, replace = true) => {
    const next = new URLSearchParams(latest.current);
    if (!("page" in patch)) next.delete("page");
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    latest.current = next;
    setParams(next, { replace });
  };
  const [typed, setTyped] = useState(get("q"));
  useEffect(() => {
    const t = setTimeout(() => { if (typed.trim() !== (latest.current.get("q") ?? "")) change({ q: typed.trim(), lead: "" }); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed]);
  return { params, get, change, typed, setTyped };
}

/** GET /api/sa/leads/list: a page of leads, with the counts and figures. */
export async function fetchLeadList<T>(query: string): Promise<T> {
  const res = await fetchWithAuth(`/api/sa/leads/list?${query}`);
  if (!res.ok) throw await failure(res, "Couldn't load the leads.");
  return res.json();
}

export function useLogLeadActivity() {
  const qc = useQueryClient();
  const [saving, setSaving] = useState(false);

  const logActivity = async (leadId: number, payload: LeadActivityPayload): Promise<boolean> => {
    setSaving(true);
    try {
      const res = await fetchWithAuth(`${ACTIVITIES_API}/lead/${leadId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Couldn't log the activity.");
      await refreshSa(qc);
      return true;
    } finally {
      setSaving(false);
    }
  };

  return { logActivity, saving };
}

export type LeadMessageChannel = "SMS" | "WhatsApp" | "Email";

export interface LeadMessagingChannel {
  type: LeadMessageChannel;
  /** Set up and switched on in Admin → Integrations — it would send right now. */
  ready: boolean;
  saved: boolean;
  active: boolean;
}

/** Which of SMS / WhatsApp / Email can send to a lead right now (Admin → Integrations). */
export function useSaMessagingStatus() {
  return useQuery({
    queryKey: ["sa-messaging-status"],
    queryFn: async (): Promise<LeadMessagingChannel[]> => {
      const res = await fetchWithAuth(`${ACTIVITIES_API}/messaging-status`);
      if (!res.ok) throw await failure(res, "Couldn't read the messaging channels");
      return (await res.json().catch(() => ({}))).channels ?? [];
    },
    staleTime: 60_000,
  });
}

/** Sends a message to the lead's customer through the admin provider; the server records it as an activity. */
export function useSendLeadMessage() {
  const qc = useQueryClient();
  const [sending, setSending] = useState(false);

  const sendMessage = async (leadId: number, payload: { channel: LeadMessageChannel; subject?: string; text: string }) => {
    setSending(true);
    try {
      const res = await fetchWithAuth(`${ACTIVITIES_API}/lead/${leadId}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || "Message not sent");
      await refreshSa(qc);
    } finally {
      setSending(false);
    }
  };

  return { sendMessage, sending };
}

/** The campaigns a lead or a Finance bill can name. */
export const useCampaignNames = (enabled = true) =>
  useQuery<{ Id: number; Name: string }[]>({
    queryKey: ["sa-campaign-names"],
    queryFn: async () => { const r = await fetchWithAuth("/api/sa/campaigns/dropdown"); return r.ok ? r.json() : []; },
    staleTime: 5 * 60_000,
    enabled,
  });
