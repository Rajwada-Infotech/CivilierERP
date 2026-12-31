// The CRM jobs staff do from the phone — each one the web's own form, sent to the same server route with the same
// fields, so the rules, rights and approvals stay the server's:
//   WelcomeCallScreen  log a welcome call (crmWelcomeCalls.js POST /) — the web's Welcome Calls "Log call"
//   PaymentScreen      a payment against a milestone (crmPayments.js PUT /:id) or an on-account deposit
//                      (POST /booking/:id/on-account) — both go to Finance, then the Directors, before they count
//   NewTicketScreen    raise a service ticket on a booking (crmServiceTickets.js POST /)
// NotePrompt is the small "why / what was done" box the ticket screen uses.
import { Fragment, useEffect, useRef, useState, useCallback, type ReactNode } from "react";
import { ActivityIndicator, Alert, RefreshControl, Linking, Modal, Platform, Pressable, Switch, Text, TextInput, TouchableOpacity, View } from "react-native";
import { KeyboardAvoid, KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BellRing, Building2, Car, Check, ChevronLeft, ChevronRight, FileText, House, Layers, LayoutGrid, Pause, Phone, Play, Search, Square, Tag, User, Wand2, type LucideIcon } from "lucide-react-native";
import { ConfirmSheet } from "@/components/ConfirmSheet";
import { CommonHeader } from "@/navigation/TopHeader";
import { useAuth } from "@/auth/AuthContext";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { crmGet, crmSend, getBookingPayments, type Row } from "@/api/crmApi";
import { createServiceTicket, getAssignableStaff, SLA_HOURS, TICKET_CATEGORIES, TICKET_PRIORITIES, type TicketCategory, type TicketPriority } from "@/api/serviceTicketApi";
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
  possNeedsCertificate, possNextStep, possSteps, possUnit, type PossHold, blockFacts, blockPlans, blockSpecMark, registerByKey, unitFacts, unitLock, unitPlans, plotStatusOf, plotValue, planFacts, planSchedule,
  GST_APPLIES_TO, gstAppliesLabel, gstWinner, tierCoverage, tierFor, TIER_FALLBACK_RATE, parkingTotal, parkingScope, parkingSlotStatus, parkingSlotLock, appSentBack, checklistStep,
} from "./crmRegisters";
import { EditSheet } from "./CrmRegisterScreen";
import { ActionBanner, ActionKey, BottomSheet, Button, CRM, ContactKeys, Empty, ErrorText, FlatSections, HeroSurface, Kv, Muted, ON_ACCENT, ON_HERO, Ring, SearchField, Tabs, Bar, useCardStyle, LinkRow, MONEY_TONE, MoneyHero, Pill, RoundKey, Section, Tap, fmtDate, isMoneyAmount, joinDot, money, panDisplay, words } from "./ui";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import * as Print from "expo-print";
import { Image } from "react-native";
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
// The web payment form's "Bank on file (KYC)" box: the buyer's bank, for reference only.
function KycBankBox({ bookingId }: { bookingId: number }) {
  const q = useQuery({ queryKey: ["crm-customer-bank", bookingId], staleTime: 30_000,
    queryFn: () => crmGet<Row | null>(`/api/crm/customer-bank-details/booking/${bookingId}`) });
  const k = q.data;
  const row = (l: string, v: unknown) => (
    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 10 }}>
      <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>{l}</Text>
      <Text numberOfLines={1} style={{ fontSize: 12.5, color: colors.foreground, flexShrink: 1, textAlign: "right" }}>{v ? String(v) : "—"}</Text>
    </View>
  );
  return (
    <View style={{ marginTop: 8, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, gap: 4 }}>
      <Text style={{ fontSize: 11.5, letterSpacing: 0.4, textTransform: "uppercase", color: colors.mutedForeground }}>Bank on file (KYC) — reference only</Text>
      {q.isLoading ? <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>Loading bank details…</Text>
        : q.isError ? <Text onPress={() => void q.refetch()} style={{ fontSize: 12.5, color: colors.destructive }}>Could not load KYC bank details. Retry</Text>
        : k?.BankName || k?.AccountNo ? <>{row("Bank", k.BankName)}{row("A/C no.", k.AccountNo)}{row("IFSC", k.IfscCode)}</>
        : <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>No KYC bank details on file.</Text>}
    </View>
  );
}

export function NotePrompt({ open, title, hint, placeholder, submitLabel, busy, danger, missing, optional, cancelLabel = "Cancel", onSubmit, onClose }: {
  open: boolean; title: string; hint: string; placeholder: string; submitLabel: string; busy?: boolean; danger?: boolean; cancelLabel?: string;
  /** The web's message when the note is left empty; the key then stays pressable. */
  missing?: string;
  /** The note may be left empty (the web's "Notes (optional)"). */
  optional?: boolean;
  onSubmit: (text: string) => void; onClose: () => void;
}) {
  const [text, setText] = useState("");
  useEffect(() => { if (open) setText(""); }, [open]);
  const tone = danger ? colors.destructive : CRM;
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal enabled={open} extraOffset={12} style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 20 }}>
        <View style={{ ...material.panel, borderRadius: 24, padding: 18 }}>
          <Text style={{ fontSize: 16, fontFamily: fonts.heading.bold, color: colors.foreground }}>{title}</Text>
          <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 4, marginBottom: 12 }}>{hint}</Text>
          <TextInput value={text} onChangeText={setText} placeholder={placeholder} placeholderTextColor={`${colors.mutedForeground}99`} multiline autoFocus
            style={{ minHeight: 96, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12, color: colors.foreground, fontFamily: fonts.body.regular, fontSize: 13.5, textAlignVertical: "top" }} />
          <View style={{ flexDirection: "row", gap: 10, marginTop: 14 }}>
            <Pressable onPress={onClose} style={{ flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border }}>
              <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{cancelLabel}</Text>
            </Pressable>
            <Pressable disabled={busy || (!missing && !optional && !text.trim())} onPress={() => (!text.trim() && missing ? toast.error(missing) : onSubmit(text.trim()))}
              style={{ flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 12, backgroundColor: tone, opacity: busy || (!missing && !optional && !text.trim()) ? 0.5 : 1 }}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: "#fff" }}>{submitLabel}</Text>}
            </Pressable>
          </View>
        </View>
      </KeyboardAvoid>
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
    if (!form.Outcome) return toast.error("Select an outcome above first");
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
    if (!form.Outcome) return toast.error("Select an outcome above first");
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
    const coBad = co ? coApplicantProblem(co) : "Name is required";
    if (coBad || !co) return toast.error(coBad ?? "Name is required");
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
            {note("Informal note only — the formal agreement date is proposed later on the Agreement page")}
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
          {docsQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : docs.length === 0 ? note("No documents attached yet.") : docs.map((d) => (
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
export const PAY_MODES = ["Cash", "Cheque", "NEFT", "RTGS", "UPI", "Home Loan", "Other"] as const;
const MODES_WITH_BANK = ["Cheque", "NEFT", "RTGS", "UPI", "Home Loan"];
export type PayMode = (typeof PAY_MODES)[number];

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
  const ok = !!pick;
  const tryApply = () => {
    if (!pick) return;
    if (!isMoneyAmount(n) || !(n > 0)) { toast.error("Enter a valid amount in rupees and paise"); return; }
    if (n > Math.round((Number(pick.AvailableBalance) || 0) * 100) / 100 || n > Math.round(balance * 100) / 100) { toast.error("The amount must fit both the available deposit and milestone balance"); return; }
    onApply(pick, n);
  };
  return (
    <Modal visible={!!milestone} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal enabled={!!milestone} extraOffset={12} style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 20 }}>
        <View style={{ maxHeight: "90%", ...material.panel, borderRadius: 24 }}>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 18, gap: 10 }}>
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
            <Pressable disabled={busy || !ok} onPress={tryApply}
              style={{ flex: 1, alignItems: "center", paddingVertical: 12, borderRadius: 12, backgroundColor: CRM, opacity: busy || !ok ? 0.5 : 1 }}>
              {busy ? <ActivityIndicator color="#fff" /> : <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: "#fff" }}>Apply</Text>}
            </Pressable>
          </View>
          </ScrollView>
        </View>
      </KeyboardAvoid>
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
    if (!(String(amount).trim() !== "" && isMoneyAmount(value) && value > 0)) return setError("Enter a valid amount received in rupees and paise");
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
    <CommonHeader
      title={toMilestone ? "Submit Payment" : "On-account Deposit"}
      subtitle={b ? joinDot(b.BookingNo, b.UnitNo, b.ApplicantName) : params.title || "Booking"}
      onBack={() => nav.goBack()}
    />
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
      <KeyboardAvoid style={{ flex: 1 }}>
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
        {mode && MODES_WITH_BANK.includes(mode) ? <KycBankBox bookingId={Number(params.bookingId)} /> : null}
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
      </KeyboardAvoid>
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
      const made = await createServiceTicket({ BookingId: Number(bookingId), Category: category, Priority: priority, Subject: subject.trim(), Description: description.trim() || undefined, AssignedTo: assignee?.Id });
      ["crm", "crm-booking-tickets", "maint-service-requests"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast.success(made?.TicketNo ? `Ticket ${made.TicketNo} raised` : "Service ticket raised");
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
        <Hint>{`${priority} priority sets an automatic ${SLA_HOURS[priority]}h SLA deadline from creation.`}</Hint>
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
      <OptionPickerModal visible={bookingPicker} title="Booking" searchable loading={bookingsQ.isLoading}
        options={(bookingsQ.data ?? []).map((x) => ({ key: String(x.Id), label: bookingLabel(x), sublabel: joinDot(x.ProjectName, x.Mobile) }))}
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
      toast.success(editId ? "Customer updated"
        : r?.linkedExisting ? `Lead linked to existing customer ${r.CustomerNo} (${r.CustomerName})`
        : `Customer ${r?.CustomerNo ?? ""} created`);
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
  PanNo: "", AadhaarNo: "", Occupation: "", AnnualIncome: "", ChequeNo: "", ChequeDate: "", TransactionRef: "", Notes: "",
  FinancingType: "",
};
type BankForm = typeof BANK_EMPTY;
// The web's REQUIRED_KEYS: the mandatory KYC and bank fields counted in "x of y".
const BANK_REQUIRED: (keyof BankForm)[] = ["AccountHolderName", "BankName", "BranchName", "AccountNo", "IfscCode", "PanNo", "AadhaarNo", "Occupation", "AnnualIncome"];
const BANK_UPPER: (keyof BankForm)[] = ["PanNo", "IfscCode"];
function bankErrors(form: BankForm) {
  const e: Partial<Record<keyof BankForm, string>> = {};
  if (form.PanNo && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(form.PanNo.toUpperCase())) e.PanNo = "Format: ABCDE1234F";
  if (form.AadhaarNo && !/^\d{12}$/.test(form.AadhaarNo.replace(/\s+/g, ""))) e.AadhaarNo = "Must be 12 digits";
  if (form.IfscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(form.IfscCode.toUpperCase())) e.IfscCode = "Format: ABCD0123456";
  if (form.AccountNo && !/^\d{6,20}$/.test(form.AccountNo)) e.AccountNo = "6–20 digits";
  if (form.AnnualIncome && (Number.isNaN(Number(form.AnnualIncome)) || Number(form.AnnualIncome) < 0)) e.AnnualIncome = "Enter a non-negative amount";
  return e;
}
const toBankForm = (d: Row | null | undefined): BankForm => (d ? {
  BankName: d.BankName || "", BranchName: d.BranchName || "", AccountNo: d.AccountNo || "",
  IfscCode: d.IfscCode || "", AccountHolderName: d.AccountHolderName || "",
  PanNo: d.PanNo || "", AadhaarNo: d.AadhaarNo || "",
  Occupation: d.Occupation || "", AnnualIncome: d.AnnualIncome != null ? String(d.AnnualIncome) : "",
  ChequeNo: d.ChequeNo || "", ChequeDate: d.ChequeDate ? String(d.ChequeDate).slice(0, 10) : "", TransactionRef: d.TransactionRef || "",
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
  const loanQ = useQuery({ queryKey: ["crm-loan-detail", bookingId],
    queryFn: () => orNull(`/api/crm/bookings/${bookingId}/loan`) });

  // The web's lock: once an agreement is drafted or a loan application is on file, only Financing Mode can change.
  // (A live agreement on the booking, or a loan past Not applied: the web's same rule.)
  const legalStarted = !!(checklistQ.data?.agreement && checklistQ.data.agreement.Status !== "Cancelled")
    || !!(loanQ.data?.HasLoanRecord && loanQ.data.SanctionStatus && !["NotApplied", "Rejected"].includes(loanQ.data.SanctionStatus)); // a rejected loan doesn't lock it
  const fieldsLocked = locked || legalStarted;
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
    if (hasErrors) { toast.error(Object.values(errors).filter(Boolean).join(" · ")); return; }
    setSaving(true);
    try {
      await crmSend(`/api/crm/customer-bank-details/booking/${bookingId}`, "PUT", { ...form, AadhaarNo: form.AadhaarNo.replace(/\s+/g, ""),
        AnnualIncome: form.AnnualIncome ? Number(form.AnnualIncome) : null, ChequeDate: form.ChequeDate || null });
      toast.success(`Bank & KYC saved for ${row.BookingNo} (${filled}/${BANK_REQUIRED.length} fields filled).`);
      ["crm-bank-detail", "crm-welcome-checklist"].forEach((k) => qc.invalidateQueries({ queryKey: [k, bookingId] }));
      qc.invalidateQueries({ queryKey: ["crm", "customer-bank-details"] });
      setUiLocked(true);
    } catch (e) { toast.error((e as Error).message || "Couldn't save the bank details."); }
    finally { setSaving(false); }
  };

  const field = (key: keyof BankForm, label: string, numeric = false, placeholder?: string) => (
    <TextField key={key} label={label} value={form[key]} disabled={fieldsLocked} placeholder={placeholder}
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

      {legalStarted ? (
        <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: "#b45309", marginBottom: 12, paddingHorizontal: 4 }}>
          <Text style={{ fontFamily: fonts.heading.semibold }}>Agreement / Loan workflow started.</Text> Bank & KYC fields are locked to protect legal documentation. You can still switch Financing Mode below
        </Text>
      ) : null}

      <Section title={isComplete ? "KYC complete" : `KYC ${pct}%`}>
        <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{filled} of {BANK_REQUIRED.length} mandatory KYC & bank fields filled</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 14, alignItems: "center", marginTop: 8 }}>
          {mark("Bank account", ["AccountHolderName", "BankName", "BranchName", "AccountNo", "IfscCode"].every((k) => String(form[k as keyof BankForm]).trim()))}
          {mark("PAN & Aadhaar", !!form.PanNo.trim() && !!form.AadhaarNo.trim())}
          {mark("Agreement ready", filled === BANK_REQUIRED.length)}
        </View>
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
            {field("BankName", "Bank", false, "e.g. HDFC Bank")}
            {field("BranchName", "Branch", false, "e.g. Salt Lake Sector V")}
            {field("AccountNo", "Account number", true, "Numeric account number")}
            {field("IfscCode", "IFSC", false, "e.g. HDFC0001234")}
            {field("AccountHolderName", "Account holder", false, "Full name as on bank passbook")}
          </FormSection>
          <FormSection title="Identity">
            {field("PanNo", "PAN", false, "ABCDE1234F")}
            {field("AadhaarNo", "Aadhaar number", true, "12-digit Aadhaar")}
          </FormSection>
          <FormSection title="Occupation and income">
            {field("Occupation", "Occupation", false, "e.g. Salaried / Business / Self-Employed")}
            {field("AnnualIncome", "Annual income (₹)", true, "e.g. 1800000")}
          </FormSection>
          <FormSection title="Initial Instrument & Notes">
            {field("ChequeNo", "Cheque / DD No.", false, "Optional")}
            <DateField label="Cheque Date" value={form.ChequeDate} disabled={fieldsLocked} onChange={(v) => setForm((f) => ({ ...f, ChequeDate: v ?? "" }))} />
            {field("TransactionRef", "UTR / Transaction Ref", false, "NEFT / RTGS / UPI ref")}
            {field("Notes", "Internal Notes", false, "Any bank verification notes or co-applicant KYC remarks…")}
          </FormSection>
          <FormSection title="Financing Mode">
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginBottom: 8 }}>Determines whether Home Loan sanction tracking applies before Agreement.</Text>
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
                StampDuty: amt.stamp !== "" ? amt.stamp : undefined, RegistrationFee: amt.fee !== "" ? amt.fee : undefined, Remarks: amt.remarks }), "Stamp duty and registration fee updated", () => setEditing(false))} />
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
              }), "Registration fees confirmed: now start the registry below.", () => { setConfirmAmount(""); setConfirmRemarks(""); setProof(null); })} /> : null}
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
    if (!bookingId) { toast.error("Booking is required"); return; }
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
  // Opened from a project's "Mark as Issued", it starts on the issue form; from its "File Application", on that project.
  const [mode, setMode] = useState<"view" | "edit" | "issue" | "create">(cert ? (params?.issue && cert.Status === "Applied" ? "issue" : "view") : "create");
  const [form, setForm] = useState<Row>(cert ? (params?.issue && cert.Status === "Applied" ? { ...formOf(cert), Status: "Received", ReceivedDate: "" } : formOf(cert)) : { ProjectId: params?.projectId ? String(params.projectId) : "", BlockId: params?.blockId ? String(params.blockId) : "", Scope: params?.blockId ? "block" : "project", CertType: "OC", Status: params?.status ?? "Applied", ApplicationDate: "", ReceivedDate: "", CertificateNo: "", IssuedBy: "", Remarks: "" });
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
      <Modal visible={releasing} transparent animationType="fade" onRequestClose={() => setReleasing(false)} statusBarTranslucent>
        <KeyboardAvoid modal enabled={releasing} extraOffset={12} style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
          <View style={{ maxHeight: "90%", ...material.panel, borderRadius: 24 }}>
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 18, gap: 10 }}>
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
            </ScrollView>
          </View>
        </KeyboardAvoid>
      </Modal>
    </ScrollView>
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
  const bkQ = useQuery({ queryKey: ["crm-booking", bookingId], queryFn: () => crmGet<{ booking: Row; agreement: Row | null; paymentSummary?: Row | null }>(`/api/crm/bookings/${bookingId}`) });
  const booking = bkQ.data?.booking;
  // The web's rule: a slot that is paid (or, on a parking-only booking, the whole booking paid) can't be edited or released.
  const isParkingOnly = !!booking?.IsParkingOnly;
  const fullyPaid = Number(booking?.GrandTotal) > 0 && Math.round((Number(booking?.GrandTotal) - Number(bkQ.data?.paymentSummary?.totalPaid || 0)) * 100) / 100 < 1;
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
                      <Kv label="Receipt" value={p.ReceiptNo || (p.BookingId ? "Via booking" : "—")} />
                    </View>
                    {canEdit && !(p.PaymentStatus === "Paid" || (isParkingOnly && fullyPaid)) ? (
                      <View style={{ flexDirection: "row", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                        <ActionKey outline label="Edit" onPress={() => { setEditP(p.Id); setPForm({ Quantity: String(p.Quantity), RateOverride: String(p.RateSnapshot ?? "") }); }} />
                        {isParkingOnly && parking.length <= 1
                          ? <Text style={{ fontSize: 12, color: colors.mutedForeground }}>A parking-only booking must keep at least one slot</Text>
                          : <ActionKey outline tone={colors.destructive} label="Release" onPress={() => releaseParking(p.Id)} />}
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

      <Modal visible={!!reasonFor} transparent animationType="fade" onRequestClose={() => setReasonFor(null)} statusBarTranslucent>
        <KeyboardAvoid modal enabled={!!reasonFor} extraOffset={12} style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
          <View style={{ maxHeight: "90%", ...material.panel, borderRadius: 24, padding: 18, gap: 12 }}>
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
        </KeyboardAvoid>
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
    } catch (e) { toast.error((e as Error).message || "Couldn't apply this payment to the milestone."); }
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

      {/* The web's View schedule: the booking's whole payment schedule, each milestone's paid of due, balance and state. */}
      <FormSection title="Payment schedule">
        {bkQ.isLoading || bkQ.isError ? null : !bk?.milestones?.length ? (
          <Text style={{ textAlign: "center", paddingVertical: 16, fontSize: 13, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>No milestones generated for this booking yet.</Text>
        ) : [...bk.milestones].sort((a, b) => Number(a.MilestoneNo) - Number(b.MilestoneNo)).map((m) => {
          const bal = Number(m.AmountDue) - Number(m.AmountPaid);
          const late = m.Status !== "Paid" && m.Status !== "Waived" && Number(m.DaysLate) > 0;
          const st = m.Status === "Paid" ? "Paid" : m.Status === "Waived" ? "Waived" : m.VirtuallyCovered ? "Covered on account" : late ? "Overdue" : "Pending";
          const tone = st === "Paid" || st === "Covered on account" ? "#16a34a" : st === "Overdue" ? colors.destructive : colors.mutedForeground;
          return (
            <View key={m.Id} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <Text style={{ width: 22, fontSize: 12, fontFamily: fonts.heading.semibold, color: colors.mutedForeground }}>{m.MilestoneNo}</Text>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: 13.5, fontFamily: fonts.body.medium, color: colors.foreground }}>{m.MilestoneName}</Text>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{`${m.DueDate ? fmtDate(m.DueDate) : "—"} · ${money(m.AmountPaid)} of ${money(m.AmountDue)}`}</Text>
              </View>
              <View style={{ alignItems: "flex-end" }}>
                <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground, fontVariant: ["tabular-nums"] }}>{bal > 0 ? money(bal) : "—"}</Text>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: tone }}>{st}</Text>
              </View>
            </View>
          );
        })}
      </FormSection>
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
export const BANK_FIELDS: [string, string][] = [
  ["BankName", "Bank Name"], ["BranchName", "Branch"], ["AccountNo", "Account No"], ["IfscCode", "IFSC Code"],
  ["AccountHolderName", "Account Holder Name"], ["PanNo", "PAN (Permanent Account Number)"], ["AadhaarNo", "Aadhaar No"],
  ["Occupation", "Occupation"], ["AnnualIncome", "Annual Income"],
];
/** The web's relation list (CoApplicantStep.tsx). */
export const CO_RELATIONS = ["Spouse", "Son", "Daughter", "Father", "Mother", "Brother", "Sister", "Friend", "Business Partner", "Other"] as const;
export const CO_FIELDS: [string, string][] = [
  ["Name", "Name"], ["Relation", "Relation"], ["Mobile", "Mobile"], ["Email", "Email"], ["PanNo", "PAN"], ["AadhaarNo", "Aadhaar"],
  ["DateOfBirth", "Date of birth"], ["Gender", "Gender"], ["Occupation", "Occupation"], ["AnnualIncome", "Annual income"],
  ["Address", "Address"], ["City", "City"], ["State", "State"], ["Pincode", "Pincode"], ["Notes", "Notes"],
];
/** The web's co-applicant checks (CoApplicantStep.tsx saveDraft), shared by the application form and the Welcome Call. */
export function coApplicantProblem(c: Row): string | null {
  const s = (k: string) => String(c[k] ?? "").trim();
  if (!s("Name")) return "Name is required";
  if (s("PanNo") && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(s("PanNo").toUpperCase())) return "Co-applicant PAN must be in format ABCDE1234F";
  if (s("AadhaarNo") && !/^\d{12}$/.test(s("AadhaarNo"))) return "Co-applicant Aadhaar must be exactly 12 digits";
  if (s("Pincode") && !/^\d{6}$/.test(s("Pincode"))) return "Co-applicant Pincode must be exactly 6 digits";
  if (s("Email") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s("Email"))) return "Enter a valid email address for the co-applicant";
  return null;
}
/** Unsaved application and co-applicant entries, kept in memory only (they hold PAN and Aadhaar), as the web keeps them
 * for its tab; reopened with "Unsaved entry restored" and cleared on save or Discard. */
const APP_DRAFTS = new Map<string, any>();
const ids = (csv: unknown) => String(csv ?? "").split(",").filter(Boolean);

export function ApplicationFormScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmApplicationForm">>();
  const [editId, setEditId] = useState<number | undefined>(params?.applicationId);
  const [step, setStep] = useState(params?.step ?? 1);
  const scrollRef = useRef<{ scrollTo: (o: { y: number; animated?: boolean }) => void } | null>(null);
  // The step strip keeps the step in view.
  const stripRef = useRef<{ scrollTo: (o: { x: number; animated?: boolean }) => void } | null>(null);
  useEffect(() => { stripRef.current?.scrollTo({ x: Math.max(0, (step - 2) * 120), animated: true }); }, [step]);
  const { canDoAction } = useAuth();
  const allowed = canDoAction("crm-applications", editId ? "edit" : "create");

  // The application, with its unit change (the web locks one whose unit change is sent for approval).
  const existing = useQuery({ queryKey: ["crm-application", editId], enabled: allowed && !!editId,
    queryFn: () => crmGet<{ application: Row; unitChange?: Row | null }>(`/api/crm/applications/${editId}`).then((d): Row => ({ ...d.application, _unitChange: d.unitChange ?? null })) });
  const ucLock = existing.data?._unitChange && !["Draft", "Completed", "Rejected", "Withdrawn"].includes(String(existing.data._unitChange.Status ?? "")) ? existing.data._unitChange : null;
  useEffect(() => {
    if (ucLock) { toast.info(`Unit change ${ucLock.RequestNo} is awaiting approval; its application is locked.`); nav.goBack(); }
  }, [!!ucLock]); // eslint-disable-line react-hooks/exhaustive-deps
  // What Data Review / booking approval sent back to this application (the web's CorrectionBanner).
  const sentBackQ = useQuery({ queryKey: ["crm-sent-back"], enabled: allowed && !!editId, queryFn: () => crmGet<{ rows: Row[] }>("/api/crm/dashboard/sent-back") });
  const turns = appSentBack(sentBackQ.data, editId);
  const flags = turns.filter((x) => x.Kind === "review" && x.State === "SentBack");
  const bounce = turns.find((x) => x.Kind === "booking" && x.State === "SentBack") ?? null;
  const resent = turns.filter((x) => x.State === "Resubmitted");
  const flaggedSteps = new Set(flags.map((x) => checklistStep(x.ItemKey)));
  const [resending, setResending] = useState<string | null>(null);
  const resend = async (fl: Row) => {
    setResending(String(fl.ItemKey));
    try {
      await crmSend(`/api/crm/bookings/${fl.BookingId}/checklist/${fl.ItemKey}/resubmit`, "PUT");
      toast.success(`${fl.Item} sent back to the verifier for a recheck`);
      qc.invalidateQueries({ queryKey: ["crm-sent-back"] });
      qc.invalidateQueries({ queryKey: ["crm-band"] }); // the registers' sent-back keys (Correct) read it too
    } catch (e) { toast.error((e as Error).message || "Couldn't send it for recheck"); }
    finally { setResending(null); }
  };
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

  // The web's "Unsaved entry restored": an entry left unsaved is put back when the form is opened again.
  const draftKey = `app:${editId ?? "new"}`;
  const [restored, setRestored] = useState(false);
  const baseline = useRef<string | null>(null);
  useEffect(() => {
    if ((editId && !existing.data) || baseline.current != null) return;
    const d = pick ? null : APP_DRAFTS.get(draftKey);
    if (d) { setF(d.f); setCustomer(d.customer); setRestored(true); toast.info("Unsaved entry restored"); }
    setTimeout(() => { baseline.current = d ? "" : JSON.stringify({ f, customer }); }, 0);
  }, [existing.data]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (baseline.current == null) return;
    const now = JSON.stringify({ f, customer });
    if (now === baseline.current) APP_DRAFTS.delete(draftKey); else APP_DRAFTS.set(draftKey, { f, customer });
  }, [f, customer]); // eslint-disable-line react-hooks/exhaustive-deps
  const discardDraft = () => { APP_DRAFTS.delete(draftKey); baseline.current = null; setRestored(false);
    nav.replace("CrmApplicationForm", params ?? {}); };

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
  const [co, setCo] = useState<Row | null>(() => {
    const d = editId ? APP_DRAFTS.get(`co:${editId}`) : null;
    if (d) setTimeout(() => toast.info("Unsaved co-applicant entry restored"), 0);
    return d ?? null;
  }); // the co-applicant being added (Id "new") or edited
  useEffect(() => { if (!editId) return; if (co) APP_DRAFTS.set(`co:${editId}`, co); else APP_DRAFTS.delete(`co:${editId}`); }, [co, editId]);
  const saveCo = () => {
    if (!co) return;
    const coBad = coApplicantProblem(co);
    if (coBad) return toast.error(coBad);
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
    if (!customer) return stop("Select a customer");
    if (!f.CompanyId || !f.ProjectId) return stop("Select a company and project");
    if (!f.UnitId && !f.PlotIds.length) return stop("Select a unit or plot");
    if (f.RatePerSqFt === "" || Number(f.RatePerSqFt) <= 0) return stop("Enter a valid Rate (₹/sqft)");
    // Once a unit is on the application a plan must be picked (the web's rule; a plot sale has none).
    if (!f.PlotIds.length && !f.PaymentPlanId) return stop("Select a Payment Plan for this unit");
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
        toast.success("Property selection updated");
        if (r?.parkingWarning) toast.error(r.parkingWarning);
        newId = editId;
      } else {
        const r = await crmSend<Row>("/api/crm/applications", "POST", { CustomerId: customer.Id, ...body });
        toast.success(`Application ${r?.ApplicationNo ?? ""} created`);
        if (r?.id) { newId = Number(r.id); setEditId(newId); nav.setParams({ applicationId: newId }); }
      }
      APP_DRAFTS.delete(`app:${editId ?? "new"}`); baseline.current = null; setRestored(false);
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
              {/* Flagged in Data Review — correct it here */}
              {flaggedSteps.has(n) ? <View accessibilityLabel="Flagged in Data Review — correct it here" style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: colors.destructive }} /> : null}
            </Pressable>
          );
        })}
      </ScrollView>
      <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 10, gap: 6 }}>
        <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border, overflow: "hidden" }}>
          <View style={{ width: `${((pos + 1) / shownSteps.length) * 100}%`, height: 4, backgroundColor: CRM }} />
        </View>
        <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: colors.mutedForeground }}>{`Step ${pos + 1} of ${shownSteps.length} · ${STEPS[step - 1]}`}</Text>
        <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>Complete this section, then select Next.</Text>
        {editId && existing.data?.Stage === "Converted" ? (
          <Pressable onPress={() => openDocument(`/api/crm/applications/${editId}/pdf`, `${existing.data?.ApplicationNo || "Application"}.pdf`).catch((e: Error) => toast.error(e.message))} hitSlop={6}>
            <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: CRM }}>Application form (PDF)</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );

  return (
    <FormScaffold tone={CRM} toneInk="#fff" header={head} scrollRef={scrollRef} onSubmit={next} submitLabel={nextLabel}
      cancelLabel={step === 1 ? "Cancel" : "Back"} onCancel={() => (step === 1 ? nav.goBack() : goStep(step - 1))} submitting={busy || stepBusy}>
      {flags.length || bounce ? (() => {
        const here = flags.filter((x) => checklistStep(x.ItemKey) === step), elsewhere = flags.filter((x) => checklistStep(x.ItemKey) !== step);
        const by = (x: Row) => `“${x.Reason || "no reason given"}” — ${x.ByName || "—"}, ${fmtDate(x.At)}`;
        return (
          <Section title="Sent back for correction">
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginBottom: 8 }}>
              {`${flags.length ? `${flags.length} item${flags.length === 1 ? "" : "s"} flagged in Data Review` : "Booking approval"} — fix it here, then send it for recheck.`}
            </Text>
            {bounce ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.foreground, marginBottom: 8 }}>{`Booking approval · ${by(bounce)}. Correct the application, then Submit Edits.`}</Text> : null}
            {here.map((x) => (
              <View key={String(x.ItemKey)} style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.border, gap: 6 }}>
                <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{x.Item}</Text>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{by(x)}</Text>
                <View style={{ flexDirection: "row" }}><ActionKey outline label={resending === String(x.ItemKey) ? "Sending…" : "Corrected — send for recheck"} onPress={() => resend(x)} /></View>
              </View>
            ))}
            {elsewhere.length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 6, alignItems: "center" }}>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{here.length ? "Also flagged:" : "Flagged on:"}</Text>
                {elsewhere.map((x) => (
                  <Pressable key={String(x.ItemKey)} onPress={() => goStep(checklistStep(x.ItemKey))} hitSlop={4}>
                    <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: colors.destructive }}>{`${STEPS[checklistStep(x.ItemKey) - 1] || `Step ${checklistStep(x.ItemKey)}`} — ${String(x.Item).split(/[(,]/)[0].trim()} ›`}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
          </Section>
        );
      })() : resent.length ? (
        <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: colors.mutedForeground, marginBottom: 12 }}>{`${resent.length} correction${resent.length === 1 ? "" : "s"} sent for recheck — waiting for the verifier.`}</Text>
      ) : null}
      {restored && step === 1 ? <ActionBanner tone="amber" title="Unsaved entry restored" sub="What you typed last time was put back." cta="Discard" onPress={discardDraft} /> : null}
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
            {parkType ? <NumberField label={parkType.NeedsRate ? "Price (required)" : "Price before GST — override rate for this customer"} value={parkRate} onChangeText={setParkRate} /> : null}
            {parkType && !parkType.NeedsRate && parkRate !== String(parkType.Charge ?? "") ? (
              <Pressable onPress={() => setParkRate(parkType.Charge != null ? String(parkType.Charge) : "")} hitSlop={6} style={{ marginBottom: 8 }}>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: CRM }}>Reset to master rate</Text>
              </Pressable>
            ) : null}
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
              <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginBottom: 8 }}>Pick an existing customer, or fill in a new person below</Text>
              {existing.data?.CustomerAddress ? (
                <Chips label="Address" options={["Own", "Same"] as const} value={co.Address === existing.data.CustomerAddress ? "Same" : "Own"}
                  labelOf={(v) => (v === "Same" ? "Same as applicant's address" : "Own address")}
                  onChange={(v) => setCo((x) => (v === "Same" ? { ...x, Address: existing.data?.CustomerAddress ?? "", City: existing.data?.CustomerCity ?? "", State: existing.data?.CustomerState ?? "", Pincode: existing.data?.CustomerPincode ?? "" }
                    : { ...x, Address: "", City: "", State: "", Pincode: "" }))} />
              ) : null}
              {CO_FIELDS.map(([k, lbl]) => k === "Relation" || k === "Gender"
                ? <Chips key={k} label={lbl} options={k === "Relation" ? CO_RELATIONS : (["Male", "Female", "Other"] as const)} value={(String(co[k] ?? "") || null) as string | null}
                    onChange={(v: string) => setCo((x) => ({ ...x, [k]: v }))} labelOf={(v: string) => v} />
                : k === "DateOfBirth"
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
      <NotePrompt open={cancelOpen} danger optional title="Cancel Application?" cancelLabel="Keep Application"
        hint={`${existing.data?.ApplicationNo ?? ""} for ${customer?.Name ?? existing.data?.ApplicantName ?? ""} will be moved to Cancelled.${existing.data?.PreferredUnitName || existing.data?.InterestedUnit || f.UnitId ? " Any hold on the picked unit — and any parking slot tied to it — is released immediately, so it's available for another application right away." : ""} This can't be undone; file a new application to reapply.`}
        placeholder="e.g. Applied by mistake, customer changed their mind…" submitLabel={stepBusy ? "Cancelling…" : "Cancel Application"} busy={stepBusy}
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
        {/* The web's View PDF: the signed-off verification checklist (GET /api/crm/welcome-checklist/:id/pdf). */}
        {locked ? <View style={{ flexDirection: "row", marginTop: 8 }}><ActionKey outline label="View PDF"
          onPress={() => openDocument(`${base}/pdf`, `WelcomeCall_Verification_${vc.bookingNo || params.title || params.bookingId}.pdf`).catch((e: Error) => toast.error(e.message))} /></View> : null}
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
                        <ActionKey half label={busy === it.ItemKey ? "Saving…" : "Mark resolved (issue fixed)"} onPress={() => run(it.ItemKey, () => crmSend(`${base}/items/${it.ItemKey}/resolve`, "POST"), "Recheck resolved — please re-verify and tick the item")} />
                      ) : (
                        <ActionKey half outline={!!it.IsChecked} label={busy === it.ItemKey ? "Saving…" : it.IsChecked ? "Untick" : "Verify"}
                          onPress={() => run(it.ItemKey, () => crmSend(`${base}/items/${it.ItemKey}`, "PUT", { IsChecked: !it.IsChecked, Remarks: remarkOf(it) }))} />
                      )}
                      {remarks[it.ItemKey] != null && remarks[it.ItemKey] !== (it.Remarks ?? "") ? (
                        <ActionKey half outline label="Save remarks" onPress={() => run(it.ItemKey, () => crmSend(`${base}/items/${it.ItemKey}`, "PUT", { IsChecked: !!it.IsChecked, Remarks: remarkOf(it) }), "Remarks saved")} />
                      ) : null}
                      {!open ? <ActionKey half outline tone={colors.destructive} label="Flag mismatch" onPress={() => setRecheckFor(it)} /> : null}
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
            <ActionKey label={busy === "submit" ? "Submitting…" : "Submit Verification"}
              onPress={() => run("submit", () => crmSend(`${base}/submit`, "POST"), "Welcome call verification submitted and locked")} />
          )}
        </View>
      ) : null}
      {canEdit && !locked ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground, marginTop: 6 }}>Every item must be checked, with no open rechecks, before this can be submitted.</Text> : null}
      <NotePrompt open={!!recheckFor} danger title={`Recheck: ${recheckFor?.Label ?? ""}`} hint="The assigned salesperson is notified to correct it."
        placeholder="Describe the mismatch or conflict" submitLabel="Send for recheck" busy={busy != null}
        missing="Describe the mismatch or conflict before sending for recheck"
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
  const cb = useBrand();
  const qc = useQueryClient();
  const id = Number(booking.Id);
  const [projectId, setProjectId] = useState(String(booking.ProjectId ?? ""));
  const [unitId, setUnitId] = useState("");
  const [reason, setReason] = useState("");
  const [picker, setPicker] = useState<null | "project" | "unit">(null);
  const [busy, setBusy] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  // The web's two steps: choose the new unit, then review old against new.
  const [cuStep, setCuStep] = useState<"unit" | "review">("unit");
  const [blockFilter, setBlockFilter] = useState("");
  const [unitSearch, setUnitSearch] = useState("");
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
  const missing = open ? "" : !next ? "Pick the new unit from the board." : blockers.length ? blockers[0] : !reason.trim() ? "Enter the reason." : "";
  const free = freeQ.data?.units ?? [];
  const nowValue = freeQ.data?.currentUnitValue ?? null;
  const blocksFree = Array.from(new Set(free.map((u) => String(u.blockName ?? "")).filter(Boolean))).sort();
  const shownFree = free.filter((u) => (!blockFilter || u.blockName === blockFilter) && (!unitSearch.trim()
    || [u.unitNo, u.blockName, u.unitType, String(u.floorNo ?? "")].some((x) => String(x || "").toLowerCase().includes(unitSearch.trim().toLowerCase()))));
  const borrowsRate = free.some((u) => !u.ownRate);
  const items: Row[] = o?.items ?? [];
  const invoices: Row[] = o?.invoices ?? [];
  const received = Number(o?.money?.Received || 0);
  const balance = next?.balance != null ? Number(next.balance) : null;
  const creditSide = balance != null && balance < 0;
  const travels = o?.travels;
  const delta = (a: unknown, b: unknown) => (a == null || b == null ? null : Number(b) - Number(a));
  const deltaText = (d: number | null) => (d == null ? "" : Math.abs(d) < 0.5 ? "Same price" : `${d > 0 ? "+" : "−"}${money(Math.abs(d))}`);
  const onApproval = [
    `${cur?.bookingNo || booking.BookingNo} closes as Unit Changed; its unit goes back on sale.`,
    `A new booking opens on ${next ? joinDot(next.projectName, next.blockName && `Block ${next.blockName}`, next.unitNo) : "the new unit"} for the same buyer, starting at Data Review for booking approval.`,
    `${money(received)} received moves to it in full; there is no separate unit-change fee${next?.isCrossCompany ? ", and the cross-company Fund Transfer needs Finance approval" : ""}.`,
    Number(o?.money?.WithFinance) > 0 ? `${money(o?.money?.WithFinance)} with Finance follows once verified.` : null,
    invoices.length ? `${invoices.map((i) => i.invoiceNo).join(", ")} ${invoices.length > 1 ? "are" : "is"} cancelled with a credit note.` : null,
    travels && (travels.CoApplicants || travels.Documents || travels.BankDetails || travels.LoanBank)
      ? `${[travels.CoApplicants ? "Co-applicants" : null, travels.Documents ? "KYC documents" : null, travels.BankDetails ? "bank details" : null, travels.LoanBank ? "home loan" : null].filter(Boolean).join(", ")} come across.`
      : travels?.BrokerName ? `Brokerage of ${travels.BrokerName} moves as it stands${Number(travels.BrokeragePaid) > 0 ? "; what is paid stays paid" : ""}.` : null,
  ].filter(Boolean) as string[];
  const head = (t: string) => <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: colors.mutedForeground, letterSpacing: 0.4, textTransform: "uppercase", marginTop: 6 }}>{t}</Text>;
  const note = (t: string) => <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{t}</Text>;
  const refresh = () => ["crm-booking", "crm", "crm-unit-change-options", "crm-unit-change-units", "unit-master"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

  const start = async () => {
    setBusy(true);
    try {
      const d = await crmSend<Row>(`/api/crm/bookings/${id}/unit-change`, "POST", { TargetUnitId: Number(unitId), Reason: reason.trim() });
      toast.success(d?.message || "Unit change started");
      refresh(); onClose();
      if (d?.applicationId) nav.navigate("CrmApplicationForm", { applicationId: Number(d.applicationId), step: 1 });
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  const row = (label: string, now: unknown, nx: unknown, d?: number | null, total?: boolean) => (
    <View key={label} style={{ flexDirection: "row", gap: 6, paddingVertical: 5, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Text style={{ flex: 1.1, fontSize: 12, fontFamily: total ? fonts.heading.semibold : fonts.body.medium, color: total ? colors.foreground : colors.mutedForeground }}>{label}</Text>
      <Text style={{ flex: 1, fontSize: 12, fontFamily: fonts.body.regular, color: colors.foreground }}>{String(now ?? "—")}</Text>
      <Text style={{ flex: 1, fontSize: 12, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{String(nx ?? "—")}</Text>
      <Text style={{ flex: 0.9, fontSize: 11.5, fontFamily: fonts.heading.semibold, textAlign: "right", color: d == null ? colors.mutedForeground : d < 0 ? cb.success : d > 0.5 ? cb.warning : colors.mutedForeground }}>{d === undefined ? "" : deltaText(d)}</Text>
    </View>
  );

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
        <View style={{ maxHeight: "92%", ...material.panel, borderRadius: 24 }}>
          <ScrollView contentContainerStyle={{ padding: 18, gap: 10 }} keyboardShouldPersistTaps="handled">
            <Text style={{ fontSize: 16, fontFamily: fonts.heading.bold, color: colors.foreground }}>Change Unit</Text>
            {note(`${booking.BookingNo} · move the buyer to another unit, here or in another project`)}
            {/* The web's money band: the buyer, price now, the new price, what is left to pay, what is with Finance. */}
            {cur ? (
              <View style={{ borderRadius: 16, padding: 12, backgroundColor: `${CRM}12`, gap: 4 }}>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{`${cur.bookingNo || booking.BookingNo} · booked ${fmtDate(cur.bookingDate)}`}</Text>
                <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{cur.customerName || booking.ApplicantName}</Text>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{joinDot(cur.projectName, cur.blockName && `Block ${cur.blockName}`, cur.unitNo, cur.unitType, cur.areaSqFt && `${cur.areaSqFt} sq ft`)}</Text>
                <Kv label="Received · moves in full" value={money(received)} strong />
                <Kv label="Price now" value={`${money(cur.grandTotal)} incl. GST`} />
                <Kv label="New price" value={next ? money(next.grandTotal) : "pick a unit"} />
                <Kv label={creditSide ? "Buyer's credit" : "Left to pay"} value={balance != null ? `${money(Math.abs(balance))} · ${creditSide ? "stays on account" : balance === 0 ? "fully paid" : "on the new booking"}` : "after the change"} />
                <Kv label="With Finance" value={`${money(o?.money?.WithFinance || 0)} · ${Number(o?.money?.NotSentToFinance) > 0 ? `${money(o?.money?.NotSentToFinance)} not sent yet` : "follows once verified"}`} />
                {note(open ? (open.status === "Draft" ? `Unit change ${open.requestNo} is started: finish its application and submit it for approval.` : `Unit change ${open.requestNo} is ${open.status}.`) : missing || "Continue in the application.")}
              </View>
            ) : null}
            {blockers.map((b) => <Text key={b} style={{ fontSize: 12, fontFamily: fonts.body.medium, color: colors.destructive }}>{b}</Text>)}
            {open ? (
              <>
                {head(`Unit change ${open.requestNo}`)}
                <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: colors.foreground }}>
                  {open.status === "Draft"
                    ? "This unit change is started. Its application is where you agree the new unit's rate and set the payment plan, parking and extra charges. The unit rate is prefilled and can be changed. Submitting the application sends the unit change for approval."
                    : `This unit change is ${open.status}: it is with the approvers. Nothing else can be started on this booking until it ends.`}
                </Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  {open.status === "Draft" ? <ActionKey half label="Continue in application" onPress={() => { onClose(); nav.navigate("CrmApplicationForm", { applicationId: open.applicationId, step: 1 }); }} /> : null}
                  <ActionKey half outline tone={colors.destructive} label="Withdraw" onPress={() => setWithdrawOpen(true)} />
                </View>
              </>
            ) : cuStep === "unit" ? (
              <>
                {head(`Choose the new unit (${shownFree.length})`)}
                {note(`${free.length} free in this project`)}
                <PickerRow label="Project" value={(() => { const nm = (projectsQ.data ?? []).find((p) => String(p.Id) === projectId)?.Name ?? booking.ProjectName ?? ""; return projectId === String(booking.ProjectId ?? "") ? `${nm} (this project)` : nm; })()} onPress={() => setPicker("project")} />
                {blocksFree.length > 1 ? <Chips label="Block" options={["", ...blocksFree]} value={blockFilter} onChange={setBlockFilter} labelOf={(v) => (v ? `Block ${v}` : "All blocks")} /> : null}
                <TextField label="Search unit or floor" value={unitSearch} onChangeText={setUnitSearch} />
                {freeQ.isLoading ? note("Loading units…") : !shownFree.length ? note("No free unit matches. Try another block, type or project.") : shownFree.slice(0, 60).map((u) => {
                  const on = String(u.id) === unitId;
                  const d = u.unitValue != null && nowValue != null ? Number(u.unitValue) - Number(nowValue) : null;
                  return (
                    <Pressable key={u.id} onPress={() => setUnitId(String(u.id))}
                      style={{ padding: 10, borderRadius: 12, borderWidth: on ? 2 : 1, borderColor: on ? CRM : colors.border, gap: 2 }}>
                      <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{joinDot(u.blockName && `Block ${u.blockName}`, u.floorNo != null && `Floor ${u.floorNo}`, u.unitNo, u.unitType)}</Text>
                      <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{`${u.areaSqFt ?? "—"} sq ft · ${money(u.ratePerSqFt)}${u.ownRate ? "" : "*"} · ${u.unitValue != null ? money(u.unitValue) : "—"}${d != null ? ` · ${deltaText(d)}` : ""}`}</Text>
                    </Pressable>
                  );
                })}
                {note(`Value is area × rate, before parking, charges and GST; the review prices it in full. The tag shows the difference against the current unit's value (${money(nowValue)}).${borrowsRate ? ` * No rate of its own: this booking's rate (${money(cur?.ratePerSqFt)} per sq ft) is used; it can be changed in the application.` : ""}`)}
              </>
            ) : cur && next ? (
              <>
                {head("Old and new")}
                {note(next.isCrossCompany ? "Another company · money moves by Fund Transfer" : next.isCrossProject ? "Another project" : "Same project")}
                <View>
                  {row("", "Now", "New", undefined)}
                  {row("Unit", joinDot(cur.blockName && `Block ${cur.blockName}`, cur.unitNo), joinDot(next.blockName && `Block ${next.blockName}`, next.unitNo))}
                  {row("Project", cur.projectName, next.projectName)}
                  {row("Type · floor", cur.unitType || "—", joinDot(next.unitType, next.floorNo != null && `Floor ${next.floorNo}`) || "—")}
                  {row("Saleable area", cur.areaSqFt && `${cur.areaSqFt} sq ft`, next.areaSqFt && `${next.areaSqFt} sq ft`)}
                  {row("Rate per sq ft", money(cur.ratePerSqFt), money(next.ratePerSqFt), delta(cur.ratePerSqFt, next.ratePerSqFt))}
                  {row("Unit value", money(cur.totalValue), money(next.unitPrice), delta(cur.totalValue, next.unitPrice))}
                  {row("Parking", money(cur.parkingTotal), money(next.parkingTotal), delta(cur.parkingTotal, next.parkingTotal))}
                  {row("Extra charges", money(cur.extraChargesTotal), money(next.extraChargesTotal), delta(cur.extraChargesTotal, next.extraChargesTotal))}
                  {row("GST", money(cur.gstAmount), money(next.gstAmount), delta(cur.gstAmount, next.gstAmount))}
                  {row("Price (incl. GST)", money(cur.grandTotal), money(next.grandTotal), delta(cur.grandTotal, next.grandTotal), true)}
                </View>
                {note(`${next.unitRate == null ? "This unit has no rate of its own: the booking's rate is used. " : ""}Priced at the unit's current rate, using the unit's GST rule. The application opens with that rate filled in so you can agree the final rate, payment plan, parking and extra charges before sending the change for approval.`)}
                {head(`Parking and extra charges (${items.length})`)}
                {note("The application starts with these; change them there")}
                {!items.length ? note("The booking has no parking or extra charges. Add any in the application.") : items.map((a, i) => (
                  <View key={`${a.kind}-${i}`} style={{ paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                    <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: colors.foreground }}>{`${a.kind === "Parking" ? "Parking" : "Extra charge"} · ${a.label}`}</Text>
                    <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: a.change === "kept" ? cb.success : colors.mutedForeground }}>{`${money(a.amount)} before GST · ${a.change === "kept" ? "Comes across" : "Stays behind: in the old project"}`}</Text>
                  </View>
                ))}
                {head("Money after the change")}
                <Kv label="Received, moves in full" value={money(received)} />
                <Kv label="New price (incl. GST)" value={money(next.grandTotal)} />
                {Number(o?.money?.WithFinance) > 0 ? <Kv label="With Finance, follows once verified" value={money(o?.money?.WithFinance)} /> : null}
                <Kv label={creditSide ? "Extra, stays as the buyer's credit" : balance === 0 ? "Nothing left to pay" : "Left to pay on the new booking"} value={balance != null ? money(Math.abs(balance)) : "—"} strong />
                {head("On approval")}
                {onApproval.map((t) => <Text key={t} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.foreground }}>{`• ${t}`}</Text>)}
                {invoices.map((i) => <Kv key={i.invoiceNo} label={joinDot(i.invoiceNo, i.type, fmtDate(i.invoiceDate)) + (i.timeBarred ? ` · Past the credit note deadline (${i.deadline})` : "")} value={money(i.amount)} />)}
                {head("Reason")}
                <TextField label="Reason" required value={reason} onChangeText={setReason} multiline placeholder="Why the buyer is changing the unit" />
              </>
            ) : null}
            {!open ? <Text style={{ fontSize: 12, fontFamily: missing ? fonts.body.regular : fonts.body.medium, color: missing ? colors.mutedForeground : cb.success }}>
              {missing || "Next: the application for the new unit, to settle rate, plan, parking and charges, then send it for approval."}</Text> : null}
            <View style={{ flexDirection: "row", gap: 8, marginTop: 4, flexWrap: "wrap" }}>
              <ActionKey label="Cancel" outline tone={colors.mutedForeground} onPress={onClose} />
              {open ? null : cuStep === "unit"
                ? <ActionKey label="Review" onPress={() => (next && !oQ.isFetching ? setCuStep("review") : toast.error("Pick the new unit from the board."))} />
                : <>
                    <ActionKey label="Change the unit" outline onPress={() => setCuStep("unit")} />
                    <ActionKey label={busy ? "Starting…" : "Continue in application"} onPress={() => (missing ? toast.error(missing) : start())} />
                  </>}
            </View>
          </ScrollView>
        </View>
      </KeyboardAvoid>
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
  type PKey = { label: string; go: () => void; danger?: boolean; outline?: boolean; heading?: string };
  const keys = (list: (false | null | undefined | PKey)[]) => {
    const l = list.filter(Boolean) as PKey[];
    return l.length ? (
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
        {l.map((k) => (
          <Fragment key={k.label}>
            {/* The web menu's group heading above the keys that follow (e.g. "Customer replied off the portal"). */}
            {k.heading ? <Text style={{ width: "100%", fontSize: 11.5, fontFamily: fonts.body.medium, color: colors.mutedForeground, marginTop: 4 }}>{k.heading}</Text> : null}
            <ActionKey half label={k.label} outline={k.outline || k.danger} tone={k.danger ? colors.destructive : undefined} onPress={k.go} />
          </Fragment>
        ))}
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
    else if (to === "certificates") nav.navigate("CrmRegister", { register: "oc-cc" });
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
        <Kv label="Booking value" value={money(r.RequiredAmount)} note="Payable on this booking" />
        <Kv label="Collected" value={`${money(r.Collected)}${Number(r.Collected) > Number(r.RequiredAmount) + 0.009 ? ` (${money(Number(r.Collected) - Number(r.RequiredAmount))} above booking value)` : ""}`} note={Number(r.Collected) > Number(r.RequiredAmount) + 0.009 ? undefined : "Received so far"} />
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
              { label: "Record acknowledgement", outline: true, heading: "Customer replied off the portal", go: () => open("proxyAck", { ProxyMethod: "Phone", ProxyRemarks: "" }) },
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
            <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>PDF or image, up to 25 MB.</Text>
          </View>
        ) : null}
      </Section> : null}
      <OptionPickerModal visible={typePick} title="Document" options={(docsQ.data?.types ?? []).map((t) => ({ key: t, label: t }))} selectedKey={docType || (docsQ.data?.types ?? [])[0] || null}
        onSelect={(k) => { setDocType(k ?? ""); setTypePick(false); }} onClose={() => setTypePick(false)} />

      <Modal visible={!!dlg} transparent animationType="fade" onRequestClose={() => setDlg(null)} statusBarTranslucent>
        <KeyboardAvoid modal enabled={!!dlg} extraOffset={12} style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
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
                  {staffQ.isSuccess && !(staffQ.data ?? []).length ? <Text style={DLG_NOTE}>Keys handed by: No staff listed</Text> : null}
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
        </KeyboardAvoid>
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
  // The web dialog's Invoice summary: one line per invoice it will generate.
  const chosen = deposits.find((x) => String(x.Id) === deposit);
  const lines = kind === "Milestone" ? milestones.filter((m) => ticked.includes(m.Id)).map((m) => ({ label: String(m.MilestoneName), amount: Number(m.AmountDue) }))
    : kind === "OnAccount" ? (chosen ? [{ label: String(chosen.ReceiptNo), amount: Number(chosen.Amount) }] : [])
    : Number(amount) > 0 ? [{ label: kind, amount: Number(amount) }] : [];
  // Why a milestone can or can't be invoiced (the web's getMilestoneInsight).
  const insight = (m: Row) => {
    const inv = invoices.find((i) => i.MilestoneId === m.Id && live(i));
    return m.Status === "Waived" ? "Waived" : inv ? `Invoiced (${inv.InvoiceNo})` : m.DemandStatus === "Pending" ? "Demand required first" : "Due for invoicing";
  };
  const year = new Date().getFullYear();

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
        <View style={{ maxHeight: "92%", ...material.panel, borderRadius: 24 }}>
          <ScrollView contentContainerStyle={{ padding: 18, gap: 10 }} keyboardShouldPersistTaps="handled">
            <Text style={DLG_TITLE}>Generate invoice</Text>
            {detailQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : nonInvoice ? (
              <>
                <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>Final-invoice customer</Text>
                <Text style={DLG_NOTE}>This customer receives a single final tax invoice once all milestones are settled. Milestone, on-account, maintenance, and other invoices are disabled. To switch to milestone billing, update the customer's invoice mode first.</Text>
                <Text style={{ ...DLG_NOTE, color: colors.foreground }}>{finalInv ? `Final invoice ${finalInv.InvoiceNo} has been issued.` : finalDue ? `Final invoice ${money(detailQ.data?.booking?.GrandTotal)}`
                  : `${money(outstanding.reduce((t, m) => t + Number(m.AmountDue || 0) - Number(m.AmountPaid || 0), 0))} remains outstanding. The final invoice can be issued once all milestones are settled.`}</Text>
                {finalDue && !finalInv ? <Text style={DLG_NOTE}>Assigned the next invoice number and published to the customer portal. Generated invoices cannot be deleted, only voided with a reason.</Text> : null}
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <ActionKey label={finalDue && !finalInv ? "Cancel" : "Close"} outline tone={colors.mutedForeground} onPress={onClose} />
                  {finalDue && !finalInv ? <ActionKey label={busy ? "Generating…" : "Generate"} onPress={generateFinal} /> : null}
                </View>
              </>
            ) : finalInv ? (
              <>
                <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{`Covered by final invoice ${finalInv.InvoiceNo}`}</Text>
                <Text style={DLG_NOTE}>Void the final invoice first if you need to issue separate milestone invoices.</Text>
                <View style={{ flexDirection: "row" }}><ActionKey label="Close" outline tone={colors.mutedForeground} onPress={onClose} /></View>
              </>
            ) : (
              <>
                <Chips label="Invoice category" options={kinds} value={kind} onChange={(k) => { setKind(k); setAck(false); }}
                  labelOf={(k) => (k === "Milestone" ? `Milestones (${ready.length})` : k === "OnAccount" ? `On-account deposit (${deposits.length})` : k)} />
                {kind === "Milestone" ? (milestones.length === 0 ? <Text style={DLG_NOTE}>No payment plan on this booking.</Text> : (
                  <>
                    <Pressable disabled={!ready.length} onPress={() => setTicked(ticked.length === ready.length ? [] : ready.map((m) => m.Id))}
                      style={{ flexDirection: "row", alignItems: "center", gap: 10, opacity: ready.length ? 1 : 0.5 }}>
                      <Square size={16} color={ready.length && ticked.length === ready.length ? CRM : colors.mutedForeground} fill={ready.length && ticked.length === ready.length ? CRM : "transparent"} />
                      <Text style={{ flex: 1, fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{`All due for invoicing (${ready.length})`}</Text>
                    </Pressable>
                    <Text style={DLG_NOTE}>Each selected milestone generates its own invoice</Text>
                    {milestones.map((m) => {
                      const on = ticked.includes(m.Id);
                      const can = ready.some((x) => x.Id === m.Id);
                      return (
                        <Pressable key={m.Id} disabled={!can} onPress={() => setTicked((t) => (on ? t.filter((x) => x !== m.Id) : [...t, m.Id]))}
                          style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: on ? CRM : colors.border }}>
                          <Square size={16} color={on ? CRM : colors.mutedForeground} fill={on ? CRM : "transparent"} style={{ opacity: can ? 1 : 0.3 }} />
                          <View style={{ flex: 1, minWidth: 0 }}>
                            <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.body.medium, color: can ? colors.foreground : colors.mutedForeground }}>{`${m.MilestoneNo}. ${m.MilestoneName}`}</Text>
                            <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: can ? "#d97706" : colors.mutedForeground }}>{insight(m)}</Text>
                          </View>
                          <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{money(m.AmountDue)}</Text>
                        </Pressable>
                      );
                    })}
                  </>
                )) : kind === "OnAccount" ? (
                  <>
                    <Chips label="Deposit to invoice" options={deposits.map((p) => String(p.Id))} value={deposit} onChange={setDeposit}
                      labelOf={(v) => { const p = deposits.find((x) => String(x.Id) === v); return p ? `${p.ReceiptNo} · ${money(p.Amount)}` : v; }} />
                    {!deposit ? <Text style={DLG_NOTE}>Select an on-account deposit</Text> : null}
                    <Text style={DLG_NOTE}>{`On account: ${money((oaQ.data as { availableBalance?: number } | undefined)?.availableBalance ?? 0)}`}</Text>
                  </>
                ) : (
                  <>
                    <NumberField label="Invoice amount" required value={amount} onChangeText={setAmount} />
                    <DateField label="Invoice date" value={date} onChange={(v: string) => setDate(v)} />
                  </>
                )}
                {kind !== "Milestone" ? (
                  <>
                    <TextField label="Description (optional)" value={desc} onChangeText={setDesc} />
                    <Chips label="Numbering series" options={["auto", "prefix", "custom"] as const} value={numMode} onChange={setNumMode}
                      labelOf={(m) => (m === "auto" ? "Standard series" : m === "prefix" ? "Custom prefix" : "Exact number")} />
                    {numMode !== "auto" ? <TextField label={numMode === "prefix" ? "Invoice number prefix" : "Exact invoice number"} value={numText} placeholder={numMode === "prefix" ? "TSTRSD" : undefined}
                      onChangeText={(v) => setNumText(numMode === "prefix" ? v.toUpperCase().slice(0, 10) : v.slice(0, 30))} autoCapitalize="characters" /> : null}
                    <Text style={DLG_NOTE}>{numMode === "auto" ? `Assigned automatically from the standard INV-${year}-NNNNN sequence.` : numMode === "prefix" ? `Generated as ${numText.trim() || "PREFIX"}-${year}-NNNNN in its own series.` : "Must be unique across all existing invoices."}</Text>
                  </>
                ) : null}
                {unlinked ? (
                  <View style={{ gap: 8, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: "#f59e0b80" }}>
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.foreground }}>
                      {`This booking has ${money(outstanding.reduce((t, m) => t + Number(m.AmountDue || 0) - Number(m.AmountPaid || 0), 0))} outstanding on its payment plan. This invoice is outside the payment schedule and does not adjust any milestone.`}
                    </Text>
                    <Pressable onPress={() => setAck(!ack)} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                      <Square size={16} color={ack ? CRM : colors.mutedForeground} fill={ack ? CRM : "transparent"} />
                      <Text style={{ flex: 1, fontSize: 12.5, fontFamily: fonts.body.medium, color: colors.foreground }}>Confirm this invoice is separate from the payment plan balance</Text>
                    </Pressable>
                  </View>
                ) : null}
                <View style={{ gap: 4, paddingTop: 8, borderTopWidth: 1, borderTopColor: colors.border }}>
                  <Text style={{ fontSize: 11.5, letterSpacing: 0.4, textTransform: "uppercase", color: colors.mutedForeground }}>Invoice summary</Text>
                  {!lines.length ? <Text style={DLG_NOTE}>Select items above to preview.</Text> : lines.map((l) => (
                    <View key={l.label} style={{ flexDirection: "row", justifyContent: "space-between", gap: 10 }}>
                      <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, color: colors.foreground }}>{l.label}</Text>
                      <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{money(l.amount)}</Text>
                    </View>
                  ))}
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" }}>
                    <Text style={DLG_NOTE}>{`${lines.length} invoice${lines.length === 1 ? "" : "s"}`}</Text>
                    <Text style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: colors.foreground }}>{money(lines.reduce((t, l) => t + l.amount, 0))}</Text>
                  </View>
                </View>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  <ActionKey label="Cancel" outline tone={colors.mutedForeground} onPress={onClose} />
                  <ActionKey label={busy ? "Generating…" : "Generate"} onPress={generate} />
                </View>
              </>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoid>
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
      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)} statusBarTranslucent>
        <KeyboardAvoid modal enabled={open} extraOffset={12} style={{ flex: 1, ...material.scrim }}>
          <Pressable style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} onPress={() => setOpen(false)} />
          <View style={{ margin: 24, marginTop: 64, ...material.panel, borderRadius: 24, maxHeight: "76%" }}>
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
          </View>
        </KeyboardAvoid>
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
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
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
      </KeyboardAvoid>
    </Modal>
  );
}

// ── Auto Project Setup ────────────────────────────────────────────────────────
// The web's Auto Project Setup (src/pages/CRM/CrmProjectAutoSetup.tsx and autoSetup/*), on the phone: the project and
// its type, a picture of each tower, then the steps — blocks, floors, each block's unit mix — and Generate units.
// Same routes as the web (/api/crm/project-auto-setup/*, /api/unit-master/:id), so the server's checks and locks apply.
const APS = "/api/crm/project-auto-setup";
type ApsMix = { UnitType: string; UnitKind?: string | null; Count: number | string; CarpetAreaSqFt?: any; BuiltUpAreaSqFt?: any; SuperBuiltUpAreaSqFt?: any; OpenTerraceAreaSqFt?: any; RatePerSqFt?: any };
type ApsFloor = { Id: number; FloorNo: number; FloorLabel: string; HasUnits: boolean; IsGenerated: boolean; UnitCount: number; GeneratedUnitCount: number; ownMix: ApsMix[] | null };
type ApsKind = { Code: string; Name: string; IsCommercial: boolean };
type ApsLayout = { label: string; roomCount: number; ownerVillaTypeId?: number | null };
const apsTotal = (rows?: ApsMix[] | null) => (rows || []).reduce((s, r) => s + (parseInt(String(r.Count), 10) || 0), 0);
const apsDescribe = (rows?: ApsMix[] | null) => (rows || []).filter((r) => (parseInt(String(r.Count), 10) || 0) > 0).map((r) => `${r.Count} × ${r.UnitType}`).join(" + ") || "—";
const apsPlural = (n: number, w: string) => `${Number(n || 0).toLocaleString("en-IN")} ${w}${n === 1 ? "" : "s"}`;
/** A-Z then AA, AB… (the web's generateNames), skipping names the project already has. */
function apsNames(count: number, scheme: "Alphabetical" | "Numeric" | "Custom", taken: Set<string>) {
  if (scheme === "Custom") return Array.from({ length: count }, () => "");
  const alpha = (i: number) => { let n = i + 1, s = ""; while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; };
  const out: string[] = [];
  for (let i = 0, g = 0; out.length < count && g < count + 10000; i++, g++) {
    const c = scheme === "Alphabetical" ? alpha(i) : String(i + 1);
    if (!taken.has(c.toLowerCase())) out.push(c);
  }
  return out;
}
const apsDupe = (name: string, idx: number, batch: string[], taken: Set<string>) => {
  const n = name.trim().toLowerCase();
  return !!n && (taken.has(n) || batch.some((o, i) => i !== idx && o.trim().toLowerCase() === n));
};
/** Why a unit can't be changed (the web's lockOf), or null when free. */
const apsLock = (u: Row): { text: string; tone: "red" | "amber" } | null =>
  u.LockBookingNo ? { text: "Booked", tone: "red" } : u.LockHoldId ? { text: "On hold", tone: "amber" }
    : u.LockApplicationNo ? { text: "Applied", tone: "amber" } : u.LockAllotmentId ? { text: "Allotted", tone: "amber" } : null;

function ApsChip({ label, on, onPress, tone }: { label: string; on?: boolean; onPress?: () => void; tone?: string }) {
  const b = useBrand();
  const c = tone || b.accent;
  return (
    <Tap disabled={!onPress} onPress={onPress} style={({ pressed }) => ({
      paddingHorizontal: 12, height: 32, borderRadius: 16, justifyContent: "center", opacity: pressed ? 0.75 : 1,
      backgroundColor: on ? c : `${c}14`, borderWidth: 1, borderColor: on ? c : `${c}33` })}>
      <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: on ? ON_ACCENT : c }}>{label}</Text>
    </Tap>
  );
}

/** One numbered step card: a tick when done, a blue edge on the one to do next. */
function ApsStep({ n, title, sub, done, active, right, children, icon: Icon }: { icon?: LucideIcon; n: number; title: string; sub?: string; done?: boolean; active?: boolean; right?: ReactNode; children?: ReactNode }) {
  const b = useBrand();
  const card = useCardStyle();
  return (
    <View style={[card, { marginBottom: 12, padding: 14, gap: 12 }, active ? { borderColor: b.accent, borderWidth: 1.5 } : null]}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <View style={{ width: 34, height: 34, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: done ? b.successSoft : b.accentSoft }}>
          {done ? <Check size={17} color={b.success} /> : Icon ? <Icon size={17} color={b.accent} /> : <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 14, color: b.accent }}>{n}</Text>}
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: 11, fontFamily: fonts.body.medium, color: done ? b.success : active ? b.accent : b.textFaint, letterSpacing: 0.2 }}>{`Step ${n}${done ? " · Done" : active ? " · Next" : ""}`}</Text>
          <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15.5, color: b.textPrimary }}>{title}</Text>
          {sub ? <Text style={{ fontFamily: fonts.body.regular, fontSize: 12.5, color: b.textSecondary, marginTop: 1 }}>{sub}</Text> : null}
        </View>
        {right}
      </View>
      {children}
    </View>
  );
}

/** A block drawn as its tower: top floor first; filled = units made, dashed = still to make. */
function ApsTower({ name, floors, units, selected, onPress }: { name: string; floors: Row[]; units: number; selected: boolean; onPress: () => void }) {
  const b = useBrand();
  const shown = [...floors].filter((f) => f.FloorNo !== -1).sort((x, y) => y.FloorNo - x.FloorNo);
  const h = shown.length > 10 ? Math.max(4, Math.floor(120 / shown.length) - 2) : 11;
  const pending = shown.some((f) => !f.IsGenerated && f.HasUnits);
  return (
    <Tap onPress={onPress} style={({ pressed }) => ({ alignItems: "center", gap: 6, padding: 10, borderRadius: 18, minWidth: 92, opacity: pressed ? 0.8 : 1,
      backgroundColor: selected ? b.accentSoft : "transparent", borderWidth: 1, borderColor: selected ? b.accent : "transparent" })}>
      <View style={{ gap: 3, minHeight: 40, justifyContent: "flex-end" }}>
        {shown.length ? shown.map((f) => (
          <View key={f.Id} style={{ width: 64, height: h, borderRadius: 3,
            backgroundColor: f.IsGenerated ? b.accent : "transparent",
            borderWidth: f.IsGenerated ? 0 : 1, borderStyle: "dashed", borderColor: f.HasUnits ? b.textSecondary : b.border }} />
        )) : <View style={{ width: 64, height: 40, borderRadius: 6, borderWidth: 1, borderStyle: "dashed", borderColor: b.border }} />}
        <View style={{ width: 76, height: 3, borderRadius: 2, backgroundColor: b.textFaint, marginLeft: -6 }} />
      </View>
      <Text numberOfLines={1} style={{ fontFamily: fonts.heading.semibold, fontSize: 14, color: b.textPrimary, maxWidth: 90 }}>{name}</Text>
      <Text style={{ fontFamily: fonts.body.medium, fontSize: 11.5, color: !shown.length || pending ? b.warning : b.textSecondary }}>
        {!shown.length ? "No floors" : units ? apsPlural(units, "unit") : "No units yet"}
      </Text>
    </Tap>
  );
}

/** Edits one mix (the typical floor or a floor's own): a card per type with its count, areas and rate. */
function ApsMixEditor({ rows, onChange, kinds, layouts }: { rows: ApsMix[]; onChange: (r: ApsMix[]) => void; kinds: ApsKind[]; layouts: ApsLayout[] }) {
  const b = useBrand();
  const [pickFor, setPickFor] = useState<number | null>(null);
  const commercial = kinds.filter((k) => k.IsCommercial);
  const set = (i: number, p: Partial<ApsMix>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  // The web's unitTypeOptions: types with a room layout (not a villa type's own), plus the current one if it isn't.
  const typeOptions = (cur?: string) => {
    const o = layouts.filter((t) => t.roomCount > 0 && !t.ownerVillaTypeId).map((t) => ({ key: t.label, label: t.label }));
    if (cur && !o.some((x) => x.key === cur)) o.push({ key: cur, label: `${cur} (no layout yet)` });
    return [...o, ...commercial.map((k) => ({ key: `kind:${k.Code}`, label: k.Name, sublabel: "Commercial" }))];
  };
  const first = layouts.find((t) => t.roomCount > 0 && !t.ownerVillaTypeId)?.label ?? "";
  return (
    <View style={{ gap: 10 }}>
      {rows.map((r, i) => {
        const layout = !r.UnitKind && r.UnitType ? layouts.find((t) => t.label === r.UnitType) : null;
        return (
          <View key={i} style={{ borderRadius: 16, borderWidth: 1, borderColor: b.border, padding: 12, gap: 2, backgroundColor: b.surfaceGlass }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <Tap onPress={() => setPickFor(i)} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
                <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: b.textPrimary }}>{r.UnitType || "Choose type"}</Text>
                <ChevronRight size={15} color={b.textSecondary} />
              </Tap>
              {rows.length > 1 ? (
                <Tap onPress={() => onChange(rows.filter((_, j) => j !== i))} hitSlop={8}>
                  <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 12.5, color: b.danger }}>Remove</Text>
                </Tap>
              ) : null}
            </View>
            {layout && layout.roomCount === 0 ? (
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.warning, marginBottom: 6 }}>
                {`"${r.UnitType}" has no room layout yet in Unit Composition — units will generate without DPR rooms.`}
              </Text>
            ) : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10 }}>
              {([["Count", "Units"], ["CarpetAreaSqFt", "Carpet (sq ft)"], ["BuiltUpAreaSqFt", "Built-up (sq ft)"], ["SuperBuiltUpAreaSqFt", "Super built-up (sq ft)"], ["RatePerSqFt", "Rate (₹ / sq ft)"]] as const).map(([k, l]) => (
                <View key={k} style={{ flexBasis: "46%", flexGrow: 1 }}>
                  <NumberField label={l} value={r[k] != null ? String(r[k]) : ""} onChangeText={(v) => set(i, { [k]: v })} />
                </View>
              ))}
            </View>
          </View>
        );
      })}
      <Tap onPress={() => onChange([...rows, { UnitType: first, Count: 1 }])} style={{ height: 46, borderRadius: 14, borderWidth: 1, borderStyle: "dashed", borderColor: b.accent, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 14, color: b.accent }}>+ Add a type</Text>
      </Tap>
      <OptionPickerModal visible={pickFor != null} searchable title="Unit type"
        options={pickFor != null ? typeOptions(rows[pickFor]?.UnitKind ? "" : rows[pickFor]?.UnitType) : []}
        selectedKey={pickFor != null ? (rows[pickFor]?.UnitKind ? `kind:${rows[pickFor].UnitKind}` : rows[pickFor]?.UnitType) : ""}
        onSelect={(k) => {
          if (pickFor != null && k) {
            if (k.startsWith("kind:")) { const kd = commercial.find((x) => x.Code === k.slice(5)); set(pickFor, { UnitKind: k.slice(5), UnitType: kd?.Name || k.slice(5) }); }
            else set(pickFor, { UnitKind: null, UnitType: k });
          }
          setPickFor(null);
        }}
        onClose={() => setPickFor(null)} />
    </View>
  );
}

// ── Unit naming (the web's NamingPanel): a ready-made style or your own parts, for the project or one block ──
type ApsPart = "tower" | "floor" | "unit";
type ApsBuilder = { order: ApsPart[]; tower: "NAME" | "T1"; floor: "1" | "01" | "FL1"; unit: "A" | "1" | "01" | "001"; ground: "G" | "GF" | "0"; sep: "/" | "-"; joinFloorUnit: boolean; skipIO: boolean };
const APS_NAMING_DEFAULT: ApsBuilder = { order: ["tower", "floor", "unit"], tower: "NAME", floor: "1", unit: "01", ground: "G", sep: "/", joinFloorUnit: true, skipIO: false };
const APS_TOK = { tower: { NAME: "{B}", T1: "T{T}" }, floor: { "1": "{F}", "01": "{F:2}", FL1: "FL{F}" }, unit: { A: "{L}", "1": "{N}", "01": "{N:2}", "001": "{N:3}" } } as const;
const apsPartTok = (x: ApsBuilder, p: ApsPart) => (APS_TOK[p] as Record<string, string>)[x[p]];
const apsKeyOf = (p: ApsPart, tok: string) => Object.keys(APS_TOK[p]).find((k) => (APS_TOK[p] as Record<string, string>)[k] === tok);
function apsTemplate(x: ApsBuilder) {
  const segs = ["{P}"];
  for (let i = 0; i < x.order.length; i++) {
    const p = x.order[i];
    if (x.joinFloorUnit && p === "floor" && x.order[i + 1] === "unit") { segs.push(apsPartTok(x, "floor") + apsPartTok(x, "unit")); i++; continue; }
    segs.push(apsPartTok(x, p));
  }
  return segs.join(x.sep);
}
function apsFromTemplate(tpl: string, skip: string | null, ground: string | null): ApsBuilder | null {
  for (const sep of ["/", "-"] as const) {
    const segs = tpl.split(sep);
    if (segs[0] !== "{P}") continue;
    const x: ApsBuilder = { ...APS_NAMING_DEFAULT, order: [], sep, joinFloorUnit: false, skipIO: (skip || "").includes("I"), ground: (["G", "GF", "0"].includes(ground || "") ? ground : "G") as ApsBuilder["ground"] };
    let ok = true;
    for (const s of segs.slice(1)) {
      const j = s.match(/^(FL\{F\}|\{F(?::2)?\})(\{L\}|\{N(?::\d)?\})$/);
      const f = j ? apsKeyOf("floor", j[1]) : apsKeyOf("floor", s), u = j ? apsKeyOf("unit", j[2]) : apsKeyOf("unit", s), t = apsKeyOf("tower", s);
      if (j && f && u) { x.floor = f as ApsBuilder["floor"]; x.unit = u as ApsBuilder["unit"]; x.order.push("floor", "unit"); x.joinFloorUnit = true; }
      else if (t) { x.tower = t as ApsBuilder["tower"]; x.order.push("tower"); }
      else if (!j && f) { x.floor = f as ApsBuilder["floor"]; x.order.push("floor"); }
      else if (!j && u) { x.unit = u as ApsBuilder["unit"]; x.order.push("unit"); }
      else { ok = false; break; }
    }
    if (ok && x.order.length === 3) return x;
  }
  return null;
}
function apsExample(x: ApsBuilder, short: string, block: string) {
  const letters = x.skipIO ? "ABCDEFGHJKLMNPQRSTUVWXYZ" : "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  const one = (fl: number, n: number) => apsTemplate(x).replace("{P}", short).replace("T{T}", "T1").replace("{B}", block)
    .replace("{F:2}", String(fl).padStart(2, "0")).replace("{F}", String(fl)).replace("{L}", letters[n - 1])
    .replace("{N:3}", String(n).padStart(3, "0")).replace("{N:2}", String(n).padStart(2, "0")).replace("{N}", String(n));
  return [one(1, 1), one(1, 2), one(12, 1)];
}
const APS_PRESETS: { title: string; hint: string; b: ApsBuilder }[] = [
  { title: "Floor + flat number", hint: "Most common", b: { ...APS_NAMING_DEFAULT } },
  { title: "Floor + letter", hint: "1A, 1B…", b: { ...APS_NAMING_DEFAULT, unit: "A" } },
  { title: "Wing + flat number", hint: "With a dash", b: { ...APS_NAMING_DEFAULT, sep: "-" } },
  { title: "Floor / Unit", hint: "Separate parts", b: { ...APS_NAMING_DEFAULT, unit: "1", joinFloorUnit: false } },
  { title: "Tower / Floor / Unit", hint: "T1, FL1…", b: { ...APS_NAMING_DEFAULT, tower: "T1", floor: "FL1", unit: "A", joinFloorUnit: false } },
];
const apsSame = (x: ApsBuilder, y: ApsBuilder) => apsTemplate(x) === apsTemplate(y) && x.skipIO === y.skipIO && x.ground === y.ground;
const APS_PART_LABEL: Record<ApsPart, string> = { tower: "Tower / Block", floor: "Floor", unit: "Unit" };
const APS_STYLES: Record<ApsPart, { value: string; label: (blk: string) => string }[]> = {
  tower: [{ value: "NAME", label: (blk) => `${blk} (block name)` }, { value: "T1", label: () => "T1, T2…" }],
  floor: [{ value: "1", label: () => "1, 2 … 12" }, { value: "01", label: () => "01, 02 … 12" }, { value: "FL1", label: () => "FL1, FL2…" }],
  unit: [{ value: "01", label: () => "01, 02…" }, { value: "1", label: () => "1, 2…" }, { value: "001", label: () => "001, 002…" }, { value: "A", label: () => "A, B…" }],
};
const APS_PATTERN_API = "/api/crm-naming-pattern";

/** A tappable card for one choice (a naming style). */
function ApsChoiceCard({ on, title, first, rest, onPress }: { on: boolean; title: string; first: string; rest?: string; onPress?: () => void }) {
  const b = useBrand();
  return (
    <Tap disabled={!onPress} onPress={onPress} style={({ pressed }) => ({ flexBasis: "46%", flexGrow: 1, borderRadius: 16, padding: 12, gap: 2, opacity: pressed ? 0.8 : 1,
      borderWidth: on ? 1.5 : 1, borderColor: on ? b.accent : b.border, backgroundColor: on ? b.accentSoft : b.surfaceGlass })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Text numberOfLines={1} style={{ flex: 1, fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{title}</Text>
        {on ? <Check size={14} color={b.accent} /> : null}
      </View>
      <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{first}</Text>
      {rest ? <Text numberOfLines={1} style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textFaint }}>{rest}</Text> : null}
    </Tap>
  );
}

function useApsNaming(projectId: string) {
  return useQuery({ queryKey: ["auto-setup-naming", projectId], enabled: !!projectId, queryFn: () => crmGet<Row>(`${APS}/naming?ProjectId=${projectId}`) });
}
/** Finds an identical saved pattern or makes one, then sets it for the project or a block (the web's save). */
async function apsSetPattern(naming: Row | undefined, projectId: string, scope: "UNIT" | "PARKING", template: string, ground: string, skip: string, level: "project" | "block", id: number) {
  let pattern = (naming?.patterns ?? []).find((p: Row) => p.Scope === scope && p.Template === template && (scope === "PARKING" || ((p.SkipLetters || "") === skip && p.GroundLabel === ground)));
  if (!pattern) {
    const r = await crmSend<{ id: number }>(APS_PATTERN_API, "POST", scope === "UNIT"
      ? { Name: template.replace("{P}", "Project"), Scope: "UNIT", Template: template, GroundLabel: ground, SkipLetters: skip, NumberStart: 1 }
      : { Name: template.replace("{P}", "Project"), Scope: "PARKING", Template: template, GroundLabel: "G", NumberStart: 1 });
    pattern = { Id: r.id };
  }
  await crmSend(`${APS}/naming`, "PUT", { Level: level, Id: level === "project" ? Number(projectId) : id, Scope: scope, PatternId: pattern.Id });
}

function ApsUnitNaming({ projectId, short, blocks, floors, canEdit, selId }: { projectId: string; short: string; blocks: Row[]; floors: Row[]; canEdit: boolean; selId?: number | null }) {
  const b = useBrand();
  const qc = useQueryClient();
  const namingQ = useApsNaming(projectId);
  const naming = namingQ.data;
  const [target, setTarget] = useState("project");
  const [x, setX] = useState<ApsBuilder>(APS_NAMING_DEFAULT);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [saving, setSaving] = useState(false);
  // Closed, the card shows the naming of the block in view (its own, or the project's it follows).
  useEffect(() => { if (!open) setTarget(selId != null && blocks.some((k) => k.Id === selId) ? String(selId) : "project"); }, [selId, open]);
  const current = !naming ? null : (naming.patterns ?? []).find((p: Row) => p.Id === (target === "project" ? naming.project?.UnitNamingPatternId
    : (naming.blocks ?? []).find((k: Row) => String(k.Id) === target)?.UnitNamingPatternId ?? naming.project?.UnitNamingPatternId)) ?? null;
  const saved = (current && apsFromTemplate(current.Template, current.SkipLetters, current.GroundLabel)) || APS_NAMING_DEFAULT;
  useEffect(() => { setX(saved); }, [current?.Id, target]);
  const anyGenerated = floors.some((f) => f.IsGenerated);
  const firstTime = !!naming && !naming.project?.UnitNamingPatternId && !(naming.blocks ?? []).some((k: Row) => k.UnitNamingPatternId) && !anyGenerated;
  const isOpen = open || firstTime;
  const blockName = target === "project" ? blocks[0]?.BlockName ?? "A" : blocks.find((k) => String(k.Id) === target)?.BlockName ?? "A";
  const canJoin = x.order.indexOf("floor") + 1 === x.order.indexOf("unit");
  const eff: ApsBuilder = { ...x, joinFloorUnit: x.joinFloorUnit && canJoin };
  const dirty = !apsSame(eff, saved);
  const tpl = apsTemplate(eff);
  const previewQ = useQuery({
    queryKey: ["auto-setup-naming-preview", projectId, target, tpl, eff.skipIO, eff.ground, floors.map((f) => `${f.Id}:${f.UnitCount}:${f.IsGenerated}`).join(",")],
    enabled: !!projectId && isOpen,
    queryFn: () => crmSend<{ clashCount: number; floors: { Clashes: string[]; Names: string[] }[] }>(`${APS}/naming-preview`, "POST",
      { ProjectId: Number(projectId), Draft: { Template: tpl, SkipLetters: eff.skipIO ? "IO" : null, GroundLabel: eff.ground, BlockId: target === "project" ? null : Number(target) } }),
  });
  const pending = previewQ.data?.floors.reduce((s, f) => s + f.Names.length, 0) ?? 0;
  const clashes = previewQ.data?.floors.flatMap((f) => f.Clashes) ?? [];
  const blockOwn = target !== "project" && !!(naming?.blocks ?? []).find((k: Row) => String(k.Id) === target)?.UnitNamingPatternId;
  const refresh = () => qc.invalidateQueries({ queryKey: ["auto-setup-naming", projectId] });
  const save = async () => {
    setSaving(true);
    try {
      await apsSetPattern(naming, projectId, "UNIT", tpl, eff.ground, eff.skipIO ? "IO" : "", target === "project" ? "project" : "block", Number(target));
      toast.success("Naming saved — new units will use it"); setOpen(false); refresh();
    } catch (e) { toast.error((e as Error).message); } finally { setSaving(false); }
  };
  const followProject = async () => {
    try { await crmSend(`${APS}/naming`, "PUT", { Level: "block", Id: Number(target), Scope: "UNIT", PatternId: null }); toast.success("This block now follows the project naming"); setOpen(false); refresh(); }
    catch (e) { toast.error((e as Error).message); }
  };
  const move = (i: number, d: -1 | 1) => setX((s) => { const o = [...s.order]; const j = i + d; if (j < 0 || j >= o.length) return s; [o[i], o[j]] = [o[j], o[i]]; return { ...s, order: o }; });
  const ex = apsExample(eff, short, blockName);
  const lbl = { fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary } as const;

  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1 }}>
          <Text style={lbl}>{isOpen ? "How should new units be named?" : "New units are named"}</Text>
          {!isOpen ? <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{apsExample(saved, short, blockName).join(", ")} …</Text> : null}
        </View>
        {canEdit && !isOpen ? <ApsChip label="Edit" onPress={() => setOpen(true)} /> : null}
        {isOpen && !firstTime ? <ApsChip label="Cancel" onPress={() => { setOpen(false); setX(saved); }} /> : null}
      </View>
      {isOpen ? (
        <>
          {blocks.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
              <ApsChip label="Whole project" on={target === "project"} onPress={() => setTarget("project")} />
              {blocks.map((k) => <ApsChip key={k.Id} label={`${k.BlockName}${(naming?.blocks ?? []).find((n: Row) => n.Id === k.Id)?.UnitNamingPatternId ? " · own" : ""}`} on={target === String(k.Id)} onPress={() => setTarget(String(k.Id))} />)}
            </ScrollView>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {APS_PRESETS.map((p) => {
              const pe = { ...p.b, skipIO: eff.skipIO, ground: eff.ground };
              const [first, ...rest] = apsExample(pe, short, blockName);
              return <ApsChoiceCard key={p.title} on={!custom && apsTemplate(pe) === tpl} title={p.title} first={first} rest={rest.join(", ")} onPress={canEdit ? () => { setX(pe); setCustom(false); } : undefined} />;
            })}
            <ApsChoiceCard on={custom || !APS_PRESETS.some((p) => apsTemplate({ ...p.b, skipIO: eff.skipIO, ground: eff.ground }) === tpl)} title="Your own" first="Arrange the parts" onPress={canEdit ? () => setCustom(true) : undefined} />
          </View>
          {custom ? (
            <View style={{ borderRadius: 16, borderWidth: 1, borderColor: b.border, padding: 12, gap: 10 }}>
              {x.order.map((p, i) => (
                <View key={p} style={{ gap: 6 }}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <Text style={[lbl, { flex: 1 }]}>{`${i + 1}. ${APS_PART_LABEL[p]}`}</Text>
                    <ApsChip label="↑" onPress={i ? () => move(i, -1) : undefined} />
                    <ApsChip label="↓" onPress={i < 2 ? () => move(i, 1) : undefined} />
                  </View>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {APS_STYLES[p].map((o) => <ApsChip key={o.value} label={o.label(blockName)} on={x[p] === o.value} onPress={() => setX((s) => ({ ...s, [p]: o.value }))} />)}
                  </View>
                </View>
              ))}
              <Text style={lbl}>Separator</Text>
              <View style={{ flexDirection: "row", gap: 6 }}>
                {(["/", "-"] as const).map((s) => <ApsChip key={s} label={s === "/" ? "Slash  /" : "Dash  -"} on={x.sep === s} onPress={() => setX((v) => ({ ...v, sep: s }))} />)}
                {canJoin ? <ApsChip label="Join floor + unit (101)" on={x.joinFloorUnit} onPress={() => setX((v) => ({ ...v, joinFloorUnit: !v.joinFloorUnit }))} /> : null}
              </View>
            </View>
          ) : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center" }}>
            <Text style={lbl}>Ground floor</Text>
            {(["G", "GF", "0"] as const).map((g) => <ApsChip key={g} label={g} on={x.ground === g} onPress={canEdit ? () => setX((v) => ({ ...v, ground: g })) : undefined} />)}
            <ApsChip label="Skip I and O" on={x.skipIO} onPress={canEdit ? () => setX((v) => ({ ...v, skipIO: !v.skipIO })) : undefined} />
          </View>
          <View style={{ borderRadius: 14, padding: 12, gap: 4, backgroundColor: dirty ? b.accentSoft : b.surfaceGlass }}>
            <Text style={lbl}>{dirty ? "Preview (unsaved)" : "Active format"}</Text>
            <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{ex.join(",  ")} …</Text>
            {previewQ.data ? (
              <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: clashes.length ? b.danger : b.textSecondary }}>
                {clashes.length ? `${apsPlural(clashes.length, "name")} already exist and would be skipped: ${clashes.slice(0, 4).join(", ")}${clashes.length > 4 ? "…" : ""}`
                  : pending ? `${apsPlural(pending, "unit")} still to generate will use this — no name clashes.` : "Only units generated from now on use this."}
              </Text>
            ) : null}
          </View>
          {canEdit ? (
            <View style={{ flexDirection: "row", gap: 8 }}>
              {blockOwn ? <ActionKey label="Use project naming" outline onPress={followProject} /> : null}
              {dirty ? <ActionKey label="Undo" outline tone={b.textSecondary} onPress={() => setX(saved)} /> : null}
              {dirty || firstTime ? <ActionKey label={saving ? "Saving…" : "Save naming"} onPress={save} /> : null}
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const APS_PARKING_PRESETS = [
  { title: "P + number", hint: "Most common", template: "{P}/{B}/P{N:2}" },
  { title: "P + plain number", hint: "P1, P2…", template: "{P}/{B}/P{N}" },
  { title: "Tower-wise", hint: "T1, T2…", template: "{P}/T{T}/P{N:2}" },
  { title: "With dashes", hint: "Dash separated", template: "{P}-{B}-P{N:2}" },
  { title: "3-digit number", hint: "Large lots", template: "{P}/{B}/P{N:3}" },
];
const apsParkEx = (tpl: string, short: string, blk: string) => [1, 2, 3].map((n) => tpl.replace("{P}", short).replace("T{T}", "T1").replace("{B}", blk)
  .replace("{N:3}", String(n).padStart(3, "0")).replace("{N:2}", String(n).padStart(2, "0")).replace("{N}", String(n)));

// ── Parking (the web's ParkingSetup): each block's mix of types with charge and GST, its slots, and Generate ──
type ApsParkRow = { ParkingType: string; Count: string; Charge: string; GstRate: string };
function ApsParking({ projectId, short, blocks, can }: { projectId: string; short: string; blocks: Row[]; can: { edit: boolean; create: boolean; del: boolean } }) {
  const b = useBrand();
  const qc = useQueryClient();
  const card = useCardStyle();
  const typesQ = useQuery({ queryKey: ["parking-master-types"], staleTime: 10 * 60_000, queryFn: () => crmGet<string[]>("/api/parking-master/types").catch(() => [] as string[]) });
  const slotsQ = useQuery({ queryKey: ["crm-auto-project-setup-parking-slots", projectId], enabled: !!projectId, queryFn: () => crmGet<{ slots: Row[] }>(`${APS}/projects/${projectId}/parking-slots`) });
  const mixQ = useQuery({ queryKey: ["auto-setup-parking-mix", projectId, blocks.map((k) => k.Id).join(",")], enabled: blocks.length > 0,
    queryFn: async () => Object.fromEntries(await Promise.all(blocks.map(async (k) => [k.Id, ((await crmGet<{ items: Row[] }>(`${APS}/blocks/${k.Id}/parking-template`).catch(() => ({ items: [] }))).items ?? [])
      .map((it: Row): ApsParkRow => ({ ParkingType: it.ParkingType, Count: String(it.Count), Charge: it.Charge != null ? String(it.Charge) : "", GstRate: it.GstRate != null ? String(it.GstRate) : "" }))]))) as Promise<Record<number, ApsParkRow[]>> });
  const namingQ = useApsNaming(projectId);
  const types = typesQ.data ?? [];
  const slots = slotsQ.data?.slots ?? [];
  const mixes = mixQ.data ?? {};
  const slotState = (s: Row) => (s.LockAllotmentId || s.LockBookingNo ? "Booked" : s.LockHoldId ? "On hold" : "Free");
  const tone = (st: string) => (st === "Booked" ? "#38BDF8" : st === "On hold" ? b.warning : b.success);
  const count = (rows: ApsParkRow[] = []) => rows.reduce((s, r) => s + (parseInt(r.Count, 10) || 0), 0);
  const value = (rows: ApsParkRow[] = []) => rows.reduce((s, r) => s + (parseInt(r.Count, 10) || 0) * (Number(r.Charge) || 0), 0);
  const planned = blocks.reduce((s, k) => s + count(mixes[k.Id]), 0);
  const toCreate = blocks.reduce((s, k) => s + (Number(k.ParkingSlotsToCreate) || 0), 0);
  const by = (st: string) => slots.filter((s) => slotState(s) === st).length;
  const refresh = () => ["crm-auto-project-setup-parking-slots", "auto-setup-parking-mix", "crm-auto-project-setup-status", "parking-master", "parking-slot-master", "crm-parking-matrix"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<{ blockId: number; rows: ApsParkRow[] } | null>(null);
  const [typePick, setTypePick] = useState<number | null>(null);
  const [openBlock, setOpenBlock] = useState<number | null>(null);
  const [slot, setSlot] = useState<Row | null>(null);
  const [slotEdit, setSlotEdit] = useState({ SlotNo: "", ParkingType: "" });
  const [slotTypePick, setSlotTypePick] = useState(false);
  const [confirmSlot, setConfirmSlot] = useState(false);
  const [namingOpen, setNamingOpen] = useState(false);
  const [namePick, setNamePick] = useState<string | null>(null);

  const saveMix = async () => {
    if (!edit) return;
    if (!edit.rows.length) { toast.error("Add at least one Parking Type row"); return; }
    if (edit.rows.some((r) => !r.ParkingType || !parseInt(r.Count, 10))) { toast.error("Every row needs a Parking Type and a Count of at least 1"); return; }
    setBusy(true);
    try {
      const d = await crmSend(`${APS}/blocks/${edit.blockId}/parking-template`, "PUT", { Items: edit.rows });
      toast.success(`Saved — ${apsPlural(Number(d.total), "slot")}`); setEdit(null); refresh();
    } catch (e) { toast.error((e as Error).message); setSlotErr((e as Error).message); } finally { setBusy(false); }
  };
  const generate = async (blockId?: number) => {
    setBusy(true);
    try {
      const d = await crmSend(`${APS}/generate-parking-slots`, "POST", { ProjectId: Number(projectId), ...(blockId ? { BlockIds: [blockId] } : {}) });
      if (d.createdCount === 0) toast.info("Nothing to create — every block already has the slots its mix asks for");
      else toast.success(`${apsPlural(d.createdCount, "parking slot")} created — e.g. ${(d.sample || []).slice(0, 3).join(", ")}`);
      refresh();
    } catch (e) { toast.error((e as Error).message); setSlotErr((e as Error).message); } finally { setBusy(false); }
  };
  const saveSlot = async () => {
    if (!slot) return;
    if (!slotEdit.SlotNo.trim()) { toast.error("Slot number is required"); return; }
    setBusy(true);
    try {
      const d = await crmSend(`/api/parking-slot-master/${slot.Id}`, "PUT", { ProjectId: slot.ProjectId, BlockId: slot.BlockId, SlotNo: slotEdit.SlotNo.trim(), ParkingType: slotEdit.ParkingType, IsActive: slot.IsActive !== false });
      toast.success(d.message || "Parking slot updated"); setSlot(null); refresh();
    } catch (e) { toast.error((e as Error).message); setSlotErr((e as Error).message); } finally { setBusy(false); }
  };
  const deleteSlot = async () => {
    if (!slot) return;
    setBusy(true);
    try { const d = await crmSend(`/api/parking-slot-master/${slot.Id}`, "DELETE"); toast.success(d.message || "Parking slot deleted"); setSlot(null); refresh(); }
    catch (e) { toast.error((e as Error).message); setSlotErr((e as Error).message); } finally { setBusy(false); }
  };
  const [slotErr, setSlotErr] = useState<string | null>(null);
  useEffect(() => setSlotErr(null), [slot, edit]);
  const naming = namingQ.data;
  const savedTpl: string = (naming?.patterns ?? []).find((p: Row) => p.Id === naming?.project?.ParkingNamingPatternId)?.Template ?? APS_PARKING_PRESETS[0].template;
  const chosenTpl = namePick ?? savedTpl;
  const nameFirst = !!naming && !naming.project?.ParkingNamingPatternId && !slots.length;
  const saveParkName = async () => {
    setBusy(true);
    try { await apsSetPattern(naming, projectId, "PARKING", chosenTpl, "G", "", "project", 0); toast.success("Parking naming saved — new slots will use it"); setNamePick(null); setNamingOpen(false); qc.invalidateQueries({ queryKey: ["auto-setup-naming", projectId] }); }
    catch (e) { toast.error((e as Error).message); setSlotErr((e as Error).message); } finally { setBusy(false); }
  };
  const lbl = { fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary } as const;
  if (!blocks.length) return <ActionBanner tone="amber" title="Blocks first" sub="Parking is set per block — create the blocks on the Setup tab." />;

  return (
    <View style={{ gap: 12 }}>
      {/* At a glance */}
      <View style={[card, { padding: 14, gap: 12 }]}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {[["Planned", planned, b.textPrimary], ["Created", slots.length, b.textPrimary], ["To create", toCreate, toCreate ? b.warning : b.textPrimary]].map(([l, v, c]) => (
            <View key={l as string} style={{ flex: 1, borderRadius: 14, backgroundColor: b.surfaceGlass, padding: 10 }}>
              <Text style={lbl}>{l as string}</Text>
              <Text style={{ fontSize: 20, fontFamily: fonts.heading.semibold, color: c as string }}>{Number(v).toLocaleString("en-IN")}</Text>
            </View>
          ))}
        </View>
        <Bar pct={planned ? (slots.length / planned) * 100 : 0} />
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {["Free", "On hold", "Booked"].map((st) => <Pill key={st} label={`${st} ${by(st)}`} tone={tone(st)} />)}
          <Pill label={`Planned value ${money(blocks.reduce((s, k) => s + value(mixes[k.Id]), 0))}`} tone={b.accent} />
        </View>
      </View>

      {/* Naming */}
      <View style={[card, { padding: 14, gap: 10 }]}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ width: 34, height: 34, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: b.accentSoft }}><Car size={16} color={b.accent} /></View>
          <View style={{ flex: 1 }}>
            <Text style={lbl}>Parking slots are named</Text>
            <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{apsParkEx(chosenTpl, short, blocks[0]?.BlockName ?? "A").join(", ")} …</Text>
          </View>
          {can.edit && !(namingOpen || nameFirst) ? <ApsChip label="Edit" onPress={() => setNamingOpen(true)} /> : null}
          {namingOpen && !nameFirst ? <ApsChip label="Cancel" onPress={() => { setNamingOpen(false); setNamePick(null); }} /> : null}
        </View>
        {namingOpen || nameFirst ? (
          <>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {APS_PARKING_PRESETS.map((p) => { const [f, ...r] = apsParkEx(p.template, short, blocks[0]?.BlockName ?? "A");
                return <ApsChoiceCard key={p.title} on={p.template === chosenTpl} title={p.title} first={f} rest={r.join(", ")} onPress={can.edit ? () => setNamePick(p.template) : undefined} />; })}
            </View>
            <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textFaint }}>Only slots generated from now on use this. Slots already created keep their names.</Text>
            {can.edit && (chosenTpl !== savedTpl || nameFirst) ? <Button label={busy ? "Saving…" : "Save naming"} busy={busy} onPress={saveParkName} /> : null}
          </>
        ) : null}
      </View>

      {/* Each block */}
      {blocks.map((k) => {
        const rows = mixes[k.Id] ?? [];
        const bs = slots.filter((s) => s.BlockId === k.Id);
        const missing = Number(k.ParkingSlotsToCreate) || 0;
        const total = count(rows);
        const isOpen = openBlock === k.Id;
        return (
          <View key={k.Id} style={[card, { padding: 14, gap: 10 }]}>
            <Tap onPress={() => setOpenBlock(isOpen ? null : k.Id)} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: b.accentSoft, alignItems: "center", justifyContent: "center" }}>
                <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 13, color: b.accent }}>{String(k.BlockName).slice(0, 3)}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15.5, color: b.textPrimary }}>{k.BlockName}</Text>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: missing ? b.warning : b.textSecondary }}>
                  {!rows.length ? "No parking mix yet" : missing ? `${bs.length} of ${total} slots · ${missing} still to create` : `${bs.length} of ${total} slots`}
                </Text>
              </View>
              <ChevronRight size={16} color={b.textFaint} style={{ transform: [{ rotate: isOpen ? "90deg" : "0deg" }] }} />
            </Tap>
            <Bar pct={total ? (bs.length / total) * 100 : 0} />
            {rows.map((r, i) => (
              <View key={i} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.body.medium, color: b.textPrimary }}>{`${r.Count} × ${r.ParkingType}`}</Text>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{joinDot(r.Charge !== "" && money(Number(r.Charge)), r.GstRate !== "" && `GST ${r.GstRate}%`)}</Text>
              </View>
            ))}
            <View style={{ flexDirection: "row", gap: 8 }}>
              {can.edit ? <ActionKey label={rows.length ? "Edit mix" : "Set up mix"} outline onPress={() => setEdit({ blockId: k.Id, rows: rows.length ? rows.map((r) => ({ ...r })) : [{ ParkingType: types[0] ?? "", Count: "1", Charge: "", GstRate: "" }] })} /> : null}
              {can.create && missing ? <ActionKey label={`Generate ${missing}`} onPress={() => generate(k.Id)} /> : null}
            </View>
            {isOpen ? (bs.length ? (
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {bs.map((s) => { const st = slotState(s); return (
                  <Tap key={s.Id} onPress={() => { setSlot(s); setSlotEdit({ SlotNo: s.SlotNo, ParkingType: s.ParkingType ?? "" }); }}
                    style={({ pressed }) => ({ width: "23%", minWidth: 70, flexGrow: 1, borderRadius: 12, padding: 8, gap: 2, opacity: pressed ? 0.75 : 1, borderWidth: 1, borderColor: `${tone(st)}55`, backgroundColor: `${tone(st)}14` })}>
                    <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{String(s.SlotNo).split("/").pop()}</Text>
                    <Text numberOfLines={1} style={{ fontSize: 10.5, fontFamily: fonts.body.medium, color: tone(st) }}>{st}</Text>
                  </Tap>
                ); })}
              </View>
            ) : <Muted>No slots created in this block yet.</Muted>) : null}
          </View>
        );
      })}
      {can.create && toCreate > 1 && blocks.filter((k) => Number(k.ParkingSlotsToCreate) > 0).length > 1 ? (
        <Button label={busy ? "Generating…" : `Generate all ${apsPlural(toCreate, "slot")}`} icon={Wand2} busy={busy} onPress={() => generate()} />
      ) : null}

      {/* A block's mix */}
      <BottomSheet open={!!edit} title={`Parking mix · ${blocks.find((k) => k.Id === edit?.blockId)?.BlockName ?? ""}`} onClose={() => setEdit(null)}>
        {slotErr ? <View style={{ marginBottom: 10 }}><ActionBanner tone="red" title={slotErr} /></View> : null}
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 10 }}>
          {(edit?.rows ?? []).map((r, i) => (
            <View key={i} style={{ borderRadius: 16, borderWidth: 1, borderColor: b.border, padding: 12, backgroundColor: b.surfaceGlass }}>
              <View style={{ flexDirection: "row", alignItems: "center", marginBottom: 8 }}>
                <Tap onPress={() => setTypePick(i)} style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: b.textPrimary }}>{r.ParkingType || "Choose type"}</Text>
                  <ChevronRight size={15} color={b.textSecondary} />
                </Tap>
                {(edit?.rows.length ?? 0) > 1 ? <Tap onPress={() => edit && setEdit({ ...edit, rows: edit.rows.filter((_, j) => j !== i) })}><Text style={{ fontFamily: fonts.heading.semibold, fontSize: 12.5, color: b.danger }}>Remove</Text></Tap> : null}
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10 }}>
                {([["Count", "Slots"], ["Charge", "Charge (₹)"], ["GstRate", "GST (%)"]] as const).map(([key, l]) => (
                  <View key={key} style={{ flexBasis: "30%", flexGrow: 1 }}>
                    <NumberField label={l} value={r[key]} onChangeText={(v) => edit && setEdit({ ...edit, rows: edit.rows.map((x, j) => (j === i ? { ...x, [key]: v } : x)) })} />
                  </View>
                ))}
              </View>
            </View>
          ))}
          {edit && types.some((t) => !edit.rows.some((r) => r.ParkingType === t)) ? (
            <Tap onPress={() => setEdit({ ...edit, rows: [...edit.rows, { ParkingType: types.find((t) => !edit.rows.some((r) => r.ParkingType === t)) ?? "", Count: "1", Charge: "", GstRate: "" }] })}
              style={{ height: 46, borderRadius: 14, borderWidth: 1, borderStyle: "dashed", borderColor: b.accent, alignItems: "center", justifyContent: "center" }}>
              <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 14, color: b.accent }}>+ Add a type</Text>
            </Tap>
          ) : null}
          <Button label={busy ? "Saving…" : `Save · ${apsPlural(count(edit?.rows), "slot")} · ${money(value(edit?.rows))}`} busy={busy} onPress={saveMix} />
        </ScrollView>
        <OptionPickerModal visible={typePick != null} title="Parking type"
          options={types.filter((t) => t === edit?.rows[typePick ?? -1]?.ParkingType || !edit?.rows.some((r) => r.ParkingType === t)).map((t) => ({ key: t, label: t }))}
          selectedKey={edit?.rows[typePick ?? -1]?.ParkingType ?? ""}
          onSelect={(t) => { if (edit && typePick != null && t) setEdit({ ...edit, rows: edit.rows.map((x, j) => (j === typePick ? { ...x, ParkingType: t } : x)) }); setTypePick(null); }}
          onClose={() => setTypePick(null)} />
      </BottomSheet>

      {/* One slot */}
      <BottomSheet open={!!slot} title={`Slot ${slot?.SlotNo ?? ""}`} onClose={() => setSlot(null)}>
        {slotErr ? <View style={{ marginBottom: 10 }}><ActionBanner tone="red" title={slotErr} /></View> : null}
        {slot && slotState(slot) !== "Free" ? <View style={{ marginBottom: 10 }}><ActionBanner tone="amber" title={`${slotState(slot)}${slot.LockBookingNo ? ` · ${slot.LockBookingNo}` : ""}`} sub="The server refuses changes that would affect it." /></View> : null}
        <TextField label="Slot no." value={slotEdit.SlotNo} onChangeText={(v) => setSlotEdit((s) => ({ ...s, SlotNo: v }))} />
        <PickerRow label="Parking type" value={slotEdit.ParkingType} placeholder="Choose type" onPress={() => setSlotTypePick(true)} />
        <View style={{ flexDirection: "row", gap: 8, marginTop: 6 }}>
          {can.del ? <ActionKey label="Delete" outline tone={b.danger} onPress={() => setConfirmSlot(true)} /> : null}
          {can.edit ? <ActionKey label={busy ? "Saving…" : "Save slot"} onPress={saveSlot} /> : null}
        </View>
        <OptionPickerModal visible={slotTypePick} title="Parking type" options={types.map((t) => ({ key: t, label: t }))} selectedKey={slotEdit.ParkingType}
          onSelect={(t) => { if (t) setSlotEdit((s) => ({ ...s, ParkingType: t })); setSlotTypePick(false); }} onClose={() => setSlotTypePick(false)} />
      </BottomSheet>
      <ConfirmSheet visible={confirmSlot} title={`Delete parking slot "${slot?.SlotNo ?? ""}"?`} confirmLabel="Delete" loading={busy}
        onConfirm={() => { setConfirmSlot(false); void deleteSlot(); }} onClose={() => setConfirmSlot(false)} />
    </View>
  );
}

// ── Plots (the web's PlotParts): land and villas at a glance, each block's layout, Generate, and its plots ──
const APS_PLOT_PREFIXES = ["P-", "Plot ", "PLOT NO ", ""];
function ApsPlots({ projectId, plotBlocks, buildsVillas, can, onChanged }: { projectId: string; plotBlocks: Row[]; buildsVillas: boolean; can: { edit: boolean; create: boolean; del: boolean }; onChanged: () => void }) {
  const b = useBrand();
  const qc = useQueryClient();
  const card = useCardStyle();
  const nav = useNavigation<Nav>();
  const sumQ = useQuery({ queryKey: ["plot-summary", projectId], enabled: !!projectId, staleTime: 15_000, queryFn: () => crmGet<Row>(`${APS}/projects/${projectId}/plot-summary`) });
  const s = sumQ.data;
  const [busy, setBusy] = useState(false);
  const [layout, setLayout] = useState<{ block: Row; d: Record<string, string> } | null>(null);
  const [plotsOf, setPlotsOf] = useState<Row | null>(null);
  const plotsQ = useQuery({ queryKey: ["auto-setup-block-plots", plotsOf?.Id], enabled: !!plotsOf, queryFn: () => crmGet<{ plots: Row[] }>(`${APS}/blocks/${plotsOf!.Id}/plots`) });
  const [delPlot, setDelPlot] = useState<Row | null>(null);
  const [plotQ, setPlotQ] = useState("");
  const [plotView, setPlotView] = useState<"All" | "Available" | "Held" | "Booked">("All");
  const plotState = (u: Row) => (u.LockBookingNo ? "Booked" : u.LockHoldId || u.LockApplicationNo ? "Held" : "Available");
  const allPlots = [...(plotsQ.data?.plots ?? [])].sort((x, y) => String(x.UnitName).localeCompare(String(y.UnitName), undefined, { numeric: true }));
  const shownPlots = allPlots.filter((u) => (plotView === "All" || plotState(u) === plotView) && (!plotQ.trim() || String(u.UnitName).toLowerCase().includes(plotQ.trim().toLowerCase())));
  const done = () => { onChanged(); qc.invalidateQueries({ queryKey: ["plot-summary"] }); qc.invalidateQueries({ queryKey: ["auto-setup-block-plots"] }); };
  const [plotErr, setPlotErr] = useState<string | null>(null);
  useEffect(() => setPlotErr(null), [layout, plotsOf]);
  const act = async (fn: () => Promise<any>, ok: (d: any) => string) => {
    setBusy(true);
    setPlotErr(null);
    try { const d = await fn(); toast.success(ok(d)); done(); return true; } catch (e) { toast.error((e as Error).message); setPlotErr((e as Error).message); return false; } finally { setBusy(false); }
  };
  const openLayout = (k: Row) => {
    const t = k.PlotTemplate, v = (x: unknown, dflt = "") => (x != null ? String(x) : dflt);
    setLayout({ block: k, d: { PlotCount: v(t?.PlotCount), NumberPrefix: v(t?.NumberPrefix, "P-"), StartNumber: v(t?.StartNumber, "1"), DefaultAreaSqFt: v(t?.DefaultAreaSqFt),
      DefaultRatePerSqFt: v(t?.DefaultRatePerSqFt), DefaultFacing: v(t?.DefaultFacing), DefaultRoadWidthFt: v(t?.DefaultRoadWidthFt) } });
  };
  const fillDpr = async () => {
    setBusy(true);
    try {
      const r = await crmSend(`${APS}/projects/${projectId}/villas/fill-dpr`, "POST");
      if (r.chainsCreated) toast.success(`${r.chainsCreated} villa room(s) given DPR steps`);
      if (r.stillWithoutSteps?.length) toast.info(`Still no step list for: ${r.stillWithoutSteps.join(", ")} — set one chain for each in Dependency Master, then run this again.`);
      if (!r.chainsCreated && !r.stillWithoutSteps?.length) toast.info("Every villa room already has DPR steps");
      if (r.failed?.length) toast.error(r.failed.join("; "));
      qc.invalidateQueries({ queryKey: ["plot-summary"] });
    } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const lbl = { fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary } as const;
  const fig = (l: string, v: number, alert?: boolean) => (
    <View key={l} style={{ flexBasis: "46%", flexGrow: 1, borderRadius: 14, backgroundColor: b.surfaceGlass, padding: 10 }}>
      <Text style={lbl}>{l}</Text>
      <Text style={{ fontSize: 20, fontFamily: fonts.heading.semibold, color: alert ? b.warning : b.textPrimary }}>{Number(v || 0).toLocaleString("en-IN")}</Text>
    </View>
  );
  const first = Number(layout?.d.StartNumber || 1);
  return (
    <View style={{ gap: 12 }}>
      {s ? (
        <View style={[card, { padding: 14, gap: 10 }]}>
          <View style={{ flexDirection: "row", alignItems: "center" }}>
            <Text style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 15.5, color: b.textPrimary }}>{buildsVillas ? "Land and villas" : "Land"}</Text>
            <ApsChip label="Plot Master" onPress={() => nav.navigate("CrmRegister", { register: "setup-plots" })} />
          </View>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {fig("Plots", s.Plots)}{fig("Available", s.Available)}{fig("Held / applied", s.Held)}{fig("Sold", s.Sold)}
            {buildsVillas ? <>{fig("Villa types", s.VillaTypes)}{fig("Villas built", s.Villas)}{fig("Villas on DPR", s.VillasWithDpr)}{fig("Planned, not built", s.PlannedNotBuilt, s.PlannedNotBuilt > 0)}</> : null}
          </View>
          {buildsVillas && s.VillaTypes > s.VillaTypesWithLayout ? <ActionBanner tone="amber" title={`${s.VillaTypes - s.VillaTypesWithLayout} of ${s.VillaTypes} villa types have no room layout`} sub="Plots planned with them can't be converted until it's set in Plot Master." /> : null}
          {buildsVillas && s.VillaRoomsWithoutDpr > 0 ? (
            <ActionBanner tone="amber" title={`${s.VillaRoomsWithoutDpr} villa room(s) have no DPR steps yet`} sub="Set one chain for that room type in Dependency Master, then add the steps."
              onPress={can.edit && !busy ? fillDpr : undefined} cta={busy ? "Adding…" : "Add steps ›"} />
          ) : null}
        </View>
      ) : null}
      {plotBlocks.map((k) => {
        const t = k.PlotTemplate;
        const pre = t?.NumberPrefix ?? "", st = Number(t?.StartNumber || 1), last = st + Number(t?.PlotsCreated || t?.PlotCount || 1) - 1;
        return (
          <View key={k.Id} style={[card, { padding: 14, gap: 10 }]}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: b.successSoft, alignItems: "center", justifyContent: "center" }}>
                <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 13, color: b.success }}>{String(k.BlockName).slice(0, 3)}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15.5, color: b.textPrimary }}>{k.BlockName}</Text>
                <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: t?.IsGenerated || t?.FromPlotMaster ? b.success : t ? b.warning : b.textSecondary }}>
                  {t?.FromPlotMaster ? `${apsPlural(t.PlotsCreated, "plot")} in Plot Master` : t?.IsGenerated ? `${apsPlural(t.PlotsCreated, "plot")} created` : t ? `Layout saved · ${apsPlural(Number(t.PlotCount), "plot")}` : "Not laid out yet"}
                </Text>
              </View>
            </View>
            {t?.IsGenerated && !t.FromPlotMaster ? (
              <View style={{ gap: 4 }}>
                <Kv label="Plot names" value={`${pre}${st}, ${pre}${st + 1} … ${pre}${last}`} />
                <Kv label="Area" value={t.DefaultAreaSqFt ? `${Number(t.DefaultAreaSqFt).toLocaleString("en-IN")} sq ft` : "—"} />
                <Kv label="Rate / sq ft" value={t.DefaultRatePerSqFt ? money(t.DefaultRatePerSqFt) : "—"} />
                <Kv label="Road · facing" value={`${t.DefaultRoadWidthFt ? `${t.DefaultRoadWidthFt} ft` : "—"} · ${t.DefaultFacing || "—"}`} />
              </View>
            ) : null}
            <View style={{ flexDirection: "row", gap: 8 }}>
              {t?.IsGenerated || t?.FromPlotMaster ? <ActionKey label="View plots" outline onPress={() => setPlotsOf(k)} /> : null}
              {!t?.IsGenerated && !t?.FromPlotMaster && can.edit ? <ActionKey label={t ? "Edit layout" : "Lay out plots"} outline onPress={() => openLayout(k)} /> : null}
              {!t?.IsGenerated && !t?.FromPlotMaster && t && can.create ? <ActionKey label={`Generate ${t.PlotCount}`}
                onPress={() => act(() => crmSend(`${APS}/generate-plots`, "POST", { BlockId: k.Id }), (d) => `${d.created} plot(s) created in ${k.BlockName}${d.skipped?.length ? ` — ${d.skipped.length} already existed` : ""}`)} /> : null}
            </View>
          </View>
        );
      })}

      <BottomSheet open={!!layout} title={`Plot layout · ${layout?.block.BlockName ?? ""}`} onClose={() => setLayout(null)}>
        {plotErr ? <View style={{ marginBottom: 10 }}><ActionBanner tone="red" title={plotErr} /></View> : null}
        <ScrollView keyboardShouldPersistTaps="handled">
          <Hint>These sizes seed every plot; each plot's own area, dimensions, facing and survey number are edited afterwards in Plot Master.</Hint>
          {layout ? (
            <>
              <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10 }}>
                {([["PlotCount", "Plots"], ["StartNumber", "Start no."]] as const).map(([k, l]) => (
                  <View key={k} style={{ flexBasis: "46%", flexGrow: 1 }}><NumberField label={l} value={layout.d[k]} onChangeText={(v) => setLayout({ ...layout, d: { ...layout.d, [k]: v } })} /></View>
                ))}
              </View>
              <Text style={[lbl, { marginBottom: 8 }]}>Plot names</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                {APS_PLOT_PREFIXES.map((p) => <ApsChip key={p || "plain"} label={`${p}${first}`} on={layout.d.NumberPrefix === p} onPress={() => setLayout({ ...layout, d: { ...layout.d, NumberPrefix: p } })} />)}
              </View>
              <TextField label="Own prefix" value={layout.d.NumberPrefix} onChangeText={(v) => setLayout({ ...layout, d: { ...layout.d, NumberPrefix: v } })} />
              <Hint>{`Will be named ${[0, 1].map((i) => `${layout.d.NumberPrefix}${first + i}`).join(", ")}${Number(layout.d.PlotCount) > 2 ? ` … ${layout.d.NumberPrefix}${first + Number(layout.d.PlotCount) - 1}` : ""}`}</Hint>
              <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10 }}>
                {([["DefaultAreaSqFt", "Area sq ft"], ["DefaultRatePerSqFt", "Rate ₹ / sq ft"], ["DefaultRoadWidthFt", "Road ft"]] as const).map(([k, l]) => (
                  <View key={k} style={{ flexBasis: "30%", flexGrow: 1 }}><NumberField label={l} value={layout.d[k]} onChangeText={(v) => setLayout({ ...layout, d: { ...layout.d, [k]: v } })} /></View>
                ))}
              </View>
              <TextField label="Facing" placeholder="e.g. North" value={layout.d.DefaultFacing} onChangeText={(v) => setLayout({ ...layout, d: { ...layout.d, DefaultFacing: v } })} />
              <Button label={busy ? "Saving…" : "Save layout"} busy={busy} onPress={async () => {
                if (!layout.d.PlotCount) { toast.error("Enter how many plots this row should create."); return; }
                if (await act(() => crmSend(`${APS}/blocks/${layout.block.Id}/plot-template`, "PUT", layout.d), () => `Plot layout saved for ${layout.block.BlockName}`)) setLayout(null);
              }} />
            </>
          ) : null}
        </ScrollView>
      </BottomSheet>

      <BottomSheet open={!!plotsOf} title={`Plots · ${plotsOf?.BlockName ?? ""}`} onClose={() => { setPlotsOf(null); setPlotQ(""); setPlotView("All"); }}>
        {plotErr ? <View style={{ marginBottom: 10 }}><ActionBanner tone="red" title={plotErr} /></View> : null}
        <View style={{ gap: 8, marginBottom: 10 }}>
          <SearchField value={plotQ} onChangeText={setPlotQ} placeholder="Search plot number…" onClear={() => setPlotQ("")} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
            {(["All", "Available", "Held", "Booked"] as const).map((v) => (
              <ApsChip key={v} label={`${v} ${v === "All" ? allPlots.length : allPlots.filter((u) => plotState(u) === v).length}`} on={plotView === v} onPress={() => setPlotView(v)} />
            ))}
          </ScrollView>
          {can.del ? <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textFaint }}>Tap a free plot to delete it. Booked, held and applied plots are locked.</Text> : null}
        </View>
        <ScrollView>
          {plotsQ.isLoading ? <ActivityIndicator color={b.accent} /> : plotsQ.isError ? <ErrorText error={plotsQ.error} /> : !shownPlots.length ? <Muted>No plots match.</Muted> : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {shownPlots.map((u) => { const lock = apsLock(u); return (
                <Tap key={u.Id} disabled={!can.del || !!lock} onPress={() => setDelPlot(u)}
                  style={({ pressed }) => ({ flexBasis: "46%", flexGrow: 1, borderRadius: 16, padding: 12, gap: 4, opacity: pressed ? 0.8 : 1, backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: b.border })}>
                  <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: b.textPrimary }}>{u.UnitName}</Text>
                  <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                    {joinDot(Number(u.AreaSqFt) && `${Number(u.AreaSqFt).toLocaleString("en-IN")} sq ft`, Number(u.RatePerSqFt) && money(u.RatePerSqFt), u.Facing)}
                  </Text>
                  <View style={{ flexDirection: "row" }}><Pill label={lock?.text ?? "Available"} tone={lock ? (lock.tone === "red" ? b.danger : b.warning) : b.success} /></View>
                </Tap>
              ); })}
            </View>
          )}
        </ScrollView>
      </BottomSheet>
      <ConfirmSheet visible={!!delPlot} title={`Delete plot "${delPlot?.UnitName ?? ""}"?`} confirmLabel="Delete" loading={busy}
        onConfirm={() => { const u = delPlot; setDelPlot(null); if (u) void act(() => crmSend(`${APS}/plots/${u.Id}`, "DELETE"), (d) => d.message || "Plot deleted"); }} onClose={() => setDelPlot(null)} />
    </View>
  );
}

export function CrmAutoProjectSetupScreen() {
  const b = useBrand();
  const qc = useQueryClient();
  const nav = useNavigation<Nav>();
  const { canDoAction, canAccessPage } = useAuth();
  const can = { edit: canDoAction("crm-auto-project-setup", "edit"), create: canDoAction("crm-auto-project-setup", "create"), del: canDoAction("crm-auto-project-setup", "delete") };
  const bizQ = useQuery({ queryKey: ["business-dropdown"], staleTime: 5 * 60_000, queryFn: () => crmGet<{ companies: Row[]; projects: Row[] }>("/api/business/dropdown") });
  const [companyId, setCompanyId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [pick, setPick] = useState<"" | "company" | "project" | "type" | `block-type:${number}`>("");
  const companies = bizQ.data?.companies ?? [];
  // A project may belong to several companies (the web's projectsOfCompany).
  const projects = (bizQ.data?.projects ?? []).filter((p) => !companyId || String(p.company_ids || p.company_id || p.companyId || p.CompanyId || "").split(",").includes(companyId));
  // One project to choose from: open it.
  useEffect(() => { if (!projectId && projects.length === 1) setProjectId(String(projects[0].id)); }, [projects.length, projectId]);
  const statusQ = useQuery({ queryKey: ["crm-auto-project-setup-status", projectId], enabled: !!projectId, queryFn: () => crmGet<Row>(`${APS}/status?projectId=${projectId}`) });
  const typesQ = useQuery({ queryKey: ["project-type-master"], staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/project-master/types") });
  const layoutsQ = useQuery({ queryKey: ["unit-bhk-types"], staleTime: 60_000, queryFn: () => crmGet<ApsLayout[]>("/api/unit-bhk-config/types") });
  type ApsKinds = { project: ApsKind[]; blocks: Record<string, ApsKind[]>; defaultKind?: string | null };
  const kindsQ = useQuery<ApsKinds>({ queryKey: ["auto-setup-kinds", projectId], enabled: !!projectId, queryFn: () => crmGet<ApsKinds>(`${APS}/kinds?ProjectId=${projectId}`).catch((): ApsKinds => ({ project: [], blocks: {}, defaultKind: null })) });
  const plansQ = useQuery({ queryKey: ["applicable-plans-for-project", projectId], enabled: !!projectId, queryFn: () => crmGet<{ Id: number; PlanName: string; IsActive: boolean }[]>(`/api/unit-master/applicable-payment-plans?projectId=${projectId}`).catch(() => []) });
  const st = statusQ.data;
  const blocks: Row[] = st?.blocks ?? [];
  const floors: Row[] = st?.floors ?? [];
  const towerBlocks = blocks.filter((x) => x.HasFloors !== false);
  const plotBlocks = blocks.filter((x) => x.HasFloors === false);
  const isPlotted = blocks.length ? !towerBlocks.length : st?.projectType ? !st.projectType.HasFloors : false;
  const floorsOf = (id: number) => floors.filter((f) => f.BlockId === id);
  const [blockId, setBlockId] = useState<number | null>(null);
  const sel = towerBlocks.find((x) => x.Id === blockId) ?? towerBlocks[0];
  const types: Row[] = typesQ.data ?? [];
  const curType = types.find((t) => t.Id === st?.projectType?.Id) ?? null;
  const perBlock = (!!curType && curType.HasFloors && curType.SellsLand) || blocks.some((x) => x.OwnTypeId);
  const buildsVillas = !!st?.projectType?.SellsConstruction;
  // Open while the project has no blocks (or no type); after that, "Change type" first (the web's lock).
  const [typeEdit, setTypeEdit] = useState(false);
  const typeLocked = !typeEdit && blocks.length > 0 && !!curType;
  const [tab, setTab] = useState<"setup" | "parking">("setup");
  const plotSumQ = useQuery({ queryKey: ["plot-summary", projectId], enabled: !!projectId && plotBlocks.length > 0, staleTime: 15_000, queryFn: () => crmGet<Row>(`${APS}/projects/${projectId}/plot-summary`) });

  const changed = () => {
    ["crm-auto-project-setup-status", "auto-setup-stack", "auto-setup-kinds"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    ["unit-master", "block-master", "crm-unit-matrix", "crm-register"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  };
  const [busy, setBusy] = useState(false);
  // Sheets sit above the toast layer, so an error from inside one is also shown in the sheet itself.
  const [sheetErr, setSheetErr] = useState<string | null>(null);
  const errBox = sheetErr ? <View style={{ marginBottom: 10 }}><ActionBanner tone="red" title={sheetErr} /></View> : null;
  const run = async (fn: () => Promise<any>, ok?: (d: any) => string) => {
    setSheetErr(null);
    setBusy(true);
    try { const d = await fn(); if (ok) toast.success(ok(d)); changed(); return d ?? true; }
    catch (e) { toast.error((e as Error).message); setSheetErr((e as Error).message); return null; }
    finally { setBusy(false); }
  };
  const [confirm, setConfirm] = useState<{ title: string; message?: string; label: string; go: () => void } | null>(null);

  // ── Steps and progress (the web's steps) ──
  const generated = floors.reduce((s, f) => s + (f.GeneratedUnitCount || 0), 0);
  const anyToGenerate = towerBlocks.some((x) => {
    const bf = floorsOf(x.Id); const g = bf.find((f) => f.FloorNo === 0);
    return bf.filter((f) => f.FloorNo !== 0).some((f) => !f.IsGenerated && f.UnitCount > 0) || (!!g && !g.IsGenerated && !!g.HasUnits && g.UnitCount > 0);
  });
  const s1 = blocks.length > 0, s2 = floors.length > 0;
  const s3 = s2 && generated > 0 && !floors.some((f) => !f.IsGenerated && f.HasUnits && f.UnitCount > 0);
  // A plotted project's steps are blocks -> plots (-> villas when its type builds on them).
  const ps = plotSumQ.data;
  const plotsDone = !!ps && ps.Plots > 0;
  const villasDone = !!ps && ps.Villas > 0 && ps.VillaRoomsWithoutDpr === 0;
  const doneSteps = isPlotted ? [s1, plotsDone, buildsVillas && villasDone].filter(Boolean).length : [s1, s2, s3].filter(Boolean).length;
  const stepCount = isPlotted ? (buildsVillas ? 3 : 2) : 3;
  const next = !st ? "" : !st.projectType ? "Choose the project type" : !s1 ? `Create the ${isPlotted ? "plot blocks" : "blocks"}`
    : isPlotted && !plotsDone ? "Lay out and generate the plots" : isPlotted && buildsVillas && ps && ps.VillaTypes > ps.VillaTypesWithLayout ? "Villa room layouts incomplete"
    : !isPlotted && !s2 ? "Set the floors for each block" : anyToGenerate ? "Ready to generate units" : "Project structure ready";

  // ── Blocks ──
  const taken = new Set(blocks.map((x) => String(x.BlockName).trim().toLowerCase()));
  const [addOpen, setAddOpen] = useState(false);
  const [count, setCount] = useState("2");
  const [scheme, setScheme] = useState<"Alphabetical" | "Numeric" | "Custom">("Alphabetical");
  const [names, setNames] = useState<string[]>([]);
  useEffect(() => { setNames(apsNames(Math.max(1, Math.min(100, parseInt(count, 10) || 0)), scheme, taken)); }, [count, scheme, blocks.length]);
  const saveBlocks = async () => {
    if (names.some((n) => !n.trim())) { toast.error("Every block name is required"); return; }
    const d = names.findIndex((n, i) => apsDupe(n, i, names, taken));
    if (d !== -1) { toast.error(`Block "${names[d].trim()}" already exists — choose a different name.`); return; }
    if (await run(() => crmSend(`${APS}/blocks`, "POST", { ProjectId: Number(projectId), Names: names }), (r) => `${r.blocks?.length ?? names.length} block(s) created`)) setAddOpen(false);
  };
  const [blocksOpen, setBlocksOpen] = useState(false);
  const [rename, setRename] = useState<{ id: number; name: string } | null>(null);
  const saveRename = async () => {
    if (!rename) return;
    const nm = rename.name.trim(), cur = blocks.find((x) => x.Id === rename.id);
    if (!nm || nm === cur?.BlockName) { setRename(null); return; }
    if (blocks.some((o) => o.Id !== rename.id && String(o.BlockName).trim().toLowerCase() === nm.toLowerCase())) { toast.error(`Block "${nm}" already exists in this Project.`); return; }
    if (await run(() => crmSend(`${APS}/blocks/${rename.id}`, "PUT", { BlockName: nm }), () => "Block renamed")) setRename(null);
  };

  // ── Floors ──
  const [floorSheet, setFloorSheet] = useState(false);
  const [floorCount, setFloorCount] = useState("");
  const [floorEdit, setFloorEdit] = useState(false);
  const saveFloors = async () => {
    const n = parseInt(floorCount, 10);
    if (!sel || !Number.isFinite(n) || n < 1) { toast.error("Enter a floor count for at least one block"); return; }
    if (await run(() => crmSend(`${APS}/floors`, "POST", { ProjectId: Number(projectId), Blocks: [{ BlockId: sel.Id, FloorCount: n }] }), () => "Floors generated")) setFloorSheet(false);
  };

  // ── Unit mix of the chosen block ──
  const stackQ = useQuery({ queryKey: ["auto-setup-stack", sel?.Id], enabled: !!sel && floorsOf(sel.Id).length > 0,
    queryFn: () => crmGet<{ mixReady: boolean; paymentPlanIds: number[]; typical: ApsMix[]; floors: ApsFloor[] }>(`${APS}/blocks/${sel!.Id}/stack`) });
  const stack = stackQ.data;
  const kinds = (sel && kindsQ.data?.blocks?.[sel.Id]) || kindsQ.data?.project || [];
  const layouts = layoutsQ.data ?? [];
  const firstLayout = layouts.find((t) => t.roomCount > 0 && !t.ownerVillaTypeId)?.label ?? "";
  const [mixSheet, setMixSheet] = useState<{ floor: ApsFloor | null; rows: ApsMix[] } | null>(null);
  const saveMix = async () => {
    if (!mixSheet || !sel) return;
    const ok = mixSheet.floor
      ? await run(() => crmSend(`${APS}/floors/${mixSheet.floor!.Id}/mix`, "PUT", { Items: mixSheet.rows }), () => `Floor ${mixSheet.floor!.FloorLabel} saved`)
      : await run(() => crmSend(`${APS}/blocks/${sel.Id}/unit-template`, "PUT", { Items: mixSheet.rows, PaymentPlanIds: stack?.paymentPlanIds ?? [] }), () => "Typical floor saved — floors updated");
    if (ok) setMixSheet(null);
  };
  const togglePlan = (id: number) => {
    if (!stack || !sel) return;
    if (!stack.typical.length) { toast.info("Save the typical floor first, then pick payment plans."); return; }
    const cur = stack.paymentPlanIds ?? [];
    void run(() => crmSend(`${APS}/blocks/${sel.Id}/unit-template`, "PUT", { Items: stack.typical, PaymentPlanIds: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] }), () => "Payment plans updated");
  };
  const pendingInBlock = stack ? stack.floors.filter((f) => !f.IsGenerated && f.HasUnits).reduce((s, f) => s + (f.ownMix ? apsTotal(f.ownMix) : apsTotal(stack.typical)), 0) : 0;
  const pendingAll = floors.filter((f) => !f.IsGenerated && f.HasUnits).reduce((s, f) => s + (f.UnitCount || 0), 0);

  const generate = () => run(() => crmSend(`${APS}/generate-units`, "POST", { ProjectId: Number(projectId) })).then((d) => {
    if (!d) return;
    if (d.createdCount === 0) { toast.info("No eligible floors to generate — set a unit count on at least one floor first"); return; }
    toast.success(`${d.createdCount} unit(s) created — e.g. ${(d.sample || []).slice(0, 3).join(", ")}${d.roomsCreated ? ` · ${d.roomsCreated} room(s) built in Flat Master from their layouts` : ""}`);
    const noRooms: { unitType: string; count: number }[] = d.unitsWithoutRooms ?? [];
    if (noRooms.length) toast.info(`No rooms built for ${noRooms.map((r) => `${r.count} × ${r.unitType}`).join(", ")} — that Unit Type has no layout yet. Define it in Civil Work DPR › Unit Composition, then use Flat Master's "Generate Rooms in Bulk".`);
  });

  // ── A floor's units, and one unit's edit ──
  const [floorView, setFloorView] = useState<Row | null>(null);
  const unitsQ = useQuery({ queryKey: ["auto-setup-floor-units", floorView?.Id], enabled: !!floorView, queryFn: () => crmGet<{ units: Row[] }>(`${APS}/floors/${floorView!.Id}/units`) });
  const [unit, setUnit] = useState<Row | null>(null);
  useEffect(() => setSheetErr(null), [addOpen, blocksOpen, floorSheet, mixSheet, floorView, unit]);
  const [ue, setUe] = useState<Record<string, string>>({});
  const commercialAll = Object.values<ApsKind[]>(kindsQ.data?.blocks ?? {}).flat().filter((k, i, all) => k.IsCommercial && all.findIndex((x) => x.Code === k.Code) === i);
  const isCom = (c?: string | null) => commercialAll.some((k) => k.Code === c);
  const openUnit = (u: Row) => {
    const s = (v: unknown) => (v != null ? String(v) : "");
    setUnit(u);
    setUe({ UnitName: s(u.UnitName), FloorNo: s(u.FloorNo), UnitKind: isCom(u.UnitKind) ? u.UnitKind : "", UnitType: isCom(u.UnitKind) ? "" : (u.UnitType || firstLayout),
      AreaSqFt: s(u.AreaSqFt), CarpetAreaSqFt: s(u.CarpetAreaSqFt), BuiltUpAreaSqFt: s(u.BuiltUpAreaSqFt),
      SuperBuiltUpAreaSqFt: u.SuperBuiltUpAreaSqFt != null ? String(u.SuperBuiltUpAreaSqFt) : s(u.AreaSqFt), OpenTerraceAreaSqFt: s(u.OpenTerraceAreaSqFt), RatePerSqFt: s(u.RatePerSqFt) });
  };
  const [unitTypePick, setUnitTypePick] = useState(false);
  const saveUnit = async () => {
    if (!unit) return;
    if (!ue.UnitName?.trim()) { toast.error("Unit name is required"); return; }
    const d = await run(() => crmSend(`/api/unit-master/${unit.Id}`, "PUT", {
      ProjectId: unit.ProjectId, BlockId: unit.BlockId, UnitName: ue.UnitName.trim(), FloorNo: ue.FloorNo !== "" ? parseInt(ue.FloorNo, 10) : null,
      UnitType: ue.UnitKind ? null : (ue.UnitType || null), UnitKind: ue.UnitKind || kindsQ.data?.defaultKind || undefined,
      AreaSqFt: ue.AreaSqFt || null, CarpetAreaSqFt: ue.CarpetAreaSqFt || null, BuiltUpAreaSqFt: ue.BuiltUpAreaSqFt || null,
      SuperBuiltUpAreaSqFt: ue.SuperBuiltUpAreaSqFt || null, OpenTerraceAreaSqFt: ue.OpenTerraceAreaSqFt || null, RatePerSqFt: ue.RatePerSqFt || null,
      IsActive: unit.IsActive !== false, PaymentPlanIds: unit.PaymentPlanIds ? String(unit.PaymentPlanIds).split(",").map((x) => parseInt(x, 10)).filter(Number.isFinite) : [],
    }), (r) => `${r.message || "Unit updated"}${r.roomSync?.added ? ` — ${r.roomSync.added} room(s) added from the ${r.roomSync.layout} layout` : ""}${r.roomSync?.deactivated ? `, ${r.roomSync.deactivated} old room(s) deactivated` : ""}`);
    if (d) {
      if (d.roomSync?.keptWithWork?.length) toast.info(`Kept ${d.roomSync.keptWithWork.join(", ")} — not in the new layout but has DPR work recorded against it.`);
      qc.invalidateQueries({ queryKey: ["auto-setup-floor-units"] });
      setUnit(null);
    }
  };
  const unitArea = Number(ue.SuperBuiltUpAreaSqFt || ue.AreaSqFt || 0), unitRate = Number(ue.RatePerSqFt || 0);

  const putType = (url: string, body: object) => run(() => crmSend(url, "PUT", body), () => (url.includes("/blocks/") ? "Block layout changed" : "Project type changed"));

  // ── Render ──
  const card = useCardStyle();
  const lbl = { fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary } as const;
  const hero = (
    <HeroSurface padding={18}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
        <Ring pct={st ? (doneSteps / stepCount) * 100 : 0} size={78} stroke={8} color={b.accent} track={b.surfaceGlass}>
          <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 17, color: b.textPrimary }}>{st ? `${doneSteps}/${stepCount}` : "—"}</Text>
        </Ring>
        <Tap onPress={() => setPick("project")} style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textSecondary }}>
            {companies.find((c) => String(c.id) === companyId)?.name || "All companies"}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 19, fontFamily: fonts.heading.semibold, color: b.textPrimary, letterSpacing: -0.3 }}>
              {st?.project?.Name ?? (projectId ? "Loading…" : "Choose a project")}
            </Text>
            <ChevronRight size={17} color={b.textSecondary} />
          </View>
          {st ? (
            <Text numberOfLines={2} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 2 }}>
              {joinDot(st.project?.ShortCode, apsPlural(blocks.length, "block"), plotBlocks.length && ps && apsPlural(ps.Plots, "plot"), !isPlotted && apsPlural(floors.filter((f) => f.FloorNo !== -1).length, "floor"), !isPlotted && apsPlural(generated, "unit"))}
            </Text>
          ) : null}
        </Tap>
      </View>
      {st ? (
        <View style={{ marginTop: 14, borderRadius: 14, backgroundColor: b.surfaceGlass, paddingHorizontal: 12, paddingVertical: 9, flexDirection: "row", alignItems: "center", gap: 8 }}>
          {anyToGenerate || !s1 || !s2 || !st.projectType ? <Wand2 size={15} color={b.textPrimary} /> : <Check size={15} color={b.textPrimary} />}
          <Text style={{ flex: 1, fontSize: 13, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{next}</Text>
        </View>
      ) : null}
    </HeroSurface>
  );

  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", padding: 16, paddingBottom: tab === "setup" && anyToGenerate && can.create ? 110 : 36, gap: 12 }} keyboardShouldPersistTaps="handled"
        refreshControl={projectId ? <RefreshControl refreshing={statusQ.isRefetching} tintColor={b.accent} colors={[b.accent]} onRefresh={() => { changed(); ["plot-summary", "crm-auto-project-setup-parking-slots", "auto-setup-parking-mix", "auto-setup-naming", "auto-setup-floor-units"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); }} /> : undefined}>
        {hero}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ApsChip label={companies.find((c) => String(c.id) === companyId)?.name || "Company"} onPress={() => setPick("company")} />
          <ApsChip label={tab === "parking" ? "Parking Matrix" : "Unit Matrix"} onPress={() => (tab === "parking" ? nav.navigate("CrmParkingMatrix") : nav.navigate("CrmUnitMatrix"))} />
          <ApsChip label={tab === "parking" ? "Slot Master" : isPlotted ? "Plot Master" : "Unit Master"} onPress={() => nav.navigate("CrmRegister", { register: tab === "parking" ? "setup-parking-slots" : isPlotted ? "setup-plots" : "setup-units" })} />
          {registerByKey("setup-project-types")?.pages.some((pg) => canAccessPage(pg)) ? <ApsChip label="Project Types" onPress={() => nav.navigate("CrmRegister", { register: "setup-project-types" })} /> : null}
        </View>

        {!projectId ? (
          <View style={[card, { padding: 22, alignItems: "center", gap: 6 }]}>
            <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: b.textPrimary }}>No project selected</Text>
            <Text style={{ fontFamily: fonts.body.regular, fontSize: 13, color: b.textSecondary, textAlign: "center" }}>Pick a company and project above to configure its blocks, floors, plots and units.</Text>
            <View style={{ marginTop: 8, alignSelf: "stretch" }}><Button label="Choose a project" onPress={() => setPick("project")} /></View>
          </View>
        ) : statusQ.isLoading ? <ActivityIndicator color={b.accent} style={{ paddingVertical: 30 }} />
        : statusQ.isError ? <ActionBanner tone="red" title="Couldn't load this project's setup" sub={(statusQ.error as Error).message} />
        : st ? (
          <>
            {!st.shortCodeValid ? <ActionBanner tone="red" title="No valid short name" sub="Set one in Project Master first (letters and numbers only) — it becomes the first part of every generated unit name (e.g. RYG/A/1001)." /> : null}
            {!isPlotted && st.legacyUnitCount > 0 ? <ActionBanner tone="amber" title={`${apsPlural(st.legacyUnitCount, "unit")} with no floor`} sub={`${(st.legacyUnits ?? []).slice(0, 6).map((u: Row) => `${u.BlockName}/${u.UnitName}`).join(", ")}${st.legacyUnitCount > 6 ? "…" : ""} — give each a floor in Unit Master.`}
              onPress={() => nav.navigate("CrmRegister", { register: "setup-units" })} cta="Unit Master ›" /> : null}

            {/* Project type */}
            <View style={[card, { padding: 14, gap: 10 }]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={lbl}>Project type</Text>
                  <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15.5, color: curType ? b.textPrimary : b.warning }}>{curType?.Name ?? "Not set (towers, flats)"}</Text>
                </View>
                {can.edit ? (typeLocked ? <ApsChip label="Change type" onPress={() => setTypeEdit(true)} />
                  : <ApsChip label={curType ? "Pick type" : "Choose"} on onPress={() => setPick("type")} />) : null}
                {typeEdit ? <ApsChip label="Done" onPress={() => setTypeEdit(false)} /> : null}
              </View>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {(curType ? [curType.SellsConstruction && curType.SellsResidential !== false && "Flats / villas", curType.SellsConstruction && curType.SellsCommercial && "Shops / offices", curType.SellsLand && "Plots"].filter(Boolean) as string[] : ["Flats"]).map((s) => <Pill key={s} label={s} tone={b.accent} />)}
              </View>
              {blocks.length && perBlock ? (
                <View style={{ gap: 6 }}>
                  <Text style={lbl}>Block layouts</Text>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {blocks.map((x) => (
                      <ApsChip key={x.Id} label={`${x.BlockName} · ${x.OwnTypeId ? `${types.find((t) => t.Id === x.OwnTypeId)?.Name ?? "Own type"} · ` : ""}${x.HasFloors !== false ? "Tower" : "Plots & villas"}`}
                        on={!typeLocked} onPress={can.edit && !typeLocked ? () => setPick(`block-type:${x.Id}`) : undefined} />
                    ))}
                  </View>
                </View>
              ) : null}
              {!curType && can.edit ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>Choose a project type so the setup lays out tower floors and units, or plot layouts and villas.</Text> : null}
              {typeEdit ? <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: b.textFaint }}>Type changes check existing units, plots and bookings.</Text> : null}
            </View>

            <Tabs tabs={[{ key: "setup", label: isPlotted ? "Blocks and plots" : "Blocks, floors and units" }, { key: "parking", label: "Parking" }]} value={tab} onChange={(k) => setTab(k as "setup" | "parking")} />
            {tab === "parking" ? <ApsParking projectId={projectId} short={st.project?.ShortCode || "PRJ"} blocks={blocks} can={can} /> : (<>

            {/* The towers */}
            {towerBlocks.length || can.create ? (
              <View style={[card, { paddingVertical: 12 }]}>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 10, gap: 4, alignItems: "flex-end" }}>
                  {towerBlocks.map((x) => (
                    <ApsTower key={x.Id} name={x.BlockName} floors={floorsOf(x.Id)} selected={sel?.Id === x.Id}
                      units={floorsOf(x.Id).reduce((s, f) => s + (f.GeneratedUnitCount || 0), 0)} onPress={() => setBlockId(x.Id)} />
                  ))}
                  {plotBlocks.map((x) => (
                    <View key={x.Id} style={{ alignItems: "center", gap: 6, padding: 10, minWidth: 92 }}>
                      <View style={{ width: 64, height: 40, borderRadius: 8, backgroundColor: b.successSoft, alignItems: "center", justifyContent: "center" }}>
                        <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: b.success }}>Plots</Text>
                      </View>
                      <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 14, color: b.textPrimary }}>{x.BlockName}</Text>
                      <Text style={{ fontFamily: fonts.body.medium, fontSize: 11.5, color: b.textSecondary }}>{x.PlotTemplate?.IsGenerated ? "Laid out" : "Not laid out"}</Text>
                    </View>
                  ))}
                  {can.create ? (
                    <Tap onPress={() => setAddOpen(true)} style={{ alignItems: "center", gap: 6, padding: 10, minWidth: 80 }}>
                      <View style={{ width: 52, height: 52, borderRadius: 16, borderWidth: 1, borderStyle: "dashed", borderColor: b.accent, alignItems: "center", justifyContent: "center" }}>
                        <Text style={{ fontSize: 24, color: b.accent, fontFamily: fonts.body.regular }}>+</Text>
                      </View>
                      <Text style={{ fontFamily: fonts.body.medium, fontSize: 12, color: b.accent }}>Add block</Text>
                    </Tap>
                  ) : null}
                </ScrollView>
              </View>
            ) : null}

            {/* 1 · Blocks */}
            <ApsStep n={1} icon={Building2} title={isPlotted ? "Plot blocks" : "Blocks"} done={s1} active={!s1}
              sub={s1 ? blocks.map((x) => x.BlockName).join(", ") : "Create the towers / blocks of this project"}
              right={s1 && (can.edit || can.del) ? <ApsChip label="Manage" onPress={() => setBlocksOpen(true)} /> : undefined}>
              {!s1 && can.create ? <Button label="Create blocks" onPress={() => setAddOpen(true)} /> : null}
              {!s1 && !can.create ? <Muted>No blocks yet, and you may not create them.</Muted> : null}
            </ApsStep>

            {s1 && plotBlocks.length ? <ApsPlots projectId={projectId} plotBlocks={plotBlocks} buildsVillas={buildsVillas} can={can} onChanged={changed} /> : null}

            {/* 2 · Floors of the chosen block */}
            {s1 && sel ? (
              <ApsStep n={2} icon={Layers} title={`Floors · ${sel.BlockName}`} done={floorsOf(sel.Id).length > 0} active={s1 && !floorsOf(sel.Id).length}
                sub={floorsOf(sel.Id).length ? apsPlural(floorsOf(sel.Id).length, "floor") : "Enter how many floors this block has"}
                right={floorsOf(sel.Id).length && can.del ? <ApsChip label={floorEdit ? "Done" : "Edit"} on={floorEdit} onPress={() => setFloorEdit((v) => !v)} /> : undefined}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {[...floorsOf(sel.Id)].sort((x, y) => x.FloorNo - y.FloorNo).map((f) => (
                    <ApsChip key={f.Id} label={`${f.FloorNo === -1 ? "Unassigned" : f.FloorNo === 0 ? "Ground" : `Floor ${f.FloorLabel}`}${floorEdit && f.FloorNo !== -1 ? "  ✕" : f.IsGenerated ? ` · ${f.GeneratedUnitCount} units` : ""}`}
                      tone={floorEdit ? b.danger : f.FloorNo === -1 ? b.danger : undefined}
                      onPress={floorEdit ? (f.FloorNo === -1 ? undefined : () => setConfirm({ title: `Delete floor "${f.FloorLabel}"?`, label: "Delete",
                        go: () => run(() => crmSend(`${APS}/floors/${f.Id}`, "DELETE"), (d) => d.message || "Floor deleted") }))
                        : f.IsGenerated && f.FloorNo !== -1 ? () => setFloorView(f) : undefined} />
                  ))}
                  {can.create && !floorEdit ? <ApsChip label="+ Add floors" on onPress={() => { setFloorCount(String(floorsOf(sel.Id).length || "")); setFloorSheet(true); }} /> : null}
                </View>
              </ApsStep>
            ) : null}

            {s2 && towerBlocks.length ? (
              <View style={[card, { padding: 14, gap: 10 }]}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
                  <View style={{ width: 34, height: 34, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: b.accentSoft }}><Tag size={16} color={b.accent} /></View>
                  <Text style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 15.5, color: b.textPrimary }}>Unit naming</Text>
                </View>
                <ApsUnitNaming projectId={projectId} short={st.project?.ShortCode || "PRJ"} blocks={towerBlocks} floors={floors} canEdit={can.edit} selId={sel?.Id} />
              </View>
            ) : null}

            {/* 3 · Unit mix of the chosen block */}
            {sel && floorsOf(sel.Id).length ? (
              <ApsStep n={3} icon={LayoutGrid} title={`Unit mix · ${sel.BlockName}`} done={!!stack && pendingInBlock === 0 && floorsOf(sel.Id).some((f) => f.IsGenerated)} active={pendingInBlock > 0}
                sub={stack ? (pendingInBlock ? `${apsPlural(pendingInBlock, "unit")} ready to generate` : "Nothing pending in this block") : "Loading…"}>
                {stackQ.isError ? <ErrorText error={stackQ.error} /> : !stack ? <ActivityIndicator color={b.accent} /> : (
                  <>
                    <View style={{ flexDirection: "row", alignItems: "center" }}>
                      <Text style={[lbl, { flex: 1 }]}>Typical floor · {apsTotal(stack.typical)} per floor</Text>
                      {can.edit ? <ApsChip label={stack.typical.length ? "Edit" : "Set up"} onPress={() => setMixSheet({ floor: null, rows: stack.typical.length ? stack.typical.map((r) => ({ ...r })) : [{ UnitType: firstLayout, Count: 1 }] })} /> : null}
                    </View>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {stack.typical.length ? stack.typical.map((r, i) => (
                        <View key={i} style={{ flexBasis: "30%", flexGrow: 1, borderRadius: 14, backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: b.border, padding: 10, alignItems: "center" }}>
                          <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 20, color: b.textPrimary }}>{r.Count}</Text>
                          <Text numberOfLines={1} style={{ fontFamily: fonts.body.medium, fontSize: 12, color: b.textSecondary }}>{r.UnitType}</Text>
                          {Number(r.SuperBuiltUpAreaSqFt || r.CarpetAreaSqFt) ? <Text style={{ fontSize: 11, fontFamily: fonts.body.regular, color: b.textFaint }}>{Number(r.SuperBuiltUpAreaSqFt || r.CarpetAreaSqFt).toLocaleString("en-IN")} sq ft</Text> : null}
                        </View>
                      )) : <Muted>No typical floor yet — set it up to say what each floor holds.</Muted>}
                    </View>
                    {(plansQ.data ?? []).filter((p) => p.IsActive).length ? (
                      <View style={{ gap: 6 }}>
                        <Text style={lbl}>Payment plans for units made here</Text>
                        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          {(plansQ.data ?? []).filter((p) => p.IsActive).map((p) => (
                            <ApsChip key={p.Id} label={p.PlanName} on={(stack.paymentPlanIds ?? []).includes(p.Id)} onPress={can.edit && !busy ? () => togglePlan(p.Id) : undefined} />
                          ))}
                        </View>
                      </View>
                    ) : null}
                    <View style={{ borderRadius: 14, borderWidth: 1, borderColor: b.border, overflow: "hidden" }}>
                      {stack.floors.map((f, i) => {
                        const label = f.FloorNo === 0 ? "Ground" : `Floor ${f.FloorLabel}`;
                        const rows = f.ownMix || stack.typical;
                        const openRow = f.IsGenerated ? () => setFloorView(f as unknown as Row) : f.HasUnits && can.edit ? () => (stack.mixReady
                          ? setMixSheet({ floor: f, rows: rows.map((r) => ({ ...r })) }) : toast.info("Editing a single floor needs the latest system update. Ask your admin to apply it, then reload this page.")) : undefined;
                        // The switch and chip sit outside the row's tap area so tapping them never opens the floor.
                        return (
                          <View key={f.Id} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingRight: 12, borderTopWidth: i ? 1 : 0, borderTopColor: b.border }}>
                          <Tap onPress={openRow} disabled={!openRow}
                            style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 12, paddingVertical: 11, backgroundColor: pressed ? b.surfaceGlass : "transparent" })}>
                            <Text style={{ width: 66, fontFamily: fonts.heading.semibold, fontSize: 13.5, color: b.textPrimary }}>{label}</Text>
                            <View style={{ flex: 1, minWidth: 0 }}>
                              {f.IsGenerated ? <Pill label={`${apsPlural(f.GeneratedUnitCount, "unit")} created`} tone={b.success} />
                                : !f.HasUnits ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textFaint }}>No sellable units</Text>
                                : <Text numberOfLines={2} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: f.ownMix ? b.accent : b.textSecondary }}>{f.ownMix ? `Own mix · ${apsDescribe(f.ownMix)}` : `Typical · ${apsDescribe(stack.typical)}`}</Text>}
                            </View>
                          </Tap>
                            {f.FloorNo === 0 && !f.IsGenerated && can.edit ? (
                              <Switch value={!!f.HasUnits} disabled={busy} trackColor={{ true: b.accent, false: b.border }}
                                onValueChange={(on) => run(() => crmSend(`${APS}/floors/${f.Id}`, "PUT", { HasUnits: on }), () => (on ? `${label} has units` : `${label}: no units`))} />
                            ) : f.ownMix && !f.IsGenerated && can.edit ? (
                              <ApsChip label="Use typical" onPress={() => run(() => crmSend(`${APS}/floors/${f.Id}/mix`, "PUT", { Items: null }), () => `Floor ${f.FloorLabel} follows the typical floor`)} />
                            ) : (
                              f.IsGenerated ? null : <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 13.5, color: b.textPrimary }}>{f.HasUnits ? apsTotal(rows) : "—"}</Text>
                            )}
                            {openRow ? <Tap onPress={openRow} hitSlop={8}><ChevronRight size={15} color={b.textFaint} /></Tap> : <View style={{ width: 15 }} />}
                          </View>
                        );
                      })}
                    </View>
                  </>
                )}
              </ApsStep>
            ) : null}
            </>)}
          </>
        ) : null}
      </ScrollView>

      {st && tab === "setup" && anyToGenerate && can.create ? (
        <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, padding: 16, paddingBottom: 22, backgroundColor: b.chrome, borderTopWidth: 1, borderTopColor: b.border }}>
          <View style={{ width: "100%", maxWidth: 648, alignSelf: "center" }}>
            <Button label={busy ? "Generating…" : `Generate ${pendingAll ? apsPlural(pendingAll, "unit") : "units"}`} icon={Wand2} busy={busy} onPress={generate} />
          </View>
        </View>
      ) : null}

      {/* Pickers */}
      <OptionPickerModal visible={pick === "company"} searchable title="Company"
        options={[{ key: "", label: "All companies" }, ...companies.map((c) => ({ key: String(c.id), label: String(c.name) }))]}
        selectedKey={companyId} onSelect={(k) => { setCompanyId(k ?? ""); setProjectId(""); setBlockId(null); setPick(""); }} onClose={() => setPick("")} />
      <OptionPickerModal visible={pick === "project"} searchable title="Project"
        options={projects.map((p) => ({ key: String(p.id), label: String(p.name) }))}
        selectedKey={projectId} onSelect={(k) => { setProjectId(k ?? ""); setBlockId(null); setPick(""); }} onClose={() => setPick("")} />
      <OptionPickerModal visible={pick === "type"} title="Project type"
        options={[{ key: "", label: "Not set (towers, flats)" }, ...types.map((t) => ({ key: String(t.Id), label: String(t.Name), sublabel: t.HasFloors ? "Tower" : "Plots & villas" }))]}
        selectedKey={String(st?.projectType?.Id ?? "")} onSelect={(k) => { setPick(""); void putType(`${APS}/project-type`, { ProjectId: Number(projectId), TypeId: k || null }); }} onClose={() => setPick("")} />
      <OptionPickerModal visible={pick.startsWith("block-type:")} title="Block layout"
        options={[{ key: "", label: "Same as project" }, ...types.map((t) => ({ key: String(t.Id), label: String(t.Name), sublabel: t.HasFloors ? "Tower" : "Plots & villas" }))]}
        selectedKey={String(blocks.find((x) => `block-type:${x.Id}` === pick)?.OwnTypeId ?? "")}
        onSelect={(k) => { const id = pick.split(":")[1]; setPick(""); void putType(`${APS}/blocks/${id}/type`, { TypeId: k || null }); }} onClose={() => setPick("")} />

      {/* Add blocks */}
      <BottomSheet open={addOpen} title={s1 ? `Add more ${isPlotted ? "plot " : ""}blocks` : "Create blocks"} onClose={() => setAddOpen(false)}>
        {errBox}
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 4 }}>
          <NumberField label="Number of blocks" value={count} onChangeText={setCount} />
          <Chips label="Naming scheme" options={["Alphabetical", "Numeric", "Custom"] as const} value={scheme} onChange={setScheme} labelOf={(x) => x} />
          <Text style={[lbl, { marginBottom: 8 }]}>Block names</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10 }}>
            {names.map((nm, i) => (
              <View key={i} style={{ flexBasis: "46%", flexGrow: 1 }}>
                <TextField label={`Block ${i + 1}`} value={nm} autoCapitalize="characters" error={apsDupe(nm, i, names, taken) ? "Already exists" : undefined}
                  onChangeText={(v) => setNames((a) => a.map((x, j) => (j === i ? v : x)))} />
              </View>
            ))}
          </View>
          <Button label={busy ? "Saving…" : s1 ? "Add blocks" : "Create blocks"} busy={busy} disabled={names.some((n, i) => apsDupe(n, i, names, taken))} onPress={saveBlocks} />
        </ScrollView>
      </BottomSheet>

      {/* Manage blocks */}
      <BottomSheet open={blocksOpen} title="Blocks" onClose={() => { setBlocksOpen(false); setRename(null); }}>
        {errBox}
        <ScrollView keyboardShouldPersistTaps="handled">
          {blocks.map((x, i) => (
            <View key={x.Id} style={{ paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: b.border, gap: 8 }}>
              {rename?.id === x.Id ? (
                <>
                  <TextField label="Block name" value={rename?.name ?? ""} onChangeText={(v) => setRename({ id: x.Id, name: v })} />
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    <ActionKey label="Cancel" outline tone={b.textSecondary} onPress={() => setRename(null)} />
                    <ActionKey label="Save" onPress={saveRename} />
                  </View>
                </>
              ) : (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: b.textPrimary }}>{x.BlockName}</Text>
                    <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                      {x.HasFloors === false ? "Plots" : joinDot(apsPlural(floorsOf(x.Id).length, "floor"), apsPlural(floorsOf(x.Id).reduce((s, f) => s + (f.GeneratedUnitCount || 0), 0), "unit"))}
                    </Text>
                  </View>
                  {can.edit ? <ApsChip label="Rename" onPress={() => setRename({ id: x.Id, name: x.BlockName })} /> : null}
                  {can.del ? <ApsChip label="Delete" tone={b.danger} onPress={() => setConfirm({ title: `Delete block "${x.BlockName}"?`, label: "Delete",
                    go: () => run(() => crmSend(`${APS}/blocks/${x.Id}`, "DELETE"), (d) => d.message || "Block deleted") })} /> : null}
                </View>
              )}
            </View>
          ))}
          {can.create ? <View style={{ marginTop: 8 }}><Button label="Add blocks" kind="line" onPress={() => { setBlocksOpen(false); setAddOpen(true); }} /></View> : null}
        </ScrollView>
      </BottomSheet>

      {/* Floors */}
      <BottomSheet open={floorSheet} title={`Floors · ${sel?.BlockName ?? ""}`} onClose={() => setFloorSheet(false)}>
        {errBox}
        <NumberField label="Number of floors" value={floorCount} onChangeText={setFloorCount} />
        <Hint>Floors only get added: a block with 10 floors set to 12 gets 2 more.</Hint>
        <Button label={busy ? "Saving…" : sel && floorsOf(sel.Id).length ? "Add floors" : "Generate floors"} busy={busy} onPress={saveFloors} />
      </BottomSheet>

      {/* Unit mix */}
      <BottomSheet open={!!mixSheet} title={mixSheet?.floor ? `${mixSheet.floor.FloorNo === 0 ? "Ground floor" : `Floor ${mixSheet.floor.FloorLabel}`} · own mix` : `Typical floor · ${sel?.BlockName ?? ""}`} onClose={() => setMixSheet(null)}>
        {errBox}
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: 12 }}>
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
            {mixSheet?.floor ? "Saving gives this floor its own mix; other floors keep the typical floor." : "Applies to every floor unless a floor has its own mix."}
          </Text>
          {mixSheet ? <ApsMixEditor rows={mixSheet.rows} onChange={(rows) => setMixSheet({ ...mixSheet, rows })} kinds={kinds} layouts={layouts} /> : null}
          <Button label={busy ? "Saving…" : `Save · ${apsTotal(mixSheet?.rows)} per floor`} busy={busy} onPress={saveMix} />
        </ScrollView>
      </BottomSheet>

      {/* A floor's units */}
      <BottomSheet open={!!floorView && !unit} title={`${floorView?.FloorNo === 0 ? "Ground floor" : `Floor ${floorView?.FloorLabel ?? ""}`} · ${sel?.BlockName ?? ""}`} onClose={() => setFloorView(null)}>
        {errBox}
        <ScrollView>
          {unitsQ.isLoading ? <ActivityIndicator color={b.accent} /> : unitsQ.isError ? <ErrorText error={unitsQ.error} />
          : !(unitsQ.data?.units ?? []).length ? <Muted>No units left on this floor.</Muted> : (
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {(unitsQ.data?.units ?? []).map((u) => {
                const lock = apsLock(u);
                return (
                  <Tap key={u.Id} onPress={() => openUnit(u)} style={({ pressed }) => ({ flexBasis: "46%", flexGrow: 1, borderRadius: 16, padding: 12, gap: 4, opacity: pressed ? 0.8 : 1, backgroundColor: b.surfaceGlass, borderWidth: 1, borderColor: b.border })}>
                    <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: b.textPrimary }}>{u.UnitName}</Text>
                    <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                      {joinDot(u.UnitType || u.KindName, Number(u.SuperBuiltUpAreaSqFt || u.AreaSqFt) && `${Number(u.SuperBuiltUpAreaSqFt || u.AreaSqFt).toLocaleString("en-IN")} sq ft`)}
                    </Text>
                    <View style={{ flexDirection: "row" }}><Pill label={lock?.text ?? "Available"} tone={lock ? (lock.tone === "red" ? b.danger : b.warning) : b.success} /></View>
                  </Tap>
                );
              })}
            </View>
          )}
        </ScrollView>
      </BottomSheet>

      {/* One unit */}
      <BottomSheet open={!!unit} title={`Edit ${unit?.UnitName ?? ""}`} onClose={() => setUnit(null)}>
        {errBox}
        <ScrollView keyboardShouldPersistTaps="handled">
          {unit && apsLock(unit) ? <View style={{ marginBottom: 10 }}><ActionBanner tone="amber" title={`${apsLock(unit)!.text}${unit.LockBookingNo ? ` · ${unit.LockBookingNo}` : unit.LockApplicationNo ? ` · ${unit.LockApplicationNo}` : ""}`} sub="The server refuses changes that would affect it." /></View> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10 }}>
            <View style={{ flexBasis: "46%", flexGrow: 1 }}><TextField label="Unit name" value={ue.UnitName ?? ""} onChangeText={(v) => setUe((x) => ({ ...x, UnitName: v }))} /></View>
            <View style={{ flexBasis: "46%", flexGrow: 1 }}><NumberField label="Floor no." value={ue.FloorNo ?? ""} onChangeText={(v) => setUe((x) => ({ ...x, FloorNo: v }))} /></View>
          </View>
          <PickerRow label="Unit type" value={ue.UnitKind ? (commercialAll.find((k) => k.Code === ue.UnitKind)?.Name ?? ue.UnitKind) : ue.UnitType} placeholder="Choose type" onPress={() => setUnitTypePick(true)} />
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 10 }}>
            {([["AreaSqFt", "Saleable sq ft"], ["CarpetAreaSqFt", "Carpet sq ft"], ["BuiltUpAreaSqFt", "Built-up sq ft"], ["SuperBuiltUpAreaSqFt", "Super built-up sq ft"], ["OpenTerraceAreaSqFt", "Open terrace sq ft"], ["RatePerSqFt", "Rate ₹ / sq ft"]] as const).map(([k, l]) => (
              <View key={k} style={{ flexBasis: "46%", flexGrow: 1 }}><NumberField label={l} value={ue[k] ?? ""} onChangeText={(v) => setUe((x) => ({ ...x, [k]: v }))} /></View>
            ))}
          </View>
          {unitArea && unitRate ? (
            <View style={{ borderRadius: 14, backgroundColor: b.accentSoft, padding: 12, flexDirection: "row", alignItems: "center", marginBottom: 12 }}>
              <Text style={{ flex: 1, fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{`${unitArea.toLocaleString("en-IN")} sq ft × ${money(unitRate)}`}</Text>
              <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 16, color: b.accent }}>{money(unitArea * unitRate)}</Text>
            </View>
          ) : null}
          <View style={{ flexDirection: "row", gap: 8 }}>
            {can.del ? <ActionKey label="Delete" outline tone={b.danger} onPress={() => unit && setConfirm({ title: `Delete unit "${unit.UnitName}"?`, label: "Delete",
              go: async () => { if (await run(() => crmSend(`/api/unit-master/${unit.Id}`, "DELETE"), (d) => d.message || "Unit deleted")) { qc.invalidateQueries({ queryKey: ["auto-setup-floor-units"] }); setUnit(null); } } })} /> : null}
            {can.edit ? <ActionKey label={busy ? "Saving…" : "Save unit"} onPress={saveUnit} /> : null}
          </View>
        </ScrollView>
        <OptionPickerModal visible={unitTypePick} searchable title="Unit type"
          options={[...layouts.filter((t) => t.roomCount > 0 && !t.ownerVillaTypeId).map((t) => ({ key: t.label, label: t.label })), ...commercialAll.map((k) => ({ key: `kind:${k.Code}`, label: k.Name, sublabel: "Commercial" }))]}
          selectedKey={ue.UnitKind ? `kind:${ue.UnitKind}` : ue.UnitType}
          onSelect={(k) => { if (k) setUe((x) => (k.startsWith("kind:") ? { ...x, UnitKind: k.slice(5), UnitType: "" } : { ...x, UnitKind: "", UnitType: k })); setUnitTypePick(false); }}
          onClose={() => setUnitTypePick(false)} />
      </BottomSheet>

      <ConfirmSheet visible={!!confirm} title={confirm?.title ?? ""} message={confirm?.message} confirmLabel={confirm?.label} loading={busy}
        onConfirm={() => { const c = confirm; setConfirm(null); c?.go(); }} onClose={() => setConfirm(null)} />
    </View>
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
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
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
      </KeyboardAvoid>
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
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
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
      </KeyboardAvoid>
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
          try { await onAssign(k); toast.success(k ? "Legal executive assigned" : "Legal executive unassigned"); } catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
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
const fromDevice = async (multiple: boolean): Promise<Asset[]> => {
  const r = await DocumentPicker.getDocumentAsync({ multiple, copyToCacheDirectory: true });
  return r.canceled ? [] : r.assets ?? [];
};
// The web's paper picker (salesDeed/parts.tsx): choose from the device, take a photo, or scan pages into one PDF.
// PaperSourceHost (mounted once in App.tsx) shows the choice; without it, the device's file picker opens as before.
let askSource: ((multiple: boolean) => Promise<Asset[]>) | null = null;
export async function pickAssets(multiple: boolean): Promise<Asset[]> {
  return askSource ? askSource(multiple) : fromDevice(multiple);
}
const stamp = () => new Date().toISOString().slice(0, 19).replace(/\D/g, "");
async function camera(): Promise<ImagePicker.ImagePickerAsset | null> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) { toast.error("The camera is blocked. Allow it in the browser's site settings, or choose a file instead."); return null; }
  try {
    const r = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.7, base64: true });
    return r.canceled ? null : r.assets?.[0] ?? null;
  } catch { toast.error("No camera could be opened on this device."); return null; }
}
export function PaperSourceHost() {
  const [req, setReq] = useState<{ multiple: boolean; done: (a: Asset[]) => void } | null>(null);
  const [pages, setPages] = useState<ImagePicker.ImagePickerAsset[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    askSource = (multiple) => new Promise((done) => setReq({ multiple, done }));
    return () => { askSource = null; };
  }, []);
  const finish = (a: Asset[]) => { req?.done(a); setReq(null); setPages(null); };
  const photo = async () => {
    const p = await camera();
    if (p) finish([{ uri: p.uri, name: `Photo-${stamp()}.jpg`, mimeType: p.mimeType || "image/jpeg", size: p.fileSize, lastModified: Date.now() } as Asset]);
  };
  const addPage = async () => { const p = await camera(); if (p) setPages((x) => [...(x ?? []), p]); };
  const makePdf = async () => {
    if (!pages?.length) return;
    setBusy(true);
    try {
      const html = `<html><body style="margin:0">${pages.map((p) => `<div style="page-break-after:always;text-align:center"><img style="max-width:100%;max-height:100vh" src="data:${p.mimeType || "image/jpeg"};base64,${p.base64}"/></div>`).join("")}</body></html>`;
      const { uri } = await Print.printToFileAsync({ html });
      finish([{ uri, name: `Scan-${stamp()}.pdf`, mimeType: "application/pdf", lastModified: Date.now() } as Asset]);
    } catch { toast.error("Couldn't make the file"); }
    finally { setBusy(false); }
  };
  const opt = (title: string, sub: string, go: () => void) => (
    <Pressable onPress={go} style={{ paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <Text style={{ fontSize: 14.5, fontFamily: fonts.body.medium, color: colors.foreground }}>{title}</Text>
      <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>{sub}</Text>
    </Pressable>
  );
  return (
    <BottomSheet open={!!req} title={pages ? `Scan pages into one PDF` : "Add a paper"} onClose={() => finish([])}>
      {pages ? (
        <View style={{ gap: 10 }}>
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: colors.mutedForeground }}>Hold the paper flat and in frame.</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {pages.map((p, i) => (
              <Pressable key={p.uri} onPress={() => setPages((x) => (x ?? []).filter((_, j) => j !== i))} accessibilityLabel="Remove page">
                <Image source={{ uri: p.uri }} style={{ width: 70, height: 94, borderRadius: 6, borderWidth: 1, borderColor: colors.border }} />
                <Text style={{ fontSize: 10.5, textAlign: "center", color: colors.mutedForeground }}>Remove page</Text>
              </Pressable>
            ))}
          </View>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <ActionKey half outline label={pages.length ? "Add page" : "Take photo"} onPress={() => void addPage()} />
            <ActionKey half label={busy ? "Making…" : `Make PDF (${pages.length})`} onPress={() => { if (!busy) void makePdf(); }} />
          </View>
        </View>
      ) : (
        <View>
          {opt("Choose from device", req?.multiple ? "One file or several" : "A file already on this device", () => { const m = !!req?.multiple; void fromDevice(m).then(finish); })}
          {Platform.OS !== "web" ? opt("Take a photo", "With this device's camera", () => void photo()) : null}
          {Platform.OS !== "web" ? opt("Scan pages into one PDF", "Photograph each page; they join into one file", () => setPages([])) : null}
        </View>
      )}
    </BottomSheet>
  );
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
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoid modal style={{ flex: 1, ...material.scrim, justifyContent: "center", padding: 16 }}>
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
      </KeyboardAvoid>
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
  const { broker: start } = useRoute<RouteProp<MainStackParamList, "CrmBroker">>().params;
  const qc = useQueryClient();
  const { canDoAction } = useAuth();
  const listQ = useQuery({ queryKey: ["crm", "brokers", ""], queryFn: () => crmGet<any>("/api/account-head?type=BR") });
  const b: Row = (Array.isArray(listQ.data) ? listQ.data : []).find((x: Row) => Number(x.LHeadId) === Number(start.LHeadId)) ?? start;
  const form = registerByKey("brokers")?.editForm;
  const can = { edit: (form?.pages ?? []).some((pg) => canDoAction(pg, "edit")), del: (form?.pages ?? []).some((pg) => canDoAction(pg, "delete")) };
  const [editing, setEditing] = useState(false);
  const [askStatus, setAskStatus] = useState(false);
  const [busy, setBusy] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["crm"] }); void qc.invalidateQueries({ queryKey: ["crm-band"] }); };
  // The web's status switch (CrmBrokerMaster.tsx toggleStatusMut): the whole broker sent again with its status flipped.
  const toggle = async () => {
    setBusy(true);
    try {
      const keep = Object.fromEntries((form?.fields ?? []).map((f) => [f.key, b[f.key] ?? null]));
      await crmSend(`/api/account-head/${b.LHeadId}`, "PUT", { ...(form?.always ?? {}), ...keep, LHeadStatus: !b.LHeadStatus,
        TdsSingleBillLimit: b.TdsSingleBillLimit ?? "", TdsYearlyLimit: b.TdsYearlyLimit ?? "" });
      toast.success(`Broker ${b.LHeadStatus ? "deactivated" : "activated"}`);
      refresh(); setAskStatus(false);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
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
        {/* The web edit dialog's RERA / Broker Certificate upload (POST /api/account-head/:id/certificate). */}
        {can.edit ? (
          <View style={{ flexDirection: "row", marginTop: 8 }}>
            <ActionKey outline label={busy ? "Uploading…" : "Upload RERA / Broker Certificate"} onPress={async () => {
              if (busy) return;
              const [f] = await pickAssets(false); if (!f) return;
              setBusy(true);
              try { await sendFiles(`/api/account-head/${b.LHeadId}/certificate`, "file", [f]); toast.success("Certificate uploaded"); qc.invalidateQueries({ queryKey: ["crm"] }); }
              catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
            }} />
          </View>
        ) : null}
      </Section>
      <Section title={`Linked Deals & Commissions (${deals.length})`}>
        {dealsQ.isLoading ? muted("Loading deals…") : dealsQ.isError ? muted((dealsQ.error as Error).message) : !deals.length ? <Empty text="No bookings linked to this broker yet." /> : deals.map((d) => (
          <LinkRow key={d.Id} title={joinDot(d.BookingNo, d.ApplicantName)} right={<Pill label={d.Status} />}
            sub={joinDot(d.ProjectName, d.UnitNo, d.RatePercent != null && `${d.RatePercent}%`, `Commission ${money(d.ComputedAmount)}`, `Paid ${money(d.TotalPaid)}`)}
            onPress={canAccessPage("crm-bookings") ? () => nav.navigate("CrmBooking", { bookingId: Number(d.BookingId), title: d.BookingNo }) : undefined} />
        ))}
        {canAccessPage("crm-brokerage") ? <View style={{ flexDirection: "row", marginTop: 8 }}><ActionKey outline label="Open Brokerage Payouts" onPress={() => nav.navigate("CrmRegister", { register: "brokerage" })} /></View> : null}
      </Section>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
        {can.edit && form ? <ActionKey half label="Edit Broker" onPress={() => setEditing(true)} /> : null}
        {can.edit && form ? <ActionKey half outline label={b.LHeadStatus ? "Deactivate" : "Activate"} onPress={() => setAskStatus(true)} /> : null}
      </View>
      {form ? <EditSheet form={form} row={editing ? b : null} canDelete={can.del} onClose={() => setEditing(false)}
        onSaved={() => { refresh(); setEditing(false); if (!listQ.data) nav.goBack(); }} /> : null}
      <ConfirmSheet visible={askStatus} tone={b.LHeadStatus ? "danger" : "primary"} loading={busy} title={b.LHeadStatus ? "Deactivate broker" : "Activate broker"}
        message={`${b.LHeadStatus ? "Deactivate" : "Activate"} ${b.LHeadName}?`} confirmLabel={b.LHeadStatus ? "Deactivate" : "Activate"} onConfirm={toggle} onClose={() => setAskStatus(false)} />
    </ScrollView>
  );
}

/** The web's block workspace (BlockMaster.tsx BlockWorkspaceDialog): the block's details and status, its RERA unit type
 * specs (BlockSpecsEditor.tsx) and its live units (BlockInventoryTab.tsx). */
type SpecDraft = { unitType: string; carpetArea: string; builtUpArea: string; superBuiltUpArea: string; openTerrace: string; baseRate: string };
const SPEC_FIELDS: { key: Exclude<keyof SpecDraft, "unitType">; label: string; server: string }[] = [
  { key: "carpetArea", label: "Carpet (sq ft)", server: "CarpetAreaSqFt" },
  { key: "builtUpArea", label: "Built-Up (sq ft)", server: "BuiltUpAreaSqFt" },
  { key: "superBuiltUpArea", label: "Super Built-Up (sq ft)", server: "SuperBuiltUpAreaSqFt" },
  { key: "openTerrace", label: "Open Terrace (sq ft)", server: "OpenTerraceAreaSqFt" },
  { key: "baseRate", label: "Base Rate ₹/sq ft", server: "BaseRatePerSqFt" },
];
/** The web's area checks (blockMaster/config.ts reraAreaWarnings). */
const specWarnings = (r: SpecDraft) => {
  const n = (v: string) => (v !== "" ? parseFloat(v) : null);
  const carpet = n(r.carpetArea), built = n(r.builtUpArea), sbu = n(r.superBuiltUpArea), rate = n(r.baseRate);
  const w: string[] = [];
  if ([carpet, built, sbu, rate].some((x) => x != null && x < 0)) w.push("Negative values are invalid");
  if (carpet != null && built != null && carpet > built) w.push("Carpet exceeds Built-Up area");
  if (built != null && sbu != null && built > sbu) w.push("Built-Up exceeds Super Built-Up area");
  else if (carpet != null && sbu != null && carpet > sbu) w.push("Carpet exceeds Super Built-Up area");
  return w;
};

function BlockSpecs({ blockId, canEdit, onSaved }: { blockId: number; canEdit: boolean; onSaved: () => void }) {
  const b = useBrand();
  const q = useQuery({ queryKey: ["block-unit-type-specs", blockId], staleTime: 0, queryFn: () => crmGet<any>(`/api/block-master/${blockId}/unit-type-specs`) });
  const [rows, setRows] = useState<SpecDraft[]>([]);
  const [base, setBase] = useState<SpecDraft[]>([]);
  const [bulk, setBulk] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<{ unitType: string; count: number }[]>([]);
  useEffect(() => {
    if (!q.data) return;
    const by: Record<string, any> = {};
    for (const s of q.data.specs ?? []) by[s.UnitType] = s;
    const h = (q.data.unitTypes ?? []).map((ut: string) => ({ unitType: ut, ...Object.fromEntries(SPEC_FIELDS.map((f) => [f.key, by[ut]?.[f.server] != null ? String(by[ut][f.server]) : ""])) }) as SpecDraft);
    setRows(h); setBase(h); setBulk(""); setSkipped([]);
  }, [q.data]);
  const dirty = JSON.stringify(rows) !== JSON.stringify(base);
  const configured = rows.filter((r) => SPEC_FIELDS.some((f) => r[f.key] !== "")).length;
  const warnCount = rows.reduce((s, r) => s + specWarnings(r).length, 0);
  const sync = q.data?.syncSummary ?? {};
  const set = (i: number, k: keyof SpecDraft, v: string) => setRows((p) => p.map((r, j) => (j === i ? { ...r, [k]: v.replace(/[^0-9.]/g, "") } : r)));
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const res = await crmSend<{ message: string; skippedUnits?: { unitType: string; count: number }[] }>(`/api/block-master/${blockId}/unit-type-specs`, "PUT",
        rows.map((r) => ({ UnitType: r.unitType, ...Object.fromEntries(SPEC_FIELDS.map((f) => [f.server, r[f.key] !== "" ? parseFloat(r[f.key]) : null])) })));
      setSkipped(res?.skippedUnits ?? []);
      if (res?.skippedUnits?.length) toast.info(res.message); else toast.success("RERA unit type specs saved & synced to available units");
      setBase(rows); q.refetch(); onSaved();
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  if (q.isLoading) return <ActivityIndicator color={colors.mutedForeground} />;
  if (q.isError) return <ErrorText error={q.error} />;
  if (!rows.length) return <Empty text="No unit types in this block yet. Add units in Auto Project Setup first." />;
  const input = { borderWidth: 1, borderColor: b.border, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, fontSize: 14, fontFamily: fonts.body.regular, color: b.textPrimary, backgroundColor: b.surface } as const;
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Pill label={`${configured}/${rows.length} configured`} />
        {warnCount ? <Pill label={`${warnCount} warning${warnCount === 1 ? "" : "s"}`} tone="red" /> : null}
        {dirty ? <Pill label="Unsaved changes" tone="amber" /> : null}
      </View>
      {canEdit ? (
        <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
          <TextInput value={bulk} onChangeText={(v) => setBulk(v.replace(/[^0-9.]/g, ""))} placeholder="Base rate ₹/sq ft" keyboardType="decimal-pad"
            placeholderTextColor={b.textSecondary} style={{ ...input, flex: 1 }} />
          <ActionKey outline label="Apply to all" onPress={() => {
            if (!bulk.trim()) return;
            setRows((p) => p.map((r) => ({ ...r, baseRate: bulk.trim() })));
            toast.info(`Applied ₹${parseFloat(bulk).toLocaleString("en-IN")}/sq ft across ${rows.length} unit type(s)`);
          }} />
        </View>
      ) : null}
      {rows.map((r, i) => {
        const w = specWarnings(r);
        const s = sync[r.unitType];
        const sbu = parseFloat(r.superBuiltUpArea), rate = parseFloat(r.baseRate);
        const est = sbu > 0 && rate > 0 ? Math.round(sbu * rate) : null;
        return (
          <View key={r.unitType} style={{ borderWidth: 1, borderColor: w.length ? "#f59e0b" : b.border, borderRadius: 16, padding: 12, gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center" }}>
              <Text style={{ flex: 1, fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{r.unitType}</Text>
              {s ? <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: s.syncable ? "#10b981" : b.textSecondary }}>
                {`${s.syncable} sync${s.locked ? ` · ${s.locked} locked` : ""}${s.total === 0 ? " · template only" : ""}`}</Text> : null}
            </View>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {SPEC_FIELDS.map((f) => (
                <View key={f.key} style={{ width: "48%", gap: 4 }}>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{f.label}</Text>
                  <TextInput value={r[f.key]} editable={canEdit} onChangeText={(v) => set(i, f.key, v)} keyboardType="decimal-pad" placeholder="—"
                    placeholderTextColor={b.textSecondary} style={input} />
                </View>
              ))}
            </View>
            {est != null ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>Indicative base value {money(est)}</Text> : null}
            {w.map((x) => <Text key={x} style={{ fontSize: 12, fontFamily: fonts.body.medium, color: "#f59e0b" }}>{x}</Text>)}
          </View>
        );
      })}
      {skipped.length ? <ActionBanner tone="amber" title="Some units were not synced" sub={skipped.map((s) => `${s.unitType}: ${s.count}`).join(" · ")} /> : null}
      {err ? <ActionBanner tone="red" title={err} /> : null}
      {canEdit ? (
        <View style={{ flexDirection: "row", gap: 8 }}>
          {dirty ? <ActionKey outline half label="Reset" onPress={() => setRows(base)} /> : null}
          <ActionKey half label={busy ? "Saving…" : "Save & sync"} onPress={() => { if (!busy && dirty) save(); }} />
        </View>
      ) : null}
    </View>
  );
}

function BlockInventory({ blockId }: { blockId: number }) {
  const q = useQuery({ queryKey: ["block-inspector", blockId], queryFn: () => crmGet<any>(`/api/block-master/${blockId}/inspector`) });
  const [view, setView] = useState("All");
  const [term, setTerm] = useState("");
  if (q.isLoading) return <ActivityIndicator color={colors.mutedForeground} />;
  if (q.isError) return <ErrorText error={q.error} />;
  const d = q.data ?? {};
  const s = d.units?.summary ?? {};
  const items: Row[] = d.units?.items ?? [];
  const STATES = ["All", "Available", "Booked", "On Hold", "Applied", "Inactive"];
  const shown = items.filter((u) => (view === "All" || u.status === view)
    && (!term.trim() || [u.unitName, u.unitType, u.bookingNo, u.applicationNo].some((x) => String(x ?? "").toLowerCase().includes(term.trim().toLowerCase()))));
  const plans = d.effectivePlans;
  const deps = d.dependencies ?? {};
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Pill label={`${s.totalActive ?? 0} active units`} />
        <Pill label={`${s.available ?? 0} available`} tone="green" />
        <Pill label={`${s.booked ?? 0} booked`} />
        {s.held ? <Pill label={`${s.held} on hold`} tone="amber" /> : null}
        {s.applied ? <Pill label={`${s.applied} applied`} /> : null}
        <Pill label={`Parking ${d.parking?.total ?? 0} · ${d.parking?.allotted ?? 0} allotted`} />
      </View>
      {plans ? <Kv label={`Payment plans (${plans.source === "block" ? "block's own" : plans.source === "project" ? "from project" : "global active"})`}
        value={(plans.plans ?? []).map((p: Row) => p.PlanName).join(", ") || "None"} /> : null}
      {deps.lockReason ? <ActionBanner tone="amber" title={`Block ${deps.lockReason}`} /> : null}
      {/* The server sends a sentence (crmHierarchyLocks.js getBlockHardDeleteBlockers), or a list from older servers. */}
      {deps.hardBlockers ? <Muted>{Array.isArray(deps.hardBlockers) ? `Referenced in: ${deps.hardBlockers.map((h: Row) => `${h.label} (${h.count})`).join(", ")}` : `Delete blocked: block ${deps.hardBlockers}.`}</Muted> : null}
      <Tabs tabs={STATES.map((k) => ({ key: k, label: k, count: k === "All" ? items.length : items.filter((u) => u.status === k).length }))} value={view} onChange={setView} />
      <SearchField value={term} onChangeText={setTerm} placeholder="Search unit, type, booking…" onClear={() => setTerm("")} />
      {!shown.length ? <Empty text="No units here." /> : shown.map((u) => (
        <LinkRow key={u.id} title={String(u.unitName)} right={<Pill label={u.status} tone={u.status === "Available" ? "green" : u.status === "On Hold" ? "amber" : undefined} />}
          sub={joinDot(u.floorNo != null && `Floor ${u.floorNo}`, u.unitType, u.unitKind, u.sbuArea != null && `${u.sbuArea} sq ft`, u.ratePerSqFt != null && `₹${Number(u.ratePerSqFt).toLocaleString("en-IN")}/sq ft`, u.bookingNo || u.applicationNo)} />
      ))}
    </View>
  );
}

export function BlockScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { canDoAction, canAccessPage } = useAuth();
  const { block: start } = useRoute<RouteProp<MainStackParamList, "CrmBlock">>().params;
  const listQ = useQuery({ queryKey: ["crm", "setup-blocks", ""], queryFn: () => crmGet<Row[]>("/api/block-master") });
  const r: Row = listQ.data?.find((x) => Number(x.Id) === Number(start.Id)) ?? start;
  const f = blockFacts(r);
  const reg = registerByKey("setup-blocks");
  const canEdit = canDoAction("followup-block-master", "edit");
  const [tab, setTab] = useState("details");
  const [editing, setEditing] = useState(false);
  const [askStatus, setAskStatus] = useState(false);
  const [busy, setBusy] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["crm", "setup-blocks"] }); qc.invalidateQueries({ queryKey: ["block-inspector", Number(r.Id)] }); };
  const toggle = async () => {
    setBusy(true);
    try {
      const res = await crmSend<{ message?: string }>(`/api/block-master/${r.Id}/status`, "PATCH", { IsActive: !f.active });
      toast.success(res?.message || `${r.BlockName} ${f.active ? "deactivated" : "activated"}`);
      refresh(); setAskStatus(false);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Failed to update status"); }
    setBusy(false);
  };
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 96, gap: 12 }} keyboardShouldPersistTaps="handled">
      <Section title={`${r.BlockName} · ${r.ProjectName ?? ""}`} right={<Pill label={f.active ? "Active" : "Inactive"} tone={f.active ? "green" : undefined} />}>
        <Kv label="Units" value={f.units ? `${f.units} · ${f.avail} avail · ${f.booked} bkd${f.held ? ` · ${f.held} hold` : ""}` : "0"} strong />
        <Kv label="RERA specs" value={blockSpecMark(r)} tone={f.specsPending ? "#f59e0b" : undefined} />
      </Section>
      <Tabs tabs={[{ key: "details", label: "Details" }, { key: "specs", label: "RERA Specs" }, { key: "inventory", label: "Inventory" }]} value={tab} onChange={setTab} />
      {tab === "details" ? (
        <Section title="Details">
          <Kv label="Project" value={r.ProjectName} />
          <Kv label="Type" value={r.TypeName ? `${r.TypeName}${r.HasOwnType ? " (block's own)" : ""}` : "Not set"} />
          <Kv label="Payment Plans" value={blockPlans(r)} />
          <Kv label="Floors & Parking" value={`${f.floors} floor(s) · ${f.parking} parking (${f.allotted} allotted)`} />
          <Kv label="Lock" value={r.LockBookingNo ? `Booked (${r.LockBookingNo})` : r.LockHoldId != null ? "Hold active" : "None"} />
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
            {canEdit && reg?.editForm ? <ActionKey half label="Edit block" onPress={() => setEditing(true)} /> : null}
            {canEdit ? <ActionKey half outline label={f.active ? "Deactivate" : "Activate"} onPress={() => setAskStatus(true)} /> : null}
          </View>
          <View style={{ gap: 8, marginTop: 8 }}>
            {canAccessPage("crm-auto-project-setup") ? <ActionKey outline label="Open Auto Project Setup" onPress={() => nav.navigate("CrmAutoProjectSetup")} /> : null}
            <ActionKey outline label="Open Unit Master" onPress={() => nav.navigate("CrmRegister", { register: "setup-units" })} />
          </View>
        </Section>
      ) : tab === "specs" ? <BlockSpecs blockId={Number(r.Id)} canEdit={canEdit} onSaved={refresh} /> : <BlockInventory blockId={Number(r.Id)} />}
      {reg?.editForm ? <EditSheet form={reg.editForm} row={editing ? r : null} canDelete={canDoAction("followup-block-master", "delete")}
        onClose={() => setEditing(false)} onSaved={() => { refresh(); if (!listQ.data?.some((x) => Number(x.Id) === Number(r.Id))) nav.goBack(); }} /> : null}
      <ConfirmSheet visible={askStatus} tone={f.active ? "danger" : "primary"} loading={busy} title={f.active ? "Deactivate block" : "Activate block"}
        message={`${f.active ? "Deactivate" : "Activate"} ${r.BlockName}?`} confirmLabel={f.active ? "Deactivate" : "Activate"} onConfirm={toggle} onClose={() => setAskStatus(false)} />
    </ScrollView>
  );
}

/** The web's unit workspace (unitMaster/UnitWorkspaceDialog.tsx): Configuration & Pricing, and the 360° view
 * (UnitInspectorTab.tsx) — areas against the block spec, the payment plan cascade, rooms and locks. */
const PLAN_SOURCE: Record<string, string> = { unit: "Unit-level override", block: "Inherited from Block", project: "Inherited from Project", global: "Global active fallback" };
export function UnitScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const { canDoAction, canAccessPage } = useAuth();
  const { unit: start } = useRoute<RouteProp<MainStackParamList, "CrmUnit">>().params;
  const listQ = useQuery({ queryKey: ["crm", "setup-units", ""], queryFn: () => crmGet<Row[]>("/api/unit-master") });
  const r: Row = listQ.data?.find((x) => Number(x.Id) === Number(start.Id)) ?? start;
  const id = Number(r.Id);
  const insQ = useQuery({ queryKey: ["unit-inspector", id], queryFn: () => crmGet<any>(`/api/unit-master/${id}/inspector`) });
  const blocksQ = useQuery({ queryKey: ["crm", "setup-blocks", ""], queryFn: () => crmGet<Row[]>("/api/block-master") });
  const f = unitFacts(r);
  const lock = unitLock(r);
  const reg = registerByKey("setup-units");
  const canEdit = canDoAction("followup-unit-master", "edit");
  const [tab, setTab] = useState("overview");
  const [editing, setEditing] = useState(false);
  const [askStatus, setAskStatus] = useState(false);
  const [busy, setBusy] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["crm", "setup-units"] }); qc.invalidateQueries({ queryKey: ["unit-inspector", id] }); };
  const toggle = async () => {
    setBusy(true);
    try {
      const res = await crmSend<{ message?: string }>(`/api/unit-master/${id}/status`, "PATCH", { IsActive: !f.active });
      toast.success(res?.message || `${r.UnitName} ${f.active ? "blocked/deactivated" : "activated"}`);
      refresh(); setAskStatus(false);
    } catch (e) { toast.error(e instanceof Error ? e.message : "Couldn't update unit status"); }
    setBusy(false);
  };
  const d = insQ.data;
  const sqft = (v: number | null | undefined) => (v == null ? "—" : `${Number(v).toLocaleString("en-IN")} sq ft`);
  const pairs: { label: string; key: string; fmt: (v: number | null) => string }[] = [
    { label: "Carpet Area", key: "carpet", fmt: sqft }, { label: "Built-Up Area", key: "builtUp", fmt: sqft },
    { label: "Super Built-Up (Saleable)", key: "sbu", fmt: sqft }, { label: "Open Terrace Area", key: "openTerrace", fmt: sqft },
    { label: "Rate / sq ft", key: "ratePerSqFt", fmt: (v) => (v == null ? "—" : `${money(v)}/sf`) },
  ];
  const block = blocksQ.data?.find((b) => Number(b.Id) === Number(r.BlockId));
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 96, gap: 12 }}>
      <Section title={String(r.UnitName)} right={<Pill label={f.status} tone={f.status === "Available" ? "green" : f.status === "On Hold" ? "amber" : undefined} />}>
        <Kv label="Where" value={joinDot(r.ProjectName, r.BlockName, r.FloorNo != null && `Floor ${r.FloorNo}`)} />
        <Kv label="Base price" value={f.basePrice != null ? money(f.basePrice) : "—"} strong />
        {lock ? <ActionBanner tone="amber" title={`Unit ${lock} — editing & deleting are locked.`} /> : null}
      </Section>
      <Tabs tabs={[{ key: "overview", label: "Configuration & Pricing" }, { key: "inspector", label: "360° Rooms & Locks" }]} value={tab} onChange={setTab} />
      {tab === "overview" ? (
        <>
          <Section title="Configuration">
            <Kv label="Unit type" value={r.UnitType || "—"} />
            <Kv label="Kind" value={joinDot(r.UnitKindName || r.UnitKind, r.IsCommercial && "Commercial") || "—"} />
            <Kv label="Rooms" value={String(f.rooms)} />
            <Kv label="Payment Plans" value={unitPlans(r)} />
          </Section>
          <Section title="Area & Pricing (Unit vs. Block Spec)">
            {insQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : insQ.isError ? <ErrorText error={insQ.error} /> : pairs.map((p) => {
              const pr = d?.areasAndPricing?.[p.key] ?? {};
              const src = pr.own != null ? (pr.spec != null && Math.abs(pr.own - pr.spec) > 0.01 ? "Unit override" : "Unit") : pr.spec != null ? "Block spec" : "Not set";
              return <Kv key={p.key} label={p.label} value={`${p.fmt(pr.own ?? pr.spec ?? null)} · ${src}${pr.own != null && pr.spec != null && Math.abs(pr.own - pr.spec) > 0.01 ? ` (spec ${p.fmt(pr.spec)})` : ""}`} />;
            })}
            {d?.areasAndPricing?.indicativeBaseValue != null ? <Kv label="Indicative base value" value={money(d.areasAndPricing.indicativeBaseValue)} strong /> : null}
          </Section>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            {reg?.editForm && (canEdit || canDoAction("crm-auto-project-setup", "edit")) ? <ActionKey half label={lock ? "View Configuration" : "Edit Unit"} onPress={() => setEditing(true)} /> : null}
            {canEdit ? <ActionKey half outline label={f.active ? "Block / Deactivate" : "Activate"} onPress={() => setAskStatus(true)} /> : null}
          </View>
          {block && canAccessPage("followup-block-master") ? <ActionKey outline label="Open Block RERA Specs" onPress={() => nav.navigate("CrmBlock", { block })} /> : null}
        </>
      ) : insQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : insQ.isError ? <ErrorText error={insQ.error} /> : (
        <>
          <Section title="Effective Payment Plans">
            <Kv label="Source" value={PLAN_SOURCE[d?.effectivePlans?.source] ?? "—"} />
            {(d?.effectivePlans?.plans ?? []).length ? d.effectivePlans.plans.map((p: Row) => <Kv key={p.Id} label="Plan" value={p.PlanName} />)
              : <Muted>No active payment plans available in cascade.</Muted>}
          </Section>
          <Section title={`Layout Rooms & DPR Work Sync (${d?.rooms?.totalActive ?? 0} active rooms)`}>
            <Kv label="Rooms with DPR work" value={String(d?.rooms?.withWork ?? 0)} />
            <Kv label="DPR chains" value={String(d?.dprChainCount ?? 0)} />
            {(d?.rooms?.items ?? []).map((m: Row) => (
              <LinkRow key={m.id} title={m.roomName} sub={joinDot(m.floor != null && m.floor !== "" && `Floor ${m.floor}`, m.hasWork && "DPR work logged")} right={<Pill label={m.isActive ? "Active" : "Inactive"} />} />
            ))}
          </Section>
          <Section title="CRM Lock & Delete Guard">
            {d?.locks?.lockReason ? <ActionBanner tone="amber" title={`Unit ${d.locks.lockReason} — editing & deleting are locked.`} /> : <Muted>No booking, hold or application on this unit.</Muted>}
            {d?.locks?.booking ? <LinkRow title={d.locks.booking.BookingNo} sub={`Booking · ${d.locks.booking.Status}`}
              onPress={canAccessPage("crm-bookings") ? () => nav.navigate("CrmBooking", { bookingId: Number(d.locks.booking.Id), title: d.locks.booking.BookingNo }) : undefined} /> : null}
            {d?.locks?.hold ? <Kv label="Hold until" value={new Date(d.locks.hold.HoldUntil).toLocaleString("en-IN")} /> : null}
            {d?.locks?.application ? <Kv label="Application" value={`${d.locks.application.ApplicationNo} · ${d.locks.application.Status}`} /> : null}
            {d?.locks?.hardBlockers ? <Muted>{`Delete blocked: unit ${d.locks.hardBlockers}.`}</Muted> : null}
          </Section>
        </>
      )}
      {reg?.editForm ? <EditSheet form={reg.editForm} row={editing ? r : null} canDelete={canDoAction("followup-unit-master", "delete") || canDoAction("crm-auto-project-setup", "delete")}
        onClose={() => setEditing(false)} onSaved={() => { refresh(); nav.goBack(); }} /> : null}
      <ConfirmSheet visible={askStatus} tone={f.active ? "danger" : "primary"} loading={busy} title={f.active ? "Block unit" : "Activate unit"}
        message={`${f.active ? "Block / deactivate" : "Activate"} ${r.UnitName}?`} confirmLabel={f.active ? "Block" : "Activate"} onConfirm={toggle} onClose={() => setAskStatus(false)} />
    </ScrollView>
  );
}

/** The web's plot window (src/pages/CRM/plotMaster/PlotDetailDialog.tsx): the plot's facts and, once a villa is built
 * on it, the villa — rename it, set or change its villa type, add the rooms its plan lacks, or undo the conversion. */
export function PlotScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const b = useBrand();
  const { canDoAction } = useAuth();
  const { plot: start } = useRoute<RouteProp<MainStackParamList, "CrmPlot">>().params;
  const can = { edit: canDoAction("crm-auto-project-setup", "edit"), del: canDoAction("crm-auto-project-setup", "delete") };
  const plotQ = useQuery({ queryKey: ["plot-detail", start.Id], queryFn: () => crmGet<Row>(`/api/plot-master/${start.Id}`) });
  const p: Row = { ...start, ...(plotQ.data ?? {}) };
  const facingsQ = useQuery({ queryKey: ["plot-facings"], staleTime: 5 * 60_000, queryFn: () => crmGet<Row[]>("/api/plot-facing-master") });
  const villaQ = useQuery({ queryKey: ["villa-types", String(p.ProjectId ?? ""), "active"], enabled: !!p.ConvertedUnitId && p.ProjectId != null,
    queryFn: () => crmGet<Row[]>(`/api/villa-type-master?projectId=${p.ProjectId}`) });
  const reg = registerByKey("setup-plots");
  const st = plotStatusOf(p);
  const value = plotValue(p);
  const facing = p.Facing ? facingsQ.data?.find((f) => f.Code === p.Facing)?.Name ?? p.Facing : null;
  const [editing, setEditing] = useState(false);
  const [renameTo, setRenameTo] = useState<string | null>(null);
  const [typeSheet, setTypeSheet] = useState(false);
  const [pick, setPick] = useState("");
  const [takeAreas, setTakeAreas] = useState(true);
  const [ask, setAsk] = useState<null | { title: string; message: string; label: string; tone: "danger" | "primary"; go: () => Promise<void> }>(null);
  const [busy, setBusy] = useState(false);
  const refresh = (units = false) => {
    ["crm", "plot-detail", "plot-master"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    if (units) qc.invalidateQueries({ queryKey: ["crm", "setup-units"] });
  };
  const SETUP = "/api/crm/project-auto-setup";
  const run = async (fn: () => Promise<void>) => { setBusy(true); try { await fn(); } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); } setBusy(false); };
  const rename = () => run(async () => {
    const body = await crmSend<Row>(`${SETUP}/villas/${p.ConvertedUnitId}/rename`, "POST", { UnitName: renameTo!.trim() });
    const extra = [body.chainsRenamed && `${body.chainsRenamed} DPR chain(s)`, body.bookingsUpdated && `${body.bookingsUpdated} booking(s)`, body.applicationsUpdated && `${body.applicationsUpdated} application(s)`].filter(Boolean).join(", ");
    toast.success(`Renamed to ${body.UnitName}${extra ? ` — ${extra} updated` : ""}`);
    setRenameTo(null); refresh(true);
  });
  const types = villaQ.data ?? [];
  const picked = types.find((t) => String(t.Id) === pick);
  const applyType = () => setAsk({ title: "Set villa type", tone: "primary", label: "Go ahead",
    message: `Set ${p.ConvertedUnitName || "this villa"} to ${picked?.Code} — ${picked?.Name}? Its rooms are rebuilt floor by floor from the type's plan.`,
    go: () => run(async () => {
      const body = await crmSend<Row>(`${SETUP}/villas/${p.ConvertedUnitId}/villa-type`, "POST", { VillaTypeId: Number(pick), TakeAreas: takeAreas });
      const missing = body.roomsWithoutSteps?.length ? ` · ${body.roomsWithoutSteps.length} room(s) have no DPR steps yet — set those room types in Dependency Master` : "";
      toast.success(`${picked?.Code} applied: ${body.rooms} rooms${body.areasTaken ? ", areas updated" : ""}${missing}`);
      setTypeSheet(false); setPick(""); setAsk(null); refresh(); qc.invalidateQueries({ queryKey: ["villa-types"] });
    }) });
  const addRooms = () => run(async () => {
    const url = `${SETUP}/villas/${p.ConvertedUnitId}/add-missing-rooms`;
    const pb = await crmSend<Row>(`${url}?dryRun=1`, "POST");
    if (!pb.added) { toast.info(pb.message); return; }
    const steps = pb.withoutSteps?.length ? `\n\n${pb.withoutSteps.length} of them have no DPR step list yet (${pb.withoutSteps.slice(0, 6).join(", ")}${pb.withoutSteps.length > 6 ? "…" : ""}).` : "";
    setAsk({ title: "Add missing rooms", tone: "primary", label: "Go ahead",
      message: `Add ${pb.added} room(s) from the ${p.ConvertedVillaTypeCode} floor plan to ${p.ConvertedUnitName}?\nExisting rooms and their DPR work stay exactly as they are.${steps}`,
      go: () => run(async () => { const body = await crmSend<Row>(url, "POST"); toast.success(body.message); setAsk(null); refresh(); }) });
  });
  const undo = () => setAsk({ title: "Undo conversion", tone: "danger", label: "Undo conversion",
    message: `Undo the conversion of ${p.PlotName}? The villa ${p.ConvertedUnitName || ""} and its untouched DPR steps are retired and the plot can be converted again.`,
    go: () => run(async () => {
      const body = await crmSend<Row>(`${SETUP}/plots/unconvert`, "POST", { UnitId: p.ConvertedUnitId });
      toast.success(body?.message || "Conversion undone"); setAsk(null); refresh(true);
    }) });
  const missingSpecs = !p.AreaSqFt && !p.RatePerSqFt && !p.Facing;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 96, gap: 12 }} keyboardShouldPersistTaps="handled">
      <Section title={String(p.PlotName || p.PlotNo)} right={<Pill label={st.label} tone={st.kind === "available" ? "green" : st.kind === "applied" || st.kind === "held" ? "amber" : undefined} />}>
        <Kv label="Where" value={joinDot(p.ProjectName, p.BlockName && `Block ${p.BlockName}`)} />
        {p.IsCornerPlot ? <Kv label="Corner plot" value="Yes" /> : null}
        <Kv label="Plot Area" value={p.AreaSqFt ? `${Number(p.AreaSqFt).toLocaleString("en-IN")} sq ft` : "—"} />
        <Kv label="Rate / sq ft" value={p.RatePerSqFt ? money(p.RatePerSqFt) : "—"} />
        <Kv label="Est. Land Value" value={value ? money(value) : "—"} strong />
        <Kv label="Facing" value={facing || "—"} />
      </Section>
      {missingSpecs && st.kind === "available" && can.edit ? (
        <ActionBanner tone="amber" title="Specifications pending." sub="Add area, dimensions, facing, and rate to make this plot ready for booking."
          cta="Complete specs" onPress={() => setEditing(true)} />
      ) : null}
      <Section title="Plot Specifications">
        <Kv label="Plot number" value={p.PlotNo || "—"} />
        <Kv label="Survey number" value={p.SurveyNo || "—"} />
        <Kv label="Dimensions" value={p.PlotWidthFt || p.PlotDepthFt ? `${p.PlotWidthFt || "—"} ft × ${p.PlotDepthFt || "—"} ft` : "—"} />
        <Kv label="Road width" value={p.RoadWidthFt ? `${p.RoadWidthFt} ft` : "—"} />
        <Kv label="Guideline rate" value={p.GuidelineRatePerSqFt ? `${money(p.GuidelineRatePerSqFt)} / sq ft` : "—"} />
        <Kv label="Adjacent neighbours" value={p.AdjacentPlotCount ? `${p.AdjacentPlotCount} linked` : "None linked"} />
        {!p.ConvertedUnitId ? <Kv label="Planned villa type" value={p.PlannedVillaTypeName ? `${p.PlannedVillaTypeCode} — ${p.PlannedVillaTypeName}` : "—"} /> : null}
        <Kv label="Site grid position" value={p.GridRow != null && p.GridCol != null ? `Row ${Number(p.GridRow) + 1}, Col ${Number(p.GridCol) + 1}` : "Not placed"} />
      </Section>
      {p.ConvertedUnitId ? (
        <Section title="Villa built on this plot">
          {renameTo === null ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
              <Text style={{ flex: 1, fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{p.ConvertedUnitName || `Unit #${p.ConvertedUnitId}`}</Text>
              {can.edit ? <ActionKey outline label="Rename" onPress={() => setRenameTo(String(p.ConvertedUnitName || "").split("/").pop() || "")} /> : null}
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              <TextInput autoFocus value={renameTo} onChangeText={setRenameTo} maxLength={80} placeholder="e.g. V-100 or Rose Villa" placeholderTextColor={b.textSecondary}
                style={{ borderWidth: 1, borderColor: b.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, fontFamily: fonts.body.regular, color: b.textPrimary, backgroundColor: b.surface }} />
              <Muted>The project and block prefix is kept. DPR chains and live bookings take the new name.</Muted>
              <View style={{ flexDirection: "row", gap: 8 }}>
                <ActionKey half outline label="Cancel" onPress={() => setRenameTo(null)} />
                <ActionKey half label={busy ? "Saving…" : "Save"} onPress={() => { if (!busy && renameTo.trim()) rename(); }} />
              </View>
            </View>
          )}
          <Kv label="Villa type" value={p.ConvertedVillaTypeId
            ? joinDot(`${p.ConvertedVillaTypeCode} — ${p.ConvertedVillaTypeName}`, `${p.ConvertedRoomCount ?? 0} rooms${p.ConvertedFloorCount ? ` on ${p.ConvertedFloorCount} floor${p.ConvertedFloorCount === 1 ? "" : "s"}` : ""}`,
              p.ConvertedBuiltUpAreaSqFt && `${Number(p.ConvertedBuiltUpAreaSqFt).toLocaleString("en-IN")} sq ft built-up`)
            : `Not set — ${p.ConvertedRoomCount ?? 0} rooms from a generic layout, no floors.`} />
          {p.ConvertedVillaTypeId && Number(p.ConvertedMissingRooms || 0) > 0 ? (
            <ActionBanner tone="accent" title={`${p.ConvertedMissingRooms} room(s) of the ${p.ConvertedPlanRoomCount}-room floor plan are not built into this villa yet`}
              cta={can.edit ? (busy ? "Checking…" : `Add ${p.ConvertedMissingRooms} missing room(s)`) : undefined} onPress={can.edit && !busy ? addRooms : undefined} />
          ) : null}
          {Number(p.ConvertedRoomsWithoutSteps || 0) > 0 ? <Muted>{`${p.ConvertedRoomsWithoutSteps} room${Number(p.ConvertedRoomsWithoutSteps) === 1 ? "" : "s"} have no DPR steps yet${p.ConvertedTypesWithoutSteps ? ` (${p.ConvertedTypesWithoutSteps})` : ""} — they get steps automatically once their room type has a step list in Dependency.`}</Muted> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
            {can.edit ? <ActionKey half outline label={p.ConvertedVillaTypeId ? "Change type" : "Set type"} onPress={() => { setPick(p.ConvertedVillaTypeId ? String(p.ConvertedVillaTypeId) : ""); setTypeSheet(true); }} /> : null}
            {can.del ? <ActionKey half outline tone="red" label="Undo conversion" onPress={undo} /> : null}
          </View>
        </Section>
      ) : null}
      {can.edit && st.kind === "available" && reg?.editForm ? <ActionKey label="Edit plot" onPress={() => setEditing(true)} /> : null}
      {reg?.editForm ? <EditSheet form={reg.editForm} row={editing ? p : null} canDelete={can.del} onClose={() => setEditing(false)}
        onSaved={() => { refresh(); nav.goBack(); }} /> : null}
      <BottomSheet open={typeSheet} onClose={() => setTypeSheet(false)} title={p.ConvertedVillaTypeId ? "Change villa type" : "Set villa type"}>
        <View style={{ gap: 10 }}>
          {villaQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : !types.length ? <Muted>No active villa types in this project — add or restore them in Villa types.</Muted>
            : types.map((t) => (
              <Tap key={t.Id} disabled={!t.LayoutLabel} onPress={() => setPick(String(t.Id))}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 10, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: pick === String(t.Id) ? CRM : b.border, opacity: t.LayoutLabel ? 1 : 0.5 }}>
                  <Text style={{ flex: 1, fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>{`${t.Code} — ${t.Name}${t.LayoutLabel ? "" : " (no rooms yet)"}`}</Text>
                  {pick === String(t.Id) ? <Check size={16} color={CRM} /> : null}
                </View>
              </Tap>
            ))}
          {picked && Number(picked.BuiltUpAreaSqFt) !== Number(p.ConvertedBuiltUpAreaSqFt || 0) ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
              <Text style={{ flex: 1, fontSize: 13, fontFamily: fonts.body.regular, color: b.textPrimary }}>
                {`Also take ${picked.Code}'s areas — built-up ${Number(picked.BuiltUpAreaSqFt).toLocaleString("en-IN")} sq ft${picked.SuperBuiltUpAreaSqFt ? `, super built-up ${Number(picked.SuperBuiltUpAreaSqFt).toLocaleString("en-IN")} sq ft` : ""}`}</Text>
              <Switch value={takeAreas} onValueChange={setTakeAreas} trackColor={{ true: CRM, false: `${colors.mutedForeground}66` }} thumbColor="#ffffff" />
            </View>
          ) : null}
          <Muted>Its rooms are rebuilt floor by floor from the type's plan, with their DPR steps. Only while no DPR work has started.</Muted>
          <ActionKey label="Apply" onPress={() => { if (pick && pick !== String(p.ConvertedVillaTypeId ?? "")) applyType(); }} />
        </View>
      </BottomSheet>
      <ConfirmSheet visible={!!ask} title={ask?.title ?? ""} message={ask?.message} confirmLabel={ask?.label} tone={ask?.tone} loading={busy}
        onConfirm={() => ask?.go()} onClose={() => setAsk(null)} />
    </ScrollView>
  );
}

/** The web's plan window (CrmPaymentPlans.tsx Inspect Schedule / Cascade Scope, paymentPlans/PlanCascadeTab.tsx): the
 * schedule with the buyer schedule simulator, where the plan applies and who uses it; Edit, Clone, status, Delete. */
export function PaymentPlanScreen() {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const b = useBrand();
  const { canDoAction, canAccessPage } = useAuth();
  const { plan: start } = useRoute<RouteProp<MainStackParamList, "CrmPaymentPlan">>().params;
  const listQ = useQuery({ queryKey: ["crm", "setup-payment-plans", ""], queryFn: () => crmGet<Row[]>("/api/crm/payment-plans?showAll=true") });
  const r: Row = listQ.data?.find((x) => Number(x.Id) === Number(start.Id)) ?? start;
  const id = Number(r.Id);
  const insQ = useQuery({ queryKey: ["crm-payment-plans-inspector", id], staleTime: 0, queryFn: () => crmGet<any>(`/api/crm/payment-plans/${id}/inspector`) });
  const f = planFacts(r);
  const reg = registerByKey("setup-payment-plans");
  const can = { edit: canDoAction("crm-payment-plans", "edit"), create: canDoAction("crm-payment-plans", "create"), del: canDoAction("crm-payment-plans", "delete") };
  const [tab, setTab] = useState("schedule");
  const [price, setPrice] = useState("7500000");
  const [editing, setEditing] = useState<"edit" | "clone" | null>(null);
  const [askStatus, setAskStatus] = useState(false);
  const [busy, setBusy] = useState(false);
  const d = insQ.data;
  const milestones = d?.items?.length ? d.items.map((it: Row) => ({ name: String(it.MilestoneName), pct: Number(it.Percent) || 0 })) : f.milestones;
  const rows = planSchedule(parseFloat(price) || 0, Number(r.BookingAmount) || 0, milestones);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["crm", "setup-payment-plans"] }); qc.invalidateQueries({ queryKey: ["crm-payment-plans-inspector", id] }); };
  const toggle = async () => {
    setBusy(true);
    try {
      const res = await crmSend<{ message?: string }>(`/api/crm/payment-plans/${id}/status`, "PATCH", { IsActive: !f.active });
      toast.success(res?.message || `${r.PlanName} ${f.active ? "deactivated" : "activated"}`);
      refresh(); setAskStatus(false);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 96, gap: 12 }} keyboardShouldPersistTaps="handled">
      <Section title={String(r.PlanName)} right={<Pill label={f.active ? "Active" : "Inactive"} tone={f.active ? "green" : undefined} />}>
        <Kv label="Booking amount" value={money(r.BookingAmount ?? 0)} strong />
        <Kv label="Milestones" value={`${r.ItemCount ?? milestones.length} · ${f.total}%`} tone={f.balanced ? undefined : "#ef4444"} />
        <Kv label="Scope" value={f.tagged ? f.projects.join(", ") : "Global fallback"} />
        {r.Description ? <Kv label="Description" value={r.Description} /> : null}
      </Section>
      <Tabs tabs={[{ key: "schedule", label: "Schedule" }, { key: "cascade", label: "Cascade Scope" }]} value={tab} onChange={setTab} />
      {tab === "schedule" ? (
        <>
          <Section title="Milestones">
            {milestones.map((m: { name: string; pct: number }, i: number) => (
              <View key={`${m.name}-${i}`} style={{ gap: 4, marginBottom: 6 }}>
                <View style={{ flexDirection: "row" }}>
                  <Text style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.body.medium, color: b.textPrimary }}>{`${i + 1}. ${m.name}`}</Text>
                  <Text style={{ fontSize: 13.5, fontFamily: fonts.body.semibold, color: b.textPrimary }}>{i === 0 ? `Fixed ${money(r.BookingAmount ?? 0)}` : `${m.pct}%`}</Text>
                </View>
                {i > 0 ? <View style={{ height: 5, borderRadius: 3, backgroundColor: b.border, overflow: "hidden" }}><View style={{ width: `${Math.min(100, m.pct)}%`, height: 5, backgroundColor: CRM }} /></View> : null}
              </View>
            ))}
          </Section>
          <Section title="Buyer Schedule Simulator">
            <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: b.textSecondary }}>Sample Unit Price ₹</Text>
            <TextInput value={price} onChangeText={(v) => setPrice(v.replace(/[^0-9.]/g, ""))} keyboardType="decimal-pad"
              style={{ borderWidth: 1, borderColor: b.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, fontFamily: fonts.body.regular, color: b.textPrimary, backgroundColor: b.surface }} />
            {rows.map((s, i) => (
              <Kv key={`${s.name}-${i}`} label={`${s.name} · ${i === 0 ? "Fixed" : `${s.pct}%`}`} value={`${money(s.amount)}  (Σ ${money(s.cumulative)})`} />
            ))}
          </Section>
        </>
      ) : insQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : insQ.isError ? <ErrorText error={insQ.error} /> : (
        <>
          <Section title="Cascade & Usage">
            <Kv label="Tagged Projects" value={d.cascade.projects.length ? `${d.cascade.projects.length} · ${d.cascade.projects.map((p: Row) => p.ProjectName).join(", ")}` : "0 · Global fallback active"} />
            <Kv label="Block Overrides" value={`${d.cascade.blocks.length} · Tagged via Block Master`} />
            <Kv label="Unit Overrides" value={`${d.cascade.units.length} · Tagged via Unit Master`} />
            <Kv label="Live Bookings" value={`${d.usage.activeBookings} · ${d.usage.totalBookings} total · ${d.usage.openApplications} open apps`} />
            {d.deleteBlocker ? <ActionBanner tone="amber" title={`Delete protected: ${d.deleteBlocker}`} />
              : <ActionBanner tone="green" title="Safe to delete — no projects, applications, or bookings depend on this plan." />}
            {d.usage.activeBookings > 0 ? <Muted>Editing template applies only to new bookings</Muted> : null}
          </Section>
          <Section title="Tagged Blocks & Units">
            {!d.cascade.blocks.length && !d.cascade.units.length ? <Muted>No explicit block or unit overrides yet.</Muted> : null}
            {d.cascade.blocks.map((x: Row) => <LinkRow key={`b${x.BlockId}`} title={String(x.BlockName)} sub={x.ProjectName ? `Block · ${x.ProjectName}` : "Block"} />)}
            {d.cascade.units.slice(0, 12).map((u: Row) => <LinkRow key={`u${u.UnitId}`} title={String(u.UnitName)} sub={u.BlockName ? `Unit · ${u.BlockName}` : "Unit"} />)}
            {d.cascade.units.length > 12 ? <Muted>{`+${d.cascade.units.length - 12} more units`}</Muted> : null}
          </Section>
          <Section title="Recent Active Bookings">
            {!d.usage.recentBookings.length ? <Muted>No active bookings currently assigned this plan.</Muted> : d.usage.recentBookings.map((k: Row) => (
              <LinkRow key={k.Id} title={String(k.BookingNo)} sub={joinDot(k.UnitNo || "—", k.Status)}
                onPress={canAccessPage("crm-bookings") ? () => nav.navigate("CrmBooking", { bookingId: Number(k.Id), title: k.BookingNo }) : undefined} />
            ))}
          </Section>
        </>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {can.edit && reg?.editForm ? <ActionKey half label="Edit Plan" onPress={() => setEditing("edit")} /> : null}
        {can.create && reg?.editForm ? <ActionKey half outline label="Clone Plan" onPress={() => setEditing("clone")} /> : null}
        {can.edit ? <ActionKey half outline label={f.active ? "Deactivate" : "Activate"} onPress={() => setAskStatus(true)} /> : null}
      </View>
      {reg?.editForm ? <EditSheet form={reg.editForm} row={editing === "edit" ? r : editing === "clone" ? "new" : null} cloneFrom={editing === "clone" ? r : null}
        canDelete={can.del} onClose={() => setEditing(null)} onSaved={() => { const wasEdit = editing === "edit"; refresh(); if (!wasEdit) nav.goBack(); }} /> : null}
      <ConfirmSheet visible={askStatus} tone={f.active ? "danger" : "primary"} loading={busy} title={f.active ? "Deactivate plan" : "Activate plan"}
        message={`${f.active ? "Deactivate" : "Activate"} ${r.PlanName}?`} confirmLabel={f.active ? "Deactivate" : "Activate"} onConfirm={toggle} onClose={() => setAskStatus(false)} />
    </ScrollView>
  );
}

/** The web's Live GST Rule Resolution Simulator (CrmGstRuleMaster.tsx): the rule a sale falls under, its GST and total. */
export function GstSimulatorScreen() {
  const b = useBrand();
  const card = useCardStyle();
  const rulesQ = useQuery({ queryKey: ["crm", "setup-gst-rules", "sim"], queryFn: () => crmGet<Row[]>("/api/crm-gst-rule") });
  const optQ = useQuery({ queryKey: ["crm-gst-rule-options"], queryFn: () => crmGet<{ appliesTo?: string[] }>("/api/crm-gst-rule/options") });
  const rules = Array.isArray(rulesQ.data) ? rulesQ.data : [];
  const cats = [...new Set([...(optQ.data?.appliesTo ?? Object.keys(GST_APPLIES_TO)), ...rules.map((r) => String(r.AppliesTo))])].filter(Boolean).sort();
  const [cat, setCat] = useState("UNIT_PARKING");
  const [amount, setAmount] = useState("5500000");
  const [usage, setUsage] = useState<"" | "1" | "0">("0");
  const [land, setLand] = useState<"" | "1" | "0">("0");
  const amt = Number(amount) || 0;
  const tri = (v: string) => (v === "1" ? true : v === "0" ? false : null);
  const winner = gstWinner(rules, cat, amt, tri(usage), tri(land));
  const rate = winner?.HsnRate != null ? Number(winner.HsnRate) : null;
  const gst = rate != null ? Math.round((amt * rate) / 100) : null;
  const lbl = { fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary } as const;
  const chips = (opts: { v: string; l: string }[], val: string, set: (v: any) => void) => (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {opts.map((o) => {
        const on = o.v === val;
        return (
          <Tap key={o.v} onPress={() => set(o.v)} accessibilityRole="button" accessibilityState={{ selected: on }}
            style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 10, borderWidth: 1, borderColor: on ? b.accent : b.border, backgroundColor: on ? b.accentSoft : "transparent" }}>
            <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: on ? b.accent : b.textPrimary }}>{o.l}</Text>
          </Tap>
        );
      })}
    </View>
  );
  return (
    <ScrollView contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", padding: 16, gap: 14, paddingBottom: 40 }}>
      <View style={[card, { padding: 14, gap: 12 }]}>
        <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15.5, color: b.textPrimary }}>Live GST Rule Resolution Simulator</Text>
        <Text style={lbl}>Tests exact backend precedence: Supply Category → Amount Slab → Specificity (Land & Usage) → Priority.</Text>
        <Text style={lbl}>Supply Category</Text>
        {chips(cats.map((c) => ({ v: c, l: gstAppliesLabel(c) })), cat, setCat)}
        <Text style={lbl}>Pre-Tax Amount (₹)</Text>
        <TextInput value={amount} onChangeText={(t) => setAmount(t.replace(/[^0-9.]/g, ""))} keyboardType="decimal-pad"
          style={{ borderWidth: 1, borderColor: b.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: b.textPrimary, fontFamily: fonts.body.medium }} />
        <Text style={lbl}>Unit Usage</Text>
        {chips([{ v: "0", l: "Residential" }, { v: "1", l: "Commercial" }, { v: "", l: "Unknown / Any" }], usage, setUsage)}
        <Text style={lbl}>Land Ownership</Text>
        {chips([{ v: "0", l: "Developer / Company Land" }, { v: "1", l: "Customer's Land" }, { v: "", l: "Unknown / Any" }], land, setLand)}
      </View>
      {rulesQ.isLoading ? <ActivityIndicator color={b.accent} /> : rulesQ.error ? <ErrorText error={rulesQ.error} /> : (
        <View style={[card, { padding: 14, gap: 8 }]}>
          {winner ? (
            <>
              <Kv label="Winning Rule" value={String(winner.Name)} strong />
              <Kv label="HSN" value={`${winner.HsnCode}${rate != null ? ` (${rate}%)` : ""}`} />
              {gst != null ? <Kv label="GST" value={money(gst)} /> : null}
              {gst != null ? <Kv label="Total" value={money(amt + gst)} strong /> : null}
            </>
          ) : (
            <Text style={{ fontSize: 13.5, fontFamily: fonts.body.medium, color: b.warning }}>No active rule matches this combination — add a rule or adjust slab/qualifiers.</Text>
          )}
        </View>
      )}
    </ScrollView>
  );
}

/** The web's Send a reminder dialog (src/pages/CRM/reminders/Dialogs.tsx SendReminderDialog): what to say (a plan's
 * wording or your own), where to send it, then POST /api/crm/reminders/send and the web's messages. */
export function ReminderSendScreen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmReminderSend">>();
  const nav = useNavigation<Nav>();
  const b = useBrand();
  const card = useCardStyle();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["crm-reminder-compose", params.bookingId, params.ruleId ?? null], retry: false,
    queryFn: () => crmGet<any>(`/api/crm/reminders/compose?bookingId=${params.bookingId}${params.ruleId ? `&ruleId=${params.ruleId}` : ""}`) });
  const d = q.data;
  const [pick, setPick] = useState<number | "own" | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [channels, setChannels] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const reach = (ch: string): string | null => {
    if (!d) return null;
    if (!d.ready?.[ch]) return `${ch} is not set up in Communicator`;
    if (ch === "Email" && !d.contact?.email) return "No e-mail on record";
    if ((ch === "SMS" || ch === "WhatsApp") && !d.contact?.mobile) return "No mobile on record";
    return null;
  };
  useEffect(() => {
    if (!d || pick !== null) return;
    const sug: any[] = d.suggestions ?? [];
    const pref = params.ruleId != null ? sug.findIndex((s) => s.ruleId === params.ruleId) : 0;
    const i = pref >= 0 ? pref : sug.length ? 0 : -1;
    setPick(i >= 0 ? i : "own");
    if (i >= 0) { setTitle(sug[i].title); setBody(sug[i].body); }
    setChannels((d.channels ?? []).filter((c: string) => !reach(c)));
  }, [d]); // eslint-disable-line react-hooks/exhaustive-deps
  const choose = (i: number | "own") => { setPick(i); if (i === "own") { setTitle(""); setBody(""); } else { setTitle(d.suggestions[i].title); setBody(d.suggestions[i].body); } };
  const facts = { ...(d?.facts || {}), ...(typeof pick === "number" ? d?.suggestions?.[pick]?.facts : d?.suggestions?.[0]?.facts) };
  const fill = (text: string) => text.replace(/\{(\w+)\}/g, (all, k) => (facts[k] != null && facts[k] !== "" ? String(facts[k]) : all));
  const needsTitle = channels.some((ch) => ch === "App" || ch === "Email");
  const canSend = !busy && !!d && channels.length > 0 && (!needsTitle || !!title.trim()) && !!body.trim();
  const go = async () => {
    setBusy(true);
    try {
      const out = await crmSend<any>("/api/crm/reminders/send", "POST", { bookingId: params.bookingId, channels, title: title.trim() || "Payment reminder", body,
        ruleId: typeof pick === "number" ? d.suggestions[pick].ruleId : null });
      const res: any[] = out?.results ?? [];
      const sent = res.filter((r) => r.status === "Sent").map((r) => r.channel);
      const missed = res.filter((r) => r.status !== "Sent").map((r) => `${r.channel}: ${r.detail || r.status}`);
      if (sent.length) toast.success(`Reminder sent on ${sent.join(", ")}${missed.length ? ` · ${missed.join(" · ")}` : ""}`);
      else toast.error(`The reminder wasn't sent on any channel${missed.length ? ` · ${missed.join(" · ")}` : ""}`);
      void qc.invalidateQueries({ queryKey: ["crm"] });
      if (sent.length) nav.goBack();
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const lbl = { fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary } as const;
  const box = (on: boolean, off?: boolean) => ({ padding: 12, borderRadius: 12, borderWidth: 1, borderColor: on ? b.accent : b.border, backgroundColor: on ? b.accentSoft : "transparent", opacity: off ? 0.55 : 1, gap: 2 });
  const input = { borderWidth: 1, borderColor: b.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14.5, color: b.textPrimary, fontFamily: fonts.body.regular } as const;
  const today = (d?.recent ?? []).filter((r: any) => r.Today);
  const recentText = (r: any) => `${fmtDate(r.At)} · ${r.Kind === "By hand" ? `by hand${r.ByName ? ` (${r.ByName})` : ""}` : `${r.Name || "automatic"} · ${r.Detail || ""}`}`;
  return (
    <ScrollView contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", padding: 16, gap: 14, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
      {q.isLoading ? <ActivityIndicator color={b.accent} /> : q.error ? <ErrorText error={q.error} /> : d ? (
        <>
          <View style={[card, { padding: 14, gap: 4 }]}>
            <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 16, color: b.textPrimary }}>Send a reminder · {d.booking?.bookingNo}</Text>
            <Text style={lbl}>{joinDot(d.booking?.customer, d.booking?.project, d.booking?.unit)}</Text>
          </View>
          {today.length ? <ActionBanner tone="amber" title="Already reminded today" sub={today.map(recentText).join("\n")} /> : null}
          <View style={[card, { padding: 14, gap: 10 }]}>
            <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: b.textPrimary }}>1. What to say</Text>
            {(d.suggestions ?? []).map((s: any, i: number) => (
              <Tap key={s.ruleId} onPress={() => choose(i)} style={box(pick === i)}>
                <Text style={{ fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>{s.ruleName}</Text>
                <Text style={lbl}>Reminder {s.reminderNo}{s.overdueDays ? ` · ${s.overdueDays} days overdue` : ""}</Text>
                <Text numberOfLines={2} style={lbl}>{s.body}</Text>
              </Tap>
            ))}
            <Tap onPress={() => choose("own")} style={box(pick === "own")}><Text style={{ fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>Write my own</Text></Tap>
            {needsTitle ? (<><Text style={lbl}>Title *</Text><TextInput value={title} onChangeText={setTitle} maxLength={200} placeholder="e.g. Payment reminder · {BookingNo}" placeholderTextColor={b.textFaint} style={input} /></>) : null}
            <Text style={lbl}>Message *</Text>
            <TextInput value={body} onChangeText={setBody} maxLength={1000} multiline style={[input, { minHeight: 110, textAlignVertical: "top" }]} />
            <Text style={[lbl, { textAlign: "right" }]}>{fill(body).length}/1000</Text>
            {/\{\w+\}/.test(`${title}${body}`) ? (
              <View style={{ padding: 12, borderRadius: 12, borderWidth: 1, borderColor: b.border, gap: 4 }}>
                <Text style={lbl}>The customer reads</Text>
                {needsTitle && title ? <Text style={{ fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>{fill(title)}</Text> : null}
                <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: b.textPrimary }}>{fill(body)}</Text>
              </View>
            ) : null}
          </View>
          <View style={[card, { padding: 14, gap: 10 }]}>
            <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15, color: b.textPrimary }}>2. Where to send it</Text>
            {(d.channels ?? []).map((ch: string) => {
              const why = reach(ch), on = channels.includes(ch) && !why;
              return (
                <Tap key={ch} disabled={!!why} onPress={() => setChannels((c) => (c.includes(ch) ? c.filter((x) => x !== ch) : [...c, ch]))} style={box(on, !!why)}>
                  <Text style={{ fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>{on ? "✓ " : ""}{ch === "Bell" ? "Staff Bell & Push" : ch === "Email" ? "E-mail" : ch}</Text>
                  <Text style={lbl}>{why || (ch === "Email" ? d.contact?.email : ch === "App" ? "Customer's phone, if signed in" : d.contact?.mobile)}</Text>
                </Tap>
              );
            })}
            {d.recent?.length && !d.recent.every((r: any) => r.Today) ? <Text style={lbl}>Last reminded: {recentText(d.recent[0])}</Text> : null}
          </View>
          <View style={{ opacity: canSend ? 1 : 0.5 }} pointerEvents={canSend ? "auto" : "none"}><ActionKey label={busy ? "Sending…" : "Send Reminder"} onPress={() => { void go(); }} /></View>
        </>
      ) : null}
    </ScrollView>
  );
}

/** One record of Parking Master: the web's "360° Rate & Allotments" (a rate) or "Booking & Price" (a slot) — its facts,
 * the server's inspector, and Edit / Activate-Deactivate (PATCH :id/status) / Delete. */
function ParkingRecordScreen({ kind, start }: { kind: "rate" | "slot"; start: Row }) {
  const nav = useNavigation<Nav>();
  const qc = useQueryClient();
  const b = useBrand();
  const { canDoAction, canAccessPage } = useAuth();
  const api = kind === "rate" ? "/api/parking-master" : "/api/parking-slot-master";
  const regKey = kind === "rate" ? "setup-parking-rates" : "setup-parking-slots";
  const reg = registerByKey(regKey);
  const listQ = useQuery({ queryKey: ["crm", regKey, ""], queryFn: () => crmGet<Row[]>(api) });
  const r: Row = (Array.isArray(listQ.data) ? listQ.data : []).find((x) => Number(x.Id) === Number(start.Id)) ?? start;
  const id = Number(r.Id);
  const insQ = useQuery({ queryKey: ["crm-parking-inspector", kind, id], staleTime: 0, queryFn: () => crmGet<any>(`${api}/${id}/inspector`) });
  const d = insQ.data;
  const pages = reg?.editForm?.pages ?? [];
  const can = { edit: pages.some((pg) => canDoAction(pg, "edit")), del: pages.some((pg) => canDoAction(pg, "delete")) };
  const [editing, setEditing] = useState(false);
  const [askStatus, setAskStatus] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = !!r.IsActive;
  const lock = kind === "slot" ? parkingSlotLock(r) : null;
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["crm"] }); void qc.invalidateQueries({ queryKey: ["crm-parking-inspector", kind, id] }); };
  const name = kind === "rate" ? `${r.ParkingType} parking rate` : `Slot ${r.SlotNo}`;
  const toggle = async () => {
    setBusy(true);
    try {
      const res = await crmSend<{ message?: string }>(`${api}/${id}/status`, "PATCH", { isActive: !active });
      toast.success(res?.message || `${name} ${active ? "deactivated" : "activated"}`);
      refresh(); setAskStatus(false);
    } catch (e) { toast.error(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  const openBooking = (bookingId: unknown, no: unknown) => (bookingId && canAccessPage("crm-bookings") ? () => nav.navigate("CrmBooking", { bookingId: Number(bookingId), title: String(no ?? "") }) : undefined);
  const allot = (a: Row) => <LinkRow key={a.Id} title={String(a.BookingNo || (a.ApplicationId ? `Application #${a.ApplicationId}` : "—"))}
    sub={joinDot(a.ApplicantName, a.SlotNo && `Slot ${a.SlotNo}`, a.BookingStatus, !a.IsActive && "Ended", a.TotalAmount != null && money(a.TotalAmount))} onPress={openBooking(a.BookingId, a.BookingNo)} />;
  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 96, gap: 12 }}>
      {kind === "rate" ? (
        <Section title={String(r.ParkingType)} right={<Pill label={active ? "Active" : "Inactive"} tone={active ? "green" : undefined} />}>
          <Kv label="Project" value={String(r.ProjectName ?? "—")} />
          <Kv label="Block / Scope" value={parkingScope(r)} />
          <Kv label="Base Charge" value={money(r.Charge)} />
          <Kv label="GST %" value={`${r.GstRate != null ? Number(r.GstRate) : 18}%`} />
          <Kv label="Total (Incl. GST)" value={money(parkingTotal(r.Charge, r.GstRate))} strong />
          <Kv label="Slots" value={String(Number(r.ActiveSlotCount) || 0)} />
          <Kv label="Allotments" value={`${Number(r.ActiveAllotmentCount) || 0} active · ${Number(r.TotalAllotmentCount) || 0} total`} />
        </Section>
      ) : (
        <Section title={`Slot ${r.SlotNo}`} right={<Pill label={parkingSlotStatus(r)} tone={parkingSlotStatus(r) === "Available" ? "green" : parkingSlotStatus(r) === "Blocked" ? undefined : "amber"} />}>
          <Kv label="Project" value={String(r.ProjectName ?? "—")} />
          <Kv label="Block" value={r.BlockName ? String(r.BlockName) : "No block"} tone={r.BlockName ? undefined : "#ef4444"} />
          <Kv label="Type" value={String(r.ParkingType ?? "—")} />
          <Kv label="Price" value={r.ApplicableRateId != null && r.ApplicableCharge != null ? `${money(parkingTotal(r.ApplicableCharge, r.ApplicableGstRate))} (${money(r.ApplicableCharge)} + ${Number(r.ApplicableGstRate ?? 18)}%)` : "Not set"} strong />
          {r.AllottedTotalAmount != null ? <Kv label="Allotted at" value={money(r.AllottedTotalAmount)} /> : null}
          {lock ? <ActionBanner tone="amber" title={lock} sub={joinDot(r.LockApplicantName, r.LockHoldUntil && `Held until ${fmtDate(r.LockHoldUntil)}`)}
            cta={r.LockBookingId && canAccessPage("crm-bookings") ? "Open booking" : undefined} onPress={openBooking(r.LockBookingId, r.LockBookingNo)} /> : null}
        </Section>
      )}
      {insQ.isLoading ? <ActivityIndicator color={colors.mutedForeground} /> : insQ.isError ? <ErrorText error={insQ.error} /> : d ? (
        kind === "rate" ? (
          <>
            <Section title="Rate Cascade">
              {d.projectFallback ? <Kv label="Project-wide rate" value={`${money(parkingTotal(d.projectFallback.Charge, d.projectFallback.GstRate))}${d.projectFallback.IsActive ? "" : " · Inactive"}`} /> : <Muted>No project-wide rate.</Muted>}
              {(d.blockOverrides ?? []).map((o: Row) => <Kv key={o.Id} label={`Block ${o.BlockName ?? `#${o.BlockId}`}`} value={`${money(parkingTotal(o.Charge, o.GstRate))}${o.IsActive ? "" : " · Inactive"}`} />)}
            </Section>
            <Section title={`Matching Slots · ${(d.slots ?? []).length}`}>
              {!(d.slots ?? []).length ? <Muted>No slots match this rate.</Muted> : (d.slots as Row[]).slice(0, 40).map((s) => (
                <LinkRow key={s.Id} title={`Slot ${s.SlotNo}`} sub={joinDot(s.BlockName, s.IsAllotted ? "Allotted" : s.IsActive ? "Available" : "Blocked")} />
              ))}
              {(d.slots ?? []).length > 40 ? <Muted>{`+${d.slots.length - 40} more slots`}</Muted> : null}
            </Section>
            <Section title="Allotments">
              {!(d.allotments ?? []).length ? <Muted>Not allotted to any booking yet.</Muted> : (d.allotments as Row[]).map(allot)}
            </Section>
          </>
        ) : (
          <>
            <Section title="Applicable Rate">
              {d.applicableRate ? (
                <>
                  <Kv label="Scope" value={d.applicableRate.IsBlockOverride ? "Block override" : "Project-wide"} />
                  <Kv label="Charge" value={money(d.applicableRate.Charge)} />
                  <Kv label="GST %" value={`${Number(d.applicableRate.GstRate)}%`} />
                  <Kv label="Total" value={money(parkingTotal(d.applicableRate.Charge, d.applicableRate.GstRate))} strong />
                </>
              ) : <ActionBanner tone="amber" title="No parking rate covers this slot" sub="Add a rate for its type in Parking Master." />}
            </Section>
            <Section title="Booking History">
              {!(d.allotments ?? []).length ? <Muted>Never allotted.</Muted> : (d.allotments as Row[]).map(allot)}
            </Section>
          </>
        )
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        {can.edit && reg?.editForm ? <ActionKey half label={kind === "rate" ? "Edit Rate" : "Edit Slot"} onPress={() => setEditing(true)} /> : null}
        {can.edit && !(kind === "slot" && lock) ? <ActionKey half outline label={active ? (kind === "slot" ? "Block" : "Deactivate") : kind === "slot" ? "Unblock" : "Activate"} onPress={() => setAskStatus(true)} /> : null}
      </View>
      {reg?.editForm ? <EditSheet form={reg.editForm} row={editing ? r : null} canDelete={can.del} onClose={() => setEditing(false)}
        onSaved={() => { refresh(); setEditing(false); }} /> : null}
      <ConfirmSheet visible={askStatus} tone={active ? "danger" : "primary"} loading={busy} title={active ? `Deactivate ${name}` : `Activate ${name}`}
        message={`${active ? "Deactivate" : "Activate"} ${name}${kind === "rate" ? ` (${money(parkingTotal(r.Charge, r.GstRate))}) for ${r.ProjectName} (${parkingScope(r)})` : ` in ${r.ProjectName}`}?`}
        confirmLabel={active ? "Deactivate" : "Activate"} onConfirm={toggle} onClose={() => setAskStatus(false)} />
    </ScrollView>
  );
}
export function ParkingRateScreen() { return <ParkingRecordScreen kind="rate" start={useRoute<RouteProp<MainStackParamList, "CrmParkingRate">>().params.rate} />; }
export function ParkingSlotScreen() { return <ParkingRecordScreen kind="slot" start={useRoute<RouteProp<MainStackParamList, "CrmParkingSlot">>().params.slot} />; }

/** The web's Commission Tiers preview (brokerMaster/BrokerageTiersTab.tsx): the ladder, a deal value's tier and commission. */
export function TierCalculatorScreen() {
  const b = useBrand();
  const card = useCardStyle();
  const q = useQuery({ queryKey: ["crm", "setup-brokerage-tiers", ""], queryFn: () => crmGet<Row[]>("/api/crm/brokerage-rate-tiers") });
  const tiers = Array.isArray(q.data) ? q.data : [];
  const [deal, setDeal] = useState("7500000");
  const val = Number(deal);
  const res = Number.isFinite(val) && val > 0 ? tierFor(tiers, val) : null;
  const cov = tierCoverage(tiers);
  const lbl = { fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary } as const;
  return (
    <ScrollView contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", padding: 16, gap: 14, paddingBottom: 40 }}>
      <View style={[card, { padding: 14, gap: 10 }]}>
        <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 15.5, color: b.textPrimary }}>Automatic Deal-Value Commission Ladder</Text>
        {q.isLoading ? <ActivityIndicator color={b.accent} /> : q.error ? <ErrorText error={q.error} /> : !cov.active.length
          ? <Text style={lbl}>{`No active tiers — every deal takes ${TIER_FALLBACK_RATE}%.`}</Text>
          : cov.active.map((t) => (
            <Kv key={t.id} label={`${money(t.min)} ${t.max === Infinity ? "and above" : `to under ${money(t.max)}`}`}
              value={`${Number(t.raw.RatePercent)}%`} tone={cov.overlaps.has(t.id) ? "#ef4444" : undefined} />
          ))}
        <Kv label="No tier covers" value={`${TIER_FALLBACK_RATE}%`} />
      </View>
      <View style={[card, { padding: 14, gap: 10 }]}>
        <Text style={lbl}>Preview deal value (₹):</Text>
        <TextInput value={deal} onChangeText={(t) => setDeal(t.replace(/[^0-9.]/g, ""))} keyboardType="decimal-pad" placeholder="e.g. 7500000" placeholderTextColor={b.textFaint}
          style={{ borderWidth: 1, borderColor: b.border, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: b.textPrimary, fontFamily: fonts.body.medium }} />
        {res ? (
          <>
            <Kv label={res.tier ? "Matched tier rate:" : "Default fallback rate:"} value={`${res.rate}%`} />
            <Kv label="→ Commission:" value={money(Math.round(res.commission))} strong />
          </>
        ) : null}
      </View>
    </ScrollView>
  );
}
