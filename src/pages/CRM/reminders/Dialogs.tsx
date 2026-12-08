import React, { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { BellRing, History, Pause, Pencil, Play, Search, Send } from "lucide-react";
import { DateInput } from "@/components/ui/date-input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GridFormField,
  GridFormSection,
  GridToneMark,
} from "@/components/crm/CrmDataTable";
import { translateError } from "@/lib/translateError";
import { cn } from "@/lib/utils";
import { CheckPanel } from "./CheckPanel";
import {
  API,
  channelLabel,
  describeWhen,
  fill,
  fmtDay,
  fmtTime,
  getJson,
  NUM,
  PAGE_KEY,
  recentLine,
  recipientSummary,
  sendApi,
  smsParts,
  type Check,
  type InitialPause,
  type Meta,
  type RecentSend,
  type Rule,
} from "./types";

// ── Turn On / Preview & Send confirmation ──────────────────────────────────────────────────────────────────────
export const ConfirmDialog: React.FC<{
  rule: Pick<Rule, "Id" | "Name">;
  action: "run" | "on" | "check";
  meta?: Meta;
  onSendBooking?: (bookingId: number) => void;
  onClose: () => void;
  onConfirm?: (opts?: { bypassHours?: boolean }) => Promise<void>;
}> = ({ rule, action, meta, onSendBooking, onClose, onConfirm }) => {
  const [busy, setBusy] = useState(false);
  const [bypassHours, setBypassHours] = useState(false);
  const q = useQuery<Check>({
    queryKey: [PAGE_KEY, "check", rule.Id, action],
    queryFn: () => sendApi(`${API}/check`, "POST", { ruleId: rule.Id }, { skipRefresh: true, skipActivityLog: true }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const go = async () => {
    if (!onConfirm) return;
    setBusy(true);
    try {
      await onConfirm({ bypassHours });
    } finally {
      setBusy(false);
    }
  };
  const outsideWindow = action === "run" && !!q.data && q.data.toSend > 0 && !q.data.withinHours;
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent accent="crm" className="max-w-3xl p-0 sm:p-0 gap-0 sm:rounded-xl bg-card max-h-[88vh] flex flex-col overflow-hidden">
        <DialogHeader className="flex-row items-start gap-3 space-y-0 px-6 py-4 pr-12 border-b border-border text-left shrink-0">
          <span className="h-9 w-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            {action === "run" ? <Play size={16} /> : <BellRing size={16} />}
          </span>
          <span className="min-w-0">
            <DialogTitle className="text-base font-semibold leading-snug">
              {action === "run" ? `Preview & send: ${rule.Name}` : action === "on" ? `Turn on: ${rule.Name}` : `Live preview: ${rule.Name}`}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs">
              {action === "run"
                ? "Review what is due right now before sending."
                : action === "on"
                  ? "Verify what the saved plan will pick up next before authorizing activation."
                  : "Preview against live bookings — nothing will be sent."}
            </DialogDescription>
          </span>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-3">
          {q.isLoading && <p className="text-xs text-muted-foreground py-4">Checking live bookings…</p>}
          {q.isError && <p className="text-xs text-destructive py-2">{(q.error as Error).message}</p>}
          {q.data && <CheckPanel c={q.data} meta={meta} onSendBooking={action === "check" ? onSendBooking : undefined} />}
          {outsideWindow && (
            <label className="flex items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200 cursor-pointer">
              <input type="checkbox" checked={bypassHours} onChange={(e) => setBypassHours(e.target.checked)} />
              <span>
                Override configured send hours and deliver {q.data.toSend === 1 ? "this" : "these"} {q.data.toSend}{" "}
                reminder{q.data.toSend === 1 ? "" : "s"} right now
              </span>
            </label>
          )}
        </div>
        <DialogFooter className="px-6 py-3.5 border-t border-border bg-muted/40 flex-wrap gap-2 shrink-0">
          <button type="button" onClick={onClose} disabled={busy} className={GRID_BTN}>
            {action === "check" ? "Close" : "Cancel"}
          </button>
          {onConfirm && (
            <button
              type="button"
              onClick={go}
              disabled={busy || q.isLoading || q.isError || (action === "run" && (q.data?.toSend === 0 || (outsideWindow && !bypassHours)))}
              className={GRID_BTN_BRAND}
            >
              {busy ? "Working…" : action === "run" ? "Send Now" : "Authorize & Turn On"}
            </button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// ── Template Picker ──────────────────────────────────────────────────────────────────────────────────────────────
export const PlanPicker: React.FC<{
  rules: Rule[];
  meta?: Meta;
  onPick: (rule: Rule) => void;
  onBlank: () => void;
  onClose: () => void;
}> = ({ rules, meta, onPick, onBlank, onClose }) => (
  <Dialog open onOpenChange={(o) => !o && onClose()}>
    <DialogContent accent="crm" className="max-w-2xl p-0 sm:p-0 gap-0 sm:rounded-xl bg-card max-h-[85vh] flex flex-col overflow-hidden">
      <DialogHeader className="flex-row items-start gap-3 space-y-0 px-6 py-4 pr-12 border-b border-border text-left shrink-0">
        <span className="h-9 w-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
          <BellRing size={16} />
        </span>
        <span className="min-w-0">
          <DialogTitle className="text-base font-semibold leading-snug">Create Reminder Plan</DialogTitle>
          <DialogDescription className="mt-0.5 text-xs">
            Start from a blank rule or clone an existing plan's schedule, recipients, and wording.
          </DialogDescription>
        </span>
      </DialogHeader>
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-2.5">
        {rules.map((r) => (
          <button
            key={r.Id}
            type="button"
            onClick={() => onPick(r)}
            className="w-full rounded-xl border border-border bg-background/70 p-3.5 text-left transition-colors hover:border-primary/50 hover:bg-primary/[0.04]"
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-foreground">{r.Name}</p>
              <GridToneMark tone={r.IsActive ? "done" : "draft"} text={r.IsActive ? "Active" : "Off"} />
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {r.SituationLabel} · {describeWhen(r, meta)} · {r.ProjectName || "All projects"}
            </p>
            <p className="mt-2 text-xs text-foreground/80">
              Team: {recipientSummary(r)} · Customer:{" "}
              {r.Channels.filter((c) => c.Audience === "Customer" && c.IsActive)
                .map((c) => channelLabel(meta, c.Channel))
                .join(", ") || "None"}
            </p>
          </button>
        ))}
        {!rules.length && <p className="py-6 text-center text-xs text-muted-foreground">No saved plans yet — click Start Blank.</p>}
      </div>
      <DialogFooter className="px-6 py-3.5 border-t border-border bg-muted/40 flex-wrap gap-2 shrink-0">
        <button type="button" onClick={onClose} className={GRID_BTN}>Cancel</button>
        <button type="button" onClick={onBlank} className={GRID_BTN_BRAND}>Start Blank</button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
);

// ── Dedicated Rule Version History Modal ─────────────────────────────────────────────────────────────────────────
export const RuleHistoryModal: React.FC<{
  rule: Pick<Rule, "Id" | "Name">;
  canEdit: boolean;
  onClose: () => void;
  onRestored: () => void;
}> = ({ rule, canEdit, onClose, onRestored }) => {
  const [restoring, setRestoring] = useState<number | null>(null);
  const q = useQuery<{
    rows: { Id: number; Action: string; Detail: string | null; ChangedAt: string; ChangedByName: string | null; HasSnapshot: boolean }[];
  }>({
    queryKey: [PAGE_KEY, "history", rule.Id],
    queryFn: () => getJson(`${API}/rules/${rule.Id}/history`),
    staleTime: 15_000,
  });

  const restore = async (id: number) => {
    if (!window.confirm("Restore this saved version? It will be saved as Off and must be previewed before switching on.")) return;
    setRestoring(id);
    try {
      await sendApi(`${API}/rules/${rule.Id}/restore/${id}`, "POST");
      toast.success("Version restored as Off — review and turn on when ready.");
      onRestored();
      onClose();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setRestoring(null);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent accent="crm" className="max-w-2xl p-0 sm:p-0 gap-0 sm:rounded-xl bg-card max-h-[85vh] flex flex-col overflow-hidden">
        <DialogHeader className="flex-row items-start gap-3 space-y-0 px-6 py-4 pr-12 border-b border-border text-left shrink-0">
          <span className="h-9 w-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <History size={16} />
          </span>
          <span className="min-w-0">
            <DialogTitle className="text-base font-semibold leading-snug">Change History: {rule.Name}</DialogTitle>
            <DialogDescription className="mt-0.5 text-xs">History of changes, previews, and status updates for this plan.</DialogDescription>
          </span>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {q.isLoading && <p className="text-xs text-muted-foreground py-4">Loading change history…</p>}
          {q.isError && <p className="text-xs text-destructive py-2">Couldn't load change history.</p>}
          {q.data && !q.data.rows.length && <p className="text-xs text-muted-foreground py-6 text-center">No change history recorded yet.</p>}
          {q.data && q.data.rows.length > 0 && (
            <div className="rounded-xl border border-border divide-y divide-border overflow-hidden bg-background/70">
              {q.data.rows.map((x) => (
                <div key={x.Id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-semibold text-foreground">{x.Action}</p>
                    {x.Detail && <p className="text-muted-foreground mt-0.5">{x.Detail}</p>}
                    <p className="text-[11px] text-muted-foreground mt-0.5">
                      {x.ChangedByName || "System"} · {fmtTime(x.ChangedAt)}
                    </p>
                  </div>
                  {canEdit && x.HasSnapshot && (
                    <button type="button" disabled={restoring != null} onClick={() => restore(x.Id)} className={cn(GRID_BTN, "!h-7 !px-2.5 text-xs")}>
                      {restoring === x.Id ? "Restoring…" : "Restore version"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
        <DialogFooter className="px-6 py-3.5 border-t border-border bg-muted/40 flex-wrap gap-2 shrink-0">
          <button type="button" onClick={onClose} className={GRID_BTN}>Close</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// ── Pause Dialog ─────────────────────────────────────────────────────────────────────────────────────────────────
export const PauseDialog: React.FC<{
  rules: Rule[];
  today: string;
  initial?: InitialPause;
  onClose: () => void;
  onSaved: () => void;
}> = ({ rules, today, initial, onClose, onSaved }) => {
  const editing = initial?.id != null;
  const [search, setSearch] = useState(initial ? `${initial.bookingNo} · ${initial.customer}` : "");
  const [bookingId, setBookingId] = useState(initial ? String(initial.bookingId) : "");
  const [bookingProjectId, setBookingProjectId] = useState<number | null | undefined>(initial?.projectId);
  const [ruleId, setRuleId] = useState(initial?.ruleId ? String(initial.ruleId) : "");
  const [reason, setReason] = useState(initial?.reason || "");
  const [until, setUntil] = useState(initial?.pausedUntil ? String(initial.pausedUntil).slice(0, 10) : "");
  const [saving, setSaving] = useState(false);

  const searchQ = useQuery({
    queryKey: [PAGE_KEY, "bookings", search],
    queryFn: async () => (await getJson(`${API}/bookings?q=${encodeURIComponent(search)}`)).rows as any[],
    enabled: !editing && !bookingId && search.trim().length >= 2,
  });
  const found = searchQ.data || [];

  const eligibleRules = useMemo(
    () => (bookingProjectId == null ? rules : rules.filter((r) => r.ProjectId == null || r.ProjectId === bookingProjectId)),
    [rules, bookingProjectId],
  );

  const save = async () => {
    setSaving(true);
    try {
      if (editing) {
        await sendApi(`${API}/pauses/${initial!.id}`, "PUT", { RuleId: ruleId || null, Reason: reason, PausedUntil: until || null });
        toast.success("Pause updated");
      } else {
        await sendApi(`${API}/pauses`, "POST", { BookingId: bookingId, RuleId: ruleId || null, Reason: reason, PausedUntil: until || null });
        toast.success("Reminders paused");
      }
      onSaved();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent accent="crm" className="max-w-lg p-0 sm:p-0 gap-0 sm:rounded-xl bg-card flex flex-col overflow-hidden">
        <DialogHeader className="flex-row items-start gap-3 space-y-0 px-6 py-4 pr-12 border-b border-border text-left shrink-0">
          <span className="h-9 w-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Pause size={16} />
          </span>
          <span className="min-w-0">
            <DialogTitle className="text-base font-semibold leading-snug">{editing ? "Edit Booking Pause" : "Pause Booking Reminders"}</DialogTitle>
            <DialogDescription className="mt-0.5 text-xs">The booking stays pending, while automatic reminders are skipped until resumed or the end date passes.</DialogDescription>
          </span>
        </DialogHeader>
        <div className="px-6 py-5 space-y-4">
          <GridFormField label="Booking" required>
            <input
              className={GRID_INPUT}
              value={search}
              disabled={editing}
              onChange={(e) => {
                setSearch(e.target.value);
                setBookingId("");
                setBookingProjectId(undefined);
                setRuleId("");
              }}
              placeholder="Booking no. or customer name (2+ letters)"
            />
            {!editing && !bookingId && search.trim().length >= 2 && (
              searchQ.isFetching ? (
                <p className="mt-1 text-xs text-muted-foreground">Searching live bookings…</p>
              ) : found.length > 0 ? (
                <div className="mt-1 max-h-44 overflow-y-auto rounded-lg border border-border divide-y divide-border bg-background/90">
                  {found.map((b) => (
                    <button
                      key={b.Id}
                      type="button"
                      className="block w-full text-left px-3 py-2 text-xs hover:bg-muted/60"
                      onClick={() => {
                        setBookingId(String(b.Id));
                        setBookingProjectId(b.ProjectId ?? null);
                        setRuleId("");
                        setSearch(`${b.BookingNo} · ${b.ApplicantName}`);
                      }}
                    >
                      <span className={cn(NUM, "font-semibold")}>{b.BookingNo}</span> · {b.ApplicantName} · {b.ProjectName} {b.UnitNo}
                    </button>
                  ))}
                </div>
              ) : (
                <p className="mt-1 text-xs text-muted-foreground">No matching live bookings found.</p>
              )
            )}
          </GridFormField>

          <div className="grid sm:grid-cols-2 gap-3">
            <GridFormField label="Which reminders">
              <select className={GRID_INPUT} value={ruleId} onChange={(e) => setRuleId(e.target.value)}>
                <option value="">All reminders</option>
                {eligibleRules.map((r) => <option key={r.Id} value={r.Id}>{r.Name}</option>)}
              </select>
            </GridFormField>
            <GridFormField label="Pause until" hint="Blank = until resumed manually.">
              <DateInput min={today} className={GRID_INPUT} value={until} onChange={(e) => setUntil(e.target.value)} />
            </GridFormField>
          </div>

          <GridFormField label="Reason" required>
            <input className={GRID_INPUT} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="e.g. Customer agreed to pay on 15th" />
          </GridFormField>
        </div>
        <DialogFooter className="px-6 py-3.5 border-t border-border bg-muted/40 flex-wrap gap-2 shrink-0">
          <button type="button" onClick={onClose} disabled={saving} className={GRID_BTN}>Cancel</button>
          <button type="button" onClick={save} disabled={saving || !bookingId || !reason.trim()} className={GRID_BTN_BRAND}>
            {saving ? "Saving…" : editing ? "Save Changes" : "Pause Reminders"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// ── Booking Payment Milestones Inline Section ────────────────────────────────────────────────────────────────────
export const BookingReminders: React.FC<{ bookingId: number; canEdit: boolean }> = ({ bookingId, canEdit }) => {
  const qc = useQueryClient();
  const [pausing, setPausing] = useState(false);
  const [reason, setReason] = useState("");
  const [until, setUntil] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const liveQ = useQuery<{ rows: any[]; today?: string }>({ queryKey: [PAGE_KEY, "booking-live", bookingId], queryFn: () => getJson(`${API}/live?bookingId=${bookingId}`), enabled: bookingId > 0, retry: false });
  const pausesQ = useQuery<{ rows: any[] }>({ queryKey: [PAGE_KEY, "booking-pauses", bookingId], queryFn: () => getJson(`${API}/pauses?bookingId=${bookingId}`), enabled: bookingId > 0, retry: false });
  const recentQ = useQuery<{ rows: RecentSend[] }>({ queryKey: [PAGE_KEY, "booking-recent", bookingId], queryFn: () => getJson(`${API}/recent?bookingId=${bookingId}`), enabled: bookingId > 0, retry: false });
  const live = liveQ.data?.rows || [];
  const today = liveQ.data?.today || new Date().toLocaleDateString("en-CA");
  const lastSend = recentQ.data?.rows?.[0];
  const pause = (pausesQ.data?.rows || []).find((p) => p.IsLive);
  if (!live.length && !pause && !canEdit) return null;
  const refresh = () => qc.invalidateQueries({ queryKey: [PAGE_KEY] });

  const doPause = async () => {
    setBusy(true);
    try {
      await sendApi(`${API}/pauses`, "POST", { BookingId: bookingId, RuleId: null, Reason: reason, PausedUntil: until || null });
      toast.success("Reminders paused");
      setPausing(false);
      setReason("");
      setUntil("");
      refresh();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setBusy(false);
    }
  };

  const doResume = async () => {
    setBusy(true);
    try {
      await sendApi(`${API}/pauses/${pause.Id}/end`, "PUT");
      toast.success("Reminders resumed");
      refresh();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className={cn(GRID_CARD, "rounded-xl px-5 py-3.5 text-xs")}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
          <BellRing size={14} className="text-primary" /> Payment reminders
        </p>
        {canEdit && (
          <div className="flex gap-1.5">
            <button type="button" onClick={() => setSending(true)} className={cn(GRID_BTN, "!h-8 !px-2.5 text-xs")}>
              <BellRing size={12} /> Send reminder
            </button>
            {pause ? (
              <button type="button" onClick={doResume} disabled={busy} className={cn(GRID_BTN, "!h-8 !px-2.5 text-xs")}>
                <Play size={12} /> Resume
              </button>
            ) : (
              !pausing && (
                <button type="button" onClick={() => setPausing(true)} className={cn(GRID_BTN, "!h-8 !px-2.5 text-xs")}>
                  <Pause size={12} /> Pause
                </button>
              )
            )}
          </div>
        )}
      </div>
      {sending && <SendReminderDialog bookingId={bookingId} onClose={() => setSending(false)} />}
      {!live.length && !pause && <p className="mt-1.5 text-muted-foreground">No automatic reminder is currently active for this booking.</p>}
      {lastSend && (
        <p className="mt-1.5 text-muted-foreground">
          Last reminded: <span className={cn(lastSend.Today && "font-medium text-foreground")}>{recentLine(lastSend)}{lastSend.Today ? " (today)" : ""}</span>
        </p>
      )}
      {pause && (
        <p className="mt-1.5 text-amber-700 dark:text-amber-300 font-medium">
          Paused{pause.PausedUntil ? ` until ${fmtDay(pause.PausedUntil)}` : ""}: {pause.Reason}{pause.PausedByName ? ` · ${pause.PausedByName}` : ""}
        </p>
      )}
      {live.map((x) => (
        <p key={`${x.RuleId}-${x.EntityKey}`} className="mt-2">
          <span className="font-medium">{x.RuleName}</span> · <span className={cn(NUM, "font-semibold")}>Reminder {x.ReminderNo ?? "—"}</span>
          <span className="text-muted-foreground"> · last sent {fmtTime(x.LastAt)}{x.SentToday ? " (today)" : ""}{x.Escalated ? " · escalated" : ""}</span>
        </p>
      ))}
      {pausing && (
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_11rem_auto]">
          <input className={GRID_INPUT} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder="Why pause? e.g. Customer on an agreed payment plan" autoFocus />
          <DateInput min={today} className={GRID_INPUT} value={until} onChange={(e) => setUntil(e.target.value)} />
          <div className="flex gap-2">
            <button type="button" onClick={() => setPausing(false)} className={GRID_BTN}>Cancel</button>
            <button type="button" onClick={doPause} disabled={busy || !reason.trim()} className={GRID_BTN_BRAND}>{busy ? "Pausing…" : "Pause"}</button>
          </div>
          <p className="text-muted-foreground sm:col-span-3">Leave the date blank to pause until resumed manually.</p>
        </div>
      )}
    </section>
  );
};

// ── Send Manual Reminder Dialog ──────────────────────────────────────────────────────────────────────────────────
type Compose = {
  booking: { id: number; bookingNo: string; customer: string; project: string; unit: string; status: string };
  contact: { mobile: string | null; email: string | null };
  facts: Record<string, string | number>;
  channels: string[];
  ready: Record<string, boolean>;
  suggestions: { ruleId: number; ruleName: string; situation: string; reminderNo: number; overdueDays: number | null; title: string; body: string; facts: Record<string, string | number> }[];
  recent: RecentSend[];
};

export const SendReminderDialog: React.FC<{
  bookingId: number;
  initialRuleId?: number | null;
  onClose: () => void;
}> = ({ bookingId, initialRuleId, onClose }) => {
  const qc = useQueryClient();
  const q = useQuery<Compose>({
    queryKey: [PAGE_KEY, "compose", bookingId, initialRuleId ?? null],
    queryFn: () => getJson(`${API}/compose?bookingId=${bookingId}${initialRuleId ? `&ruleId=${initialRuleId}` : ""}`),
    retry: false,
  });
  const [pick, setPick] = useState<number | "own" | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [channels, setChannels] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const d = q.data;

  const reach = (ch: string): string | null => {
    if (!d) return null;
    if (!d.ready[ch]) return `${ch} is not set up in Communicator`;
    if (ch === "Email" && !d.contact.email) return "No e-mail on record";
    if ((ch === "SMS" || ch === "WhatsApp") && !d.contact.mobile) return "No mobile on record";
    return null;
  };

  useEffect(() => {
    if (!d || pick !== null) return;
    const preferredIdx =
      initialRuleId != null ? d.suggestions.findIndex((s) => s.ruleId === initialRuleId) : 0;
    const chosenIdx = preferredIdx >= 0 ? preferredIdx : d.suggestions.length > 0 ? 0 : -1;
    const picked = chosenIdx >= 0 ? d.suggestions[chosenIdx] : null;
    setPick(picked ? chosenIdx : "own");
    if (picked) {
      setTitle(picked.title);
      setBody(picked.body);
    }
    setChannels(d.channels.filter((c) => !reach(c)));
  }, [d, initialRuleId]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (i: number | "own") => {
    setPick(i);
    if (i === "own") {
      setTitle("");
      setBody("");
      return;
    }
    setTitle(d!.suggestions[i].title);
    setBody(d!.suggestions[i].body);
  };

  const facts = { ...(d?.facts || {}), ...(typeof pick === "number" ? d?.suggestions[pick]?.facts : d?.suggestions[0]?.facts) };
  const fieldKeys = Object.keys(facts);
  const chosen = channels || [];
  const needsTitle = chosen.some((ch) => ch === "App" || ch === "Email");
  const canSend = !busy && !!d && chosen.length > 0 && (!needsTitle || !!title.trim()) && !!body.trim();

  const go = async () => {
    setBusy(true);
    try {
      const out = await sendApi(`${API}/send`, "POST", {
        bookingId,
        channels: chosen,
        title: title.trim() || "Payment reminder",
        body,
        ruleId: typeof pick === "number" ? d!.suggestions[pick].ruleId : null,
      });
      const sent = out.results.filter((r: any) => r.status === "Sent").map((r: any) => r.channel);
      const missed = out.results.filter((r: any) => r.status !== "Sent").map((r: any) => `${r.channel}: ${r.detail || r.status}`);
      if (sent.length) toast.success(`Reminder sent on ${sent.join(", ")}`, missed.length ? { description: missed.join(" · ") } : undefined);
      else toast.error("The reminder wasn't sent on any channel", { description: missed.join(" · ") });
      qc.invalidateQueries({ queryKey: [PAGE_KEY] });
      if (sent.length) onClose();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent accent="crm" className="max-w-2xl p-0 sm:p-0 gap-0 sm:rounded-xl bg-card max-h-[88vh] flex flex-col overflow-hidden">
        <DialogHeader className="flex-row items-start gap-3 space-y-0 px-6 py-4 pr-12 border-b border-border text-left shrink-0">
          <span className="h-9 w-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <BellRing size={16} />
          </span>
          <span className="min-w-0">
            <DialogTitle className="text-base font-semibold leading-snug">
              Send a reminder{d ? ` · ${d.booking.bookingNo}` : ""}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs">
              {d ? `${d.booking.customer} · ${[d.booking.project, d.booking.unit].filter(Boolean).join(" · ")}` : "To the booking's customer."}
            </DialogDescription>
          </span>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
          {q.isLoading && <p className="text-xs text-muted-foreground">Reading this booking…</p>}
          {q.isError && <p role="alert" className="text-xs text-destructive">{translateError((q.error as Error).message)}</p>}
          {d && (
            <div className="space-y-4" onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && canSend) go(); }}>
              {d.recent.some((r) => r.Today) && (
                <div role="status" className="px-3 py-2 text-xs rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300">
                  <p className="font-semibold">Already reminded today</p>
                  {d.recent.filter((r) => r.Today).map((r, i) => <p key={i}>{recentLine(r)}</p>)}
                </div>
              )}

              <GridFormSection title="1. What to say">
                <div className="grid gap-2 sm:col-span-2">
                  {d.suggestions.map((s, i) => (
                    <button
                      key={s.ruleId}
                      type="button"
                      onClick={() => choose(i)}
                      className={cn("text-left px-3 py-2 text-xs rounded-lg border transition-colors", pick === i ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50")}
                    >
                      <span className="flex flex-wrap items-center gap-x-2 font-medium">
                        {s.ruleName}
                        <span className={cn(NUM, "text-muted-foreground font-normal")}>Reminder {s.reminderNo}{s.overdueDays ? ` · ${s.overdueDays} days overdue` : ""}</span>
                      </span>
                      <span className="block text-muted-foreground mt-0.5 line-clamp-2">{s.body}</span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => choose("own")}
                    className={cn("text-left px-3 py-2 text-xs rounded-lg border transition-colors", pick === "own" ? "border-primary bg-primary/5" : "border-border hover:bg-muted/50")}
                  >
                    <span className="font-medium flex items-center gap-1.5"><Pencil size={12} /> Write my own</span>
                  </button>
                </div>

                {needsTitle && (
                  <GridFormField label="Title" required wide>
                    <input className={GRID_INPUT} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} placeholder="e.g. Payment reminder · {BookingNo}" />
                  </GridFormField>
                )}

                <GridFormField label="Message" required wide>
                  <textarea className={cn(GRID_INPUT, "h-auto py-2")} rows={4} value={body} onChange={(e) => setBody(e.target.value)} maxLength={1000} />
                  <p className={cn(NUM, "mt-1 text-[11px] text-muted-foreground text-right")}>
                    {fill(body, facts).length}/1000{chosen.includes("SMS") ? ` · SMS: ${smsParts(fill(body, facts))} part${smsParts(fill(body, facts)) === 1 ? "" : "s"}` : ""}
                  </p>
                </GridFormField>

                <div className="sm:col-span-2 flex flex-wrap gap-1">
                  {fieldKeys.map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setBody((b) => `${b}{${k}}`)}
                      title={String(facts[k] ?? "")}
                      className="px-2 py-0.5 text-[11px] rounded border border-border text-muted-foreground hover:text-foreground hover:border-primary/40"
                    >
                      {`{${k}}`}
                    </button>
                  ))}
                </div>

                {/\{\w+\}/.test(`${title}${body}`) && (
                  <div className="sm:col-span-2 px-3 py-2 text-xs rounded-lg bg-muted/40 border border-border">
                    <p className="text-[11px] font-medium text-muted-foreground">The customer reads</p>
                    {needsTitle && title && <p className="font-medium mt-1">{fill(title, facts)}</p>}
                    <p className="mt-0.5 whitespace-pre-line">{fill(body, facts)}</p>
                  </div>
                )}
              </GridFormSection>

              <GridFormSection title="2. Where to send it">
                <div className="sm:col-span-2 grid gap-1.5 sm:grid-cols-2">
                  {d.channels.map((ch) => {
                    const why = reach(ch);
                    const on = chosen.includes(ch);
                    return (
                      <label
                        key={ch}
                        className={cn(
                          "flex items-start gap-2 px-3 py-2 text-xs rounded-lg border cursor-pointer",
                          why ? "opacity-55 border-border cursor-not-allowed" : on ? "border-primary bg-primary/5" : "border-border hover:bg-muted/30",
                        )}
                      >
                        <input
                          type="checkbox"
                          disabled={!!why}
                          checked={on && !why}
                          className="mt-0.5"
                          onChange={() => setChannels((c) => (c || []).includes(ch) ? (c || []).filter((x) => x !== ch) : [...(c || []), ch])}
                        />
                        <span>
                          <span className="font-medium">{ch === "Bell" ? "Staff Bell & Push" : ch === "Email" ? "E-mail" : ch}</span>
                          <span className="block text-muted-foreground">{why || (ch === "Email" ? d.contact.email : ch === "App" ? "Customer's phone, if signed in" : d.contact.mobile)}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </GridFormSection>

              {d.recent.length > 0 && !d.recent.every((r) => r.Today) && (
                <p className="text-[11px] text-muted-foreground">Last reminded: {recentLine(d.recent[0])}</p>
              )}
            </div>
          )}
        </div>
        <DialogFooter className="px-6 py-3.5 border-t border-border bg-muted/40 flex-wrap gap-2 shrink-0">
          <button type="button" onClick={onClose} disabled={busy} className={GRID_BTN}>Cancel</button>
          <button type="button" onClick={go} disabled={!canSend} className={GRID_BTN_BRAND}>{busy ? "Sending…" : "Send Reminder"}</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

// ── Pick a Customer / Booking from a Setup Case to Send Manually ──────────────────────────────────────────────────
export const CaseBookingPickerDialog: React.FC<{
  rule?: Rule;
  onPick: (bookingId: number, ruleId?: number) => void;
  onClose: () => void;
}> = ({ rule, onPick, onClose }) => {
  const [q, setQ] = useState("");
  const checkQ = useQuery<Check>({
    queryKey: [PAGE_KEY, "case-matches", rule?.Id],
    queryFn: () => sendApi(`${API}/check`, "POST", { ruleId: rule!.Id }, { skipRefresh: true, skipActivityLog: true }),
    enabled: !!rule?.Id,
    staleTime: 0,
    retry: false,
  });
  const searchQ = useQuery<{ rows: { Id: number; BookingNo: string; ApplicantName: string; ProjectName?: string; UnitNo?: string }[] }>({
    queryKey: [PAGE_KEY, "picker-bookings", q, rule?.ProjectId ?? "all"],
    queryFn: () => getJson(`${API}/bookings?q=${encodeURIComponent(q)}${rule?.ProjectId != null ? `&projectId=${rule.ProjectId}` : ""}`),
    enabled: q.trim().length >= 2 || !rule,
  });

  const matched = checkQ.data?.matchedPreview || [];
  const searched = searchQ.data?.rows || [];

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent accent="crm" className="max-w-2xl p-0 sm:p-0 gap-0 sm:rounded-xl bg-card max-h-[85vh] flex flex-col overflow-hidden">
        <DialogHeader className="flex-row items-start gap-3 space-y-0 px-6 py-4 pr-12 border-b border-border text-left shrink-0">
          <span className="h-9 w-9 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
            <Send size={16} />
          </span>
          <span className="min-w-0">
            <DialogTitle className="text-base font-semibold leading-snug">
              {rule ? `Send Manually · ${rule.Name}` : "Send Manual Reminder"}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs">
              {rule
                ? "Pick any customer currently matching this case — or search by booking number or customer name — to compose and send immediately."
                : "Search any active booking to compose and send a customer reminder immediately."}
            </DialogDescription>
          </span>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4 text-xs">
          <div className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search booking no. or customer name…"
              className={cn(GRID_INPUT, "pl-8 h-9 text-xs")}
            />
          </div>

          {rule && q.trim().length < 2 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="font-semibold text-foreground">
                  Bookings Matching This Case Right Now ({checkQ.data?.pending ?? matched.length})
                </p>
                {checkQ.isFetching && <span className="text-muted-foreground">Checking…</span>}
              </div>
              {matched.length > 0 ? (
                <div className="rounded-lg border border-border divide-y divide-border bg-card overflow-hidden">
                  {matched.map((m) => (
                    <div key={m.bookingId} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 hover:bg-muted/30">
                      <div>
                        <p className="font-semibold text-foreground">
                          <span className={NUM}>{m.bookingNo}</span> · {m.customer}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {[m.project, m.unit, m.amount, m.daysElapsed != null ? `Day ${m.daysElapsed}` : null].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onPick(m.bookingId, rule.Id)}
                        className={cn(GRID_BTN_BRAND, "h-7 px-3 text-xs")}
                      >
                        <Send size={11} /> Compose &amp; Send
                      </button>
                    </div>
                  ))}
                </div>
              ) : !checkQ.isLoading ? (
                <p className="rounded-lg border border-dashed border-border py-6 text-center text-muted-foreground">
                  No open bookings currently match this case — type a booking number or customer name above to pick any live booking.
                </p>
              ) : null}
            </div>
          )}

          {(q.trim().length >= 2 || !rule) && (
            <div className="space-y-2">
              <p className="font-semibold text-foreground">
                {q.trim() ? `Search Results (${searched.length})` : "Recent Active Bookings"}
              </p>
              {searchQ.isLoading ? (
                <p className="text-muted-foreground py-3">Searching bookings…</p>
              ) : searched.length > 0 ? (
                <div className="rounded-lg border border-border divide-y divide-border bg-card overflow-hidden">
                  {searched.map((b) => (
                    <div key={b.Id} className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 hover:bg-muted/30">
                      <div>
                        <p className="font-semibold text-foreground">
                          <span className={NUM}>{b.BookingNo}</span> · {b.ApplicantName}
                        </p>
                        <p className="text-[11px] text-muted-foreground mt-0.5">
                          {[b.ProjectName, b.UnitNo].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onPick(b.Id, rule?.Id)}
                        className={cn(GRID_BTN_BRAND, "h-7 px-3 text-xs")}
                      >
                        <Send size={11} /> Compose &amp; Send
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="rounded-lg border border-dashed border-border py-6 text-center text-muted-foreground">
                  No matching live bookings found.
                </p>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="px-6 py-3.5 border-t border-border bg-muted/40 shrink-0">
          <button type="button" onClick={onClose} className={GRID_BTN}>Cancel</button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
