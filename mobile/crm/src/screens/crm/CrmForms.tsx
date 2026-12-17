// The CRM jobs staff do from the phone — each one the web's own form, sent to the same server route with the same
// fields, so the rules, rights and approvals stay the server's:
//   WelcomeCallScreen  log a welcome call (crmWelcomeCalls.js POST /) — the web's Welcome Calls "Log call"
//   PaymentScreen      a payment against a milestone (crmPayments.js PUT /:id) or an on-account deposit
//                      (POST /booking/:id/on-account) — both go to Finance, then the Directors, before they count
//   NewTicketScreen    raise a service ticket on a booking (crmServiceTickets.js POST /)
// NotePrompt is the small "why / what was done" box the ticket screen uses.
import { useEffect, useRef, useState, useCallback, type ReactNode } from "react";
import { ActivityIndicator, Alert, KeyboardAvoidingView, Linking, Modal, Platform, Pressable, ScrollView, Switch, Text, TextInput, TouchableOpacity, View } from "react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BellRing, Check, ChevronLeft, ChevronRight, FileText, House, Pause, Phone, Play, Search, Square, User } from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { crmGet, crmSend, getBookingPayments, type Row } from "@/api/crmApi";
import { createServiceTicket, getAssignableStaff, TICKET_CATEGORIES, TICKET_PRIORITIES, type TicketCategory, type TicketPriority } from "@/api/serviceTicketApi";
import { FormScaffold, FormSection, NumberField, RemarksField, TextField } from "@/components/form/Form";
import { DateField } from "@/components/form/DateField";
import { TimeField } from "@/components/form/TimeField";
import { OptionPickerModal, PickerRow } from "@/components/OptionPicker";
import { statusText } from "@/components/list/DataList";
import { toast } from "@/components/Toast";
import { openDocument } from "@/utils/documents";
import type { MainStackParamList } from "@/navigation/MainStack";
import { colors, material } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { useBrand } from "@/theme/ThemeContext";
import {
  CERT_STATUS_LABEL, CERT_TYPE_LABEL, OUTCOME_LABEL, POSS_CHECKS, POSS_STAGE_LABEL, WELCOME_OUTCOMES, possAtHandover, possEligibility, possHandoverHolds, possHold,
  possNeedsCertificate, possNextStep, possSteps, possUnit, type PossHold,
} from "./crmRegisters";
import { ActionBanner, ActionKey, BottomSheet, Button, CRM, ContactKeys, Empty, FlatSections, Kv, LinkRow, MONEY_TONE, MoneyHero, Pill, RoundKey, Section, Tap, fmtDate, joinDot, money, panDisplay, words } from "./ui";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";

type Nav = NativeStackNavigationProp<MainStackParamList>;

/** Today, YYYY-MM-DD, where the person is (toISOString would give the UTC date, a day behind before 05:30 IST). */
const localDay = (offset = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const send = (url: string, method: "POST" | "PUT", body: object) => crmSend(url, method, body);

/** One choice from a few, as chips. */
export function Chips<T extends string>({ label, options, value, onChange, labelOf = statusText, required }: {
  label: string; options: readonly T[]; value: T | null; onChange: (v: T) => void; labelOf?: (v: T) => string; required?: boolean;
}) {
  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={{ color: colors.mutedForeground, fontSize: 13, fontFamily: fonts.body.medium, marginBottom: 8 }}>
        {label}{required ? <Text style={{ color: colors.destructive }}> *</Text> : null}
      </Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {options.map((o) => {
          const active = o === value;
          return (
            <Pressable key={o} onPress={() => onChange(o)}
              style={{ paddingHorizontal: 13, paddingVertical: 8, borderRadius: 999, borderWidth: 1, borderColor: active ? CRM : colors.border, backgroundColor: active ? `${CRM}26` : colors.card }}>
              <Text style={{ fontSize: 12.5, fontFamily: active ? fonts.heading.semibold : fonts.body.medium, color: active ? colors.foreground : colors.mutedForeground }}>{labelOf(o)}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const Hint = ({ children }: { children: string }) => (
  <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, lineHeight: 17, marginBottom: 14 }}>{children}</Text>
);

/** A short required note (resolution notes, reopen reason) in a sheet. */
export function NotePrompt({ open, title, hint, placeholder, submitLabel, busy, danger, onSubmit, onClose }: {
  open: boolean; title: string; hint: string; placeholder: string; submitLabel: string; busy?: boolean; danger?: boolean;
  onSubmit: (text: string) => void; onClose: () => void;
}) {
  const [text, setText] = useState("");
  useEffect(() => { if (open) setText(""); }, [open]);
  const tone = danger ? colors.destructive : CRM;
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 20 }}>
        <View style={{ ...material.panel, borderRadius: 24, padding: 18 }}>
          <Text style={{ fontSize: 16, fontFamily: fonts.heading.bold, color: colors.foreground }}>{title}</Text>
          <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 4, marginBottom: 12 }}>{hint}</Text>
          <TextInput value={text} onChangeText={setText} placeholder={placeholder} placeholderTextColor={`${colors.mutedForeground}99`} multiline autoFocus
            style={{ minHeight: 96, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, color: colors.foreground, fontFamily: fonts.body.regular, fontSize: 13.5, textAlignVertical: "top" }} />
          <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
            <Pressable onPress={onClose} style={{ flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border }}>
              <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>Cancel</Text>
            </Pressable>
            <Pressable disabled={busy || !text.trim()} onPress={() => onSubmit(text.trim())}
              style={{ flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 12, backgroundColor: tone, opacity: busy || !text.trim() ? 0.5 : 1 }}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: "#fff" }}>{submitLabel}</Text>}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

// ── Welcome call ─────────────────────────────────────────────────────────────
// The web's welcome call window (src/pages/CRM/welcomeCalls/IntakeDialog.tsx): the buyer's money and financing, the call
// being logged (or an earlier one being corrected), then its Documents, Co-Applicant, Bank Preference and Call Log tabs.
// The Overview tab's verification is the checklist screen. Everything reads and saves on Welcome Calls' own routes.
const NOT_REACHED = ["NotReachable", "Busy", "SwitchedOff", "VoiceMail"];
type Outcome = (typeof WELCOME_OUTCOMES)[number];
const WC_TABS = ["Documents", "Co-Applicant", "Bank Preference", "Call Log"] as const;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const callLength = (s?: number | null) => (!s ? "—" : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`);
const NO_CO = { Name: "", Relation: "", Mobile: "", Email: "", PanNo: "", AadhaarNo: "", Reason: "" };
const CO_INPUTS: [keyof typeof NO_CO, string][] = [["Name", "Name"], ["Relation", "Relation"], ["Mobile", "Mobile"], ["Email", "Email"], ["PanNo", "PAN (Permanent Account Number)"], ["AadhaarNo", "Aadhaar No."]];
const newCall = (by: string) => ({
  CalledBy: by, Date: localDay(), Time: new Date().toTimeString().slice(0, 5), Min: "", Sec: "", Outcome: null as Outcome | null,
  NextCallDate: "", PreferredAgreementDate: "", Notes: "", plan: null as boolean | null, dispute: "", fields: [] as { key: string; value: string }[],
});

export function WelcomeCallScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmWelcomeCall">>();
  const { bookingId } = params;
  const { canDoAction, canAccessPage, currentUser } = useAuth();
  const can = (r: "create" | "edit" | "delete") => canDoAction("crm-welcome-calls", r);
  const base = `/api/crm/welcome-calls/${bookingId}`;
  const ctxQ = useQuery({ queryKey: ["crm-welcome-call", bookingId, "context"], queryFn: () => crmGet<Row>(`${base}/call-context`) });
  const vcQ = useQuery({ queryKey: ["crm-welcome-checklist", bookingId], queryFn: () => crmGet<Row>(`/api/crm/welcome-checklist/${bookingId}`) });
  const staffQ = useQuery({ queryKey: ["sa-users"], queryFn: getAssignableStaff, staleTime: 5 * 60_000 });
  const ctx = ctxQ.data;
  const bk: Row = ctx?.booking ?? {}, calls: Row[] = ctx?.recentCalls ?? [];
  const locked = !!vcQ.data?.submission?.IsLocked;
  const me = currentUser?.id != null ? String(currentUser.id) : "";

  const [tab, setTab] = useState<(typeof WC_TABS)[number]>("Documents");
  const docsQ = useQuery({ queryKey: ["crm-welcome-call", bookingId, "documents"], enabled: tab === "Documents",
    queryFn: () => crmGet<{ documents: Row[]; standardTypes: string[] }>(`/api/crm/booking-documents/booking/${bookingId}`) });
  const coQ = useQuery({ queryKey: ["crm-welcome-call", bookingId, "co"], enabled: tab === "Co-Applicant", queryFn: () => crmGet<Row[]>(`/api/crm/co-applicants/booking/${bookingId}`) });
  const banksQ = useQuery({ queryKey: ["crm-welcome-call", bookingId, "banks"], enabled: tab === "Bank Preference", queryFn: () => crmGet<Row[]>(`${base}/bank-preferences`) });

  const [form, setForm] = useState(() => newCall(me));
  const setF = (p: Partial<typeof form>) => setForm((f) => ({ ...f, ...p }));
  const [editing, setEditing] = useState<Row | null>(null);
  const [staffPick, setStaffPick] = useState(false);
  const [docType, setDocType] = useState("");
  const [docUrl, setDocUrl] = useState("");
  const [typePick, setTypePick] = useState(false);
  const [co, setCo] = useState<typeof NO_CO | null>(null);
  const [removeCo, setRemoveCo] = useState<Row | null>(null);
  const [bank, setBank] = useState({ BankName: "", Remarks: "" });
  const scroll = useJump();
  const { busy, run } = useRun(() => ["crm-welcome-call", "crm-welcome-checklist", "crm", "crm-booking", "crm-booking-life", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })));

  // The last agreement note carries over to the next call until it is changed.
  const carried = ctx?.latestPreferredAgreementDate ? day(ctx.latestPreferredAgreementDate) : "";
  useEffect(() => { if (carried && !editing) setForm((f) => (f.PreferredAgreementDate ? f : { ...f, PreferredAgreementDate: carried })); }, [carried, editing]);
  const startNew = () => { setEditing(null); setForm({ ...newCall(me), PreferredAgreementDate: carried }); };
  const startEdit = (c: Row) => {
    let fields: { key: string; value: string }[] = [];
    try { fields = c.CustomFields ? JSON.parse(c.CustomFields) : []; } catch { /* an old row without readable fields */ }
    setRunning(false); setEditing(c);
    setForm({ ...newCall(me), Outcome: c.Outcome ?? null, NextCallDate: day(c.NextCallDate), PreferredAgreementDate: day(c.PreferredAgreementDate), Notes: c.Notes ?? "", fields: Array.isArray(fields) ? fields : [] });
    scroll.go("call");
  };

  // The call timer: Call opens the dialler and starts it.
  const [running, setRunning] = useState(false);
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [running]);
  const mobile = ctx?.customer?.Mobile || bk.Mobile;
  const typed = (Number(form.Min) || 0) * 60 + Math.min(59, Number(form.Sec) || 0);

  const logCall = async () => {
    if (!form.Outcome) return toast.error("Select an outcome before logging the call");
    if (form.plan === false && !form.dispute.trim()) return toast.error("Describe the customer's objection before logging — required when payment plan is not confirmed");
    const outcome = form.Outcome, missed = NOT_REACHED.includes(outcome);
    const ok = await run(() => crmSend("/api/crm/welcome-calls", "POST", {
      BookingId: bookingId, CalledBy: form.CalledBy || null, CallDate: form.Date ? `${form.Date}T${form.Time || "00:00"}` : null,
      DurationSeconds: typed > 0 ? String(typed) : seconds > 0 ? String(seconds) : null, Outcome: outcome,
      NextCallDate: form.NextCallDate || null, Notes: form.Notes || null, PreferredAgreementDate: form.PreferredAgreementDate || null, CustomFields: form.fields,
      PaymentPlanConfirmed: form.plan, PaymentPlanDisputeReason: form.plan === false ? form.dispute.trim() : null,
    }), outcome === "Welcomed" ? "Welcome call logged — complete the verification checklist to finish"
      : missed ? "Call logged. Next call date pre-filled for tomorrow — update if needed." : "Welcome call logged");
    if (!ok) return;
    setRunning(false); setSeconds(0);
    setForm({ ...newCall(me), NextCallDate: missed ? localDay(1) : "" });
  };
  const saveCall = async () => {
    if (!form.Outcome) return toast.error("Select an outcome before saving");
    if (await run(() => crmSend(`/api/crm/welcome-calls/${editing!.Id}`, "PUT", {
      Outcome: form.Outcome, NextCallDate: form.NextCallDate || null, Notes: form.Notes || null, PreferredAgreementDate: form.PreferredAgreementDate || null, CustomFields: form.fields,
    }), "Call updated")) startNew();
  };
  const deleteCall = () => Alert.alert("Delete Call", "Remove this call log?", [
    { text: "Cancel", style: "cancel" },
    { text: "Delete Call", style: "destructive", onPress: () => void run(() => crmSend(`/api/crm/welcome-calls/${editing!.Id}`, "DELETE"), "Call log removed").then((ok) => { if (ok) startNew(); }) },
  ]);
  const upload = async () => {
    if (!docType) return toast.error("Select a document type first");
    const files = await pickAssets(true);
    if (files.length && await run(() => sendFiles(`/api/crm/booking-documents/booking/${bookingId}/upload`, "files", files, { DocumentType: docType }), (d) => `${d.count} file(s) uploaded`)) setDocType("");
  };
  const addLink = async () => {
    if (!docType) return toast.error("Select a document type");
    if (!docUrl.trim()) return toast.error("Enter a URL, or use the upload button to attach a file");
    if (await run(() => crmSend(`/api/crm/booking-documents/booking/${bookingId}`, "POST", { DocumentType: docType, DocumentUrl: docUrl }), "Link added")) { setDocType(""); setDocUrl(""); }
  };
  const queued = "Amendment queued — legal documents are under verification. This needs sign-off before it applies.";
  const addCo = async () => {
    if (!co?.Name.trim()) return toast.error("Name is required");
    if (await run(() => crmSend<Row>(`/api/crm/co-applicants/booking/${bookingId}`, "POST", co), (d) => (d?.pending ? queued : "Co-applicant added"))) setCo(null);
  };
  // Once legal documents exist the server asks for a reason; then it is asked for here and sent again.
  const dropCo = (c: Row, Reason?: string) => run(async () => {
    try { return await crmSend<Row>(`/api/crm/co-applicants/${c.Id}`, "DELETE", Reason ? { Reason } : undefined); }
    catch (e) { if (!Reason && /reason is required/i.test((e as Error).message)) setRemoveCo(c); throw e; }
  }, (d) => (d?.pending ? queued : "Co-applicant removed"));
  const addBank = async () => {
    const name = bank.BankName.trim();
    if (!name) return toast.error("Enter a bank name before adding");
    if (await run(() => crmSend(`${base}/bank-preferences`, "POST", { BankName: name, Remarks: bank.Remarks.trim() || null }), `Bank preference saved — ${name}`)) setBank({ BankName: "", Remarks: "" });
  };

  const note = (text: string, danger = false) => <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: danger ? colors.destructive : colors.mutedForeground, marginVertical: 6 }}>{text}</Text>;
  const keyRow = (children: React.ReactNode) => <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>{children}</View>;

  if (ctxQ.isLoading) return <View style={{ flex: 1, justifyContent: "center" }}><ActivityIndicator color={colors.mutedForeground} /></View>;
  if (!ctx) return <View style={{ flex: 1, padding: 16 }}><Empty text={(ctxQ.error as Error)?.message || "Booking not found"} /></View>;

  // The web's financialFigures (components/crm/FinancialStatusBar.tsx): money received but not settled counts as on
  // account, up to the price.
  const cleared = Number(ctx.outstanding?.totalPaid) || 0, approved = Number(ctx.onAccount?.availableBalance) || 0;
  const grand = Number(bk.GrandTotal) || (Number(bk.TotalValue) || 0) + (Number(bk.ParkingTotal) || 0) + (Number(bk.ExtraChargesTotal) || 0);
  const waiting = Math.max(0, (Number(ctx.mrReceived) || 0) - cleared - approved);
  const excess = grand > 0 ? Math.min(waiting, Math.max(0, cleared + approved + waiting - grand)) : 0;
  const onAccount = Math.round((waiting - excess + approved) * 100) / 100, left = Math.max(0, Math.round((grand - cleared - onAccount) * 100) / 100);
  const readOnly = !!editing && locked;
  const staffName = (id: string) => (staffQ.data ?? []).find((u) => String(u.Id) === id)?.Name;
  const financing = ctx.financingType as string | null;
  const docs = docsQ.data?.documents ?? [], cos = coQ.data ?? [], banks = banksQ.data ?? [];

  return (
    <ScrollView ref={scroll.ref} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 96 }} keyboardShouldPersistTaps="handled">
      <Section title={ctx.customer?.CustomerName || bk.ApplicantName || params.title || "Welcome Call"}>
        {note(joinDot(bk.BookingNo, bk.ProjectName, bk.UnitNo && `${bk.IsPlotSale ? "Plot" : bk.IsParkingOnly ? "Parking" : "Unit"} ${bk.UnitNo}${bk.BlockName ? ` (${bk.BlockName})` : ""}`, bk.AssignedToName && `Owner: ${bk.AssignedToName}`,
          [ctx.customer?.Address, ctx.customer?.City, ctx.customer?.State, ctx.customer?.Pincode].filter(Boolean).join(", ")))}
        <Kv label="Mobile" value={mobile} />
        <Kv label="Grand total" value={money(grand)} strong />
        <Kv label="Cleared" value={money(cleared)} />
        <Kv label="On account" value={onAccount > 0 ? money(onAccount) : "—"} />
        <Kv label="Outstanding" value={left > 0 ? money(left) : "Settled"} />
        <Kv label="Financing" value={financing === "SelfFunded" ? "Self-funded" : financing === "LoanFinanced" ? `Home Loan${ctx.loan?.BankName ? ` · ${ctx.loan.BankName}` : ""}` : "Not set"} />
        <Kv label="Call attempts" value={`${calls.length} logged`} />
        {Number(ctx.consecutiveNonReached) >= 3 ? note(`Unreachable for ${ctx.consecutiveNonReached} consecutive attempts. Consider escalating to a team lead or reaching out via SMS / WhatsApp before logging another call attempt.`, true) : null}
        {vcQ.data ? <LinkRow icon={Check} title={locked ? "Verification checklist: submitted and locked" : "Verification checklist"} sub={`${vcQ.data.checkedCount} of ${vcQ.data.totalCount} verified${vcQ.data.openRecheckCount ? ` · ${vcQ.data.openRecheckCount} to recheck` : ""}`}
          onPress={() => nav.navigate("CrmWelcomeChecklist", { bookingId, title: params.title })} /> : null}
      </Section>

      <View {...scroll.at("call")}>
        {editing || can("create") ? (
          <Section title={editing ? (locked ? "View call log" : "Edit call log") : "Log this call"}>
            {editing ? (
              <>
                <Kv label="Called by" value={editing.CalledByName || "—"} />
                <Kv label="Call date & time" value={fmtDateTime(editing.CallDate)} />
                <Kv label="Duration" value={callLength(editing.DurationSeconds)} />
                {readOnly ? note("Verification locked — call log is read-only") : null}
              </>
            ) : (
              <>
                {keyRow(
                  <>
                    {mobile ? <ActionKey half outline label="Call" onPress={() => { Linking.openURL(`tel:${String(mobile).replace(/\s/g, "")}`).catch(() => {}); setRunning(true); }} /> : null}
                    <ActionKey half outline={!running} tone={running ? colors.destructive : undefined} label={running ? `Stop · ${mmss(seconds)}` : seconds ? `Start Timer · ${mmss(seconds)}` : "Start Timer"} onPress={() => setRunning((r) => !r)} />
                  </>,
                )}
                <View style={{ height: 12 }} />
                <PickerRow label="Called by" value={form.CalledBy === me ? currentUser?.name || "Self" : staffName(form.CalledBy) || "— Self —"} onPress={() => setStaffPick(true)} />
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <View style={{ flex: 1.3 }}><DateField label="Call date" value={form.Date} onChange={(v: string) => setF({ Date: v })} /></View>
                  <View style={{ flex: 1 }}><TimeField label="Time" value={form.Time} onChange={(v) => setF({ Time: v })} /></View>
                </View>
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <View style={{ flex: 1 }}><NumberField label="Duration (min)" value={form.Min} onChangeText={(v) => setF({ Min: v.replace(/\D/g, "").slice(0, 3) })} placeholder={seconds ? String(Math.floor(seconds / 60)) : "MM"} /></View>
                  <View style={{ flex: 1 }}><NumberField label="Duration (sec)" value={form.Sec} onChangeText={(v) => setF({ Sec: v.replace(/\D/g, "").slice(0, 2) })} placeholder={seconds ? String(seconds % 60).padStart(2, "0") : "SS"} /></View>
                </View>
              </>
            )}
            <Chips label="Outcome" required options={WELCOME_OUTCOMES} value={form.Outcome} onChange={(o) => { if (!readOnly) setF({ Outcome: o }); }} labelOf={(o) => OUTCOME_LABEL[o] ?? o} />
            {!editing ? (
              <>
                <Chips label="Payment plan confirmed by customer?" options={["yes", "no"] as const} value={form.plan === null ? null : form.plan ? "yes" : "no"}
                  onChange={(p) => setF({ plan: form.plan === (p === "yes") ? null : p === "yes", ...(p === "yes" ? { dispute: "" } : {}) })} labelOf={(p) => (p === "yes" ? "Yes — confirmed" : "No — disputed")} />
                {form.plan === false ? <RemarksField label="Customer's objection" required value={form.dispute} onChangeText={(v) => setF({ dispute: v })} placeholder="What is the customer's objection to the payment plan? (required)" /> : null}
              </>
            ) : null}
            <DateField label="Follow-up call" value={form.NextCallDate} disabled={readOnly} onChange={(v: string) => setF({ NextCallDate: v })} />
            <DateField label="Agreement note" value={form.PreferredAgreementDate} disabled={readOnly} onChange={(v: string) => setF({ PreferredAgreementDate: v })} />
            <RemarksField label="Notes" value={form.Notes} disabled={readOnly} onChangeText={(v) => setF({ Notes: v })} placeholder="Key discussion points from this call…" />
            {form.fields.map((f, i) => (
              <View key={i} style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
                <TextField label="Field name" value={f.key} disabled={readOnly} onChangeText={(v) => setF({ fields: form.fields.map((x, j) => (j === i ? { ...x, key: v } : x)) })} />
                <TextField label="Value" value={f.value} disabled={readOnly} onChangeText={(v) => setF({ fields: form.fields.map((x, j) => (j === i ? { ...x, value: v } : x)) })} />
                {!readOnly ? keyRow(<ActionKey half outline tone={colors.destructive} label="Remove field" onPress={() => setF({ fields: form.fields.filter((_, j) => j !== i) })} />) : null}
              </View>
            ))}
            {!readOnly ? keyRow(<ActionKey half outline label="Add field" onPress={() => setF({ fields: [...form.fields, { key: "", value: "" }] })} />) : null}
            {keyRow(editing ? (
              <>
                <ActionKey half outline tone={colors.mutedForeground} label={readOnly ? "Close" : "Cancel"} onPress={startNew} />
                {!readOnly && can("delete") ? <ActionKey half outline tone={colors.destructive} label="Delete Call" onPress={deleteCall} /> : null}
                {!readOnly && can("edit") ? <ActionKey half label={busy ? "Saving…" : "Save Changes"} onPress={() => void saveCall()} /> : null}
              </>
            ) : <ActionKey label={busy ? "Logging call…" : "Log Call"} onPress={() => void logCall()} />)}
          </Section>
        ) : null}
      </View>

      <Chips label="" options={WC_TABS} value={tab} onChange={setTab} labelOf={(t) => (t === "Bank Preference" && !financing ? `${t} •` : t)} />

      {tab === "Documents" ? (
        <Section title={`Documents (${docs.length})`}>
          {docsQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : docs.length === 0 ? note("No documents yet.") : docs.map((d) => (
            <View key={d.Id} style={{ paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <LinkRow icon={FileText} title={d.DocumentType} sub={joinDot(d.FileName, docBytes(d.FileSize), d.IsVerified ? "Verified" : null)}
                onPress={() => (d.FilePath ? openDocument(`/api/crm/booking-documents/file/${d.Id}`, d.FileName || "Document").catch((e: Error) => toast.error(e.message)) : d.DocumentUrl && Linking.openURL(d.DocumentUrl).catch(() => toast.error("Couldn't open the link")))} />
              {keyRow(
                <>
                  {can("edit") ? <ActionKey half outline={!d.IsVerified} label={d.IsVerified ? "Verified" : "Mark Verified"} onPress={() => void run(() => crmSend(`/api/crm/booking-documents/${d.Id}/verify`, "PUT", { IsVerified: !d.IsVerified }), d.IsVerified ? "Marked as not verified" : "Marked as verified")} /> : null}
                  {can("delete") ? <ActionKey half outline tone={colors.destructive} label="Remove" onPress={() => void run(() => crmSend(`/api/crm/booking-documents/${d.Id}`, "DELETE"), "Document removed")} /> : null}
                </>,
              )}
            </View>
          ))}
          {can("create") ? (
            <View style={{ marginTop: 12 }}>
              <PickerRow label="Document type" value={docType} placeholder="Select document type" onPress={() => setTypePick(true)} />
              {keyRow(<ActionKey half label={busy ? "Uploading…" : "Upload File(s)"} onPress={() => void upload()} />)}
              {note("PDF, images, Word, Excel · up to 10 files, 25 MB each")}
              <TextField label="…or paste an external document URL instead" value={docUrl} autoCapitalize="none" onChangeText={setDocUrl} />
              {keyRow(<ActionKey half outline label="+ Add Link" onPress={() => void addLink()} />)}
            </View>
          ) : null}
        </Section>
      ) : tab === "Co-Applicant" ? (
        <Section title={`Co-Applicants (${cos.length})`}>
          {coQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : cos.length === 0 && !co ? note("No co-applicant on this booking yet.") : cos.map((c) => (
            <View key={c.Id} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{joinDot(c.ApplicantNo && `Applicant ${c.ApplicantNo}`, c.Name, c.Relation, c.CustomerNo)}</Text>
              <Kv label="Mobile" value={c.Mobile || "—"} />
              <Kv label="Email" value={c.Email || "—"} />
              <Kv label="PAN" value={c.PanNo || "—"} />
              <Kv label="Aadhaar" value={c.AadhaarNo || "—"} />
              {can("delete") && !locked ? keyRow(<ActionKey half outline tone={colors.destructive} label="Remove" onPress={() => void dropCo(c)} />) : null}
            </View>
          ))}
          {locked ? note("Reopen the verification checklist to add or remove a co-applicant.") : !can("create") ? null : !co ? keyRow(<ActionKey half outline label="Add Co-Applicant" onPress={() => setCo({ ...NO_CO })} />) : (
            <View style={{ marginTop: 10 }}>
              {CO_INPUTS.map(([k, label]) => <TextField key={k} label={label} required={k === "Name"} value={co[k]} onChangeText={(v) => setCo({ ...co, [k]: v })} />)}
              <TextField label="Reason" placeholder="Only needed if legal documents already exist for this booking" value={co.Reason} onChangeText={(v) => setCo({ ...co, Reason: v })} />
              {keyRow(<><ActionKey half outline tone={colors.mutedForeground} label="Cancel" onPress={() => setCo(null)} /><ActionKey half label={busy ? "Saving…" : "Save Co-Applicant"} onPress={() => void addCo()} /></>)}
            </View>
          )}
        </Section>
      ) : tab === "Bank Preference" ? (
        <>
          <Section title="How is this purchase being financed?">
            {note("Ask the customer during the call — this unlocks the loan-tracking step and prefills Bank & KYC.")}
            <Chips label="" options={["SelfFunded", "LoanFinanced"] as const} value={(financing as "SelfFunded" | "LoanFinanced" | null) ?? null} labelOf={(f) => (f === "SelfFunded" ? "Self-funded" : "Home Loan")}
              onChange={(f) => { if (!busy) void run(() => crmSend(`${base}/financing-type`, "PUT", { FinancingType: f }), f === "SelfFunded" ? "Marked as self-funded" : "Marked as loan-financed"); }} />
            {!financing ? note("Ask the customer and select above — required before agreement prep.", true) : null}
            {canAccessPage("crm-loan-details") && financing === "LoanFinanced" ? keyRow(<ActionKey half outline label="Home Loan Tracking" onPress={() => nav.navigate("CrmLoanTracking", { bookingId, title: params.title })} />) : null}
          </Section>
          <Section title="Customer's Preferred Banks (Home Loan)">
            {note(financing === "SelfFunded" ? "Customer is self-funded — bank preferences are optional but can still be recorded." : "Banks the customer prefers for their home loan — not the finalised/sanctioned loan. Multiple banks can be recorded.")}
            {banksQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : banks.length === 0 ? note("No bank preferences recorded yet.") : banks.map((b) => (
              <View key={b.Id} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{b.BankName}</Text>
                {b.Remarks ? note(b.Remarks) : null}
                {note(joinDot(`Added by ${b.CreatedByName || "—"}`, b.CreatedAt && fmtDateTime(b.CreatedAt)))}
                {can("delete") ? keyRow(<ActionKey half outline tone={colors.destructive} label="Remove" onPress={() => void run(() => crmSend(`${base}/bank-preferences/${b.Id}`, "DELETE"), `Removed — ${b.BankName}`)} />) : null}
              </View>
            ))}
            {can("create") ? (
              <View style={{ marginTop: 12 }}>
                <TextField label="Add a bank preference" placeholder="Bank name (e.g. SBI, HDFC, ICICI…)" value={bank.BankName} onChangeText={(v) => setBank({ ...bank, BankName: v })} />
                <TextField label="Remarks (optional)" placeholder="e.g. customer already has an account here" value={bank.Remarks} onChangeText={(v) => setBank({ ...bank, Remarks: v })} />
                {keyRow(<ActionKey half label={busy ? "Adding…" : "Add"} onPress={() => void addBank()} />)}
              </View>
            ) : null}
          </Section>
        </>
      ) : (
        <Section title={`Previous Calls (${calls.length})`}>
          {calls.length === 0 ? note("No calls logged for this booking yet. Use the form above to record the first call.") : calls.map((c) => (
            <View key={c.Id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 3 }}>
              <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{joinDot(OUTCOME_LABEL[c.Outcome] || c.Outcome, c.PaymentPlanConfirmed === true && "Plan confirmed", c.PaymentPlanConfirmed === false && "Plan disputed")}</Text>
              {note(joinDot(fmtDateTime(c.CallDate), c.DurationSeconds && callLength(c.DurationSeconds), `Called by ${c.CalledByName || "—"}`, c.NextCallDate && `Follow-up: ${fmtDate(c.NextCallDate)}`, c.PreferredAgreementDate && `Agreement note: ${fmtDate(c.PreferredAgreementDate)}`))}
              {c.Notes ? <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: colors.foreground }}>{c.Notes}</Text> : null}
              {c.PaymentPlanDisputeReason ? note(`Objection: ${c.PaymentPlanDisputeReason}`, true) : null}
              {can("edit") && editing?.Id !== c.Id ? keyRow(<ActionKey half outline label="Edit" onPress={() => startEdit(c)} />) : null}
            </View>
          ))}
          {editing ? keyRow(<ActionKey half outline label="+ Log new call instead" onPress={startNew} />) : null}
        </Section>
      )}

      <OptionPickerModal visible={staffPick} title="Called by" searchable loading={staffQ.isLoading} options={(staffQ.data ?? []).map((u) => ({ key: String(u.Id), label: u.Name }))} selectedKey={form.CalledBy || null}
        onSelect={(k) => { setF({ CalledBy: k ?? "" }); setStaffPick(false); }} onClose={() => setStaffPick(false)} />
      <OptionPickerModal visible={typePick} title="Document type" options={(docsQ.data?.standardTypes ?? []).map((t) => ({ key: t, label: t }))} selectedKey={docType || null}
        onSelect={(k) => { setDocType(k ?? ""); setTypePick(false); }} onClose={() => setTypePick(false)} />
      <NotePrompt open={!!removeCo} danger title="Remove co-applicant" hint="Legal documents already exist for this booking — describe why this co-applicant should be removed." placeholder="Reason" submitLabel="Remove" busy={busy}
        onSubmit={(reason) => removeCo && void dropCo(removeCo, reason).then((ok) => { if (ok) setRemoveCo(null); })} onClose={() => setRemoveCo(null)} />
    </ScrollView>
  );
}

// ── Payment ──────────────────────────────────────────────────────────────────
// The web's payment modes, and the ones that came out of a bank account (src/pages/CRM/payments/config.tsx).
const PAY_MODES = ["Cash", "Cheque", "NEFT", "RTGS", "UPI", "Home Loan", "Other"] as const;
const MODES_WITH_BANK = ["Cheque", "NEFT", "RTGS", "UPI", "Home Loan"];
type PayMode = (typeof PAY_MODES)[number];

/** What a milestone still misses: its due less what is settled, held on account, with Finance or recorded — the web's
 * milestoneFill (src/pages/CRM/payments/config.tsx), on the server's own figures. */
export const milestoneMissing = (m: Row) => {
  const due = Number(m.AmountDue) || 0;
  const settled = Math.min(due, Number(m.AmountPaid) || 0);
  const covered = (Number(m.HeldOnAccount) || 0) + (Number(m.WithFinanceCover) || 0) + (Number(m.RecordedCover) || 0);
  return Math.max(0, Math.round((due - settled - covered) * 100) / 100);
};
/** Apply an approved on-account deposit to the next outstanding milestone (the web's "Apply on-account to a milestone"
 *  dialog, CrmPaymentMilestones.tsx): pick the deposit, the amount defaults to what both allow; PUT /on-account/:id/apply. */
export function ApplyOnAccountPrompt({ milestone, deposits, busy, onApply, onClose }: {
  milestone: Row | null; deposits: Row[]; busy?: boolean;
  onApply: (deposit: Row, amount: number) => void; onClose: () => void;
}) {
  const [pick, setPick] = useState<Row | null>(null);
  const [amount, setAmount] = useState("");
  const balance = milestone ? Math.max(0, Number(milestone.AmountDue) - Number(milestone.AmountPaid || 0)) : 0;
  const choose = (d: Row) => { setPick(d); setAmount(String(Math.min(Number(d.AvailableBalance) || 0, balance))); };
  useEffect(() => { if (milestone) { setPick(null); setAmount(""); if (deposits.length === 1) choose(deposits[0]); } }, [milestone]); // eslint-disable-line react-hooks/exhaustive-deps
  const n = parseFloat(amount);
  const ok = !!pick && n > 0;
  return (
    <Modal visible={!!milestone} transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 20 }}>
        <View style={{ ...material.panel, borderRadius: 24, padding: 18, gap: 10 }}>
          <Text style={{ fontSize: 16, fontFamily: fonts.heading.bold, color: colors.foreground }}>Apply on-account to a milestone</Text>
          <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>
            {milestone ? `${milestone.MilestoneName} · ${money(balance)} outstanding` : ""}
          </Text>
          {deposits.map((d) => {
            const on = pick?.Id === d.Id;
            return (
              <Pressable key={d.Id} onPress={() => choose(d)}
                style={{ flexDirection: "row", justifyContent: "space-between", padding: 12, borderRadius: 12, borderWidth: 1, borderColor: on ? CRM : colors.border, backgroundColor: on ? `${CRM}14` : "transparent" }}>
                <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{d.ReceiptNo}</Text>
                <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>Available {money(d.AvailableBalance)}</Text>
              </Pressable>
            );
          })}
          <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>Amount to apply</Text>
          <TextInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0"
            placeholderTextColor={`${colors.mutedForeground}99`}
            style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, color: colors.foreground, fontFamily: fonts.body.regular, fontSize: 14 }} />
          {ok && n >= balance ? <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: colors.foreground }}>Adjusts this milestone in full</Text> : null}
          <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
            <Pressable onPress={onClose} style={{ flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border }}>
              <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>Cancel</Text>
            </Pressable>
            <Pressable disabled={busy || !ok} onPress={() => pick && onApply(pick, n)}
              style={{ flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 12, backgroundColor: CRM, opacity: busy || !ok ? 0.5 : 1 }}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: "#fff" }}>Apply</Text>}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

/** The milestone a payment goes to next: the first not waived, not paid, still missing money (the web's nextOpenMilestone). */
export const nextOpenMilestone = (plan: Row[]) => plan.find((m) => m.Status !== "Waived" && m.Status !== "Paid" && milestoneMissing(m) > 0) ?? null;

export function PaymentScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const br = useBrand();
  const insets = useSafeAreaInsets();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmPayment">>();
  const { canDoAction } = useAuth();
  const toMilestone = params.milestoneId != null;
  const allowed = canDoAction("crm-payments", toMilestone ? "edit" : "create");
  const payQ = useQuery({ queryKey: ["crm-booking-pay", params.bookingId], queryFn: () => getBookingPayments(params.bookingId), enabled: allowed });
  const milestone = toMilestone ? (payQ.data?.milestones ?? []).find((m) => m.Id === params.milestoneId) : null;
  const missing = milestone ? milestoneMissing(milestone) : 0;

  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(localDay());
  const [mode, setMode] = useState<PayMode | null>(null);
  const [bank, setBank] = useState("");
  const [ref, setRef] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A milestone payment starts at what is still due there (the web's handleOpenPayment).
  useEffect(() => { if (milestone && !amount && missing > 0) setAmount(String(missing)); }, [milestone?.Id]);

  const submit = async () => {
    setError(null);
    const value = Number(amount);
    if (!(value > 0)) return setError("Enter the amount received.");
    if (date > localDay()) return setError("The received date can't be in the future.");
    const bankName = mode && MODES_WITH_BANK.includes(mode) ? bank.trim() || null : null;
    setBusy(true);
    try {
      const data = toMilestone
        ? await send(`/api/crm/payments/${params.milestoneId}`, "PUT", {
            AmountPaid: value, PaidDate: date, PaymentMode: mode || undefined, BankName: bankName || undefined,
            TransactionRef: ref.trim() || undefined, Remarks: notes.trim() || undefined,
          })
        : await send(`/api/crm/payments/booking/${params.bookingId}/on-account`, "POST", {
            Amount: value, ReceivedDate: date, PaymentMode: mode, BankName: bankName, TransactionRef: ref.trim() || null, Notes: notes.trim() || null,
          });
      ["crm", "crm-booking", "crm-booking-pay", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast.success(`Sent to Finance for approval${data?.RPDocNo ? ` — ${data.RPDocNo}` : ""}. It counts as paid once approved.`);
      nav.goBack();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const b = payQ.data?.booking;
  const header = (
    <View style={{ paddingTop: insets.top + 8, borderBottomWidth: 1, borderBottomColor: br.border }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingBottom: 12, minHeight: 52 }}>
        <RoundKey icon={ChevronLeft} label="Back" onPress={() => nav.goBack()} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} accessibilityRole="header" style={{ fontSize: 17, lineHeight: 23, fontFamily: fonts.heading.semibold, letterSpacing: -0.4, color: br.textPrimary }}>
            {toMilestone ? "Submit Payment" : "On-account Deposit"}
          </Text>
          <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: br.textSecondary }}>
            {b ? joinDot(b.BookingNo, b.UnitNo, b.ApplicantName) : params.title || "Booking"}
          </Text>
        </View>
      </View>
    </View>
  );

  if (!allowed) {
    return (
      <View style={{ flex: 1 }}>
        {header}
        <View style={{ padding: 18 }}><Empty text="You don't have the right to record payments." /></View>
      </View>
    );
  }
  if (payQ.isLoading) {
    return (
      <View style={{ flex: 1 }}>
        {header}
        <View style={{ padding: 18, gap: 16 }}><MoneyHero label={toMilestone ? "Milestone balance" : "Still to collect"} /><ActivityIndicator color={br.accent} style={{ paddingVertical: 20 }} /></View>
      </View>
    );
  }

  const paid = Number(milestone?.AmountPaid) || 0;
  const due = Number(milestone?.AmountDue) || 0;
  const overflow = toMilestone && missing > 0 && Number(amount) > missing ? Number(amount) - missing : 0;

  return (
    <View style={{ flex: 1 }}>
      {header}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 16, paddingBottom: 24, gap: 18 }}>
          {milestone ? (
            <MoneyHero
              label={`${milestone.MilestoneNo}. ${milestone.MilestoneName}`}
              value={money(missing)}
              note="Balance"
              parts={[
                { label: "Amount due", value: money(due), share: due },
                { label: "Adjusted", value: money(paid), share: paid, tone: MONEY_TONE.received },
                { label: "Balance", value: money(missing), share: missing, tone: MONEY_TONE.left },
              ]}
            />
          ) : (
            <MoneyHero
              label="Still to collect"
              value={money(payQ.data?.money?.toCollect)}
              note={b?.BookingNo}
              parts={[
                { label: "On account", value: money(b?.OnAccountAvailable), share: Number(b?.OnAccountAvailable) || 0, tone: MONEY_TONE.held },
                { label: "To collect", value: money(payQ.data?.money?.toCollect), share: Number(payQ.data?.money?.toCollect) || 0, tone: MONEY_TONE.left },
              ]}
            />
          )}

          {overflow > 0 ? (
            <ActionBanner tone="amber" title={`${money(overflow)} goes to On Account`} sub="Exceeds this milestone's balance; the extra stays on account for the next milestone." />
          ) : null}

          <FlatSections.Provider value>
            <Section title="Money received">
              <NumberField label="Amount (₹)" required value={amount} onChangeText={setAmount} />
        <DateField label="Received date" required value={date} onChange={setDate} />
        <Chips label="Payment mode" options={PAY_MODES} value={mode} onChange={(m) => { setMode(m); if (!MODES_WITH_BANK.includes(m)) setBank(""); }} labelOf={(m) => m} />
        {mode && MODES_WITH_BANK.includes(mode) ? <TextField label="Customer's bank" value={bank} onChangeText={setBank} placeholder="Bank of customer" /> : null}
        <TextField label="Transaction ref" value={ref} onChangeText={setRef} placeholder="UTR / cheque / reference no." autoCapitalize="characters" />
        <RemarksField label="Notes" value={notes} onChangeText={setNotes} placeholder="Optional note for Finance…" />
              <Text style={{ fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: br.textSecondary, marginTop: 4 }}>
                {toMilestone
                  ? "Goes to Finance's Received Payment queue, then to the Directors. Counts as paid once approved. Accounts assigns the deposit bank."
                  : "Goes to Finance's Received Payment queue, then to the Directors. Once approved it is held as credit for the next due milestone."}
              </Text>
            </Section>
          </FlatSections.Provider>

          {error ? (
            <View style={{ borderRadius: 14, backgroundColor: br.dangerSoft, padding: 12 }}>
              <Text style={{ color: br.danger, fontSize: 13, fontFamily: fonts.body.medium }}>{error}</Text>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
      <View style={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: insets.bottom + 12, borderTopWidth: 1, borderTopColor: br.border, backgroundColor: br.chrome }}>
        <Button label="Submit for approval" onPress={submit} busy={busy} />
      </View>
    </View>
  );
}

// ── New service ticket ───────────────────────────────────────────────────────
export function NewTicketScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmTicketNew">>();
  const { canDoAction } = useAuth();
  const allowed = canDoAction("crm-service-tickets", "create");
  const staffQ = useQuery({ queryKey: ["sa-users"], queryFn: getAssignableStaff, staleTime: 5 * 60_000, enabled: allowed });

  const [category, setCategory] = useState<TicketCategory>("ServiceRequest");
  const [priority, setPriority] = useState<TicketPriority>("Normal");
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [assignee, setAssignee] = useState<{ Id: number; Name: string } | null>(null);
  const [picker, setPicker] = useState(false);
  const [bookingId, setBookingId] = useState(params?.bookingId ? String(params.bookingId) : ""), [bookingPicker, setBookingPicker] = useState(false);
  const bookingsQ = useQuery({ queryKey: ["crm-ticket-bookings"], enabled: allowed && !params?.bookingId, queryFn: () => crmGet<Row[]>("/api/crm/service-tickets/bookings").then((d) => (Array.isArray(d) ? d : [])) });
  const bookingLabel = (x: Row) => `${x.BookingNo} — ${x.ApplicantName} (${x.UnitNo})`;
  const chosen = bookingsQ.data?.find((x) => String(x.Id) === bookingId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    if (!bookingId || !subject.trim()) return setError("Booking and Subject are required");
    setBusy(true);
    try {
      await createServiceTicket({ BookingId: Number(bookingId), Category: category, Priority: priority, Subject: subject.trim(), Description: description.trim() || undefined, AssignedTo: assignee?.Id });
      ["crm", "crm-booking-tickets", "maint-service-requests"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast.success("Service ticket raised");
      nav.goBack();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!allowed) return <View style={{ flex: 1, padding: 16 }}><Empty text="You don't have the right to raise service tickets." /></View>;

  return (
    <FormScaffold tone={CRM} toneInk="#fff" onSubmit={submit} submitLabel="Raise ticket" onCancel={() => nav.goBack()} submitting={busy}>
      {params?.bookingId ? <Section title="Booking"><Kv label="Booking" value={params.title} strong /></Section> : null}
      <FormSection title="Raise Service Ticket">
        {params?.bookingId ? null : <PickerRow label="Booking" required value={chosen ? bookingLabel(chosen) : ""} placeholder={bookingsQ.isLoading ? "Loading…" : "Select booking"} onPress={() => setBookingPicker(true)} />}
        <Chips label="Category" options={TICKET_CATEGORIES} value={category} onChange={setCategory} />
        <Chips label="Priority" options={TICKET_PRIORITIES} value={priority} onChange={setPriority} labelOf={(p) => p} />
        <TextField label="Subject" required value={subject} onChangeText={setSubject} />
        <RemarksField label="Description" value={description} onChangeText={setDescription} />
        <PickerRow label="Assign to" value={assignee?.Name ?? ""} placeholder="— Unassigned —" onPress={() => setPicker(true)} />
      </FormSection>
      {error ? <Text style={{ color: colors.destructive, fontSize: 12.5, fontFamily: fonts.body.medium, marginBottom: 12 }}>{error}</Text> : null}
      <OptionPickerModal visible={picker} title="Assign to" searchable clearable loading={staffQ.isLoading}
        options={(staffQ.data ?? []).map((u) => ({ key: String(u.Id), label: u.Name }))}
        selectedKey={assignee ? String(assignee.Id) : null}
        onSelect={(k) => { setAssignee(k ? (staffQ.data ?? []).find((u) => String(u.Id) === k) ?? null : null); setPicker(false); }}
        onClose={() => setPicker(false)} />
      <OptionPickerModal visible={bookingPicker} title="Booking" searchable loading={bookingsQ.isLoading} options={(bookingsQ.data ?? []).map((x) => ({ key: String(x.Id), label: bookingLabel(x) }))}
        selectedKey={bookingId} onSelect={(k) => { setBookingId(k ?? ""); setBookingPicker(false); }} onClose={() => setBookingPicker(false)} />
    </FormScaffold>
  );
}

// ── Customer: new / edit ─────────────────────────────────────────────────────
// The web's New customer and open-customer forms (src/pages/crm/customers): the same fields in the same order,
// POST /api/crm/customers or PUT /:id. The server checks every field (mobile, PAN, GSTIN, Aadhaar, email, pincode,
// duplicates) and its message is shown as it is.
const CUSTOMER_FIELDS: { key: string; label: string; required?: boolean; keyboard?: "numeric" | "email-address"; caps?: "characters" | "none" | "words" }[] = [
  { key: "CustomerName", label: "Customer name", required: true, caps: "words" },
  { key: "Mobile", label: "Mobile", keyboard: "numeric" },
  { key: "AltMobile", label: "Alternate mobile", keyboard: "numeric" },
  { key: "Email", label: "Email", keyboard: "email-address", caps: "none" },
  { key: "PanNo", label: "PAN", caps: "characters" },
  { key: "GstNo", label: "GSTIN (if GST-registered)", caps: "characters" },
  { key: "AadhaarNo", label: "Aadhaar number", keyboard: "numeric" },
  { key: "Occupation", label: "Occupation" },
  { key: "AnnualIncome", label: "Annual income", keyboard: "numeric" },
];
const ADDRESS_PARTS = ["Address", "City", "State", "Pincode"] as const;

export function CustomerFormScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmCustomerForm">>();
  const editId = params?.customerId;
  const { canDoAction } = useAuth();
  const allowed = canDoAction("crm-customers", editId ? "edit" : "create");
  const existing = useQuery({ queryKey: ["crm-customer", editId], enabled: allowed && !!editId,
    queryFn: () => crmGet<Row>(`/api/crm/customers/${editId}`) });
  // From a lead (CRM Leads → Create customer): its name and contacts, and the link the server checks.
  const lead = editId ? undefined : params?.lead;
  const [form, setForm] = useState<Row>(() => ({
    IsCurrentSameAsPermanent: true, InvoiceMode: "NonInvoice",
    ...(lead ? { LeadId: lead.Id, CustomerName: lead.CustomerName ?? "", Mobile: lead.Mobile ?? "", AltMobile: lead.AltMobile ?? "", Email: lead.Email ?? "" } : {}),
  }));
  const loaded = useRef(false);
  useEffect(() => {
    if (existing.data && !loaded.current) {
      loaded.current = true;
      const d = existing.data;
      setForm({ ...d, DateOfBirth: d.DateOfBirth ? String(d.DateOfBirth).slice(0, 10) : "", IsCurrentSameAsPermanent: d.IsCurrentSameAsPermanent !== false });
    }
  }, [existing.data]);
  const set = (k: string, v: unknown) => setForm((f) => ({ ...f, [k]: v }));
  const str = (k: string) => (form[k] == null ? "" : String(form[k]));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    if (!str("CustomerName").trim()) return setError("Enter the customer's name.");
    setBusy(true);
    try {
      const body = { ...form, DateOfBirth: str("DateOfBirth") || null, LeadId: form.LeadId || null };
      const r = editId ? await crmSend(`/api/crm/customers/${editId}`, "PUT", body) : await crmSend("/api/crm/customers", "POST", body);
      ["crm", "crm-customer", "crm-customer-360"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast.success(editId ? "Customer updated" : `Customer ${r?.CustomerNo ?? ""} created`);
      nav.goBack();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  if (!allowed) return <View style={{ flex: 1, padding: 16 }}><Empty text={`You don't have the right to ${editId ? "edit" : "add"} customers.`} /></View>;
  if (editId && existing.isLoading) return <View style={{ flex: 1, justifyContent: "center" }}><ActivityIndicator color={colors.mutedForeground} /></View>;

  const address = (prefix: "Permanent" | "Current") => ADDRESS_PARTS.map((part) => (
    <TextField key={prefix + part} label={part === "Address" ? (prefix === "Permanent" ? "Permanent address" : "Current address") : part}
      value={str(prefix + part)} onChangeText={(v) => set(prefix + part, v)} multiline={part === "Address"}
      keyboardType={part === "Pincode" ? "numeric" : "default"} />
  ));

  return (
    <FormScaffold tone={CRM} toneInk="#fff" onSubmit={submit} submitLabel={editId ? "Save" : "Add customer"} onCancel={() => nav.goBack()} submitting={busy}>
      <FormSection title="Person">
        {lead ? <Kv label="From lead" value={[lead.LeadUid, lead.CustomerName].filter(Boolean).join(" · ")} /> : null}
        {CUSTOMER_FIELDS.map((f) => (
          <TextField key={f.key} label={f.label} required={f.required} value={str(f.key)} onChangeText={(v) => set(f.key, v)}
            keyboardType={f.keyboard ?? "default"} autoCapitalize={f.caps ?? "sentences"} />
        ))}
        <DateField label="Date of birth" value={str("DateOfBirth")} onChange={(v: string) => set("DateOfBirth", v)} />
      </FormSection>
      <FormSection title="Address">
        {address("Permanent")}
        <Chips label="Current address is the same" options={["Yes", "No"] as const} value={form.IsCurrentSameAsPermanent ? "Yes" : "No"}
          onChange={(v) => set("IsCurrentSameAsPermanent", v === "Yes")} labelOf={(v) => v} />
        {form.IsCurrentSameAsPermanent ? null : address("Current")}
      </FormSection>
      <FormSection title="Billing">
        <Chips label="Non-invoice customers never get an invoice, here or in Accounts' Sale Invoice" options={["NonInvoice", "Invoice"] as const}
          value={form.InvoiceMode === "Invoice" ? "Invoice" : "NonInvoice"} onChange={(v) => set("InvoiceMode", v)}
          labelOf={(v) => (v === "NonInvoice" ? "Non-invoice" : "Invoice")} />
      </FormSection>
      <FormSection title="Notes">
        <RemarksField label="Notes" value={str("Notes")} onChangeText={(v) => set("Notes", v)} />
      </FormSection>
      {error ? <Text style={{ color: colors.destructive, fontSize: 12.5, fontFamily: fonts.body.medium, marginBottom: 12 }}>{error}</Text> : null}
    </FormScaffold>
  );
}

// ── Bank and KYC (one approved booking) ─────────────────────────────────────
// The web's Customer Bank Details dialog (src/pages/CRM/CrmCustomerBankDetails.tsx BankDetailDialog), the same in every
// part: opens read-only; Edit (the page's edit right, and the booking's assigned salesperson or an approver for
// crm-bank-details-edit in Approval Setup) unlocks it; Cancel puts back what is on file and locks again; Save sends the
// form to PUT /api/crm/customer-bank-details/booking/:id, locks again and says what happens next. The KYC bar, the
// welcome call / agreement line and the "no loan on file" note are the web's.
const BANK_EMPTY = {
  BankName: "", BranchName: "", AccountNo: "", IfscCode: "", AccountHolderName: "",
  PanNo: "", AadhaarNo: "", Occupation: "", AnnualIncome: "", Notes: "",
  FinancingType: "",
};
type BankForm = typeof BANK_EMPTY;
const BANK_REQUIRED: (keyof BankForm)[] = ["BankName", "AccountNo", "IfscCode", "AccountHolderName", "PanNo", "AadhaarNo", "Occupation", "FinancingType"];
const BANK_UPPER: (keyof BankForm)[] = ["PanNo", "IfscCode"];
function bankErrors(form: BankForm) {
  const e: Partial<Record<keyof BankForm, string>> = {};
  if (form.IfscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(form.IfscCode.toUpperCase())) e.IfscCode = "IFSC looks like HDFC0001234.";
  if (form.PanNo && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(form.PanNo.toUpperCase())) e.PanNo = "PAN looks like ABCDE1234F.";
  if (form.AadhaarNo && !/^\d{12}$/.test(form.AadhaarNo.replace(/\s+/g, ""))) e.AadhaarNo = "Aadhaar is exactly 12 digits.";
  if (form.AccountNo && !/^\d{6,20}$/.test(form.AccountNo)) e.AccountNo = "Account number is 6 to 20 digits.";
  return e;
}
const toBankForm = (d: Row | null | undefined): BankForm => (d ? {
  BankName: d.BankName || "", BranchName: d.BranchName || "", AccountNo: d.AccountNo || "",
  IfscCode: d.IfscCode || "", AccountHolderName: d.AccountHolderName || "",
  PanNo: d.PanNo || "", AadhaarNo: d.AadhaarNo || "",
  Occupation: d.Occupation || "", AnnualIncome: d.AnnualIncome != null ? String(d.AnnualIncome) : "",
  Notes: d.Notes || "", FinancingType: d.FinancingType || "",
} : { ...BANK_EMPTY });
const orNull = (url: string) => crmGet<Row>(url).catch(() => null);

export function BankDetailsScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmBankDetails">>();
  const { bookingId, row } = params;
  const { currentUser, canDoAction } = useAuth();
  const [form, setForm] = useState<BankForm>({ ...BANK_EMPTY });
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);

  const approverQ = useQuery({ queryKey: ["can-act", "crm-bank-details-edit"], staleTime: 5 * 60_000,
    queryFn: () => crmGet<{ canAct: boolean }>("/api/approval-workflows/can-act?module=crm-bank-details-edit").then((d) => !!d.canAct).catch(() => false) });
  const isAssigned = row.AssignedTo != null && currentUser?.id != null && Number(currentUser.id) === Number(row.AssignedTo);
  const hasRight = canDoAction("crm-customer-bank-details", "edit");
  const canEdit = hasRight && (!!approverQ.data || isAssigned);
  const [uiLocked, setUiLocked] = useState(true);
  const locked = !canEdit || uiLocked;

  const savedQ = useQuery({ queryKey: ["crm-bank-detail", bookingId], queryFn: () => orNull(`/api/crm/customer-bank-details/booking/${bookingId}`) });
  useEffect(() => { if (uiLocked) setForm(toBankForm(savedQ.data)); }, [savedQ.data, uiLocked]);
  const checklistQ = useQuery({ queryKey: ["crm-welcome-checklist", bookingId], queryFn: () => orNull(`/api/crm/welcome-calls/${bookingId}/checklist`) });
  const loanQ = useQuery({ queryKey: ["crm-loan-detail", bookingId], enabled: form.FinancingType === "LoanFinanced",
    queryFn: () => orNull(`/api/crm/bookings/${bookingId}/loan`) });

  const errors = bankErrors(form);
  const hasErrors = Object.keys(errors).length > 0;
  const filled = BANK_REQUIRED.filter((k) => String(form[k]).trim()).length;
  const pct = Math.round((filled / BANK_REQUIRED.length) * 100);
  const isComplete = filled === BANK_REQUIRED.length && !hasErrors;
  const checklist = checklistQ.data;
  const welcomed = !!checklist?.welcomeCall?.done;

  const save = async () => {
    if (locked) return;
    setTouched(true);
    if (hasErrors) { toast.error("Fix the marked fields first."); return; }
    setSaving(true);
    try {
      await crmSend(`/api/crm/customer-bank-details/booking/${bookingId}`, "PUT", { ...form, AadhaarNo: form.AadhaarNo.replace(/\s+/g, "") });
      toast.success(isComplete ? (welcomed ? "KYC complete; agreement prep will go ahead" : "KYC complete; waiting on the welcome call") : "Bank details saved");
      ["crm-bank-detail", "crm-welcome-checklist"].forEach((k) => qc.invalidateQueries({ queryKey: [k, bookingId] }));
      qc.invalidateQueries({ queryKey: ["crm", "customer-bank-details"] });
      setUiLocked(true);
    } catch (e) { toast.error((e as Error).message || "Couldn't save the bank details."); }
    finally { setSaving(false); }
  };

  const field = (key: keyof BankForm, label: string, numeric = false) => (
    <TextField key={key} label={label} value={form[key]} disabled={locked}
      onChangeText={(v) => setForm((f) => ({ ...f, [key]: BANK_UPPER.includes(key) ? v.toUpperCase() : v }))} onBlur={() => setTouched(true)}
      keyboardType={numeric ? "decimal-pad" : "default"} autoCapitalize={BANK_UPPER.includes(key) ? "characters" : "words"}
      error={touched ? errors[key] ?? null : null} />
  );
  const mark = (text: string, done: boolean) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: done ? "#10b981" : "#f59e0b" }} />
      <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{text}</Text>
    </View>
  );

  const body = (
    <>
      <Section title={locked ? "Bank and KYC" : "Editing bank and KYC"}>
        <Kv label="Customer" value={row.ApplicantName} strong />
        <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, paddingBottom: 6 }}>
          {[row.BookingNo, row.Mobile, row.ProjectName, row.UnitNo && `Unit ${row.UnitNo}`].filter(Boolean).join(" · ")}
        </Text>
        {canEdit && uiLocked ? (
          <View style={{ flexDirection: "row", marginTop: 4 }}><ActionKey label="Edit" onPress={() => setUiLocked(false)} /></View>
        ) : null}
      </Section>

      {locked ? (
        <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginBottom: 12, paddingHorizontal: 4 }}>
          {canEdit ? "Read-only. Edit unlocks it; saving locks it again."
            : !hasRight ? "Read-only: you don't have the edit right on this page."
            : "Read-only: only the booking's assigned salesperson or an admin can change these details."}
        </Text>
      ) : null}

      <Section title={isComplete ? "KYC complete" : `KYC ${pct}%`}>
        <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{filled} of {BANK_REQUIRED.length} captured · none needed to save</Text>
        <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: "hidden", marginVertical: 10 }}>
          <View style={{ height: "100%", width: `${pct}%`, backgroundColor: isComplete ? "#10b981" : CRM }} />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14, alignItems: "center" }}>
          {mark("Welcome call", welcomed)}
          {mark("Bank and KYC", isComplete)}
        </View>
        {checklist?.agreement ? (
          <LinkRow title={`Agreement: ${checklist.agreement.Status}`} onPress={() => nav.navigate("CrmAgreement", { bookingId, title: row.BookingNo })} />
        ) : isComplete && !welcomed ? (
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 8 }}>The welcome call starts agreement prep.</Text>
        ) : null}
      </Section>

      {savedQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} style={{ paddingVertical: 24 }} /> : (
        <>
          <FormSection title="Bank">
            {field("BankName", "Bank")}
            {field("BranchName", "Branch")}
            {field("AccountNo", "Account number", true)}
            {field("IfscCode", "IFSC")}
            {field("AccountHolderName", "Account holder")}
          </FormSection>
          <FormSection title="Identity">
            {field("PanNo", "PAN")}
            {field("AadhaarNo", "Aadhaar number", true)}
          </FormSection>
          <FormSection title="Occupation and income">
            {field("Occupation", "Occupation")}
            {field("AnnualIncome", "Annual income (₹)", true)}
          </FormSection>
          <FormSection title="Financing">
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginBottom: 8 }}>How is this purchase paid for?</Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              {(["SelfFunded", "LoanFinanced"] as const).map((opt) => {
                const on = form.FinancingType === opt;
                return (
                  <Pressable key={opt} disabled={locked} onPress={() => setForm((f) => ({ ...f, FinancingType: opt }))}
                    style={{ flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: on ? CRM : colors.border,
                      backgroundColor: on ? CRM : "transparent", opacity: locked ? 0.7 : 1 }}>
                    <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: on ? "#fff" : colors.foreground }}>{opt === "SelfFunded" ? "Self-funded" : "Loan-financed"}</Text>
                  </Pressable>
                );
              })}
            </View>
            {form.FinancingType === "LoanFinanced" && !loanQ.data?.HasLoanRecord ? (
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 10 }}>
                No loan on file yet: capture it on Home Loan Tracking once the bank and sanction are known.
              </Text>
            ) : null}
          </FormSection>
          {!locked && hasErrors ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: colors.destructive }}>Fix the marked fields before saving.</Text> : null}
        </>
      )}
    </>
  );

  if (locked) {
    return (
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
        {body}
      </ScrollView>
    );
  }
  return (
    <FormScaffold tone={CRM} toneInk="#fff" onSubmit={save} submitLabel={saving ? "Saving…" : "Save"} submitting={saving}
      onCancel={() => { setTouched(false); setUiLocked(true); }}>
      {body}
    </FormScaffold>
  );
}

// ── Customers: import the converted leads ───────────────────────────────────
// The web's Import Customers (src/pages/CRM/CrmCustomerImportDialog.tsx) with its "Converted Leads Pool" source: the
// leads (GET /api/sa/leads?status=Converted) as rows — name, mobile, alternate mobile, email, remarks as notes, the
// default invoice mode; Check (POST /api/crm/customers/import/preview) with its counts and per-row result; rows to
// exclude; what to do with matched customers; Import (POST /import/apply) and its result. Spreadsheet upload and
// column matching stay on the web.
type ImportPreviewRow = { rowNo: number; status: "new" | "existing" | "duplicate" | "error"; data: Row; errors?: string[]; warnings?: string[]; match?: { customerNo: string; name: string; by: string[] } };
export function CustomerImportScreen() {
  const qc = useQueryClient();
  const nav = useNavigation<Nav>();
  const [step, setStep] = useState<1 | 3 | 4>(1);
  const [invoiceMode, setInvoiceMode] = useState<"NonInvoice" | "Invoice">("NonInvoice");
  const [rows, setRows] = useState<{ rowNo: number; cells: Row }[]>([]);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ rows: ImportPreviewRow[]; summary: Row } | null>(null);
  const [filter, setFilter] = useState<"all" | "new" | "existing" | "duplicate" | "error" | "warnings">("all");
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [existingMode, setExistingMode] = useState<"skip" | "fill" | "update">("skip");
  const [applied, setApplied] = useState<Row | null>(null);

  const loadLeads = async () => {
    setBusy(true);
    try {
      const leads = await crmGet<Row[]>("/api/sa/leads?status=Converted");
      if (!leads.length) { toast.error("No converted leads found in Sales Automation pool."); return; }
      setRows(leads.map((l, i) => ({ rowNo: i + 2, cells: { CustomerName: l.CustomerName || "", Mobile: l.Mobile || "", AltMobile: l.AltMobile || "", Email: l.Email || "", Notes: l.CustomerRemarks || "", InvoiceMode: invoiceMode } })));
      toast.success(`Loaded ${leads.length} converted leads into the import staging grid.`);
    } catch (e) { toast.error((e as Error).message || "Couldn't load leads pool."); }
    finally { setBusy(false); }
  };
  const check = async () => {
    const payload = rows.map((r) => ({ ...r, cells: { ...r.cells, InvoiceMode: invoiceMode } as Row })).filter((r) => String(r.cells.CustomerName || "").trim());
    if (!payload.length) { toast.error("No valid customer data rows found."); return; }
    setBusy(true);
    try {
      const d = await crmSend<{ rows: ImportPreviewRow[]; summary: Row }>("/api/crm/customers/import/preview", "POST", { rows: payload });
      setPreview(d); setExcluded(new Set()); setStep(3);
    } catch (e) { toast.error((e as Error).message || "Couldn't inspect records."); }
    finally { setBusy(false); }
  };
  const apply = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      const d = await crmSend<Row>("/api/crm/customers/import/apply", "POST", {
        rows: preview.rows.map((r) => ({ rowNo: r.rowNo, cells: r.data })), existing: existingMode, fileName: "SaLeads_Pool",
        sourceTag: "Converted Leads Pool Migration", excludedRowNos: Array.from(excluded),
      });
      setApplied(d); setStep(4);
      toast.success(`Import complete: ${d.summary.created || 0} created, ${d.summary.updated || 0} updated, ${d.summary.skipped || 0} skipped.`);
      qc.invalidateQueries({ queryKey: ["crm"] });
    } catch (e) { toast.error((e as Error).message || "Couldn't execute customer import."); }
    finally { setBusy(false); }
  };

  const stat = (label: string, value: number, key?: typeof filter) => (
    <Pressable key={label} onPress={key ? () => setFilter(key) : undefined} style={{ flexGrow: 1, flexBasis: "30%", padding: 10, borderRadius: 12, borderWidth: 1,
      borderColor: key && filter === key ? CRM : colors.border, backgroundColor: colors.card }}>
      <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>{label}</Text>
      <Text style={{ fontSize: 18, fontFamily: fonts.heading.bold, color: colors.foreground }}>{value ?? 0}</Text>
    </Pressable>
  );
  const shown = (preview?.rows ?? []).filter((r) => filter === "all" || (filter === "warnings" ? (r.warnings?.length ?? 0) > 0 : r.status === filter));
  const willCreate = (preview?.rows ?? []).filter((r) => !excluded.has(r.rowNo) && r.status === "new").length;
  const willTouch = existingMode !== "skip" ? (preview?.rows ?? []).filter((r) => !excluded.has(r.rowNo) && r.status === "existing").length : 0;
  const MODES = [
    { k: "skip" as const, t: "1. Leave existing customers as they are", s: "Matched customers are not touched; only brand-new customers will be created." },
    { k: "fill" as const, t: "2. Fill in their blank details only", s: "Only fills fields that are currently empty on their profile. Existing data stays safe." },
    { k: "update" as const, t: "3. Update their details from the file", s: "Replaces contact, address and profile details with the file's values. Name, mobile, PAN, Aadhaar and email of a customer who already has an application are never changed here — use the customer's own edit for those." },
  ];

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 12 }}>
      <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>{step === 1 ? "1. Choose source" : step === 3 ? "3. Check & confirm" : "4. Result"}</Text>
      {step === 1 ? (
        <>
          <Section title="Converted Leads Pool">
            <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 10 }}>Loads every lead marked Converted in Sales Automation. Spreadsheet files and links are imported on the web.</Text>
            <Chips label="Default invoice mode" options={["NonInvoice", "Invoice"] as const} value={invoiceMode} onChange={setInvoiceMode} labelOf={(v) => (v === "NonInvoice" ? "Non-invoice" : "Invoice")} />
            <ActionKey outline label={busy && !rows.length ? "Loading…" : rows.length ? `Reload leads (${rows.length})` : "Load converted leads"} onPress={() => { if (!busy) void loadLeads(); }} />
          </Section>
          {rows.length ? (
            <Section title={`${rows.length} rows ready`}>
              {rows.slice(0, 5).map((r) => <Kv key={r.rowNo} label={`#${r.rowNo}`} value={joinDot(r.cells.CustomerName, r.cells.Mobile)} />)}
              {rows.length > 5 ? <Text style={{ fontSize: 12, color: colors.mutedForeground }}>and {rows.length - 5} more</Text> : null}
              <View style={{ marginTop: 10 }}><ActionKey label={busy ? "Checking…" : "Check records"} onPress={() => { if (!busy) void check(); }} /></View>
            </Section>
          ) : null}
        </>
      ) : step === 3 && preview ? (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {stat("Total Rows", preview.summary.total, "all")}
            {stat("New Customers", preview.summary.new, "new")}
            {stat("Existing Matches", preview.summary.existing, "existing")}
            {stat("File Duplicates", preview.summary.duplicate, "duplicate")}
            {stat("Errors", preview.summary.error, "error")}
            {stat("Warnings", preview.summary.warnings, "warnings")}
          </View>
          {MODES.map((m) => (
            <Pressable key={m.k} onPress={() => setExistingMode(m.k)} style={{ padding: 12, borderRadius: 12, borderWidth: 1, borderColor: existingMode === m.k ? CRM : colors.border, backgroundColor: existingMode === m.k ? `${CRM}14` : colors.card }}>
              <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: existingMode === m.k ? CRM : colors.foreground }}>{m.t}</Text>
              <Text style={{ fontSize: 11.5, color: colors.mutedForeground, marginTop: 2 }}>{m.s}</Text>
            </Pressable>
          ))}
          <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>
            {willCreate} new customer{willCreate === 1 ? "" : "s"} to create{willTouch ? ` · ${willTouch} existing to ${existingMode === "fill" ? "fill in" : "update"}` : ""} · errors and repeats are not saved ({excluded.size} excluded by you)
          </Text>
          <View style={{ flexDirection: "row", gap: 8 }}><ActionKey outline label="Include All" onPress={() => setExcluded(new Set())} /></View>
          {shown.map((r) => {
            const out = excluded.has(r.rowNo);
            return (
              <View key={r.rowNo} style={{ padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, opacity: out ? 0.5 : 1, gap: 4 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Text style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.body.medium, color: colors.foreground }}>#{r.rowNo} {r.data.CustomerName}</Text>
                  <Pill label={r.status === "new" ? "New" : r.status === "existing" ? "Existing" : r.status === "duplicate" ? "Duplicate" : "Error"} />
                </View>
                <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{joinDot(r.data.Mobile, r.data.Email, r.data.PanNo)}</Text>
                {r.match ? <Text style={{ fontSize: 12, color: colors.mutedForeground }}>Matched {r.match.customerNo} ({r.match.name}) via {r.match.by.join(", ")}</Text> : null}
                {(r.errors ?? []).map((e, i) => <Text key={`e${i}`} style={{ fontSize: 12, color: colors.destructive }}>{e}</Text>)}
                {(r.warnings ?? []).map((w, i) => <Text key={`w${i}`} style={{ fontSize: 12, color: "#f59e0b" }}>{w}</Text>)}
                {r.status !== "error" ? (
                  <Pressable onPress={() => setExcluded((s) => { const n = new Set(s); if (n.has(r.rowNo)) n.delete(r.rowNo); else n.add(r.rowNo); return n; })}>
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: CRM }}>{out ? "Include" : "Exclude"}</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
          <View style={{ flexDirection: "row", gap: 8 }}>
            <ActionKey outline label="Back" onPress={() => setStep(1)} />
            <ActionKey label={busy ? "Importing…" : "Import"} onPress={() => { if (!busy && (willCreate || willTouch)) void apply(); }} />
          </View>
        </>
      ) : step === 4 && applied ? (
        <>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {stat("Customers Created", applied.summary.created)}
            {stat("Customers Updated", applied.summary.updated)}
            {stat("Skipped", applied.summary.skipped)}
            {stat("Failed", applied.summary.failed)}
          </View>
          <ActionKey label="Done" onPress={() => nav.goBack()} />
        </>
      ) : null}
    </ScrollView>
  );
}

// ── AFS: Query Payment record, and starting a tracker / registry ────────────
// The web's AFS Query Payment detail (src/pages/CRM/CrmAfsQueryPayment.tsx): the fees (editable while Pending,
// PUT /:id), step 1 Send to Customer (files as base64, POST /:id/info, after "Send N files to customer?"), step 2
// Confirm Payment Received (amount, remarks, optional proof; POST /:id/confirm), the attachments; and its two Start
// dialogs (Start Registration Fee Tracker / Start AFS Registry — POST with the booking).
const AFS_FILE_MAX = 4 * 1024 * 1024;
export const AFS_TOTAL_MAX = 6 * 1024 * 1024;
export type StagedFile = { name: string; type: string; size: number; base64: string };
export async function stageFiles(multiple: boolean): Promise<StagedFile[]> {
  const pick = await DocumentPicker.getDocumentAsync({ multiple, copyToCacheDirectory: true });
  if (pick.canceled || !pick.assets?.length) return [];
  const out: StagedFile[] = [];
  for (const a of pick.assets) {
    const size = a.size ?? a.file?.size ?? 0;
    if (size > AFS_FILE_MAX) { toast.error(`${a.name} is too large (max ${(AFS_FILE_MAX / 1024 / 1024).toFixed(0)}MB per file)`); return []; }
    let base64: string;
    if (a.file) {
      base64 = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(",")[1] ?? ""); r.onerror = rej; r.readAsDataURL(a.file!); });
    } else {
      base64 = await new File(a.uri).base64();
    }
    out.push({ name: a.name, type: a.mimeType || "application/octet-stream", size, base64 });
  }
  return out;
}

export function AfsQueryPaymentScreen() {
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmAfsQueryPayment">>();
  const id = params.id;
  const { canDoAction } = useAuth();
  const canEdit = canDoAction("crm-afs-query-payment", "edit");
  const q = useQuery({ queryKey: ["crm-afs-qp", id], queryFn: () => crmGet<Row>(`/api/crm/afs-query-payment/${id}`) });
  const dt = q.data;
  const [step, setStep] = useState<1 | 2>(1);
  const [editing, setEditing] = useState(false);
  const [amt, setAmt] = useState({ stamp: "", fee: "", remarks: "" });
  const [files, setFiles] = useState<StagedFile[]>([]);
  const [askSend, setAskSend] = useState(false);
  const [confirmAmount, setConfirmAmount] = useState("");
  const [confirmRemarks, setConfirmRemarks] = useState("");
  const [proof, setProof] = useState<StagedFile | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (dt) setStep(dt.Status === "Pending" ? 1 : 2); }, [dt?.Status]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { void q.refetch(); qc.invalidateQueries({ queryKey: ["crm"] }); };
  const run = async (fn: () => Promise<unknown>, done: string, after?: () => void) => {
    setBusy(true);
    try { await fn(); toast.success(done); after?.(); refresh(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  if (q.isLoading || !dt) return <View style={{ flex: 1, justifyContent: "center" }}>{q.error ? <Empty text={(q.error as Error).message} /> : <ActivityIndicator color={colors.mutedForeground} />}</View>;
  const attachments: Row[] = dt.attachments || [];
  const info = attachments.filter((a) => a.DocType === "Info");
  const attachRow = (a: Row) => (
    <LinkRow key={a.AttachmentId} icon={FileText} title={a.FileName} sub={joinDot(a.FileSize ? `${Math.round(a.FileSize / 1024)} KB` : "", a.UploadedAt ? String(a.UploadedAt).slice(0, 10) : "")}
      onPress={() => openDocument(`/api/crm/afs-query-payment/attachment/${a.AttachmentId}`, a.FileName).catch((e: Error) => toast.error(e.message))} />
  );
  const addFiles = async () => {
    const staged = await stageFiles(true);
    if (!staged.length) return;
    const total = [...files, ...staged].reduce((s, f) => s + f.size, 0);
    if (total > AFS_TOTAL_MAX) { toast.error(`Total attached files can't exceed ${(AFS_TOTAL_MAX / 1024 / 1024).toFixed(0)}MB — send in a separate batch`); return; }
    setFiles((p) => [...p, ...staged]);
  };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
      <Section title={dt.AfsQPNo} right={<Pill label={dt.Status === "InfoSent" ? "Info Sent" : dt.Status} />}>
        <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 6 }}>{dt.ApplicantName} · {dt.BookingNo}</Text>
        <Kv label="Stamp duty" value={dt.StampDuty != null ? money(dt.StampDuty) : "—"} />
        <Kv label="Registration fee" value={dt.RegistrationFee != null ? money(dt.RegistrationFee) : "—"} />
        {dt.RequiredAmount != null ? <Kv label="Total" value={money(dt.RequiredAmount)} strong /> : null}
        {dt.Remarks ? <Kv label="Remarks" value={dt.Remarks} /> : null}
        {canEdit && dt.Status === "Pending" && !editing ? (
          <View style={{ flexDirection: "row", marginTop: 6 }}><ActionKey outline label="Edit" onPress={() => { setAmt({ stamp: dt.StampDuty != null ? String(dt.StampDuty) : "", fee: dt.RegistrationFee != null ? String(dt.RegistrationFee) : "", remarks: dt.Remarks || "" }); setEditing(true); }} /></View>
        ) : null}
        {editing ? (
          <View style={{ marginTop: 10 }}>
            <NumberField label="Stamp Duty (₹)" value={amt.stamp} placeholder="Optional" onChangeText={(v) => setAmt({ ...amt, stamp: v })} />
            <NumberField label="Registration Fee (₹)" value={amt.fee} placeholder="Optional" onChangeText={(v) => setAmt({ ...amt, fee: v })} />
            <TextField label="Remarks" value={amt.remarks} placeholder="Optional" onChangeText={(v) => setAmt({ ...amt, remarks: v })} />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <ActionKey outline label="Cancel" onPress={() => setEditing(false)} />
              <ActionKey label={busy ? "Saving…" : "Save"} onPress={() => run(() => crmSend(`/api/crm/afs-query-payment/${id}`, "PUT", {
                StampDuty: amt.stamp !== "" ? amt.stamp : undefined, RegistrationFee: amt.fee !== "" ? amt.fee : undefined, Remarks: amt.remarks }), "Amounts updated", () => setEditing(false))} />
            </View>
          </View>
        ) : null}
      </Section>

      {dt.Status === "Confirmed" ? (
        <Section title="Government payment confirmed">
          <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>{joinDot(dt.ConfirmedAt ? String(dt.ConfirmedAt).slice(0, 10) : "", dt.ConfirmedAmount ? money(dt.ConfirmedAmount) : "")}</Text>
          {dt.Remarks ? <Text style={{ fontSize: 12.5, fontStyle: "italic", color: colors.mutedForeground }}>“{dt.Remarks}”</Text> : null}
          {attachments.length ? <><Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: colors.mutedForeground, marginTop: 10 }}>ATTACHMENTS</Text>{attachments.map(attachRow)}</> : null}
        </Section>
      ) : (
        <>
          <Chips label="Step" options={["1", "2"] as const} value={String(step) as "1" | "2"} labelOf={(v) => (v === "1" ? "1 · Send info" : "2 · Confirm payment")}
            onChange={(v) => setStep(v === "1" ? 1 : (dt.Status !== "Pending" ? 2 : 1))} />
          {step === 1 ? (
            <Section title="Send to Customer">
              {info.length ? <><Text style={{ fontSize: 12, color: colors.mutedForeground }}>Previously sent</Text>{info.map(attachRow)}</> : null}
              {files.length ? <Text style={{ fontSize: 12, color: colors.mutedForeground, marginTop: 8 }}>Ready to send ({files.length})</Text> : null}
              {files.map((f, i) => (
                <View key={`${f.name}-${i}`} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 6 }}>
                  <FileText size={14} color={colors.mutedForeground} />
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, color: colors.foreground }}>{f.name}</Text>
                  <Pressable onPress={() => setFiles((p) => p.filter((_, j) => j !== i))}><Text style={{ color: colors.destructive, fontSize: 13 }}>Remove</Text></Pressable>
                </View>
              ))}
              {canEdit ? (
                <View style={{ gap: 8, marginTop: 8 }}>
                  <ActionKey outline label="Choose Files" onPress={() => { void addFiles(); }} />
                  {askSend ? (
                    <View style={{ gap: 8 }}>
                      <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>Send {files.length} file{files.length !== 1 ? "s" : ""} to customer?</Text>
                      <View style={{ flexDirection: "row", gap: 8 }}>
                        <ActionKey outline label="Cancel" onPress={() => setAskSend(false)} />
                        <ActionKey label={busy ? "Sending…" : "Confirm"} onPress={() => run(() => crmSend(`/api/crm/afs-query-payment/${id}/info`, "POST", {
                          files: files.map((f) => ({ fileName: f.name, mimeType: f.type, base64: f.base64 })) }), "Sent to customer", () => { setFiles([]); setAskSend(false); })} />
                      </View>
                    </View>
                  ) : <ActionKey label="Send to Customer" onPress={() => { if (files.length) setAskSend(true); }} />}
                </View>
              ) : null}
            </Section>
          ) : (
            <Section title="Confirm payment">
              <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 10 }}>Once the customer has paid at the Sub-Registrar, confirm receipt here to advance the record.</Text>
              <NumberField label="Amount paid (optional)" value={confirmAmount} placeholder="e.g. 16500" onChangeText={setConfirmAmount} />
              <TextField label="Remarks" value={confirmRemarks} placeholder="Optional" onChangeText={setConfirmRemarks} />
              {proof ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 10 }}>
                  <FileText size={14} color={colors.mutedForeground} /><Text numberOfLines={1} style={{ flex: 1, fontSize: 13, color: colors.foreground }}>{proof.name}</Text>
                  <Pressable onPress={() => setProof(null)}><Text style={{ color: colors.destructive }}>Remove</Text></Pressable>
                </View>
              ) : <View style={{ marginBottom: 10 }}><ActionKey outline label="Attach proof (optional)" onPress={async () => { const s = await stageFiles(false); if (s[0]) setProof(s[0]); }} /></View>}
              {canEdit ? <ActionKey label={busy ? "Confirming…" : "Confirm Payment Received"} onPress={() => run(() => crmSend(`/api/crm/afs-query-payment/${id}/confirm`, "POST", {
                ConfirmedAmount: confirmAmount || undefined, Remarks: confirmRemarks || undefined,
                proof: proof ? { fileName: proof.name, mimeType: proof.type, base64: proof.base64 } : undefined,
              }), "Registration fees confirmed. Next: start the registry (both parties at the Sub-Registrar's office).", () => { setConfirmAmount(""); setConfirmRemarks(""); setProof(null); })} /> : null}
            </Section>
          )}
        </>
      )}
    </ScrollView>
  );
}

export function AfsStartScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmAfsStart">>();
  const qp = params.kind === "qp";
  const base = qp ? "/api/crm/afs-query-payment" : "/api/crm/afs-registry";
  const elig = useQuery({ queryKey: ["crm-afs-eligible", params.kind], queryFn: () => crmGet<Row[]>(`${base}/eligible-bookings`).then((d) => (Array.isArray(d) ? d : [])) });
  const list = elig.data ?? [];
  const [bookingId, setBookingId] = useState("");
  const [fees, setFees] = useState({ StampDuty: "", RegistrationFee: "" });
  const [locked, setLocked] = useState(false);
  const [pick, setPick] = useState(false);
  const [saving, setSaving] = useState(false);
  const bk = list.find((x) => String(x.Id) === bookingId);
  const start = async () => {
    if (!bookingId) { toast.error("Select the booking."); return; }
    setSaving(true);
    try {
      const d = await crmSend<Row>(base, "POST", qp ? { BookingId: parseInt(bookingId), StampDuty: fees.StampDuty || undefined, RegistrationFee: fees.RegistrationFee || undefined } : { BookingId: parseInt(bookingId) });
      toast.success(`${qp ? d.AfsQPNo : d.AfsRegNo} started`);
      qc.invalidateQueries({ queryKey: ["crm"] });
      nav.goBack();
    } catch (e) { toast.error((e as Error).message); }
    finally { setSaving(false); }
  };
  return (
    <FormScaffold tone={CRM} toneInk="#fff" submitting={saving} submitLabel={saving ? "Starting…" : qp ? "Start Tracker" : "Start"} disabled={!bookingId} onSubmit={start} onCancel={() => nav.goBack()}>
      <Text style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{qp ? "Start Registration Fee Tracker" : "Start AFS Registry"}</Text>
      <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 14 }}>
        {qp ? "Select a booking whose Agreement for Sale is Executed, then enter the government-calculated stamp duty and registration fees." : "Requires AFS Query Payment to be Confirmed for this booking first."}
      </Text>
      {elig.isLoading ? <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>Loading eligible bookings…</Text> : list.length === 0 ? (
        <Text style={{ fontSize: 12.5, color: colors.foreground }}>{qp ? "No eligible bookings — Agreement for Sale must be Executed first. Go to Documents → Agreements."
          : "No eligible bookings. To start an AFS Registry visit, the booking's AFS Query Payment must be Confirmed first."}</Text>
      ) : <PickerRow label="Booking" required value={bk ? `${bk.BookingNo} · ${bk.ApplicantName} (${qp ? bk.AgreementStatus : bk.UnitNo})` : ""} placeholder={qp ? "Select booking…" : "Select booking"} onPress={() => setPick(true)} />}
      {qp ? (
        <FormSection title="Government Fees">
          {locked ? <Text style={{ fontSize: 12, color: colors.foreground, marginBottom: 8 }}>Pre-filled from Agreement record — verify and edit if needed</Text> : null}
          <NumberField label="Stamp Duty (₹)" value={fees.StampDuty} placeholder="Optional" disabled={locked} onChangeText={(v) => setFees({ ...fees, StampDuty: v })} />
          <NumberField label="Registration Fee (₹)" value={fees.RegistrationFee} placeholder="Optional" disabled={locked} onChangeText={(v) => setFees({ ...fees, RegistrationFee: v })} />
          {locked ? <View style={{ flexDirection: "row" }}><ActionKey outline label="Edit" onPress={() => setLocked(false)} /></View>
            : fees.StampDuty !== "" || fees.RegistrationFee !== "" ? <View style={{ flexDirection: "row" }}><ActionKey outline label="Lock" onPress={() => setLocked(true)} /></View> : null}
        </FormSection>
      ) : null}
      <OptionPickerModal visible={pick} searchable title="Booking"
        options={list.map((x) => ({ key: String(x.Id), label: `${x.BookingNo} · ${x.ApplicantName}`, sublabel: qp ? x.AgreementStatus : x.UnitNo }))}
        selectedKey={bookingId}
        onSelect={(k) => {
          const b2 = list.find((x) => String(x.Id) === k);
          setBookingId(k ?? "");
          if (qp) {
            const stamp = b2?.AfsStampDuty != null ? String(b2.AfsStampDuty) : "";
            const fee = b2?.AfsRegistrationFee != null ? String(b2.AfsRegistrationFee) : "";
            setFees({ StampDuty: stamp, RegistrationFee: fee }); setLocked(stamp !== "" || fee !== "");
          }
          setPick(false);
        }}
        onClose={() => setPick(false)} />
    </FormScaffold>
  );
}

// ── OC / CC: one certificate, or a new one ──────────────────────────────────
// The web OC / CC page (src/pages/CRM/CrmOcCc.tsx): a certificate opens read-only (status, what it means for possession,
// its facts) with Edit and, while filed, Mark as Issued; File Application / Record Certificate records a new one — the
// web's OcccForm (project and scope when creating; status when editing; date of issue and number once issued), its
// checkForm, and its messages. POST /api/crm/oc-cc, PUT /api/crm/oc-cc/:id.
const OCCC_TYPES = ["OC", "CC", "OC+CC"];
const occcCheck = (f: Row, recording: boolean): string | null => {
  if (recording && !f.ProjectId) return "Select the project.";
  if (recording && f.Scope === "block" && !f.BlockId) return "Select the block.";
  if (f.Status === "Received" && !f.ReceivedDate) return "Enter the date of issue.";
  if (f.Status === "Received" && !String(f.CertificateNo || "").trim()) return "Enter the certificate number.";
  if (f.ApplicationDate && f.ReceivedDate && f.ReceivedDate < f.ApplicationDate) return "The date of issue cannot be before the application date.";
  return null;
};
export function OcCcCertificateScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmOcCcCert">>();
  const cert = params?.cert;
  const { canDoAction } = useAuth();
  const canEdit = canDoAction("crm-oc-cc", "edit");
  const formOf = (r: Row): Row => ({
    ProjectId: String(r.ProjectId), BlockId: r.BlockId != null ? String(r.BlockId) : "", Scope: r.BlockId != null ? "block" : "project",
    CertType: r.CertType, Status: r.Status, ApplicationDate: r.ApplicationDate ? String(r.ApplicationDate).slice(0, 10) : "",
    ReceivedDate: r.ReceivedDate ? String(r.ReceivedDate).slice(0, 10) : "", CertificateNo: r.CertificateNo || "", IssuedBy: r.IssuedBy || "", Remarks: r.Remarks || "",
  });
  const [mode, setMode] = useState<"view" | "edit" | "issue" | "create">(cert ? "view" : "create");
  const [form, setForm] = useState<Row>(cert ? formOf(cert) : { ProjectId: "", BlockId: "", Scope: "project", CertType: "OC", Status: params?.status ?? "Applied", ApplicationDate: "", ReceivedDate: "", CertificateNo: "", IssuedBy: "", Remarks: "" });
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState<null | "project" | "block" | "type" | "status">(null);
  const projects = useQuery({ queryKey: ["unit-master-projects"], staleTime: 5 * 60_000, enabled: mode === "create", queryFn: () => crmGet<Row[]>("/api/unit-master/projects").catch(() => []) }).data ?? [];
  const blocksQ = useQuery({ queryKey: ["oc-cc-blocks-for-project", form.ProjectId], enabled: mode === "create" && !!form.ProjectId,
    queryFn: () => crmGet<Row[]>(`/api/unit-master/blocks?projectId=${form.ProjectId}`).catch(() => []) });
  const blocks = blocksQ.data ?? [];
  const set = (k: string, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const refresh = () => ["crm", "crm-oc-cc-board", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const typeLabel = (t: string) => CERT_TYPE_LABEL[t] ?? t;
  const scope = cert ? (cert.BlockName ? `Block ${cert.BlockName}` : "Entire project") : "";
  const clearedNote = `Once saved, ${form.BlockId ? "the bookings in this block are" : "every booking in this project is"} cleared for the Pre-Possession check.`;

  const save = async () => {
    const problem = occcCheck(form, mode === "create");
    if (problem) { toast.error(problem); return; }
    setBusy(true);
    try {
      if (mode === "create") {
        await crmSend("/api/crm/oc-cc", "POST", {
          ProjectId: parseInt(form.ProjectId), BlockId: form.BlockId ? parseInt(form.BlockId) : undefined, CertType: form.CertType, Status: form.Status,
          ApplicationDate: form.ApplicationDate || undefined, ReceivedDate: form.ReceivedDate || undefined,
          CertificateNo: form.CertificateNo || undefined, IssuedBy: form.IssuedBy || undefined, Remarks: form.Remarks || undefined,
        });
        toast.success(form.Status === "Received" ? `Certificate recorded. Bookings in this ${form.BlockId ? "block" : "project"} are cleared for the Pre-Possession check.` : "Application recorded");
      } else {
        await crmSend(`/api/crm/oc-cc/${cert!.Id}`, "PUT", {
          CertType: form.CertType || undefined, Status: form.Status || undefined, ApplicationDate: form.ApplicationDate || undefined,
          ReceivedDate: form.ReceivedDate || undefined, CertificateNo: form.CertificateNo, IssuedBy: form.IssuedBy, Remarks: form.Remarks,
        });
        toast.success(mode === "issue" ? `Marked as issued. Bookings in this ${form.BlockId ? "block" : "project"} are cleared for the Pre-Possession check.` : "Certificate saved");
      }
      refresh(); nav.goBack();
    } catch (e) { toast.error((e as Error).message || "Couldn't save the certificate."); }
    finally { setBusy(false); }
  };

  if (mode === "view" && cert) {
    const issued = cert.Status === "Received";
    return (
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 48 }}>
        <Section title={typeLabel(cert.CertType)}>
          <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 8 }}>{cert.ProjectName} · {scope}</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
            <Pill label={CERT_STATUS_LABEL[cert.Status] ?? cert.Status} />
            <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: colors.foreground }}>{issued ? "Cleared for possession" : "Not cleared for possession"}</Text>
          </View>
          {Number(cert.BookingCount) > 0 ? (
            <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 6 }}>
              {cert.BookingCount} active booking{Number(cert.BookingCount) === 1 ? "" : "s"} {cert.BlockName ? "in this block" : "in this project"}.
              {Number(cert.BookingsAwaitingPossession) > 0 ? (issued ? ` ${cert.BookingsAwaitingPossession} can go on to the Pre-Possession check.` : ` ${cert.BookingsAwaitingPossession} on hold at Pre-Possession until this is issued.`) : ""}
            </Text>
          ) : null}
          <Kv label="Application date" value={cert.ApplicationDate ? fmtDate(cert.ApplicationDate) : "—"} />
          <Kv label="Date of issue" value={issued && cert.ReceivedDate ? fmtDate(cert.ReceivedDate) : "—"} />
          <Kv label="Certificate number" value={cert.CertificateNo || "—"} />
          <Kv label="Issuing authority" value={cert.IssuedBy || "—"} />
          <Kv label="Remarks" value={cert.Remarks || "—"} />
          <Kv label="Recorded by" value={cert.CreatedByName || "—"} />
          <Kv label="Last changed by" value={cert.UpdatedByName || "—"} />
        </Section>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {canEdit ? <ActionKey outline label="Edit" onPress={() => { setForm(formOf(cert)); setMode("edit"); }} /> : null}
          {canEdit && cert.Status === "Applied" ? <ActionKey label="Mark as Issued" onPress={() => { setForm({ ...formOf(cert), Status: "Received", ReceivedDate: "" }); setMode("issue"); }} /> : null}
        </View>
      </ScrollView>
    );
  }

  const issued = form.Status === "Received";
  return (
    <FormScaffold tone={CRM} toneInk="#fff" submitting={busy}
      submitLabel={busy ? "Saving…" : mode === "create" ? (issued ? "Record Certificate" : "File Application") : mode === "issue" ? "Mark as Issued" : "Save Changes"}
      disabled={mode === "create" && !form.ProjectId}
      onCancel={() => (cert ? setMode("view") : nav.goBack())} onSubmit={save}>
      <Text style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: colors.foreground, marginBottom: 4 }}>
        {mode === "create" ? (issued ? "Record Certificate" : "File Application") : mode === "issue" ? "Mark as Issued" : `Edit ${typeLabel(cert!.CertType)}`}
      </Text>
      <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 14 }}>
        {mode === "create" ? (issued ? "Record an occupancy or completion certificate issued by the competent authority." : "Record an application filed with the competent authority for an occupancy or completion certificate.")
          : `${cert!.ProjectName} · ${scope}${mode === "issue" ? ` · ${typeLabel(cert!.CertType)}` : ""}`}
      </Text>

      {mode === "create" ? (
        <FormSection title="Project and scope">
          <PickerRow label="Project" required value={projects.find((p) => String(p.Id) === form.ProjectId)?.Name ?? ""} placeholder={projects.length ? "Select project" : "No project you can see"} onPress={() => setPick("project")} />
          <Chips label="Scope of certificate" options={["project", "block"] as const} value={form.Scope} labelOf={(v) => (v === "project" ? "Entire project" : "Single block")}
            onChange={(v) => setForm((f) => ({ ...f, Scope: v, BlockId: v === "project" ? "" : f.BlockId }))} />
          <Text style={{ fontSize: 11.5, color: colors.mutedForeground, marginTop: -6, marginBottom: 12 }}>{form.Scope === "project" ? "Applies to every booking in the project." : "Applies only to bookings in the selected block."}</Text>
          {form.Scope === "block" ? (
            <PickerRow label="Block" required value={blocks.find((x) => String(x.Id) === form.BlockId)?.Name ?? ""}
              placeholder={!form.ProjectId ? "Select the project first" : blocksQ.isLoading ? "Loading blocks…" : blocks.length ? "Select block" : "No block in this project"} onPress={() => setPick("block")} disabled={!form.ProjectId} />
          ) : null}
        </FormSection>
      ) : null}

      <FormSection title="Certificate details">
        {mode !== "issue" ? <PickerRow label="Certificate type" required value={typeLabel(form.CertType)} onPress={() => setPick("type")} /> : null}
        {mode === "edit" ? <PickerRow label="Status" value={CERT_STATUS_LABEL[form.Status] ?? form.Status} onPress={() => setPick("status")} /> : null}
        {mode !== "issue" ? <DateField label="Application date" value={form.ApplicationDate} onChange={(v: string) => set("ApplicationDate", v)} /> : null}
        {issued ? (
          <>
            <DateField label="Date of issue *" value={form.ReceivedDate} onChange={(v: string) => set("ReceivedDate", v)} />
            <TextField label="Certificate number" required value={form.CertificateNo} placeholder="As printed on the certificate" onChangeText={(v) => set("CertificateNo", v)} />
          </>
        ) : null}
        <TextField label="Issuing authority" value={form.IssuedBy} placeholder="e.g. Municipal Corporation, Development Authority" onChangeText={(v) => set("IssuedBy", v)} />
        {mode !== "issue" ? <RemarksField label="Remarks" value={form.Remarks} onChangeText={(v) => set("Remarks", v)} /> : null}
      </FormSection>
      {issued ? <Text style={{ fontSize: 12.5, color: colors.foreground, marginBottom: 12 }}>{clearedNote}</Text> : null}

      <OptionPickerModal visible={!!pick} searchable={pick === "project" || pick === "block"}
        title={pick === "project" ? "Project" : pick === "block" ? "Block" : pick === "type" ? "Certificate type" : "Status"}
        options={pick === "project" ? projects.map((p) => ({ key: String(p.Id), label: p.Name })) : pick === "block" ? blocks.map((x) => ({ key: String(x.Id), label: x.Name }))
          : pick === "type" ? OCCC_TYPES.map((t) => ({ key: t, label: typeLabel(t) })) : ["Applied", "Received"].map((s) => ({ key: s, label: CERT_STATUS_LABEL[s] }))}
        selectedKey={pick === "project" ? form.ProjectId : pick === "block" ? form.BlockId : pick === "type" ? form.CertType : form.Status}
        onSelect={(k) => {
          if (pick === "project") setForm((f) => ({ ...f, ProjectId: k ?? "", BlockId: "" }));
          else if (pick === "block") set("BlockId", k ?? "");
          else if (pick === "type") set("CertType", k ?? "OC");
          else set("Status", k ?? "Applied");
          setPick(null);
        }}
        onClose={() => setPick(null)} />
    </FormScaffold>
  );
}

// ── Parking Bookings: one allotment, and a new standalone sale ──────────────
// The web Parking Booking page (src/pages/CRM/CrmParkingBooking.tsx): an allotment's DetailDialog — type, slot, rate,
// GST, total; with a booking: its collection and the way to it; standalone: Record payment (mode, date → PUT
// /api/crm/parking/:id/mark-paid) or the receipt; Release for the approvers of crm-parking-release (a reason and
// RELEASE typed → DELETE /:id?reason=). And "New standalone parking sale" (POST /api/crm/parking/standalone).
const PARKING_PAY_MODES = ["Cash", "Cheque", "NEFT", "RTGS", "UPI", "Bank Transfer", "DD"];
export function ParkingAllotmentScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmParkingAllotment">>();
  const a = params.allotment;
  const { canDoAction } = useAuth();
  const canPay = canDoAction("crm-parking-booking", "edit");
  const canRelease = !!useQuery({ queryKey: ["can-act", "crm-parking-release"], staleTime: 5 * 60_000,
    queryFn: () => crmGet<{ canAct: boolean }>("/api/approval-workflows/can-act?module=crm-parking-release").then((d) => !!d.canAct).catch(() => false) }).data;
  const [mode, setMode] = useState("");
  const [date, setDate] = useState(localDay());
  const [paying, setPaying] = useState(false);
  const [modePick, setModePick] = useState(false);
  const [releasing, setReleasing] = useState(false);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const linked = a.BookingId != null;
  const paid = a.PaymentStatus === "Paid";
  const total = Number(a.BookingGrandTotal || 0);
  const pct = total > 0 ? Math.min(100, Math.round((Number(a.BookingTotalPaid || 0) / total) * 100)) : 0;
  const done = () => { qc.invalidateQueries({ queryKey: ["crm"] }); nav.goBack(); };

  const pay = async () => {
    setPaying(true);
    try {
      const d = await crmSend<Row>(`/api/crm/parking/${a.Id}/mark-paid`, "PUT", { PaymentMode: mode || null, ReceivedDate: date || null });
      toast.success(`Payment recorded — receipt ${d.ReceiptNo}`); done();
    } catch (e) { toast.error((e as Error).message || "Couldn't record the payment"); }
    finally { setPaying(false); }
  };
  const release = async () => {
    if (!reason.trim()) { toast.error("Enter the reason."); return; }
    if (confirm.toUpperCase() !== "RELEASE") { toast.error("Type RELEASE to confirm"); return; }
    setBusy(true);
    try {
      const d = await crmSend<Row>(`/api/crm/parking/${a.Id}?reason=${encodeURIComponent(reason.trim())}`, "DELETE");
      toast.success(d.pending ? "Amendment queued — the legal documents are under verification, so it needs sign-off before the slot is released." : "Parking released and the slot returned to inventory");
      setReleasing(false); done();
    } catch (e) { toast.error((e as Error).message || "Release failed"); }
    finally { setBusy(false); }
  };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
      <Section title={a.ApplicantName || "—"} right={<Pill label={linked ? "With booking" : paid ? "Paid" : "Payment pending"} />}>
        <Kv label="Mobile" value={a.Mobile || "—"} />
        <Kv label="Type" value={a.CurrentParkingType} />
        <Kv label="Slot" value={a.SlotNo || a.ParkingSlotNo || "—"} />
        <Kv label="Base rate" value={money(a.RateSnapshot)} />
        <Kv label={`GST${a.GstRateSnapshot ? ` (${a.GstRateSnapshot}%)` : ""}`} value={money(a.GstAmount)} />
        <Kv label="Total" value={money(a.TotalAmount)} strong />
        {a.Notes ? <Kv label="Notes" value={a.Notes} /> : null}
        <Kv label="Allotted on" value={fmtDate(a.CreatedAt)} />
      </Section>

      {linked ? (
        <Section title={a.BookingNo || "Booking"} right={a.BookingStatus ? <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{a.BookingStatus}</Text> : undefined}>
          {total > 0 ? (
            <>
              <Kv label="Booking collected" value={`${money(a.BookingTotalPaid)} of ${money(total)}`} />
              <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: "hidden", marginVertical: 6 }}>
                <View style={{ height: "100%", width: `${pct}%`, backgroundColor: colors.foreground }} />
              </View>
            </>
          ) : null}
          <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 8 }}>Parking is in this booking's grand total and is collected through its milestones — open the booking to see or record payments.</Text>
          <View style={{ flexDirection: "row" }}><ActionKey outline label="Open booking" onPress={() => nav.navigate("CrmBooking", { bookingId: Number(a.BookingId), title: a.BookingNo })} /></View>
        </Section>
      ) : paid ? (
        <Section title="Payment received">
          <Kv label="Receipt" value={a.ReceiptNo || "—"} />
          <Kv label="Mode" value={a.PaymentMode || "—"} />
          <Kv label="Received" value={fmtDate(a.PaymentReceivedDate)} />
        </Section>
      ) : canPay ? (
        <Section title="Record payment">
          <Kv label="Amount due" value={money(a.TotalAmount)} strong />
          <PickerRow label="Payment mode" required value={mode} placeholder="Select mode" onPress={() => setModePick(true)} />
          <DateField label="Received on *" value={date} onChange={(v: string) => setDate(v)} />
          <ActionKey label={paying ? "Recording…" : `Record payment — ${money(a.TotalAmount)}`} onPress={() => { if (!paying && mode && date) void pay(); }} />
          <Text style={{ fontSize: 11.5, color: colors.mutedForeground, textAlign: "center", marginTop: 6 }}>A receipt number is given on recording.</Text>
        </Section>
      ) : (
        <Section title="Payment"><Text style={{ fontSize: 13, color: colors.mutedForeground }}>Payment pending — {money(a.TotalAmount)}.</Text></Section>
      )}

      {canRelease ? (
        <Section title="Release">
          <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 8 }}>
            Frees the slot back to inventory.{linked ? " The booking's grand total and milestones are recalculated." : ""}{paid ? " This allotment is paid — release is blocked." : ""}
          </Text>
          {!paid ? <View style={{ flexDirection: "row" }}><ActionKey outline tone={colors.destructive} label="Release…" onPress={() => { setReason(""); setConfirm(""); setReleasing(true); }} /></View> : null}
        </Section>
      ) : null}

      <OptionPickerModal visible={modePick} title="Payment mode" options={PARKING_PAY_MODES.map((m) => ({ key: m, label: m }))} selectedKey={mode}
        onSelect={(k) => { setMode(k ?? ""); setModePick(false); }} onClose={() => setModePick(false)} />
      <Modal visible={releasing} transparent animationType="fade" onRequestClose={() => setReleasing(false)}>
        <View style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
          <View style={{ ...material.panel, borderRadius: 24, padding: 18, gap: 10 }}>
            <Text style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: colors.foreground }}>Release slot {a.SlotNo || a.ParkingSlotNo || "—"}?</Text>
            <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>
              {a.CurrentParkingType} allotted to {a.ApplicantName}.{linked ? " The booking's grand total and milestones are recalculated." : ""} It can't be undone without allotting again.
            </Text>
            <TextField label="Reason" required value={reason} onChangeText={setReason} placeholder="Recorded in the audit trail." multiline />
            <TextField label="Type RELEASE to confirm" value={confirm} onChangeText={setConfirm} placeholder="RELEASE" autoCapitalize="characters" />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <ActionKey outline label="Cancel" onPress={() => setReleasing(false)} />
              <ActionKey tone={colors.destructive} label={busy ? "Releasing…" : "Release"}
                onPress={() => { if (!busy && reason.trim() && confirm.toUpperCase() === "RELEASE") void release(); }} />
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

export function ParkingSaleScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const [form, setForm] = useState({ ApplicationId: "", BlockId: "", ParkingMasterId: "", ParkingSlotId: "", Notes: "", RateOverride: "" });
  const [saving, setSaving] = useState(false);
  const [pick, setPick] = useState<null | "app" | "block" | "type" | "slot">(null);
  const appsQ = useQuery({ queryKey: ["crm-applications-dropdown"], staleTime: 60_000, queryFn: () => crmGet<Row[]>("/api/crm/applications?includeConverted=1") });
  const blocks = useQuery({ queryKey: ["block-master"], staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/block-master").catch(() => []) }).data ?? [];
  const app = (appsQ.data ?? []).find((x) => String(x.Id) === form.ApplicationId);
  const projectId: number | null = app?.ProjectId ?? null;
  const ratesQ = useQuery({ queryKey: ["crm-parking-available", projectId, form.BlockId], enabled: projectId != null,
    queryFn: () => crmGet<Row[] | { rates: Row[] }>(`/api/crm/parking/available?projectId=${projectId}${form.BlockId ? `&blockId=${form.BlockId}` : ""}`).then((d) => (Array.isArray(d) ? d : d.rates ?? [])) });
  const sellable = (ratesQ.data ?? []).filter((r) => r.ParkingMasterId != null);
  const rate = sellable.find((r) => String(r.ParkingMasterId) === form.ParkingMasterId);
  const blocksFor = blocks.filter((x) => projectId != null && String(x.ProjectId) === String(projectId));
  const effRate = rate ? (form.RateOverride !== "" ? Number(form.RateOverride) || 0 : Number(rate.Charge || 0)) : 0;
  const gst = rate ? Math.round(effRate * rate.GstRate) / 100 : 0;

  const create = async () => {
    if (!form.ApplicationId) { toast.error("Select the customer's application"); return; }
    if (!form.ParkingMasterId) { toast.error("Select a parking type"); return; }
    if (!form.ParkingSlotId) { toast.error("Select a slot"); return; }
    if (form.RateOverride !== "" && !(Number(form.RateOverride) >= 0)) { toast.error("Enter a valid rate"); return; }
    setSaving(true);
    try {
      const d = await crmSend<Row>("/api/crm/parking/standalone", "POST", { ApplicationId: form.ApplicationId, ParkingMasterId: form.ParkingMasterId, ParkingSlotId: parseInt(form.ParkingSlotId, 10),
        Quantity: 1, Notes: form.Notes || null, Immediate: true, ...(form.RateOverride ? { RateOverride: form.RateOverride } : {}) });
      toast.success(`Parking allotted — ${money(d.TotalAmount)}`);
      ["crm", "crm-parking-available"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      nav.goBack();
    } catch (e) { toast.error((e as Error).message); }
    finally { setSaving(false); }
  };

  return (
    <FormScaffold tone={CRM} toneInk="#fff" onCancel={() => nav.goBack()} submitting={saving} submitLabel={saving ? "Allotting…" : "Allot parking"}
      disabled={!form.ApplicationId || !form.ParkingMasterId || !form.ParkingSlotId} onSubmit={create}>
      <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 12 }}>Sells parking to a customer with no unit booking. To add parking to a unit booking, open that booking's Details tab.</Text>
      <PickerRow label="Customer's application" required value={app ? `${app.ApplicantName || "—"} — ${app.Mobile || "—"} (${app.ApplicationNo})` : ""} placeholder="Select application" onPress={() => setPick("app")} />
      {appsQ.isError ? <Text style={{ fontSize: 12, color: colors.destructive }}>{(appsQ.error as Error).message}</Text> : null}
      {app ? (
        <>
          <Kv label="Project" value={app.ProjectMasterName || (projectId != null ? `Project #${projectId}` : "— (the application has no project)")} />
          <PickerRow label="Block" value={blocksFor.find((x) => String(x.Id) === form.BlockId)?.Name || blocksFor.find((x) => String(x.Id) === form.BlockId)?.BlockName || ""} placeholder="Any block" onPress={() => setPick("block")} disabled={projectId == null} />
        </>
      ) : null}
      {projectId != null ? (
        ratesQ.isError ? <Text style={{ fontSize: 12, color: colors.destructive }}>{(ratesQ.error as Error).message}</Text>
          : ratesQ.isLoading ? <Text style={{ fontSize: 12, color: colors.mutedForeground }}>Loading parking types…</Text>
          : sellable.length === 0 ? <Text style={{ fontSize: 12.5, color: colors.foreground, marginBottom: 12 }}>No parking rate is set for this project{form.BlockId ? " / block" : ""}. Set one up in Parking Master before selling.</Text>
          : (
            <>
              <PickerRow label="Parking type" required value={rate ? rate.ParkingType : ""} placeholder="Select type" onPress={() => setPick("type")} />
              <PickerRow label="Slot" required value={(rate?.AvailableSlots ?? []).find((s: Row) => String(s.Id) === form.ParkingSlotId)?.SlotNo ?? ""} placeholder={rate ? "Select slot" : "Pick a type first"} onPress={() => setPick("slot")} disabled={!rate} />
            </>
          )
      ) : null}
      {rate ? (
        <>
          <NumberField label="Rate (₹)" value={form.RateOverride} onChangeText={(v) => setForm((f) => ({ ...f, RateOverride: v }))} placeholder={String(rate.Charge ?? "")} />
          <Text style={{ fontSize: 11.5, color: colors.mutedForeground, marginTop: -10, marginBottom: 12 }}>The master rate is {money(rate.Charge)}; change it only for a price agreed with this customer.</Text>
          <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 10, marginBottom: 14 }}>
            <Kv label="Base amount" value={money(effRate)} />
            <Kv label={`GST (${rate.GstRate}%)`} value={money(gst)} />
            <Kv label="Total payable" value={money(effRate + gst)} strong />
          </View>
        </>
      ) : null}
      <RemarksField label="Notes" value={form.Notes} onChangeText={(v) => setForm((f) => ({ ...f, Notes: v }))} />

      <OptionPickerModal visible={!!pick} searchable={pick === "app"} title={pick === "app" ? "Customer's application" : pick === "block" ? "Block" : pick === "type" ? "Parking type" : "Slot"}
        options={pick === "app" ? (appsQ.data ?? []).filter((x) => !x.IsPlotSale).map((x) => ({ key: String(x.Id), label: `${x.ApplicantName || "—"} — ${x.Mobile || "—"}`, sublabel: x.ApplicationNo }))
          : pick === "block" ? [{ key: "", label: "Any block" }, ...blocksFor.map((x) => ({ key: String(x.Id), label: x.Name || x.BlockName }))]
          : pick === "type" ? sellable.map((r) => ({ key: String(r.ParkingMasterId), label: r.ParkingType, disabled: !r.AvailableSlots?.length,
              sublabel: `${money(r.Charge)} + ${r.GstRate}% GST ${r.AvailableSlots?.length ? `(${r.AvailableSlots.length} free)` : "— full"}` }))
          : (rate?.AvailableSlots ?? []).map((s: Row) => ({ key: String(s.Id), label: s.SlotNo }))}
        selectedKey={pick === "app" ? form.ApplicationId : pick === "block" ? form.BlockId : pick === "type" ? form.ParkingMasterId : form.ParkingSlotId}
        onSelect={(k) => {
          if (pick === "app") setForm((f) => ({ ApplicationId: k ?? "", BlockId: "", ParkingMasterId: "", ParkingSlotId: "", RateOverride: "", Notes: f.Notes }));
          else if (pick === "block") setForm((f) => ({ ...f, BlockId: k ?? "", ParkingMasterId: "", ParkingSlotId: "", RateOverride: "" }));
          else if (pick === "type") { const r = sellable.find((x) => String(x.ParkingMasterId) === k); if (!r?.AvailableSlots?.length) return;
            setForm((f) => ({ ...f, ParkingMasterId: k ?? "", ParkingSlotId: "", RateOverride: r?.Charge != null ? String(r.Charge) : "" })); }
          else setForm((f) => ({ ...f, ParkingSlotId: k ?? "" }));
          setPick(null);
        }}
        onClose={() => setPick(null)} />
    </FormScaffold>
  );
}

// ── Booking: Parking & Extra Charges ─────────────────────────────────────────
// The web booking page's "Parking & Extra Charges" tab (src/pages/CRM/CrmBookingDetail.tsx), part for part: the
// pending amendments; the parking / extras / grand-total chips; Parking Allotments — + Add Parking (type with its
// rate and free count, slot, rate, qty, live total), Edit (rate, qty, live total), Release; Extra Charges — the charge
// type, description and amount, GST preview at the booking's rate, Add, Edit, Remove. Once the agreement is Executed /
// Registered every change needs a reason and goes as an amendment for approval (the server decides; its words shown).
export function BookingChargesScreen() {
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmBookingCharges">>();
  const bookingId = params.bookingId;
  const { canDoAction } = useAuth();
  const canEdit = canDoAction("crm-bookings", "edit");
  const bkQ = useQuery({ queryKey: ["crm-booking", bookingId], queryFn: () => crmGet<{ booking: Row; agreement: Row | null }>(`/api/crm/bookings/${bookingId}`) });
  const booking = bkQ.data?.booking;
  const legalWorkStarted = !!(bkQ.data?.agreement && ["Executed", "Registered"].includes(bkQ.data.agreement.Status));
  const isPlotSale = !!booking?.IsPlotSale;
  const approved = booking?.Status === "Approved";
  const parkingQ = useQuery({ queryKey: ["crm-parking", bookingId], queryFn: () => crmGet<Row[]>(`/api/crm/parking/${bookingId}`) });
  const extrasQ = useQuery({ queryKey: ["crm-extra-charges", bookingId], queryFn: () => crmGet<Row[]>(`/api/crm/extra-charges/${bookingId}`) });
  const typesQ = useQuery({ queryKey: ["extra-charge-master-all"], staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/extra-charge-master") });
  const amendQ = useQuery({ queryKey: ["crm-booking-amendments", bookingId], staleTime: 15_000, queryFn: () => crmGet<Row[]>(`/api/crm/booking-amendments/booking/${bookingId}`) });
  const rateQ = useQuery({ queryKey: ["crm-extra-work-rate", bookingId], staleTime: 5 * 60_000,
    queryFn: () => crmGet<{ rate: number }>(`/api/crm/extra-charges/${bookingId}/gst-rate`).then((d) => Number(d.rate) || 0) });
  const parking = parkingQ.data ?? [];
  const extras = extrasQ.data ?? [];
  const amendments = amendQ.data ?? [];

  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addForm, setAddForm] = useState({ ParkingType: "", ParkingMasterId: "", ParkingSlotId: "", Quantity: "1", Reason: "", RateOverride: "" });
  const availQ = useQuery({ queryKey: ["crm-parking-available", booking?.ProjectId, booking?.BlockId], staleTime: 30_000, enabled: adding && !!booking?.ProjectId,
    queryFn: () => crmGet<{ rates: Row[] }>(`/api/crm/parking/available?projectId=${booking!.ProjectId}${booking!.BlockId ? `&blockId=${booking!.BlockId}` : ""}`) });
  const rates = availQ.data?.rates ?? [];
  const [editP, setEditP] = useState<number | null>(null);
  const [pForm, setPForm] = useState({ Quantity: "1", RateOverride: "" });
  const [pReason, setPReason] = useState("");
  const [editX, setEditX] = useState<number | null>(null);
  const [xForm, setXForm] = useState({ ExtraChargeMasterId: "", Description: "", Amount: "" });
  const [xReason, setXReason] = useState("");
  const [typePick, setTypePick] = useState<null | "ptype" | "slot" | "xtype">(null);
  const [reasonFor, setReasonFor] = useState<null | { title: string; label: string; go: (reason: string) => Promise<void> }>(null);
  const [reasonText, setReasonText] = useState("");

  const changed = () => ["crm-parking", "crm-extra-charges", "crm-booking", "crm-booking-amendments"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const run = async (fn: () => Promise<Row>, done: (r: Row) => string) => {
    setBusy(true);
    try { const r = await fn(); toast.success(done(r)); changed(); return true; }
    catch (e) { toast.error((e as Error).message); return false; }
    finally { setBusy(false); }
  };
  const inr = (n: unknown) => `₹${Number(n || 0).toLocaleString("en-IN")}`;

  const addParking = async () => {
    if (!addForm.ParkingType) { toast.error("Select a parking type"); return; }
    if (legalWorkStarted && !addForm.Reason.trim()) { toast.error("A reason is required — legal documents are already under verification"); return; }
    const rate = rates.find((r) => r.ParkingType === addForm.ParkingType);
    const unrated = rate?.NeedsRate;
    if (unrated && (!addForm.RateOverride || Number(addForm.RateOverride) <= 0)) { toast.error("Enter a price for this parking type"); return; }
    const payload: Row = { Quantity: parseInt(addForm.Quantity) || 1 };
    if (unrated) { payload.ParkingType = addForm.ParkingType; payload.Charge = addForm.RateOverride; }
    else { payload.ParkingMasterId = parseInt(addForm.ParkingMasterId); if (addForm.RateOverride) payload.RateOverride = addForm.RateOverride; }
    if (addForm.ParkingSlotId) payload.ParkingSlotId = parseInt(addForm.ParkingSlotId);
    if (addForm.Reason.trim()) payload.Reason = addForm.Reason.trim();
    if (addForm.RateOverride) payload.RateOverride = addForm.RateOverride;
    if (await run(() => crmSend(`/api/crm/parking/${bookingId}`, "POST", payload), (r) => (r.pending ? "Amendment request submitted — pending approval" : "Parking allotment added"))) {
      setAdding(false); setAddForm({ ParkingType: "", ParkingMasterId: "", ParkingSlotId: "", Quantity: "1", Reason: "", RateOverride: "" });
    }
  };
  const saveParking = async () => {
    if (!editP) return;
    if (legalWorkStarted && !pReason.trim()) { toast.error("A reason is required — legal documents are already under verification for this booking"); return; }
    if (await run(() => crmSend(`/api/crm/parking/${editP}`, "PUT", { Quantity: parseInt(pForm.Quantity) || 1, ...(pForm.RateOverride ? { RateOverride: pForm.RateOverride } : {}), Reason: legalWorkStarted ? pReason.trim() : undefined }),
      (r) => (r.pending ? "Amendment request submitted — pending approval" : `Parking updated — ${inr(r.TotalAmount)}`))) { setEditP(null); setPForm({ Quantity: "1", RateOverride: "" }); setPReason(""); }
  };
  const releaseParking = (pid: number) => {
    if (!legalWorkStarted) { void run(() => crmSend(`/api/crm/parking/${pid}`, "DELETE"), () => "Parking allotment released"); return; }
    setReasonText("");
    setReasonFor({ title: "Release Parking Allotment", label: "Agreement is already executed — this will queue an amendment for approval. State the reason:",
      go: async (reason) => { await run(() => crmSend(`/api/crm/parking/${pid}?reason=${encodeURIComponent(reason.trim())}`, "DELETE"),
        (r) => (r.pending ? "Amendment queued — needs sign-off before the slot is released" : "Parking allotment released")); } });
  };
  const saveExtra = async () => {
    if (!xForm.Description.trim() || !xForm.Amount) { toast.error("Description and Amount are required"); return; }
    if (legalWorkStarted && !xReason.trim()) { toast.error("A reason is required — legal documents are already under verification for this booking"); return; }
    const isEdit = editX != null;
    if (await run(() => crmSend(isEdit ? `/api/crm/extra-charges/${editX}` : `/api/crm/extra-charges/${bookingId}`, isEdit ? "PUT" : "POST", {
      ExtraChargeMasterId: xForm.ExtraChargeMasterId || null, Description: xForm.Description.trim(), Amount: parseFloat(xForm.Amount), Reason: legalWorkStarted ? xReason.trim() : undefined,
    }), (r) => (r.pending ? "Amendment request submitted — pending approval" : isEdit ? `Charge updated — ${inr(r.TotalAmount)}` : `Charge added — ${inr(r.TotalAmount)}`))) {
      setEditX(null); setXForm({ ExtraChargeMasterId: "", Description: "", Amount: "" }); setXReason("");
    }
  };
  const removeExtra = (xid: number) => {
    if (!legalWorkStarted) { void run(() => crmSend(`/api/crm/extra-charges/${xid}`, "DELETE"), () => "Charge removed"); return; }
    setReasonText("");
    setReasonFor({ title: "Remove Extra Charge", label: "Legal documents are already under verification. Enter a reason for removing this charge:",
      go: async (reason) => { await run(() => crmSend(`/api/crm/extra-charges/${xid}?reason=${encodeURIComponent(reason.trim())}`, "DELETE"),
        (r) => (r.pending ? "Amendment request submitted — pending approval" : "Charge removed")); } });
  };

  const parkingAmt = parking.reduce((s, p) => s + Number(p.TotalAmount || 0), 0);
  const extrasAmt = extras.reduce((s, c) => s + Number(c.TotalAmount || 0), 0);
  const grandTotal = Number(booking?.GrandTotal ?? 0) > 0 ? Number(booking?.GrandTotal)
    : [booking?.TotalValue, booking?.UnitGstAmount, booking?.ParkingTotal, booking?.ExtraChargesTotal].reduce((s: number, v) => s + (Number(v) || 0), 0);
  const selRate = rates.find((r) => r.ParkingType === addForm.ParkingType);
  const chip = (label: string, value: string) => (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 }}>
      <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{label} <Text style={{ fontFamily: fonts.body.medium, color: colors.foreground }}>{value}</Text></Text>
    </View>
  );
  const totalBox = (lines: [string, string][], total: [string, string]) => (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 10, gap: 3, marginBottom: 12 }}>
      {lines.map(([l, v]) => (
        <View key={l} style={{ flexDirection: "row", justifyContent: "space-between" }}>
          <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{l}</Text>
          <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{v}</Text>
        </View>
      ))}
      <View style={{ flexDirection: "row", justifyContent: "space-between", borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 4, marginTop: 2 }}>
        <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{total[0]}</Text>
        <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{total[1]}</Text>
      </View>
    </View>
  );

  if (bkQ.isLoading) return <View style={{ flex: 1, justifyContent: "center" }}><ActivityIndicator color={colors.mutedForeground} /></View>;
  const addEffRate = addForm.RateOverride ? Number(addForm.RateOverride) : selRate?.Charge != null ? Number(selRate.Charge) : 0;
  const addGst = selRate ? Math.round(addEffRate * Number(selRate.GstRate) / 100 * 100) / 100 : 0;
  const xGst = rateQ.data != null && Number(xForm.Amount) > 0 ? Math.round(Number(xForm.Amount) * rateQ.data) / 100 : null;

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
      {amendments.length > 0 ? (
        <Section title={`Pending Amendments (${amendments.length})`}>
          {amendments.map((a) => (
            <View key={a.Id} style={{ paddingVertical: 6, borderTopWidth: 1, borderTopColor: colors.border }}>
              <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: colors.foreground }}>
                {a.ChangeType === "ParkingAllotment" ? "Parking" : a.ChangeType === "ExtraCharge" ? "Extra Charge" : a.ChangeType} — {a.Action}
                <Text style={{ fontFamily: fonts.body.regular, color: colors.mutedForeground }}> by {a.RequestedByName || "—"}{a.RequestedAt ? ` · ${fmtDate(a.RequestedAt)}` : ""}</Text>
              </Text>
              {a.Reason ? <Text style={{ fontSize: 12, fontStyle: "italic", fontFamily: fonts.body.regular, color: colors.mutedForeground }}>"{a.Reason}"</Text> : null}
            </View>
          ))}
        </Section>
      ) : null}

      {parking.length || extras.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
          {parking.length ? chip("Parking:", `${parking.length} slot${parking.length > 1 ? "s" : ""} (${money(parkingAmt)})`) : null}
          {extras.length ? chip("Extra charges:", `${extras.length} item${extras.length > 1 ? "s" : ""} (${money(extrasAmt)})`) : null}
          {grandTotal > 0 ? chip("Grand total:", money(grandTotal)) : null}
        </View>
      ) : null}

      {!isPlotSale ? (
        <Section title="Parking Allotments" right={parking.length ? <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>Total {money(parkingAmt)}</Text> : undefined}>
          {canEdit && !approved && !parkingQ.isLoading && !adding ? (
            <View style={{ flexDirection: "row", marginBottom: 8 }}><ActionKey outline label="+ Add Parking" onPress={() => setAdding(true)} /></View>
          ) : null}
          {adding ? (
            <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, marginBottom: 10 }}>
              <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: colors.foreground, marginBottom: 8 }}>Add Parking Allotment</Text>
              {availQ.isError ? <Text style={{ color: colors.destructive, fontSize: 12.5 }}>{(availQ.error as Error).message || "Couldn't load available parking."}</Text>
                : availQ.isLoading ? <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>Loading available parking…</Text>
                : rates.length === 0 ? <Text style={{ fontSize: 12.5, color: colors.mutedForeground, marginBottom: 8 }}>No parking configured for this project.</Text>
                : (
                  <>
                    <PickerRow label="Parking type" value={addForm.ParkingType} placeholder="— Select parking type —" onPress={() => setTypePick("ptype")} />
                    {selRate?.AvailableSlots?.length ? (
                      <PickerRow label="Slot" value={selRate.AvailableSlots.find((s: Row) => String(s.Id) === addForm.ParkingSlotId)?.SlotNo ?? ""} placeholder="— Any available slot —" onPress={() => setTypePick("slot")} />
                    ) : null}
                    {addForm.ParkingType ? (
                      <>
                        <NumberField label={`Rate (₹)${selRate?.NeedsRate ? " *" : ""}`} value={addForm.RateOverride} onChangeText={(v) => setAddForm((f) => ({ ...f, RateOverride: v }))}
                          placeholder={selRate?.NeedsRate ? "Enter price…" : selRate ? String(selRate.Charge) : undefined} />
                        <Text style={{ fontSize: 11.5, color: colors.mutedForeground, marginTop: -10, marginBottom: 12 }}>{selRate?.NeedsRate ? "No master rate — enter agreed price." : `Master: ${money(selRate?.Charge)}`}</Text>
                        <NumberField label="Qty" value={addForm.Quantity} onChangeText={(v) => setAddForm((f) => ({ ...f, Quantity: v }))} />
                        {addEffRate > 0 && Number(addForm.Quantity) > 0 ? totalBox([
                          [`Base (${addForm.Quantity} × ${money(addEffRate)})`, money(addEffRate * Number(addForm.Quantity))],
                          ...(!selRate?.NeedsRate && addGst > 0 ? [[`GST (${selRate?.GstRate}%)`, money(addGst * Number(addForm.Quantity))] as [string, string]] : []),
                        ], ["Total payable", money((addEffRate + addGst) * Number(addForm.Quantity))]) : null}
                      </>
                    ) : null}
                    {legalWorkStarted ? <TextField label="Reason for amendment (required)" value={addForm.Reason} onChangeText={(v) => setAddForm((f) => ({ ...f, Reason: v }))} /> : null}
                  </>
                )}
              <View style={{ flexDirection: "row", gap: 8 }}>
                {rates.length ? <ActionKey label={busy ? "Saving…" : "Save"} onPress={addParking} /> : null}
                <ActionKey outline label="Cancel" onPress={() => { setAdding(false); setAddForm({ ParkingType: "", ParkingMasterId: "", ParkingSlotId: "", Quantity: "1", Reason: "", RateOverride: "" }); }} />
              </View>
            </View>
          ) : null}
          {parkingQ.isLoading && !parking.length ? <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>Loading parking allotments…</Text>
            : parkingQ.isError ? <Text style={{ fontSize: 12.5, color: colors.destructive }}>{(parkingQ.error as Error).message || "Couldn't load parking allotments."}</Text>
            : !parking.length ? <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>No parking allotments linked to this booking.</Text>
            : parking.map((p) => (
              <View key={p.Id} style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, marginBottom: 8, gap: 8 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <Text style={{ fontSize: 14, fontFamily: fonts.body.medium, color: colors.foreground }}>{p.SlotNo || p.ParkingSlotNo || `Slot #${p.ParkingSlotId ?? "—"}`}</Text>
                  {p.CurrentParkingType ? <Pill label={p.CurrentParkingType} /> : null}
                  <Pill label="With Booking" />
                </View>
                {editP === p.Id ? (
                  <>
                    <NumberField label="Rate (₹)" value={pForm.RateOverride} onChangeText={(v) => setPForm((f) => ({ ...f, RateOverride: v }))} placeholder={String(p.RateSnapshot ?? "")} />
                    <Text style={{ fontSize: 11.5, color: colors.mutedForeground, marginTop: -10, marginBottom: 12 }}>Master rate: {money(p.RateSnapshot)}</Text>
                    <NumberField label="Qty" value={pForm.Quantity} onChangeText={(v) => setPForm((f) => ({ ...f, Quantity: v }))} />
                    {pForm.RateOverride && Number(pForm.Quantity) > 0 ? (() => {
                      const rate = Number(pForm.RateOverride);
                      const gstRate = p.GstRateSnapshot != null ? Number(p.GstRateSnapshot) : booking?.UnitParkingGstRate != null ? Number(booking.UnitParkingGstRate) : 0;
                      const base = rate * Number(pForm.Quantity);
                      const gst = Math.round(base * gstRate / 100 * 100) / 100;
                      return totalBox([[`Base (${pForm.Quantity} × ${money(rate)})`, money(base)], [`GST (${gstRate}%)`, money(gst)]], ["Total", money(base + gst)]);
                    })() : null}
                    {legalWorkStarted ? <TextField label="Reason for amendment (required)" value={pReason} onChangeText={setPReason} /> : null}
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <ActionKey label={busy ? "Saving…" : "Save changes"} onPress={saveParking} />
                      <ActionKey outline label="Cancel" onPress={() => { setEditP(null); setPForm({ Quantity: "1", RateOverride: "" }); setPReason(""); }} />
                    </View>
                  </>
                ) : (
                  <>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 4 }}>
                      <Kv label="Qty" value={String(p.Quantity)} />
                      <Kv label="Rate" value={money(p.RateSnapshot)} />
                      <Kv label="GST" value={p.GstRateSnapshot != null ? `${p.GstRateSnapshot}% (${money(p.GstAmount)})` : "—"} />
                      <Kv label="Total" value={money(p.TotalAmount)} strong />
                      <Kv label="Receipt" value={p.ReceiptNo || "—"} />
                    </View>
                    {canEdit ? (
                      <View style={{ flexDirection: "row", gap: 8 }}>
                        <ActionKey outline label="Edit" onPress={() => { setEditP(p.Id); setPForm({ Quantity: String(p.Quantity), RateOverride: String(p.RateSnapshot ?? "") }); }} />
                        <ActionKey outline tone={colors.destructive} label="Release" onPress={() => releaseParking(p.Id)} />
                      </View>
                    ) : null}
                  </>
                )}
              </View>
            ))}
        </Section>
      ) : null}

      <Section title="Extra Charges">
        {extrasQ.isLoading && !extras.length ? <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>Loading extra charges…</Text>
          : extrasQ.isError ? <Text style={{ fontSize: 12.5, color: colors.destructive }}>{(extrasQ.error as Error).message || "Couldn't load extra charges."}</Text>
          : !extras.length ? <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>No extra charges added yet.</Text>
          : extras.map((c) => (
            <View key={c.Id} style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, marginBottom: 8, gap: 6 }}>
              {editX === c.Id ? (
                <>
                  <TextField label="Description" value={xForm.Description} onChangeText={(v) => setXForm((f) => ({ ...f, Description: v }))} />
                  <NumberField label="Amount" value={xForm.Amount} onChangeText={(v) => setXForm((f) => ({ ...f, Amount: v }))} />
                  {legalWorkStarted ? <TextField label="Reason for amendment (required)" value={xReason} onChangeText={setXReason} /> : null}
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <ActionKey label={busy ? "Saving…" : "Save"} onPress={saveExtra} />
                    <ActionKey outline label="Cancel" onPress={() => { setEditX(null); setXForm({ ExtraChargeMasterId: "", Description: "", Amount: "" }); setXReason(""); }} />
                  </View>
                </>
              ) : (
                <>
                  <Text style={{ fontSize: 14, fontFamily: fonts.body.medium, color: colors.foreground }}>{c.Description}</Text>
                  <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{money(c.Amount)}   GST: {c.GstRate}%   Total: {money(c.TotalAmount)}</Text>
                  {canEdit ? (
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <ActionKey outline label="Edit" onPress={() => { setEditX(c.Id); setXForm({ ExtraChargeMasterId: c.ExtraChargeMasterId ? String(c.ExtraChargeMasterId) : "", Description: c.Description || "", Amount: c.Amount != null ? String(c.Amount) : "" }); }} />
                      <ActionKey outline tone={colors.destructive} label="Remove" onPress={() => removeExtra(c.Id)} />
                    </View>
                  ) : null}
                </>
              )}
            </View>
          ))}
        {canEdit && !editX && !approved && !extrasQ.isLoading && !extrasQ.isError ? (
          <View style={{ marginTop: 6 }}>
            {legalWorkStarted ? <TextField label="Reason for amendment (required)" value={xReason} onChangeText={setXReason} /> : null}
            {typesQ.isError ? <Text style={{ fontSize: 12, color: colors.destructive, marginBottom: 8 }}>Couldn’t load charge types.</Text> : null}
            <PickerRow label="Charge type" value={(typesQ.data ?? []).find((t) => String(t.Id) === xForm.ExtraChargeMasterId)?.ChargeName ?? ""}
              placeholder="— Select charge type —" onPress={() => setTypePick("xtype")} />
            <TextField label="Description" value={xForm.Description} onChangeText={(v) => setXForm((f) => ({ ...f, Description: v }))} />
            <NumberField label="Amount" value={xForm.Amount} onChangeText={(v) => setXForm((f) => ({ ...f, Amount: v }))} />
            {xGst != null ? (
              <View style={{ flexDirection: "row", justifyContent: "space-between", borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, marginBottom: 12 }}>
                <Text style={{ fontSize: 12.5, color: colors.foreground }}>GST ({rateQ.data}%)</Text>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{inr(xGst)} → Total {inr(Math.round((Number(xForm.Amount) + xGst) * 100) / 100)}</Text>
              </View>
            ) : null}
            <View style={{ flexDirection: "row" }}><ActionKey label={busy ? "Adding…" : "Add"} onPress={saveExtra} /></View>
          </View>
        ) : null}
      </Section>

      <OptionPickerModal visible={!!typePick} title={typePick === "ptype" ? "Parking type" : typePick === "slot" ? "Slot" : "Charge type"}
        options={typePick === "ptype" ? rates.map((r) => ({ key: r.ParkingType, label: r.ParkingType, disabled: !!r.SoldOutProjectWide,
            sublabel: `${r.NeedsRate ? "price required" : `${money(r.Charge)} + ${r.GstRate}% GST`}${r.SoldOutProjectWide ? " (sold out)" : r.FreeCountProjectWide > 0 ? ` (${r.FreeCountProjectWide} free)` : ""}` }))
          : typePick === "slot" ? [{ key: "", label: "— Any available slot —" }, ...(selRate?.AvailableSlots ?? []).map((s: Row) => ({ key: String(s.Id), label: s.SlotNo }))]
          : (typesQ.data ?? []).map((t) => ({ key: String(t.Id), label: t.ChargeName, sublabel: t.DefaultAmount ? money(t.DefaultAmount) : undefined }))}
        selectedKey={typePick === "ptype" ? addForm.ParkingType : typePick === "slot" ? addForm.ParkingSlotId : xForm.ExtraChargeMasterId}
        onSelect={(k) => {
          if (typePick === "ptype") { const r = rates.find((x) => x.ParkingType === k); if (r?.SoldOutProjectWide) return;
            setAddForm((f) => ({ ...f, ParkingType: k ?? "", ParkingMasterId: r?.ParkingMasterId != null ? String(r.ParkingMasterId) : "", ParkingSlotId: "", RateOverride: "" })); }
          else if (typePick === "slot") setAddForm((f) => ({ ...f, ParkingSlotId: k ?? "" }));
          else { const t = (typesQ.data ?? []).find((x) => String(x.Id) === k);
            setXForm((f) => ({ ...f, ExtraChargeMasterId: k ?? "", Description: t?.ChargeName || f.Description, Amount: t?.DefaultAmount ? String(t.DefaultAmount) : f.Amount })); }
          setTypePick(null);
        }}
        onClose={() => setTypePick(null)} />

      <Modal visible={!!reasonFor} transparent animationType="fade" onRequestClose={() => setReasonFor(null)}>
        <View style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
          <View style={{ ...material.panel, borderRadius: 24, padding: 18, gap: 12 }}>
            <Text style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{reasonFor?.title}</Text>
            <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{reasonFor?.label}</Text>
            <TextInput value={reasonText} onChangeText={setReasonText} multiline
              style={{ minHeight: 72, textAlignVertical: "top", borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, color: colors.foreground, fontFamily: fonts.body.regular }} />
            <View style={{ flexDirection: "row", gap: 8 }}>
              <ActionKey outline label="Cancel" onPress={() => setReasonFor(null)} />
              <ActionKey label="Confirm" onPress={() => {
                if (!reasonText.trim()) { toast.error("Enter the reason."); return; }
                const r = reasonFor; setReasonFor(null); void r?.go(reasonText);
              }} />
            </View>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}

// ── On Account: Adjust a deposit ─────────────────────────────────────────────
// The web On Account page's Adjust dialog (src/pages/CRM/CrmOnAccount.tsx AdjustDialog), part for part: Deposited /
// Applied / Available; the "Held on account" bar while the booking isn't fully funded; the bounced and "raise the
// Demand first" notes; only the next unpaid milestone, once its Demand is raised; the amount (blank = the most it can
// take); Apply manually → PUT /api/crm/payments/on-account/:id/apply; the web's messages.
export function OnAccountAdjustScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmOnAccountAdjust">>();
  const deposit = params.deposit;
  const [selId, setSelId] = useState<number | null>(null);
  const [amt, setAmt] = useState("");
  const [busy, setBusy] = useState(false);
  const bkQ = useQuery({ queryKey: ["bk-milestones", deposit.BookingId], staleTime: 30_000,
    queryFn: () => crmGet<{ booking: Row; milestones: Row[]; summary: Row }>(`/api/crm/payments/booking/${deposit.BookingId}`) });
  const bk = bkQ.data;

  const nextMilestone = [...(bk?.milestones ?? [])].sort((a, b) => Number(a.MilestoneNo) - Number(b.MilestoneNo))
    .find((m) => m.Status !== "Paid" && m.Status !== "Waived");
  const outstanding = nextMilestone && Number(nextMilestone.AmountDue) - Number(nextMilestone.AmountPaid) > 0 && nextMilestone.DemandStatus !== "Pending" ? [nextMilestone] : [];
  const required = bk?.milestones?.length ? Number(bk.summary.totalDue || 0) : Number(bk?.booking?.GrandTotal) || 0;
  const funded = Number(bk?.summary?.totalPaid || 0) + Number(bk?.booking?.OnAccountAvailable || 0);
  const notFullyPaid = required > 0 && funded + 0.005 < required;
  const shortfall = Math.max(0, Math.round((required - funded) * 100) / 100);
  const bounced = deposit.Status === "Bounced";
  const sel = outstanding.find((m) => m.Id === selId);
  const maxAmt = sel ? Math.max(0, Math.min(Number(deposit.AvailableBalance), Number(sel.AmountDue) - Number(sel.AmountPaid))) : Number(deposit.AvailableBalance);

  const apply = async () => {
    if (bounced) { toast.error("This deposit was bounced and cannot be applied"); return; }
    if (notFullyPaid) { toast.error(`${money(shortfall)} more must be received before adjustment`); return; }
    if (!outstanding.length) { toast.error("The next milestone must be eligible and have its Demand raised before adjustment"); return; }
    if (selId == null) { toast.error("Select a milestone first"); return; }
    if (!sel) { toast.error("The selected milestone is no longer eligible. Refresh and select the next outstanding milestone."); return; }
    const n = amt ? parseFloat(amt) : undefined;
    if (n !== undefined && (isNaN(n) || n <= 0)) { toast.error("Enter a valid amount"); return; }
    if (n && n > maxAmt) { toast.error(`At most ${money(maxAmt)}`); return; }
    setBusy(true);
    try {
      const data = await crmSend<Row>(`/api/crm/payments/on-account/${deposit.Id}/apply`, "PUT", { MilestoneId: selId, ...(n ? { Amount: n } : {}) });
      toast.success(`${money(data.applied)} applied · ${money(data.remaining)} left`);
      for (const k of ["crm", "bk-milestones", "crm-booking-on-account", "crm-booking-detail"]) qc.invalidateQueries({ queryKey: [k] });
      nav.goBack();
    } catch (e) { toast.error((e as Error).message || "Apply failed"); }
    finally { setBusy(false); }
  };

  const note = (text: string, danger = false) => (
    <View style={{ borderWidth: 1, borderColor: colors.border, borderLeftWidth: 3, borderLeftColor: danger ? colors.destructive : colors.foreground, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 12 }}>
      <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: danger ? colors.destructive : colors.foreground }}>{text}</Text>
    </View>
  );

  return (
    <FormScaffold tone={CRM} toneInk="#fff" onCancel={() => nav.goBack()} submitting={busy}
      submitLabel={notFullyPaid ? "Settles once fully funded" : busy ? "Applying…" : "Apply manually"}
      disabled={notFullyPaid || selId == null || !sel || bounced || outstanding.length === 0} onSubmit={apply}>
      <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginBottom: 12 }}>
        {[deposit.ApplicantName, deposit.BookingNo, deposit.ProjectName, deposit.UnitNo].filter(Boolean).join(" · ")}
      </Text>
      <View style={{ flexDirection: "row", borderWidth: 1, borderColor: colors.border, borderRadius: 12, marginBottom: 12 }}>
        {[["Deposited", deposit.Amount], ["Applied", deposit.AppliedAmount], ["Available", deposit.AvailableBalance]].map(([label, val], i) => (
          <View key={String(label)} style={{ flex: 1, paddingHorizontal: 10, paddingVertical: 8, borderLeftWidth: i ? 1 : 0, borderLeftColor: colors.border }}>
            <Text style={{ fontSize: 11, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>{label}</Text>
            <Text style={{ marginTop: 3, fontSize: 14, fontFamily: fonts.heading.bold, color: colors.foreground, fontVariant: ["tabular-nums"] }}>{money(val)}</Text>
          </View>
        ))}
      </View>

      {notFullyPaid ? (
        <View style={{ borderWidth: 1, borderColor: colors.border, borderLeftWidth: 3, borderLeftColor: colors.foreground, borderRadius: 10, padding: 12, gap: 8, marginBottom: 12 }}>
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: colors.foreground }}>Held on account — settles automatically once fully funded</Text>
          <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, fontVariant: ["tabular-nums"] }}>{money(funded)} of {money(required)}</Text>
          <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: "hidden" }}>
            <View style={{ height: "100%", width: `${required > 0 ? Math.min(100, (funded / required) * 100) : 0}%`, backgroundColor: colors.foreground }} />
          </View>
          <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>
            {money(shortfall)} more in valid payments funds the remaining dues; eligible milestones then settle in order. Manual apply is only a fallback.
          </Text>
        </View>
      ) : null}
      {bounced ? note("This deposit bounced — it cannot be applied.", true) : null}
      {!notFullyPaid && !bounced && nextMilestone?.DemandStatus === "Pending" ? note(`Raise the Demand for ${nextMilestone.MilestoneName} before applying on-account money.`) : null}

      <FormSection title="Milestone to apply against (manual fallback)">
        {bkQ.isError ? <Text style={{ color: colors.destructive, fontFamily: fonts.body.medium, fontSize: 13 }}>{(bkQ.error as Error).message || "Couldn't load the booking's milestones."}</Text>
          : bkQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} style={{ paddingVertical: 16 }} />
          : outstanding.length === 0 ? (
            <Text style={{ textAlign: "center", paddingVertical: 16, fontSize: 13, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>
              {nextMilestone ? "The next milestone isn't open to adjustment yet." : "No outstanding milestones on this booking."}
            </Text>
          ) : outstanding.map((m) => {
            const due = Number(m.AmountDue) - Number(m.AmountPaid);
            const on = selId === m.Id;
            return (
              <Pressable key={m.Id} disabled={notFullyPaid || bounced} onPress={() => { setSelId(m.Id); setAmt(String(Math.min(Number(deposit.AvailableBalance), due))); }}
                style={{ flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: on ? CRM : colors.border,
                  borderLeftWidth: 3, borderLeftColor: on ? CRM : "transparent", backgroundColor: on ? `${CRM}14` : "transparent", opacity: notFullyPaid || bounced ? 0.5 : 1 }}>
                <Text style={{ width: 22, fontSize: 12, fontFamily: fonts.heading.semibold, color: colors.mutedForeground }}>{m.MilestoneNo}</Text>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.body.medium, color: colors.foreground }}>{m.MilestoneName}</Text>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{m.DueDate ? `Due ${fmtDate(m.DueDate)}` : "No due date"}</Text>
                </View>
                <View style={{ alignItems: "flex-end" }}>
                  <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: colors.foreground, fontVariant: ["tabular-nums"] }}>{money(due)}</Text>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>of {money(m.AmountDue)}</Text>
                </View>
              </Pressable>
            );
          })}
      </FormSection>
      {selId !== null && !notFullyPaid && !bounced ? (
        <NumberField label={`Amount to apply (blank = ${money(maxAmt)})`} value={amt} onChangeText={setAmt} />
      ) : null}
    </FormScaffold>
  );
}

// ── Application: step 1 (customer, project, unit or plots, plan, rate) ───────
// The web Application wizard's first step (src/pages/crm/CrmApplication.tsx): the same lists, the same "free to sell"
// rule (no live booking or hold, land only as plots), the same plan cascade (the unit's tags, else its block's, else
// its project's, else every active plan) and the server's own price quote (POST /applications/price-quote). Saves with
// POST /api/crm/applications (new) or PUT /:id (an existing draft), exactly the fields the web's step 1 sends.
type Pick = { key: string; label: string; sublabel?: string };
/** The web's Bank/KYC and co-applicant fields, in its order and with its labels (BankDetailsStep / CoApplicantStep). */
const BANK_FIELDS: [string, string][] = [
  ["BankName", "Bank Name"], ["BranchName", "Branch"], ["AccountNo", "Account No"], ["IfscCode", "IFSC Code"],
  ["AccountHolderName", "Account Holder Name"], ["PanNo", "PAN (Permanent Account Number)"], ["AadhaarNo", "Aadhaar No"],
  ["Occupation", "Occupation"], ["AnnualIncome", "Annual Income"],
];
const CO_FIELDS: [string, string][] = [
  ["Name", "Name"], ["Relation", "Relation"], ["Mobile", "Mobile"], ["Email", "Email"], ["PanNo", "PAN"], ["AadhaarNo", "Aadhaar"],
  ["DateOfBirth", "Date of birth"], ["Gender", "Gender"], ["Occupation", "Occupation"], ["AnnualIncome", "Annual income"],
  ["Address", "Address"], ["City", "City"], ["State", "State"], ["Pincode", "Pincode"], ["Notes", "Notes"],
];
const ids = (csv: unknown) => String(csv ?? "").split(",").filter(Boolean);

export function ApplicationFormScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmApplicationForm">>();
  const [editId, setEditId] = useState<number | undefined>(params?.applicationId);
  const [step, setStep] = useState(1);
  const scrollRef = useRef<{ scrollTo: (o: { y: number; animated?: boolean }) => void } | null>(null);
  // The step strip keeps the step in view.
  const stripRef = useRef<{ scrollTo: (o: { x: number; animated?: boolean }) => void } | null>(null);
  useEffect(() => { stripRef.current?.scrollTo({ x: Math.max(0, (step - 2) * 120), animated: true }); }, [step]);
  const { canDoAction } = useAuth();
  const allowed = canDoAction("crm-applications", editId ? "edit" : "create");

  const existing = useQuery({ queryKey: ["crm-application", editId], enabled: allowed && !!editId, queryFn: () => crmGet<{ application: Row }>(`/api/crm/applications/${editId}`).then((d) => d.application) });
  const companiesQ = useQuery({ queryKey: ["business-dropdown"], enabled: allowed, staleTime: 5 * 60_000, queryFn: () => crmGet<{ companies: { id: number; name: string }[] }>("/api/business/dropdown") });
  const projectsQ = useQuery({ queryKey: ["unit-projects"], enabled: allowed, staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/unit-master/projects") });
  const unitsQ = useQuery({ queryKey: ["unit-master"], enabled: allowed, staleTime: 60_000, queryFn: () => crmGet<Row[]>("/api/unit-master?isActive=1") });
  const plotsQ = useQuery({ queryKey: ["plot-master"], enabled: allowed, staleTime: 60_000, queryFn: () => crmGet<Row[]>("/api/plot-master?available=1") });
  const plansQ = useQuery({ queryKey: ["crm-payment-plans"], enabled: allowed, staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/crm/payment-plans") });
  const blocksQ = useQuery({ queryKey: ["block-master"], enabled: allowed, staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/block-master") });

  const [customer, setCustomer] = useState<{ Id: number; Name: string } | null>(params?.customer ?? null);
  const [custQuery, setCustQuery] = useState("");
  const [picker, setPicker] = useState<null | "customer" | "company" | "project" | "block" | "floor" | "unit" | "plot" | "plan" | "parkType" | "slot" | "broker" | "coCustomer">(null);
  const custQ = useQuery({ queryKey: ["crm-customer-pick", custQuery], enabled: allowed && (!editId || picker === "coCustomer"),
    queryFn: () => crmGet<{ rows: Row[] }>(`/api/crm/customers?pageSize=30&page=1${custQuery ? `&search=${encodeURIComponent(custQuery)}` : ""}`) });

  // A unit or plot picked on the Unit Matrix starts a new application on it.
  const pick = params?.applicationId ? undefined : params?.pick;
  const [f, setF] = useState({ CompanyId: pick?.CompanyId != null ? String(pick.CompanyId) : "", ProjectId: pick ? String(pick.ProjectId) : "", BlockId: "", FloorNo: "",
    UnitId: pick?.UnitId != null ? String(pick.UnitId) : "", PlotIds: pick?.PlotId != null ? [String(pick.PlotId)] : [] as string[], PaymentPlanId: "", RatePerSqFt: "", DateOfApply: new Date().toISOString().slice(0, 10),
    ViaBroker: false, BrokerId: "", BrokerageRatePercent: "", BrokeragePaymentPlan: "OneTime" });
  // The broker (the web's "Via Broker" block): Broker Master's own record, the deal's override % and payout plan.
  const brokersQ = useQuery({ queryKey: ["account-head-br"], enabled: allowed && f.ViaBroker, staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/account-head?type=BR") });
  const tiersQ = useQuery({ queryKey: ["crm-brokerage-rate-tiers"], enabled: allowed && f.ViaBroker, staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/crm/brokerage-rate-tiers") });
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }));
  const loaded = useRef(false);
  useEffect(() => {
    const a = existing.data;
    if (!a || loaded.current) return;
    loaded.current = true;
    // A draft reopens at the step it reached (the web's Resume).
    if (a.Status === "Draft" && Number(a.CurrentStep) > 1) setStep(Math.min(7, Number(a.CurrentStep)));
    setCustomer(a.CustomerId ? { Id: a.CustomerId, Name: a.ApplicantName || a.CustomerName } : null);
    setF({
      CompanyId: a.CompanyId != null ? String(a.CompanyId) : "", ProjectId: a.ProjectId != null ? String(a.ProjectId) : "",
      BlockId: "", FloorNo: "", UnitId: a.PreferredUnitId != null ? String(a.PreferredUnitId) : "", PlotIds: ids(a.PreferredPlotIdsCsv),
      PaymentPlanId: a.PaymentPlanId != null ? String(a.PaymentPlanId) : "", RatePerSqFt: a.RatePerSqFt != null ? String(a.RatePerSqFt) : "",
      DateOfApply: a.DateOfApply ? String(a.DateOfApply).slice(0, 10) : f.DateOfApply,
      ViaBroker: a.BrokerId != null, BrokerId: a.BrokerId != null ? String(a.BrokerId) : "",
      BrokerageRatePercent: a.BrokerageRatePercent != null ? String(a.BrokerageRatePercent) : "", BrokeragePaymentPlan: a.BrokeragePaymentPlan || "OneTime",
    });
  }, [existing.data]); // eslint-disable-line react-hooks/exhaustive-deps

  // A unit picked on the matrix takes its rate, as picking it here does.
  useEffect(() => {
    if (pick?.UnitId == null || f.RatePerSqFt || f.UnitId !== String(pick.UnitId)) return;
    const u = (unitsQ.data ?? []).find((x) => String(x.Id) === f.UnitId);
    if (u?.RatePerSqFt != null) set({ RatePerSqFt: String(u.RatePerSqFt) });
  }, [unitsQ.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const projects = (projectsQ.data ?? []).filter((p) => !f.CompanyId || String(p.CompanyId) === f.CompanyId);
  const freeUnits = (unitsQ.data ?? []).filter((u) => String(u.ProjectId) === f.ProjectId && !u.IsLand && (!(u.LockBookingNo || u.LockHoldId) || String(u.Id) === f.UnitId));
  const freePlots = (plotsQ.data ?? []).filter((p) => String(p.ProjectId) === f.ProjectId && (!(p.LockBookingNo || p.LockApplicationNo || p.LockHoldId) || f.PlotIds.includes(String(p.Id))));
  const blocks = Array.from(new Map([...freePlots, ...freeUnits].filter((u) => u.BlockId).map((u) => [String(u.BlockId), String(u.BlockName ?? u.BlockId)])), ([key, label]) => ({ key, label }));
  const unitsInBlock = freeUnits.filter((u) => !f.BlockId || String(u.BlockId) === f.BlockId);
  const floors = Array.from(new Set(unitsInBlock.filter((u) => u.FloorNo != null).map((u) => String(u.FloorNo)))).sort((a, b) => Number(a) - Number(b));
  const unitChoices = unitsInBlock.filter((u) => !f.FloorNo || String(u.FloorNo) === f.FloorNo);
  const plotChoices = freePlots.filter((p) => !f.BlockId || String(p.BlockId) === f.BlockId);
  const unit = (unitsQ.data ?? []).find((u) => String(u.Id) === f.UnitId) ?? null;
  const plots = (plotsQ.data ?? []).filter((p) => f.PlotIds.includes(String(p.Id)));
  const picked = unit || plots[0] || null;
  const isPlotSale = f.PlotIds.length > 0;

  const activePlans = (plansQ.data ?? []).filter((p) => p.IsActive);
  const tagged = (csv: unknown) => activePlans.filter((p) => ids(csv).includes(String(p.Id)));
  const blockRow = (blocksQ.data ?? []).find((b) => picked && String(b.Id) === String(picked.BlockId));
  const plans = [tagged(picked?.PaymentPlanIds), tagged(blockRow?.PaymentPlanIds),
    picked ? activePlans.filter((p) => ids(p.ProjectIds).includes(String(picked.ProjectId))) : [], activePlans].find((l) => l.length) ?? [];

  // Steps 2 and 3 of the web wizard (ParkingSelectionStep / ExtraWorkSelectionStep), once the application exists:
  // what is picked (crmParking.js GET /application/:id, crmExtraCharges.js GET /application/:id), what is free.
  const parkingQ = useQuery({ queryKey: ["crm-app-parking", editId], enabled: allowed && !!editId, queryFn: () => crmGet<Row[]>(`/api/crm/parking/application/${editId}`) });
  const extrasQ = useQuery({ queryKey: ["crm-app-extra-charges", editId], enabled: allowed && !!editId, queryFn: () => crmGet<Row[]>(`/api/crm/extra-charges/application/${editId}`) });
  const freeParkingQ = useQuery({ queryKey: ["crm-parking-available", f.ProjectId, f.BlockId || String(picked?.BlockId ?? ""), editId], enabled: allowed && !!editId && !!f.ProjectId && !isPlotSale,
    queryFn: () => crmGet<{ rates: Row[]; unratedTypesWithInventory: string[] }>(`/api/crm/parking/available?projectId=${f.ProjectId}&applicationId=${editId}${picked?.BlockId ? `&blockId=${picked.BlockId}` : ""}`) });
  // Steps 4-6 (BankDetailsStep / CoApplicantStep / AttachmentsStep): bank & KYC (filled from the customer until changed),
  // co-applicants (removing one only marks it inactive), papers by type (the server's own list of types).
  const bankQ = useQuery({ queryKey: ["crm-app-bank", editId], enabled: allowed && !!editId, queryFn: () => crmGet<Row>(`/api/crm/customer-bank-details/application/${editId}`) });
  const coQ = useQuery({ queryKey: ["crm-app-co-applicants", editId], enabled: allowed && !!editId, queryFn: () => crmGet<Row[]>(`/api/crm/co-applicants/application/${editId}`) });
  const appDocsQ = useQuery({ queryKey: ["crm-app-documents", editId], enabled: allowed && !!editId,
    queryFn: () => crmGet<{ documents: Row[]; standardTypes: string[] }>(`/api/crm/booking-documents/application/${editId}`) });
  const parking = parkingQ.data ?? [];
  const extras = extrasQ.data ?? [];

  const quoteQ = useQuery({
    queryKey: ["crm-price-quote", f.UnitId, f.PlotIds.join(","), f.RatePerSqFt, f.PaymentPlanId, customer?.Id, parking.length, extras.length],
    enabled: allowed && (!!f.UnitId || f.PlotIds.length > 0), placeholderData: (prev) => prev, staleTime: 30_000,
    queryFn: () => crmSend<Row>("/api/crm/applications/price-quote", "POST", {
      unitIds: f.UnitId ? [f.UnitId] : [], plotIds: f.PlotIds, ratePerSqFt: f.RatePerSqFt || null,
      paymentPlanId: isPlotSale ? null : f.PaymentPlanId || null, customerId: customer?.Id ?? null,
      parkingBases: parking.map((pk) => (Number(pk.RateSnapshot) || 0) * (Number(pk.Quantity) || 1)),
      extraAmounts: extras.map((c) => Number(c.Amount) || 0),
    }),
  });
  // The last price worked out stays on screen if a newer request fails (a busy server), with the reason under it.
  const lastQuote = useRef<Row | undefined>(undefined);
  if (quoteQ.data) lastQuote.current = quoteQ.data;
  const quote = quoteQ.data ?? lastQuote.current;

  // Add parking: type, then slot, the master's price unless changed (an unrated type must be priced) — POST /parking/standalone.
  const [parkType, setParkType] = useState<Row | null>(null);
  const [slotId, setSlotId] = useState("");
  const [parkRate, setParkRate] = useState("");
  const [extraDesc, setExtraDesc] = useState("");
  const [extraAmt, setExtraAmt] = useState("");
  const [stepBusy, setStepBusy] = useState(false);
  const stepRun = async (fn: () => Promise<any>, done: (r: any) => string) => {
    setStepBusy(true);
    try {
      const r = await fn(); toast.success(done(r));
      ["crm-app-parking", "crm-app-extra-charges", "crm-parking-available"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    } catch (e) { toast.error((e as Error).message); }
    finally { setStepBusy(false); }
  };
  const addParking = () => {
    if (!parkType) return;
    if (!parkType.HasSlots) return toast.error("No slots available for this parking type");
    if (!slotId) return toast.error("Select a slot");
    if (parkType.NeedsRate && !(Number(parkRate) > 0)) return toast.error("Enter a price for this parking type");
    const body: Row = { ApplicationId: editId, ParkingSlotId: Number(slotId), Quantity: 1 };
    if (parkType.NeedsRate) { body.ParkingType = parkType.ParkingType; body.RateOverride = parkRate; }
    else { body.ParkingMasterId = parkType.ParkingMasterId; if (parkRate && Number(parkRate) !== Number(parkType.Charge)) body.RateOverride = parkRate; }
    const base = Number(parkRate || parkType.Charge) || 0;
    stepRun(() => crmSend("/api/crm/parking/standalone", "POST", body), () => `${parkType.ParkingType} added — ${money(base)} before GST`)
      .then(() => { setParkType(null); setSlotId(""); setParkRate(""); });
  };
  const [bank, setBank] = useState<Row>({});
  const bankLoaded = useRef(false);
  useEffect(() => { if (bankQ.data && !bankLoaded.current) { bankLoaded.current = true; setBank(bankQ.data); } }, [bankQ.data]);
  const [co, setCo] = useState<Row | null>(null); // the co-applicant being added (Id "new") or edited
  const saveCo = () => {
    if (!co) return;
    if (!String(co.Name ?? "").trim()) return toast.error("Enter the name.");
    const isNew = co.Id === "new";
    const { Id, ...body } = co;
    stepRun(() => crmSend(isNew ? `/api/crm/co-applicants/application/${editId}` : `/api/crm/co-applicants/${Id}`, isNew ? "POST" : "PUT", body),
      () => (isNew ? "Co-applicant added" : "Co-applicant updated")).then(() => { setCo(null); qc.invalidateQueries({ queryKey: ["crm-app-co-applicants"] }); });
  };
  const [docType, setDocType] = useState<string | null>(null);
  const uploadAppDocs = async () => {
    if (!docType) return toast.error("Select a document type before uploading");
    const pick = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (pick.canceled || !pick.assets?.length) return;
    const fd = new FormData();
    fd.append("DocumentType", docType);
    for (const a of pick.assets) {
      if (a.file) fd.append("files", a.file);
      else fd.append("files", { uri: a.uri, name: a.name, type: a.mimeType || "application/octet-stream" } as any);
    }
    stepRun(async () => {
      const res = await fetchWithAuth(`/api/crm/booking-documents/application/${editId}/upload`, { method: "POST", body: fd });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || "Upload failed");
      return d;
    }, (d) => `${d?.count ?? ""} file(s) uploaded`).then(() => { setDocType(null); qc.invalidateQueries({ queryKey: ["crm-app-documents"] }); });
  };
  // Step 7, Details (the web's handleFinalSave): booking amount, payment mode and its reference, notes; then Submit
  // (PUT /:id/submit), which also creates the booking when it can. Create booking is the web's retry for a submitted
  // application whose booking did not open; Cancel releases its holds (PUT /:id/cancel).
  const [det, setDet] = useState({ TokenValue: "", PaymentMode: "", ChequeNo: "", ChequeDate: "", TransactionRef: "", Notes: "" });
  const detLoaded = useRef(false);
  useEffect(() => {
    const a = existing.data;
    if (!a || !bankQ.data || detLoaded.current) return;
    detLoaded.current = true;
    const b = bankQ.data;
    setDet({ TokenValue: a.TokenValue != null ? String(a.TokenValue) : "", PaymentMode: a.PaymentMode || "", Notes: a.Notes || "",
      ChequeNo: b.ChequeNo || "", ChequeDate: b.ChequeDate ? String(b.ChequeDate).slice(0, 10) : "", TransactionRef: b.TransactionRef || "" });
  }, [existing.data, bankQ.data]);
  const status = existing.data?.Status as string | undefined;
  const [cancelOpen, setCancelOpen] = useState(false);
  const afterApp = () => ["crm", "crm-application", "unit-master", "plot-master", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const submitApplication = async () => {
    setStepBusy(true);
    try {
      await crmSend(`/api/crm/applications/${editId}`, "PUT", {
        Notes: det.Notes || null, TokenType: isPlotSale ? "Amount" : existing.data?.TokenType || "Amount", TokenValue: det.TokenValue || null,
        ...(isPlotSale ? { BookingAmount: det.TokenValue || 0 } : {}), PaymentMode: det.PaymentMode || null, DepositBankId: null,
      });
      if (det.PaymentMode && det.PaymentMode !== "Cash" && (det.ChequeNo || det.ChequeDate || det.TransactionRef)) {
        await crmSend(`/api/crm/customer-bank-details/application/${editId}`, "PUT", { ChequeNo: det.ChequeNo || null, ChequeDate: det.ChequeDate || null, TransactionRef: det.TransactionRef || null }).catch(() => null);
      }
      const d = await crmSend<Row>(`/api/crm/applications/${editId}/submit`, "PUT");
      if (d?.unitChange) toast.success(d.unitChange.message);
      // The server answers with bookingNo (crmApplications.js PUT /:id/submit); booking.BookingNo is the older shape.
      else if (d?.bookingNo || d?.booking?.BookingNo) toast.success(d?.booking?.alreadyExists ? "Application changes saved" : `Booking ${d.bookingNo ?? d.booking.BookingNo} created — payment milestones auto-generated`);
      else if (d?.bookingError) toast.error(`Application submitted, but the booking couldn't be created automatically: ${d.bookingError}`);
      else toast.success("Application submitted");
      afterApp(); nav.goBack();
    } catch (e) { toast.error((e as Error).message); }
    finally { setStepBusy(false); }
  };
  const createBooking = () => {
    const a = existing.data;
    if (!a) return;
    if (!a.PreferredUnitId) return toast.error("This application has no unit selected — edit it and pick a unit before a booking can be created");
    stepRun(() => crmSend<Row>("/api/crm/bookings", "POST", {
      ApplicationId: a.Id, UnitId: a.PreferredUnitId, RatePerSqFt: a.RatePerSqFt, PaymentPlanId: a.PaymentPlanId, BookingDate: a.DateOfApply,
      TokenType: a.TokenType, TokenValue: a.TokenValue, BookingAmount: a.BookingAmount, PaymentMode: a.PaymentMode, DepositBankId: a.DepositBankId,
      AssignedTo: a.AssignedTo, Notes: a.Notes, BrokerId: a.BrokerId, BrokerageRatePercent: a.BrokerageRatePercent, BrokeragePaymentPlan: a.BrokeragePaymentPlan,
    }), (d) => `Booking ${d?.BookingNo ?? ""} created — payment milestones auto-generated`).then(() => { afterApp(); nav.goBack(); });
  };
  const addExtra = () => {
    if (!extraDesc.trim()) return toast.error("Enter the description.");
    const amt = parseFloat(extraAmt);
    if (!Number.isFinite(amt) || amt <= 0) return toast.error("Enter a valid amount");
    stepRun(() => crmSend<Row>(`/api/crm/extra-charges/application/${editId}`, "POST", { Description: extraDesc.trim(), Amount: amt }), (r) => `${extraDesc.trim()} added — ${money(r?.TotalAmount)}`)
      .then(() => { setExtraDesc(""); setExtraAmt(""); });
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (): Promise<number | false> => {
    setError(null);
    const stop = (m: string): false => { setError(m); toast.error(m); return false; };
    if (!customer) return stop("Select the customer.");
    if (!f.CompanyId || !f.ProjectId) return stop("Select a company and project");
    if (!f.UnitId && !f.PlotIds.length) return stop("Select a unit or plots.");
    // Once a unit is on the application a plan must be picked (the web's rule; a plot sale has none).
    if (f.UnitId && !f.PaymentPlanId) return stop("Select the payment plan.");
    let newId: number | undefined;
    setBusy(true);
    try {
      const body = {
        CompanyId: f.CompanyId || null, ProjectId: f.ProjectId || null,
        PreferredUnitIds: f.UnitId ? [f.UnitId] : [], PreferredPlotIds: f.PlotIds,
        PaymentPlanId: isPlotSale ? null : f.PaymentPlanId || null, RatePerSqFt: f.RatePerSqFt || null, DateOfApply: f.DateOfApply || null,
        BrokerId: f.ViaBroker && f.BrokerId ? Number(f.BrokerId) : null,
        BrokerageRatePercent: f.ViaBroker && f.BrokerageRatePercent !== "" ? f.BrokerageRatePercent : null,
        BrokeragePaymentPlan: f.ViaBroker ? f.BrokeragePaymentPlan : "OneTime",
      };
      if (editId) {
        const r = await crmSend<Row>(`/api/crm/applications/${editId}`, "PUT", body);
        toast.success("Project/Unit selection updated");
        if (r?.parkingWarning) toast.error(r.parkingWarning);
        newId = editId;
      } else {
        const r = await crmSend<Row>("/api/crm/applications", "POST", { CustomerId: customer.Id, ...body });
        toast.success(`Application ${r?.ApplicationNo ?? ""} created`);
        if (r?.id) { newId = Number(r.id); setEditId(newId); nav.setParams({ applicationId: newId }); }
      }
      ["crm", "crm-application", "unit-master", "plot-master", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      return newId || false;
    } catch (e) { const m = (e as Error).message; setError(m); toast.error(m); return false; }
    finally { setBusy(false); }
  };

  if (!allowed) return <View style={{ flex: 1, padding: 16 }}><Empty text={`You don't have the right to ${editId ? "edit" : "file"} applications.`} /></View>;
  if (editId && existing.isLoading) return <View style={{ flex: 1, justifyContent: "center" }}><ActivityIndicator color={colors.mutedForeground} /></View>;

  const options: Record<NonNullable<typeof picker>, Pick[]> = {
    customer: (custQ.data?.rows ?? []).map((c) => ({ key: String(c.Id), label: c.CustomerName, sublabel: joinDot(c.CustomerNo, c.Mobile) })),
    company: (companiesQ.data?.companies ?? []).map((c) => ({ key: String(c.id), label: c.name })),
    project: projects.map((p) => ({ key: String(p.Id), label: p.Name ?? p.ProjectName })),
    block: blocks,
    floor: floors.map((x) => ({ key: x, label: `Floor ${x}` })),
    unit: unitChoices.map((u) => ({ key: String(u.Id), label: joinDot(u.BlockName, u.UnitName), sublabel: joinDot(u.UnitType, u.AreaSqFt && `${u.AreaSqFt} sq ft`) })),
    plot: plotChoices.map((p) => ({ key: String(p.Id), label: joinDot(p.BlockName, p.PlotNo), sublabel: joinDot(p.AreaSqFt && `${p.AreaSqFt} sq ft`, f.PlotIds.includes(String(p.Id)) && "Selected") })),
    plan: plans.map((p) => ({ key: String(p.Id), label: p.PlanName ?? p.Name })),
    parkType: (freeParkingQ.data?.rates ?? []).map((r) => ({ key: r.ParkingType, label: r.ParkingType,
      sublabel: joinDot(r.NeedsRate ? "No master price" : money(r.Charge), r.HasSlots ? `${(r.AvailableSlots ?? []).length} available` : "No slots") })),
    slot: (parkType?.AvailableSlots ?? []).map((s: Row) => ({ key: String(s.Id), label: `Slot ${s.SlotNo}` })),
    coCustomer: (custQ.data?.rows ?? []).filter((c) => c.Id !== customer?.Id).map((c) => ({ key: String(c.Id), label: c.CustomerName, sublabel: joinDot(c.CustomerNo, c.Mobile) })),
    broker: (brokersQ.data ?? []).map((b) => ({ key: String(b.LHeadId), label: b.LHeadName, sublabel: b.LHeadPhone ?? undefined })),
  };
  const choose = (k: string | null) => {
    const kind = picker;
    if (kind !== "plot") setPicker(null);
    if (kind === "customer") { const c = (custQ.data?.rows ?? []).find((x) => String(x.Id) === k); setCustomer(c ? { Id: c.Id, Name: c.CustomerName } : null); }
    if (kind === "company") set({ CompanyId: k ?? "", ProjectId: "", BlockId: "", FloorNo: "", UnitId: "", PlotIds: [] });
    if (kind === "project") set({ ProjectId: k ?? "", BlockId: "", FloorNo: "", UnitId: "", PlotIds: [] });
    if (kind === "block") set({ BlockId: k ?? "", FloorNo: "", UnitId: "" });
    if (kind === "floor") set({ FloorNo: k ?? "", UnitId: "" });
    if (kind === "unit") { const u = (unitsQ.data ?? []).find((x) => String(x.Id) === k); set({ UnitId: k ?? "", PlotIds: [], PaymentPlanId: "", RatePerSqFt: f.RatePerSqFt || (u?.RatePerSqFt != null ? String(u.RatePerSqFt) : "") }); }
    if (kind === "plot" && k) set({ UnitId: "", PaymentPlanId: "", PlotIds: f.PlotIds.includes(k) ? f.PlotIds.filter((x) => x !== k) : [...f.PlotIds, k] });
    if (kind === "plan") set({ PaymentPlanId: k ?? "" });
    if (kind === "parkType") { const r = (freeParkingQ.data?.rates ?? []).find((x) => x.ParkingType === k) ?? null; setParkType(r); setSlotId(""); setParkRate(r?.Charge != null ? String(r.Charge) : ""); }
    if (kind === "slot") setSlotId(k ?? "");
    if (kind === "broker") set({ BrokerId: k ?? "" });
    if (kind === "coCustomer") {
      const c = (custQ.data?.rows ?? []).find((x) => String(x.Id) === k);
      const t = (v: unknown) => (v == null ? "" : String(v));
      setCo((x) => (!c ? { ...x, CustomerId: null } : { ...x, CustomerId: c.Id, Name: t(c.CustomerName), Mobile: t(c.Mobile), Email: t(c.Email), PanNo: t(c.PanNo), AadhaarNo: t(c.AadhaarNo),
        Occupation: t(c.Occupation) || x?.Occupation, DateOfBirth: c.DateOfBirth ? String(c.DateOfBirth).slice(0, 10) : x?.DateOfBirth,
        Address: t(c.CurrentAddress || c.PermanentAddress) || x?.Address, City: t(c.CurrentCity || c.PermanentCity) || x?.City,
        State: t(c.CurrentState || c.PermanentState) || x?.State, Pincode: t(c.CurrentPincode || c.PermanentPincode) || x?.Pincode }));
    }
  };
  const label = (kind: NonNullable<typeof picker>, key: string) => options[kind].find((o) => o.key === key)?.label ?? "";

  // The web wizard's steps, in its order and with its names; a plot sale has no parking.
  const STEPS = [isPlotSale ? "Project/Plots" : "Project/Unit", "Parking", "Extra Charges", "Bank/KYC", "Co-Applicant", "Attachments", "Details"];
  const goStep = (n: number, id = editId) => {
    const to = isPlotSale && n === 2 ? (step > 2 ? 1 : 3) : n;
    setStep(to);
    scrollRef.current?.scrollTo({ y: 0, animated: false });
    // How far the application got, so Resume (here and on the web) opens at that step.
    if (id && to > Number(existing.data?.CurrentStep || 1)) crmSend(`/api/crm/applications/${id}`, "PUT", { CurrentStep: to }).catch(() => null);
  };
  const next = async () => {
    if (step === 1) { const id = await submit(); if (id) goStep(2, id); return; }
    if (step === 4) {
      setStepBusy(true);
      try { await crmSend(`/api/crm/customer-bank-details/application/${editId}`, "PUT", Object.fromEntries(BANK_FIELDS.map(([k]) => [k, bank[k] == null ? "" : String(bank[k])]))); }
      catch (e) { toast.error((e as Error).message); return; }
      finally { setStepBusy(false); }
    }
    if (step === 5 && co) return toast.error("Save or cancel the co-applicant first.");
    if (step < 7) return goStep(step + 1);
    if (status === "Draft") return submitApplication();
    if (status && status !== "Cancelled" && !existing.data?.BookingId) return createBooking();
    nav.goBack();
  };
  const nextLabel = step < 7 ? "Next"
    : status === "Draft" ? (existing.data?.UnitChangeNo ? "Send Unit Change for Approval" : "Submit Application")
    : status && status !== "Cancelled" && !existing.data?.BookingId ? "Create Booking" : existing.data?.BookingId ? "Submit Edits" : "Done";
  const reached = Math.max(step, Number(existing.data?.CurrentStep) || 1);
  const shownSteps = STEPS.map((lbl, i) => ({ lbl, n: i + 1 })).filter((x) => !(isPlotSale && x.n === 2));
  const pos = shownSteps.findIndex((x) => x.n === step);
  const head = (
    <View style={{ borderBottomWidth: 1, borderBottomColor: colors.border }}>
      {editId && existing.data ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 16, paddingTop: 12 }}>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.bold, color: colors.foreground }}>{customer?.Name ?? existing.data.ApplicantName}</Text>
            <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 2 }}>
              {joinDot(existing.data.ApplicationNo, unit ? joinDot(unit.BlockName, unit.UnitName) : plots.map((x) => x.PlotNo || x.PlotName).join(", "))}
            </Text>
          </View>
          <View style={{ alignItems: "flex-end" }}>
            {Number(quote?.grandTotal) > 0 ? <Text style={{ fontSize: 15, fontFamily: fonts.heading.bold, color: colors.foreground }}>{money(quote?.grandTotal)}</Text> : null}
            {status ? <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: CRM }}>{status}</Text> : null}
          </View>
        </View>
      ) : null}
      <ScrollView ref={stripRef as never} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 16, paddingTop: 10 }}>
        {shownSteps.map(({ lbl, n }, i) => {
          const on = n === step;
          const done = !!editId && n < reached && !on;
          const reachable = n === 1 || !!editId;
          return (
            <Pressable key={lbl} disabled={!reachable} onPress={() => goStep(n)}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1,
                borderColor: on || done ? CRM : colors.border, backgroundColor: on ? CRM : done ? `${CRM}1a` : "transparent", opacity: reachable ? 1 : 0.45 }}>
              <View style={{ width: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center", backgroundColor: on ? "#ffffff33" : done ? CRM : colors.border }}>
                {done ? <Check size={11} color="#fff" /> : <Text style={{ fontSize: 10.5, fontFamily: fonts.heading.bold, color: on ? "#fff" : colors.mutedForeground }}>{i + 1}</Text>}
              </View>
              <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: on ? "#fff" : colors.foreground }}>{lbl}</Text>
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 10, gap: 6 }}>
        <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border, overflow: "hidden" }}>
          <View style={{ width: `${((pos + 1) / shownSteps.length) * 100}%`, height: 4, backgroundColor: CRM }} />
        </View>
        <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>{`Step ${pos + 1} of ${shownSteps.length} · ${STEPS[step - 1]}`}</Text>
      </View>
    </View>
  );

  return (
    <FormScaffold tone={CRM} toneInk="#fff" header={head} scrollRef={scrollRef} onSubmit={next} submitLabel={nextLabel}
      cancelLabel={step === 1 ? "Cancel" : "Back"} onCancel={() => (step === 1 ? nav.goBack() : goStep(step - 1))} submitting={busy || stepBusy}>
      {step === 1 ? (
        <>
      <FormSection title="Customer">
        <PickerRow label="Customer" required value={customer?.Name ?? ""} disabled={!!editId} onPress={() => setPicker("customer")} />
      </FormSection>
      <FormSection title="Project / Unit">
        <PickerRow label="Company" required value={label("company", f.CompanyId)} onPress={() => setPicker("company")} />
        <PickerRow label="Project" required value={label("project", f.ProjectId)} disabled={!f.CompanyId} onPress={() => setPicker("project")} />
        <PickerRow label="Block / Tower" value={label("block", f.BlockId)} placeholder="— Any —" disabled={!f.ProjectId} onPress={() => setPicker("block")} />
        {freeUnits.length ? (
          <>
            <PickerRow label="Floor" value={f.FloorNo ? `Floor ${f.FloorNo}` : ""} placeholder="— Any —" disabled={!f.ProjectId} onPress={() => setPicker("floor")} />
            <PickerRow label="Unit" value={unit ? joinDot(unit.BlockName, unit.UnitName) : ""} disabled={!f.ProjectId} onPress={() => setPicker("unit")} />
          </>
        ) : null}
        {freePlots.length ? (
          <PickerRow label="Plots" value={plots.map((p) => p.PlotNo || p.PlotName).join(", ")} disabled={!f.ProjectId} onPress={() => setPicker("plot")} />
        ) : null}
        <DateField label="Date of Apply" value={f.DateOfApply} onChange={(v: string) => set({ DateOfApply: v })} />
        <NumberField label="Rate (₹/sqft)" value={f.RatePerSqFt} onChangeText={(v) => set({ RatePerSqFt: v })} placeholder={picked?.RatePerSqFt ? String(picked.RatePerSqFt) : undefined} />
        {isPlotSale ? null : <PickerRow label="Payment Plan" required={!!picked} value={label("plan", f.PaymentPlanId)} disabled={!picked} onPress={() => setPicker("plan")} />}
      </FormSection>
      <FormSection title="Broker">
        <Chips label="Via Broker" options={["No", "Yes"] as const} value={f.ViaBroker ? "Yes" : "No"} labelOf={(v) => v}
          onChange={(v) => set(v === "Yes" ? { ViaBroker: true } : { ViaBroker: false, BrokerId: "", BrokerageRatePercent: "" })} />
        {f.ViaBroker ? (() => {
          const br = (brokersQ.data ?? []).find((b) => String(b.LHeadId) === f.BrokerId);
          const total = Number(quote?.grandTotal) || 0;
          const tier = [...(tiersQ.data ?? []).filter((t) => t.IsActive !== false)].reverse()
            .find((t) => total >= Number(t.MinDealValue) && (t.MaxDealValue == null || total < Number(t.MaxDealValue)));
          const def = tier ? Number(tier.RatePercent) : 2;
          return (
            <>
              <PickerRow label="Broker (from Broker Master)" value={br?.LHeadName ?? ""} placeholder="Select broker" onPress={() => setPicker("broker")} />
              {br ? (
                <View style={{ marginBottom: 10 }}>
                  {br.LHeadPhone ? <Kv label="Phone" value={br.LHeadPhone} /> : null}
                  {br.LHeadPan ? <Kv label="PAN" value={br.LHeadPan} /> : null}
                  {br.LHeadRera ? <Kv label="RERA No." value={br.LHeadRera} /> : null}
                  {br.LHeadPaymentTerms ? <Kv label="Payment Terms" value={br.LHeadPaymentTerms} /> : null}
                </View>
              ) : null}
              <Kv label="Default Rate (Preview)" value={`${def}%`} />
              <NumberField label="Commission Override %" value={f.BrokerageRatePercent} placeholder={String(def)} onChangeText={(v) => set({ BrokerageRatePercent: v })} />
              <Chips label="Payout Plan" options={["OneTime", "TwoPart", "AgreementOnly"] as const} value={f.BrokeragePaymentPlan as "OneTime" | "TwoPart" | "AgreementOnly"}
                onChange={(v) => set({ BrokeragePaymentPlan: v })} labelOf={(v) => (v === "OneTime" ? "One-time" : v === "TwoPart" ? "Two-part" : "Agreement-only")} />
              <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginBottom: 8 }}>
                {f.BrokeragePaymentPlan === "TwoPart" ? "Half the commission is released as soon as the Booking Amount is paid; the other half is held until the Agreement is Executed."
                  : f.BrokeragePaymentPlan === "AgreementOnly" ? "The full commission is held until the Agreement is Executed — nothing is released at booking."
                  : "The full commission is released as soon as the Booking Amount is paid — no further tranches."}
              </Text>
            </>
          );
        })() : null}
      </FormSection>
        </>
      ) : null}
      {step === 1 || step === 7 ? (
        <>
      {quote ? (
        <Section title="Price">
          <Kv label="Area" value={`${quote.areaSqFt} sq ft`} />
          <Kv label={quote.isLandSale ? "Land value" : "Unit value"} value={money(quote.unitValue)} />
          {Number(quote.totalGstAmount) > 0 ? <Kv label={`GST (${quote.gstRate}%)`} value={money(quote.totalGstAmount)} /> : null}
          {Number(quote.parkingTotal) > 0 ? <Kv label="Parking" value={money(quote.parkingTotal)} /> : null}
          {Number(quote.extraChargesTotal) > 0 ? <Kv label="Extra charges" value={money(quote.extraChargesTotal)} /> : null}
          <Kv label="Total Value" value={money(quote.grandTotal)} strong />
          {(quote.schedule ?? []).map((m: Row) => <Kv key={m.no} label={`${m.no}. ${m.name}${m.pct != null ? ` (${m.pct}%)` : ""}`} value={money(m.amount)} />)}
        </Section>
      ) : null}
      {quoteQ.error ? <Text style={{ color: colors.destructive, fontSize: 12.5, fontFamily: fonts.body.medium, marginBottom: 12 }}>{`The price could not be updated: ${(quoteQ.error as Error).message}`}</Text> : null}
        </>
      ) : null}
      {step === 2 && editId ? (
        <Section title="Parking">
          {parking.map((a, i) => (
            <View key={`${a.Kind}-${a.Id}`} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <Text style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.body.medium, color: colors.foreground }}>
                {joinDot(a.CurrentParkingType, a.SlotNo ? `Slot ${a.SlotNo}` : `× ${a.Quantity}`, money(quote?.parking?.[i]?.total ?? (Number(a.RateSnapshot) || 0) * (Number(a.Quantity) || 1)), a.Kind === "Hold" && "On hold")}
              </Text>
              <ActionKey label="Remove" outline tone={colors.destructive}
                onPress={() => stepRun(() => crmSend(a.Kind === "Hold" ? `/api/crm/parking/hold/${a.Id}` : `/api/crm/parking/${a.Id}`, "DELETE"), () => `${a.CurrentParkingType} removed`)} />
            </View>
          ))}
          {(freeParkingQ.data?.unratedTypesWithInventory ?? []).length ? (
            <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 6 }}>
              {`Slots without a price in Parking Rate Master: ${(freeParkingQ.data?.unratedTypesWithInventory ?? []).join(", ")}`}
            </Text>
          ) : null}
          {parking.length === 0 && freeParkingQ.data && (freeParkingQ.data.rates ?? []).length === 0 ? (
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>No parking is free for this unit's block. Go on to the next step.</Text>
          ) : null}
          {(freeParkingQ.data?.rates ?? []).length ? <View style={{ marginTop: 10, gap: 4 }}>
            <PickerRow label="Parking type" value={parkType?.ParkingType ?? ""} onPress={() => setPicker("parkType")} />
            {parkType?.HasSlots ? <PickerRow label="Slot" value={slotId ? `Slot ${(parkType.AvailableSlots ?? []).find((s: Row) => String(s.Id) === slotId)?.SlotNo ?? ""}` : ""} onPress={() => setPicker("slot")} /> : null}
            {parkType ? <NumberField label={parkType.NeedsRate ? "Price (required)" : "Price before GST"} value={parkRate} onChangeText={setParkRate} /> : null}
            {parkType ? <View style={{ flexDirection: "row" }}><ActionKey label={stepBusy ? "Adding…" : "Add parking"} onPress={addParking} /></View> : null}
          </View> : null}
        </Section>
      ) : null}
      {step === 3 && editId ? (
        <Section title="Extra Charges">
          {extras.map((c) => (
            <View key={c.Id} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <Text style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.body.medium, color: colors.foreground }}>{joinDot(c.Description, money(c.TotalAmount))}</Text>
              <ActionKey label="Remove" outline tone={colors.destructive}
                onPress={() => stepRun(() => crmSend(`/api/crm/extra-charges/${c.Id}`, "DELETE"), () => `${c.Description} removed`)} />
            </View>
          ))}
          <View style={{ marginTop: 10, gap: 4 }}>
            <TextField label="Description" value={extraDesc} onChangeText={setExtraDesc} />
            <NumberField label="Amount before GST" value={extraAmt} onChangeText={setExtraAmt} />
            <View style={{ flexDirection: "row" }}><ActionKey label={stepBusy ? "Adding…" : "Add extra charge"} onPress={addExtra} /></View>
          </View>
        </Section>
      ) : null}
      {step === 4 && editId ? (
        <Section title="KYC / Bank Details">
          {BANK_FIELDS.map(([k, lbl]) => (
            <TextField key={k} label={lbl} value={bank[k] == null ? "" : String(bank[k])} autoCapitalize={k === "IfscCode" || k === "PanNo" ? "characters" : "sentences"}
              keyboardType={k === "AccountNo" || k === "AadhaarNo" || k === "AnnualIncome" ? "numeric" : "default"}
              onChangeText={(v) => setBank((b) => ({ ...b, [k]: k === "IfscCode" || k === "PanNo" ? v.toUpperCase() : v }))} />
          ))}
          {bankQ.data?._prefilledFrom === "customer" ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginBottom: 8 }}>(auto-fetched from customer)</Text> : null}
        </Section>
      ) : null}
      {step === 5 && editId ? (
        <Section title={`Co-Applicants (${(coQ.data ?? []).length})`}>
          {(coQ.data ?? []).map((c) => (
            <View key={c.Id} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 6 }}>
              <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{joinDot(c.Name, c.Relation, c.Mobile)}</Text>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <ActionKey label="Edit" outline onPress={() => setCo({ ...Object.fromEntries(CO_FIELDS.map(([k]) => [k, c[k] == null ? "" : k === "DateOfBirth" ? String(c[k]).slice(0, 10) : String(c[k])])), CustomerId: c.CustomerId ?? null, Id: c.Id })} />
                <ActionKey label="Remove" outline tone={colors.destructive}
                  onPress={() => stepRun(() => crmSend(`/api/crm/co-applicants/${c.Id}`, "DELETE"), (rr) => rr?.message || `${c.Name} removed`).then(() => qc.invalidateQueries({ queryKey: ["crm-app-co-applicants"] }))} />
              </View>
            </View>
          ))}
          {co ? (
            <View style={{ marginTop: 10, gap: 4 }}>
              {/* The web's two helpers: an existing customer filled in and linked (never duplicated; the server refuses the
                  main applicant or someone already on it), and the applicant's address copied in. */}
              <PickerRow label="Existing customer (optional)" value={co.CustomerId ? String(co.Name ?? "") : ""} placeholder="— Type the details below —" onPress={() => setPicker("coCustomer")} />
              {existing.data?.CustomerAddress ? (
                <Chips label="Address" options={["Own", "Same"] as const} value={co.Address === existing.data.CustomerAddress ? "Same" : "Own"}
                  labelOf={(v) => (v === "Same" ? "Same as applicant's address" : "Own address")}
                  onChange={(v) => setCo((x) => (v === "Same" ? { ...x, Address: existing.data?.CustomerAddress ?? "", City: existing.data?.CustomerCity ?? "", State: existing.data?.CustomerState ?? "", Pincode: existing.data?.CustomerPincode ?? "" }
                    : { ...x, Address: "", City: "", State: "", Pincode: "" }))} />
              ) : null}
              {CO_FIELDS.map(([k, lbl]) => k === "DateOfBirth"
                ? <DateField key={k} label={lbl} value={String(co.DateOfBirth ?? "")} onChange={(v: string) => setCo((x) => ({ ...x, DateOfBirth: v }))} />
                : <TextField key={k} label={lbl} required={k === "Name"} value={String(co[k] ?? "")} multiline={k === "Address" || k === "Notes"}
                    autoCapitalize={k === "PanNo" ? "characters" : k === "Email" ? "none" : "sentences"}
                    keyboardType={k === "Mobile" || k === "AadhaarNo" || k === "Pincode" || k === "AnnualIncome" ? "numeric" : k === "Email" ? "email-address" : "default"}
                    onChangeText={(v) => setCo((x) => ({ ...x, [k]: k === "PanNo" ? v.toUpperCase() : v }))} />)}
              <View style={{ flexDirection: "row", gap: 8 }}>
                <ActionKey label="Cancel" outline tone={colors.mutedForeground} onPress={() => setCo(null)} />
                <ActionKey label={stepBusy ? "Saving…" : "Save co-applicant"} onPress={saveCo} />
              </View>
            </View>
          ) : (
            <View style={{ flexDirection: "row", marginTop: 10 }}>
              <ActionKey label="Add co-applicant" outline onPress={() => setCo({ ...Object.fromEntries(CO_FIELDS.map(([k]) => [k, ""])), Id: "new" })} />
            </View>
          )}
        </Section>
      ) : null}
      {step === 6 && editId ? (
        <Section title="Attachments">
          {(appDocsQ.data?.documents ?? []).map((d) => (
            <Text key={d.Id} style={{ fontSize: 13, fontFamily: fonts.body.medium, color: colors.foreground, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              {joinDot(d.DocumentType, d.FileName)}
            </Text>
          ))}
          <Chips label="Document type" options={appDocsQ.data?.standardTypes ?? []} value={docType} onChange={setDocType} labelOf={words} />
          <View style={{ flexDirection: "row" }}><ActionKey label={stepBusy ? "Uploading…" : "Upload files"} outline onPress={uploadAppDocs} /></View>
        </Section>
      ) : null}
      {step === 7 && editId ? (
        <Section title="Payment Details">
          <Kv label="Token Type" value="Amount" />
          <NumberField label="Token (Booking) Amount (₹)" value={det.TokenValue} onChangeText={(v) => setDet((d) => ({ ...d, TokenValue: v }))}
            placeholder={(() => { const pl = plans.find((x) => String(x.Id) === f.PaymentPlanId); return pl?.BookingAmount ? String(pl.BookingAmount) : undefined; })()} />
          <Chips label="Payment Mode" options={PAY_MODES} value={(det.PaymentMode || null) as PayMode | null}
            onChange={(m) => setDet((d) => ({ ...d, PaymentMode: m, ChequeNo: "", ChequeDate: "", TransactionRef: "" }))} labelOf={(m) => m} />
          {det.PaymentMode === "Cheque" ? (
            <>
              <TextField label="Cheque Number" value={det.ChequeNo} onChangeText={(v) => setDet((d) => ({ ...d, ChequeNo: v }))} />
              <DateField label="Cheque Date" value={det.ChequeDate} onChange={(v: string) => setDet((d) => ({ ...d, ChequeDate: v }))} />
            </>
          ) : det.PaymentMode && det.PaymentMode !== "Cash" ? (
            <TextField label={det.PaymentMode === "Home Loan" ? "Loan Disbursement Ref" : det.PaymentMode === "Other" ? "Reference / Details" : "Transaction Ref / UTR"}
              value={det.TransactionRef} onChangeText={(v) => setDet((d) => ({ ...d, TransactionRef: v }))} />
          ) : null}
          <RemarksField label="Notes / Remarks" value={det.Notes} onChangeText={(v) => setDet((d) => ({ ...d, Notes: v }))} />
          {status && !existing.data?.BookingId && status !== "Cancelled" ? (
            <View style={{ flexDirection: "row", marginTop: 8 }}><ActionKey outline tone={colors.destructive} label="Cancel application" onPress={() => setCancelOpen(true)} /></View>
          ) : null}
        </Section>
      ) : null}
      <NotePrompt open={cancelOpen} danger title={`Cancel ${existing.data?.ApplicationNo ?? "application"}?`}
        hint="Any unit or parking hold is released. This cannot be undone." placeholder="Remarks" submitLabel="Cancel application" busy={stepBusy}
        onSubmit={(text) => stepRun(() => crmSend(`/api/crm/applications/${editId}/cancel`, "PUT", { Remarks: text || null }), () => "Application cancelled — any unit/parking hold has been released")
          .then(() => { setCancelOpen(false); afterApp(); nav.goBack(); })}
        onClose={() => setCancelOpen(false)} />
      {error ? <Text style={{ color: colors.destructive, fontSize: 12.5, fontFamily: fonts.body.medium, marginBottom: 12 }}>{error}</Text> : null}
      <OptionPickerModal visible={!!picker} title={picker === "plot" ? "Plots (tap to add or remove)" : picker ? ({ customer: "Customer", company: "Company", project: "Project", block: "Block / Tower", floor: "Floor", unit: "Unit", plan: "Payment Plan", parkType: "Parking type", slot: "Slot", broker: "Broker", coCustomer: "Existing customer" } as Record<string, string>)[picker] : ""}
        searchable clearable={picker === "block" || picker === "floor" || picker === "coCustomer"}
        loading={picker === "customer" ? custQ.isFetching : picker === "unit" ? unitsQ.isLoading : false}
        query={picker === "customer" || picker === "coCustomer" ? custQuery : undefined} onQueryChange={picker === "customer" || picker === "coCustomer" ? setCustQuery : undefined}
        options={picker ? options[picker] : []}
        selectedKey={picker === "customer" ? (customer ? String(customer.Id) : null) : picker === "company" ? f.CompanyId : picker === "project" ? f.ProjectId : picker === "block" ? f.BlockId : picker === "floor" ? f.FloorNo : picker === "unit" ? f.UnitId : picker === "plan" ? f.PaymentPlanId : picker === "parkType" ? parkType?.ParkingType ?? null : picker === "slot" ? slotId : picker === "broker" ? f.BrokerId : picker === "coCustomer" ? (co?.CustomerId ? String(co.CustomerId) : null) : null}
        onSelect={choose} onClose={() => setPicker(null)} />
    </FormScaffold>
  );
}

// ── Welcome call checklist ───────────────────────────────────────────────────
// The web's welcome-call verification checklist (src/pages/crm/welcomeCalls/Checklist.tsx, crmWelcomeChecklist.js):
// each fact confirmed on the call is ticked (saved at once) with a remark, a mismatch is sent back for recheck and
// resolved, then the whole checklist is submitted and locked (it needs a logged "Welcomed" call), or reopened.
export function WelcomeChecklistScreen() {
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmWelcomeChecklist">>();
  const { canDoAction } = useAuth();
  const canEdit = canDoAction("crm-welcome-calls", "edit");
  const q = useQuery({ queryKey: ["crm-welcome-checklist", params.bookingId], queryFn: () => crmGet<Row>(`/api/crm/welcome-checklist/${params.bookingId}`) });
  const vc = q.data;
  const locked = !!vc?.submission?.IsLocked;
  const [busy, setBusy] = useState<string | null>(null);
  const [remarks, setRemarks] = useState<Record<string, string>>({});
  const [recheckFor, setRecheckFor] = useState<Row | null>(null);
  const run = async (key: string, fn: () => Promise<any>, done?: string) => {
    setBusy(key);
    try { await fn(); if (done) toast.success(done); setRecheckFor(null); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(null); qc.invalidateQueries({ queryKey: ["crm-welcome-checklist", params.bookingId] }); qc.invalidateQueries({ queryKey: ["crm"] }); }
  };
  const base = `/api/crm/welcome-checklist/${params.bookingId}`;
  const remarkOf = (it: Row) => remarks[it.ItemKey] ?? it.Remarks ?? "";

  if (q.isLoading) return <View style={{ flex: 1, justifyContent: "center" }}><ActivityIndicator color={colors.mutedForeground} /></View>;
  if (!vc) return <View style={{ flex: 1, padding: 16 }}><Empty text={(q.error as Error)?.message || "No checklist for this booking."} /></View>;

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 96 }}>
      <Section title={params.title || "Welcome call checklist"}>
        <Kv label="Verified" value={`${vc.checkedCount} of ${vc.totalCount}`} strong />
        {vc.openRecheckCount ? <Kv label="Open rechecks" value={String(vc.openRecheckCount)} /> : null}
        <Kv label="Status" value={locked ? `Submitted and locked${vc.submission?.SubmittedAt ? ` · ${fmtDateShort(vc.submission.SubmittedAt)}` : ""}` : "Open"} />
        {!vc.hasWelcomedCall && !locked ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 6 }}>Log a welcome call with the outcome Welcomed before submitting.</Text> : null}
      </Section>
      {(vc.sections ?? []).map((sec: Row) => (
        <Section key={sec.section} title={sec.label}>
          {(sec.items ?? []).map((it: Row) => {
            const open = it.RecheckStatus === "Open";
            return (
              <View key={it.ItemKey} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 6 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <Text style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{it.Label}</Text>
                  <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: open ? colors.destructive : it.IsChecked ? CRM : colors.mutedForeground }}>
                    {open ? "Recheck open" : it.IsChecked ? "Verified" : "To verify"}
                  </Text>
                </View>
                {open && it.RecheckReason ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.destructive }}>Recheck: {it.RecheckReason}</Text> : null}
                {canEdit && !locked ? (
                  <>
                    <TextInput value={remarkOf(it)} onChangeText={(v) => setRemarks((r) => ({ ...r, [it.ItemKey]: v }))} placeholder="Remarks"
                      placeholderTextColor={`${colors.mutedForeground}99`}
                      style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, color: colors.foreground, fontFamily: fonts.body.regular, fontSize: 13 }} />
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {open ? (
                        <ActionKey half label={busy === it.ItemKey ? "Saving…" : "Resolve"} onPress={() => run(it.ItemKey, () => crmSend(`${base}/items/${it.ItemKey}/resolve`, "POST"), "Recheck resolved — please re-verify and tick the item")} />
                      ) : (
                        <ActionKey half outline={!!it.IsChecked} label={busy === it.ItemKey ? "Saving…" : it.IsChecked ? "Untick" : "Verify"}
                          onPress={() => run(it.ItemKey, () => crmSend(`${base}/items/${it.ItemKey}`, "PUT", { IsChecked: !it.IsChecked, Remarks: remarkOf(it) }))} />
                      )}
                      {remarks[it.ItemKey] != null && remarks[it.ItemKey] !== (it.Remarks ?? "") ? (
                        <ActionKey half outline label="Save remarks" onPress={() => run(it.ItemKey, () => crmSend(`${base}/items/${it.ItemKey}`, "PUT", { IsChecked: !!it.IsChecked, Remarks: remarkOf(it) }), "Remarks saved")} />
                      ) : null}
                      {!open ? <ActionKey half outline tone={colors.destructive} label="Send for recheck" onPress={() => setRecheckFor(it)} /> : null}
                    </View>
                  </>
                ) : it.Remarks ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>Remark: {it.Remarks}</Text> : null}
              </View>
            );
          })}
        </Section>
      ))}
      {canEdit ? (
        <View style={{ flexDirection: "row", marginTop: 4 }}>
          {locked ? (
            <ActionKey outline label={busy === "reopen" ? "Reopening…" : "Reopen checklist"} onPress={() => run("reopen", () => crmSend(`${base}/reopen`, "POST"), "Checklist reopened for edits")} />
          ) : (
            <ActionKey label={busy === "submit" ? "Submitting…" : "Submit & lock"}
              onPress={() => run("submit", () => crmSend(`${base}/submit`, "POST"), "Welcome call verification submitted and locked")} />
          )}
        </View>
      ) : null}
      <NotePrompt open={!!recheckFor} danger title={`Recheck: ${recheckFor?.Label ?? ""}`} hint="The assigned salesperson is notified to correct it."
        placeholder="Describe the mismatch or conflict" submitLabel="Send for recheck" busy={busy != null}
        onSubmit={(reason) => recheckFor && run(recheckFor.ItemKey, () => crmSend(`${base}/items/${recheckFor.ItemKey}/recheck`, "POST", { Reason: reason }), "Sent for recheck — assigned salesperson notified")}
        onClose={() => setRecheckFor(null)} />
    </ScrollView>
  );
}
const fmtDateShort = (d: string) => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });

// ── Change unit (dialog) ─────────────────────────────────────────────────────
// The web booking page's Change Unit dialog (src/pages/crm/bookings/ChangeUnitDialog.tsx): pick the project and a
// free unit (crmBookings.js GET /:id/unit-change-units), see old against new and anything blocking it
// (GET /:id/unit-change-options), give the reason, start it (POST /:id/unit-change) and carry on in the buyer's new
// application. A unit change already open is continued there, or withdrawn with a reason.
export function ChangeUnitDialog({ booking, onClose }: { booking: Row; onClose: () => void }) {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const id = Number(booking.Id);
  const [projectId, setProjectId] = useState(String(booking.ProjectId ?? ""));
  const [unitId, setUnitId] = useState("");
  const [reason, setReason] = useState("");
  const [picker, setPicker] = useState<null | "project" | "unit">(null);
  const [busy, setBusy] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const projectsQ = useQuery({ queryKey: ["unit-projects"], staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/unit-master/projects") });
  const freeQ = useQuery({ queryKey: ["crm-unit-change-units", id, projectId], enabled: !!projectId, staleTime: 60_000,
    queryFn: () => crmGet<{ units: Row[]; currentUnitValue: number | null }>(`/api/crm/bookings/${id}/unit-change-units?projectId=${projectId}`) });
  const oQ = useQuery({ queryKey: ["crm-unit-change-options", id, unitId], placeholderData: (p) => p,
    queryFn: () => crmGet<Row>(`/api/crm/bookings/${id}/unit-change-options${unitId ? `?unitId=${unitId}` : ""}`) });
  const o = oQ.data;
  const cur = o?.current;
  const next = unitId && o?.next?.unitId === Number(unitId) ? o.next : null;
  const open = o?.open as { id: number; requestNo: string; status: string; applicationId: number } | null | undefined;
  const blockers: string[] = open ? [] : (o?.blockers ?? []).filter((b: string) => unitId || !/new unit|own unit|booking amount of plan|tag a company bank|no rate/i.test(b));
  const missing = open ? "" : !next ? "Pick the new unit." : blockers.length ? blockers[0] : !reason.trim() ? "Enter the reason." : "";
  const free = freeQ.data?.units ?? [];
  const refresh = () => ["crm-booking", "crm", "crm-unit-change-options", "crm-unit-change-units", "unit-master"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

  const start = async () => {
    setBusy(true);
    try {
      const d = await crmSend<Row>(`/api/crm/bookings/${id}/unit-change`, "POST", { TargetUnitId: Number(unitId), Reason: reason.trim() });
      toast.success(d?.message || "Unit change started");
      refresh(); onClose();
      if (d?.applicationId) nav.navigate("CrmApplicationForm", { applicationId: Number(d.applicationId) });
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  const row = (label: string, now: unknown, nx: unknown) => (
    <View key={label} style={{ flexDirection: "row", gap: 8, paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Text style={{ flex: 1.1, fontSize: 12, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>{label}</Text>
      <Text style={{ flex: 1, fontSize: 12, fontFamily: fonts.body.regular, color: colors.foreground }}>{String(now ?? "—")}</Text>
      <Text style={{ flex: 1, fontSize: 12, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{String(nx ?? "—")}</Text>
    </View>
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
        <View style={{ maxHeight: "92%", ...material.panel, borderRadius: 24 }}>
          <ScrollView contentContainerStyle={{ padding: 18, gap: 10 }} keyboardShouldPersistTaps="handled">
            <Text style={{ fontSize: 16, fontFamily: fonts.heading.bold, color: colors.foreground }}>Change unit</Text>
            {open ? (
              <>
                <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: colors.foreground }}>
                  {`Unit change ${open.requestNo} is ${open.status}.`}{open.status === "Draft" ? " Carry on in its application, then submit it for approval." : " It is with the approvers."}
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {open.status === "Draft" ? <ActionKey half label="Continue application" onPress={() => { onClose(); nav.navigate("CrmApplicationForm", { applicationId: open.applicationId }); }} /> : null}
                  <ActionKey half outline tone={colors.destructive} label="Withdraw" onPress={() => setWithdrawOpen(true)} />
                </View>
              </>
            ) : (
              <>
                <PickerRow label="Project" value={(projectsQ.data ?? []).find((p) => String(p.Id) === projectId)?.Name ?? booking.ProjectName ?? ""} onPress={() => setPicker("project")} />
                <PickerRow label="New unit" value={(() => { const u = free.find((x) => String(x.id) === unitId); return u ? joinDot(u.blockName, u.unitNo) : ""; })()}
                  placeholder={freeQ.isLoading ? "Loading…" : free.length ? "— Select —" : "No free unit in this project"} onPress={() => setPicker("unit")} />
                {cur && next ? (
                  <View>
                    {row("", "Now", "New")}
                    {row("Unit", joinDot(cur.blockName, cur.unitNo), joinDot(next.blockName, next.unitNo))}
                    {row("Project", cur.projectName, next.projectName)}
                    {row("Saleable area", cur.areaSqFt && `${cur.areaSqFt} sq ft`, next.areaSqFt && `${next.areaSqFt} sq ft`)}
                    {row("Rate per sq ft", money(cur.ratePerSqFt), money(next.ratePerSqFt))}
                    {row("Unit value", money(cur.totalValue), money(next.unitPrice))}
                    {row("Parking", money(cur.parkingTotal), money(next.parkingTotal))}
                    {row("Extra charges", money(cur.extraChargesTotal), money(next.extraChargesTotal))}
                    {row("GST", money(cur.gstAmount), money(next.gstAmount))}
                    {row("Price (incl. GST)", money(cur.grandTotal), money(next.grandTotal))}
                    {o?.money ? row("Received", money(o.money.Received), "moves in full") : null}
                  </View>
                ) : null}
                {blockers.map((b) => <Text key={b} style={{ fontSize: 12, fontFamily: fonts.body.medium, color: colors.destructive }}>{b}</Text>)}
                <TextField label="Reason" required value={reason} onChangeText={setReason} multiline />
                {missing ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{missing}</Text> : null}
              </>
            )}
            <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
              <ActionKey label="Close" outline tone={colors.mutedForeground} onPress={onClose} />
              {open ? null : <ActionKey label={busy ? "Starting…" : "Start unit change"} onPress={() => (missing ? toast.error(missing) : start())} />}
            </View>
          </ScrollView>
        </View>
      </View>
      <OptionPickerModal visible={!!picker} title={picker === "project" ? "Project" : "New unit"} searchable loading={picker === "unit" && freeQ.isLoading}
        options={picker === "project" ? (projectsQ.data ?? []).map((p) => ({ key: String(p.Id), label: p.Name }))
          : free.map((u) => ({ key: String(u.id), label: joinDot(u.blockName, u.unitNo), sublabel: joinDot(u.unitType, u.floorNo != null && `Floor ${u.floorNo}`, u.unitValue != null && money(u.unitValue)) }))}
        selectedKey={picker === "project" ? projectId : unitId}
        onSelect={(k) => { if (picker === "project") { setProjectId(k ?? ""); setUnitId(""); } else setUnitId(k ?? ""); setPicker(null); }}
        onClose={() => setPicker(null)} />
      <NotePrompt open={withdrawOpen} danger title={`Withdraw ${open?.requestNo ?? ""}?`} hint="The buyer stays on the current unit." placeholder="Reason" submitLabel="Withdraw" busy={busy}
        onSubmit={async (text) => {
          if (!open) return;
          setBusy(true);
          try { await crmSend(`/api/crm/bookings/unit-changes/${open.id}/withdraw`, "PUT", { reason: text }); toast.success("Unit change withdrawn"); setWithdrawOpen(false); refresh(); onClose(); }
          catch (e) { toast.error((e as Error).message); }
          finally { setBusy(false); }
        }}
        onClose={() => setWithdrawOpen(false)} />
    </Modal>
  );
}

// ── Possession & Handover (one booking) ──────────────────────────────────────
// The web's Possession & Handover record (src/pages/crm/CrmPossession.tsx): the Pre-Possession checklist, the Possession
// Notice and the Handover with its snags, each behind its own page right, each step the server's own (it refuses any
// step whose conditions are not met, with the reason). The labels and order follow the web.
const DELIVERY_MODES = ["Portal", "Email", "Post", "Courier", "InPerson"] as const;
const MODE_LABEL: Record<string, string> = { Portal: "Civilier Home", Email: "Email", Post: "Post", Courier: "Courier", InPerson: "In person" };
const PROXY_METHODS = ["Phone", "InPerson", "Email", "WhatsApp", "Other"] as const;
const CHECK_LABEL: Record<string, string> = { Pending: "Pending", InProgress: "In progress", Ready: "Ready", Blocked: "Blocked" };
const HANDOVER_NEXT: Record<string, string[]> = { Scheduled: ["SnagInspection"], SnagInspection: ["SnagPending", "Completed"], SnagPending: ["Completed"] };
const HANDOVER_LABEL: Record<string, string> = { Scheduled: "Scheduled", SnagInspection: "Inspecting", SnagPending: "Snags to fix", Completed: "Completed", Cancelled: "Cancelled" };
const HANDOVER_ACTION: Record<string, string> = { SnagInspection: "Start Inspection", SnagPending: "Inspection Done", Completed: "Complete Handover" };
const SNAG_CATEGORIES = ["Electrical", "Plumbing", "Civil", "Paint", "Carpentry", "Other"] as const;
const dayAhead = (n = 0) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const day = (d: unknown) => (d ? String(d).slice(0, 10) : "");
const showDate = (d: unknown) => (d ? new Date(String(d)).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");

export function PossessionScreen() {
  const qc = useQueryClient();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmPossession">>();
  const { canDoAction, canAccessPage } = useAuth();
  const right = (page: string, r: "create" | "edit") => canDoAction(page, r);
  const boardQ = useQuery({ queryKey: ["crm-possession", "row", params.bookingId],
    queryFn: () => crmGet<{ rows: Row[] }>(`/api/crm/pre-possession/board?bookingId=${params.bookingId}&page=1&pageSize=1`).then((d) => d.rows?.[0] ?? null) });
  const r = boardQ.data;
  const closed = r?.Stage === "Closed";
  const checkQ = useQuery({ queryKey: ["crm-possession", "check", r?.CheckId], enabled: !!r?.CheckId && canAccessPage("crm-pre-possession"), queryFn: () => crmGet<Row>(`/api/crm/pre-possession/${r!.CheckId}`) });
  const noticeQ = useQuery({ queryKey: ["crm-possession", "notice", r?.NoticeId], enabled: !!r?.NoticeId && canAccessPage("crm-possession-notice"), queryFn: () => crmGet<Row>(`/api/crm/possession-notice/${r!.NoticeId}`) });
  const hoQ = useQuery({ queryKey: ["crm-possession", "handover", r?.HandoverId], enabled: !!r?.HandoverId && canAccessPage("crm-handover"), queryFn: () => crmGet<Row>(`/api/crm/handover/${r!.HandoverId}`) });
  const staffQ = useQuery({ queryKey: ["sa-users"], queryFn: getAssignableStaff, staleTime: 5 * 60_000 });
  // A booking can have older notices and handovers; they stay on record here.
  const oldNoticesQ = useQuery({ queryKey: ["crm-possession", "notices", params.bookingId], enabled: !!r?.NoticeId && canAccessPage("crm-possession-notice"),
    queryFn: () => crmGet<{ rows?: Row[] }>(`/api/crm/possession-notice?page=1&pageSize=100&search=${encodeURIComponent(r!.BookingNo)}`).then((d) => d.rows ?? []) });
  const oldHandoversQ = useQuery({ queryKey: ["crm-possession", "handovers", params.bookingId], enabled: !!r?.HandoverId && canAccessPage("crm-handover"),
    queryFn: () => crmGet<Row[]>(`/api/crm/handover?bookingId=${params.bookingId}`).then((d) => (Array.isArray(d) ? d : [])) });
  const earlierNotices = (oldNoticesQ.data ?? []).filter((x) => x.BookingId === r?.BookingId && x.Id !== r?.NoticeId);
  const earlierHandovers = (oldHandoversQ.data ?? []).filter((x) => x.Id !== r?.HandoverId);
  const c = checkQ.data, n = noticeQ.data, h = hoQ.data?.handover, snags: Row[] = hoQ.data?.snags ?? [];
  const openSnags = snags.filter((s) => s.Status !== "Resolved").length;

  // Signed copies (the web's SignedDocuments): the booking's possession papers, uploaded by notice / handover editors.
  const docsKey = ["crm-possession", "documents", params.bookingId];
  const docsQ = useQuery({ queryKey: docsKey, queryFn: () => crmGet<{ documents: Row[]; types: string[] }>(`/api/crm/booking-documents/booking/${params.bookingId}/possession`) });
  const [docType, setDocType] = useState("");
  const [typePick, setTypePick] = useState(false);
  const [uploading, setUploading] = useState(false);
  const uploadSigned = async () => {
    const types = docsQ.data?.types ?? [];
    const pick = await DocumentPicker.getDocumentAsync({ multiple: false, copyToCacheDirectory: true });
    if (pick.canceled || !pick.assets?.length) return;
    const a = pick.assets[0];
    const fd = new FormData();
    if (a.file) fd.append("files", a.file); else fd.append("files", { uri: a.uri, name: a.name, type: a.mimeType || "application/octet-stream" } as any);
    fd.append("DocumentType", docType || types[0]);
    setUploading(true);
    try {
      const res = await fetchWithAuth(`/api/crm/booking-documents/booking/${params.bookingId}/possession-upload`, { method: "POST", body: fd });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d?.error || "Couldn't upload the file.");
      toast.success("Document uploaded");
      qc.invalidateQueries({ queryKey: docsKey });
    } catch (e) { toast.error((e as Error).message); }
    finally { setUploading(false); }
  };
  const [busy, setBusy] = useState(false);
  const [dlg, setDlg] = useState<null | "start" | "notice" | "noticeEdit" | "sent" | "dispute" | "retract" | "proxyAck" | "proxyDispute" | "schedule" | "snag" | "complete" | "cancelHo" | "ack" | "deleteNotice">(null);
  const [form, setForm] = useState<Row>({});
  const setF = (k: string, v: unknown) => setForm((x) => ({ ...x, [k]: v }));
  const run = async (fn: () => Promise<any>, done: string) => {
    setBusy(true);
    try { await fn(); toast.success(done); setDlg(null); return true; }
    catch (e) { toast.error((e as Error).message); return false; }
    finally { setBusy(false); ["crm-possession", "crm", "crm-booking", "crm-booking-life", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); }
  };
  const open = (d: NonNullable<typeof dlg>, f: Row = {}) => { setForm(f); setDlg(d); };
  const nUrl = r?.NoticeId ? `/api/crm/possession-notice/${r.NoticeId}` : "";
  const hUrl = r?.HandoverId ? `/api/crm/handover/${r.HandoverId}` : "";
  const keys = (list: (false | null | undefined | { label: string; go: () => void; danger?: boolean; outline?: boolean })[]) => {
    const l = list.filter(Boolean) as { label: string; go: () => void; danger?: boolean; outline?: boolean }[];
    return l.length ? (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
        {l.map((k) => <ActionKey key={k.label} half label={k.label} outline={k.outline || k.danger} tone={k.danger ? colors.destructive : undefined} onPress={k.go} />)}
      </View>
    ) : null;
  };

  if (boardQ.isLoading) return <View style={{ flex: 1, justifyContent: "center" }}><ActivityIndicator color={colors.mutedForeground} /></View>;
  if (!r) return <View style={{ flex: 1, padding: 16 }}><Empty text={(boardQ.error as Error)?.message || "Booking not found."} /></View>;
  const liveHo = !!r.HandoverId && r.HandoverStatus !== "Cancelled";
  const notReady = r.Stage === "NotReady" && !r.CheckId && !r.NoticeId && !r.HandoverId;
  const hold = notReady ? possHold(r) : null;
  const eligible = possEligibility(r), steps = possSteps(r), next = possNextStep(r), holds = possHandoverHolds(r);
  const here = { bookingId: r.BookingId, title: r.ApplicantName || r.BookingNo };
  const canGo = (to: PossHold["to"]) => canAccessPage({ booking: "crm-bookings", agreement: "crm-agreements", welcome: "crm-welcome-calls", payments: "crm-payments", certificates: "crm-oc-cc" }[to]);
  const goTo = (to: PossHold["to"]) => {
    if (to === "agreement") nav.navigate("CrmAgreement", here);
    else if (to === "welcome") nav.navigate("CrmWelcomeCall", here);
    else if (to === "certificates") nav.navigate("CrmOcCcBoard");
    else nav.navigate("CrmBooking", to === "payments" ? { ...here, focus: "money" } : here);
  };
  const hoActive = h && !["Completed", "Cancelled"].includes(h.Status);
  const moves = h && right("crm-handover", "edit") && !closed ? (HANDOVER_NEXT[h.Status] ?? []) : [];

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 96 }}>
      <Section title={`Possession & Handover · ${r.BookingNo}`}>
        <Text style={{ fontSize: 17, fontFamily: fonts.heading.bold, color: colors.foreground }}>{r.ApplicantName}</Text>
        <Text style={NOTE_LINE}>{joinDot(r.ProjectName, r.BlockName && `Block ${r.BlockName}`, possUnit(r), r.Mobile)}</Text>
        <StepLine steps={steps.map((x) => x.state)} caption={steps.map((x) => x.label).join(" · ")} />
        <Kv label="Stage" value={POSS_STAGE_LABEL[r.Stage] ?? r.Stage} strong />
        <Kv label="Balance due" value={Number(r.Balance) > 0 ? money(r.Balance) : "Paid in full"} strong />
        <Kv label="Booking value" value={money(r.RequiredAmount)} />
        <Kv label="Collected" value={`${money(r.Collected)}${Number(r.Collected) > Number(r.RequiredAmount) + 0.009 ? ` (${money(Number(r.Collected) - Number(r.RequiredAmount))} above booking value)` : ""}`} />
        {notReady ? <Kv label="Steps complete" value={`${eligible.filter((x) => x.ok).length} of ${eligible.length}`} /> : (
          <>
            <Kv label="Agreement" value={r.AgreementStatus || "Not started"} />
            {possNeedsCertificate(r) ? <Kv label="Certificate" value={r.Gate2_OcCcReceived ? "Issued" : "Not issued"} /> : null}
          </>
        )}
        <Text style={{ fontSize: 13, marginTop: 10, fontFamily: fonts.heading.semibold, color: next.late ? colors.destructive : colors.foreground }}>{["Completed", "Closed"].includes(r.Stage) ? next.text : `Next: ${next.text}`}</Text>
        {keys([
          hold && canGo(hold.to) && { label: hold.action, go: () => goTo(hold.to) },
          hold?.to !== "booking" && canGo("booking") && { label: "Open Booking", outline: true, go: () => goTo("booking") },
          hold?.to !== "payments" && canGo("payments") && { label: "Payments", outline: true, go: () => goTo("payments") },
        ])}
      </Section>

      {notReady ? (
        <Section title={`Steps Before Possession (${eligible.filter((x) => x.ok).length} of ${eligible.length} complete)`}>
          {eligible.map((x, i) => {
            const current = hold?.step === x.key;
            return <StepItem key={x.key} n={i + 1} title={x.label} done={x.ok} active={current} mark={x.ok ? "Done" : current ? hold!.label : "Pending"} />;
          })}
          <Text style={NOTE_LINE}>The checklist, possession notice and handover open here once these steps are complete.</Text>
        </Section>
      ) : null}

      {!notReady && (!r.DirectHandover || r.CheckId) ? <Section title="Pre-Possession Checklist">
        {!r.CheckId ? (
          <>
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>
              {closed ? "This booking is closed." : "All requirements are met. The checklist can be started."}
            </Text>
            {keys([right("crm-pre-possession", "create") && !closed && !possHold(r) && { label: "Start Checklist", go: () => open("start", { date: "" }) }])}
          </>
        ) : !canAccessPage("crm-pre-possession") ? <Text style={NOTE_LINE}>{NO_STEP}</Text> : !c ? <ActivityIndicator color={colors.mutedForeground} /> : (
          <>
            <Kv label="Status" value={CHECK_LABEL[r.CheckStatus] ?? r.CheckStatus} />
            <Kv label="Dues cleared" value={c.DuesClearedCheck ? "Automatic" : `${c.OutstandingDemandCount ?? 0} outstanding`} />
            {POSS_CHECKS.map(([k, lbl]) => (
              <Pressable key={k} disabled={!right("crm-pre-possession", "edit") || closed || busy}
                onPress={() => run(() => crmSend(`/api/crm/pre-possession/${c.Id}`, "PUT", { [k]: !c[k] }), `${lbl}: ${c[k] ? "unticked" : "ticked"}`)}
                style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                <Square size={16} color={c[k] ? CRM : colors.mutedForeground} fill={c[k] ? CRM : "transparent"} />
                <Text style={{ fontSize: 13.5, fontFamily: fonts.body.medium, color: c[k] ? colors.foreground : colors.mutedForeground }}>{lbl}</Text>
              </Pressable>
            ))}
            <Kv label="Inspection scheduled" value={showDate(c.ScheduledInspectionDate)} />
            <Kv label="Inspection completed" value={showDate(c.InspectionCompletedDate)} />
            <Kv label="Notes" value={c.Notes || "—"} />
            {keys([right("crm-pre-possession", "edit") && !closed && { label: "Edit dates & notes", outline: true,
              go: () => open("start", { edit: true, ScheduledInspectionDate: day(c.ScheduledInspectionDate), InspectionCompletedDate: day(c.InspectionCompletedDate), Notes: c.Notes ?? "" }) }])}
          </>
        )}
      </Section> : null}

      {!notReady && (!r.DirectHandover || r.NoticeId) ? <Section title="Possession Notice">
        {!r.NoticeId ? (
          <>
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{r.CheckStatus === "Ready" ? "No notice created yet." : "Available once the checklist is Ready."}</Text>
            {keys([right("crm-possession-notice", "create") && r.CheckStatus === "Ready" && !!r.Gate2_OcCcReceived && !closed && { label: "Create Notice",
              go: () => open("notice", { OfferedDate: dayAhead(), ResponseDeadline: dayAhead(15), DeliveryMode: "Courier", Notes: "" }) }])}
          </>
        ) : !canAccessPage("crm-possession-notice") ? <Text style={NOTE_LINE}>{NO_STEP}</Text> : !n ? <ActivityIndicator color={colors.mutedForeground} /> : (
          <>
            <Kv label="Notice number" value={n.NoticeNo} strong />
            <Kv label="Status" value={n.Status} />
            <Kv label="Offered on" value={showDate(n.OfferedDate)} />
            <Kv label="Respond by" value={`${showDate(n.ResponseDeadline)}${r.NoticeOverdue ? " (overdue)" : ""}`} />
            <Kv label="Delivery" value={MODE_LABEL[n.DeliveryMode] ?? n.DeliveryMode ?? "—"} />
            <Kv label="Sent on" value={showDate(n.SentAt)} />
            <Kv label="Acknowledged on" value={showDate(n.AcknowledgedAt)} />
            {n.DisputeReason ? <Kv label="Customer's objection" value={n.DisputeReason} /> : null}
            <Kv label="Notes" value={n.Notes || "—"} />
            <LinkRow icon={FileText} title="View Letter" sub={`${n.NoticeNo}.pdf`} onPress={() => openDocument(`${nUrl}/pdf`, `${n.NoticeNo}.pdf`).catch((e: Error) => toast.error(e.message))} />
            {right("crm-possession-notice", "edit") && !closed ? keys(n.Status === "Draft" ? [
              { label: "Mark as Sent", go: () => open("sent", { DeliveryMode: n.DeliveryMode || "" }) },
              { label: "Edit", outline: true, go: () => open("noticeEdit", { OfferedDate: day(n.OfferedDate), ResponseDeadline: day(n.ResponseDeadline), DeliveryMode: n.DeliveryMode || "", Notes: n.Notes || "" }) },
              { label: "Delete", danger: true, go: () => open("deleteNotice") },
            ] : n.Status === "Sent" ? [
              { label: "Acknowledge", go: () => open("ack") },
              { label: "Mark as Disputed", danger: true, go: () => open("dispute", { reason: "" }) },
              { label: "Record acknowledgement", outline: true, go: () => open("proxyAck", { ProxyMethod: "Phone", ProxyRemarks: "" }) },
              { label: "Record dispute", outline: true, go: () => open("proxyDispute", { ProxyMethod: "Phone", ProxyRemarks: "" }) },
            ] : n.Status === "Disputed" ? [{ label: "Withdraw Dispute", go: () => open("retract", { reason: "" }) }] : []) : null}
          </>
        )}
        {earlierNotices.length > 0 ? <Text style={NOTE_LINE}>{`Earlier: ${earlierNotices.map((x) => `${x.NoticeNo} (${x.Status}, ${showDate(x.OfferedDate)})`).join(" · ")}`}</Text> : null}
      </Section> : null}

      {!notReady ? <Section title="Handover">
        {!r.HandoverId || (!liveHo && r.HandoverStatus === "Cancelled") ? (
          <>
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>
              {possAtHandover(r) ? (holds.length ? `On hold: ${holds.join(", ")}.` : r.HandoverStatus === "Cancelled" ? "The last handover was cancelled. A new one can be scheduled." : "Ready to be scheduled.") : (r.DirectHandover && possHold(r)?.label) || "Available once the customer acknowledges the notice."}
            </Text>
            {keys([right("crm-handover", "create") && !liveHo && possAtHandover(r) && !closed && { label: "Schedule Handover", outline: holds.length > 0,
              go: () => (holds.length ? toast.error(`${holds.join(". ")}.`) : open("schedule", { ScheduledDate: dayAhead(7), Notes: "" })) }])}
          </>
        ) : !canAccessPage("crm-handover") ? <Text style={NOTE_LINE}>{NO_STEP}</Text> : !h ? <ActivityIndicator color={colors.mutedForeground} /> : (
          <>
            <Kv label="Status" value={HANDOVER_LABEL[h.Status] ?? h.Status} />
            <Kv label="Scheduled for" value={showDate(h.ScheduledDate)} />
            <Kv label="Handed over on" value={showDate(h.ActualHandoverDate)} />
            <Kv label="Keys handed by" value={h.KeyHandoverByName || "—"} />
            <Kv label="Final dues" value={h.FinalDuesCleared ? "Cleared" : "Not confirmed"} />
            <Kv label="Customer" value={h.CustomerAcknowledged ? "Took possession" : "Not yet"} />
            <Kv label="Notes" value={h.Notes || "—"} />
            {keys([
              ...moves.map((m) => ({ label: HANDOVER_ACTION[m], go: () => (m === "Completed"
                ? (openSnags > 0 ? toast.error("Resolve the open snags first.") : open("complete", { ActualHandoverDate: dayAhead(), KeyHandoverBy: "", FinalDuesCleared: false, CustomerAcknowledged: false }))
                : run(() => crmSend(hUrl, "PUT", { Status: m }), `Handover: ${HANDOVER_LABEL[m]}`)) })),
              hoActive && right("crm-handover", "create") && { label: "Raise Snag", outline: true, go: () => open("snag", { Category: SNAG_CATEGORIES[0], Description: "" }) },
              hoActive && right("crm-handover", "edit") && !closed && { label: "Cancel Handover", danger: true, go: () => open("cancelHo") },
            ])}
            <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground, marginTop: 14 }}>{`Snags (${snags.length})`}</Text>
            {snags.length === 0 ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>No snags raised.</Text> : snags.map((s) => (
              <View key={s.Id} style={{ paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 4 }}>
                <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{joinDot(s.Category, s.Status === "Resolved" ? "Resolved" : "Open")}</Text>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.foreground }}>{s.Description}</Text>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{joinDot(`Raised by ${s.RaisedByName || "—"}`, s.CreatedAt && showDate(s.CreatedAt), s.ResolvedByName && `Resolved by ${s.ResolvedByName}`, s.ResolvedAt && showDate(s.ResolvedAt))}</Text>
                {s.Status !== "Resolved" && right("crm-handover", "edit") ? (
                  <View style={{ flexDirection: "row" }}><ActionKey label="Mark Resolved" outline onPress={() => run(() => crmSend(`${hUrl}/snags/${s.Id}`, "PUT", { Status: "Resolved" }), "Snag resolved")} /></View>
                ) : null}
              </View>
            ))}
          </>
        )}
        {earlierHandovers.length > 0 ? <Text style={NOTE_LINE}>{`Earlier: ${earlierHandovers.map((x) => `${HANDOVER_LABEL[x.Status] ?? x.Status} (scheduled for ${showDate(x.ScheduledDate)})`).join(" · ")}`}</Text> : null}
      </Section> : null}

      {r.NoticeId ? <Section title={`Signed Documents (${(docsQ.data?.documents ?? []).length})`}>
        {(docsQ.data?.documents ?? []).length === 0 ? (
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>No signed copy uploaded yet.</Text>
        ) : (docsQ.data?.documents ?? []).map((d) => (
          <LinkRow key={d.Id} icon={FileText} title={d.DocumentType} sub={joinDot(d.FileName, d.UploadedByName || "—", fmtDate(d.CreatedAt))}
            onPress={() => openDocument(`/api/crm/booking-documents/possession-file/${d.Id}`, d.FileName || "Document").catch((e: Error) => toast.error(e.message))} />
        ))}
        {(right("crm-possession-notice", "edit") || right("crm-handover", "edit")) && !closed ? (
          <View style={{ marginTop: 10, gap: 8 }}>
            <PickerRow label="Document" value={docType || (docsQ.data?.types ?? [])[0] || ""} placeholder="Select the document" onPress={() => setTypePick(true)} />
            <View style={{ flexDirection: "row" }}><ActionKey outline label={uploading ? "Uploading…" : "Upload"} onPress={() => { if (!uploading) void uploadSigned(); }} /></View>
          </View>
        ) : null}
      </Section> : null}
      <OptionPickerModal visible={typePick} title="Document" options={(docsQ.data?.types ?? []).map((t) => ({ key: t, label: t }))} selectedKey={docType || (docsQ.data?.types ?? [])[0] || null}
        onSelect={(k) => { setDocType(k ?? ""); setTypePick(false); }} onClose={() => setTypePick(false)} />

      <Modal visible={!!dlg} transparent animationType="fade" onRequestClose={() => setDlg(null)}>
        <View style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
          <View style={{ maxHeight: "90%", ...material.panel, borderRadius: 24 }}>
            <ScrollView contentContainerStyle={{ padding: 18, gap: 8 }} keyboardShouldPersistTaps="handled">
              {dlg === "start" ? (
                <>
                  <Text style={DLG_TITLE}>{form.edit ? "Pre-Possession Checklist" : "Start Pre-Possession Checklist"}</Text>
                  <DateField label={form.edit ? "Inspection scheduled" : "Inspection scheduled for"} value={String(form.edit ? form.ScheduledInspectionDate ?? "" : form.date ?? "")} onChange={(v: string) => setF(form.edit ? "ScheduledInspectionDate" : "date", v)} />
                  {form.edit ? <DateField label="Inspection completed" value={String(form.InspectionCompletedDate ?? "")} onChange={(v: string) => setF("InspectionCompletedDate", v)} /> : null}
                  {form.edit ? <TextField label="Notes" value={String(form.Notes ?? "")} onChangeText={(v) => setF("Notes", v)} placeholder="Inspection remarks" /> : null}
                  <DlgKeys busy={busy} onClose={() => setDlg(null)} label={form.edit ? "Save" : "Start Checklist"} onOk={() => {
                    if (form.edit) {
                      if (form.InspectionCompletedDate && form.ScheduledInspectionDate && form.InspectionCompletedDate < form.ScheduledInspectionDate) return toast.error("The inspection can't be completed before it was scheduled.");
                      run(() => crmSend(`/api/crm/pre-possession/${c!.Id}`, "PUT", { ScheduledInspectionDate: form.ScheduledInspectionDate || null, InspectionCompletedDate: form.InspectionCompletedDate || null, Notes: form.Notes || null }), "Checklist saved");
                    } else run(() => crmSend("/api/crm/pre-possession", "POST", { BookingId: r.BookingId, ScheduledInspectionDate: form.date || null }), "Checklist started");
                  }} />
                </>
              ) : dlg === "notice" || dlg === "noticeEdit" ? (
                <>
                  <Text style={DLG_TITLE}>{dlg === "notice" ? "Create Possession Notice" : "Edit Possession Notice"}</Text>
                  <DateField label="Offered on" value={String(form.OfferedDate ?? "")} onChange={(v: string) => setF("OfferedDate", v)} />
                  <DateField label="Respond by" value={String(form.ResponseDeadline ?? "")} onChange={(v: string) => setF("ResponseDeadline", v)} />
                  <Chips label="Delivery" options={DELIVERY_MODES} value={(form.DeliveryMode || null) as (typeof DELIVERY_MODES)[number] | null} onChange={(m) => setF("DeliveryMode", m)} labelOf={(m) => MODE_LABEL[m]} />
                  <RemarksField label="Notes" value={String(form.Notes ?? "")} onChangeText={(v) => setF("Notes", v)} />
                  <DlgKeys busy={busy} onClose={() => setDlg(null)} label={dlg === "notice" ? "Create Notice" : "Save Changes"} onOk={() => {
                    if (form.OfferedDate && form.ResponseDeadline && form.ResponseDeadline < form.OfferedDate) return toast.error("The response deadline can't be before the offered date.");
                    if (dlg === "notice") run(() => crmSend("/api/crm/possession-notice", "POST", { ...form, BookingId: r.BookingId }), "Notice created");
                    else run(() => crmSend(nUrl, "PUT", { OfferedDate: form.OfferedDate || undefined, ResponseDeadline: form.ResponseDeadline || undefined, DeliveryMode: form.DeliveryMode || undefined, Notes: form.Notes }), "Notice saved");
                  }} />
                </>
              ) : dlg === "sent" ? (
                <>
                  <Text style={DLG_TITLE}>Mark as Sent</Text>
                  <Chips label="Sent by" required options={DELIVERY_MODES} value={(form.DeliveryMode || null) as (typeof DELIVERY_MODES)[number] | null} onChange={(m) => setF("DeliveryMode", m)} labelOf={(m) => MODE_LABEL[m]} />
                  <Text style={DLG_NOTE}>However it is delivered, the customer can read this letter and respond on their portal as soon as it is marked as sent.</Text>
                  <DlgKeys busy={busy} onClose={() => setDlg(null)} label="Mark as Sent" onOk={() => (form.DeliveryMode ? run(() => crmSend(`${nUrl}/mark-sent`, "PUT", { DeliveryMode: form.DeliveryMode }), "Notice marked as sent") : toast.error("Pick how it was sent."))} />
                </>
              ) : dlg === "deleteNotice" ? (
                <>
                  <Text style={DLG_TITLE}>Delete Draft Notice</Text>
                  <Text style={DLG_NOTE}>Delete this draft for good? A new notice can then be created for the booking.</Text>
                  <DlgKeys busy={busy} danger onClose={() => setDlg(null)} closeLabel="Keep" label="Delete" onOk={() => run(() => crmSend(nUrl, "DELETE"), "Notice deleted")} />
                </>
              ) : dlg === "ack" ? (
                <>
                  <Text style={DLG_TITLE}>Acknowledge Notice</Text>
                  <Text style={DLG_NOTE}>The customer has accepted this offer of possession. The handover can then be scheduled.</Text>
                  <DlgKeys busy={busy} onClose={() => setDlg(null)} label="Acknowledge" onOk={() => run(() => crmSend(`${nUrl}/mark-acknowledged`, "PUT"), "Notice acknowledged")} />
                </>
              ) : dlg === "dispute" || dlg === "retract" ? (
                <>
                  <Text style={DLG_TITLE}>{dlg === "dispute" ? "Mark as Disputed" : "Withdraw Dispute"}</Text>
                  <Text style={DLG_NOTE}>{dlg === "dispute" ? "The notice stays disputed until the objection is settled." : "The notice goes back to Draft so it can be revised and sent again."}</Text>
                  <TextField label={dlg === "dispute" ? "Customer's objection" : "How it was settled"} required multiline value={String(form.reason ?? "")} onChangeText={(v) => setF("reason", v)} />
                  <DlgKeys busy={busy} danger={dlg === "dispute"} onClose={() => setDlg(null)} label={dlg === "dispute" ? "Mark as Disputed" : "Back to Draft"} onOk={() => {
                    const why = String(form.reason ?? "").trim();
                    if (!why) return toast.error("Write the reason.");
                    if (dlg === "dispute") run(() => crmSend(`${nUrl}/mark-disputed`, "PUT", { DisputeReason: why }), "Notice marked as disputed");
                    else run(() => crmSend(`${nUrl}/retract-dispute`, "PUT", { RetractReason: why }), "Dispute withdrawn; the notice is back to Draft");
                  }} />
                </>
              ) : dlg === "proxyAck" || dlg === "proxyDispute" ? (
                <>
                  <Text style={DLG_TITLE}>{dlg === "proxyAck" ? "Record customer's acknowledgement" : "Record customer's dispute"}</Text>
                  <Text style={DLG_NOTE}>{dlg === "proxyAck" ? "The customer acknowledged the possession notice without using their portal." : "The customer disputed the possession notice without using their portal. Put their reason in the notes."}</Text>
                  <Chips label="How did the customer communicate?" required options={PROXY_METHODS} value={form.ProxyMethod ?? null} onChange={(m) => setF("ProxyMethod", m)} labelOf={(m) => PROXY_LABEL[m as keyof typeof PROXY_LABEL]} />
                  <TextField label="Notes for the record" required multiline placeholder={(PROXY_PLACEHOLDER as Record<string, string>)[String(form.ProxyMethod ?? "")]} value={String(form.ProxyRemarks ?? "")} onChangeText={(v) => setF("ProxyRemarks", v)} />
                  <DlgKeys busy={busy} onClose={() => setDlg(null)} label={dlg === "proxyAck" ? "Record acknowledgement" : "Record dispute"} onOk={() => {
                    if (!String(form.ProxyRemarks ?? "").trim()) return toast.error("Write the notes for the record.");
                    run(() => crmSend(`${nUrl}/${dlg === "proxyAck" ? "proxy-acknowledge" : "proxy-dispute"}`, "PUT", { ProxyMethod: form.ProxyMethod, ProxyRemarks: String(form.ProxyRemarks).trim() }),
                      dlg === "proxyAck" ? "Customer's acknowledgement recorded" : "Customer's dispute recorded");
                  }} />
                </>
              ) : dlg === "schedule" ? (
                <>
                  <Text style={DLG_TITLE}>Schedule Handover</Text>
                  <DateField label="Scheduled for" value={String(form.ScheduledDate ?? "")} onChange={(v: string) => setF("ScheduledDate", v)} />
                  <TextField label="Notes" value={String(form.Notes ?? "")} onChangeText={(v) => setF("Notes", v)} />
                  <DlgKeys busy={busy} onClose={() => setDlg(null)} label="Schedule Handover" onOk={() => run(() => crmSend("/api/crm/handover", "POST", { BookingId: r.BookingId, ScheduledDate: form.ScheduledDate || null, Notes: form.Notes || null }), "Handover scheduled")} />
                </>
              ) : dlg === "snag" ? (
                <>
                  <Text style={DLG_TITLE}>Raise Snag</Text>
                  <Chips label="Category" options={SNAG_CATEGORIES} value={form.Category ?? null} onChange={(v) => setF("Category", v)} labelOf={(v) => v} />
                  <TextField label="Defect" required multiline value={String(form.Description ?? "")} onChangeText={(v) => setF("Description", v)} />
                  <DlgKeys busy={busy} onClose={() => setDlg(null)} label="Raise Snag" onOk={() => (String(form.Description ?? "").trim()
                    ? run(() => crmSend(`${hUrl}/snags`, "POST", { Category: form.Category, Description: String(form.Description).trim() }), "Snag raised") : toast.error("Describe the defect."))} />
                </>
              ) : dlg === "cancelHo" ? (
                <>
                  <Text style={DLG_TITLE}>Cancel Handover</Text>
                  <Text style={DLG_NOTE}>This handover can't be resumed; a new one would have to be scheduled.</Text>
                  <DlgKeys busy={busy} danger onClose={() => setDlg(null)} closeLabel="Keep" label="Cancel Handover" onOk={() => run(() => crmSend(hUrl, "PUT", { Status: "Cancelled" }), "Handover cancelled")} />
                </>
              ) : dlg === "complete" ? (
                <>
                  <Text style={DLG_TITLE}>Complete Handover</Text>
                  <Text style={DLG_NOTE}>The permanent record of the key handover. Every item is required.</Text>
                  <DateField label="Handed over on" required value={String(form.ActualHandoverDate ?? "")} onChange={(v: string) => setF("ActualHandoverDate", v)} />
                  <Chips label="Keys handed by" required options={(staffQ.data ?? []).map((u) => String(u.Id))} value={form.KeyHandoverBy || null}
                    onChange={(v) => setF("KeyHandoverBy", v)} labelOf={(v) => (staffQ.data ?? []).find((u) => String(u.Id) === v)?.Name ?? v} />
                  {([["FinalDuesCleared", "Every final due is cleared: no payment demand remains on this booking."], ["CustomerAcknowledged", "The customer took possession and received the keys."]] as const).map(([k, text]) => (
                    <Pressable key={k} onPress={() => setF(k, !form[k])} style={{ flexDirection: "row", gap: 10, alignItems: "flex-start", padding: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border }}>
                      <Square size={16} color={form[k] ? CRM : colors.mutedForeground} fill={form[k] ? CRM : "transparent"} />
                      <Text style={{ flex: 1, fontSize: 13, fontFamily: fonts.body.regular, color: colors.foreground }}>{text}</Text>
                    </Pressable>
                  ))}
                  <DlgKeys busy={busy} onClose={() => setDlg(null)} label="Complete Handover" onOk={() => {
                    if (!form.ActualHandoverDate) return toast.error("Enter the handover date.");
                    if (form.ActualHandoverDate > dayAhead()) return toast.error("The handover date can't be in the future.");
                    if (!form.KeyHandoverBy) return toast.error("Select who handed over the keys.");
                    if (!form.FinalDuesCleared) return toast.error("Confirm that every final due is cleared.");
                    if (!form.CustomerAcknowledged) return toast.error("Confirm that the customer took possession.");
                    void run(() => crmSend(hUrl, "PUT", { Status: "Completed", ActualHandoverDate: form.ActualHandoverDate, KeyHandoverBy: Number(form.KeyHandoverBy), FinalDuesCleared: true, CustomerAcknowledged: true }), "Handover completed").then((ok) => {
                      if (ok && canAccessPage("crm-service-tickets")) Alert.alert("Handover completed", "Raise after-sales service tickets for any warranty or follow-up issue.", [
                        { text: "Close", style: "cancel" }, { text: "Go to Service Tickets", onPress: () => nav.navigate("CrmRegister", { register: "service-tickets" }) }]);
                    });
                  }} />
                </>
              ) : null}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </ScrollView>
  );
}
const NO_STEP = "You don't have access to this step.";
const NOTE_LINE = { fontSize: 12.5, marginTop: 6, fontFamily: fonts.body.regular, color: colors.mutedForeground } as const;
const DLG_TITLE = { fontSize: 16, fontFamily: fonts.heading.bold, color: colors.foreground } as const;
const DLG_NOTE = { fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground } as const;
function DlgKeys({ busy, danger, label, closeLabel = "Cancel", onOk, onClose }: { busy: boolean; danger?: boolean; label: string; closeLabel?: string; onOk: () => void; onClose: () => void }) {
  return (
    <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
      <ActionKey label={closeLabel} outline tone={colors.mutedForeground} onPress={onClose} />
      <ActionKey label={busy ? "Saving…" : label} tone={danger ? colors.destructive : undefined} onPress={() => { if (!busy) onOk(); }} />
    </View>
  );
}

// ── Generate invoice (dialog) ────────────────────────────────────────────────
// The web's Generate invoice dialog for one booking (src/pages/crm/invoices/GenerateInvoiceDialog.tsx): milestones whose
// demand is raised and not yet invoiced (POST /bookings/invoices/bulk-generate), an on-account deposit not yet invoiced,
// a Maintenance or Other invoice (POST /bookings/:id/invoices, number automatic, by prefix or exact), and for a
// Non-invoice customer one final invoice once everything is paid (POST /:id/invoices/final).
type InvKind = "Milestone" | "OnAccount" | "Maintenance" | "Other";
export function GenerateInvoiceDialog({ bookingId, onClose }: { bookingId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const detailQ = useQuery({ queryKey: ["crm-booking", bookingId], queryFn: () => crmGet<Row>(`/api/crm/bookings/${bookingId}`) });
  const oaQ = useQuery({ queryKey: ["crm-booking-oa", bookingId], queryFn: () => crmGet<{ payments: Row[] }>(`/api/crm/payments/booking/${bookingId}/on-account`) });
  const invQ = useQuery({ queryKey: ["crm-booking-invoices", bookingId], queryFn: () => crmGet<Row[]>(`/api/crm/bookings/${bookingId}/invoices`) });
  const milestones: Row[] = detailQ.data?.milestones ?? [];
  const invoices = invQ.data ?? [];
  const live = (inv: Row) => inv.Status !== "Void";
  const ready = milestones.filter((m) => m.Status !== "Waived" && !invoices.some((inv) => inv.MilestoneId === m.Id && live(inv)) && m.DemandStatus !== "Pending");
  const deposits = (oaQ.data?.payments ?? []).filter((p) => p.InvoiceId == null && p.Status !== "Applied" && p.Status !== "PartiallyApplied" && !invoices.some((inv) => inv.OnAccountPaymentId === p.Id && live(inv)));
  const outstanding = milestones.filter((m) => m.Status !== "Paid" && m.Status !== "Waived" && Number(m.AmountDue || 0) - Number(m.AmountPaid || 0) > 0);
  const nonInvoice = detailQ.data?.customer?.InvoiceMode === "NonInvoice";
  const finalInv = invoices.find((inv) => inv.InvoiceType === "Final" && live(inv));
  const finalDue = nonInvoice && !finalInv && milestones.length > 0 && outstanding.length === 0 && !milestones.some((m) => m.Status !== "Paid" && m.Status !== "Waived");

  const [kind, setKind] = useState<InvKind>("Milestone");
  const [ticked, setTicked] = useState<number[]>([]);
  const [deposit, setDeposit] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(new Date().toLocaleDateString("en-CA"));
  const [desc, setDesc] = useState("");
  const [numMode, setNumMode] = useState<"auto" | "prefix" | "custom">("auto");
  const [numText, setNumText] = useState("");
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const done = () => { ["crm-booking-invoices", "crm-booking", "crm", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); onClose(); };
  const unlinked = (kind === "Maintenance" || kind === "Other") && outstanding.length > 0;

  const generate = async () => {
    setBusy(true);
    try {
      if (kind === "Milestone") {
        if (!ticked.length) throw new Error("Tick the milestones to invoice.");
        const d = await crmSend<{ succeeded: Row[]; skipped: Row[] }>("/api/crm/bookings/invoices/bulk-generate", "POST", { items: ticked.map((milestoneId) => ({ bookingId, milestoneId })) });
        if (d.succeeded?.length) toast.success(d.succeeded.length === 1 ? `Invoice ${d.succeeded[0].InvoiceNo} generated` : `${d.succeeded.length} invoices generated`);
        if (d.skipped?.length) toast.error(`${d.skipped.length} not generated: ${d.skipped.map((x) => x.reason).join("; ")}`);
        if (d.succeeded?.length) done();
        return;
      }
      if (kind === "OnAccount" && !deposit) throw new Error("Pick the deposit to invoice.");
      if (kind !== "OnAccount" && !(Number(amount) > 0)) throw new Error("Enter the amount.");
      if (numMode !== "auto" && !numText.trim()) throw new Error(numMode === "prefix" ? "Enter the prefix." : "Enter the invoice number.");
      if (unlinked && !ack) throw new Error("Confirm this invoice does not settle the plan's outstanding amount.");
      const body: Row = { InvoiceType: kind, Description: desc, InvoicePrefix: numMode === "prefix" ? numText.trim() : undefined, CustomInvoiceNo: numMode === "custom" ? numText.trim() : undefined };
      if (kind === "OnAccount") body.OnAccountPaymentId = Number(deposit);
      else { body.Amount = parseFloat(amount); body.InvoiceDate = date; }
      const d = await crmSend<Row>(`/api/crm/bookings/${bookingId}/invoices`, "POST", body);
      toast.success(`Invoice ${d?.InvoiceNo ?? ""} generated`);
      done();
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  const generateFinal = async () => {
    setBusy(true);
    try { const d = await crmSend<Row>(`/api/crm/bookings/${bookingId}/invoices/final`, "POST"); toast.success(d?.message || "Final invoice generated"); done(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  const kinds: InvKind[] = ["Milestone", ...(deposits.length ? ["OnAccount" as const] : []), "Maintenance", "Other"];

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
        <View style={{ maxHeight: "92%", ...material.panel, borderRadius: 24 }}>
          <ScrollView contentContainerStyle={{ padding: 18, gap: 10 }} keyboardShouldPersistTaps="handled">
            <Text style={DLG_TITLE}>Generate invoice</Text>
            {detailQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : nonInvoice ? (
              <>
                <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>This customer takes one final invoice</Text>
                <Text style={DLG_NOTE}>{finalInv ? `Final invoice ${finalInv.InvoiceNo} is generated.` : finalDue ? "Everything is paid: the final invoice can be generated." : "One final invoice for what is due is generated once everything is paid."}</Text>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <ActionKey label="Close" outline tone={colors.mutedForeground} onPress={onClose} />
                  {finalDue ? <ActionKey label={busy ? "Generating…" : "Generate final invoice"} onPress={generateFinal} /> : null}
                </View>
              </>
            ) : finalInv ? (
              <>
                <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{`This booking is invoiced by final invoice ${finalInv.InvoiceNo}`}</Text>
                <Text style={DLG_NOTE}>Void it first if milestone invoices are needed, so nothing is invoiced twice.</Text>
                <View style={{ flexDirection: "row" }}><ActionKey label="Close" outline tone={colors.mutedForeground} onPress={onClose} /></View>
              </>
            ) : (
              <>
                <Chips label="What to invoice" options={kinds} value={kind} onChange={setKind}
                  labelOf={(k) => (k === "Milestone" ? `Milestones (${ready.length})` : k === "OnAccount" ? `On-account deposit (${deposits.length})` : k)} />
                {kind === "Milestone" ? (ready.length === 0 ? <Text style={DLG_NOTE}>No milestone is due for invoicing. Raise its demand first.</Text> : ready.map((m) => {
                  const on = ticked.includes(m.Id);
                  return (
                    <Pressable key={m.Id} onPress={() => setTicked((t) => (on ? t.filter((x) => x !== m.Id) : [...t, m.Id]))}
                      style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: on ? CRM : colors.border }}>
                      <Square size={16} color={on ? CRM : colors.mutedForeground} fill={on ? CRM : "transparent"} />
                      <Text style={{ flex: 1, fontSize: 13, fontFamily: fonts.body.medium, color: colors.foreground }}>{`${m.MilestoneNo}. ${m.MilestoneName}`}</Text>
                      <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{money(m.AmountDue)}</Text>
                    </Pressable>
                  );
                })) : kind === "OnAccount" ? (
                  <Chips label="Deposit" options={deposits.map((p) => String(p.Id))} value={deposit} onChange={setDeposit}
                    labelOf={(v) => { const p = deposits.find((x) => String(x.Id) === v); return p ? `${p.ReceiptNo} · ${money(p.Amount)}` : v; }} />
                ) : (
                  <>
                    <NumberField label="Amount" required value={amount} onChangeText={setAmount} />
                    <DateField label="Invoice date" value={date} onChange={(v: string) => setDate(v)} />
                  </>
                )}
                {kind !== "Milestone" ? (
                  <>
                    <TextField label="Description" value={desc} onChangeText={setDesc} />
                    <Chips label="Invoice number" options={["auto", "prefix", "custom"] as const} value={numMode} onChange={setNumMode}
                      labelOf={(m) => (m === "auto" ? "Automatic" : m === "prefix" ? "With a prefix" : "Exact number")} />
                    {numMode !== "auto" ? <TextField label={numMode === "prefix" ? "Prefix" : "Invoice number"} value={numText} onChangeText={setNumText} autoCapitalize="characters" /> : null}
                  </>
                ) : null}
                {unlinked ? (
                  <Pressable onPress={() => setAck(!ack)} style={{ flexDirection: "row", gap: 10, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: "#f59e0b80" }}>
                    <Square size={16} color={ack ? CRM : colors.mutedForeground} fill={ack ? CRM : "transparent"} />
                    <Text style={{ flex: 1, fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.foreground }}>
                      {`This invoice is not linked to the payment plan, which still has ${money(outstanding.reduce((s, m) => s + Number(m.AmountDue || 0) - Number(m.AmountPaid || 0), 0))} outstanding. It does not settle that.`}
                    </Text>
                  </Pressable>
                ) : null}
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <ActionKey label="Cancel" outline tone={colors.mutedForeground} onPress={onClose} />
                  <ActionKey label={busy ? "Generating…" : "Generate"} onPress={generate} />
                </View>
              </>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// ── Customer search picker ────────────────────────────────────────────────────
// Used by resale and ownership-change forms to pick the new buyer/owner.
// Calls GET /api/crm/customers?search=q (requires crm-customers or crm-resales view right).
export function CustomerSearchPicker({ label, value, onChange, excludeId }: {
  label: string;
  value: Row | null;
  onChange: (c: Row | null) => void;
  excludeId?: number;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const search = useCallback((q: string) => {
    if (q.trim().length < 2) { setResults([]); return; }
    setLoading(true);
    crmGet<Row[]>(`/api/crm/customers?search=${encodeURIComponent(q.trim())}`)
      .then((rows) => setResults(Array.isArray(rows) ? rows.slice(0, 10) : []))
      .catch(() => setResults([]))
      .finally(() => setLoading(false));
  }, []);

  const onType = (t: string) => {
    setQuery(t);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => search(t), 350);
  };

  const pick = (r: Row) => { onChange(r); setOpen(false); setQuery(""); setResults([]); };
  const clear = () => { onChange(null); };

  return (
    <View style={{ marginBottom: 14 }}>
      <Text style={{ color: colors.mutedForeground, fontSize: 13, fontFamily: fonts.body.medium, marginBottom: 6 }}>{label}</Text>
      {value ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
          <User size={15} color={CRM} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: 13.5, fontFamily: fonts.body.medium, color: colors.foreground }} numberOfLines={1}>{value.CustomerName}</Text>
            <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }} numberOfLines={1}>{[value.CustomerNo, value.Mobile].filter(Boolean).join(" · ")}</Text>
          </View>
          <TouchableOpacity onPress={clear} hitSlop={8}>
            <Text style={{ fontSize: 13, color: colors.destructive, fontFamily: fonts.body.medium }}>✕</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity onPress={() => setOpen(true)} style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card }}>
          <Search size={15} color={colors.mutedForeground} />
          <Text style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>Search by name or mobile…</Text>
        </TouchableOpacity>
      )}
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable style={{ flex: 1, ...material.scrim }} onPress={() => setOpen(false)}>
          <Pressable onPress={() => {}} style={{ margin: 24, marginTop: 80, ...material.panel, borderRadius: 24, maxHeight: "70%" }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 12, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <Search size={16} color={colors.mutedForeground} />
              <TextInput autoFocus value={query} onChangeText={onType} placeholder="Name or mobile number…"
                placeholderTextColor={`${colors.mutedForeground}99`}
                style={{ flex: 1, fontSize: 14, fontFamily: fonts.body.regular, color: colors.foreground }} />
              {loading ? <ActivityIndicator size="small" color={colors.mutedForeground} /> : null}
            </View>
            <ScrollView keyboardShouldPersistTaps="handled">
              {results.length === 0 && query.trim().length >= 2 && !loading ? (
                <Text style={{ padding: 16, fontSize: 13, color: colors.mutedForeground, fontFamily: fonts.body.regular, textAlign: "center" }}>No customers found</Text>
              ) : null}
              {results.filter((r) => !excludeId || Number(r.Id) !== excludeId).map((r) => (
                <TouchableOpacity key={r.Id} onPress={() => pick(r)} style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 14, borderTopWidth: 1, borderTopColor: colors.border }}>
                  <User size={14} color={CRM} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontSize: 13.5, fontFamily: fonts.body.medium, color: colors.foreground }} numberOfLines={1}>{r.CustomerName}</Text>
                    <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }} numberOfLines={1}>{[r.CustomerNo, r.Mobile, r.PanNo].filter(Boolean).join(" · ")}</Text>
                  </View>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

// ── Resale / Buy-back dialog ─────────────────────────────────────────────────
// Opens from the booking detail's After-sales section (crm-resales create right).
// Sends POST /api/crm/resales/deal.
export function ResaleDealDialog({ bookingId, sellerId, onClose }: {
  bookingId: number;
  sellerId?: number;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<"Resale" | "BuyBack">("Resale");
  const [buyer, setBuyer] = useState<Row | null>(null);
  const [agreed, setAgreed] = useState("");
  const [fee, setFee] = useState("");
  const [tds, setTds] = useState("");
  const [bbGst, setBbGst] = useState("");
  const [stamp, setStamp] = useState("");
  const [resaleDate, setResaleDate] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (kind === "Resale" && !buyer) return toast.error("Choose the new buyer");
    if (!(parseFloat(agreed) > 0)) return toast.error(kind === "BuyBack" ? "Enter the buy-back price" : "Enter the agreed value");
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        FromBookingId: bookingId, Kind: kind, AgreedValue: parseFloat(agreed),
        ...(kind === "Resale" ? { ToCustomerId: buyer!.Id } : {}),
        ...(fee.trim() && kind === "Resale" ? { DeveloperFeeAmount: parseFloat(fee) } : {}),
        ...(tds.trim() && kind === "BuyBack" ? { TdsAmount: parseFloat(tds) } : {}),
        ...(bbGst.trim() && kind === "BuyBack" ? { BuyBackGstAmount: parseFloat(bbGst) } : {}),
        ...(stamp.trim() && kind === "BuyBack" ? { StampDutyAmount: parseFloat(stamp) } : {}),
        ...(resaleDate.trim() ? { ResaleDate: resaleDate } : {}),
        ...(notes.trim() ? { Notes: notes.trim() } : {}),
      };
      const r = await crmSend("/api/crm/resales/deal", "POST", body) as Row;
      toast.success(r?.message ?? "Case opened");
      onClose();
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
        <View style={{ maxHeight: "92%", ...material.panel, borderRadius: 24 }}>
          <ScrollView contentContainerStyle={{ padding: 18, gap: 4 }} keyboardShouldPersistTaps="handled">
            <Text style={{ fontSize: 16, fontFamily: fonts.heading.bold, color: colors.foreground, marginBottom: 10 }}>Resale / Buy-back</Text>
            <Chips label="Type" options={["Resale", "BuyBack"] as const} value={kind} onChange={(v) => { setKind(v); setBuyer(null); }}
              labelOf={(v) => v === "BuyBack" ? "Buy-back (we buy it back)" : "Resale (new buyer)"} />
            {kind === "Resale" ? (
              <CustomerSearchPicker label="New buyer *" value={buyer} onChange={setBuyer} excludeId={sellerId} />
            ) : null}
            <NumberField label={kind === "BuyBack" ? "Buy-back price (₹) *" : "Agreed value (₹) *"} value={agreed} onChangeText={setAgreed} />
            {kind === "Resale" ? (
              <NumberField label="Developer fee (₹)" value={fee} onChangeText={setFee} />
            ) : (
              <>
                <NumberField label="TDS amount (₹)" value={tds} onChangeText={setTds} />
                <NumberField label="Buy-back GST (₹)" value={bbGst} onChangeText={setBbGst} />
                <NumberField label="Stamp duty (₹)" value={stamp} onChangeText={setStamp} />
              </>
            )}
            <DateField label="Transaction date" value={resaleDate} onChange={setResaleDate} />
            <RemarksField label="Notes" value={notes} onChangeText={setNotes} />
            <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
              <ActionKey label="Close" outline tone={colors.mutedForeground} onPress={onClose} />
              <ActionKey label={busy ? "Opening…" : "Open case"} onPress={submit} />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// ── Auto Project Setup ────────────────────────────────────────────────────────
// The web's Auto Project Setup page: company picker, project picker, then the status of blocks/units/plots.
// Navigation buttons go into the relevant setup registers so the user can create or fix items in-app.
// GET /api/business/dropdown, GET /api/crm/project-auto-setup/status?projectId=X.
export function CrmAutoProjectSetupScreen() {
  const nav = useNavigation<Nav>();
  const { canAccessPage } = useAuth();
  const bizQ = useQuery({ queryKey: ["business-dropdown"], staleTime: 5 * 60_000,
    queryFn: () => crmGet<{ companies: { id: number; name: string }[]; projects: { id: number; name: string; companyId: number }[] }>("/api/business/dropdown") });
  const companies: { id: number; name: string }[] = bizQ.data?.companies ?? [];
  const allProjects: { id: number; name: string; companyId: number }[] = bizQ.data?.projects ?? [];
  const [companyId, setCompanyId] = useState<string>("");
  const [projectId, setProjectId] = useState<string>("");
  const [compPick, setCompPick] = useState(false);
  const [projPick, setProjPick] = useState(false);
  const projects = allProjects.filter((p) => !companyId || String(p.companyId) === companyId);
  const statusQ = useQuery({ queryKey: ["auto-setup-status", projectId], enabled: !!projectId,
    queryFn: () => crmGet<{ blocks: number; units: number; plots: number; blocksSetUp: number; unitsSetUp: number; plotsSetUp: number }>(`/api/crm/project-auto-setup/status?projectId=${projectId}`) });
  const st = statusQ.data;
  const goSetup = (register: string) => () => nav.navigate("CrmRegister", { register });
  const canManage = canAccessPage("crm-auto-project-setup");

  const statRow = (label: string, done: number | undefined, total: number | undefined, register: string) => (
    <View key={label} style={{ flexDirection: "row", alignItems: "center", paddingVertical: 12, borderTopWidth: 1, borderTopColor: colors.border, gap: 10 }}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{label}</Text>
        {done != null && total != null ? (
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{done} of {total} set up</Text>
        ) : null}
      </View>
      {canManage ? (
        <TouchableOpacity onPress={goSetup(register)} style={{ paddingHorizontal: 14, paddingVertical: 7, borderRadius: 10, backgroundColor: `${CRM}18`, borderWidth: 1, borderColor: `${CRM}40` }}>
          <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: CRM }}>Manage</Text>
        </TouchableOpacity>
      ) : null}
    </View>
  );

  return (
    <ScrollView contentContainerStyle={{ padding: 16 }} keyboardShouldPersistTaps="handled">
      <Section title="Company & Project">
        <PickerRow label="Company" value={companies.find((c) => String(c.id) === companyId)?.name ?? ""}
          placeholder={bizQ.isLoading ? "Loading…" : "Select company (optional)"}
          onPress={() => setCompPick(true)} />
        <PickerRow label="Project" required value={allProjects.find((p) => String(p.id) === projectId)?.name ?? ""}
          placeholder={bizQ.isLoading ? "Loading…" : projects.length === 0 && companyId ? "No projects for this company" : "Select project"}
          onPress={() => setProjPick(true)} />
      </Section>

      {projectId ? (
        <Section title="Setup status">
          {statusQ.isLoading ? (
            <ActivityIndicator color={colors.mutedForeground} style={{ paddingVertical: 16 }} />
          ) : statusQ.isError ? (
            <Text style={{ fontSize: 12.5, color: colors.destructive }}>{(statusQ.error as Error).message || "Couldn't load status"}</Text>
          ) : st ? (
            <View style={{ borderRadius: 12, borderWidth: 1, borderColor: colors.border, overflow: "hidden" }}>
              {statRow("Blocks", st.blocksSetUp, st.blocks, "setup-blocks")}
              {statRow("Units", st.unitsSetUp, st.units, "setup-units")}
              {statRow("Plots", st.plotsSetUp, st.plots, "setup-plots")}
            </View>
          ) : null}
        </Section>
      ) : (
        <View style={{ alignItems: "center", paddingVertical: 32, gap: 8 }}>
          <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>Select a project to view its setup status</Text>
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, textAlign: "center", maxWidth: 300 }}>
            Then use the Manage buttons to open the setup registers for Blocks, Units, and Plots directly in the app.
          </Text>
        </View>
      )}

      <OptionPickerModal visible={compPick} searchable title="Company"
        options={[{ key: "", label: "All companies" }, ...companies.map((c) => ({ key: String(c.id), label: c.name }))]}
        selectedKey={companyId} onSelect={(k) => { setCompanyId(k ?? ""); setProjectId(""); setCompPick(false); }}
        onClose={() => setCompPick(false)} />
      <OptionPickerModal visible={projPick} searchable title="Project"
        options={projects.map((p) => ({ key: String(p.id), label: p.name }))}
        selectedKey={projectId} onSelect={(k) => { setProjectId(k ?? ""); setProjPick(false); }}
        onClose={() => setProjPick(false)} />
    </ScrollView>
  );
}

// ── Booking Reminders ──────────────────────────────────────────────────────────────────────────────────────────────
// Shows this booking's active reminders (name, reminder number, last sent, escalated), the current pause if any,
// and Pause / Resume actions — the same routes and logic as the web's BookingReminders (CrmReminderSetup.tsx).
// Renders nothing when no reminders are running or paused for this booking.
const API_REM = "/api/crm/reminders";
const fmtReminderTime = (d: unknown): string => {
  if (!d) return "—";
  const dt = new Date(String(d));
  if (isNaN(dt.getTime())) return "—";
  return dt.toLocaleDateString("en-IN", { day: "2-digit", month: "short" }) + " " +
    dt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
};

export function BookingRemindersSection({ bookingId, canEdit, bookingNo, noSendKey }: { bookingId: number; canEdit: boolean; bookingNo?: string; /** The page has its own "Send reminder". */ noSendKey?: boolean }) {
  const b = useBrand();
  const qc = useQueryClient();
  const [pausing, setPausing] = useState(false);
  const [reason, setReason] = useState("");
  const [hasEndDate, setHasEndDate] = useState(false);
  const [until, setUntil] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);

  const liveQ = useQuery<{ rows: Row[] }>({
    queryKey: ["crm-reminder-live", bookingId],
    queryFn: () => crmGet(`${API_REM}/live?bookingId=${bookingId}`),
    enabled: bookingId > 0,
    retry: false,
  });
  const pausesQ = useQuery<{ rows: Row[] }>({
    queryKey: ["crm-reminder-pauses", bookingId],
    queryFn: () => crmGet(`${API_REM}/pauses?bookingId=${bookingId}`),
    enabled: bookingId > 0,
    retry: false,
  });

  const recentQ = useQuery<{ rows: RecentSend[] }>({
    queryKey: ["crm-reminder-recent", bookingId],
    queryFn: () => crmGet(`${API_REM}/recent?bookingId=${bookingId}`),
    enabled: bookingId > 0,
    retry: false,
  });
  const lastSend = recentQ.data?.rows?.[0];
  const loading = liveQ.isLoading || pausesQ.isLoading;
  const live: Row[] = liveQ.data?.rows ?? [];
  const activePause: Row | undefined = (pausesQ.data?.rows ?? []).find((p: Row) => p.IsLive);

  // Don't render until we know there is something to show; silently handle query errors.
  if (loading || (!live.length && !activePause && !canEdit)) return null;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["crm-reminder-live", bookingId] });
    qc.invalidateQueries({ queryKey: ["crm-reminder-pauses", bookingId] });
  };

  const doPause = async () => {
    if (busy) return;
    if (!reason.trim()) { toast.error("Say why the reminders are paused."); return; }
    setBusy(true);
    try {
      await crmSend(`${API_REM}/pauses`, "POST", { BookingId: bookingId, RuleId: null, Reason: reason, PausedUntil: (hasEndDate && until) || null });
      toast.success("Reminders paused");
      setPausing(false); setReason(""); setHasEndDate(false); setUntil("");
      refresh();
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  const doResume = async () => {
    if (!activePause || busy) return;
    setBusy(true);
    try {
      await crmSend(`${API_REM}/pauses/${activePause.Id}/end`, "PUT");
      toast.success("Reminders resumed");
      refresh();
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  const cancelPause = () => { if (busy) return; setPausing(false); setReason(""); setHasEndDate(false); setUntil(""); };
  const sendKey = canEdit && !noSendKey ? (
    <View style={{ flexDirection: "row", marginTop: 8 }}>
      <ActionKey outline label="Send reminder" icon={BellRing} onPress={() => setSending(true)} />
    </View>
  ) : null;

  const noRight = bookingNo ? (
    <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textFaint }}>{bookingNo}</Text>
  ) : undefined;

  return (
    <Section title="Reminders" icon={BellRing} right={noRight}>
      {sending ? <SendReminderSheet bookingId={bookingId} onClose={() => setSending(false)} /> : null}
      {!live.length && !activePause ? (
        <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>No automatic reminder is running for this booking.</Text>
      ) : null}
      {lastSend ? (
        <Text style={{ fontSize: 12, fontFamily: lastSend.Today ? fonts.body.medium : fonts.body.regular, color: lastSend.Today ? b.textPrimary : b.textSecondary, marginBottom: 4 }}>
          {`Last reminded: ${recentLine(lastSend)}${lastSend.Today ? " (today)" : ""}`}
        </Text>
      ) : null}
      {/* Active pause banner */}
      {activePause ? (
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 10,
          backgroundColor: b.warningSoft, borderRadius: 10, padding: 12, marginBottom: 4 }}>
          <Pause size={14} color={b.warning} style={{ marginTop: 2 }} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.warning }}>
              {"Paused"}{activePause.PausedUntil ? ` until ${fmtDate(String(activePause.PausedUntil))}` : " indefinitely"}
            </Text>
            {activePause.Reason ? (
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.warning, marginTop: 3 }}>
                {String(activePause.Reason)}
              </Text>
            ) : null}
            {activePause.PausedByName ? (
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textFaint, marginTop: 3 }}>
                {"Paused by "}{String(activePause.PausedByName)}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}

      {/* One row per running reminder rule */}
      {live.map((x: Row, i: number) => (
        <View key={`${x.RuleId}-${x.EntityKey}`}
          style={{ paddingVertical: 10, borderTopWidth: i === 0 && !activePause ? 0 : 1, borderTopColor: colors.border }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
              {String(x.RuleName || "Reminder")}
            </Text>
            <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: b.accentSoft }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.accent, fontVariant: ["tabular-nums"] }}>
                {"Reminder #"}{x.ReminderNo ?? "—"}
              </Text>
            </View>
            {x.Escalated ? (
              <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: `${colors.destructive}1f` }}>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: colors.destructive }}>Escalated</Text>
              </View>
            ) : null}
            {x.SentToday ? (
              <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: `${b.success}1f` }}>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.success }}>Sent today</Text>
              </View>
            ) : null}
          </View>
          <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 4 }}>
            {`Last sent ${fmtReminderTime(x.LastAt)}`}
            {x.RemindersSent != null ? ` · ${x.RemindersSent} sent` : ""}
            {x.Deliveries != null ? `, ${x.Deliveries} deliveries` : ""}
            {Number(x.Problems) > 0 ? ` · ${x.Problems} problem${Number(x.Problems) === 1 ? "" : "s"}` : ""}
          </Text>
        </View>
      ))}

      {/* Pause / Resume */}
      {canEdit ? (
        activePause ? (
          <View style={{ flexDirection: "row", marginTop: 8, opacity: busy ? 0.5 : 1 }}>
            <ActionKey outline label={busy ? "Resuming…" : "Resume reminders"} icon={Play} onPress={doResume} />
          </View>
        ) : pausing ? (
          <View style={{ marginTop: 8, gap: 10 }}>
            <RemarksField label="Reason" required value={reason} onChangeText={setReason}
              placeholder="Why pause? e.g. Customer on an agreed payment plan" />
            {/* "Pause until" is opt-in: toggle it on to pick an end date; leave off for indefinite */}
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between",
              paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <Text style={{ fontSize: 13.5, fontFamily: fonts.body.regular, color: b.textPrimary }}>Resume automatically on a date</Text>
              <Switch value={hasEndDate} onValueChange={(v) => { setHasEndDate(v); if (!v) setUntil(""); }}
                trackColor={{ false: colors.border, true: b.accent }} thumbColor="#fff" />
            </View>
            {hasEndDate ? (
              <DateField label="Resume on" value={until || null} onChange={(d) => setUntil(d)} />
            ) : (
              <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textFaint }}>
                {"Paused indefinitely — someone must manually resume. The booking stays pending; nothing is sent while paused."}
              </Text>
            )}
            <View style={{ flexDirection: "row", gap: 8, opacity: busy ? 0.5 : 1 }}>
              <ActionKey outline label="Cancel" onPress={cancelPause} />
              <ActionKey label={busy ? "Pausing…" : "Pause"} onPress={doPause} />
            </View>
          </View>
        ) : live.length ? (
          <View style={{ flexDirection: "row", marginTop: 8 }}>
            <ActionKey outline label="Pause reminders" icon={Pause} onPress={() => setPausing(true)} />
          </View>
        ) : null
      ) : null}
      {pausing ? null : sendKey}
    </Section>
  );
}

// ── Send a reminder by hand ─────────────────────────────────────────────────────────────────────────────────────────
// The same server routes and wording as the web's SendReminderDialog (CrmReminderSetup.tsx): suggestions from this
// booking's active reminders with its own figures, or a message written here; {fields} filled from the booking.
const CHANNEL_LABEL: Record<string, string> = { App: "Customer app", SMS: "SMS", WhatsApp: "WhatsApp", Email: "E-mail" };
type Compose = {
  booking: { id: number; bookingNo: string; customer: string; project: string; unit: string };
  contact: { mobile: string | null; email: string | null };
  facts: Record<string, string | number>; channels: string[]; ready: Record<string, boolean>;
  suggestions: { ruleId: number; ruleName: string; reminderNo: number; overdueDays: number | null; title: string; body: string; facts: Record<string, string | number> }[];
  recent: RecentSend[];
};
type RecentSend = { At: string; Kind: "Automatic" | "By hand"; Name: string | null; Detail: string | null; ByName: string | null; Today: boolean };
const recentLine = (r: RecentSend) => `${fmtReminderTime(r.At)} · ${r.Kind === "By hand" ? `by hand${r.ByName ? ` (${r.ByName})` : ""}` : `${r.Name || "automatic"} · ${CHANNEL_LABEL[r.Detail || ""] || r.Detail || ""}`}`;
// An SMS is 160 characters (70 with Indian-language letters); longer ones go as several, each charged.
const smsParts = (t: string) => { const uni = /[^\x00-\x7F]/.test(t); const one = uni ? 70 : 160, many = uni ? 67 : 153; return t.length <= one ? 1 : Math.ceil(t.length / many); };
const fillFields = (text: string, facts: Record<string, unknown>) => text.replace(/\{(\w+)\}/g, (all, k) => (facts[k] != null && facts[k] !== "" ? String(facts[k]) : all));

export function SendReminderSheet({ bookingId, onClose }: { bookingId: number; onClose: () => void }) {
  const b = useBrand();
  const qc = useQueryClient();
  const q = useQuery<Compose>({ queryKey: ["crm-reminder-compose", bookingId], queryFn: () => crmGet(`${API_REM}/compose?bookingId=${bookingId}`), retry: false });
  const [pick, setPick] = useState<number | "own" | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [channels, setChannels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const d = q.data;
  const reach = (ch: string): string | null => {
    if (!d) return null;
    if (!d.ready[ch]) return `${CHANNEL_LABEL[ch] || ch} is not set up in Communicator`;
    if (ch === "Email" && !d.contact.email) return "No e-mail on record";
    if ((ch === "SMS" || ch === "WhatsApp") && !d.contact.mobile) return "No mobile on record";
    return null;
  };
  useEffect(() => {
    if (!d || pick !== null) return;
    const first = d.suggestions[0];
    setPick(first ? 0 : "own");
    if (first) { setTitle(first.title); setBody(first.body); }
    setChannels(d.channels.filter((c) => !reach(c)));
  }, [d]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (i: number | "own") => {
    setPick(i);
    if (i === "own" || !d) { setTitle(""); setBody(""); return; }
    setTitle(d.suggestions[i].title); setBody(d.suggestions[i].body);
  };
  const facts = { ...(d?.facts || {}), ...(typeof pick === "number" ? d?.suggestions[pick]?.facts : d?.suggestions[0]?.facts) };
  const go = async () => {
    if (!d || busy) return;
    setBusy(true);
    try {
      const out = await crmSend<{ results: { channel: string; status: string; detail?: string }[] }>(`${API_REM}/send`, "POST",
        { bookingId, channels, title, body, ruleId: typeof pick === "number" ? d.suggestions[pick].ruleId : null });
      const sent = out.results.filter((r) => r.status === "Sent").map((r) => CHANNEL_LABEL[r.channel] || r.channel);
      const missed = out.results.filter((r) => r.status !== "Sent").map((r) => `${CHANNEL_LABEL[r.channel] || r.channel}: ${r.detail || r.status}`);
      if (sent.length) { toast.success(`Reminder sent on ${sent.join(", ")}${missed.length ? ` · ${missed.join(" · ")}` : ""}`); qc.invalidateQueries({ queryKey: ["crm-reminder-live", bookingId] }); qc.invalidateQueries({ queryKey: ["crm-reminder-recent", bookingId] }); qc.invalidateQueries({ queryKey: ["crm-reminder-compose", bookingId] }); onClose(); }
      else toast.error(`Not sent · ${missed.join(" · ")}`);
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  const box = (on: boolean) => ({ borderWidth: 1, borderRadius: 12, padding: 12, borderColor: on ? b.accent : colors.border, backgroundColor: on ? b.accentSoft : "transparent" });
  const input = { borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, color: colors.foreground, fontFamily: fonts.body.regular, fontSize: 13.5 };
  const can = !!d && channels.length > 0 && !!title.trim() && !!body.trim() && !busy;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
        <View style={{ maxHeight: "92%", ...material.panel, borderRadius: 24 }}>
          <ScrollView contentContainerStyle={{ padding: 18, gap: 10 }} keyboardShouldPersistTaps="handled">
            <Text style={{ fontSize: 16, fontFamily: fonts.heading.bold, color: colors.foreground }}>{`Send a reminder${d ? ` · ${d.booking.bookingNo}` : ""}`}</Text>
            <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>
              {d ? `${d.booking.customer} · ${[d.booking.project, d.booking.unit].filter(Boolean).join(" · ")}` : "To the booking's customer."}
            </Text>
            {q.isLoading ? <ActivityIndicator color={CRM} /> : null}
            {q.isError ? <Text style={{ fontSize: 12.5, color: colors.destructive }}>{(q.error as Error).message}</Text> : null}
            {d ? (<>
              {d.recent.some((x) => x.Today) ? (
                <View style={{ borderRadius: 12, padding: 12, backgroundColor: b.warningSoft }}>
                  <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.warning }}>Already reminded today</Text>
                  {d.recent.filter((x) => x.Today).map((x, i) => <Text key={i} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.warning, marginTop: 2 }}>{recentLine(x)}</Text>)}
                </View>
              ) : null}
              <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground, marginTop: 4 }}>1. What to say</Text>
              {d.suggestions.map((s, i) => (
                <Pressable key={s.ruleId} onPress={() => choose(i)} style={box(pick === i)}>
                  <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{s.ruleName}</Text>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, fontVariant: ["tabular-nums"] }}>
                    {`Reminder ${s.reminderNo}${s.overdueDays ? ` · ${s.overdueDays} days overdue` : ""}`}
                  </Text>
                  <Text numberOfLines={2} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 4 }}>{s.body}</Text>
                </Pressable>
              ))}
              <Pressable onPress={() => choose("own")} style={box(pick === "own")}>
                <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>Write my own</Text>
              </Pressable>
              {!d.suggestions.length ? (
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>Nothing is pending for this booking under the reminders set up — write your own message.</Text>
              ) : null}
              <TextInput value={title} onChangeText={setTitle} maxLength={200} placeholder="Title" placeholderTextColor={`${colors.mutedForeground}99`} style={input} />
              <TextInput value={body} onChangeText={setBody} maxLength={1000} multiline placeholder="Message" placeholderTextColor={`${colors.mutedForeground}99`}
                style={{ ...input, minHeight: 110, textAlignVertical: "top" }} />
              <Text style={{ fontSize: 11, fontFamily: fonts.body.regular, color: colors.mutedForeground, textAlign: "right", fontVariant: ["tabular-nums"] }}>
                {`${fillFields(body, facts).length}/1000${channels.includes("SMS") ? ` · SMS: ${smsParts(fillFields(body, facts))} part${smsParts(fillFields(body, facts)) === 1 ? "" : "s"}` : ""}`}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {Object.keys(facts).map((k) => (
                  <Pressable key={k} onPress={() => setBody((t) => `${t}{${k}}`)} style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: colors.border }}>
                    <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>{`{${k}}`}</Text>
                  </Pressable>
                ))}
              </View>
              {/\{\w+\}/.test(`${title}${body}`) ? (
                <View style={{ borderRadius: 12, padding: 12, backgroundColor: b.accentSoft }}>
                  <Text style={{ fontSize: 11, fontFamily: fonts.body.medium, color: colors.mutedForeground, textTransform: "uppercase" }}>The customer reads</Text>
                  <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground, marginTop: 4 }}>{fillFields(title, facts)}</Text>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.foreground, marginTop: 2 }}>{fillFields(body, facts)}</Text>
                </View>
              ) : null}
              <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground, marginTop: 4 }}>2. Where to send it</Text>
              {d.channels.map((ch) => {
                const why = reach(ch);
                const on = channels.includes(ch) && !why;
                return (
                  <Pressable key={ch} disabled={!!why} onPress={() => setChannels((c) => (c.includes(ch) ? c.filter((x) => x !== ch) : [...c, ch]))}
                    style={{ ...box(on), flexDirection: "row", gap: 10, alignItems: "center", opacity: why ? 0.55 : 1 }}>
                    {on ? <Check size={16} color={b.accent} /> : <Square size={16} color={colors.mutedForeground} />}
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{CHANNEL_LABEL[ch] || ch}</Text>
                      <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>{why || (ch === "Email" ? d.contact.email : ch === "App" ? "Customer's phone, if signed in" : d.contact.mobile)}</Text>
                    </View>
                  </Pressable>
                );
              })}
              {d.recent.length > 0 && !d.recent.every((x) => x.Today) ? (
                <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{`Last reminded: ${recentLine(d.recent[0])}`}</Text>
              ) : null}
            </>) : null}
            <View style={{ flexDirection: "row", gap: 10, marginTop: 6 }}>
              <Pressable onPress={onClose} style={{ flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border }}>
                <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>Cancel</Text>
              </Pressable>
              <Pressable disabled={!can} onPress={go} style={{ flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 12, backgroundColor: CRM, opacity: can ? 1 : 0.5 }}>
                {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: "#fff" }}>Send Reminder</Text>}
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ── Legal records: the parts Agreement and Sale Deed share ───────────────────
// The web's GridDialog, ProxyActionDialog (src/components/crm/ProxyActionDialog.tsx), DocumentCentre, StepBar and StepBox
// (src/pages/CRM/salesDeed/parts.tsx), with the same words, checks and order.

/** A key on its own line (the longer labels don't fit two to a line). */
export const KeyLine = ({ off, label, onPress, outline, tone }: { label: string; onPress: () => void; outline?: boolean; tone?: string; off?: boolean }) => (
  <View style={{ flexDirection: "row", opacity: off ? 0.5 : 1 }}><ActionKey label={label} outline={outline} tone={tone} onPress={() => { if (!off) onPress(); }} /></View>
);

/** A dialog: its title, a line, the fields, then its two keys. No `label`: a Close key only. */
export function DialogBox({ title, note, children, busy, busyLabel = "Saving…", label, closeLabel = "Cancel", danger, disabled, onOk, onClose }: {
  title: string; note?: string; children?: React.ReactNode; busy?: boolean; busyLabel?: string; label?: string; closeLabel?: string;
  danger?: boolean; disabled?: boolean; onOk?: () => void; onClose: () => void;
}) {
  const off = !!busy || !!disabled;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
        <View style={{ maxHeight: "90%", ...material.panel, borderRadius: 24 }}>
          <ScrollView contentContainerStyle={{ padding: 18 }} keyboardShouldPersistTaps="handled">
            <Text style={{ fontSize: 16, fontFamily: fonts.heading.bold, color: colors.foreground }}>{title}</Text>
            {note ? <Text style={{ fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 4 }}>{note}</Text> : null}
            <View style={{ marginTop: 14 }}>{children}</View>
            <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
              <ActionKey label={closeLabel} outline tone={colors.mutedForeground} onPress={onClose} />
              {label ? (
                <View style={{ flex: 1, opacity: off ? 0.5 : 1 }}>
                  <View style={{ flexDirection: "row" }}><ActionKey label={busy ? busyLabel : label} tone={danger ? colors.destructive : undefined} onPress={() => { if (!off) onOk?.(); }} /></View>
                </View>
              ) : null}
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const PROXY_LABEL: Record<(typeof PROXY_METHODS)[number], string> = { Phone: "Phone call", InPerson: "In-person visit", Email: "Email / document", WhatsApp: "WhatsApp / SMS", Other: "Other" };
const PROXY_PLACEHOLDER: Record<(typeof PROXY_METHODS)[number], string> = {
  Phone: "e.g. Customer called on 28 Aug, confirmed verbally", InPerson: "e.g. Customer visited office, signed physical copy",
  Email: "e.g. Email received from customer at 10:30 AM", WhatsApp: "e.g. WhatsApp message confirming, screenshot saved",
  Other: "e.g. Describe how the customer confirmed",
};
/** What the customer answered outside their portal, recorded for them by staff: how they said it, and a note. */
export function ProxyDialog({ title, description, confirmLabel, busy, onConfirm, onClose }: {
  title: string; description: string; confirmLabel: string; busy: boolean; onConfirm: (method: string, remarks: string) => void; onClose: () => void;
}) {
  const [method, setMethod] = useState<(typeof PROXY_METHODS)[number]>("Phone");
  const [remarks, setRemarks] = useState("");
  return (
    <DialogBox title={title} note={`${description} Recorded permanently as a staff entry in the audit trail.`} label={confirmLabel} busy={busy} disabled={!remarks.trim()}
      onOk={() => onConfirm(method, remarks.trim())} onClose={onClose}>
      <Chips label="How did the customer communicate?" required options={PROXY_METHODS} value={method} onChange={setMethod} labelOf={(m) => PROXY_LABEL[m]} />
      <RemarksField label="Notes for the record" required value={remarks} placeholder={PROXY_PLACEHOLDER[method]} onChangeText={setRemarks} />
      <Hint>The customer's portal access remains active.</Hint>
    </DialogBox>
  );
}

/** The legal executive: who it is, Change, and the people who can be assigned (the web's SearchableSelect and keys). */
export function LegalExecutive({ id, name, text, canChange, onAssign }: { id: number | null; name?: string | null; text: string; canChange: boolean; onAssign: (id: string) => Promise<void> }) {
  const people = useLegalExecutives();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <View style={{ paddingBottom: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: colors.foreground }}>Legal executive</Text>
        <Pill label={id ? "Assigned" : "Unassigned"} tone={id ? "#10b981" : "#f59e0b"} />
      </View>
      <Text style={{ fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginVertical: 4 }}>{text}</Text>
      {id || !canChange ? <Text style={{ fontSize: 14, fontFamily: fonts.body.medium, color: name ? colors.foreground : colors.mutedForeground }}>{name || "Unassigned"}</Text> : null}
      {canChange ? (
        <View style={{ flexDirection: "row", marginTop: 8 }}>
          <ActionKey outline={!!id} label={busy ? "Assigning…" : id ? "Change" : "Assign"} onPress={() => { if (!busy) setOpen(true); }} />
        </View>
      ) : null}
      <OptionPickerModal visible={open} title="Select legal executive" searchable searchPlaceholder="Search people…" options={people} selectedKey={id ? String(id) : null}
        onClose={() => setOpen(false)} onSelect={async (k) => {
          setOpen(false);
          if (!k || k === String(id ?? "")) return;
          setBusy(true);
          try { await onAssign(k); toast.success("Legal executive assigned"); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
        }} />
    </View>
  );
}
export function useLegalExecutives() {
  const q = useQuery({ queryKey: ["crm-legal-executives"], staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/users/legal-executives").catch(() => [] as Row[]) });
  return (q.data ?? []).map((u) => ({ key: String(u.id), label: String(u.name) }));
}
/** Named for the module in Approval Setup (the web's useCanApprove); with a record, able to act on it now. */
export function useCanAct(module: string, recordId?: number | null) {
  const q = useQuery({ queryKey: ["can-act", module, recordId ?? ""], staleTime: 30_000, enabled: recordId !== null,
    queryFn: () => crmGet<{ canAct: boolean }>(`/api/approval-workflows/can-act?module=${module}${recordId ? `&recordId=${recordId}` : ""}`).then((d) => !!d.canAct).catch(() => false) });
  return q.data ?? false;
}

export type StepState = "done" | "active" | "stopped" | "off";
/** A record's steps as one bar, and a line naming where it stands. */
export function StepLine({ steps, caption }: { steps: StepState[]; caption: string }) {
  const fill: Record<StepState, string> = { done: "#10b981", active: "#f59e0b", stopped: "#e11d48", off: colors.border };
  return (
    <View style={{ gap: 6, marginTop: 10 }}>
      <View style={{ flexDirection: "row", gap: 3 }}>{steps.map((s, i) => <View key={i} style={{ flex: 1, height: 5, borderRadius: 3, backgroundColor: fill[s] }} />)}</View>
      <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>{caption}</Text>
    </View>
  );
}
/** One numbered step of the approvals: its number (a tick when done), title, where it stands, and its own lines and keys. */
export function StepItem({ n, title, text, mark, done, active, stopped, children }: {
  n: number; title: string; text?: string; mark?: string | null; done?: boolean; active?: boolean; stopped?: boolean; children?: React.ReactNode;
}) {
  const tone = stopped ? "#e11d48" : done ? "#10b981" : "#f59e0b";
  return (
    <View style={{ flexDirection: "row", gap: 10, paddingVertical: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
      <View style={{ width: 24, height: 24, borderRadius: 8, alignItems: "center", justifyContent: "center", borderWidth: 1.5,
        borderColor: done || active || stopped ? tone : colors.border, backgroundColor: done ? tone : "transparent" }}>
        {done ? <Check size={13} color="#fff" /> : <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: active || stopped ? tone : colors.mutedForeground }}>{n}</Text>}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <Text style={{ flexShrink: 1, fontSize: 14, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{title}</Text>
          {mark ? <Pill label={mark} tone={tone} /> : null}
        </View>
        {text ? <Text style={{ fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{text}</Text> : null}
        {children}
      </View>
    </View>
  );
}
/** What happened on a record, newest first (ten, then Show all). */
export function Timeline({ events }: { events: { at: string; title: string; detail?: string | null; tone?: string }[] }) {
  const [all, setAll] = useState(false);
  const ev = [...events].sort((p, q) => new Date(q.at).getTime() - new Date(p.at).getTime());
  if (!ev.length) return <Empty text="Nothing recorded yet." />;
  return (
    <View>
      {(all ? ev : ev.slice(0, 10)).map((e, i) => (
        <View key={i} style={{ flexDirection: "row", gap: 10, paddingVertical: 8 }}>
          <View style={{ width: 9, height: 9, borderRadius: 5, marginTop: 5, backgroundColor: e.tone || CRM }} />
          <View style={{ flex: 1, gap: 2 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{e.title}</Text>
              <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{fmtDate(e.at)}</Text>
            </View>
            {e.detail ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{e.detail}</Text> : null}
          </View>
        </View>
      ))}
      {ev.length > 10 ? <View style={{ flexDirection: "row", marginTop: 6 }}><ActionKey outline label={all ? "Show fewer" : `Show all ${ev.length}`} onPress={() => setAll((v) => !v)} /></View> : null}
    </View>
  );
}

type Asset = DocumentPicker.DocumentPickerAsset;
export async function pickAssets(multiple: boolean): Promise<Asset[]> {
  const r = await DocumentPicker.getDocumentAsync({ multiple, copyToCacheDirectory: true });
  return r.canceled ? [] : r.assets ?? [];
}
/** Sends picked files with their fields (a multipart POST), the server's message on failure. */
export async function sendFiles(url: string, field: "file" | "files", files: Asset[], fields: Record<string, string | undefined> = {}): Promise<Row> {
  const fd = new FormData();
  for (const a of files) {
    if (a.file) fd.append(field, a.file);
    else fd.append(field, { uri: a.uri, name: a.name, type: a.mimeType || "application/octet-stream" } as any);
  }
  for (const [k, v] of Object.entries(fields)) if (v) fd.append(k, v);
  const res = await fetchWithAuth(url, { method: "POST", body: fd });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d?.error || "Upload failed");
  return d;
}

const docName = (d: Row) => d.Label || words(String(d.DocumentType || "Document"));
const docBytes = (n?: number | null) => (!n ? "" : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`);
const docWaits = (d: Row) => d.Status === "Uploaded" || d.Status === "Submitted";
const docNext = (d: Row) => d.Status === "Verified" ? "Checked and accepted." : d.Status === "Rejected" ? "Rejected — attach a corrected file."
  : d.Status === "Uploaded" ? "Uploaded — awaiting staff review." : d.IsMandatory ? "Required — attach a file to proceed." : "Requested — attach a file.";
/** The record's papers: what is required and where each stands, the supporting ones, attaching, and the review. A paper is
 * verified only after its file has been opened here, as on the web. */
export function DocumentCentre({ documents, hasFile, fileUrl, base, review, attach, upload, canAttach, canReview, history, nextStep, tag, rowKeys, header, emptyRequired, requiredTitle = "Required papers", onChanged }: {
  documents: Row[]; hasFile: (d: Row) => boolean; fileUrl: (d: Row) => string;
  /** The record's documents address: a review is PUT `base/:docId`. */
  base: string; review?: (d: Row, verify: boolean, remarks?: string) => Promise<unknown>;
  attach: (d: Row, f: Asset) => Promise<unknown>;
  upload: { types: { value: string; label: string }[]; withLabel?: boolean; run: (files: Asset[], type: string, label: string) => Promise<unknown> };
  canAttach: { ok: boolean; reason: string }; canReview: { ok: boolean; reason: string };
  history?: (d: Row) => string; nextStep?: (d: Row) => string | undefined; tag?: (d: Row) => string | undefined;
  rowKeys?: (d: Row) => React.ReactNode; header?: React.ReactNode; emptyRequired?: React.ReactNode; requiredTitle?: string; onChanged: () => void;
}) {
  const required = documents.filter((d) => d.IsMandatory), supporting = documents.filter((d) => !d.IsMandatory);
  const waiting = documents.filter((d) => hasFile(d) && docWaits(d));
  const verified = required.filter((d) => d.Status === "Verified").length;
  const [openId, setOpenId] = useState<number | null>(null);
  const [seen, setSeen] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const [type, setType] = useState(upload.types[0].value);
  const [label, setLabel] = useState("");
  const doc = documents.find((d) => d.Id === openId) ?? null;
  const show = (d: Row | null) => { setOpenId(d?.Id ?? null); setSeen(false); setWhy(null); };
  const histQ = useQuery({ queryKey: ["crm-doc-history", doc ? history?.(doc) : "", doc?.Status], enabled: !!doc && !!history, queryFn: () => crmGet<Row[]>(history!(doc!)).catch(() => [] as Row[]) });
  const run = async (key: number, fn: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try { await fn(); toast.success(done); onChanged(); return true; } catch (e) { toast.error((e as Error).message); return false; } finally { setBusy(null); }
  };
  const decide = (d: Row, ok: boolean, remarks?: string) => review ? review(d, ok, remarks) : crmSend(`${base}/${d.Id}`, "PUT", ok ? { Status: "Verified" } : { Status: "Rejected", Remarks: remarks });
  const after = async (d: Row, ok: boolean, remarks?: string) => {
    if (!(await run(d.Id, () => decide(d, ok, remarks), `${docName(d)} ${ok ? "verified" : "rejected"}`))) return;
    show(waiting.find((w) => w.Id !== d.Id) ?? null);
  };
  const small = { fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: colors.mutedForeground } as const;
  const row = (d: Row) => {
    const file = hasFile(d), needs = !file || d.Status === "Rejected";
    return (
      <View key={d.Id} style={{ paddingVertical: 11, borderTopWidth: 1, borderTopColor: colors.border, gap: 5 }}>
        <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ flex: 1, fontSize: 14, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{docName(d)}{d.VersionNo > 1 ? `  v${d.VersionNo}` : ""}</Text>
          <Pill label={d.Status} tone={d.Status === "Verified" ? "#10b981" : d.Status === "Rejected" ? "#e11d48" : "#f59e0b"} />
        </View>
        {tag?.(d) ? <Text style={{ ...small, color: CRM }}>{tag(d)}</Text> : null}
        <Text style={small}>{nextStep?.(d) ?? docNext(d)}</Text>
        {file && d.FileName ? <Text numberOfLines={1} style={small}>{joinDot(d.FileName, docBytes(d.FileSize))}</Text> : null}
        {d.ReviewedByName && (d.Status === "Verified" || d.Status === "Rejected") ? <Text style={small}>{joinDot(`${d.Status} by ${d.ReviewedByName}`, d.ReviewedAt && fmtDate(d.ReviewedAt))}</Text> : null}
        {d.Status === "Rejected" && d.Remarks ? <Text style={{ ...small, color: colors.destructive }}>"{d.Remarks}"</Text> : null}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          {file ? <ActionKey half outline label={docWaits(d) && canReview.ok ? "Review & verify" : "Open"} onPress={() => show(d)} /> : null}
          {needs && canAttach.ok ? <ActionKey half outline label={busy === d.Id ? "Uploading…" : d.Status === "Rejected" ? "Re-attach" : "Attach"}
            onPress={async () => { if (busy) return; const [f] = await pickAssets(false); if (f) await run(d.Id, () => attach(d, f), `File attached to ${docName(d)}`); }} /> : null}
          {rowKeys?.(d)}
        </View>
        {needs && !canAttach.ok ? <Text style={small}>{canAttach.reason}</Text> : null}
      </View>
    );
  };
  const head = (t: string, r: string) => (
    <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 14, marginBottom: 6 }}>
      <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{t}</Text><Text style={small}>{r}</Text>
    </View>
  );
  const canAct = !!doc && docWaits(doc) && canReview.ok;
  return (
    <View>
      <Text style={small}>{joinDot(`${required.filter(hasFile).length}/${required.length} uploaded`, `${verified}/${required.length} verified`, `${waiting.length} waiting for review`)}</Text>
      {header || waiting.length ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
          {header}
          {waiting.length ? <ActionKey half label={waiting.length > 1 ? `Review all waiting (${waiting.length})` : "Review waiting paper"} onPress={() => show(waiting[0])} /> : null}
        </View>
      ) : null}
      {!canReview.ok && waiting.length ? <Text style={{ ...small, marginTop: 4 }}>{canReview.reason}</Text> : null}
      {head(requiredTitle, `${verified}/${required.length} verified`)}
      {required.length ? required.map(row) : emptyRequired ?? <Text style={small}>No required paper asked for yet.</Text>}
      {head("Supporting papers", String(supporting.length))}
      {supporting.map(row)}
      {!canAttach.ok ? <Text style={small}>{canAttach.reason}</Text> : (
        <View style={{ marginTop: 8 }}>
          <Text style={{ ...small, marginBottom: 10 }}>Several at once. Reference only: what approval checks goes through the required list.</Text>
          <Chips label="Type" options={upload.types.map((t) => t.value)} value={type} onChange={setType} labelOf={(v) => upload.types.find((t) => t.value === v)?.label ?? v} />
          {upload.withLabel !== false ? <TextField label="Label (optional)" value={label} placeholder="e.g. Approved copy" onChangeText={setLabel} /> : null}
          <View style={{ flexDirection: "row" }}>
            <ActionKey outline label={busy === -1 ? "Uploading…" : "Add papers"} onPress={async () => {
              if (busy) return;
              const files = await pickAssets(true);
              if (files.length && await run(-1, () => upload.run(files, type, label.trim()), `${files.length} file${files.length === 1 ? "" : "s"} uploaded`)) setLabel("");
            }} />
          </View>
        </View>
      )}

      {doc ? (
        <DialogBox title={docName(doc)} closeLabel="Close" onClose={() => show(null)}>
          <Kv label="Status" value={doc.Status} />
          <Kv label="File" value={joinDot(doc.FileName, docBytes(doc.FileSize))} />
          {doc.ReviewedByName ? <Kv label={doc.Status === "Rejected" ? "Rejected" : "Verified"} value={joinDot(doc.ReviewedByName, doc.ReviewedAt && fmtDate(doc.ReviewedAt))} /> : null}
          {doc.UploadedAt ? <Kv label="Uploaded" value={joinDot(fmtDate(doc.UploadedAt), doc.UploadedByType)} /> : null}
          {doc.IssuedBy ? <Kv label="Issued by" value={doc.IssuedBy} /> : null}
          {doc.Status === "Rejected" && doc.Remarks ? <Text style={{ ...small, color: colors.destructive }}>"{doc.Remarks}"</Text> : null}
          <View style={{ flexDirection: "row", marginVertical: 10 }}>
            <ActionKey outline={seen || !canAct} icon={FileText} label="Open" onPress={() => openDocument(fileUrl(doc), doc.FileName || "document").then(() => setSeen(true)).catch((e: Error) => toast.error(e.message))} />
          </View>
          {canAct ? (why != null ? (
            <>
              <RemarksField label="Reason for rejecting" required value={why} placeholder="What is wrong? The uploader sees this." onChangeText={setWhy} />
              <View style={{ flexDirection: "row", gap: 8, marginBottom: 10 }}>
                <ActionKey outline label="Cancel" onPress={() => setWhy(null)} />
                <ActionKey tone={colors.destructive} label={busy === doc.Id ? "Rejecting…" : "Reject"} onPress={() => {
                  if (busy) return;
                  if (!why.trim()) { toast.error("Say what is wrong, so the uploader can fix it."); return; }
                  void after(doc, false, why.trim());
                }} />
              </View>
            </>
          ) : (
            <View style={{ flexDirection: "row", gap: 8, marginBottom: 10 }}>
              <ActionKey outline={!seen} label="Verify" onPress={() => { if (busy) return; if (!seen) { toast.info("Download the file and check it first"); return; } void after(doc, true); }} />
              <ActionKey outline tone={colors.destructive} label="Reject" onPress={() => setWhy("")} />
            </View>
          )) : <Text style={{ ...small, marginBottom: 10 }}>{docWaits(doc) ? canReview.reason : doc.Status === "Verified" ? "Verified: nothing to do." : nextStep?.(doc) ?? docNext(doc)}</Text>}
          {history ? (
            <View style={{ marginBottom: 10 }}>
              <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground, marginBottom: 4 }}>History of this paper</Text>
              {histQ.isLoading ? <ActivityIndicator color={CRM} /> : !(histQ.data ?? []).length ? <Text style={small}>No changes recorded.</Text>
                : (histQ.data ?? []).map((h, i) => <Text key={i} style={small}>{joinDot(`${h.Field === "Status" ? "" : `${h.Field}: `}${h.OldValue || "—"} → ${h.NewValue || "—"}`, fmtDate(h.ChangedAt), h.ChangedByName)}</Text>)}
            </View>
          ) : null}
        </DialogBox>
      ) : null}
    </View>
  );
}

/** A page whose sections can be jumped to ("Go to Documents"): `at(key)` on a section's View, `go(key)` on a key. */
export function useJump() {
  const ref = useRef<any>(null);
  const y = useRef<Record<string, number>>({});
  return {
    ref,
    at: (k: string) => ({ onLayout: (e: { nativeEvent: { layout: { y: number } } }) => { y.current[k] = e.nativeEvent.layout.y; } }),
    go: (k: string) => ref.current?.scrollTo({ y: Math.max(0, (y.current[k] ?? 0) - 8), animated: true }),
  };
}

/** One call at a time, its message, then what must be read again. */
export function useRun(after: () => void) {
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<any>, done: string | ((d: any) => string)) => {
    if (busy) return null;
    setBusy(true);
    try { const d = await work(); toast.success(typeof done === "function" ? done(d) : done); after(); return d ?? {}; }
    catch (e) { toast.error((e as Error).message); return null; }
    finally { setBusy(false); }
  };
  return { busy, run };
}
/** Today as yyyy-mm-dd, by the phone's clock. */
export const todayKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

/** The web's ApprovalActions: Submit on a rejected record, Approve and Reject (with a reason) for whoever Approval Setup
 * lets act on it now. `base` is the record's address: PUT base/submit, base/approve, base/reject. */
export function ApprovalKeys({ status, base, module, recordId, submitOnly, onDone }: { status?: string | null; base: string; module?: string; recordId: number; submitOnly?: boolean; onDone: () => void }) {
  const canAct = useCanAct(module ?? "", !submitOnly && module && status === "Pending" ? recordId : null);
  const [reason, setReason] = useState<string | null>(null);
  const { busy, run } = useRun(() => { setReason(null); onDone(); });
  const act = (action: "submit" | "approve" | "reject", body?: object) => void run(() => crmSend(`${base}/${action}`, "PUT", body), (d) =>
    action === "approve" && d?.newStatus && d.newStatus !== "Approved" ? d.message || `Level ${d.level} of ${d.totalLevels} approved — awaiting further approval`
      : action === "submit" ? "Submitted for approval" : action === "approve" ? "Record approved" : "Record rejected")
    .then((d) => { const warn = action === "approve" && (d?.bookingError || d?.crmWarning || d?.brokerWarning || (d?.partialFailure && d.message)); if (warn) toast.info(String(warn)); });
  return (
    <>
      {status === "Rejected" ? <KeyLine label="Submit" off={busy} onPress={() => act("submit")} /> : null}
      {status === "Pending" && !submitOnly && canAct ? (
        <View style={{ gap: 8 }}>
          <KeyLine label="Approve" off={busy} onPress={() => act("approve")} />
          <KeyLine outline tone="#e11d48" label="Reject" onPress={() => setReason("")} />
        </View>
      ) : null}
      {reason != null ? (
        <DialogBox title="Reject Record" danger label="Confirm Rejection" busy={busy} busyLabel="Rejecting…" onClose={() => setReason(null)} onOk={() => act("reject", { note: reason, Remarks: reason })}>
          <RemarksField label="Reason" value={reason} placeholder="Reason for rejection (optional but recommended)" onChangeText={setReason} />
        </DialogBox>
      ) : null}
    </>
  );
}

/** A record's approval levels, who acted and when (the web's ApprovalTrailTimeline). */
export function ApprovalTrail({ table, recordId, refreshKey, empty = "No approval steps recorded." }: { table: string; recordId: number; refreshKey?: unknown; empty?: string }) {
  const q = useQuery({ queryKey: ["crm-approval-trail", table, recordId, refreshKey], queryFn: () => crmGet<Row | null>(`/api/approval-workflows/trail?module=${table}&id=${recordId}`).catch(() => null) });
  const steps = ((q.data?.steps ?? []) as Row[]).filter((s) => s.level > 0);
  const small = { fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: colors.mutedForeground } as const;
  if (q.isLoading) return <ActivityIndicator />;
  if (!steps.length) return <Text style={small}>{empty}</Text>;
  const tone = (s: string) => (s === "Approved" ? "#10b981" : s === "Rejected" ? "#e11d48" : "#f59e0b");
  return (
    <View style={{ gap: 10 }}>
      {q.data?.workflowName ? <Text style={small}>{q.data.workflowName} · {steps.length} level{steps.length === 1 ? "" : "s"}</Text> : null}
      {steps.map((s) => (
        <View key={s.level}>
          <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
            <Text style={{ ...small, flex: 1, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{s.label}</Text>
            <Text style={{ ...small, color: tone(s.status) }}>{s.status}</Text>
          </View>
          {((s.workflowType === "parallel" && s.approvers?.length ? s.approvers : [{ name: s.approverName, email: s.approverEmail, role: s.role, status: s.status, actionAt: s.actionAt }]) as Row[]).map((p, i) => (
            <Text key={i} style={small}>{joinDot(p.name || p.email || (s.status === "Pending" ? "Waiting for an approver" : "—"), p.role, p.actionAt && fmtDateTime(p.actionAt), p.status !== s.status && p.status)}</Text>
          ))}
          {s.note ? <Text style={small}>{s.note}</Text> : null}
        </View>
      ))}
    </View>
  );
}
/** A date and time in the web's form: "14 Oct 2026, 3:05 pm". */
export const fmtDateTime = (v: unknown) => (v ? new Date(String(v)).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");

// ── Unit and Parking Matrix: hold and sell ───────────────────────────────────
// The web matrices' dialogs (src/pages/CRM/matrix/shared.tsx ModernPlaceHoldDialog, CrmParkingMatrix.tsx SellDialog):
// the customers are the project's live applications under the matrix rights (GET /api/unit-matrix/customers).
function MatrixDialog({ over, title, sub, children, keys, onClose }: { over?: string; title: string; sub?: string; children: ReactNode; keys: ReactNode; onClose: () => void }) {
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
        <View style={{ maxHeight: "90%", ...material.panel, borderRadius: 24 }}>
          <ScrollView contentContainerStyle={{ padding: 18, gap: 10 }} keyboardShouldPersistTaps="handled">
            {over ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{over}</Text> : null}
            <Text style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{title}</Text>
            {sub ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{sub}</Text> : null}
            {children}
            <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
              <ActionKey label="Cancel" outline tone={colors.mutedForeground} onPress={onClose} />
              {keys}
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function MatrixCustomerPick({ projectId, value, onChange, emptyHint }: { projectId: number; value: string; onChange: (id: string) => void; emptyHint?: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["matrix-customers", projectId], staleTime: 60_000, queryFn: () => crmGet<Row[]>(`/api/unit-matrix/customers?projectId=${projectId}`) });
  const rows = q.data ?? [];
  const on = rows.find((a) => String(a.Id) === value);
  return (
    <View>
      <PickerRow label="Customer / Live Application" required value={on ? joinDot(on.ApplicantName, on.ApplicationNo) : ""} placeholder={q.isLoading ? "Loading customers…" : "Select customer"} onPress={() => setOpen(true)} />
      {q.isError ? <Hint>{(q.error as Error).message}</Hint> : !q.isLoading && !rows.length && emptyHint ? <Hint>{emptyHint}</Hint> : null}
      <OptionPickerModal visible={open} searchable title="Customer / Live Application" loading={q.isLoading} selectedKey={value}
        options={rows.map((a) => ({ key: String(a.Id), label: a.ApplicantName || "—", sublabel: joinDot(a.Mobile, a.ApplicationNo, a.BookingNo && `booked ${a.BookingNo}`) }))}
        onSelect={(k) => { onChange(k ?? ""); setOpen(false); }} onClose={() => setOpen(false)} />
    </View>
  );
}

export function PlaceHoldDialog({ entityType, entityId, label, subtitle, projectId, onDone, onClose }: {
  entityType: "Unit" | "Parking"; entityId: number; label: string; subtitle?: string; projectId: number; onDone: () => void; onClose: () => void;
}) {
  const [app, setApp] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const place = async () => {
    if (busy) return;
    if (!app) { toast.error("Select a customer."); return; }
    setBusy(true);
    try {
      await crmSend("/api/crm/holds", "POST", { EntityType: entityType, EntityId: entityId, ApplicationId: parseInt(app, 10), Reason: reason || null });
      toast.success(`${label} is on hold`);
      onDone();
      onClose();
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <MatrixDialog title={`Hold ${label}`} sub={subtitle} onClose={onClose} keys={<ActionKey label={busy ? "Placing hold…" : "Place hold"} onPress={place} />}>
      <MatrixCustomerPick projectId={projectId} value={app} onChange={setApp}
        emptyHint={`No live application in this project yet — only a customer of the same project can ${entityType === "Parking" ? "hold this parking slot" : "hold this unit"}.`} />
      <Hint>Holds remain active until released here, converted into a booking, or when the application is closed.</Hint>
      <TextField label="Reason / remarks (optional)" value={reason} onChangeText={setReason} placeholder="e.g. Token cheque expected tomorrow…" multiline />
    </MatrixDialog>
  );
}

export function SellSlotDialog({ slot, projectId, onDone, onClose }: { slot: { Id: number; SlotNo: string; ParkingType: string | null; BlockId: number | null; BlockName: string | null }; projectId: number; onDone: () => void; onClose: () => void }) {
  const [app, setApp] = useState("");
  const [qty, setQty] = useState("1");
  const [override, setOverride] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const rateQ = useQuery({ queryKey: ["parking-rate", projectId, slot.BlockId, slot.ParkingType],
    queryFn: () => crmGet<Row | null>(`/api/parking-master/rate?projectId=${projectId}&parkingType=${encodeURIComponent(slot.ParkingType ?? "")}${slot.BlockId ? `&blockId=${slot.BlockId}` : ""}`).catch(() => null) });
  const rate = rateQ.data;
  const n = Math.max(1, parseInt(qty, 10) || 1);
  const over = override.trim() !== "" ? Number(override) : null;
  const each = over != null && Number.isFinite(over) && over > 0 ? over : rate?.Charge ?? null;
  const base = each != null ? Number(each) * n : null;
  const total = base != null ? Math.round((base + Math.round(base * Number(rate?.GstRate ?? 0) * 100) / 10000) * 100) / 100 : null;
  const sell = async () => {
    if (busy || rateQ.isLoading) return;
    if (!app) { toast.error("Select a customer."); return; }
    if (!rate?.Id) { toast.error(`No ${slot.ParkingType} parking rate is set for this project or block.`); return; }
    if (over != null && (!Number.isFinite(over) || over <= 0)) { toast.error("Rate override must be a positive amount."); return; }
    setBusy(true);
    try {
      const d = await crmSend<Row>("/api/crm/parking/standalone", "POST", { ApplicationId: parseInt(app, 10), ParkingMasterId: rate.Id, ParkingSlotId: slot.Id, Quantity: n,
        Notes: notes.trim() || null, Immediate: true, ...(over != null ? { RateOverride: over } : {}) });
      toast.success(`Slot ${slot.SlotNo} sold for ${money(d.TotalAmount)}`);
      onDone();
      onClose();
    } catch (e) { toast.error((e as Error).message || "Couldn't sell the slot."); }
    finally { setBusy(false); }
  };
  return (
    <MatrixDialog over="Standalone Parking Sale" title={`Sell slot ${slot.SlotNo}`} onClose={onClose}
      sub={`${joinDot(slot.ParkingType, slot.BlockName || "Project-wide")} · Allots a standalone parking record billed separately from any unit booking.`}
      keys={<ActionKey label={busy ? "Selling…" : "Sell slot"} onPress={sell} />}>
      <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 4 }}>
        <Kv label="Base rate" value={rateQ.isLoading ? "Loading…" : rate ? money(rate.Charge) : "Not configured"} tone={!rateQ.isLoading && !rate ? colors.destructive : undefined} />
        <Kv label="GST" value={rate ? `${Number(rate.GstRate ?? 0)}%` : "—"} />
        <Kv label="Total" value={total != null ? money(total) : "—"} strong />
      </View>
      {!rateQ.isLoading && !rate ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.destructive }}>No active rate configured for {slot.ParkingType} in this selection.</Text> : null}
      <MatrixCustomerPick projectId={projectId} value={app} onChange={setApp} emptyHint="No live customer in this project" />
      <NumberField label="Quantity" value={qty} onChangeText={setQty} />
      <NumberField label="Rate override (optional)" value={override} onChangeText={setOverride} placeholder={rate?.Charge != null ? String(rate.Charge) : "Master rate"} />
      <TextField label="Notes (optional)" value={notes} onChangeText={setNotes} placeholder="Optional remarks…" multiline />
    </MatrixDialog>
  );
}

// ── Booking: one property, statement, unit change history ────────────────────
const muted = (s: string) => <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{s}</Text>;

/** A plot and the villa on it held by the same buyer: one schedule, one price (the web's PropertyCard.tsx). */
export function PropertySection({ bookingId }: { bookingId: number }) {
  const { data: p } = useQuery({ queryKey: ["crm-booking", bookingId, "property"], queryFn: () => crmGet<Row>(`/api/crm/bookings/${bookingId}/property`) });
  if (!p?.combined) return null;
  return (
    <Section title="One property · plot + villa">
      {muted((p.bookings as Row[]).map((b) => `${b.UnitNo || b.BookingNo} (${b.BookingNo})`).join(" + "))}
      <Kv label="Price" value={money(p.totals.price)} />
      <Kv label="Paid" value={money(p.totals.paid)} />
      <Kv label="Due" value={money(p.totals.due)} strong />
      {(p.schedule as Row[]).map((m) => <LinkRow key={m.Id} title={`${m.Part}: ${m.Label}`} sub={joinDot(`Due ${money(m.AmountDue)}`, `Paid ${money(m.AmountPaid)}`)} right={<Pill label={m.Status} />} />)}
      {muted("The plot's balance is settled first; payments against it are land (no GST), the rest is the villa.")}
    </Section>
  );
}

// The web's words and columns for each kind of entry (BookingStatement.tsx).
const ENTRY_KIND: Record<string, string> = { demand: "Demand", payment: "Payment", applied: "Applied", deposit: "On account", awaiting: "Awaiting approval", refund: "Refund", void: "Not counted" };
const ENTRY_SIDE: Record<string, string> = { demand: "Due", payment: "Received", deposit: "Received" };

/** `closed`: a cancelled or moved booking — its unpaid milestones stay on record but nothing on it is due. */
export function StatementSection({ bookingId, closed }: { bookingId: number; closed?: boolean }) {
  const q = useQuery({ queryKey: ["crm-booking-pay", bookingId, "statement"], queryFn: () => crmGet<Row>(`/api/crm/booking-statement/${bookingId}`) });
  const [all, setAll] = useState(false);
  const d = q.data;
  const entries: Row[] = d?.entries ?? [];
  // Newest entries matter most on a small screen: the last six, then every one.
  const shown = all ? entries : entries.slice(-6);
  return (
    <Section title="Statement">
      {q.isLoading ? muted("Loading…") : !d ? <Text style={{ fontSize: 12.5, color: colors.destructive }}>{(q.error as Error)?.message || "Couldn't load the statement"}</Text> : (
        <>
          <Kv label="On account (unused)" value={money(d.totals.onAccount)} />
          <Kv label="Balance to pay" value={money(closed ? 0 : d.totals.balance)} strong />
          <Kv label="Demanded, unpaid" value={money(closed ? 0 : d.totals.demandedOpen)} tone={!closed && d.totals.demandedOpen > 0 ? colors.destructive : undefined} />
          <Kv label="Awaiting approval" value={money(d.totals.awaitingApproval)} />
          {!entries.length ? <Empty text="No demand or payment recorded yet." /> : null}
          {shown.length < entries.length ? <View style={{ flexDirection: "row", marginVertical: 8 }}><ActionKey outline label={`Show all ${entries.length}`} onPress={() => setAll(true)} /></View> : null}
          {shown.map((e, i) => {
            const off = e.kind === "void";
            const ink = off ? colors.mutedForeground : colors.foreground;
            return (
              <View key={i} style={{ flexDirection: "row", gap: 12, paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: ink }}>{ENTRY_KIND[e.kind] ?? e.kind} — {e.text}</Text>
                  {muted(joinDot(e.date || "—", e.ref, e.status))}
                  {e.detail ? muted(e.detail) : null}
                </View>
                <View style={{ alignItems: "flex-end", gap: 2 }}>
                  <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: ink, fontVariant: ["tabular-nums"], textDecorationLine: off ? "line-through" : "none" }}>{money(e.amount)}</Text>
                  {muted(ENTRY_SIDE[e.kind] ?? "Other")}
                </View>
              </View>
            );
          })}
          {d.upcoming?.length && !closed ? (
            <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10, marginTop: 4, gap: 4 }}>
              {muted("Not yet demanded")}
              {(d.upcoming as Row[]).map((u, i) => <Kv key={i} label={joinDot(u.text, u.dueDate && `due ${u.dueDate}`)} value={`${money(u.amount)}${u.paid > 0 ? ` (${money(u.paid)} paid)` : ""}`} />)}
            </View>
          ) : null}
          {muted("\"Applied\" moves money already received on account to a demand, so it is not counted again. Totals use the same figures as On Account.")}
        </>
      )}
    </Section>
  );
}

export function UnitChangeHistorySection({ bookingId }: { bookingId: number }) {
  const { data = [] } = useQuery({ queryKey: ["crm-booking", bookingId, "unit-change-log"], queryFn: () => crmGet<Row[]>(`/api/crm/bookings/${bookingId}/unit-change-log`) });
  if (!data.length) return null;
  const to = (a: unknown, b: unknown) => `${money(a)} → ${money(b)}`;
  const area = (v: unknown) => (v != null ? Number(v).toLocaleString("en-IN") : "—");
  return (
    <Section title="Unit change history" right={muted(`${data.length} change${data.length === 1 ? "" : "s"}`)}>
      {data.map((e) => (
        <View key={e.Id} style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingVertical: 10 }}>
          <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{e.OldUnitName || "Previous unit"} → {e.NewUnitName || "New unit"}</Text>
          {muted(joinDot(fmtDate(e.ChangedAt), e.ChangedByName || "User"))}
          {e.Reason ? muted(e.Reason) : null}
          {e.OldTotalValue != null ? (
            <>
              <Kv label="Booking value" value={to(e.OldTotalValue, e.NewTotalValue)} />
              <Kv label="Grand total" value={to(e.OldGrandTotal, e.NewGrandTotal)} />
              <Kv label="Area (sq ft)" value={`${area(e.OldAreaSqFt)} → ${area(e.NewAreaSqFt)}`} />
              <Kv label="Rate/sq ft" value={to(e.OldRatePerSqFt, e.NewRatePerSqFt)} />
              <Kv label="Booking amount" value={to(e.OldBookingAmount, e.NewBookingAmount)} />
              <Kv label="Milestone-cleared at change" value={money(e.ClearedAtChange)} />
              <Kv label="Available credit" value={money(e.AvailableCreditAtChange)} />
              <Kv label="Held credit" value={money(e.HeldCreditAtChange)} />
              <Kv label="Pending Finance" value={money(e.PendingFinanceAtChange)} />
              <Kv label="Pending CRM receipts" value={money(e.PendingCrmReceiptAtChange)} />
              <Kv label="Contractual due" value={money(e.ContractualDueAtChange)} />
            </>
          ) : null}
        </View>
      ))}
    </Section>
  );
}

// ── Bookings list: villas to offer their plot's owner ────────────────────────
/** The web's VillaOffersPanel.tsx; nothing shows when there are none. */
export function VillaOffers() {
  const b = useBrand();
  const nav = useNavigation<Nav>();
  const { canDoAction } = useAuth();
  const [open, setOpen] = useState(false);
  const [deal, setDeal] = useState<Row | null>(null);
  const { data = [] } = useQuery({ queryKey: ["crm", "villa-offers"], queryFn: () => crmGet<Row[]>("/api/crm/bookings/villa-offers") });
  if (!data.length) return null;
  const title = "Villa ready — offer to plot owner";
  const go: Nav["navigate"] = ((...a: Parameters<Nav["navigate"]>) => { setOpen(false); nav.navigate(...a); }) as Nav["navigate"];
  return (
    <>
      <Tap onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`${title}, ${data.length}`}
        style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 11, minHeight: 50, paddingHorizontal: 14, borderRadius: 17, backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border, opacity: pressed ? 0.75 : 1 })}>
        <House size={19} color={b.warning} />
        <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>{title}</Text>
        <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: b.warning }}>{data.length}</Text>
        <ChevronRight size={17} color={b.textSecondary} />
      </Tap>
      <BottomSheet open={open} title={title} onClose={() => setOpen(false)}>
        {muted("The owner can buy the villa (new application for this customer at its extended price — any plot balance is settled first), sell the plot back to us, or resell it.")}
        {data.map((o) => (
          <View key={`${o.UnitId}-${o.LandBookingId}`} style={{ borderTopWidth: 1, borderTopColor: colors.border, marginTop: 10, paddingTop: 10, gap: 2 }}>
            <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{joinDot(o.UnitName, o.ProjectName)}</Text>
            {muted(joinDot(o.PlotName && `${String(o.PlotName).includes(",") ? "Plots" : "Plot"}: ${o.PlotName}`, o.VillaTypeCode, o.VillaTypeName))}
            <LinkRow title={o.CustomerName || "—"} sub={joinDot(o.Mobile, o.LandBookingNo)} 
              onPress={() => go("CrmBooking", { bookingId: Number(o.LandBookingId), title: o.LandBookingNo })} />
            {o.LandDue > 0 ? <Kv label="Plot balance due" value={money(o.LandDue)} tone="#f59e0b" /> : <Kv label="Plot balance" value="Plot paid" tone="#10b981" />}
            <View style={{ gap: 8 }}>
              {canDoAction("crm-applications", "create") ? <View style={{ flexDirection: "row" }}><ActionKey label="Start villa application" onPress={() => go("CrmApplicationForm", {
                customer: { Id: Number(o.CustomerId), Name: o.CustomerName || "" }, pick: { ProjectId: Number(o.ProjectId), UnitId: Number(o.UnitId), CompanyId: o.CompanyId ?? undefined } })} /></View> : null}
              {canDoAction("crm-resales", "create") ? <View style={{ flexDirection: "row" }}><ActionKey outline label="Resale / Buy-back" onPress={() => { setOpen(false); setDeal(o); }} /></View> : null}
            </View>
          </View>
        ))}
      </BottomSheet>
      {deal ? <ResaleDealDialog bookingId={Number(deal.LandBookingId)} sellerId={Number(deal.CustomerId)} onClose={() => setDeal(null)} /> : null}
    </>
  );
}

// ── Broker Master: one broker ────────────────────────────────────────────────
/** The web's broker window (CrmBrokerMaster.tsx): deals and commission, the profile, the linked deals. */
export function BrokerScreen() {
  const nav = useNavigation<Nav>();
  const { canAccessPage } = useAuth();
  const { broker: b } = useRoute<RouteProp<MainStackParamList, "CrmBroker">>().params;
  const sumQ = useQuery({ queryKey: ["crm-band", "brokers"], queryFn: () => crmGet<Row[]>("/api/crm/brokerage/broker-summary") });
  const dealsQ = useQuery({ queryKey: ["crm-brokerage-deals", b.LHeadId], queryFn: () => crmGet<Row[]>(`/api/crm/brokerage/broker-deals/${b.LHeadId}`) });
  const sum = sumQ.data?.find((s) => Number(s.BrokerId) === Number(b.LHeadId));
  const deals = dealsQ.data ?? [];
  const inr = (v: unknown, or: number) => `₹${Number(v ?? or).toLocaleString("en-IN")}`;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 96 }}>
      <Section title={b.LHeadName} right={<Pill label={b.LHeadStatus ? "Active" : "Inactive"} />}>
        <Kv label="Linked Deals" value={String(sum?.DealCount ?? deals.length)} />
        <Kv label="Commission Earned" value={money(sum?.TotalCommission ?? 0)} strong />
        <Kv label="Total Paid" value={money(sum?.TotalPaid ?? 0)} />
        <ContactKeys mobile={b.LHeadPhone} />
      </Section>
      <Section title="Profile">
        <Kv label="Contact Person" value={b.LHeadContactPerson} />
        <Kv label="Phone" value={b.LHeadPhone} />
        <Kv label="Email" value={b.LHeadEmail} />
        <Kv label="RERA Number" value={b.LHeadRera} />
        <Kv label="PAN" value={panDisplay(b.LHeadPan)} />
        <Kv label="GSTIN" value={b.LGST} />
        <Kv label="Payment Terms" value={b.LHeadPaymentTerms} />
        <Kv label="TDS (Sec. 194H)" value={b.IsTdsApplicable ? "Applicable" : "No"} />
        <Kv label="TDS Threshold" value={!b.IsTdsApplicable ? "—" : b.TdsLimitApplicable == null || b.TdsLimitApplicable ? `${inr(b.TdsSingleBillLimit, 30000)}/bill · ${inr(b.TdsYearlyLimit, 100000)}/yr` : "Every bill"} />
        <Kv label="Address" value={b.LHeadAddress} />
        {b.LHeadCertificateFileName ? (
          <LinkRow icon={FileText} title="RERA Certificate" sub={b.LHeadCertificateFileName}
            onPress={() => openDocument(`/api/account-head/${b.LHeadId}/certificate/file`, b.LHeadCertificateFileName).catch((e: Error) => toast.error(e.message))} />
        ) : <Kv label="RERA Certificate" value="Not uploaded" />}
      </Section>
      <Section title={`Linked Deals & Commissions (${deals.length})`}>
        {dealsQ.isLoading ? muted("Loading deals…") : dealsQ.isError ? muted((dealsQ.error as Error).message) : !deals.length ? <Empty text="No bookings linked to this broker yet." /> : deals.map((d) => (
          <LinkRow key={d.Id} title={joinDot(d.BookingNo, d.ApplicantName)} right={<Pill label={d.Status} />}
            sub={joinDot(d.ProjectName, d.UnitNo, d.RatePercent != null && `${d.RatePercent}%`, `Commission ${money(d.ComputedAmount)}`, `Paid ${money(d.TotalPaid)}`)}
            onPress={canAccessPage("crm-bookings") ? () => nav.navigate("CrmBooking", { bookingId: Number(d.BookingId), title: d.BookingNo }) : undefined} />
        ))}
        {canAccessPage("crm-brokerage") ? <View style={{ flexDirection: "row", marginTop: 8 }}><ActionKey outline label="Open Brokerage Payouts" onPress={() => nav.navigate("CrmRegister", { register: "brokerage" })} /></View> : null}
      </Section>
    </ScrollView>
  );
}
