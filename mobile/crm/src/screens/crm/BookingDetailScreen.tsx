// One booking on the phone, in four tabs under the buyer's name and their Call / WhatsApp keys: Overview (the money, the
// journey and its next step, the approval while it waits, buyer and unit), Payments (the schedule with its actions, the
// statement, waivers, reminders), Papers (receipts, invoices, documents) and After-sales (legal, loan, tickets, changes).
// The open tab's main key stays at the bottom. Each part comes from the route the web page uses and shows only to
// staff with that page's right.
import { useState } from "react";
import { ActivityIndicator, RefreshControl, Text, TextInput, View } from "react-native";
import { KeyboardScrollView as ScrollView } from "@/components/KeyboardAvoid";
import { RemarksField, TextField } from "@/components/form/Form";
import { DateField } from "@/components/form/DateField";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as DocumentPicker from "expo-document-picker";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { useRoute, type RouteProp } from "@react-navigation/native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { ArrowLeftRight, BellRing, Download, Car, Check, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, Ellipsis, FileText, Handshake, KeyRound, Landmark, Lock, PhoneCall, RefreshCw, Scale, ScrollText, Smartphone, Ticket, Upload, UserCheck, Wallet, XCircle } from "lucide-react-native";
import { CommonHeader } from "@/navigation/TopHeader";
import { useAuth } from "@/auth/AuthContext";
import { crmGet, crmSend, getBooking, getBookingLifecycle, getBookingPayments, type Row } from "@/api/crmApi";
import { toast } from "@/components/Toast";
import { shareCsv, type CsvColumn } from "@/utils/documents";
import { formatCompactINR } from "@/utils/formatCurrency";
import { getTicketsForBooking } from "@/api/serviceTicketApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { OptionPickerModal } from "@/components/OptionPicker";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { AccentAvatar, ActionBanner, ActionKey, Bar, BottomSheet, ContactKeys, Empty, ErrorText, Figure, FlatSections, Kv, LinkRow, MONEY_TONE, MoneyHero, RoundKey, Section, Tabs, Tap, panDisplay, fmtDate, isMoneyAmount, joinDot, money, Pill, webGlassStyle, words } from "./ui";
import { useCrmOpen } from "./CrmRegisterScreen";
import { CLOSED_BOOKING, checklistStep } from "./crmRegisters";
import { ConfirmSheet } from "@/components/ConfirmSheet";
import { ApplyOnAccountPrompt, BookingRemindersSection, ChangeUnitDialog, GenerateInvoiceDialog, Chips, NotePrompt, PropertySection, StatementSection, UnitChangeHistorySection, ResaleDealDialog, SendReminderSheet, milestoneMissing, nextOpenMilestone } from "./CrmForms";

// A booking that no longer takes money here (the web's "closed" plan).
// Where a payment's money is now, in the web's words (payments/config.tsx TRAIL_STAGE).
const TRAIL_STAGE: Record<string, string> = { recorded: "Awaiting booking approval", finance: "Pending with Finance", held: "On account", settled: "Adjusted",
  split: "Part adjusted", unitChange: "Moved to new booking", adjustment: "System entry", returned: "Rejected by Finance", bounced: "Bounced" };
const CLOSED = ["Cancelled", "UnitChanged", "Rejected"];
const kb = (n: unknown) => { const b = Number(n) || 0; return b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : b ? `${Math.max(1, Math.round(b / 1024))} KB` : ""; };


const APPROVAL_PATH = ["Review", "MarketingHeadApproval", "DirectorApproval"] as const;
/** The After-sales tab's groups, and which of its rows (by key) go in each. */
const AFTER_GROUPS: [string, string[]][] = [
  ["Legal", ["welcome", "legal", "noc", "sale-deed", "mutation", "possession"]],
  ["Customer", ["bank", "loan", "brokerage", "tickets", "home"]],
  ["Changes", ["plan", "charges", "unit", "resale", "ownership", "cancel"]],
];

export default function BookingDetailScreen() {
  const { params } = useRoute<RouteProp<MainStackParamList, "CrmBooking">>();
  const br = useBrand();
  const insets = useSafeAreaInsets();
  const id = params.bookingId;
  // "money": the web's Payment Milestones record — the money at a glance, the account, the plan and its waivers only.
  const moneyOnly = params.focus === "money";
  const { canAccessPage, canDoAction } = useAuth();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const open = useCrmOpen();
  const seesBooking = canAccessPage("crm-bookings");
  const seesMoney = canAccessPage("crm-payments");
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState("overview");
  const [statement, setStatement] = useState(false);
  const [allSteps, setAllSteps] = useState(false);
  // The milestone whose quieter actions (undo demand, waive) are being picked from.
  const [moreFor, setMoreFor] = useState<Row | null>(null);
  const [openCheck, setOpenCheck] = useState<string | null>(null);
  const [paperMore, setPaperMore] = useState<{ title: string; options: { key: string; label: string }[]; onSelect: (k: string) => void } | null>(null);

  const bookingQ = useQuery({ queryKey: ["crm-booking", id], queryFn: () => getBooking(id), enabled: seesBooking });
  const lifeQ = useQuery({ queryKey: ["crm-booking-life", id], queryFn: () => getBookingLifecycle(id), enabled: seesBooking });
  const payQ = useQuery({ queryKey: ["crm-booking-pay", id], queryFn: () => getBookingPayments(id), enabled: seesMoney });
  // The booking's papers and tickets, each behind the right its route checks.
  const seesReceipts = canAccessPage("crm-money-receipts") || seesMoney;
  const seesInvoices = seesBooking || canAccessPage("crm-invoices");
  const seesTickets = canAccessPage("crm-service-tickets");
  const receiptsQ = useQuery({ queryKey: ["crm-booking-receipts", id], queryFn: () => crmGet<Row[]>(`/api/crm/money-receipts?bookingId=${id}`), enabled: seesReceipts });
  const invoicesQ = useQuery({ queryKey: ["crm-booking-invoices", id], queryFn: () => crmGet<Row[]>(`/api/crm/bookings/${id}/invoices`), enabled: seesInvoices });
  const docsQ = useQuery({ queryKey: ["crm-booking-docs", id], queryFn: () => crmGet<Row[]>(`/api/crm/bookings/${id}/attachments`), enabled: seesBooking });
  const ticketsQ = useQuery({ queryKey: ["crm-booking-tickets", id], queryFn: () => getTicketsForBooking(id), enabled: seesTickets });

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([seesBooking && bookingQ.refetch(), seesBooking && lifeQ.refetch(), seesMoney && payQ.refetch(),
      seesReceipts && receiptsQ.refetch(), seesInvoices && invoicesQ.refetch(), seesBooking && docsQ.refetch(), seesTickets && ticketsQ.refetch(),
      seesLegalMil && legalMilQ.refetch()]);
    setRefreshing(false);
  };

  const b = bookingQ.data?.booking;
  const pb = payQ.data?.booking;
  const head = { ...(pb ?? {}), ...(b ?? {}) };
  const customer = bookingQ.data?.customer;
  const milestones = payQ.data?.milestones ?? bookingQ.data?.milestones ?? [];
  const sum = payQ.data?.summary ?? bookingQ.data?.paymentSummary;
  const moneyInfo = payQ.data?.money;
  const overdue = Number(payQ.data?.summary?.overdue) || 0;
  const loading = (seesBooking && bookingQ.isLoading) || (seesMoney && payQ.isLoading);
  const error = (bookingQ.error || payQ.error) as Error | null;
  const status = head.Status || head.BookingStatus;
  const live = !CLOSED.includes(status);
  const price = Number(head.GrandTotal ?? sum?.totalDue) || 0;
  const title = head.BookingNo || params.title || "Booking";
  const canPay = live && canDoAction("crm-payments", "edit");
  // Milestone actions, as the web's booking page (CrmBookingDetail.tsx) and Payment Milestones page offer them.
  const qc = useQueryClient();
  const [busyMs, setBusyMs] = useState<number | null>(null);
  // The web's Payment Milestones check: milestone 1 must equal the booking amount; Resync schedule puts it right.
  const planRows: Row[] = payQ.data?.milestones ?? [];
  const bookingAmount = Number(payQ.data?.booking?.BookingAmount) || 0;
  const milestone1 = planRows.find((m) => Number(m.MilestoneNo) === 1 && !m.ParkingAllotmentId && !m.ExtraChargeId);
  const needsResync = live && !!payQ.data && bookingAmount > 0 && (!milestone1 || Math.abs(Number(milestone1.AmountDue) - bookingAmount) >= 1);
  const [resyncing, setResyncing] = useState(false);
  const resync = async () => {
    if (resyncing) return;
    setResyncing(true);
    try {
      const d = await crmSend<Row>(`/api/crm/bookings/${id}/resync-schedule`, "POST");
      toast.success(d?.changed ? "Payment schedule resynced to the booking amount" : "Already up to date");
      ["crm-booking", "crm-booking-pay", "crm"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    } catch (e) { toast.error((e as Error).message); }
    finally { setResyncing(false); }
  };
  const [reversing, setReversing] = useState<Row | null>(null);
  const [reverseText, setReverseText] = useState("");
  const [reverseBusy, setReverseBusy] = useState(false);
  const [waiveFor, setWaiveFor] = useState<Row | null>(null);
  const canEditReceipts = live && canDoAction("crm-money-receipts", "edit");
  const [bounceFor, setBounceFor] = useState<Row | null>(null);
  const [busyRc, setBusyRc] = useState<number | null>(null);
  const receiptAction = async (r: Row, path: "bounce" | "resubmit", body: object | undefined, done: string) => {
    setBusyRc(r.Id);
    try {
      await crmSend(`/api/crm/money-receipts/${r.Id}/${path}`, "PUT", body);
      toast.success(done); setBounceFor(null);
      ["crm-booking-receipts", "crm"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusyRc(null); }
  };
  // Booking approval, as the web's booking page runs it (CrmBookingDetail.tsx): the Data Review checklist and
  // "Verify & Send for Approval" for whoever Approval Setup names as data verifier, then Approve / Send back for
  // whoever may act at the current stage (stageState.CanActOnStage, decided on the server).
  const stageState = bookingQ.data?.stageState;
  const stage: string = b?.WorkflowStage || stageState?.WorkflowStage || "Review";
  const canEditBooking = live && canDoAction("crm-bookings", "edit");
  const inApproval = status === "Pending";
  const verifierQ = useQuery({ queryKey: ["approval-can-act", "crm-booking-verification", ""], enabled: canEditBooking && inApproval && stage === "Review",
    queryFn: () => crmGet<{ canAct: boolean }>(`/api/approval-workflows/can-act?module=crm-booking-verification`) });
  const canVerify = canEditBooking && !!verifierQ.data?.canAct;
  const checklistQ = useQuery({ queryKey: ["crm-booking-checklist", id], enabled: seesBooking && inApproval && stage === "Review",
    queryFn: () => crmGet<{ items: Row[]; allChecked: boolean }>(`/api/crm/bookings/${id}/checklist`) });
  const canActOnStage = inApproval && !!stageState?.CanActOnStage;
  const [busyStage, setBusyStage] = useState<string | null>(null);
  const [flagItem, setFlagItem] = useState<Row | null>(null);
  const [sendBack, setSendBack] = useState(false);
  const sendBackChoices: string[] = Array.isArray(stageState?.SendBackTo) ? stageState.SendBackTo : [];
  const [sendBackTo, setSendBackTo] = useState<string | null>(null);
  const refreshBooking = () => ["crm-booking", "crm-booking-life", "crm-booking-checklist", "crm-booking-receipts", "crm-booking-invoices", "crm", "crm-dashboard", "approvals"]
    .forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const stageAction = async (key: string, fn: () => Promise<any>, done: (r: any) => string) => {
    setBusyStage(key);
    try {
      const r = await fn(); toast.success(done(r)); setFlagItem(null); setSendBack(false);
      if (r?.mrWarning) toast.error(`Money Receipt could not be auto-created. (${r.mrWarning})`);
    } catch (e) { toast.error((e as Error).message); }
    finally { refreshBooking(); setBusyStage(null); }
  };
  const checkItem = (it: Row, action: "check" | "uncheck" | "flag" | "resubmit", remarks?: string) =>
    stageAction(it.ItemKey, () => crmSend(`/api/crm/bookings/${id}/checklist/${it.ItemKey}/${action}`, "PUT", action === "check" || action === "flag" ? { remarks } : undefined),
      () => `${it.ItemLabel}: ${action === "check" ? "verified" : action === "uncheck" ? "unticked" : "sent for recheck"}`);
  // Civilier Home access, as the web booking page's Civilier Home tab: set up (once Confirmed), deactivate /
  // reactivate, reset the password back to the first one (crmBookings.js portal routes, crm-portal admin reset).
  const portalQ = useQuery({ queryKey: ["crm-booking-portal", id], enabled: seesBooking,
    queryFn: () => crmGet<Row>(`/api/crm/bookings/${id}/portal-status`) });
  const portal = portalQ.data;
  const [busyPortal, setBusyPortal] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const portalAction = async (fn: () => Promise<any>, done: (r: any) => string) => {
    setBusyPortal(true);
    try { const r = await fn(); toast.success(done(r)); setConfirmReset(false); }
    catch (e) { toast.error((e as Error).message); }
    finally { qc.invalidateQueries({ queryKey: ["crm-booking-portal", id] }); setBusyPortal(false); }
  };
  // Booking attachments, as the web booking page's Attachments tab: upload (POST /:id/attachments, field "files"),
  // no delete here (the server erases the row; deleting stays on the web).
  const [uploading, setUploading] = useState(false);
  const uploadDocs = async () => {
    const pick = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (pick.canceled || !pick.assets?.length) return;
    setUploading(true);
    try {
      const fd = new FormData();
      for (const a of pick.assets) {
        if (a.file) fd.append("files", a.file);
        else fd.append("files", { uri: a.uri, name: a.name, type: a.mimeType || "application/octet-stream" } as any);
      }
      const res = await fetchWithAuth(`/api/crm/bookings/${id}/attachments`, { method: "POST", body: fd });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.error || "Upload failed");
      toast.success("File(s) uploaded");
      qc.invalidateQueries({ queryKey: ["crm-booking-docs", id] });
    } catch (e) { toast.error((e as Error).message); }
    finally { setUploading(false); }
  };
  // Change unit: the web booking page's menu item (staff who may edit bookings, not for a plot sale).
  const [changeUnit, setChangeUnit] = useState(false);
  // Send a reminder to the customer: the web Bookings row menu's item (same rights as the server's send route).
  const canSendReminder = live && (canDoAction("crm-bookings", "edit") || canDoAction("crm-payments", "edit") || canDoAction("crm-reminder-setup", "edit"));
  const [sendReminder, setSendReminder] = useState(false);
  // Resale / buy-back: open a case on this booking (crm-resales create right).
  const canResale = live && canDoAction("crm-resales", "create");
  const [resaleDialog, setResaleDialog] = useState(false);
  // Ownership change: transfer ownership after registered deed (crm-ownership-changes create right).
  const canOwnership = canDoAction("crm-ownership-changes", "create");
  // Cancellation: raise a cancellation request on this booking (crm-cancellations create right).
  const canCancelBooking = live && canDoAction("crm-cancellations", "create");
  const [cancelDialog, setCancelDialog] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [cancelPct, setCancelPct] = useState("");
  const [busyCancel, setBusyCancel] = useState(false);
  const submitCancel = async () => {
    if (!cancelReason.trim()) return toast.error("Enter the reason for cancellation");
    const pct = cancelPct.trim() ? parseFloat(cancelPct) : undefined;
    if (pct !== undefined && (isNaN(pct) || pct < 0 || pct > 100)) return toast.error("Cancellation charge must be 0 – 100%");
    setBusyCancel(true);
    try {
      await crmSend("/api/crm/cancellations", "POST", { BookingId: id, Reason: cancelReason.trim(), ...(pct !== undefined ? { DeductionPercent: pct } : {}) });
      toast.success("Cancellation request raised");
      setCancelDialog(false); setCancelReason(""); setCancelPct("");
      ["crm-booking", "crm"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusyCancel(false); }
  };
  // Home loan, as the web's Loan Tracking page keeps it (crm-loan-details; PUT /bookings/:id/loan).
  const seesLoan = canAccessPage("crm-loan-details");
  const loanQ = useQuery({ queryKey: ["crm-loan-summary"], enabled: seesLoan, staleTime: 60_000,
    queryFn: () => crmGet<Row[]>("/api/crm/loan-summary") });
  const loan = (loanQ.data ?? []).find((x) => Number(x.BookingId) === id) ?? null;
  const [loanForm, setLoanForm] = useState<Record<string, string> | null>(null);
  const openLoan = () => setLoanForm({
    BankName: loan?.BankName ?? "", BranchName: loan?.BranchName ?? "", LoanAmount: loan?.LoanAmount != null ? String(loan.LoanAmount) : "",
    SanctionStatus: loan?.SanctionStatus || "NotApplied", SanctionDate: loan?.SanctionDate ? String(loan.SanctionDate).slice(0, 10) : "",
    LoanAccountNo: loan?.LoanAccountNo ?? "", RmName: loan?.RmName ?? "", RmContact: loan?.RmContact ?? "", Notes: loan?.Notes ?? "" });
  const saveLoan = async () => {
    if (!loanForm) return;
    if (["Sanctioned", "Disbursed"].includes(loanForm.SanctionStatus) && !(Number(loanForm.LoanAmount) > 0)) return toast.error("Enter the sanctioned amount");
    if (["Applied", "Sanctioned", "Disbursed"].includes(loanForm.SanctionStatus) && !loanForm.BankName.trim()) return toast.error("Enter the bank");
    try { await crmSend(`/api/crm/bookings/${id}/loan`, "PUT", loanForm); toast.success("Loan details saved"); setLoanForm(null); qc.invalidateQueries({ queryKey: ["crm-loan-summary"] }); }
    catch (e) { toast.error((e as Error).message); }
  };
  // Invoices: generate (the web's Generate invoice dialog) and void with a reason — the right the server checks.
  const canInvoice = live && (canDoAction("crm-bookings", "edit") || canDoAction("crm-invoices", "edit"));
  const [genInvoice, setGenInvoice] = useState(false);
  const [voidFor, setVoidFor] = useState<Row | null>(null);
  const [applyTo, setApplyTo] = useState<Row | null>(null);
  const refreshMoney = () => ["crm-booking-oa", "crm-booking", "crm-booking-pay", "crm-booking-life", "crm", "crm-dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  // On-account deposits still holding money, and the web's rule for settling from them (CrmPaymentMilestones.tsx): the
  // booking funded in full, and only the next outstanding milestone — its demand is raised, then the money applied.
  const oaQ = useQuery({ queryKey: ["crm-booking-oa", id], queryFn: () => crmGet<{ payments: Row[]; availableBalance: number }>(`/api/crm/payments/booking/${id}/on-account`), enabled: seesMoney });
  const unitChangeQ = useQuery({ queryKey: ["crm-booking-unit-change", id], enabled: seesBooking,
    queryFn: () => crmGet<Row | null>(`/api/crm/bookings/${id}/unit-change`) });
  const seesLegalMil = canAccessPage("crm-legal-milestones");
  const legalMilQ = useQuery({ queryKey: ["crm-booking-legal-mil", id], enabled: seesLegalMil,
    queryFn: () => crmGet<Row | null>(`/api/crm/legal-milestones/booking/${id}`) });
  const deposits = (oaQ.data?.payments ?? []).filter((d) => Number(d.AvailableBalance) > 0.005);
  const settleNext = (() => {
    const ms = payQ.data?.milestones ?? [];
    const required = ms.length > 0 ? Number(payQ.data?.summary?.totalDue || 0) : Number(pb?.GrandTotal ?? pb?.TotalValue ?? 0);
    const onHand = Number(payQ.data?.summary?.totalPaid || 0) + Number(oaQ.data?.availableBalance || 0);
    if (required > 0 && onHand + 0.005 < required) return null;
    const next = [...ms].sort((a, b) => Number(a.MilestoneNo) - Number(b.MilestoneNo)).find((m) => m.Status !== "Paid" && m.Status !== "Waived");
    if (!next || Number(next.AmountDue) - Number(next.AmountPaid || 0) <= 0 || !deposits.length) return null;
    return next;
  })();
  // The web's Raise payment demand and Undo demand dialogs.
  const [raiseFor, setRaiseFor] = useState<Row | null>(null);
  const [undoFor, setUndoFor] = useState<Row | null>(null);
  const msAction = async (m: Row, fn: () => Promise<any>, done: (r: any) => string) => {
    setBusyMs(m.Id);
    try { const r = await fn(); toast.success(done(r)); refreshMoney(); setWaiveFor(null); setApplyTo(null); setRaiseFor(null); setUndoFor(null); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusyMs(null); }
  };
  const canDeposit = live && canDoAction("crm-payments", "create");
  const canCall = live && canDoAction("crm-welcome-calls", "create");
  const canTicket = live && canDoAction("crm-service-tickets", "create");
  const nextOpenId = nextOpenMilestone(milestones)?.Id;
  // The milestone showing its keys: the one tapped, else the next one due (-1 = none open).
  const [openMs, setOpenMs] = useState<number | null>(null);
  const leadId = nextOpenId ?? settleNext?.Id;
  const shownMs = openMs ?? leadId;
  const waiverAsked = (m: Row) => (payQ.data?.waivers ?? []).some((w: Row) => w.Status === "Pending" && Number(w.MilestoneId) === Number(m.Id));
  const receipts = receiptsQ.data ?? [];
  const invoices = invoicesQ.data ?? [];
  const docs = docsQ.data ?? [];
  const tickets = ticketsQ.data ?? [];


  // The Data Review items, and the facts each one asks the verifier to check (from the booking, buyer and papers on file).
  const checkItems = checklistQ.data?.items ?? [];
  // The web's "Correct in application": the application opened at the step holding what was flagged
  // (a parking-only booking's own wizard has 5 steps).
  const firstFlagStep = checklistStep(checkItems.find((x) => x.CheckStatus === "NeedsRecheck")?.ItemKey);
  const correctApp = b?.ApplicationId && canDoAction("crm-applications", "edit") ? (stepNum: number) => (b.IsParkingOnly
    ? nav.navigate("CrmParkingSale", { applicationId: Number(b.ApplicationId), step: stepNum === 7 ? 5 : stepNum === 6 ? 4 : stepNum === 5 ? 3 : stepNum === 4 ? 2 : 1 })
    : nav.navigate("CrmApplicationForm", { applicationId: Number(b.ApplicationId), step: stepNum })) : null;
  const checkedN = checkItems.filter((x) => x.CheckStatus === "Checked").length;
  const coApps: Row[] = bookingQ.data?.coApplicants ?? [];
  const reviewFacts = (key: string): [string, string | null][] => {
    const c = customer;
    switch (key) {
      case "ApplicantKyc": return [["Name", c?.CustomerName ?? head.ApplicantName ?? null], ["Mobile", c?.Mobile ?? null], ["Email", c?.Email ?? null], ["PAN", c?.PanNo ?? null],
        ["Address", joinDot(c?.Address, c?.City, c?.State, c?.Pincode) || null], ["Co-applicants", coApps.length ? coApps.map((x) => x.Name).join(", ") : "None"]];
      case "ProjectUnitRate": return [["Project", head.ProjectName ?? null], ["Unit", joinDot([b?.BlockName, b?.UnitNo].filter(Boolean).join(" / "), b?.FloorName, b?.UnitType) || null],
        ["Area", b?.AreaSqFt ? `${b.AreaSqFt} sq ft` : null], ["Rate", b?.RatePerSqFt ? `${money(b.RatePerSqFt)}/sq ft${b.ListRatePerSqFt && Number(b.ListRatePerSqFt) !== Number(b.RatePerSqFt) ? ` (list ${money(b.ListRatePerSqFt)})` : ""}` : null],
        ["Unit value", money(b?.TotalValue)], ["Price (incl. GST)", money(price)]];
      case "PaymentPlanAmounts": return [["Plan", b?.PaymentPlanName ?? (b?.IsPlotSale ? "Booking, then balance" : null)], ["Booking amount", money(b?.BookingAmount)], ["Milestones", String(milestones.length)]];
      case "BankDepositMode": return [["Payment mode", b?.PaymentMode ?? null], ["Bank/KYC on file", b?.BankDetailsComplete ? "Complete" : null]];
      case "SourceAssignment": return [["Salesperson", b?.AssigneeName ?? null], ["Came from", b?.LeadId ? "A converted lead" : "Direct"]];
      case "Documents": return [["Papers on file", docs.length ? `${docs.length}: ${docs.map((d) => d.Label || d.DocumentType || d.FileName).slice(0, 4).join(", ")}${docs.length > 4 ? "…" : ""}` : null]];
      default: return [];
    }
  };
  // ── The page's parts ──
  const steps = lifeQ.data?.steps ?? [];
  const nextStep = steps.find((s) => s.status === "active") ?? null;
  const doneCount = steps.filter((s) => s.status === "done").length;
  const nextKeys = [
    nextStep?.key === "welcome_call" && canCall && { label: "Log welcome call", go: () => nav.navigate("CrmWelcomeCall", { bookingId: id, title }) },
    nextStep?.key === "welcome_call" && canAccessPage("crm-welcome-calls") && { label: "Checklist", go: () => nav.navigate("CrmWelcomeChecklist", { bookingId: id, title }) },
    nextStep?.key === "handover" && ["crm-pre-possession", "crm-possession-notice", "crm-handover"].some((pg) => canAccessPage(pg)) && { label: "Possession & Handover", go: () => nav.navigate("CrmPossession", { bookingId: id, title }) },
    nextStep?.key === "agreement" && (bookingQ.data?.agreement ? canAccessPage("crm-agreements") : canDoAction("crm-agreements", "create")) && { label: bookingQ.data?.agreement ? "Open agreement" : "Draft agreement", go: () => nav.navigate("CrmAgreement", { bookingId: id, title }) },
    nextStep?.key === "noc" && canAccessPage("crm-noc") && { label: "NOC", go: () => nav.navigate("CrmNoc", { bookingId: id, title: `NOC — ${title}` }) },
    ["sales_deed", "registry"].includes(nextStep?.key ?? "") && canAccessPage("crm-sales-deed") && { label: "Sale Deed", go: () => nav.navigate("CrmSaleDeed", { bookingId: id, title: `Sale Deed — ${title}` }) },
    nextStep?.key === "mutation" && canAccessPage("crm-mutation") && { label: "Mutation", go: () => nav.navigate("CrmMutation", { bookingId: id, title: `Mutation — ${title}` }) },
  ].filter((k): k is { label: string; go: () => void } => !!k);
  const demanded = milestones.filter((m) => m.DemandStatus && m.DemandStatus !== "Pending").reduce((t, m) => t + (Number(m.AmountDue) || 0), 0);
  const paidCount = milestones.filter((m) => m.Status === "Paid").length;
  // The schedule shows what is done, the next one due and two after it; the rest fold into "+ n more" until asked for.
  const [allMs, setAllMs] = useState(false);
  const [allTrail, setAllTrail] = useState(false);
  const [addMs, setAddMs] = useState(false);
  const [addMsForm, setAddMsForm] = useState({ MilestoneName: "", DueDate: "", AmountDue: "", ResponsibleDepartment: "", RequiredDocuments: "" });
  const [busyAddMs, setBusyAddMs] = useState(false);
  const submitAddMs = async () => {
    const amt = Number(addMsForm.AmountDue);
    if (!addMsForm.MilestoneName.trim()) return toast.error("Enter the milestone name");
    if (!isMoneyAmount(amt) || amt <= 0) return toast.error("Enter an Amount Due greater than zero, using up to two decimal places");
    setBusyAddMs(true);
    try {
      await crmSend(`/api/crm/payments/booking/${id}`, "POST", {
        MilestoneName: addMsForm.MilestoneName.trim(),
        DueDate: addMsForm.DueDate || null,
        AmountDue: amt,
        ResponsibleDepartment: addMsForm.ResponsibleDepartment.trim() || null,
        RequiredDocuments: addMsForm.RequiredDocuments.trim() || null,
      });
      toast.success("Milestone added");
      setAddMs(false);
      setAddMsForm({ MilestoneName: "", DueDate: "", AmountDue: "", ResponsibleDepartment: "", RequiredDocuments: "" });
      refreshMoney();
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusyAddMs(false); }
  };
  const nextIdx = Math.max(0, milestones.findIndex((m) => m.Id === leadId));
  const shownList = allMs ? milestones : milestones.filter((m, i) => i <= nextIdx + 2 || shownMs === m.Id);
  const hiddenCount = milestones.length - shownList.length;
  const hiddenTotal = milestones.filter((m) => !shownList.includes(m)).reduce((t, m) => t + (Number(m.AmountDue) || 0), 0);
  const [afterOpen, setAfterOpen] = useState<string | null>(null);
  const call = bookingQ.data?.welcomeCalls?.[0];
  const openTickets = tickets.filter((t) => !["Closed", "Resolved"].includes(t.Status)).length;
  const afterRows: { key: string; label: string; icon: typeof Ticket; badge?: string; tone?: string; go?: () => void; body?: React.ReactNode }[] = [
    bookingQ.data && { key: "welcome", label: "Welcome call and agreement", icon: PhoneCall, badge: call ? words(call.Outcome) : "Not done", tone: call?.Outcome === "Welcomed" ? br.success : undefined,
      body: <>
              {bookingQ.data.welcomeCalls?.[0] ? (
                <Kv label="Welcome call" value={joinDot(bookingQ.data.welcomeCalls[0].Outcome, fmtDate(bookingQ.data.welcomeCalls[0].CallDate))} />
              ) : <Kv label="Welcome call" value="Not done yet" />}
              {canAccessPage("crm-welcome-calls") ? (
                <LinkRow icon={CheckCircle2} title="Welcome checklist" sub="Verify each fact confirmed on the call, then submit"
                  onPress={() => nav.navigate("CrmWelcomeChecklist", { bookingId: id, title })} />
              ) : null}
              {bookingQ.data.agreement ? (
                <>
                  <Kv label="Agreement" value={joinDot(bookingQ.data.agreement.AgreementNo, bookingQ.data.agreement.Status)} />
                  <Kv label="Agreement date" value={fmtDate(bookingQ.data.agreement.AgreementDate)} />
                  {canAccessPage("crm-agreements") ? (
                    <View style={{ flexDirection: "row", marginTop: 8 }}>
                      <ActionKey outline label="Open agreement" onPress={() => nav.navigate("CrmAgreement", { bookingId: id, title })} />
                    </View>
                  ) : null}
                </>
              ) : (
                <>
                  <Kv label="Agreement" value="Not drafted yet" />
                  {canDoAction("crm-agreements", "create") ? (
                    <View style={{ flexDirection: "row", marginTop: 8 }}>
                      <ActionKey label="Draft agreement" onPress={() => nav.navigate("CrmAgreement", { bookingId: id, title })} />
                    </View>
                  ) : null}
                </>
              )}
      </> },
    (seesLegalMil || bookingQ.data?.agreement) && (() => {
      const lm = legalMilQ.data;
      const agr = bookingQ.data?.agreement;
      // Colour and label for the dot next to a legal step status
      const dotColor = (st: string | null | undefined) => {
        if (!st) return br.border;
        const s = st.toLowerCase();
        if (["executed","completed","issued","received","registered","confirmed","approved","done"].some((x) => s.includes(x))) return br.success;
        if (["rejected","cancelled"].some((x) => s.includes(x))) return br.danger;
        return br.warning;
      };
      type LStep = { key: string; label: string; status: string | null | undefined; note?: string | null; show: boolean };
      const steps: LStep[] = lm ? [
        { key: "agreement",  label: "Agreement",        status: lm.AgreementStatus,    note: lm.AgreementNo,  show: true },
        { key: "afs-qp",     label: "AFS Query Payment",status: lm.AfsQPStatus,        note: lm.AfsQPNo,      show: !!lm.AfsQPId },
        { key: "afs-reg",    label: "AFS Registration", status: lm.AfsRegistryStatus,  note: lm.AfsRegNo,     show: !!(lm.AfsRegistryId || lm.AfsQPId) },
        { key: "noc",        label: `NOC (${lm.NocResolvedType || "Organisation"})`, status: lm.BankNocStatus || lm.OrgNocStatus, note: lm.BankNocNo || lm.OrgNocNo, show: true },
        { key: "occc",       label: "OC / CC",          status: lm.OcCcReceived ? "Received" : null,           note: null,           show: true },
        { key: "possession", label: "Possession",       status: lm.HandoverStatus || lm.PossessionNoticeStatus || lm.PrePossessionStatus, note: null, show: true },
        { key: "sale-deed",  label: "Sale Deed",        status: lm.SalesDeedId ? (lm.RegistryStatus || "In Progress") : null, note: lm.DeedNo, show: true },
        { key: "registry",   label: "Registry",         status: lm.RegistryStatus,     note: lm.RegNo,        show: !!(lm.SalesDeedId || lm.QueryPaymentId) },
        { key: "mutation",   label: "Mutation",         status: lm.MutationStatus,     note: lm.MutationNo,   show: lm.RegistryStatus === "Completed" || !!lm.MutationId },
      ].filter((s) => s.show) : agr ? [
        { key: "agreement",  label: "Agreement",        status: agr.Status,            note: agr.AgreementNo, show: true },
      ] : [];
      // Badge = furthest meaningful step
      const badge = (() => {
        if (!lm && !agr) return null;
        if (lm?.MutationStatus) return lm.MutationStatus === "Completed" ? "Mutation Done" : "Mutation";
        if (lm?.RegistryStatus === "Completed") return "Deed Registered";
        if (lm?.SalesDeedId) return "Sale Deed";
        if (lm?.HandoverStatus) return words(lm.HandoverStatus);
        if (lm?.BankNocStatus || lm?.OrgNocStatus) return "NOC";
        const agrStatus = lm?.AgreementStatus || agr?.Status;
        if (agrStatus) return agrStatus === "Executed" || agrStatus === "Registered" ? "Agreement Executed" : words(agrStatus);
        return "Not started";
      })();
      const badgeTone = (() => {
        const s = badge?.toLowerCase() ?? "";
        if (["registered","done","executed","received"].some((x) => s.includes(x))) return br.success;
        if (!badge || badge === "Not started") return undefined;
        return br.warning;
      })();
      return steps.length ? {
        key: "legal",
        label: "Legal journey",
        icon: Scale,
        badge,
        tone: badgeTone,
        body: (
          <View style={{ paddingTop: 4 }}>
            {steps.map((s, i) => {
              const c = dotColor(s.status);
              const done = c === br.success;
              return (
                <View key={s.key} style={{ flexDirection: "row", gap: 10 }}>
                  <View style={{ alignItems: "center", width: 16 }}>
                    <View style={{ width: 10, height: 10, borderRadius: 5, marginTop: 4, backgroundColor: s.status ? c : "transparent", borderWidth: s.status ? 0 : 1.5, borderColor: br.textFaint }} />
                    {i < steps.length - 1 ? <View style={{ width: 1.5, flex: 1, minHeight: 14, backgroundColor: done ? br.success : br.border, marginVertical: 2 }} /> : null}
                  </View>
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingBottom: i < steps.length - 1 ? 11 : 2 }}>
                    <Text style={{ flex: 1, fontSize: 13.5, fontFamily: fonts.body.medium, color: br.textPrimary }}>{s.label}</Text>
                    <Text numberOfLines={1} style={{ maxWidth: 145, fontSize: 12.5, fontFamily: fonts.body.regular, color: s.status ? c : br.textSecondary, textAlign: "right" }}>
                      {s.status ? joinDot(words(s.status), s.note) : "—"}
                    </Text>
                  </View>
                </View>
              );
            })}
          </View>
        ),
      } : null;
    })(),
    canAccessPage("crm-noc") && { key: "noc", label: "NOC", icon: FileText,
      go: () => nav.navigate("CrmNoc", { bookingId: id, title: `NOC — ${title}` }) },
    canAccessPage("crm-sales-deed") && { key: "sale-deed", label: "Sale Deed", icon: Scale,
      go: () => nav.navigate("CrmSaleDeed", { bookingId: id, title: `Sale Deed — ${title}` }) },
    canAccessPage("crm-mutation") && { key: "mutation", label: "Mutation", icon: FileText,
      go: () => nav.navigate("CrmMutation", { bookingId: id, title: `Mutation — ${title}` }) },
    seesLoan && loanQ.data && { key: "loan", label: "Home loan", icon: Landmark, badge: !loan?.SanctionStatus || loan.SanctionStatus === "NotApplied" ? "Not applied" : loan.SanctionStatus,
      tone: loan?.SanctionStatus === "Sanctioned" || loan?.SanctionStatus === "Disbursed" ? br.success : loan?.SanctionStatus === "Applied" ? br.warning : undefined,
      body: <>
              <Kv label="Status" value={!loan?.SanctionStatus || loan.SanctionStatus === "NotApplied" ? "Not applied" : loan.SanctionStatus} />
              {loan?.BankName ? <Kv label="Bank" value={joinDot(loan.BankName, loan.BranchName)} /> : null}
              {Number(loan?.LoanAmount) > 0 ? <Kv label="Loan amount" value={money(loan?.LoanAmount)} /> : null}
              {loan?.SanctionDate ? <Kv label="Sanction date" value={fmtDate(loan.SanctionDate)} /> : null}
              {Number(loan?.DisbursedAmount) > 0 ? <Kv label="Disbursed (home-loan receipts)" value={money(loan?.DisbursedAmount)} /> : null}
              {live && canDoAction("crm-loan-details", "edit") ? (
                <View style={{ flexDirection: "row", marginTop: 8 }}><ActionKey outline label={loan?.LoanId != null ? "Edit loan" : "Record loan"} onPress={openLoan} /></View>
              ) : null}
      </> },
    seesBooking && b && { key: "plan", label: b.IsPlotSale || b.IsParkingOnly ? "Payment Schedule" : "Payment Plan", icon: ScrollText,
      badge: (b.IsPlotSale ? "Booking, then balance" : b.PaymentPlanName || (b.IsParkingOnly ? "Parking schedule" : "Default schedule")) as string,
      body: <BookingPlanPart booking={b} canEdit={canEditBooking && status !== "Approved"} /> },
    seesBooking && b?.ApplicationId && { key: "bank", label: "Bank Details", icon: Landmark,
      body: <BookingBankPart applicationId={Number(b.ApplicationId)} bookingId={id} approved={status === "Approved"} canEdit={canEditBooking} /> },
    seesBooking && { key: "charges", label: "Parking & Extra Charges", icon: Car,
      go: () => nav.navigate("CrmBookingCharges", { bookingId: id, title }) },
    canAccessPage("crm-brokerage") && b?.BrokerName && {
      key: "brokerage", label: "Brokerage", icon: Handshake,
      badge: b.BrokerName as string,
      body: <>
              <Kv label="Broker" value={b.BrokerName as string} />
              {Number(b.BrokerageTotal) > 0 ? <Kv label="Total commission" value={money(b.BrokerageTotal)} /> : null}
              {Number(b.BrokeragePaid) > 0 ? <Kv label="Paid" value={money(b.BrokeragePaid)} /> : null}
              {Number(b.BrokerageTotal) > 0 && Number(b.BrokerageTotal) > Number(b.BrokeragePaid) ? (
                <Kv label="Balance" value={money(Number(b.BrokerageTotal) - Number(b.BrokeragePaid))} />
              ) : null}
              <View style={{ flexDirection: "row", marginTop: 8 }}>
                <ActionKey outline label="View brokerage" onPress={() => nav.navigate("CrmRegister", { register: "brokerage" })} />
              </View>
      </> },
    ["crm-pre-possession", "crm-possession-notice", "crm-handover"].some((pg) => canAccessPage(pg)) && status === "Approved" &&
      { key: "possession", label: "Possession and handover", icon: KeyRound, go: () => nav.navigate("CrmPossession", { bookingId: id, title }) },
    seesTickets && { key: "tickets", label: "Service tickets", icon: Ticket, badge: `${openTickets} open`, tone: openTickets ? br.warning : undefined,
      body: <>
              {tickets.length === 0 ? <Empty text="No service tickets." /> : tickets.map((t) => (
                <LinkRow key={t.Id} title={t.Subject || t.TicketNo} sub={joinDot(t.TicketNo, t.Category, fmtDate(t.CreatedAt), t.AssigneeName)}
                  right={<Pill label={t.Status} />} onPress={() => open({ to: "ticket", ticketId: t.Id })} />
              ))}
              {canTicket ? <View style={{ flexDirection: "row", marginTop: 8 }}><ActionKey outline label="Raise ticket" onPress={() => nav.navigate("CrmTicketNew", { bookingId: id, title })} /></View> : null}
      </> },
    portal && { key: "home", label: "Civilier Home", icon: Smartphone, badge: portal.hasPortal ? (portal.isActive ? "Active" : "Deactivated") : "Not set up",
      tone: portal.hasPortal && portal.isActive ? br.success : undefined,
      body: <>
              {portal.hasPortal ? (
                <>
                  <Kv label="Access" value={portal.isActive ? "Access Active" : "Access Deactivated"} />
                  <Kv label="Login Mobile" value={portal.loginMobile || "No 10-digit mobile on file"} />
                  {portal.email ? <Kv label="Email" value={portal.email} /> : null}
                  <Kv label="Password Status" value={portal.mustChangePassword ? "First password" : "Own password"} />
                  <Kv label="Last Signed In" value={portal.lastLoginAt ? new Date(portal.lastLoginAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "Never"} />
                  {portal.customerName ? <Kv label="Account Holder" value={portal.customerName} /> : null}
                  {portal.portalCreatedAt ? <Kv label="Provisioned" value={new Date(portal.portalCreatedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} /> : null}
                  <Text style={{ fontSize: 12.5, lineHeight: 18, fontFamily: fonts.body.regular, color: br.textSecondary, marginTop: 8 }}>
                    {portal.firstPassword
                      ? `Signs in with ${portal.loginMobile} and password ${portal.firstPassword} (${portal.passwordRule}).`
                      : `Signs in with ${portal.loginMobile || "their mobile number"} and the password they set. Reset password sends it back to the first one (${portal.passwordRule}).`}
                  </Text>
                  {canEditBooking ? (
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
                      <ActionKey half outline tone={portal.isActive ? br.danger : undefined}
                        label={busyPortal && !confirmReset ? "Updating\u2026" : portal.isActive ? "Deactivate Access" : "Reactivate Access"}
                        onPress={() => portalAction(() => crmSend(`/api/crm/bookings/${id}/portal/${portal.isActive ? "deactivate" : "reactivate"}`, "PUT"),
                          () => (portal.isActive ? "Portal access deactivated" : "Portal access reactivated"))} />
                      {portal.isActive ? (
                        <ActionKey half outline tone={confirmReset ? br.danger : undefined}
                          label={confirmReset ? (busyPortal ? "Resetting\u2026" : "Confirm reset") : "Reset password"}
                          onPress={() => confirmReset
                            ? portalAction(() => crmSend("/api/crm-portal/admin/reset-password", "POST", { customerId: portal.customerId }), (r) => r?.message || "Password reset")
                            : setConfirmReset(true)} />
                      ) : null}
                    </View>
                  ) : null}
                </>
              ) : (
                <>
                  <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: br.textPrimary, marginBottom: 3 }}>No Civilier Home Account Yet</Text>
                  <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: br.textSecondary }}>
                    {portal.workflowStage !== "Confirmed"
                      ? "Civilier Home access is set up automatically once this booking reaches Confirmed status."
                      : "This booking is Confirmed but has no Civilier Home account yet. Set it up below."}
                  </Text>
                  {canEditBooking && portal.workflowStage === "Confirmed" ? (
                    <View style={{ flexDirection: "row", marginTop: 10 }}>
                      <ActionKey label={busyPortal ? "Setting up\u2026" : "Set up Civilier Home"}
                        onPress={() => portalAction(() => crmSend(`/api/crm/bookings/${id}/provision-portal`, "POST"), () => "Civilier Home access created")} />
                    </View>
                  ) : null}
                </>
              )}
      </> },
    canEditBooking && b && !b.IsPlotSale && { key: "unit", label: "Change unit", icon: ArrowLeftRight, go: () => setChangeUnit(true) },
    canResale && { key: "resale", label: "Resale / Buy-back", icon: RefreshCw, go: () => setResaleDialog(true) },
    canOwnership && { key: "ownership", label: "Ownership change", icon: UserCheck, go: () => nav.navigate("CrmOwnershipChange", { bookingId: id }) },
    canCancelBooking && { key: "cancel", label: "Cancel booking", icon: XCircle, tone: br.danger, go: () => setCancelDialog(true) },
  ].filter(Boolean) as never;
  if (!seesBooking && !seesMoney) {
    return <View style={{ flex: 1, padding: 16 }}><Empty text="You don't have a right on Bookings or Payment Milestones." /></View>;
  }

  // ── What the page is made of ──
  const closed = CLOSED_BOOKING.includes(status);
  const name = customer?.CustomerName || head.ApplicantName || title;
  const unit = [head.BlockName, head.UnitNo].filter(Boolean).join(" / ");
  const cleared = Number(sum?.totalPaid) || 0;
  const held = Number(moneyInfo?.held) || 0;
  const withFinance = (Number(moneyInfo?.inVerification) || 0) + (Number(moneyInfo?.recorded) || 0);
  const due = closed ? 0 : Number(moneyInfo?.toCollect ?? sum?.balance) || 0;
  // Full figures while they fit side by side, short ones once there are four of them or a crore.
  const excess = Number(moneyInfo?.excess) || 0;
  const oaFree = Number(oaQ.data?.availableBalance) || 0;
  const heldUnsettled = Math.max(0, held - oaFree);
  const tight = withFinance > 0 || excess > 0 || price >= 1e7;
  const fig = (n: number) => (tight ? `₹${formatCompactINR(n, 2)}` : money(n));
  const hero = (
    <MoneyHero label="Sale value (incl. GST)" value={money(price)} note={status === "Approved" ? "Approved & Booked" : status && words(status)} parts={sum ? [
      { label: "Cleared", value: fig(cleared), share: cleared, tone: MONEY_TONE.received, note: "Applied to milestones" },
      ...(moneyInfo ? [{ label: "On account", value: held > 0 ? fig(held) : "—", share: held, tone: MONEY_TONE.held,
        note: held > 0 ? [heldUnsettled > 0 ? `${money(heldUnsettled)} received, not yet settled` : null, oaFree > 0 ? `${money(oaFree)} deposit, unapplied` : null].filter(Boolean).join(" · ") : "Nothing held" }] : []),
      ...(withFinance > 0 ? [{ label: "With Finance", value: fig(withFinance), share: withFinance, tone: br.warning }] : []),
      ...(closed ? [] : [{ label: "Due", value: due > 0 ? fig(due) : "Fully collected", share: due, tone: MONEY_TONE.left, note: due > 0 ? "Not yet received" : "Nothing due" }]),
      ...(excess > 0 ? [{ label: "Excess paid", value: fig(excess), share: 0, tone: br.danger, note: "Paid over the price — refund or adjust" }] : []),
    ] : []} />
  );
  const account = moneyInfo && sum ? (
    <Section title="Account">
              <Kv label="Sale value (incl. GST)" value={money(price)} />
              <Kv label="Demanded so far" value={money(demanded)} />
              <Kv label="Received and cleared" value={money(sum.totalPaid)} />
              <Kv label="With Finance for approval" value={Number(moneyInfo.inVerification) > 0 ? `${money(moneyInfo.inVerification)} (${moneyInfo.inVerificationCount})` : money(0)} tone={Number(moneyInfo.inVerification) > 0 ? br.warning : undefined} />
              <Kv label="On account, unapplied" value={money(pb?.OnAccountAvailable)} />
              {Number(payQ.data?.summary?.waivedDue) > 0 ? <Kv label={`Waived (${payQ.data?.summary?.waivedCount})`} value={money(payQ.data?.summary?.waivedDue)} /> : null}
              {Number(moneyInfo.excess) > 0 ? <Kv label="Paid over the price" value={money(moneyInfo.excess)} tone={br.warning} /> : null}
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", borderTopWidth: 1, borderTopColor: br.border, marginTop: 6, paddingTop: 10 }}>
                <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: br.textPrimary }}>Balance receivable</Text>
                <Text style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: br.textPrimary, fontVariant: ["tabular-nums"] }}>{money(due)}</Text>
              </View>
    </Section>
  ) : null;
  const line = { borderBottomWidth: 1, borderBottomColor: br.border } as const;
  const small = { fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: br.textSecondary } as const;
  const ink = { fontSize: 14.5, lineHeight: 20, fontFamily: fonts.body.medium, color: br.textPrimary } as const;
  const fact = (label: string, value: string) => (
    <View key={label} style={{ ...line, flexDirection: "row", justifyContent: "space-between", gap: 16, paddingVertical: 12 }}>
      <Text style={{ ...small, fontSize: 14 }}>{label}</Text>
      <Text style={{ ...ink, flexShrink: 1, fontSize: 14, textAlign: "right", fontVariant: ["tabular-nums"] }}>{value || "—"}</Text>
    </View>
  );
  const quick = [
    canDeposit && { label: "On account", icon: Wallet, go: () => nav.navigate("CrmPayment", { bookingId: id, title }) },
    canInvoice && { label: "Invoice", icon: FileText, go: () => setGenInvoice(true) },
    canSendReminder && { label: "Send reminder", icon: BellRing, go: () => setSendReminder(true) },
    seesBooking && { label: "Statement", icon: ScrollText, go: () => setStatement(true) },
  ].filter((k): k is { label: string; icon: typeof Ticket; go: () => void } => !!k);
  // A milestone's quieter actions, on the web's conditions (payments/parts.tsx renderActions).
  const moreOf = (m: Row) => [
    m.DemandStatus === "Demanded" && m.MoneyStage !== "Verified" && !(Number(m.AmountPaid) > 0) && { key: "undo", label: "Undo demand" },
    milestoneMissing(m) > 0 && !waiverAsked(m) && { key: "waive", label: "Request waiver" },
    canPay && milestoneMissing(m) <= 0 && m.MoneyStage !== "Verified" && Number(m.AmountDue) > 0 && { key: "pay", label: "Record additional payment" },
  ].filter((k): k is { key: string; label: string } => !!k);
  const onMore = (key: string) => {
    const m = moreFor;
    setMoreFor(null);
    if (!m) return;
    if (key === "waive") setWaiveFor(m);
    else if (key === "pay") nav.navigate("CrmPayment", { bookingId: id, milestoneId: m.Id, title });
    else setUndoFor(m);
  };

  // ── The web booking page's Booking tab: Area & rate (or the plots / the parking), and the Price Breakdown ──
  const sqft = (v: unknown) => `${Number(v).toLocaleString("en-IN")} sqft`;
  const cap = { fontSize: 11.5, fontFamily: fonts.heading.semibold, letterSpacing: 0.4, textTransform: "uppercase", color: br.textSecondary } as const;
  const card = { borderRadius: 16, padding: 13, backgroundColor: br.surfaceCard, borderWidth: 1, borderColor: br.border, gap: 3 } as const;
  const plotLines: Row[] = ((bookingQ.data as { plots?: Row[] } | undefined)?.plots ?? []).filter((p) => p.Status === "Active");
  const areaRate = b ? (
    <View style={{ marginTop: 14, gap: 8 }}>
      <Text style={cap}>{b.IsPlotSale ? "Plots" : b.IsParkingOnly ? "Parking allocation" : "Area & rate"}</Text>
      {b.IsParkingOnly ? (
        <View style={card}>
          <Text style={ink}>{b.UnitNo || "Parking-only booking"}</Text>
          <Text style={small}>This booking sells standalone parking slot(s) directly through the standard Booking approval and payment schedule workflow. Inspect slot pricing in Price Breakdown below or open the Parking & Extra Charges tab.</Text>
        </View>
      ) : b.IsPlotSale ? (
        <View style={{ ...card, gap: 0, paddingVertical: 4 }}>
          {plotLines.map((pl) => (
            <View key={pl.PlotId} style={{ ...line, flexDirection: "row", justifyContent: "space-between", gap: 10, paddingVertical: 9 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text style={ink}>{pl.PlotName}{pl.IsCornerPlot ? "  · Corner" : ""}</Text>
                <Text style={small}>{joinDot(`Facing ${pl.FacingName || pl.Facing || "—"}`, `Size (ft) ${pl.PlotWidthFt && pl.PlotDepthFt ? `${Number(pl.PlotWidthFt)} × ${Number(pl.PlotDepthFt)}` : "—"}`)}</Text>
              </View>
              <View style={{ alignItems: "flex-end", gap: 1 }}>
                <Text style={{ ...ink, fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums"] }}>{money(pl.AllocatedValue)}</Text>
                <Text style={small}>{pl.AreaSqFt != null ? sqft(pl.AreaSqFt) : "—"}</Text>
              </View>
            </View>
          ))}
          {plotLines.length > 1 ? (
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 10, paddingVertical: 9 }}>
              <Text style={{ ...ink, fontFamily: fonts.heading.semibold }}>{`${plotLines.length} plots, sold together`}</Text>
              <Text style={{ ...ink, fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums"] }}>{`${sqft(plotLines.reduce((t, pl) => t + Number(pl.AreaSqFt || 0), 0))} · ${money(plotLines.reduce((t, pl) => t + Number(pl.AllocatedValue || 0), 0))}`}</Text>
            </View>
          ) : null}
        </View>
      ) : (
        <>
          {/* The areas as one set; those not recorded are dimmed. */}
          <View style={{ flexDirection: "row", flexWrap: "wrap", borderRadius: 14, borderWidth: 1, borderColor: br.border, overflow: "hidden" }}>
            {([["Carpet", b.CarpetAreaSqFt], ["Built-up", b.BuiltUpAreaSqFt], ["Saleable", b.AreaSqFt], ["Super Built-up", b.SuperBuiltUpAreaSqFt], ["Open Terrace", b.OpenTerraceAreaSqFt]] as [string, unknown][]).map(([lbl, v]) => (
              <View key={lbl} style={{ width: "33.333%", paddingHorizontal: 10, paddingVertical: 9, backgroundColor: v != null ? br.surfaceCard : br.surfaceGlass, borderRightWidth: 1, borderBottomWidth: 1, borderColor: br.border }}>
                <Text numberOfLines={1} style={{ fontSize: 11, fontFamily: fonts.body.regular, color: br.textSecondary }}>{lbl}</Text>
                <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 13.5, fontFamily: v != null ? fonts.heading.semibold : fonts.body.regular, color: v != null ? br.textPrimary : br.textSecondary, fontVariant: ["tabular-nums"] }}>{v != null ? sqft(v) : "—"}</Text>
              </View>
            ))}
          </View>
          {/* The rate, and how it makes the unit value the price breakdown starts from. */}
          <View style={card}>
            <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: br.textSecondary }}>Inclusive Rate</Text>
            <Text style={{ fontSize: 20, fontFamily: fonts.heading.semibold, letterSpacing: -0.4, color: br.textPrimary, fontVariant: ["tabular-nums"] }}>{b.RatePerSqFt != null ? `${money(b.RatePerSqFt)}/sqft` : "—"}</Text>
            {b.ListRatePerSqFt != null ? (
              <Text style={small}>{`List Rate ${money(b.ListRatePerSqFt)}/sqft`}{b.DiscountPercent != null && Number(b.DiscountPercent) !== 0
                ? `  ·  ${Number(b.DiscountPercent) > 0 ? `${Number(b.DiscountPercent)}% below list` : `${Math.abs(Number(b.DiscountPercent))}% above list`}` : ""}</Text>
            ) : null}
            {b.RatePerSqFt != null && b.AreaSqFt != null ? (
              <Text style={{ ...small, fontVariant: ["tabular-nums"] }}>{`× ${sqft(b.AreaSqFt)} = `}<Text style={{ fontFamily: fonts.heading.semibold, color: br.textPrimary }}>{money(b.TotalValue ?? Math.round(Number(b.AreaSqFt) * Number(b.RatePerSqFt)))}</Text></Text>
            ) : null}
          </View>
        </>
      )}
      {!b.IsPlotSale && !b.IsParkingOnly && b.TotalValue != null && b.TotalDiffersFromRate ? (
        <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: br.textPrimary }}>
          {`The total value (${money(b.TotalValue)}) was typed in and doesn't match rate × area${b.AreaSqFt && b.RatePerSqFt ? ` (${money(Math.round(Number(b.AreaSqFt) * Number(b.RatePerSqFt)))})` : ""}.`}
        </Text>
      ) : null}
    </View>
  ) : null;
  // One row per part of the price: its base, its GST and the two together (GST is fixed by the HSN Master).
  const priceBreakdown = b ? (() => {
    const n = (v: unknown) => Number(v || 0);
    const extraGst = n(b.ExtraWorkGstAmount);
    const ugr = b.UnitParkingGstRate != null ? `${b.UnitParkingGstRate}%` : null;
    type PRow = { label: string; base: number; gst: number | null; rate: string | null };
    const extra: PRow[] = n(b.ExtraChargesTotal) > 0 ? [{ label: "Extra Charges", base: n(b.ExtraChargesTotal) - extraGst, gst: extraGst, rate: extraGst > 0 ? "18%" : null }] : [];
    const rows: PRow[] = b.IsPlotSale
      ? [{ label: "Land value", base: n(b.TotalValue), gst: null, rate: null }, ...extra]
      : b.IsParkingOnly ? [{ label: "Parking", base: n(b.ParkingTotal) - n(b.ParkingGstAmount), gst: n(b.ParkingGstAmount), rate: ugr }, ...extra]
      : [{ label: "Unit", base: n(b.TotalValue), gst: n(b.UnitGstAmount), rate: ugr },
        ...(n(b.ParkingTotal) > 0 ? [{ label: "Parking", base: n(b.ParkingTotal) - n(b.ParkingGstAmount), gst: n(b.ParkingGstAmount), rate: ugr }] : []), ...extra];
    const baseTotal = rows.reduce((t, x) => t + x.base, 0);
    const gstTotal = b.IsPlotSale ? extraGst : n(b.TotalGstAmount);
    const exempt = b.IsPlotSale || (!b.HsnCode && (n(b.TotalValue) > 0 || (b.IsParkingOnly && n(b.ParkingTotal) > 0)));
    const cell = (t: string, w: number | undefined, strong?: boolean, dim?: boolean) => (
      <Text numberOfLines={1} adjustsFontSizeToFit style={{ ...(w ? { width: w } : { flex: 1 }), textAlign: w ? "right" : "left", fontSize: 12.5, fontFamily: strong ? fonts.heading.semibold : fonts.body.regular, color: dim ? br.textSecondary : br.textPrimary, fontVariant: ["tabular-nums"] }}>{t}</Text>
    );
    return (
      <Section title="Price Breakdown" right={!b.IsPlotSale && b.HsnCode ? <Text style={small}>{`HSN ${b.HsnCode} · ${ugr ?? "—"}`}</Text> : undefined}>
        {exempt ? (
          <View style={{ flexDirection: "row", gap: 6, padding: 10, borderRadius: 12, backgroundColor: br.surfaceGlass, marginBottom: 6 }}>
            <Check size={13} color={br.success} style={{ marginTop: 2 }} />
            <Text style={{ ...small, flex: 1, fontSize: 12.5 }}>{b.IsPlotSale ? "Land sale — GST is not applicable to the plot value" : "GST exempt under Schedule III: entire consideration received after the Occupancy or Completion Certificate"}</Text>
          </View>
        ) : null}
        <View style={{ flexDirection: "row", gap: 6, paddingVertical: 6 }}>
          {cell("ITEM", undefined, false, true)}{cell("BASE", 86, false, true)}{cell("GST", 78, false, true)}{cell("TOTAL", 90, false, true)}
        </View>
        {rows.map((x) => (
          <View key={x.label} style={{ borderTopWidth: 1, borderTopColor: br.border, flexDirection: "row", gap: 6, paddingVertical: 9 }}>
            {cell(x.label, undefined, true)}{cell(money(x.base), 86)}{cell(x.gst == null ? "—" : `${money(x.gst)}${x.rate ? ` (${x.rate})` : ""}`, 78, false, true)}{cell(money(x.base + (x.gst || 0)), 90, true)}
          </View>
        ))}
        <View style={{ borderTopWidth: 1, borderTopColor: br.border, paddingTop: 8, gap: 4 }}>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}><Text style={small}>Amount</Text><Text style={{ ...small, color: br.textPrimary }}>{money(baseTotal)}</Text></View>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}><Text style={small}>GST</Text><Text style={{ ...small, color: br.textPrimary }}>{money(gstTotal)}</Text></View>
        </View>
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "baseline", marginTop: 8, padding: 12, borderRadius: 12, backgroundColor: br.surfaceGlass }}>
          <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: br.textPrimary }}>Total Amount</Text>
          <Text style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: br.textPrimary, fontVariant: ["tabular-nums"] }}>{money(b.GrandTotal)}</Text>
        </View>
      </Section>
    );
  })() : null;
  // The unit change this booking is part of (the web's Booking tab card), with its links.
  const uc = unitChangeQ.data;
  const unitChangeCard = uc && b ? (
    <Section title={`Unit change ${uc.RequestNo || ""}`.trim()} right={uc.Status ? <Pill label={uc.Status} /> : undefined}>
      <Text style={{ ...ink, fontSize: 13.5 }}>{`${[uc.SourceProjectName, uc.SourceUnitName].filter(Boolean).join(" · ") || "Old unit"} → ${[uc.TargetProjectName, uc.TargetUnitName].filter(Boolean).join(" · ") || "New unit"}`}</Text>
      <Text style={{ ...small, marginTop: 4 }}>{Number(uc.SourceBookingId) === id
        ? (uc.TargetBookingNo ? `The sale moved to booking ${uc.TargetBookingNo}.`
          : uc.Status === "Draft" ? "Its application for the new unit is being filled in; submitting it sends the unit change for approval."
          : "A new booking opens on the new unit once this is approved.")
        : `Opened from booking ${uc.SourceBookingNo || ""} by this unit change.`}</Text>
      {Number(uc.TargetBookingId) === id && stage !== "Confirmed" ? (
        <Text style={{ ...small, color: br.textPrimary, fontFamily: fonts.body.medium, marginTop: 4 }}>{`This booking is at ${words(stage)}. Complete its normal booking review and Marketing Head and Director approvals; the unit-change approval did not approve this booking.`}</Text>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
        <ActionKey half outline label="Open Unit Change" onPress={() => nav.navigate("CrmUnitChange", { changeId: Number(uc.Id), title: uc.RequestNo })} />
        {uc.Status === "Draft" && uc.TargetApplicationId ? (
          <ActionKey half outline label="Continue in application" onPress={() => nav.navigate("CrmApplicationForm", { applicationId: Number(uc.TargetApplicationId) })} />
        ) : null}
      </View>
    </Section>
  ) : null;

  // ── The web's Booking Amount card (milestone 1), with the token's state while Finance has it ──
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const bkDue = Number(milestone1?.AmountDue || b?.BookingAmount || 0);
  const bkPaid = Number(milestone1?.AmountPaid || b?.BookingAmountPaid || 0);
  const bkCover = milestone1 && milestone1.Status !== "Waived" ? Math.min(oaFree, Math.max(0, r2(bkDue - bkPaid))) : 0;
  const bkLeft = milestone1?.Status === "Waived" ? 0 : Math.max(0, r2(bkDue - bkPaid - bkCover));
  const bkCovered = !!milestone1 && (milestone1.Status === "Waived" || (bkDue > 0 && bkLeft < 1));
  const token = Number(b?.TokenValue) || 0;
  const tokenNote = (() => {
    if (!(token > 0)) return null;
    const rc = receipts[0];
    const pmode = b?.PaymentMode || "—";
    if (rc?.Status === "Bounced") return { bad: true, title: `Token Payment Bounced — ${money(token)}`, body: `${rc.BouncedReason ? `Reason: ${rc.BouncedReason}. ` : ""}A new Money Receipt must be submitted.` };
    if (rc?.Status === "Pending" && rc?.RPStatus === "Pending") return { bad: false, title: `${money(rc.Amount || token)} held — awaiting Finance approval`,
      body: `Receipt ${rc.ReceiptNo} · ${pmode} · submitted to Finance (Account's Head / Admin). This amount will count as paid once approved.` };
    if (rc?.Status === "Pending" && !rc?.RPStatus) return { bad: false, title: `${money(rc.Amount || token)} on hold — Money Receipt pending Finance submission`,
      body: `Receipt ${rc.ReceiptNo} · ${pmode} · created but not yet sent to Finance for approval.` };
    if (!rc && !receiptsQ.isError) return { bad: false, title: `Token Received & On Hold — ${money(token)} via ${pmode}`,
      body: `Payment recorded but not yet processed. A Money Receipt is auto-generated when this booking is submitted for approval ("Verify & Send for Approval"). Finance approves it — only then does it count as paid.` };
    return null;
  })();
  const m1Late = !!milestone1?.DueDate && !closed && bkLeft > 0 && milestone1.Status !== "Paid" && milestone1.Status !== "Waived" && Number(milestone1.DaysLate) > 0;
  const bookingAmountCard = payQ.data && b ? (
    milestone1?.Status === "Paid" && bkLeft <= 0 ? (
      <View style={{ ...card, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 }}>
        <Text style={{ ...ink, fontFamily: fonts.heading.semibold }}>Booking Amount</Text>
        <Text style={{ ...ink, fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums"] }}>{money(bkDue)}</Text>
        <Pill label="Paid" />
        {milestone1.DueDate ? <Text style={small}>{`Due ${fmtDate(milestone1.DueDate)}`}</Text> : null}
      </View>
    ) : (
      <Section title="Booking Amount">
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
          {([["Total Due", bkDue > 0 ? money(bkDue) : "Not set", false], ["Paid on milestone", money(bkPaid), false], ["On-account cover", money(bkCover), false],
            ["Due Remaining", bkDue > 0 ? money(bkLeft) : "—", false],
            ...(milestone1?.DueDate ? [["Due Date", `${fmtDate(milestone1.DueDate)}${m1Late ? " ⚠" : ""}`, m1Late]] : []),
            ...(oaFree > 0 ? [["Balance (On Account)", money(oaFree), false]] : [])] as [string, string, boolean][]).map(([lbl, val, bad]) => (
            <View key={lbl} style={{ width: "48%", flexGrow: 1, borderRadius: 12, borderWidth: 1, borderColor: bad ? br.danger : br.border, backgroundColor: bad ? br.dangerSoft : br.surfaceCard, paddingHorizontal: 11, paddingVertical: 8, gap: 1 }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: br.textSecondary }}>{lbl}</Text>
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: bad ? br.danger : br.textPrimary, fontVariant: ["tabular-nums"] }}>{val}</Text>
            </View>
          ))}
        </View>
        {tokenNote ? (
          <View style={{ marginTop: 10, padding: 11, borderRadius: 12, borderWidth: 1, borderColor: tokenNote.bad ? br.danger : br.border, backgroundColor: tokenNote.bad ? br.dangerSoft : br.surfaceCard, gap: 3 }}>
            <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: tokenNote.bad ? br.danger : br.textPrimary }}>{tokenNote.title}</Text>
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: tokenNote.bad ? br.danger : br.textPrimary }}>{tokenNote.body}</Text>
          </View>
        ) : null}
        {!closed && token > 0 && bkDue > 0 && token !== bkDue ? (
          <Text style={{ ...small, fontSize: 12, marginTop: 8 }}>{token > bkDue
            ? `Token ${money(token)} is more than the Booking Amount ${money(bkDue)}: once Finance approves, ${money(bkDue)} settles the Booking Amount and ${money(token - bkDue)} stays on account for the next payments.`
            : `Token ${money(token)} is less than the Booking Amount ${money(bkDue)}: ${money(bkDue - token)} will still be due on it after Finance approves the token.`}</Text>
        ) : null}
        {bkDue <= 0 ? (
          <Text style={{ ...small, fontSize: 12, marginTop: 8 }}>{b.IsParkingOnly && b.PaymentPlanId == null
            ? "Booking Amount not set — edit it in the Parking Application (Step 5) or pick a Payment Plan."
            : "Booking Amount not set on the payment plan — open the Payment Plan Master and set a fixed Booking Amount."}</Text>
        ) : null}
        {!milestone1 && bkDue > 0 ? (
          <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: br.danger, marginTop: 8 }}>The Booking Amount milestone is missing. Open Payment Milestones and resync the schedule before submitting a payment.</Text>
        ) : null}
        {bkCovered ? <Text style={{ ...small, fontSize: 12, color: br.textPrimary, marginTop: 8 }}>{`Booking Amount covered${bkCover > 0 ? " by on-account money" : ""}.`}</Text> : null}
        {oaQ.isLoading ? <Text style={{ ...small, fontSize: 12, marginTop: 8 }}>Checking the current on-account balance…</Text> : null}
        {oaQ.isError ? <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: br.danger, marginTop: 8 }}>{`${(oaQ.error as Error)?.message || "Couldn't check the on-account balance."} Refresh the balance before submitting another Booking Amount payment.`}</Text> : null}
      </Section>
    )
  ) : null;
  // ── The web's On-Account Payments card: each deposit once, with its money receipt and its invoice ──
  const oaPayments: Row[] = oaQ.data?.payments ?? [];
  const onAccountCard = oaPayments.length ? (
    <Section title={`On-Account Payments (${oaPayments.length})`} right={
      <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        {settleNext && canPay ? <Tap onPress={() => setApplyTo(settleNext)} hitSlop={8} accessibilityRole="button"><Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: br.accent }}>Apply</Text></Tap> : null}
        <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: br.textPrimary, fontVariant: ["tabular-nums"] }}>{money(oaPayments.reduce((t, x) => t + Number(x.Amount || 0), 0))}</Text>
      </View>
    }>
      {oaPayments.map((d) => {
        const inv: Row | null = invoices.find((i) => i.OnAccountPaymentId === d.Id) ?? (d.InvoiceId ? { Id: d.InvoiceId, InvoiceNo: d.InvoiceNo } : null);
        const mr = d.SourceReceivedPaymentId != null ? receipts.find((x) => x.ReceivedPaymentId === d.SourceReceivedPaymentId) : null;
        const unapplied = Number(d.Amount || 0) - Number(d.AppliedAmount || 0);
        return (
          <View key={d.Id} style={{ ...line, paddingVertical: 11, gap: 6 }}>
            <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text numberOfLines={1} style={ink}>{d.ReceiptNo}</Text>
                <Text numberOfLines={1} style={small}>{joinDot(d.ReceivedDate ? fmtDate(d.ReceivedDate) : "—", d.PaymentMode || "—")}</Text>
              </View>
              <View style={{ alignItems: "flex-end", gap: 3 }}>
                <Text style={{ ...ink, fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums"] }}>{money(d.Amount)}</Text>
                <Pill label={d.Status || "Unapplied"} />
                {unapplied > 0 ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: br.textPrimary }}>{`${money(unapplied)} unapplied`}</Text> : null}
              </View>
            </View>
            {mr ? (
              <Tap onPress={() => nav.navigate("CrmMoneyReceipt", { receiptId: Number(mr.Id), title: mr.ReceiptNo || "Money Receipt" })} accessibilityRole="button">
                <Text style={small}>{joinDot(`Money Receipt ${mr.ReceiptNo}`, (mr.ChequeNo || mr.TransactionRef) && `${mr.PaymentMode === "Cheque" ? "Cheque No" : "Ref / UTR"} ${mr.ChequeNo || mr.TransactionRef}`)}</Text>
              </Tap>
            ) : null}
            {inv ? (
              <Tap onPress={() => nav.navigate("CrmInvoice", { invoiceId: Number(inv.Id), title: inv.InvoiceNo || "Invoice" })} accessibilityRole="button"
                style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Check size={13} color={br.success} /><Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: br.textPrimary }}>{`Invoiced${inv.InvoiceNo ? ` · ${inv.InvoiceNo}` : ""}`}</Text>
              </Tap>
            ) : invoicesQ.isError ? <Text style={small}>Invoice status unavailable</Text>
              : d.Status === "Applied" || d.Status === "PartiallyApplied" ? <Text style={small}>Applied to milestone (invoiced there)</Text>
              : (
                <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
                  <Pill label="Invoice Generation Pending" />
                  {canEditBooking ? (
                    <Tap onPress={() => nav.navigate("CrmRegister", { register: "invoices" })} accessibilityRole="link">
                      <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: br.accent }}>Generate from Invoices page</Text>
                    </Tap>
                  ) : null}
                </View>
              )}
          </View>
        );
      })}
    </Section>
  ) : null;
  // A milestone's invoice state and lock, as the web schedule marks them.
  const msMarks = (m: Row, isOpen: boolean) => {
    const covered = m.Status === "Pending" && Number(m.Missing) <= 0; // its money is already in
    const lockText = m.Status === "Paid" ? (m.DemandNo || "Locked") : covered && m.DemandStatus === "Demanded" ? "Locked" : null;
    const lockNote = m.Status === "Paid" ? "Paid, so it can't be changed" : lockText ? "The money for it is already in, so it can't be changed" : null;
    const invPending = m.DemandStatus === "Demanded" && m.Status !== "Paid" && !invoicesQ.isError
      && !invoices.some((inv) => (Number(inv.MilestoneId) === Number(m.Id) || inv.InvoiceType === "Final") && inv.Status !== "Void");
    if (!lockText && !invPending) return null;
    return (
      <View style={{ gap: 3, marginTop: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          {lockText ? <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}><Lock size={11} color={br.textSecondary} /><Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: br.textSecondary }}>{lockText}</Text></View> : null}
          {invPending ? <Pill label={customer?.InvoiceMode === "NonInvoice" ? "Final invoice only" : "Invoice Pending"} /> : null}
        </View>
        {isOpen && lockNote ? <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: br.textSecondary }}>{lockNote}</Text> : null}
      </View>
    );
  };
  // ── The web Payment Milestones record page's guides: what settles next, entries Finance rejected, excess and unit-change money ──
  const pmRequired = milestones.length ? Number(payQ.data?.summary?.totalDue || 0) : 0;
  const pmOnHand = Number(payQ.data?.summary?.totalPaid || 0) + oaFree;
  const notFullyPaid = pmRequired > 0 && pmOnHand + 0.005 < pmRequired;
  const fullOnHand = pmRequired > 0 && !notFullyPaid && oaFree > 0;
  const nextUpMs = nextOpenMilestone(milestones);
  const nextOutstanding = [...milestones].sort((a, c) => Number(a.MilestoneNo) - Number(c.MilestoneNo)).find((m) => m.Status !== "Paid" && m.Status !== "Waived");
  const returnedRows: Row[] = moneyInfo?.returned ?? [];
  const unitChangedBk = status === "UnitChanged";
  const waivedDue = Number(payQ.data?.summary?.waivedDue) || 0;
  const guideLine = (label: string, value: string, onPress?: () => void) => (
    <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: br.textSecondary }}>{`${label} `}
      <Text onPress={onPress} style={{ fontFamily: fonts.heading.semibold, color: onPress ? br.accent : br.textPrimary }}>{value}</Text>
    </Text>
  );
  const paymentGuides = payQ.data ? (
    <>
      {!unitChangedBk && !closed && milestones.length > 0 && (oaFree > 0 || !!nextUpMs) ? (
        <View style={{ ...card, gap: 5, marginBottom: 12 }}>
          {oaFree > 0 ? (notFullyPaid
            ? guideLine(`On-account held (${money(oaFree)}):`, `${money(Math.max(0, Math.round((pmRequired - pmOnHand) * 100) / 100))} shortfall before auto-adjustment`)
            : <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: br.success }}>Full booking covered<Text style={{ fontFamily: fonts.body.regular, color: br.textSecondary }}> — held deposits auto-settle on demanded milestones</Text></Text>) : null}
          {!notFullyPaid && oaFree > 0 && nextOutstanding ? (
            <>
              {guideLine("Settlement target:", `#${nextOutstanding.MilestoneNo} ${nextOutstanding.MilestoneName} (${money(Math.max(0, Number(nextOutstanding.AmountDue) - Number(nextOutstanding.AmountPaid || 0)))})`, () => setOpenMs(nextOutstanding.Id))}
              {nextOutstanding.DemandStatus === "Pending"
                ? (canPay ? <Tap onPress={() => setRaiseFor(nextOutstanding)} accessibilityRole="button"><Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: br.warning }}>Demand needed · Raise now</Text></Tap>
                  : <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: br.warning }}>Demand pending</Text>)
                : <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: br.success }}>{nextOutstanding.DemandNo || "Demanded"}</Text>}
            </>
          ) : nextUpMs ? guideLine("Next to pay:", `#${nextUpMs.MilestoneNo} ${nextUpMs.MilestoneName} (${money(milestoneMissing(nextUpMs))} due ${fmtDate(nextUpMs.DueDate)})`, () => setOpenMs(nextUpMs.Id)) : null}
        </View>
      ) : null}
      {returnedRows.length > 0 ? (
        <Section title={`${returnedRows.length} payment ${returnedRows.length === 1 ? "entry" : "entries"} rejected by Finance`}>
          {returnedRows.slice(0, 3).map((e) => (
            <View key={e.id} style={{ ...line, paddingVertical: 10, gap: 4 }}>
              <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 10 }}>
                <Text numberOfLines={1} style={{ ...ink, flex: 1 }}>{joinDot(e.docNo || `#${e.id}`, e.milestone || "On Account")}</Text>
                <Text style={{ ...ink, color: br.textSecondary, textDecorationLine: "line-through", fontVariant: ["tabular-nums"] }}>{money(e.amount)}</Text>
              </View>
              <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: br.danger }}>{`Rejected by ${e.returnedBy || "Finance"}${e.returnedAt ? ` on ${fmtDate(e.returnedAt)}` : ""}${e.reason ? `: “${e.reason}”` : ""}`}</Text>
              {canPay && !closed ? (
                <Tap onPress={() => nav.navigate("CrmPayment", { bookingId: id, ...(e.milestoneId ? { milestoneId: Number(e.milestoneId) } : {}), title })} accessibilityRole="button">
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: br.accent }}>{"Correct & re-enter"}</Text>
                </Tap>
              ) : null}
            </View>
          ))}
          <Text style={{ ...small, fontSize: 12, marginTop: 8 }}>Enter the payment again once it is corrected. The rejected entry stays here for the record.</Text>
        </Section>
      ) : null}
      {unitChangedBk || waivedDue > 0 || excess > 0 ? (
        <View style={{ ...card, gap: 4, marginBottom: 12 }}>
          <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: br.textPrimary }}>{unitChangedBk ? "Booking closed (Unit Changed)" : closed ? "Closed Booking" : excess > 0 ? "Excess Credit Available" : "Waiver Price Adjustment"}</Text>
          {waivedDue > 0 ? <Text style={small}>{`Agreed price ${money(b?.GrandTotal)}, less ${money(waivedDue)} waived: ${money(payQ.data?.summary?.totalDue)} net billable.`}</Text> : null}
          {excess > 0 ? (
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: br.warning }}>{`${money(excess)} on account is above what is still billable. `}
              {canAccessPage("crm-refunds") ? <Text onPress={() => nav.navigate("CrmRefundNew")} style={{ fontFamily: fonts.heading.semibold, color: br.accent }}>Refund or adjust it</Text> : "Refund or adjust it"}.
            </Text>
          ) : null}
          {unitChangedBk ? (
            <>
              <Text style={{ ...small, marginTop: 4 }}>The customer paid once. The records below show that same money leaving this booking, being held for the unit change, and arriving on the new booking. Hold and transfer rows are internal steps, not extra payments.</Text>
              <Kv label="Money carried forward" value={uc ? money(uc.MovedAmount) : unitChangeQ.isLoading ? "Checking…" : "Unavailable"} />
              <Kv label="Internal unit-change hold" value={uc?.RequestNo || (unitChangeQ.isError ? "Request reference unavailable" : "Unit-change credit")} />
              <Kv label="Same credit · now on the new booking" value={uc ? `${money(uc.CreditCarriedAmount)}${uc.TargetBookingNo ? ` · ${uc.TargetBookingNo}` : ""}` : "Unit-change request details unavailable"} />
              <Kv label="Old schedule" value={`${money(payQ.data?.summary?.totalDue)} · Historical · not collectible`} />
              {uc ? <Tap onPress={() => nav.navigate("CrmUnitChange", { changeId: Number(uc.Id), title: uc.RequestNo })} accessibilityRole="link">
                <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: br.accent, marginTop: 4 }}>See unit-change request</Text></Tap> : null}
            </>
          ) : null}
        </View>
      ) : null}
    </>
  ) : null;
  const initials = (name || "B").trim().split(/\s+/).slice(0, 2).map((w: string) => w[0]?.toUpperCase() || "").join("") || "B";
  const overview = (
    <>
      {hero}
      {milestones.length > 0 || steps.length > 0 ? (
        <View style={{ flexDirection: "row", gap: 10 }}>
          {milestones.length > 0 ? (
            <Figure label="Milestones" value={`${paidCount} / ${milestones.length}`} tone={paidCount === milestones.length ? br.success : br.accent}
              sub={nextOpenMilestone(milestones)?.DueDate ? `Next due ${fmtDate(nextOpenMilestone(milestones)!.DueDate)}` : paidCount === milestones.length ? "All paid" : "Tap to pay"}
              onPress={() => setTab("payments")} />
          ) : null}
          {steps.length > 0 ? (
            <Figure label="Journey" value={`${doneCount} / ${steps.length}`} tone={doneCount === steps.length ? br.success : br.textPrimary}
              sub={nextStep?.label || (doneCount === steps.length ? "Completed" : "In progress")}
              onPress={() => setAllSteps(!allSteps)} />
          ) : null}
        </View>
      ) : null}
          {head.IsFrozen ? (
            <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 12, borderRadius: 18, backgroundColor: br.dangerSoft, padding: 16 }}>
              <Lock size={16} color={br.danger} style={{ marginTop: 2 }} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: br.danger }}>{"Frozen"}{head.FreezeReason ? ` — ${head.FreezeReason}.` : ""}</Text>
                {head.FreezeExpiresAt ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: br.danger, marginTop: 2 }}>{`Freeze expires ${fmtDate(head.FreezeExpiresAt)}`}</Text> : null}
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: br.textSecondary, marginTop: 2 }}>{"Only an admin can unfreeze."}</Text>
              </View>
            </View>
          ) : null}
      {overdue > 0 && !closed ? <ActionBanner tone="red" title={`${overdue} overdue`} onPress={() => setTab("payments")} cta="Payments ›" /> : null}

      {/* The path (Data review → Marketing Head → Director), and at Data review each item expands cleanly to show
          the facts it asks to check, so the verifier compares them with the papers right here. */}
          {inApproval && live ? (
            <Section title="Booking approval" right={stage === "Review" ? <Text style={small}>{`${checkedN} of ${checkItems.length} verified`}</Text> : undefined}>
              <View style={{ flexDirection: "row", alignItems: "center", marginTop: 8, marginBottom: 8 }}>
                {APPROVAL_PATH.map((st, i) => {
                  const at = APPROVAL_PATH.indexOf(stage as (typeof APPROVAL_PATH)[number]);
                  const done = i < at;
                  const now = i === at;
                  return (
                    <View key={st} style={{ flex: 1, alignItems: "center" }}>
                      <View style={{ flexDirection: "row", alignItems: "center", width: "100%" }}>
                        <View style={{ flex: 1, height: 2, backgroundColor: i === 0 ? "transparent" : done || now ? br.accent : br.border }} />
                        <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: done ? br.accent : now ? br.accentSoft : br.surfaceGlass, borderWidth: now ? 1.5 : 0, borderColor: br.accent }}>
                          {done ? <Check size={13} color="#fff" /> : <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: now ? br.accent : br.textSecondary }}>{i + 1}</Text>}
                        </View>
                        <View style={{ flex: 1, height: 2, backgroundColor: i === APPROVAL_PATH.length - 1 ? "transparent" : done ? br.accent : br.border }} />
                      </View>
                      <Text style={{ fontSize: 11.5, fontFamily: now ? fonts.heading.semibold : fonts.body.medium, color: now ? br.textPrimary : br.textSecondary, marginTop: 5, textAlign: "center" }}>{st === "Review" ? "Data review" : words(st).replace(/ Approval$/, "")}</Text>
                    </View>
                  );
                })}
              </View>
              {stageState?.StageRemarks && stageState?.RejectedFromStage ? (
                <View style={{ marginTop: 6, marginBottom: 6, padding: 12, borderRadius: 14, backgroundColor: br.dangerSoft }}>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: br.danger }}>{`Sent back by the ${words(stageState.RejectedFromStage).replace(/ Approval$/, "")}`}</Text>
                  <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: br.textPrimary, marginTop: 2 }}>{stageState.StageRemarks}</Text>
                  {correctApp ? <View style={{ flexDirection: "row", marginTop: 8 }}><ActionKey label="Correct in application ›" onPress={() => correctApp(firstFlagStep)} /></View> : null}
                </View>
              ) : null}

              {stage === "Review" ? (
                <>
                  <View style={{ marginTop: 4, marginBottom: 6 }}>
                    <Bar pct={checkItems.length ? (checkedN / checkItems.length) * 100 : 0} color={br.success} />
                  </View>
                  {checkItems.map((it, n) => {
                    const st = it.CheckStatus;
                    const ok = st === "Checked";
                    const flagged = st === "NeedsRecheck";
                    const facts = reviewFacts(it.ItemKey);
                    const defaultKey = checkItems.find((x) => x.CheckStatus === "NeedsRecheck" || x.CheckStatus !== "Checked")?.ItemKey ?? null;
                    const isOpen = (openCheck ?? defaultKey) === it.ItemKey;
                    return (
                      <View key={it.ItemKey} style={isOpen ? { marginHorizontal: -8, marginVertical: 6, paddingHorizontal: 14, paddingBottom: 14, borderRadius: 18, backgroundColor: br.surfaceCard, borderWidth: 1, borderColor: flagged ? br.danger : br.border } : line}>
                        <Tap onPress={() => setOpenCheck(isOpen ? "" : it.ItemKey)} accessibilityRole="button" accessibilityState={{ expanded: isOpen }}
                          style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 12, opacity: pressed ? 0.65 : 1 })}>
                          <View style={{ width: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: ok ? br.success : flagged ? br.danger : br.surfaceGlass }}>
                            {ok ? <Check size={13} color="#fff" /> : <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: flagged ? "#fff" : br.textSecondary }}>{flagged ? "!" : n + 1}</Text>}
                          </View>
                          <Text numberOfLines={isOpen ? 2 : 1} style={{ flex: 1, fontSize: 14, lineHeight: 19, fontFamily: isOpen ? fonts.heading.semibold : fonts.body.medium, color: ok && !isOpen ? br.textSecondary : br.textPrimary }}>{it.ItemLabel}</Text>
                          {!isOpen ? <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: flagged ? br.danger : ok ? br.success : br.textSecondary }}>{flagged ? "Recheck" : ok ? "Verified" : "Pending"}</Text> : null}
                          {isOpen ? <ChevronUp size={16} color={br.textSecondary} /> : <ChevronDown size={16} color={br.textFaint} />}
                        </Tap>
                        {isOpen ? (
                          <View style={{ gap: 8 }}>
                            {facts.map(([k, v]) => (
                              <View key={k} style={{ flexDirection: "row", gap: 10 }}>
                                <Text style={{ width: 96, fontSize: 12.5, fontFamily: fonts.body.regular, color: br.textSecondary }}>{k}</Text>
                                <Text style={{ flex: 1, fontSize: 13, fontFamily: fonts.body.medium, color: v ? br.textPrimary : br.danger, textAlign: "right" }}>{v || "Not on file"}</Text>
                              </View>
                            ))}
                            {it.Remarks ? <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: flagged ? br.danger : br.textSecondary }}>{flagged ? "Flagged: " : "Remark: "}{it.Remarks}</Text> : null}
                            {canVerify && !flagged ? (
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 14, marginTop: 4 }}>
                                <ActionKey label={busyStage === it.ItemKey ? "Saving\u2026" : ok ? "Untick" : "Verify"} outline={ok} onPress={() => checkItem(it, ok ? "uncheck" : "check")} />
                                {!ok ? (
                                  <Tap onPress={() => setFlagItem(it)} accessibilityRole="button" style={{ paddingVertical: 8, paddingHorizontal: 4 }}>
                                    <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: br.danger }}>Flag for Recheck</Text>
                                  </Tap>
                                ) : null}
                              </View>
                            ) : null}
                            {canEditBooking && flagged ? (
                              <View style={{ flexDirection: "row", marginTop: 4 }}>
                                <ActionKey label={busyStage === it.ItemKey ? "Sending\u2026" : "I\u2019ve revised this \u2014 resend for recheck"} outline onPress={() => checkItem(it, "resubmit")} />
                              </View>
                            ) : null}
                            {flagged && correctApp ? (
                              <View style={{ flexDirection: "row", marginTop: 4 }}>
                                <ActionKey label="Correct in application ›" onPress={() => correctApp(checklistStep(it.ItemKey))} />
                              </View>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                  {!canVerify && canEditBooking ? (
                    <Text style={{ marginTop: 10, fontSize: 12.5, fontFamily: fonts.body.medium, color: br.textSecondary }}>Waiting for data verification</Text>
                  ) : null}
                </>
              ) : (
                <>
                  <Text style={{ marginTop: 6, fontSize: 13, fontFamily: fonts.body.regular, color: br.textSecondary }}>
                    {canActOnStage ? `Data review is complete. Approve, or send it back with what needs correcting.`
                      : canEditBooking ? `Sent for ${stage === "DirectorApproval" ? "Final (L2) Approval" : "L1 Approval"}`
                      : `Waiting for the ${words(stage).replace(/ Approval$/, "")}`}
                  </Text>
                  {canActOnStage && sendBackChoices.length > 1 ? (
                    <Chips label="If sent back, it goes" options={sendBackChoices} value={sendBackTo ?? sendBackChoices[0]} onChange={setSendBackTo}
                      labelOf={(c) => (c === "Review" ? "To Data Review" : `To the ${words(c).replace(/ Approval$/, "")}`)} />
                  ) : null}
                </>
              )}
            </Section>
          ) : null}
      {/* Where it stands: the journey's current step in the server's own words; tap for every step and its date. */}
      {steps.length ? (
        <View>
          <Tap onPress={() => setAllSteps(!allSteps)} accessibilityRole="button" accessibilityLabel={`Journey, ${doneCount} of ${steps.length} done`} accessibilityState={{ expanded: allSteps }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Text style={{ flex: 1, fontFamily: fonts.heading.semibold, fontSize: 15.5, letterSpacing: -0.3, color: br.textPrimary }}>Journey</Text>
              <Text style={small}>{`${doneCount} of ${steps.length} done`}</Text>
              {allSteps ? <ChevronUp size={17} color={br.textSecondary} /> : <ChevronDown size={17} color={br.textFaint} />}
            </View>
            <View style={{ flexDirection: "row", gap: 4, marginTop: 11 }}>
              {steps.map((s) => <View key={s.key} style={{ flex: 1, height: 5, borderRadius: 3, backgroundColor: s.status === "done" ? MONEY_TONE.received : s === nextStep && live ? br.accent : br.border }} />)}
            </View>
          </Tap>
          {allSteps ? (
            <View style={{ marginTop: 12, paddingLeft: 2 }}>
              {steps.map((s, i) => {
                const isDone = s.status === "done";
                const isNow = s === nextStep && live;
                return (
                  <View key={s.key} style={{ flexDirection: "row", gap: 12 }}>
                    <View style={{ alignItems: "center", width: 20 }}>
                      <View style={{ width: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center",
                        backgroundColor: isDone ? MONEY_TONE.received : isNow ? br.accentSoft : br.surfaceGlass, borderWidth: isNow ? 1.5 : 0, borderColor: br.accent }}>
                        {isDone ? <Check size={11} color="#fff" /> : isNow ? <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: br.accent }} /> : null}
                      </View>
                      {i < steps.length - 1 ? <View style={{ width: 2, flex: 1, minHeight: 16, backgroundColor: isDone ? MONEY_TONE.received : br.border, marginVertical: 2 }} /> : null}
                    </View>
                    <View style={{ flex: 1, flexDirection: "row", justifyContent: "space-between", alignItems: "flex-start", paddingBottom: i < steps.length - 1 ? 12 : 2, gap: 8 }}>
                      <Text style={{ flex: 1, fontSize: 13.5, fontFamily: isNow ? fonts.heading.semibold : fonts.body.medium, color: isDone || isNow ? br.textPrimary : br.textSecondary }}>{s.label}</Text>
                      <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: isDone ? br.success : isNow ? br.accent : br.textFaint }}>{isDone ? s.date || "Done" : isNow ? "Current" : "Pending"}</Text>
                    </View>
                  </View>
                );
              })}
            </View>
          ) : null}
          {nextStep && live && !inApproval ? (
            <View style={{ marginTop: 14, padding: 14, borderRadius: 18, backgroundColor: br.surfaceCard, borderWidth: 1, borderColor: br.border, gap: 3 }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, letterSpacing: 0.4, textTransform: "uppercase", color: br.accent }}>Next step</Text>
              <Text style={{ fontSize: 17, lineHeight: 23, fontFamily: fonts.heading.semibold, letterSpacing: -0.3, color: br.textPrimary }}>{nextStep.label}</Text>
              {nextStep.todo || nextStep.blockedBy ? <Text style={small}>{nextStep.todo || nextStep.blockedBy}</Text> : null}
            </View>
          ) : null}
        </View>
      ) : null}

      <Section title="Buyer">
        {customer ? (
          <Tap disabled={!canAccessPage("crm-customer-360")}
            onPress={() => open({ to: "customer", customerId: Number(customer.Id), title: customer.CustomerName || customer.CustomerNo })}
            style={({ pressed }) => ({ ...line, flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, opacity: pressed ? 0.65 : 1 })}>
            <AccentAvatar text={initials} size={42} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text numberOfLines={1} style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: br.textPrimary }}>{customer.CustomerName || customer.CustomerNo}</Text>
              <Text numberOfLines={1} style={small}>{joinDot(customer.CustomerNo, customer.Mobile, customer.Email)}</Text>
            </View>
            {canAccessPage("crm-customer-360") ? <ChevronRight size={18} color={br.textFaint} /> : null}
          </Tap>
        ) : null}
        {customer?.InvoiceMode ? fact("Customer", customer.InvoiceMode === "NonInvoice" ? "Non-invoice customer" : "Invoice customer") : null}
        {customer?.PanNo ? fact("PAN", panDisplay(customer.PanNo)) : null}
        {customer ? fact("Co-applicant", customer.CoApplicantName ? joinDot(customer.CoApplicantName, customer.CoApplicantRelation) : coApps.length ? coApps.map((x) => x.Name).join(", ") : "None") : null}
        {customer ? fact("Address", joinDot(customer.Address, customer.City, customer.State, customer.Pincode)) : null}
      </Section>

      <Section title="Unit & pricing">
        {b ? (
          <View style={{ flexDirection: "row", gap: 10, marginTop: 6, marginBottom: 8 }}>
            <View style={{ flex: 1, borderRadius: 16, padding: 13, backgroundColor: br.surfaceCard, borderWidth: 1, borderColor: br.border, gap: 2 }}>
              <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: br.textSecondary }}>Unit value</Text>
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: br.textPrimary, fontVariant: ["tabular-nums"] }}>{money(b.TotalValue)}</Text>
              {b.AreaSqFt ? <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: br.textSecondary }}>{`${b.AreaSqFt} sq ft${b.RatePerSqFt ? ` · ${money(b.RatePerSqFt)}` : ""}`}</Text> : null}
            </View>
            <View style={{ flex: 1, borderRadius: 16, padding: 13, backgroundColor: br.surfaceCard, borderWidth: 1, borderColor: br.border, gap: 2 }}>
              <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: br.textSecondary }}>Booking amount</Text>
              <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: br.textPrimary, fontVariant: ["tabular-nums"] }}>{money(b.BookingAmount)}</Text>
              {pb ? <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: br.textSecondary }}>{`Extras ${money((Number(pb.ParkingTotal) || 0) + (Number(pb.ExtraChargesTotal) || 0))}`}</Text> : null}
            </View>
          </View>
        ) : null}
        {fact("Booking", head.BookingNo)}
        {head.BookingDate ? fact("Booked", fmtDate(head.BookingDate)) : null}
        {fact("Unit", joinDot(unit, head.UnitType))}
        {pb && (Number(pb.ParkingTotal) > 0 || Number(pb.ExtraChargesTotal) > 0) ? fact("Parking · extras", `${money(pb.ParkingTotal)} · ${money(pb.ExtraChargesTotal)}`) : null}
        {areaRate}
      </Section>
      {priceBreakdown}
      {unitChangeCard}
      {seesBooking ? <PropertySection bookingId={id} /> : null}
      {seesBooking ? <UnitChangeHistorySection bookingId={id} /> : null}
    </>
  );

  const payments = (
    <>
      {moneyOnly ? hero : null}
      {quick.length ? (
        <View style={{ flexDirection: "row" }}>
          {quick.map((k) => (
            <Tap key={k.label} onPress={k.go} accessibilityRole="button" accessibilityLabel={k.label} style={({ pressed }) => ({ flex: 1, alignItems: "center", gap: 7, opacity: pressed ? 0.6 : 1 })}>
              <View style={{ width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center", backgroundColor: br.surfaceCard, borderWidth: 1, borderColor: br.border }}><k.icon size={21} color={br.accent} /></View>
              <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: br.textPrimary }}>{k.label}</Text>
            </Tap>
          ))}
        </View>
      ) : null}

      {/* The schedule: the next milestone due (or the one tapped) opens with its keys. */}
      {paymentGuides}
      <Section title="Payment schedule" right={
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Text style={small}>{`${paidCount} of ${milestones.length} paid`}</Text>
          {milestones.length ? <ExportKey onPress={() => exportRows(milestones, SCHEDULE_CSV, `${head.BookingNo || id}-payment-schedule`)} /> : null}
          {canDeposit ? (
            <Tap onPress={() => setAddMs(true)} hitSlop={8} accessibilityRole="button">
              <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: br.accent }}>+ Add</Text>
            </Tap>
          ) : null}
        </View>
      }>
            {needsResync ? (
              <View style={{ marginBottom: 10, gap: 6, padding: 14, borderRadius: 16, backgroundColor: br.dangerSoft }}>
                <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: br.danger }}>{!milestone1 ? "No Booking Amount milestone" : "Milestone 1 doesn't match the booking amount"}</Text>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: br.textSecondary }}>
                  {!milestone1 ? "Resync the schedule to generate it; schedule rows that already exist are kept for review."
                    : `Milestone 1 (${money(milestone1.AmountDue)}) doesn't match this booking's booking amount (${money(bookingAmount)}). Resync the schedule to fix it and redistribute the remaining milestones.`}
                </Text>
                {canPay ? <View style={{ flexDirection: "row" }}><ActionKey label={resyncing ? "Resyncing…" : "Resync schedule"} onPress={() => void resync()} /></View> : null}
              </View>
            ) : null}
        {milestones.length === 0 ? <Empty text="No milestones." /> : shownList.map((m) => {
          const isOpen = !closed && shownMs === m.Id;
          const paid = m.Status === "Paid" || m.Status === "Waived";
          const pending = Number(m.PendingVerificationAmount) > 0;
          const late = !paid && !closed && m.MoneyStage == null && Number(m.DaysLate) > 0; // the server's own overdue rule
          const settles = settleNext?.Id === m.Id;
          const missing = milestoneMissing(m) > 0;
          const state = paid ? m.Status : closed ? "Closed" : waiverAsked(m) ? "Waiver awaiting approval" : late ? "Overdue" : pending ? `${money(m.PendingVerificationAmount)} with Finance`
            : m.DemandStatus === "Demanded" ? "Demanded" : m.MoneyStage === "Verified" ? "Covered" : "Demand not raised";
          const tone = m.Status === "Paid" || state === "Covered" ? br.success : closed ? br.textSecondary : late ? br.danger : pending || waiverAsked(m) || m.DemandStatus === "Demanded" ? br.warning : br.textSecondary;
          const dueLeft = Math.max(0, (Number(m.AmountDue) || 0) - (Number(m.AmountPaid) || 0));
          return (
            <View key={m.Id} style={isOpen ? { marginHorizontal: -8, marginVertical: 8, paddingHorizontal: 14, paddingBottom: 14, borderRadius: 18, backgroundColor: br.surfaceCard, borderWidth: 1, borderColor: br.border } : line}>
              <Tap onPress={() => setOpenMs(isOpen ? -1 : m.Id)} disabled={closed} accessibilityRole="button" accessibilityLabel={`${m.MilestoneName}, actions`}
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, opacity: pressed ? 0.6 : 1 })}>
                <View style={{ width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center",
                  backgroundColor: paid ? br.successSoft : late ? br.dangerSoft : isOpen ? br.accentSoft : br.surfaceGlass }}>
                  {paid ? <Check size={14} color={br.success} />
                    : <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: late ? br.danger : isOpen ? br.accent : br.textSecondary }}>{m.MilestoneNo}</Text>}
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text numberOfLines={isOpen ? 2 : 1} style={{ ...ink, ...(isOpen ? { fontFamily: fonts.heading.semibold } : null), color: paid || closed ? br.textSecondary : br.textPrimary }}>{m.MilestoneName}</Text>
                  <Text style={small}>{joinDot(m.DueDate && `Due ${fmtDate(m.DueDate)}`, m.Percent && `${m.Percent}%`, !paid && m.DemandNo)}</Text>
                  {msMarks(m, isOpen)}
                </View>
                <View style={{ alignItems: "flex-end", gap: 2 }}>
                  <Text style={{ ...ink, fontFamily: fonts.heading.semibold, color: paid || closed ? br.textSecondary : br.textPrimary, fontVariant: ["tabular-nums"] }}>{Number(m.AmountDue) > 0 ? money(m.AmountDue) : "No amount due"}</Text>
                  {state ? <Text style={{ fontSize: 12, lineHeight: 16, fontFamily: fonts.body.medium, color: tone }}>{state}</Text> : null}
                </View>
              </Tap>
              {isOpen && !paid ? (
                <View style={{ flexDirection: "row", gap: 8, paddingVertical: 10, marginBottom: canPay && payQ.data && (missing || settles || moreOf(m).length > 0) ? 10 : 0, borderTopWidth: 1, borderTopColor: br.border }}>
                  {[["Due", money(m.AmountDue), br.textPrimary], ["Paid", money(m.AmountPaid), br.success], ["Balance", money(dueLeft), dueLeft > 0 ? tone : br.textSecondary]].map(([lbl, val, c]) => (
                    <View key={lbl} style={{ flex: 1, gap: 1 }}>
                      <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: br.textSecondary }}>{lbl}</Text>
                      <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: c, fontVariant: ["tabular-nums"] }}>{val}</Text>
                    </View>
                  ))}
                </View>
              ) : null}
              {isOpen && Number(m.PendingVerificationAmount) > 0 ? (
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: br.warning, marginBottom: 8 }}>{`Entry pending with Finance · ${money(m.PendingVerificationAmount)}`}</Text>
              ) : null}
              {isOpen && settles && m.DemandStatus === "Pending" ? (
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: br.textSecondary, marginBottom: 8 }}>Raise this milestone's Demand now so held On-Account funds can adjust automatically</Text>
              ) : null}
              {isOpen && m.Remarks ? (
                <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: br.textSecondary, marginBottom: 8 }}>{m.Remarks}</Text>
              ) : null}
              {isOpen && canPay && payQ.data && !paid && (missing || settles || moreOf(m).length > 0) ? (
                <View style={{ flexDirection: "row", gap: 8 }}>
                  {m.DemandStatus === "Pending" && (missing || settles) ? (
                    <ActionKey label="Raise demand" onPress={() => setRaiseFor(m)} />
                  ) : null}
                  {settles && m.DemandStatus !== "Pending" ? <ActionKey label="Apply on account" onPress={() => setApplyTo(m)} /> : null}
                  {missing ? <ActionKey label={busyMs === m.Id && m.DemandStatus === "Demanded" ? "Undoing…" : "Record payment"} outline={m.DemandStatus === "Pending"}
                    onPress={() => nav.navigate("CrmPayment", { bookingId: id, milestoneId: m.Id, title })} /> : null}
                  {moreOf(m).length ? <Tap onPress={() => setMoreFor(m)} accessibilityRole="button" accessibilityLabel="More actions"
                    style={({ pressed }) => ({ width: 46, height: 46, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: br.surfaceGlass, opacity: pressed ? 0.6 : 1 })}>
                    <Ellipsis size={20} color={br.textPrimary} />
                  </Tap> : null}
                </View>
              ) : null}
            </View>
          );
        })}
        {hiddenCount > 0 ? (
          <Tap onPress={() => setAllMs(true)} accessibilityRole="button" style={{ flexDirection: "row", justifyContent: "space-between", paddingVertical: 14 }}>
            <Text style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: br.accent }}>{`+ ${hiddenCount} more`}</Text>
            <Text style={{ ...small, fontVariant: ["tabular-nums"] }}>{money(hiddenTotal)}</Text>
          </Tap>
        ) : null}
      </Section>
      {moneyOnly ? account : null}

      {bookingAmountCard}
      {onAccountCard}

      {(moneyInfo?.trail?.rows ?? []).length > 0 ? (() => {
        const trailRows: Row[] = moneyInfo?.trail?.rows ?? [];
        const shownTrail = allTrail ? trailRows : trailRows.slice(0, 5);
        return (
          <Section title={`Collection trail (${trailRows.length})`} right={<ExportKey onPress={() => exportRows(trailRows, TRAIL_CSV, `${head.BookingNo || id}-collection-trail`)} />}>
            {shownTrail.map((r) => {
              const dead = r.stage === "returned" || r.stage === "bounced";
              const stLabel = r.stage === "out" ? (Number(r.refunded) > 0 ? "Refunded" : "Reserved") : TRAIL_STAGE[String(r.stage)] ?? words(String(r.stage || ""));
              const stTone = dead ? br.danger : r.stage === "settled" ? br.success : r.stage === "held" || r.stage === "split" ? MONEY_TONE.held : br.warning;
              return (
                <View key={r.id} style={{ ...line, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 11 }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={1} style={{ ...ink, color: dead ? br.textSecondary : br.textPrimary }}>{r.docs?.length ? r.docs.join(" → ") : r.note || "Receipt"}</Text>
                    <Text numberOfLines={1} style={small}>{joinDot(fmtDate(r.date), r.mode, r.ref, r.milestone)}</Text>
                  </View>
                  <View style={{ alignItems: "flex-end", gap: 2 }}>
                    <Text style={{ ...ink, fontFamily: fonts.heading.semibold, color: dead ? br.textSecondary : br.textPrimary, textDecorationLine: dead ? "line-through" : "none", fontVariant: ["tabular-nums"] }}>{money(r.amount)}</Text>
                    <Text style={{ fontSize: 12, fontFamily: fonts.body.medium, color: stTone }}>{stLabel}</Text>
                  </View>
                </View>
              );
            })}
            {!allTrail && trailRows.length > 5 ? (
              <Tap onPress={() => setAllTrail(true)} accessibilityRole="button" style={{ paddingVertical: 12 }}>
                <Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: br.accent }}>{`+ ${trailRows.length - 5} more entries`}</Text>
              </Tap>
            ) : null}
          </Section>
        );
      })() : null}

          {(payQ.data?.waivers ?? []).length ? (
            <Section title={`Waivers (${payQ.data!.waivers!.length})`}>
              {payQ.data!.waivers!.map((w: Row) => {
                const st = w.Status === "Pending" ? { label: "Awaiting approval", rev: false } : w.Status === "Rejected" ? { label: "Rejected", rev: false }
                  : w.ReversalStatus === "Approved" ? { label: "Reversed", rev: false } : w.ReversalStatus === "Pending" ? { label: "Reversal awaiting approval", rev: false }
                  : { label: "Waived", rev: true };
                return (
                  <View key={w.Id} style={{ paddingVertical: 10, borderTopWidth: 1, borderTopColor: br.border, gap: 3 }}>
                    <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                      <Text style={{ flex: 1, fontSize: 14, fontFamily: fonts.body.medium, color: br.textPrimary }}>{w.MilestoneNo} {w.MilestoneName}</Text>
                      <Pill label={st.label} />
                    </View>
                    <Text style={{ fontSize: 12, color: br.textSecondary }}>Taxable value {money(w.TaxableValue)} · GST {money(w.GstAmount)} · Amount {money(w.Amount)}</Text>
                    {w.Reason ? <Text style={{ fontSize: 12.5, color: br.textPrimary }}>{w.Reason}</Text> : null}
                    {w.RejectionNote ? <Text style={{ fontSize: 12, color: br.danger }}>Rejected: {w.RejectionNote}</Text> : null}
                    {w.ReversalReason ? <Text style={{ fontSize: 12, color: br.textSecondary }}>Reversal: {w.ReversalReason}{w.ReversalRejectionNote ? ` (rejected: ${w.ReversalRejectionNote})` : ""}</Text> : null}
                    <Text style={{ fontSize: 12, color: br.textSecondary }}>Asked by {w.RequestedByName || "—"} · {fmtDate(w.RequestedAt)}{w.DecidedAt ? ` · Decided by ${w.DecidedByName || "—"} · ${fmtDate(w.DecidedAt)}` : ""}</Text>
                    {canDoAction("crm-payments", "edit") && st.rev ? (
                      w.ReversalBlock ? <Text style={{ fontSize: 12, color: br.textSecondary }}>{w.ReversalBlock}</Text> : (
                        <View style={{ flexDirection: "row", marginTop: 4 }}>
                          <ActionKey outline label="Reverse" onPress={() => { setReverseText(""); setReversing(w); }} />
                        </View>
                      )
                    ) : null}
                  </View>
                );
              })}
            </Section>
          ) : null}

      {canAccessPage("crm-reminder-setup") || seesMoney ? (
        <BookingRemindersSection bookingId={id} canEdit={!closed && (canDoAction("crm-payments", "edit") || canDoAction("crm-reminder-setup", "edit"))} noSendKey={!moneyOnly && canSendReminder} />
      ) : null}
    </>
  );

  const papers = (
    <>
      <View style={{ flexDirection: "row", gap: 10 }}>
        {seesReceipts ? <Figure label="Receipts" value={String(receipts.length)} tone={br.success} /> : null}
        {seesInvoices ? <Figure label="Invoices" value={String(invoices.length)} tone={br.accent} /> : null}
        {seesBooking ? <Figure label="Documents" value={String(docs.length + (b?.ApplicationId ? 1 : 0))} tone={br.textPrimary} /> : null}
      </View>
      {seesReceipts ? (
        <Section title="Money receipts">
          {receipts.map((r) => {
            const rcAction = canEditReceipts && r.ReceivedPaymentId == null && (r.Status === "Pending" || r.Status === "Bounced");
            return (
              <View key={r.Id} style={line}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <LinkRow icon={Wallet} tone={br.success} title={money(r.Amount)} sub={joinDot(r.ReceiptNo, fmtDate(r.ReceivedDate), r.PaymentMode)} right={r.Status ? <Pill label={r.Status} /> : null}
                      onPress={() => nav.navigate("CrmMoneyReceipt", { receiptId: Number(r.Id), title: r.ReceiptNo || "Money Receipt" })} />
                  </View>
                  {rcAction ? (
                    <Tap onPress={() => setPaperMore({
                      title: r.ReceiptNo || "Money Receipt",
                      options: [{ key: r.Status === "Pending" ? "bounce" : "resubmit", label: r.Status === "Pending" ? "Bounce receipt" : "Put back" }],
                      onSelect: (k) => {
                        if (k === "bounce") setBounceFor(r);
                        else void receiptAction(r, "resubmit", undefined, `${r.ReceiptNo} put back`);
                      },
                    })} accessibilityRole="button" accessibilityLabel="More receipt actions"
                      style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: br.surfaceGlass, opacity: pressed ? 0.6 : 1 })}>
                      <Ellipsis size={17} color={br.textPrimary} />
                    </Tap>
                  ) : null}
                </View>
              </View>
            );
          })}
              {/* The web Payment & Invoice tab's Money Receipt card when none exists yet. */}
              {seesReceipts && !receiptsQ.isLoading && receipts.length === 0 ? (
                <View style={{ gap: 8, marginBottom: 8 }}>
                  <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: br.textSecondary }}>
                    {stage === "Review" ? "Auto-generated when this booking is submitted for approval (Verify & Send for Approval)."
                      : "No money receipt yet — it is auto-created on submission. If it's missing, use the payment form above or click Retry."}
                  </Text>
                  {stage !== "Review" && canDoAction("crm-bookings", "edit") ? (
                    <View style={{ flexDirection: "row" }}>
                      <ActionKey outline label="Retry Auto-Create" onPress={async () => {
                        try {
                          const d = await crmSend<Row>(`/api/crm/bookings/${id}/trigger-money-receipt`, "POST");
                          toast.success(d.existing ? "Money receipt already exists — refreshed." : `Money Receipt ${d.ReceiptNo || ""} created.`);
                          qc.invalidateQueries({ queryKey: ["crm-booking-receipts", id] });
                        } catch (e) { toast.error((e as Error).message); }
                      }} />
                    </View>
                  ) : null}
                </View>
              ) : null}
          {receiptsQ.isLoading ? <ActivityIndicator color={br.accent} style={{ paddingVertical: 12 }} /> : null}
        </Section>
      ) : null}
      {seesInvoices ? (
        <Section title="Invoices" right={canInvoice ? (
          <Tap onPress={() => setGenInvoice(true)} hitSlop={10} accessibilityRole="button"><Text style={{ fontSize: 13.5, fontFamily: fonts.heading.semibold, color: br.accent }}>Generate invoice</Text></Tap>
        ) : null}>
          {invoices.map((v) => (
            <View key={v.Id} style={line}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <LinkRow icon={FileText} tone={br.accent} title={money(v.TotalAmount ?? v.GrandTotal ?? v.Amount)} sub={joinDot(v.InvoiceNo, v.InvoiceType, fmtDate(v.InvoiceDate ?? v.CreatedAt))} right={v.Status ? <Pill label={v.Status} /> : null}
                    onPress={() => nav.navigate("CrmInvoice", { invoiceId: Number(v.Id), title: v.InvoiceNo || "Invoice" })} />
                </View>
                {canInvoice && v.Status !== "Void" ? (
                  <Tap onPress={() => setPaperMore({
                    title: v.InvoiceNo || "Invoice",
                    options: [{ key: "void", label: "Void invoice" }],
                    onSelect: () => setVoidFor(v),
                  })} accessibilityRole="button" accessibilityLabel="More invoice actions"
                    style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: br.surfaceGlass, opacity: pressed ? 0.6 : 1 })}>
                    <Ellipsis size={17} color={br.textPrimary} />
                  </Tap>
                ) : null}
              </View>
            </View>
          ))}
          {invoicesQ.isLoading ? <ActivityIndicator color={br.accent} style={{ paddingVertical: 12 }} /> : invoices.length ? null : <Empty text="No invoices yet." />}
        </Section>
      ) : null}
      {seesBooking ? (
        <Section title="Documents">
          {b?.ApplicationId ? (
            <View style={line}>
              <LinkRow icon={ScrollText} tone={br.textSecondary} title="Application Form" sub={b.ApplicationNo || undefined}
                onPress={() => open({ to: "document", path: `/api/crm/applications/${b.ApplicationId}/pdf`, name: `${b.ApplicationNo || "Application"}.pdf` })} />
            </View>
          ) : null}
          {!docs.length && !b?.ApplicationId ? <Empty text="No attachments yet." /> : null}
          {docs.map((d) => {
            const canDel = canEditBooking && status !== "Approved" && d.Source !== "application";
            return (
              <View key={`${d.Source}${d.Id}`} style={line}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <LinkRow icon={ScrollText} tone={br.textSecondary} title={d.Label || d.FileName}
                      sub={joinDot(d.FileName !== d.Label && d.FileName, kb(d.FileSize), fmtDate(d.CreatedAt), d.UploaderName, d.Source === "application" && "From Application")}
                      onPress={() => open({ to: "document", name: d.FileName || "Document",
                        path: d.Source === "booking" ? `/api/crm/bookings/${id}/attachments/file/${d.Id}` : `/api/crm/booking-documents/file/${d.Id}` })} />
                  </View>
                  {canDel ? (
                    <Tap onPress={() => setPaperMore({
                      title: d.Label || d.FileName || "Document",
                      options: [{ key: "delete", label: "Delete" }],
                      onSelect: async () => {
                        try { await crmSend(`/api/crm/bookings/${id}/attachments/${d.Id}`, "DELETE"); toast.success("Attachment removed"); qc.invalidateQueries({ queryKey: ["crm-booking-docs", id] }); }
                        catch (e) { toast.error((e as Error).message); }
                      },
                    })} accessibilityRole="button" accessibilityLabel="More document actions"
                      style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center", backgroundColor: br.surfaceGlass, opacity: pressed ? 0.6 : 1 })}>
                      <Ellipsis size={17} color={br.textPrimary} />
                    </Tap>
                  ) : null}
                </View>
              </View>
            );
          })}
          {docsQ.isLoading ? <ActivityIndicator color={br.accent} style={{ paddingVertical: 12 }} /> : null}
        </Section>
      ) : null}
    </>
  );

  const after = AFTER_GROUPS.map(([group, keys]) => {
    const rows = afterRows.filter((r) => keys.includes(r.key));
    return rows.length ? (
      <Section key={group} title={group}>
        {rows.map((r) => {
          const isOpen = !r.go && afterOpen === r.key;
          const red = r.key === "cancel";
          return (
            <View key={r.key} style={line}>
              <Tap onPress={r.go ?? (() => setAfterOpen(isOpen ? null : r.key))} accessibilityRole="button" accessibilityLabel={r.label} accessibilityState={r.go ? undefined : { expanded: isOpen }}
                style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 13, minHeight: 58, opacity: pressed ? 0.6 : 1 })}>
                <View style={{ width: 36, height: 36, borderRadius: 11, alignItems: "center", justifyContent: "center", backgroundColor: red ? br.dangerSoft : r.tone ? `${r.tone}20` : br.surfaceGlass }}>
                  <r.icon size={18} color={red ? br.danger : r.tone ?? br.accent} />
                </View>
                <Text style={{ ...ink, flex: 1, color: red ? br.danger : br.textPrimary }}>{r.label}</Text>
                {r.badge ? <Text numberOfLines={1} style={{ ...small, maxWidth: 130, color: r.tone ?? br.textSecondary }}>{r.badge}</Text> : null}
                {isOpen ? <ChevronDown size={17} color={br.textFaint} /> : <ChevronRight size={17} color={br.textFaint} />}
              </Tap>
              {isOpen ? <View style={{ paddingLeft: 49, paddingBottom: 14 }}>{r.body}</View> : null}
            </View>
          );
        })}
      </Section>
    ) : null;
  });

  const tabs = [
    { key: "overview", label: "Overview" },
    { key: "payments", label: "Payments" },
    (seesReceipts || seesInvoices) && { key: "papers", label: "Papers" },
    afterRows.length > 0 && { key: "after", label: "After-sales" },
  ].filter((t): t is { key: string; label: string } => !!t);
  // The open tab's main key, held at the bottom of the screen.
  const verifyKey = canVerify && stage === "Review" ? (
                      <ActionKey label={busyStage === "verify" ? "Submitting\u2026" : "Verify & Send for Approval"} outline={checkedN < checkItems.length}
                        onPress={() => checkedN < checkItems.length ? toast.error("Complete the data review checklist before booking approval.") : stageAction("verify", () => crmSend(`/api/crm/bookings/${id}/ready-for-approval`, "PUT"), (r) => `Data review complete — sent to ${r?.label || "Marketing Head Approval"}`)} />
  ) : null;
  const approveKeys = canActOnStage && stage !== "Review" ? (
    <>
                      <ActionKey label="Reject" outline tone={br.danger} onPress={() => { if (!sendBackTo) setSendBackTo(sendBackChoices[0] ?? null); setSendBack(true); }} />
                      <ActionKey label={busyStage === "approve" ? "Approving\u2026" : stage === "DirectorApproval" ? "Final Approve" : "Approve"}
                        onPress={() => stageAction("approve", () => crmSend(`/api/crm/bookings/${id}/approve`, "PUT"), (r) => r?.confirmed ? "Booking confirmed" : `Approved - moved to ${r?.label || "next stage"}`)} />
    </>
  ) : null;
  const bar = loading || moneyOnly || !live ? null
    : tab === "overview" ? (inApproval ? verifyKey ?? approveKeys
      : nextKeys.length ? nextKeys.map((k, i) => <ActionKey key={k.label} label={k.label} outline={i > 0} onPress={k.go} />) : null)
    : tab === "papers" && canEditBooking ? <ActionKey icon={Upload} label={uploading ? "Uploading…" : "Upload files"} onPress={uploadDocs} />
    : null;

  return (
    <View style={{ flex: 1 }}>
      <CommonHeader
        title={name}
        subtitle={joinDot(unit, head.ProjectName) || title}
        onBack={() => nav.goBack()}
        rightActions={<ContactKeys mobile={customer?.Mobile || head.Mobile} compact />}
        tabsBar={moneyOnly ? undefined : <Tabs tabs={tabs} value={tab} onChange={setTab} />}
      />
      <ScrollView key={tab} style={{ flex: 1, backgroundColor: "transparent" }} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingTop: 16, paddingBottom: bar ? 24 : insets.bottom + 36, gap: 22 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={br.accent} colors={[br.accent]} progressBackgroundColor={br.surfaceCard} />}>
        {loading ? (
          <>
            <MoneyHero label="Sale value (incl. GST)" />
            <ActivityIndicator color={br.accent} style={{ paddingVertical: 24 }} />
          </>
        ) : error && !b && !pb ? <ErrorText error={error} /> : (
          <FlatSections.Provider value>{moneyOnly || tab === "payments" ? payments : tab === "papers" ? papers : tab === "after" ? after : overview}</FlatSections.Provider>
        )}
      </ScrollView>
      {bar ? (
        <View style={[{ borderTopWidth: 1, borderTopColor: br.border, backgroundColor: br.chrome }, webGlassStyle(24)]}>
          <View style={{ width: "100%", maxWidth: 680, alignSelf: "center", flexDirection: "row", gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 12 }}>{bar}</View>
        </View>
      ) : null}

      <BottomSheet open={statement} title={name} onClose={() => setStatement(false)}>
        <FlatSections.Provider value><View style={{ gap: 22, marginTop: 10 }}>{account}<StatementSection bookingId={id} closed={closed} /></View></FlatSections.Provider>
      </BottomSheet>
      <OptionPickerModal visible={!!moreFor} title={moreFor ? `${moreFor.MilestoneNo}. ${moreFor.MilestoneName}` : ""} options={moreFor ? moreOf(moreFor) : []} onSelect={onMore} onClose={() => setMoreFor(null)} />
      <OptionPickerModal visible={!!paperMore} title={paperMore?.title ?? ""} options={paperMore?.options ?? []}
        onSelect={(k) => { const fn = paperMore?.onSelect; setPaperMore(null); fn?.(k); }} onClose={() => setPaperMore(null)} />
          {sendReminder ? <SendReminderSheet bookingId={id} onClose={() => setSendReminder(false)} /> : null}
          {changeUnit && b ? <ChangeUnitDialog booking={{ ...pb, ...b }} onClose={() => setChangeUnit(false)} /> : null}
      {resaleDialog ? <ResaleDealDialog bookingId={id} sellerId={customer ? Number(customer.Id) : undefined} onClose={() => setResaleDialog(false)} /> : null}
      <BottomSheet open={cancelDialog} title="Cancel booking" onClose={() => setCancelDialog(false)}>
        <View style={{ gap: 10 }}>
          <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: br.textSecondary }}>
            A cancellation request is raised and goes for approval. The booking is not cancelled until it is approved.
          </Text>
          <RemarksField label="Reason (required)" value={cancelReason} onChangeText={setCancelReason} />
          <TextField label="Cancellation charge %" value={cancelPct} keyboardType="numeric"
            placeholder="Leave blank for default from policy" onChangeText={setCancelPct} />
          <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
            <ActionKey label="Close" outline tone={br.textSecondary} onPress={() => setCancelDialog(false)} />
            <ActionKey label={busyCancel ? "Raising…" : "Raise request"} tone={br.danger} onPress={submitCancel} />
          </View>
        </View>
      </BottomSheet>
      <BottomSheet open={!!reversing} title="Reverse this waiver?" onClose={() => { if (!reverseBusy) setReversing(null); }}>
        <View style={{ gap: 10 }}>
          <Text style={{ fontSize: 13, color: br.textSecondary }}>{reversing?.MilestoneName}: {money(reversing?.Amount)} becomes due again once the reversal is approved.</Text>
          <Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: br.textSecondary }}>Reason</Text>
          <TextInput value={reverseText} onChangeText={setReverseText} multiline placeholderTextColor={br.textFaint}
            style={{ minHeight: 76, textAlignVertical: "top", borderWidth: 1, borderColor: br.border, borderRadius: 14, padding: 12, color: br.textPrimary, backgroundColor: br.surface, fontFamily: fonts.body.regular }} />
          {reverseText.trim().length < 10 ? <Text style={{ fontSize: 12, color: br.textSecondary }}>Say why: at least 10 characters</Text> : null}
          <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
            <ActionKey outline label="Cancel" onPress={() => { if (!reverseBusy) setReversing(null); }} />
            <ActionKey label={reverseBusy ? "Sending…" : "Send for approval"} onPress={async () => {
              if (reverseBusy || !reversing || reverseText.trim().length < 10) return;
              setReverseBusy(true);
              try {
                await crmSend(`/api/crm/payments/waivers/${reversing.Id}/reverse`, "PUT", { Reason: reverseText.trim() });
                toast.success("Reversal sent for approval"); setReversing(null); void payQ.refetch();
              } catch (e) { toast.error((e as Error).message || "Couldn't send the reversal"); }
              finally { setReverseBusy(false); }
            }} />
          </View>
        </View>
      </BottomSheet>
      <ApplyOnAccountPrompt milestone={applyTo} deposits={deposits} busy={busyMs != null} onClose={() => setApplyTo(null)}
        onApply={(d, amount) => applyTo && msAction(applyTo, () => crmSend(`/api/crm/payments/on-account/${d.Id}/apply`, "PUT", { MilestoneId: applyTo.Id, Amount: amount }), () => `${money(amount)} applied from ${d.ReceiptNo}`)} />
      <BottomSheet open={!!loanForm} title="Loan details" onClose={() => setLoanForm(null)}>
        {loanForm ? (
          <View style={{ gap: 6 }}>
            <Chips label="Sanction status" options={["NotApplied", "Applied", "Sanctioned", "Disbursed", "Rejected"] as const}
              value={loanForm.SanctionStatus as "NotApplied"} onChange={(v) => setLoanForm((x) => x && { ...x, SanctionStatus: v })}
              labelOf={(v) => (v === "NotApplied" ? "Not applied" : v)} />
            {([["BankName", "Bank"], ["BranchName", "Branch"], ["LoanAmount", "Sanctioned amount (₹)"], ["LoanAccountNo", "Loan account no."], ["RmName", "Bank RM"], ["RmContact", "RM contact"]] as const).map(([k, lbl]) => (
              <TextField key={k} label={lbl} value={loanForm[k]} keyboardType={k === "LoanAmount" || k === "RmContact" ? "numeric" : "default"}
                onChangeText={(v) => setLoanForm((x) => x && { ...x, [k]: v })} />
            ))}
            <DateField label="Sanction date" value={loanForm.SanctionDate} onChange={(v: string) => setLoanForm((x) => x && { ...x, SanctionDate: v })} />
            <RemarksField label="Notes" value={loanForm.Notes} onChangeText={(v) => setLoanForm((x) => x && { ...x, Notes: v })} />
            <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
              <ActionKey label="Cancel" outline tone={br.textSecondary} onPress={() => setLoanForm(null)} />
              <ActionKey label="Save" onPress={saveLoan} />
            </View>
          </View>
        ) : null}
      </BottomSheet>
      {genInvoice ? <GenerateInvoiceDialog bookingId={id} onClose={() => setGenInvoice(false)} /> : null}
      <NotePrompt open={!!voidFor} danger title={`Void ${voidFor?.InvoiceNo ?? "invoice"}?`} hint="The invoice stays on record as Void; its milestone can then be invoiced again."
        placeholder="Reason for voiding (required)" submitLabel="Void invoice" busy={busyRc != null} missing="A reason is required to void an invoice"
        onSubmit={async (reason) => {
          if (!voidFor) return;
          try { await crmSend(`/api/crm/bookings/${id}/invoices/${voidFor.Id}/void`, "PUT", { reason }); toast.success(`${voidFor.InvoiceNo} voided`); setVoidFor(null);
            ["crm-booking-invoices", "crm-booking", "crm"].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); }
          catch (e) { toast.error((e as Error).message); }
        }}
        onClose={() => setVoidFor(null)} />
      <NotePrompt open={!!flagItem} danger title={`Flag ${flagItem?.ItemLabel ?? ""} for recheck`} hint="The preparer corrects it, then resends it for recheck."
        placeholder="What needs to be fixed? (required)" submitLabel="Send for Recheck" busy={busyStage != null}
        onSubmit={(text) => flagItem && checkItem(flagItem, "flag", text)} onClose={() => setFlagItem(null)} />
      <NotePrompt open={sendBack} danger title="Send Back for Correction"
        hint={sendBackTo ? (sendBackTo === "Review" ? "To Data Review" : `To the ${words(sendBackTo).replace(/ Approval$/, "")}`) : ""}
        placeholder="What needs to be corrected? (required)" submitLabel="Send Back" busy={busyStage != null} missing="Remarks are required when sending a booking back for correction"
        onSubmit={(note) => stageAction("reject", () => crmSend(`/api/crm/bookings/${id}/reject`, "PUT", { note, toStage: sendBackTo }), (r) => `Sent back to ${r?.label || "previous stage"}`)}
        onClose={() => setSendBack(false)} />
      <NotePrompt open={!!bounceFor} danger title={`Bounce ${bounceFor?.ReceiptNo ?? ""}?`}
        hint={bounceFor ? joinDot(money(bounceFor.Amount), bounceFor.PaymentMode, bounceFor.ChequeNo ? `cheque ${bounceFor.ChequeNo}` : null) : ""}
        placeholder="Why this receipt bounced…" submitLabel="Bounce receipt" busy={busyRc != null}
        onSubmit={(reason) => bounceFor && receiptAction(bounceFor, "bounce", { reason }, `${bounceFor.ReceiptNo} marked as bounced`)}
        onClose={() => setBounceFor(null)} />
      <NotePrompt open={!!waiveFor} title={`Waive ${waiveFor ? `${waiveFor.MilestoneNo}. ${waiveFor.MilestoneName}` : ""}`}
        hint="Say why this milestone is being waived. It goes for approval and stays due until approved."
        placeholder="Reason for the waiver…" submitLabel="Send for approval" busy={busyMs != null}
        onSubmit={(text) => {
          if (text.length < 10) { toast.error("Write at least 10 characters for the reason."); return; }
          if (waiveFor) msAction(waiveFor, () => crmSend(`/api/crm/payments/${waiveFor.Id}/waive`, "PUT", { Reason: text }), () => "Waiver sent for approval. The milestone stays due until it is approved.");
        }}
        onClose={() => setWaiveFor(null)} />
      <NotePrompt open={!!raiseFor} optional title="Raise payment demand"
        hint={raiseFor ? `Generates a Demand No., notifies the assigned CRM executive, and auto-settles if full booking funds are held On Account.\n\nMilestone: #${raiseFor.MilestoneNo} ${raiseFor.MilestoneName}\nDue amount: ${money(Math.max(0, Number(raiseFor.AmountDue) - Number(raiseFor.AmountPaid || 0)))}\nDue date: ${raiseFor.DueDate ? fmtDate(raiseFor.DueDate) : "—"}${fullOnHand ? "\n\nFull booking amount is already on hand — raising this Demand will automatically adjust eligible held On-Account funds." : ""}` : ""}
        placeholder="Any remarks for this demand notice…" submitLabel={busyMs != null ? "Raising…" : "Raise demand"} busy={busyMs != null}
        onSubmit={(notes) => { if (raiseFor) void msAction(raiseFor, () => crmSend(`/api/crm/payments/${raiseFor.Id}/demand`, "POST", { Notes: notes || undefined }),
          (r) => (Number(r?.settled) > 0 ? `Demand ${r?.DemandNo || "raised"} — ${r.settled} milestone${r.settled === 1 ? "" : "s"} auto-adjusted from On-Account` : `Demand raised${r?.DemandNo ? `: ${r.DemandNo}` : ""}`)); }}
        onClose={() => setRaiseFor(null)} />
      <ConfirmSheet visible={!!undoFor} title={`Undo demand ${undoFor?.DemandNo || ""}?`.replace("  ", " ")} confirmLabel={busyMs != null ? "Reverting…" : "Undo demand"} loading={busyMs != null}
        message={undoFor ? `#${undoFor.MilestoneNo} ${undoFor.MilestoneName}\n\nThe demand status resets to Pending and its demand number (${undoFor.DemandNo || "current"}) is cleared. Only unpaid demanded milestones can be reverted.` : ""}
        onConfirm={() => { if (undoFor) void msAction(undoFor, () => crmSend(`/api/crm/payments/${undoFor.Id}/demand/undo`, "PATCH"), () => "Demand reverted to Not Raised"); }}
        onClose={() => { if (busyMs == null) setUndoFor(null); }} />
      <BottomSheet open={addMs} title="Add custom milestone" onClose={() => { if (!busyAddMs) setAddMs(false); }}>
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: br.textSecondary }}>Adds a custom billing stage to this booking's payment schedule.</Text>
          <TextField label="Milestone name *" value={addMsForm.MilestoneName} placeholder="e.g. PLC charges"
            onChangeText={(v) => setAddMsForm((f) => ({ ...f, MilestoneName: v }))} />
          <TextField label="Amount due (₹) *" value={addMsForm.AmountDue} keyboardType="numeric" placeholder="0.00"
            onChangeText={(v) => setAddMsForm((f) => ({ ...f, AmountDue: v }))} />
          <DateField label="Due date" value={addMsForm.DueDate} onChange={(v: string) => setAddMsForm((f) => ({ ...f, DueDate: v }))} />
          <TextField label="Responsible department" value={addMsForm.ResponsibleDepartment} placeholder="e.g. Construction, Legal, Sales"
            onChangeText={(v) => setAddMsForm((f) => ({ ...f, ResponsibleDepartment: v }))} />
          <TextField label="Required documents" value={addMsForm.RequiredDocuments} placeholder="e.g. Completion certificate"
            onChangeText={(v) => setAddMsForm((f) => ({ ...f, RequiredDocuments: v }))} />
          <View style={{ flexDirection: "row", gap: 8, marginTop: 8 }}>
            <ActionKey label="Cancel" outline tone={br.textSecondary} onPress={() => { if (!busyAddMs) setAddMs(false); }} />
            <ActionKey label={busyAddMs ? "Adding…" : "Add milestone"} onPress={submitAddMs} />
          </View>
        </View>
      </BottomSheet>
    </View>
  );
}

// The web booking page's Payment Plan tab (CrmBookingDetail.tsx): the plan's name and its Edit (PUT /bookings/:id
// {PaymentPlanId}); the server refuses once money is recorded and rebuilds the schedule otherwise. A plot sale has none.
function BookingPlanPart({ booking: bk, canEdit }: { booking: Row; canEdit: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const plansQ = useQuery({ queryKey: ["crm-payment-plans-for-booking", bk.Id], enabled: open, queryFn: () => {
    const q = new URLSearchParams(Object.entries({ companyId: bk.CompanyId, projectId: bk.ProjectId, blockId: bk.BlockId, unitId: bk.UnitId })
      .filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]));
    return crmGet<Row[]>(`/api/crm/payment-plans?${q}`);
  } });
  const name = bk.IsPlotSale ? "No payment plan — a plot sale is paid as the Booking Amount, then the balance"
    : bk.IsParkingOnly ? (bk.PaymentPlanName || "Parking allotment schedule — Booking Amount, then balance")
    : (bk.PaymentPlanName || "No plan set — 7-stage default schedule");
  const save = async (v: string) => {
    setOpen(false); setBusy(true);
    try {
      const r = await crmSend(`/api/crm/bookings/${bk.Id}`, "PUT", { PaymentPlanId: v === "default" ? null : Number(v) });
      toast.success(r?.milestonesRegenerated ? "Payment Plan updated — milestone schedule regenerated" : "Payment Plan updated");
      ["crm-booking", "crm-booking-payments", "crm-milestones", "crm"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    } catch (e) { toast.error((e as Error).message); }
    setBusy(false);
  };
  return (
    <>
      <Kv label="Plan" value={name} />
      {!bk.IsPlotSale && canEdit ? (
        <View style={{ flexDirection: "row", marginTop: 8 }}><ActionKey outline label={busy ? "Saving…" : "Edit"} onPress={() => setOpen(true)} /></View>
      ) : null}
      {plansQ.error ? <ErrorText error={plansQ.error} /> : null}
      <OptionPickerModal visible={open} title="Payment Plan" loading={plansQ.isLoading} selectedKey={bk.PaymentPlanId != null ? String(bk.PaymentPlanId) : "default"}
        options={[{ key: "default", label: "— Use default milestone schedule —" }, ...(plansQ.data ?? []).filter((p) => p.IsActive).map((p) => ({ key: String(p.Id), label: String(p.PlanName) }))]}
        onSelect={(k) => void save(k)} onClose={() => setOpen(false)} />
    </>
  );
}

const BANK_KEYS: [string, string][] = [["BankName", "Bank Name"], ["BranchName", "Branch Name"], ["AccountNo", "Account Number"], ["IfscCode", "IFSC Code"],
  ["AccountHolderName", "Account Holder Name"], ["PanNo", "PAN (Permanent Account Number)"], ["AadhaarNo", "Aadhaar Number"], ["Occupation", "Occupation"], ["AnnualIncome", "Annual Income"]];
// The web booking page's Bank Details tab: read-only once saved or approved; Edit, then "Verify & Save Bank/KYC Details"
// (PUT /customer-bank-details/application/:id with VerifyBookingStage), after the web's PAN / Aadhaar / IFSC checks.
function BookingBankPart({ applicationId, bookingId, approved, canEdit }: { applicationId: number; bookingId: number; approved: boolean; canEdit: boolean }) {
  const qc = useQueryClient();
  const br = useBrand();
  const q = useQuery({ queryKey: ["crm-app-bank", applicationId], queryFn: () => crmGet<Row>(`/api/crm/customer-bank-details/application/${applicationId}`) });
  const d = q.data;
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = !!(d && (d.BankName || d.AccountNo || d.PanNo));
  const editing = !approved && (form != null || (!saved && canEdit));
  const val = (k: string) => (form ? form[k] : d?.[k] != null ? String(d[k]) : "") ?? "";
  const set = (k: string, v: string) => setForm((f) => ({ ...Object.fromEntries(BANK_KEYS.map(([x]) => [x, d?.[x] != null ? String(d[x]) : ""])), ...(f ?? {}), [k]: v }));
  const save = async () => {
    const f = { ...Object.fromEntries(BANK_KEYS.map(([x]) => [x, d?.[x] != null ? String(d[x]) : ""])), ...(form ?? {}) };
    if (f.PanNo && !/^[A-Z]{5}\d{4}[A-Z]$/i.test(f.PanNo.trim())) return toast.error("PAN must be in the format ABCDE1234F");
    if (f.AadhaarNo && !/^\d{12}$/.test(f.AadhaarNo.trim())) return toast.error("Aadhaar must be exactly 12 digits");
    if (f.IfscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(f.IfscCode.trim())) return toast.error("IFSC must be in the format ABCD0123456");
    setBusy(true);
    try {
      await crmSend(`/api/crm/customer-bank-details/application/${applicationId}`, "PUT", { ...f, VerifyBookingStage: true });
      toast.success("Bank/KYC details verified and saved");
      setForm(null);
      ["crm-app-bank", "crm-booking", "crm-booking-checklist"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      void qc.invalidateQueries({ queryKey: ["crm-booking-checklist", bookingId] });
    } catch (e) { toast.error((e as Error).message); }
    setBusy(false);
  };
  if (q.isLoading) return <ActivityIndicator />;
  if (q.error) return <ErrorText error={q.error} />;
  return (
    <>
      {editing ? BANK_KEYS.map(([k, label]) => (
        <TextField key={k} label={label} value={val(k)} onChangeText={(v) => set(k, k === "PanNo" || k === "IfscCode" ? v.toUpperCase() : v)}
          keyboardType={k === "AnnualIncome" || k === "AadhaarNo" ? "numeric" : undefined} autoCapitalize={k === "PanNo" || k === "IfscCode" ? "characters" : undefined} />
      )) : BANK_KEYS.map(([k, label]) => <Kv key={k} label={label} value={k === "PanNo" ? panDisplay(d?.[k]) : d?.[k] != null && d[k] !== "" ? String(d[k]) : "—"} />)}
      {approved ? <Text style={{ fontSize: 12, color: br.textSecondary, marginTop: 6 }}>Locked — this Booking is Approved. Bank/KYC details can no longer be edited here.</Text> : (
        <View style={{ marginTop: 8, gap: 6 }}>
          {saved && !editing && d?.BookingStageVerifiedAt ? <Kv label={d.BookingStageVerifiedAt ? "Verified" : "Saved"} value={`by ${d.BookingStageVerifiedByName || "—"} on ${new Date(d.BookingStageVerifiedAt).toLocaleString()}`} /> : null}
          <View style={{ flexDirection: "row", gap: 8 }}>
            {editing && canEdit ? <ActionKey label={busy ? "Saving…" : "Verify & Save Bank/KYC Details"} onPress={() => void save()} /> : null}
            {editing && form && saved ? <ActionKey outline label="Cancel" onPress={() => setForm(null)} /> : null}
            {!editing && canEdit ? <ActionKey outline label="Edit" onPress={() => setForm(Object.fromEntries(BANK_KEYS.map(([x]) => [x, d?.[x] != null ? String(d[x]) : ""])))} /> : null}
            {!editing && !canEdit && !saved ? <Text style={{ fontSize: 12, color: br.textSecondary }}>Not saved</Text> : null}
          </View>
        </View>
      )}
    </>
  );
}

// The web's booking exports on Payment Milestones (CrmPaymentMilestones.tsx exportBookingSchedule / exportMoneyTrail).
const SCHEDULE_CSV: CsvColumn<Row>[] = [
  ["#", (m) => m.MilestoneNo], ["Milestone", (m) => m.MilestoneName], ["Due Date", (m) => (m.DueDate ? String(m.DueDate).slice(0, 10) : "")],
  ["Amount Due", (m) => m.AmountDue], ["Adjusted", (m) => m.AmountPaid || 0], ["On Account", (m) => m.HeldOnAccount || 0], ["With Finance", (m) => m.WithFinanceCover || 0],
  ["Balance", (m) => milestoneMissing(m)], ["Demand", (m) => (m.DemandNo ? `${m.DemandStatus} (${m.DemandNo})` : m.DemandStatus || "")], ["Status", (m) => m.Status],
];
const TRAIL_CSV: CsvColumn<Row>[] = [
  ["Date", (r) => (r.date ? String(r.date).slice(0, 10) : "")], ["Documents", (r) => (r.docs?.length ? r.docs.join(" -> ") : r.note || "")],
  ["Milestone", (r) => r.milestone || ""], ["Mode", (r) => r.mode || ""], ["Reference", (r) => r.ref || ""], ["Gross Amount", (r) => r.amount || 0],
  ["Adjusted", (r) => r.settled || 0], ["On Account", (r) => r.held || 0], ["Refunded", (r) => r.refunded || 0], ["Stage", (r) => r.stage || ""],
];
const exportRows = (rows: Row[], cols: CsvColumn<Row>[], file: string) => { void shareCsv(rows, cols, file).catch((e: Error) => toast.error(e.message || "Couldn't export.")); };
function ExportKey({ onPress }: { onPress: () => void }) {
  const br = useBrand();
  return (
    <Tap onPress={onPress} hitSlop={8} accessibilityRole="button" accessibilityLabel="Export to Excel">
      <Download size={16} color={br.accent} />
    </Tap>
  );
}
