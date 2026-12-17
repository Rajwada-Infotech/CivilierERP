// Every CRM list the app shows, in one place: its name and group as the web's CRM menu has them
// (src/components/layout/sidebars/CrmSidebar.ts), the page rights that show it (the same keys the server route
// checks), the route the web page reads, and how one row reads on a card. CrmRegisterScreen draws any of them;
// CrmHubScreen lists the ones the signed-in person may open. Add a list here and it appears in both.
import type { Row } from "@/api/crmApi";
import { useAuth } from "@/auth/AuthContext";
import {
  ArrowRightLeft, Award, Ban, BellRing, Building2, CalendarClock, Car, ClipboardList, FileCheck2, FileMinus, FilePenLine, FileText,
  Flag, Grid3x3, Handshake, HardHat, Hash, KeyRound, Layers, LayoutGrid, ListChecks, Map, Percent, PhoneCall, PhoneIncoming, PlusCircle,
  Receipt, ReceiptIndianRupee, Repeat2, Ruler, ScrollText, ShieldCheck, Ticket, Undo2, UserCog, UserRound, Users, Wallet, Wand2, type LucideIcon,
} from "lucide-react-native";
import { formatCompactINR } from "@/utils/formatCurrency";
import { legalJourney } from "./CrmLegalMilestoneScreen";
import { fmtDate, joinDot, money, words } from "./ui";

export type CrmGroup = "Buyers & Bookings" | "Units & Parking" | "Finance" | "Legal & Possession" | "Brokerage" | "After-Sales" | "Resale" | "Setup";
/** The CRM tab's groups (the web's CRM menu). "Setup" is the header's drawer (the web's Setup menu), not listed here. */
export const CRM_GROUPS: CrmGroup[] = ["Buyers & Bookings", "Units & Parking", "Legal & Possession", "Finance", "Brokerage", "After-Sales", "Resale"];

// ── Possession & Handover rules (the web's src/pages/CRM/CrmPossession.tsx): what holds a booking back, its next step ──
const CERT_ONE = "Occupancy or Completion Certificate";
export const POSS_STAGE_LABEL: Record<string, string> = { NotReady: "Not ready", Checklist: "Checklist", Notice: "Notice", Handover: "Handover", Completed: "Completed", Closed: "Closed" };
export const POSS_CHECKS = [["DocumentationCheck", "Documentation complete", "Documentation"], ["QualityInspectionCheck", "Quality inspection passed", "Quality"], ["UtilityReadinessCheck", "Utilities ready", "Utilities"]] as const;
/** Parking-only, plot and ready / completed bookings (the row's DirectHandover) go from the agreement straight to handover. */
export const possAgreementOk = (r: Row) => !!(r.IsParkingOnly ? r.Gate0_AgreementExecuted : r.Gate1_AfsRegistered);
export const possNeedsCertificate = (r: Row) => !r.IsParkingOnly && !r.IsPlotBooking;
export const possUnit = (r: Row) => r.UnitNo && (r.IsParkingOnly || r.IsPlotBooking ? r.UnitNo : `Unit ${r.UnitNo}`);
const liveHandover = (r: Row) => !!r.HandoverId && r.HandoverStatus !== "Cancelled";
const checksLeft = (r: Row): string[] => [...(r.FullyFunded ? [] : ["Dues"]), ...POSS_CHECKS.filter(([k]) => !r[k]).map(([, , short]) => short)];
const amountBlock = (r: Row): string | undefined => r.AgreementBlocks?.find((e: string) => e.includes("Milestone 1"));
export type PossHold = { step: string; label: string; to: "booking" | "agreement" | "welcome" | "payments" | "certificates"; action: string };
/** The first thing holding the booking back, and where to deal with it. */
export function possHold(r: Row): PossHold | null {
  if (r.BookingStatus !== "Approved") return { step: "approval", label: `Booking awaiting ${BOOKING_STAGE[r.WorkflowStage] ?? "approval"}`, to: "booking", action: "Open Booking" };
  if (!possAgreementOk(r)) {
    const agreement = { to: "agreement" as const, action: "Open Agreement" };
    if (!r.AgreementId) {
      if (!r.WelcomeDone) return { step: "welcome", label: "Welcome call not completed", to: "welcome", action: "Open Welcome Call" };
      if (amountBlock(r)) return { step: "amount", label: "Booking amount not received", to: "payments", action: "Open Payments" };
      if (r.AgreementBlocks?.length) return { step: "executed", label: r.AgreementBlocks[0], to: "booking", action: "Open Booking" };
      return { step: "executed", label: "Agreement not created", to: "agreement", action: "Create Agreement" };
    }
    if (!r.Gate0_AgreementExecuted) return { step: "executed", label: `Agreement is ${r.AgreementStatus}`, ...agreement };
    if (!r.Gate1a_AfsQueryPayment) return { step: "payment", label: "Agreement registration payment not confirmed", ...agreement };
    if (!r.Gate1b_AfsRegistryCompleted) return { step: "registry", label: "Registry visit pending", ...agreement };
    return { step: "registered", label: "Agreement not registered", ...agreement };
  }
  if (!r.Gate2_OcCcReceived) return { step: "certificate", label: `${CERT_ONE} not issued`, to: "certificates", action: "Open Certificates" };
  return null;
}
/** Everything that must be true before possession can start, in the order it happens. */
export const possEligibility = (r: Row): { key: string; label: string; ok: boolean }[] => [
  { key: "approval", label: "Booking approved", ok: r.BookingStatus === "Approved" },
  { key: "welcome", label: "Welcome call completed", ok: !!r.WelcomeDone || !!r.AgreementId },
  { key: "amount", label: "Booking amount received", ok: !!r.AgreementId || (r.BookingStatus === "Approved" && !amountBlock(r)) },
  { key: "executed", label: "Agreement executed", ok: !!r.Gate0_AgreementExecuted },
  ...(r.IsParkingOnly ? [] : [
    { key: "payment", label: "Registration payment confirmed", ok: !!r.Gate1a_AfsQueryPayment },
    { key: "registry", label: "Registry visit completed", ok: !!r.Gate1b_AfsRegistryCompleted },
    { key: "registered", label: "Agreement registered", ok: !!r.Gate1_AfsRegistered },
  ]),
  ...(possNeedsCertificate(r) ? [{ key: "certificate", label: `${CERT_ONE} issued`, ok: !!r.Gate2_OcCcReceived }] : []),
];
export const possHandoverHolds = (r: Row): string[] => [
  !r.DirectHandover && r.NoticeStatus !== "Acknowledged" && "Possession notice not acknowledged",
  !r.FullyFunded && `Balance due of ${money(r.Balance)}`,
  r.NocPending && !r.IsParkingOnly && "NOC still to be issued",
  !r.DirectHandover && r.CheckId && checksLeft(r).length > 0 && "Checklist not complete",
].filter(Boolean) as string[];
/** The booking has reached its handover: notice acknowledged or, with no notice step, its agreement and certificate in place. */
export const possAtHandover = (r: Row): boolean => (r.DirectHandover ? r.Stage === "Handover" : r.NoticeStatus === "Acknowledged");
export function possNextStep(r: Row): { text: string; late?: boolean } {
  switch (r.Stage) {
    case "Closed": return { text: `Booking ${r.BookingStatus}` };
    case "Completed": return { text: "Keys handed over" };
    case "NotReady": return { text: possHold(r)?.label ?? "Ready to start" };
    case "Checklist":
      if (!r.CheckId) return { text: "Start the checklist" };
      if (r.CheckStatus === "Blocked") return { text: "Checklist blocked", late: true };
      return { text: `Pending: ${checksLeft(r).join(", ")}` };
    case "Notice":
      if (!r.NoticeId) return { text: "Create the possession notice" };
      if (r.NoticeStatus === "Draft") return { text: "Send the notice" };
      if (r.NoticeStatus === "Disputed") return { text: "Customer objected to the notice", late: true };
      return r.NoticeOverdue ? { text: "Customer response overdue", late: true } : { text: "Awaiting customer response" };
    case "Handover": {
      if (!liveHandover(r)) { const holds = possHandoverHolds(r); return holds.length ? { text: holds[0], late: !r.FullyFunded } : { text: "Schedule the handover" }; }
      if (r.OpenSnags > 0) return { text: `${r.OpenSnags} snag${r.OpenSnags === 1 ? "" : "s"} to fix`, late: true };
      return { text: r.HandoverStatus === "Scheduled" ? "Start the inspection" : "Complete the handover" };
    }
    default: return { text: "" };
  }
}
type PossState = "done" | "active" | "stopped" | "off";
export const possSteps = (r: Row): { label: string; state: PossState }[] => [
  { label: "Eligibility", state: possAgreementOk(r) && r.Gate2_OcCcReceived ? "done" : r.Stage === "Closed" ? "off" : "active" },
  ...(r.DirectHandover && !r.CheckId ? [] : [{ label: "Checklist", state: (r.CheckStatus === "Ready" ? "done" : r.CheckStatus === "Blocked" ? "stopped" : r.CheckId ? "active" : "off") as PossState }]),
  ...(r.DirectHandover && !r.NoticeId ? [] : [{ label: "Notice", state: (r.NoticeStatus === "Acknowledged" ? "done" : r.NoticeStatus === "Disputed" ? "stopped" : r.NoticeId ? "active" : "off") as PossState }]),
  { label: "Handover", state: r.HandoverStatus === "Completed" ? "done" : liveHandover(r) ? "active" : "off" },
];

/** Where a card goes when tapped. */
export type CrmOpen =
  | { to: "afs-qp"; id: number; title: string }
  | { to: "oc-cc-cert"; cert: Row }
  | { to: "booking"; bookingId: number; title: string }
  /** A booking's payment plan (the web's Payment Milestones record): the booking page showing its money only. */
  | { to: "payment-plan"; bookingId: number; title: string }
  | { to: "customer"; customerId: number; title: string }
  | { to: "ticket"; ticketId: number }
  | { to: "application"; applicationId: number }
  | { to: "document"; path: string; name: string }
  | { to: "construction-updates"; projectId: number; projectName: string }
  | { to: "oc-cc-board" }
  | { to: "cancellation"; cancellationId: number; title: string }
  | { to: "refund"; refundId: number; title: string }
  | { to: "invoice"; invoiceId: number; title: string }
  | { to: "resale"; resaleId: number; title: string }
  | { to: "money-receipt"; receiptId: number; title: string }
  | { to: "brokerage"; brokerageId: number; title: string }
  | { to: "transfer-deed"; deedId: number; title: string }
  | { to: "ownership-change"; changeId: number; title: string }
  | { to: "agreement"; bookingId: number; agreementId?: number; title: string }
  | { to: "sale-deed"; bookingId: number; deedId?: number; title: string }
  | { to: "noc"; bookingId: number; title: string }
  | { to: "mutation"; bookingId: number; title: string }
  | { to: "bank-details"; bookingId: number; row: Row }
  | { to: "possession"; bookingId: number; title: string }
  | { to: "parking-allotment"; allotment: Row }
  | { to: "welcome-call"; bookingId: number; title: string }
  | { to: "on-account"; deposit: Row }
  | { to: "credit-note"; creditNoteId: number; title: string }
  | { to: "unit-change"; changeId: number; title: string }
  | { to: "legal-milestone"; bookingId: number; title: string }
  | { to: "loan-tracking"; bookingId: number; title: string }
  | { to: "booking-amendment"; amendmentId: number; title: string; amendment?: Row }
  | { to: "demand-detail"; milestoneId: number; title: string; demand?: Row }
  | { to: "payment"; bookingId: number; milestoneId?: number; title?: string };

/** Welcome-call outcomes and their words — the web's (src/pages/CRM/welcomeCalls/config.tsx OUTCOMES / OUTCOME_LABEL),
 * the server's list (crmWelcomeCalls.js OUTCOMES). */
export const WELCOME_OUTCOMES = ["Welcomed", "NotReachable", "RequestedCallback", "VoiceMail", "Busy", "SwitchedOff"] as const;
export const OUTCOME_LABEL: Record<string, string> = {
  Welcomed: "Welcomed", NotReachable: "Not reachable", RequestedCallback: "Callback asked", VoiceMail: "Voicemail", Busy: "Busy", SwitchedOff: "Switched off",
};

/** A key on the card that starts a job there (Log call), for staff with that right on one of the pages. */
export interface CardAction {
  label: string; pages: string[]; right: "create" | "edit"; when?: (r: Row) => boolean;
  /** A quieter outline key (the web's line key), not the filled one; `danger` draws it red. */
  outline?: boolean;
  danger?: boolean;
  /** Only for approvers of this Approval Setup module (the web's useCanApprove). */
  approver?: string;
  /** Instead of opening a screen: the web page's own confirm dialog, then its server call and message. */
  dialog?: (r: Row) => ActionDialog;
  /** A server call made at once, no dialog (the web key that just acts), then its message. */
  call?: (r: Row) => { path: string; method: "POST" | "PUT" | "PATCH"; body?: object; done: (res: any) => string };
  to?: (r: Row) => { screen: "CrmWelcomeCall"; params: { bookingId: number; title?: string } } | { screen: "CrmApplicationForm"; params: { applicationId: number } }
    | { screen: "CrmOnAccountAdjust"; params: { deposit: Row } }
    | { screen: "CrmCustomerForm"; params: { lead: { Id: number; LeadUid?: string; CustomerName?: string; Mobile?: string; AltMobile?: string; Email?: string } } }
    | { screen: "CrmBookingNew"; params: { applicationId: number } }
    | { screen: "CrmOcCcBoard"; params: Record<string, never> };
}

/** A web confirm dialog as a sheet: title, a line, label/value rows, a warning, an optional notes box, its two keys. */
export interface ActionDialog {
  title: string; note?: string; rows?: [string, string][]; warn?: string | null; body?: string;
  notes?: { label: string; placeholder: string; key: string; required?: boolean; hint?: string;
    /** What the box opens with (Edit Notes); it may then be saved empty. */
    value?: string };
  /** A plain information line (not a warning). */
  info?: string;
  /** A date picker sent as `key` (YYYY-MM-DD). */
  date?: { label: string; key: string; required?: boolean };
  cancel: string; confirm: string; busy: string; danger?: boolean;
  path: string; method: "POST" | "PATCH" | "PUT";
  /** Sent with the notes box's value (Raise all: the project chosen on the list). */
  send?: Record<string, unknown>;
  done: (res: any) => string;
}

/** A key on the list itself (the web page's band key, e.g. Demands' Raise all), given the project the list is filtered to. */
export interface ListAction {
  label: string; pages: string[]; right: "create" | "edit";
  dialog?: (project: string | null) => ActionDialog;
  /** A key that opens a screen (Customers: Import). */
  screen?: "CrmCustomerImport";
  /** A key that acts at once (no dialog), its busy words and its message. */
  call?: { path: string; method: "POST" | "PUT"; busy: string; done: (res: any) => string };
}

/** The list's "new" key (the web list's own New button), for those with the right. */
export interface CreateAction { label: string; pages: string[]; screen: "CrmCustomerForm" | "CrmApplicationForm" | "CrmRefundNew" | "CrmParkingSale" | "CrmBookingNew" | "CrmCancellationNew" | "CrmNoc" | "CrmAgreement" | "CrmSaleDeed" | "CrmMutation" | "CrmCreditNote" | "CrmBrokerage" | "CrmOwnershipChange" | "CrmTicketNew" | "CrmOcCcCert" | "CrmResaleNew" | "CrmAfsStart"; params?: object }

/** A setup list's add / edit form (the web master's own dialog): POST `path` to add, PUT `path/:Id` to change. The server
 * checks every value, so the form sends what was typed and shows the server's message. */
export interface EditField {
  key: string; label: string; kind: "text" | "number" | "switch" | "date" | "choice"; hint?: string;
  /** For `choice`: the values and their words. */
  options?: { value: string; label: string }[];
  /** For `choice`: more values read from the server, after the fixed ones. */
  optionsFrom?: { path: string; pick: (body: any) => { value: string; label: string }[] };
}
export interface EditForm {
  /** The web's own titles and Add key, when not "New <noun>" / "Edit <noun>"; and the right that adds, when not create. */
  addLabel?: string; addRight?: "create" | "edit";
  pages: string[]; path: string; noun: string; fields: EditField[];
  /** Where a change is saved, when not `path/:Id` (PUT). */
  savePath?: (r: Row) => string;
  /** No "New" key: every row already exists (one per booking). */
  noAdd?: boolean;
  /** What the web sends with a change besides the fields (the record's own project, block, status…). */
  extra?: (r: Row) => Row;
  /** The web's message after saving, from the server's answer. */
  saved?: (res: any) => string;
  /** The web form's own check before saving: a message, or null to save. */
  check?: (vals: Record<string, unknown>) => string | null;
  /** The web page's Delete (DELETE `path/:Id`, the page's delete right): its confirm words, its message, and why it is
   * locked when the record is in use (the server refuses those). */
  del?: { ask: (r: Row) => string; done: string; locked?: (r: Row) => string | null };
}

export interface CrmRegister {
  createAction?: CreateAction;
  editForm?: EditForm;
  key: string;
  /** The web page's path, where it is not /crm/<key> — the server's sent-back counts are keyed by it. */
  webPath?: string;
  label: string;
  /** What the list holds, in a line — under its name on the CRM tab and in the Menu. */
  about: string;
  /** Its icon on the CRM tab and in the Menu. */
  icon: LucideIcon;
  group: CrmGroup;
  /** Shown to anyone with a right on any of these pages (the server route's own rule). */
  pages: string[];
  path: string;
  /** The server pages this list: the search goes to the server (?search=) and the first 200 rows come back. */
  serverSearch?: boolean;
  rows: (body: any) => Row[];
  id: (r: Row) => string;
  title: (r: Row) => string;
  sub: (r: Row) => string;
  status?: (r: Row) => string | null | undefined;
  amount?: (r: Row) => { label: string; value: string } | null;
  lines?: (r: Row) => (string | null | undefined | false)[];
  /** Searched on the phone, for lists the server sends whole. */
  searchIn?: (r: Row) => unknown[];
  open?: (r: Row) => CrmOpen | null;
  /** The buyer's mobile, for the card's Call / WhatsApp keys. Default: the row's Mobile. */
  mobile?: (r: Row) => string | null | undefined;
  /** Initials text for an avatar shown on the card, e.g. the customer's name. */
  avatar?: (r: Row) => string | null | undefined;
  /** The row's date, for the period filter and the date sort (newest first). */
  dateOf?: (r: Row) => string | null | undefined;
  /** The row's amount, for the amount sort. */
  amountOf?: (r: Row) => number | null | undefined;
  /** The row's project, for the project filter. Default: the row's ProjectName. */
  projectOf?: (r: Row) => string | null | undefined;
  /** The card's key — or keys, the first whose `when` holds showing (Demands: Raise, or Undo). */
  cardAction?: CardAction | CardAction[];
  listAction?: ListAction;
  /** The web page's figures band: from the list's own response, or from `path` (a summary route) when given. */
  band?: {
    path?: string;
    figures: (body: any) => { label: string; value: string; note?: string; alert?: boolean }[];
    /** The band's lead figure and its split bar (Demands: balance to collect; overdue / raised / not raised). */
    lead?: (body: any) => { value: string; note: string; bar: { amount: number; tone: "danger" | "accent" | "muted" }[] };
  };
  /** A second list shown on the same page behind a switch (Welcome Calls: "To call" / "History"), so the CRM page
   * lists one item for both. The paired list is not listed on its own. */
  pair?: { key: string; labels: [string, string] };
  empty: string;
}

const list = (b: any): Row[] => (Array.isArray(b) ? b : []);
const unitOf = (r: Row) => joinDot(r.ProjectName, [r.BlockName, r.UnitNo].filter(Boolean).join(" / "));
const toBooking = (r: Row): CrmOpen | null =>
  r.BookingId ? { to: "booking", bookingId: Number(r.BookingId), title: r.BookingNo || "Booking" } : null;
const buyerSearch = (r: Row) => [r.ApplicantName, r.CustomerName, r.Mobile, r.BookingNo, r.UnitNo, r.ProjectName];
/** The web's certificate words (src/constants/crmStatuses.ts CERT_TYPE_LABEL / CERT_STATUS_LABEL). */
export const CERT_TYPE_LABEL: Record<string, string> = { OC: "Occupancy Certificate", CC: "Completion Certificate", "OC+CC": "Occupancy and Completion Certificate" };
export const CERT_STATUS_LABEL: Record<string, string> = { Applied: "Application filed", Received: "Issued" };
/** Who a refund waits on, in the web list's words (CrmRefunds.tsx waitingOn). */
const refundWaitingOn = (r: Row): string => {
  if (r.Status === "Paid") return "Paid";
  if (r.Status === "Withdrawn") return "Withdrawn";
  if (r.NeedsAccount && ["Draft", "Pending", "Rejected"].includes(r.Status)) return "Add the customer's account";
  switch (r.Status) {
    case "Draft": return "CRM: send for approval";
    case "Pending": return r.RejectionNote ? "CRM approver (sent back by Finance)" : "CRM approver";
    case "Rejected": return "CRM: correct and send again";
    case "Approved": case "FinancePending": return "Finance: raise the payout voucher";
    case "FinanceApproved": return "Finance: approve the voucher in Payments";
    default: return r.Status;
  }
};
/** A booking amendment's change and its proposed fields, in the web's words (changeLabel / formatProposedEntries). */
export const amendChange = (r: Row) => `${({ ParkingAllotment: "Parking", ExtraCharge: "Extra charge", CoApplicant: "Co-applicant" } as Record<string, string>)[r.ChangeType] ?? r.ChangeType} · ${r.Action}`;
const AMEND_HIDDEN = ["Reason", "ParkingMasterId", "ParkingSlotId", "ExtraChargeMasterId", "Notes"];
const AMEND_LABEL: Record<string, string> = {
  Description: "Description", MasterChargeName: "Charge type", TargetDescription: "Charge item", Amount: "Base amount", TargetTotalAmount: "Current total", SlotNo: "Slot", TargetSlotNo: "Slot",
  ParkingType: "Parking type", TargetParkingType: "Parking type", Quantity: "Quantity", RateOverride: "Agreed rate", Rate: "Master rate", Charge: "Rate", Name: "Name", TargetName: "Co-applicant",
  Relation: "Relation", TargetRelation: "Relation", Mobile: "Mobile", TargetMobile: "Mobile", Email: "Email", PanNo: "PAN", AadhaarNo: "Aadhaar",
};
export const amendProposed = (r: Row): [string, string][] => {
  let raw: Row = {};
  try { raw = JSON.parse(r.ProposedChange || "{}") as Row; } catch { raw = {}; }
  const out: [string, string][] = [];
  const has = (v: unknown) => v != null && v !== "";
  const add = (label: string, v: unknown) => { if (has(v) && !out.some(([l]) => l === label)) out.push([label, String(v)]); };
  const total = (v: unknown) => { if (v != null && r.Action !== "Add") add("Current total", money(v)); };
  if (r.ChangeType === "ExtraCharge") {
    add("Charge type", raw.MasterChargeName);
    add("Item", raw.Description || raw.TargetDescription || r.TargetExtraDescription);
    if (has(raw.Amount)) add("Amount (excl. GST)", money(raw.Amount));
    total(raw.TargetTotalAmount ?? r.TargetExtraTotalAmount);
  } else if (r.ChangeType === "ParkingAllotment") {
    add("Type", raw.ParkingType || raw.TargetParkingType || r.TargetParkingType);
    add("Slot", raw.SlotNo || raw.TargetSlotNo || r.TargetParkingSlotNo);
    add("Quantity", raw.Quantity);
    const rate = raw.RateOverride ?? raw.Charge ?? raw.Rate;
    if (has(rate)) add(raw.RateOverride != null ? "Agreed rate" : "Rate", money(rate));
    total(raw.TargetTotalAmount ?? r.TargetParkingTotalAmount);
  } else if (r.ChangeType === "CoApplicant") {
    add("Co-applicant", raw.Name || raw.TargetName || r.TargetCoApplicantName);
    add("Relation", raw.Relation || raw.TargetRelation || r.TargetCoApplicantRelation);
    add("Mobile", raw.Mobile || raw.TargetMobile);
  }
  for (const [k, v] of Object.entries(raw)) if (!AMEND_HIDDEN.includes(k) && has(v)) add(AMEND_LABEL[k] || k, ["Amount", "TargetTotalAmount", "RateOverride", "Rate", "Charge"].includes(k) ? money(v) : v);
  return out;
};
/** What a demand still asks for (the web's balanceOf): due less paid. */
export const demandBalance = (r: Row) => Math.max(0, Number(r.AmountDue || 0) - Number(r.AmountPaid || 0));
/** The web Demands page's words (CrmDemands.tsx stateOf, isLocked): paid, or raised and covered by money already in, is locked. */
export const demandState = (r: Row) => (r.DemandStatus === "Paid" ? "Paid" : r.IsOverdue ? "Overdue" : r.DemandStatus === "Demanded" ? "Raised" : "Not raised");
export const demandLocked = (r: Row) => r.DemandStatus === "Paid" || (r.DemandStatus === "Demanded" && Number(r.Missing || 0) <= 0);
export const demandHeld = (r: Row) => Math.max(0, demandBalance(r) - Number(r.Missing || 0));
/** A request's steps as one line, the web's StepBar caption: "Step 3 of 9: Agreement Followup". */
const stepLine = (names: string[], at: number, whole = "") => (at < 0 ? whole : `Step ${at + 1} of ${names.length}: ${names[at]}`);
// The web's step names, in order, with the server's flag for each (agreement/config.tsx STEP_DEFS).
export const AGREEMENT_STEPS: [string, string][] = [["Initialisation", "agrInit"], ["Legal Exec. Assigned", "agrLegal"], ["Agreement Followup", "agrPapers"],
  ["Senior Approval", "agrSenior"], ["Sent to Customer", "agrSent"], ["Customer Approval", "agrCustomer"], ["Date Agreed", "agrDate"],
  ["Execution Follow-ups", "agrExecuted"], ["Registered", "agrRegistered"]];
export const AGREEMENT_STEP_NAMES = AGREEMENT_STEPS.map(([label]) => label);
export const AGREEMENT_STATUS: Record<string, string> = { Draft: "In preparation", Executed: "Executed, to register", Registered: "Registered", Cancelled: "Cancelled" };
const agreementStep = (r: Row): string => {
  if (r.Status === "Registered" || r.Status === "Cancelled") return "";
  const n = AGREEMENT_STEPS.length;
  if (r.Status === "Executed") return `Step ${n} of ${n}: executed, to register`;
  return stepLine(AGREEMENT_STEP_NAMES, AGREEMENT_STEPS.findIndex(([, k], i) => r[`D_${k}`] !== 1 && (i === 0 || r[`D_${AGREEMENT_STEPS[i - 1][1]}`] === 1)), "Complete");
};
/** What a sale deed still needs (salesDeed/config.tsx DEED_ALERTS, the server's A_ flags). */
const DEED_ALERTS: [string, string][] = [["overdue", "Overdue"], ["recheck", "Customer asked for a recheck"], ["noLegal", "No legal executive"], ["director", "Waiting for the director"],
  ["toSend", "Senior-approved, not sent"], ["stampDuty", "Stamp duty to confirm"], ["toRegister", "Executed, to register"]];
const deedAlerts = (r: Row) => DEED_ALERTS.filter(([k]) => r[`A_${k}`] === 1).map(([, l]) => l).join(" · ");
export const DEED_STEPS = ["Draft Setup", "Legal Assigned", "Draft Docs", "Senior Approve", "Customer Review", "Director Approve", "Stamp Duty", "Execution", "Registered"];
/** The web's words for an agreement's open points (agreement/config.tsx AGREEMENT_ALERTS). */
const agreementAlerts = (r: Row): string => {
  const gone = r.BookingStatus === "Cancelled", draft = r.Status === "Draft";
  const today = new Date(new Date().toDateString());
  return [
    gone && r.Status !== "Cancelled" && r.Status !== "Registered" && "Booking cancelled, agreement still open",
    draft && r.CustomerApprovalStatus === "RecheckRequested" && "Customer asked for a recheck",
    draft && r.AgreementDate && new Date(String(r.AgreementDate).slice(0, 10)) < today && "Signing date passed, not executed",
    draft && r.LegalExecutiveId == null && !gone && "No legal executive",
    draft && r.ProposedDateStatus === "PendingCompanyReview" && "Customer proposed a date: our reply",
    draft && r.SeniorApprovalStatus === "Approved" && !r.SentToCustomerAt && !gone && "Senior-approved, not sent to customer",
    r.Status === "Executed" && !gone && "Executed, to register",
  ].filter(Boolean).join(" · ");
};
/** A credit note's kind and state (creditNotes/config.tsx kindOf, KIND, NoteMark). */
export const CREDIT_NOTE_REQUEST: Record<string, string> = { Draft: "Being prepared", Pending: "Waiting for approval", Rejected: "Sent back" };
export const creditNoteKind = (r: Row): string => (CREDIT_NOTE_REQUEST[r.Status] ? "Awaiting approval" : r.Status === "Cancelled" ? "Cancelled"
  : r.Status === "TimeBarred" ? "Past deadline" : r.DocType === "CreditNote" ? "On invoice" : "On advance");
export const creditNoteStatus = (r: Row): string => (r.Status === "TimeBarred" ? "Past deadline" : CREDIT_NOTE_REQUEST[r.Status] ?? r.Status);
/** A receipt's state (CrmMoneyReceipts.tsx receiptState): receipts need no CRM approval, only Finance's. */
export const receiptState = (r: Row): string => (r.Status === "Bounced" ? "Bounced" : r.Status === "Approved" ? "Approved by Finance"
  : r.ReceivedPaymentId == null ? "Not sent to Finance" : "Pending with Finance");
/** An invoice's type and state (invoices/config.tsx typeLabel, InvoiceMark). */
export const invoiceType = (v: unknown) => String(v || "").replace(/([a-z])([A-Z])/g, (_m, a, c) => `${a} ${String(c).toLowerCase()}`);
export const invoiceState = (r: Row) => (r.Status === "Void" ? "Void" : "Issued");
/** A brokerage's state (CrmBrokerage.tsx BrokeragePill) and its Finance payment. */
export const brokerageHandoffFailed = (r: Row) => r.Status === "Approved" && !r.FinancePaymentId;
export const brokerageState = (r: Row): string => (r.IsLocked ? "Locked" : r.Status === "Approved" ? "With Finance" : r.Status);
export const trancheText = (r: Row): string => (r.TrancheLabel === "Full" || (r.UnlockGate == null && r.MilestoneNo == null) ? "Full payout"
  : r.UnlockGate === "Agreement" ? `${r.TrancheLabel || "Agreement"} — on agreement executed` : r.UnlockGate === "Booking" ? `${r.TrancheLabel || "Booking"} — on booking amount paid`
  : `Milestone ${r.MilestoneNo}${r.MilestoneName ? ` — ${r.MilestoneName}` : ""}`);
const brokerageFinance = (r: Row): string => (r.IsLocked ? "Unlocks at agreement" : r.Status === "Pending" ? "Awaiting approval" : r.Status === "Paid" ? `Paid ${money(r.TotalPaid)}`
  : brokerageHandoffFailed(r) ? "Hand-off failed" : r.FinancePaymentId ? joinDot(r.FinancePaymentDocNo || `#${r.FinancePaymentId}`, r.FinancePaymentStatus) : "");
/** Unit change, transfer deed, ownership change and cancellation states, in the web's words. */
export const UNIT_CHANGE_STATUS: Record<string, string> = { Draft: "Application in progress", Pending: "Awaiting approval", Approved: "Being carried out",
  MovingMoney: "Money on its way", Failed: "Stopped part-way" };
export const DEED_STATUS: Record<string, string> = { Draft: "Papers", UnderReview: "Legal Head", LegalApproved: "To the parties", WithParties: "With the parties",
  PartiesApproved: "Signing date", DateApproved: "Stamp duty", Executed: "Registry" };
export const OWNERSHIP_STATUS: Record<string, string> = { Draft: "Being prepared", Pending: "Waiting for approval", Rejected: "Sent back", Approved: "Owner changed" };
export const cancellationStatus = (s: string) => (s === "FinancePending" ? "With Finance" : s);
export const loanStatus = (s: string) => (s === "NotApplied" ? "Not applied" : s === "Closed" ? "Closed (previous owner)" : s);
/** A booking's money and where it waits (CrmBooking.tsx bookingMoney, stageNote). */
const bookingMoney = (r: Row) => {
  const grand = Number(r.GrandTotal) > 0 ? Number(r.GrandTotal) : [r.TotalValue, r.UnitGstAmount, r.ParkingTotal, r.ExtraChargesTotal].reduce((s, v) => s + (Number(v) || 0), 0);
  const cleared = Number(r.TotalCleared) || 0, onAcc = Number(r.ApprovedOnAccount) || 0;
  return { grand, cleared, onAcc, due: Math.max(0, Math.round((grand - cleared - onAcc) * 100) / 100) };
};
const BOOKING_STAGE: Record<string, string> = { Review: "Data Review", MarketingHeadApproval: "Marketing Head Approval", DirectorApproval: "Director Approval", Confirmed: "Confirmed" };
const bookingStageNote = (r: Row) => (r.Status !== "Pending" ? null
  : r.WorkflowStage && r.WorkflowStage !== "Review" ? `Waiting: ${BOOKING_STAGE[r.WorkflowStage] || "approval"}` : r.ReadyForApprovalAt ? "Ready for Marketing Head approval" : "In Data Review");
/** A mutation's state and what it waits on (CrmMutation.tsx statusText, mutationNext). */
export const MUTATION_STATUS: Record<string, string> = { Applied: "With the authority", QueryRaised: "Query raised" };
export const mutationNext = (r: Row): string => {
  const need = Number(r.DocsRequired) || 0, ok = Number(r.DocsVerified) || 0, ready = need > 0 && ok >= need;
  if (r.Status === "Approved") return joinDot(`New khata ${r.NewKhataNo || ""} issued`.replace("  ", " "), r.ApprovedDate && fmtDate(r.ApprovedDate));
  if (r.Status === "QueryRaised") return ready ? "Documents corrected: resubmit to the authority" : `Authority raised a query: correct the documents (${ok} of ${need} verified)`;
  return !need ? "Request the mutation application form" : !ready ? `Verify the documents (${ok} of ${need} verified)` : "Waiting for the authority to issue the new khata";
};
/** A cancellation's deduction, taken only if the customer takes a refund (CrmCancellations.tsx deductionOf / netOf). */
export const cancelMoney = (r: Row) => {
  const paid = Number(r.AmountPaidTillDate || 0), charge = Math.round(paid * Number(r.DeductionPercent || 0)) / 100;
  return { charge, net: Math.max(0, Math.round((paid - charge) * 100) / 100) };
};
/** An NOC's issuer and what it waits on (CrmNoc.tsx typeText, nocNext). */
export const nocNext = (r: Row): string => (r.Status === "Issued" ? `Issued${r.IssuedDate ? ` on ${fmtDate(r.IssuedDate)}` : ""}: the handover can go ahead once the possession notice is acknowledged`
  : r.Status === "Approved" ? (r.NocType === "Bank" ? `Hand the certificate over (${r.BankName || "the lender"} releases its charge), then mark it issued` : "Hand the certificate over, then mark it issued") : r.Status === "Rejected" ? "Rejected in approval: see why in Approval, then send it again"
  : "Waiting for an approver (Approval Inbox, or Approval below)");
export const nocType = (r: Row) => (r.NocType === "Bank" ? "Bank" : "Developer");
/** An application's state, property and value (CrmApplication.tsx statusCell, appProperty, appValue): once it has a live
 * booking it reads "Booked", or "In Approval" until the booking is approved. */
const applicationStatus = (r: Row): string => (r.Stage === "Converted" ? (r.BookingStatus === "Approved" ? "Booked" : "In Approval")
  : r.Stage === "NotConverted" && r.BookingNo ? r.BookingStatus || "Booking closed" : r.Status);
const hasBookingRecord = (r: Row) => r.Stage === "Converted" || !!r.BookingNo;
const applicationProperty = (r: Row) => (hasBookingRecord(r) ? { project: r.BookingProjectName, unit: r.BookingUnitNo }
  : r.IsParkingOnly ? { project: r.InterestedProject || r.ProjectMasterName, unit: r.ParkingHoldSlots ? `Parking · ${r.ParkingHoldSlots}` : "Parking Only" }
  : { project: r.InterestedProject || r.ProjectMasterName, unit: r.PlotNames || r.PreferredUnitName || joinDot(r.BhkPreference, r.PropertyType) || r.UnitTypeFromMaster });
const applicationValue = (r: Row) => (hasBookingRecord(r) ? Number(r.BookingGrandTotal ?? r.BookingTotalValue) || 0 : 0);
/** A lead's budget as the web writes it (CrmLeads.tsx lakh, formatBudget). */
const lakh = (n: number) => (n >= 1e7 ? `₹${(n / 1e7).toFixed(2)} Cr` : `₹${(n / 1e5).toFixed(1)} L`);
const leadBudget = (r: Row) => [r.BudgetMin, r.BudgetMax].filter(Boolean).map((n) => lakh(Number(n))).join(" – ");
const plural = (n: unknown, word: string) => `${Number(n) || 0} ${word}${Number(n) === 1 ? "" : "s"}`;
// Reminder Setup's words, as the web page has them (CrmReminderSetup.tsx START_LABEL, CHANNEL_LABEL, describeWhen).
const REMINDER_START: Record<string, string> = { BookingDate: "booking date", DueDate: "due date", DemandDate: "demand date" };
const REMINDER_CHANNEL: Record<string, string> = { App: "Customer app", Portal: "Customer portal", SMS: "SMS", WhatsApp: "WhatsApp", Email: "E-mail" };
function reminderWhen(r: Row) {
  const start = REMINDER_START[r.StartFrom] || r.StartFrom;
  const off = Number(r.OffsetDays) || 0;
  const first = off === 0 ? `On the ${start}` : `${Math.abs(off)} day${Math.abs(off) === 1 ? "" : "s"} ${off > 0 ? "after" : "before"} the ${start}`;
  const every = r.RepeatEveryDays === 1 ? "every day" : `every ${r.RepeatEveryDays} days`;
  return first + (r.RepeatEveryDays ? `, then ${every}${r.MaxTimes ? ` (at most ${r.MaxTimes} times)` : " while pending"}` : ", once");
}
const stepName = (s: any) => (s == null ? "" : typeof s === "string" ? s : s.label ?? s.name ?? s.title ?? "");

export const CRM_REGISTERS: CrmRegister[] = [
  // ── Buyers & Bookings ──────────────────────────────────────────────────────
  {
    key: "leads", about: "Handed over from Sales Automation", icon: UserRound, label: "Leads", group: "Buyers & Bookings", pages: ["crm-leads"], path: "/api/crm/leads",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.CustomerName || r.LeadUid, sub: (r) => joinDot(r.LeadUid, r.Mobile),
    lines: (r) => [
      joinDot([r.BhkPreference, r.PropertyType].filter(Boolean).join(" "), r.PreferredLocation, leadBudget(r)),
      joinDot(r.SourceType, r.ChannelPartnerName, r.SalespersonName),
      r.CustomerId && (r.LatestApplicationNo || (Number(r.ApplicationCount) > 0 && `${r.ApplicationCount} Application(s)`)),
      fmtDate(r.DateGenerated),
    ],
    searchIn: (r) => [r.CustomerName, r.Mobile, r.LeadUid, r.CustomerNo],
    open: (r) => (r.CustomerId ? { to: "customer", customerId: Number(r.CustomerId), title: r.CustomerName } : null),
    status: (r) => (r.CustomerId ? r.CustomerNo || "Customer" : "Waiting for Customer"),
    // A lead no customer carries yet: make the customer from it (the server refuses a lead already used).
    cardAction: {
      label: "Create customer", pages: ["crm-customers"], right: "create", when: (r) => !r.CustomerId,
      to: (r) => ({ screen: "CrmCustomerForm", params: { lead: { Id: Number(r.Id), LeadUid: r.LeadUid, CustomerName: r.CustomerName, Mobile: r.Mobile, AltMobile: r.AltMobile, Email: r.Email } } }),
    },
    dateOf: (r) => r.DateGenerated, projectOf: () => null,
    empty: "No leads handed over to the CRM.",
  },
  {
    createAction: { label: "New customer", pages: ["crm-customers"], screen: "CrmCustomerForm" },
    // The web Customers page's Import (CrmCustomerImportDialog), from the converted leads.
    listAction: { label: "Import", pages: ["crm-customers"], right: "create", screen: "CrmCustomerImport" },
    key: "customers", about: "Everyone who has applied or booked", icon: Users, label: "Customers", group: "Buyers & Bookings", pages: ["crm-customers"], path: "/api/crm/customers",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.CustomerName, sub: (r) => joinDot(r.CustomerNo, r.Mobile, r.LeadUid && `from ${r.LeadUid}`),
    status: (r) => (r.IsActive === false ? "Inactive" : null),
    avatar: (r) => r.CustomerName,
    mobile: (r) => r.Mobile,
    // The web's columns: contact, KYC, place, projects, billing mode, applications, registered.
    lines: (r) => [
      joinDot(r.Email || "No email", [r.CurrentCity || r.PermanentCity, r.CurrentState || r.PermanentState].filter(Boolean).join(", ")),
      joinDot(r.PanNo ? `PAN ${r.PanNo}` : "Missing PAN", r.AadhaarNo ? `UID ${r.AadhaarNo}` : "No Aadhaar"),
      `Projects: ${String(r.ProjectNames ?? "").split("|").filter(Boolean).join(", ") || "None yet"}`,
      joinDot(r.InvoiceMode === "Invoice" ? "Invoice" : "Non-invoice", plural(r.ApplicationCount, "application"), `Registered ${fmtDate(r.CreatedAt)}`),
    ],
    searchIn: (r) => [r.CustomerName, r.Mobile, r.CustomerNo, r.Email, r.PanNo, r.ProjectNames],
    open: (r) => ({ to: "customer", customerId: Number(r.Id), title: r.CustomerName }),
    dateOf: (r) => r.CreatedAt, projectOf: () => null,
    empty: "No customers yet.",
  },
  {
    createAction: { label: "New application", pages: ["crm-applications"], screen: "CrmApplicationForm" },
    key: "applications", about: "Applications for a unit or plot", icon: FileCheck2, label: "Applications", group: "Buyers & Bookings", pages: ["crm-applications"], path: "/api/crm/applications?includeConverted=1",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.ApplicationNo, r.Mobile),
    avatar: (r) => r.ApplicantName,
    mobile: (r) => r.Mobile,
    status: applicationStatus,
    amount: (r) => (applicationValue(r) ? { label: "Value", value: money(applicationValue(r)) } : null),
    lines: (r) => {
      const p = applicationProperty(r), v = applicationValue(r), cleared = Number(r.BookingCleared) || 0;
      return [
        joinDot(p.project, p.unit || "Property not selected", !hasBookingRecord(r) && r.RatePerSqFt && `₹${Number(r.RatePerSqFt).toLocaleString("en-IN")}/sqft`),
        joinDot(`Applied ${fmtDate(r.DateOfApply || r.CreatedAt)}`, r.AssigneeName || "Unassigned"),
        r.BookingNo && joinDot(`Booking ${r.BookingNo}`, r.BookingDate && fmtDate(r.BookingDate)),
        v > 0 && `${money(cleared)} cleared · ${Math.min(100, Math.round((cleared / v) * 100))}%`,
        r.UnitChangeNo && `Unit change ${r.UnitChangeNo}`,
        r.Status === "Pending" && r.Stage === "InProcess" && r.UnitUnavailableForBooking ? "Unit unavailable — re-pick a unit" : null,
      ];
    },
    searchIn: (r) => [r.ApplicantName, r.Mobile, r.ApplicationNo, r.InterestedProject, r.InterestedUnit, r.BookingNo, applicationStatus(r)],
    // An application opens itself (its steps); once it has a booking, the booking.
    // The web opens the application itself, also once it became a booking (its booking is a key inside).
    open: (r) => ({ to: "application", applicationId: Number(r.Id) }),
    dateOf: (r) => r.DateOfApply || r.CreatedAt, amountOf: applicationValue, projectOf: (r) => applicationProperty(r).project,
    cardAction: [
      {
        // The web's retry key (CrmApplication.tsx canCreateBooking): a booking is normally made on submit.
        label: "Create booking", pages: ["crm-applications"], right: "edit",
        when: (r) => r.Status === "Pending" && r.Stage !== "Converted" && !r.UnitUnavailableForBooking && !r.UnitChangeNo
          && !!(r.PreferredUnitId != null || r.PreferredUnitIdsCsv || r.PreferredPlotIdsCsv || r.IsParkingOnly),
        call: (r) => ({ path: `/api/crm/applications/${r.Id}/create-booking`, method: "POST", done: (d) => `Booking ${d?.booking?.BookingNo || "created"} — payment milestones auto-generated` }),
      },
    ],
    empty: "No applications yet.",
  },
  {
    createAction: { label: "New booking", pages: ["crm-bookings"], screen: "CrmBookingNew" },
    key: "bookings", about: "Booked units and plots", icon: ClipboardList, label: "Bookings", group: "Buyers & Bookings", pages: ["crm-bookings"], path: "/api/crm/bookings?includeCancelled=1",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName || r.BookingNo, sub: (r) => joinDot(r.BookingNo, fmtDate(r.BookingDate)),
    avatar: (r) => r.ApplicantName,
    status: (r) => r.Status,
    amount: (r) => ({ label: "Value", value: money(bookingMoney(r).grand) }),
    lines: (r) => {
      const m = bookingMoney(r);
      return [
        joinDot(r.ProjectName, [r.UnitNo, r.BlockName, r.FloorName].filter(Boolean).join(" / "), r.AreaSqFt && `${r.AreaSqFt} sq ft`),
        m.grand > 0 && joinDot(`${money(m.cleared)} cleared`, m.onAcc > 0 && `${money(m.onAcc)} on account`, m.due > 0 && `${money(m.due)} due`),
        bookingStageNote(r),
        r.IsFrozen && (r.FreezeReason ? `Frozen: ${r.FreezeReason}` : "Frozen"),
      ];
    },
    searchIn: (r) => [...buyerSearch(r), r.BlockName, r.Status],
    open: (r) => ({ to: "booking", bookingId: Number(r.Id), title: r.BookingNo }),
    dateOf: (r) => r.BookingDate, amountOf: (r) => bookingMoney(r).grand,
    empty: "No bookings yet.",
  },
  {
    // The web's call queue (crmWelcomeCalls.js GET /queue): approved bookings still waiting for their welcome call.
    key: "welcome-calls", about: "Approved bookings waiting for their call", icon: PhoneCall, label: "Welcome Calls", group: "Buyers & Bookings", pages: ["crm-welcome-calls"], path: "/api/crm/welcome-calls/queue",
    rows: list, id: (r) => String(r.BookingId),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.ProjectName, r.UnitNo),
    status: (r) => (r.LastOutcome ? OUTCOME_LABEL[r.LastOutcome] ?? r.LastOutcome : "Not called"),
    lines: (r) => [
      r.LastCallDate ? `Last call ${fmtDate(r.LastCallDate)}` : r.BookingDate && `Booked ${fmtDate(r.BookingDate)}`,
      r.NextCallDate && `Next call ${fmtDate(r.NextCallDate)}`,
      Number(r.ConsecutiveNonReached) > 1 && `${r.ConsecutiveNonReached} calls in a row not reached`,
    ],
    dateOf: (r) => r.NextCallDate || r.BookingDate,
    searchIn: (r) => [...buyerSearch(r), r.LastOutcome],
    open: (r) => (r.BookingId ? { to: "welcome-call" as const, bookingId: Number(r.BookingId), title: r.ApplicantName || "Welcome Call" } : null),
    mobile: (r) => r.Mobile,
    cardAction: { label: "Log call", pages: ["crm-welcome-calls"], right: "create", to: (r) => ({ screen: "CrmWelcomeCall", params: { bookingId: Number(r.BookingId), title: r.ApplicantName } }) },
    pair: { key: "call-history", labels: ["To call", "History"] },
    empty: "No bookings waiting for a welcome call.",
  },
  {
    key: "customer-bank-details", about: "KYC and bank details per booking", icon: FileText, label: "Customer Bank Details", group: "Buyers & Bookings", pages: ["crm-customer-bank-details"], path: "/api/crm/customer-bank-details",
    // The web page's table (CrmCustomerBankDetails.tsx): KYC Complete / Pending, financing, welcome call; a row opens Bank and KYC.
    rows: list, id: (r) => String(r.BookingId),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.ProjectName, r.UnitNo),
    status: (r) => (r.IsComplete ? "Complete" : "Pending"),
    lines: (r) => [
      r.Mobile,
      joinDot(`Financing: ${r.FinancingType === "LoanFinanced" ? "Loan" : r.FinancingType === "SelfFunded" ? "Self-funded" : "—"}`,
        `Welcome call: ${r.LastCallOutcome === "Welcomed" ? "Welcomed" : "Not yet"}`),
    ],
    searchIn: (r) => [r.ApplicantName, r.BookingNo, r.ProjectName, r.Mobile],
    open: (r) => (r.BookingId ? { to: "bank-details", bookingId: Number(r.BookingId), row: r } : null),
    mobile: (r) => r.Mobile,
    empty: "No bank details on file.",
  },
  {
    key: "booking-amendments", about: "Amendments to booking terms", icon: FilePenLine, label: "Booking Amendments", group: "Buyers & Bookings", pages: ["crm-bookings"], path: "/api/crm/booking-amendments",
    // The web page (CrmBookingAmendments.tsx): the change, what it proposes, the reason, who asked, the review; Approve /
    // Reject with its dialog for approvers (crm-booking-amendment) with the edit right — PUT /:id/approve | /:id/reject.
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.BookingNo, sub: (r) => joinDot(r.ApplicantName, r.ProjectName, r.UnitNo),
    status: (r) => r.Status,
    lines: (r) => [
      amendChange(r),
      amendProposed(r).map(([k, v]) => `${k}: ${v}`).join(" · "),
      r.Reason && `Reason: ${r.Reason}`,
      `Requested by ${joinDot(r.RequestedByName || "—", r.RequestedAt && fmtDate(r.RequestedAt))}`,
      r.ReviewedByName && `by ${r.ReviewedByName} · ${fmtDate(r.ReviewedAt)}`,
      r.ReviewNotes,
    ],
    searchIn: (r) => [r.ApplicantName, r.BookingNo, r.Status, r.UnitNo, r.ProjectName],
    open: (r) => ({
      to: "booking-amendment" as const,
      amendmentId: Number(r.Id),
      title: `${r.BookingNo || "Amendment"} · ${amendChange(r)}`,
      amendment: r,
    }),
    dateOf: (r) => r.RequestedAt,
    cardAction: ["approve", "reject"].map((action): CardAction => ({
      label: action === "approve" ? "Approve" : "Reject", pages: ["crm-bookings"], right: "edit", approver: "crm-booking-amendment",
      outline: action === "reject", danger: action === "reject", when: (r) => r.Status === "Pending",
      dialog: (r) => ({
        title: `${action === "approve" ? "Approve Amendment" : "Reject Amendment"} · ${r.BookingNo}`,
        rows: [["Change", amendChange(r)], ["Customer", r.ApplicantName], ["Unit", r.UnitNo || "—"],
          ...(amendProposed(r).length ? amendProposed(r).map(([k, v]) => [k, String(v ?? "—")] as [string, string]) : [["Proposed change", "No extra field details recorded."] as [string, string]])],
        body: r.Reason ? `Reason: ${r.Reason}` : undefined,
        info: action === "approve" ? "Approving applies the change immediately and recalculates open booking payment milestones." : undefined,
        notes: { label: `Review notes ${action === "approve" ? "(optional)" : "(required)"}`, placeholder: "Notes for this decision", key: "Notes", required: action === "reject" },
        cancel: "Cancel", confirm: action === "approve" ? "Approve and apply" : "Reject", busy: "Working…", danger: action === "reject",
        path: `/api/crm/booking-amendments/${r.Id}/${action}`, method: "PUT",
        done: () => (action === "approve" ? "Amendment approved and applied" : "Amendment rejected"),
      }),
    })),
    empty: "Nothing waiting for a decision.",
  },
  {
    key: "unit-changes", about: "Requests to swap to a different unit", icon: ArrowRightLeft, label: "Unit Changes", group: "Buyers & Bookings", pages: ["crm-bookings"], path: "/api/crm/bookings/unit-changes?status=All&pageSize=200",
    rows: (b) => (Array.isArray(b) ? b : list(b?.rows)), id: (r) => String(r.Id),
    title: (r) => r.CustomerName, sub: (r) => joinDot(r.RequestNo, r.Mobile),
    status: (r) => UNIT_CHANGE_STATUS[r.Status] ?? r.Status,
    amount: (r) => (r.TargetEstimateAtRequest != null ? { label: "New price", value: money(r.TargetEstimateAtRequest) } : null),
    lines: (r) => [
      `From ${joinDot(r.SourceBookingNo, r.SourceProjectName, r.SourceUnitName)}`,
      `To ${joinDot(r.TargetBookingNo || "New booking on approval", r.TargetProjectName, r.TargetUnitName)}`,
      joinDot(r.ClearedAtRequest != null && `Received ${money(Number(r.ClearedAtRequest || 0) + Number(r.AvailableCreditAtRequest || 0))}`, r.CreatedAt && `Raised ${fmtDate(r.CreatedAt)}`),
    ],
    searchIn: (r) => [r.CustomerName, r.Mobile, r.RequestNo, r.SourceBookingNo, r.TargetBookingNo, r.Status],
    open: (r) => ({ to: "unit-change" as const, changeId: Number(r.Id), title: r.CustomerName || r.RequestNo || "Unit Change" }),
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.CreatedAt,
    empty: "No unit change requests.",
  },
  {
    key: "call-history", about: "Welcome calls made", icon: PhoneIncoming, label: "Call History", group: "Buyers & Bookings", pages: ["crm-welcome-calls"], path: "/api/crm/welcome-calls",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.ProjectName, r.UnitNo),
    status: (r) => (r.Outcome ? OUTCOME_LABEL[r.Outcome] ?? r.Outcome : null),
    lines: (r) => [
      joinDot(`Called ${fmtDate(r.CallDate)}`, r.CalledByName),
      r.NextCallDate && `Next call ${fmtDate(r.NextCallDate)}`,
      r.Notes,
    ],
    dateOf: (r) => r.CallDate,
    searchIn: (r) => [...buyerSearch(r), r.Outcome, r.CalledByName],
    open: (r) => (r.BookingId ? { to: "welcome-call" as const, bookingId: Number(r.BookingId), title: r.ApplicantName || r.BookingNo || "Welcome Call" } : null),
    mobile: (r) => r.Mobile,
    empty: "No welcome calls logged.",
  },
  // ── Finance ────────────────────────────────────────────────────────────────
  {
    key: "payment-milestones", webPath: "/crm/payments", about: "Each booking's plan: due, collected, to collect", icon: ClipboardList, label: "Payment Milestones", group: "Finance",
    pages: ["crm-payments"], path: "/api/crm/payments/ledger?focus=all",
    rows: list, id: (r) => String(r.BookingId),
    title: (r) => r.ApplicantName || r.BookingNo, sub: (r) => joinDot(r.BookingNo, r.UnitNo, r.ProjectName),
    status: (r) => (r.Closed ? r.BookingStatus : Number(r.OverdueAmount) > 0 ? "Overdue" : Number(r.ToCollect) > 0 ? "Due" : "Paid"),
    amount: (r) => ({ label: "To collect", value: money(r.ToCollect) }),
    lines: (r) => [
      `${money(r.Collected)} collected of ${money(r.TotalDue)} (${Math.round(Number(r.CollectedPct) || 0)}%)`,
      Number(r.OverdueAmount) > 0 && `${money(r.OverdueAmount)} overdue · ${r.DaysLate} days late`,
      Number(r.WithFinance) > 0 && `${money(r.WithFinance)} with Finance`,
      r.AssignedToName && `Handled by ${r.AssignedToName}`,
    ],
    searchIn: buyerSearch, amountOf: (r) => Number(r.ToCollect),
    open: (r) => ({ to: "payment-plan" as const, bookingId: Number(r.BookingId), title: `Payments — ${r.BookingNo || r.ApplicantName || "Booking"}` }),
    mobile: (r) => r.Mobile,
    empty: "No bookings with a payment plan.",
  },
  {
    key: "demands", about: "Milestones demanded from buyers", icon: ReceiptIndianRupee, label: "Demands", group: "Finance", pages: ["crm-payments"], path: "/api/crm/payments/demands?view=all",
    rows: (b) => list(b?.demands), id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.ProjectName, r.UnitNo),
    status: demandState,
    amount: (r) => ({ label: "Amount", value: money(r.AmountDue) }),
    lines: (r) => [
      joinDot(`${r.MilestoneNo}. ${r.MilestoneName}`, r.DemandNo || "No demand yet"),
      joinDot(r.DueDate ? `Due ${fmtDate(r.DueDate)}` : "No due date", r.IsOverdue ? r.DaysOverdue != null && `${r.DaysOverdue} days late` : r.DemandRaisedOn && `Raised ${fmtDate(r.DemandRaisedOn)}`),
      (r.ReceiptNos || r.InvoiceNo || r.DemandStatus === "Paid") && joinDot(r.ReceiptNos, r.InvoiceNo || (r.NonInvoice ? "Final invoice only" : "Not invoiced")),
      joinDot(`Balance ${Number(r.Missing) > 0 ? money(r.Missing) : "Nil"}`, demandHeld(r) > 0 && `${money(demandHeld(r))} on account`, demandLocked(r) && "Locked"),
    ],
    searchIn: (r) => [...buyerSearch(r), r.MilestoneName, r.DemandNo, demandState(r), r.ReceiptNos, r.InvoiceNo],
    open: (r) => ({ to: "demand-detail" as const, milestoneId: Number(r.Id), demand: r, title: r.DemandNo || r.MilestoneName || "Demand" }),
    dateOf: (r) => r.DueDate,
    amountOf: (r) => r.AmountDue,
    mobile: (r) => r.Mobile,
    // The web band (CrmDemands.tsx MoneyBand figures), from the list's summary.tabs.
    band: {
      lead: (b) => {
        const t = b?.summary?.tabs ?? {};
        const f = (k: string) => t[k] ?? { count: 0, amount: 0 };
        const all = f("overdue").count + f("pending").count + f("demanded").count + f("paid").count;
        return {
          value: `₹${formatCompactINR(f("overdue").amount + f("pending").amount + f("demanded").amount)}`,
          note: `balance to collect · ${all - f("paid").count} open milestones`,
          bar: [{ amount: f("overdue").amount, tone: "danger" }, { amount: f("demanded").amount, tone: "accent" }, { amount: f("pending").amount, tone: "muted" }],
        };
      },
      figures: (b) => {
      const t = b?.summary?.tabs ?? {};
      const f = (k: string) => t[k] ?? { count: 0, amount: 0 };
      const ms = (n: number) => `${n} milestone${n === 1 ? "" : "s"}`;
      return [
        { label: "Overdue", value: `₹${formatCompactINR(f("overdue").amount)}`, note: ms(f("overdue").count), alert: f("overdue").count > 0 },
        { label: "Raised, awaiting payment", value: `₹${formatCompactINR(f("demanded").amount)}`, note: ms(f("demanded").count) },
        { label: "Not raised", value: `₹${formatCompactINR(f("pending").amount)}`, note: ms(f("pending").count) },
        { label: "Paid", value: `₹${formatCompactINR(f("paid").amount)}`, note: ms(f("paid").count) },
      ];
    } },
    // The web Demands page's Raise all, Raise and Undo keys and dialogs (CrmDemands.tsx), the same routes (crmPayments.js).
    listAction: {
      label: "Raise all", pages: ["crm-payments"], right: "edit",
      dialog: (project) => ({
        title: "Raise all eligible demands",
        note: `Raises a demand for every milestone that is due, or has no due date, and still has a balance, in the project chosen on the list${project ? "" : " (none chosen: every project you can see)"}. Milestones not yet due, raised or paid are skipped.`,
        notes: { label: "Only this milestone (optional)", placeholder: "e.g. Slab completion", key: "milestoneName" },
        cancel: "Cancel", confirm: "Raise all", busy: "Raising…",
        path: "/api/crm/payments/demands/bulk", method: "POST", send: { projectName: project || undefined },
        done: (b) => `Raised ${b.raised} demand${b.raised !== 1 ? "s" : ""}${b.skipped ? ` · ${b.skipped} already raised` : ""}${b.errors?.length ? ` · ${b.errors.length} error(s)` : ""}`,
      }),
    },
    cardAction: [
      {
        label: "Raise", pages: ["crm-payments"], right: "edit", when: (r) => r.DemandStatus === "Pending" && demandBalance(r) > 0,
        dialog: (r) => ({
          title: "Raise payment demand", note: "Gives it a demand number and notifies the assigned staff.",
          rows: [
            ["Booking", `${r.BookingNo}${r.ProjectName ? ` · ${r.ProjectName}` : ""} · ${r.UnitNo}`],
            ["Customer", r.ApplicantName], ["Milestone", `#${r.MilestoneNo} ${r.MilestoneName}`],
            ["Amount", money(demandBalance(r))], ["Due date", fmtDate(r.DueDate)],
          ],
          warn: r.IsOverdue ? `This milestone is ${r.DaysOverdue} days overdue.` : null,
          notes: { label: "Notes (optional)", placeholder: "Any remarks for this demand…", key: "Notes" },
          cancel: "Cancel", confirm: "Raise demand", busy: "Raising…",
          path: `/api/crm/payments/${r.Id}/demand`, method: "POST", done: (res) => `Demand raised: ${res?.DemandNo}`,
        }),
      },
      {
        label: "Undo", pages: ["crm-payments"], right: "edit", outline: true, when: (r) => r.DemandStatus === "Demanded" && Number(r.Missing) > 0,
        dialog: (r) => ({
          title: `Undo demand ${r.DemandNo}?`,
          body: `It goes back to "Not raised" for ${r.ApplicantName} (${r.MilestoneName}) and its demand number is cleared.`,
          cancel: "Keep it", confirm: "Undo demand", busy: "Reverting…", danger: true,
          path: `/api/crm/payments/${r.Id}/demand/undo`, method: "PATCH", done: () => "Demand withdrawn — the milestone is back to not raised",
        }),
      },
    ],
    empty: "No demands.",
  },
  {
    key: "money-receipts", about: "Receipts for money received", icon: ListChecks, label: "Money Receipts", group: "Finance", pages: ["crm-money-receipts"], path: "/api/crm/money-receipts", serverSearch: true,
    rows: (b) => list(b?.rows), id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.UnitNo, r.ProjectName),
    avatar: (r) => r.ApplicantName,
    status: receiptState,
    amount: (r) => ({ label: "Amount", value: money(r.Amount) }),
    lines: (r) => [
      joinDot(r.ReceiptNo, fmtDate(r.ReceivedDate)),
      joinDot(r.PaymentMode, r.ChequeNo || r.TransactionRef, r.RPDocNo),
      r.Status === "Bounced" && r.BouncedReason,
    ],
    // The web's row keys: Bounce while the receipt is not with Finance yet; Put back once the payment came good.
    cardAction: [
      { label: "Bounce", outline: true, danger: true, pages: ["crm-money-receipts"], right: "edit", when: (r) => r.Status === "Pending" && r.ReceivedPaymentId == null,
        dialog: (r) => ({
          title: `Bounce ${r.ReceiptNo}?`, note: joinDot(money(r.Amount), r.PaymentMode, r.ChequeNo && `cheque ${r.ChequeNo}`),
          notes: { label: "Reason *", placeholder: "Why this receipt bounced…", key: "reason", required: true },
          cancel: "Cancel", confirm: "Bounce receipt", busy: "Bouncing…", danger: true,
          path: `/api/crm/money-receipts/${r.Id}/bounce`, method: "PUT", done: () => `${r.ReceiptNo} marked as bounced`,
        }) },
      { label: "Put back", outline: true, pages: ["crm-money-receipts"], right: "edit", when: (r) => r.Status === "Bounced" && r.ReceivedPaymentId == null,
        call: (r) => ({ path: `/api/crm/money-receipts/${r.Id}/resubmit`, method: "PUT", done: () => `${r.ReceiptNo} put back` }) },
    ],
    open: (r) => ({ to: "money-receipt" as const, receiptId: Number(r.Id), title: r.ReceiptNo || "Money Receipt" }),
    // The web band key (CrmMoneyReceipts.tsx sendStuck): receipts of approved bookings that never reached Finance.
    listAction: { label: "Send stuck receipts to Finance", pages: ["crm-money-receipts"], right: "edit",
      call: { path: "/api/crm/money-receipts/sweep-pending", method: "POST", busy: "Sending…",
        done: (d) => (d.processed === 0 && d.failed === 0 ? "Nothing stuck: every approved booking's receipt is with Finance."
          : `Sent ${d.processed} receipt(s) to Finance.${d.failed ? ` ${d.failed} failed.` : ""}`) } },
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.ReceivedDate, amountOf: (r) => r.Amount,
    empty: "No money receipts yet. One is made automatically for every payment received.",
  },
  {
    key: "on-account", about: "Payments held before they are adjusted", icon: Wallet, label: "On Account", group: "Finance", pages: ["crm-payments"], path: "/api/crm/payments/on-account", serverSearch: true,
    rows: (b) => list(b?.deposits), id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.ReceiptNo || "Pending", r.BookingNo, r.ProjectName, r.UnitNo),
    // The web's figures (CrmOnAccount.tsx), from GET /on-account/summary.
    band: { path: "/api/crm/payments/on-account/summary", figures: (s) => {
      const util = s && s.TotalReceived > 0 ? Math.round((s.TotalApplied / s.TotalReceived) * 100) : 0;
      return [
        { label: "Received", value: money(s?.TotalReceived), note: `${s?.TotalCount ?? 0} deposits${s?.BouncedCount ? ` · ${s.BouncedCount} bounced` : ""}` },
        { label: "Applied", value: money(s?.TotalApplied), note: `${s?.AppliedCount ?? 0} fully applied` },
        { label: "Available", value: money(s?.TotalAvailable), note: `${(s?.UnappliedCount ?? 0) + (s?.PartialCount ?? 0)} open · ${money(s?.UnappliedBalance ?? 0)} unapplied` },
        { label: "Utilisation", value: `${util}%`, note: `${money(s?.PartialBalance ?? 0)} left on partly applied` },
      ];
    } },
    // The web's marks (CrmOnAccount.tsx DepositMark).
    status: (r) => (r.Status === "PartiallyApplied" ? "Partly applied" : r.Status),
    // The web's Adjust key and dialog (AdjustDialog): open deposits with money left, for the edit right on Payments.
    cardAction: {
      label: "Adjust", outline: true, pages: ["crm-payments"], right: "edit",
      when: (r) => r.Status !== "Applied" && r.Status !== "Bounced" && Number(r.AvailableBalance) > 0,
      to: (r) => ({ screen: "CrmOnAccountAdjust", params: { deposit: r } }),
    },
    amount: (r) => ({ label: "Available", value: money(r.AvailableBalance) }),
    lines: (r) => [
      joinDot(`Received ${money(r.Amount)}`, `Applied ${money(r.AppliedAmount)}`),
      joinDot(fmtDate(r.ReceivedDate), r.PaymentMode, r.DepositBankName),
    ],
    open: (r) => ({ to: "on-account" as const, deposit: r }),
    dateOf: (r) => r.ReceivedDate, amountOf: (r) => r.AvailableBalance,
    mobile: (r) => r.Mobile,
    empty: "Nothing held on account.",
  },
  {
    key: "invoices", about: "Tax invoices raised on bookings", icon: Receipt, label: "Invoices", group: "Finance", pages: ["crm-invoices"], path: "/api/crm/invoices",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.InvoiceNo, sub: (r) => joinDot(r.ApplicantName, r.BookingNo, r.UnitNo),
    status: invoiceState,
    amount: (r) => ({ label: "Amount", value: money(r.Amount) }),
    lines: (r) => [
      joinDot(fmtDate(r.InvoiceDate), invoiceType(r.InvoiceType), r.ProjectName),
      `Taxable value ${money(r.TaxableValue)} · GST ${money(r.GstAmount)}`,
      joinDot(r.DemandNos && `Demand ${r.DemandNos}`, r.ReceiptNos && `Receipt ${r.ReceiptNos}`),
      Number(r.CreditedAmount) > 0 && `−${money(r.CreditedAmount)} credited${r.CreditNoteNos ? ` · ${r.CreditNoteNos}` : ""}`,
      r.Status === "Void" && r.VoidReason && `Void reason: ${r.VoidReason}`,
    ],
    searchIn: (r) => [r.InvoiceNo, r.ApplicantName, r.BookingNo, r.UnitNo, r.InvoiceType, r.Status],
    open: (r) => ({ to: "invoice" as const, invoiceId: Number(r.Id), title: r.InvoiceNo || "Invoice" }),
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.InvoiceDate, amountOf: (r) => r.Amount,
    empty: "No invoices.",
  },
  {
    key: "credit-notes", about: "GST credit notes issued to buyers", icon: FileMinus, label: "Credit Notes", group: "Finance", pages: ["crm-refunds"], path: "/api/crm/refunds/gst-notes",
    createAction: { label: "New credit note", pages: ["crm-refunds"], screen: "CrmCreditNote" },
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.CustomerName, sub: (r) => joinDot(r.BookingNo, r.Property, r.ProjectName),
    status: creditNoteStatus,
    amount: (r) => ({ label: "Amount", value: money(r.TotalAmount) }),
    lines: (r) => [
      joinDot(r.DocNo || CREDIT_NOTE_REQUEST[r.Status] || "Certificate", r.DocDate && fmtDate(r.DocDate), creditNoteKind(r)),
      joinDot((r.AgainstRef || r.RefundNo) && `Against ${r.AgainstRef || r.RefundNo}`, r.AgainstDate && fmtDate(r.AgainstDate)),
      `Taxable value ${money(r.TaxableValue)} · GST ${money(r.GstAmount)}${r.GstRate != null ? ` (${Number(r.GstRate)}%)` : ""}`,
      r.DeadlineDate && creditNoteKind(r) === "On invoice" && `Declare by ${fmtDate(r.DeadlineDate)}`,
      r.CancelApprovalStatus === "Pending" && "Cancellation asked",
    ],
    searchIn: (r) => [r.DocNo, r.CustomerName, r.BookingNo, r.Property, r.ProjectName, r.AgainstRef, r.RefundNo, creditNoteStatus(r)],
    open: (r) => ({ to: "credit-note" as const, creditNoteId: Number(r.Id), title: r.DocNo || r.CustomerName || "Credit Note" }),
    dateOf: (r) => r.DocDate || r.CreatedAt, amountOf: (r) => r.TotalAmount,
    empty: "No credit notes.",
  },
  {
    key: "refunds", about: "Refund requests and payouts", icon: Undo2, label: "Refunds", group: "Finance", pages: ["crm-refunds"], path: "/api/crm/refunds",
    // The web list's columns (CrmRefunds.tsx COLS): who it waits on, net payout, source, RERA due; New Refund for creators.
    createAction: { label: "New Refund", pages: ["crm-refunds"], screen: "CrmRefundNew" },
    rows: (b) => (Array.isArray(b) ? b : list(b?.rows)), id: (r) => String(r.Id),
    title: (r) => r.CustomerName ?? r.ApplicantName, sub: (r) => joinDot(r.RefundNo, r.BookingNo, r.UnitNo, r.ProjectName),
    status: (r) => refundWaitingOn(r),
    amount: (r) => ({ label: "Net payout", value: money(r.NetAmount) }),
    lines: (r) => [
      Number(r.DeductionAmount) > 0 && `${money(r.GrossAmount)} less ${r.DeductionPercent}%`,
      joinDot({ CancellationHeldCredit: "Cancelled booking", OverpaymentOnAccount: "Overpayment", Manual: "Manual" }[r.SourceType as string] ?? r.SourceType, r.CancellationNo),
      r.RefundDueDate && r.Status !== "Paid" && `RERA due ${fmtDate(r.RefundDueDate)} · ${r.IsOverdue ? `${Math.abs(r.DaysRemaining)} days overdue` : `${r.DaysRemaining} days left`}`,
    ],
    searchIn: (r) => [r.RefundNo, r.CustomerName, r.ApplicantName, r.Mobile, r.BookingNo, r.UnitNo, r.Status],
    open: (r) => ({ to: "refund" as const, refundId: Number(r.Id), title: r.RefundNo || r.BookingNo || "Refund" }),
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.RequestedAt || r.CreatedAt, amountOf: (r) => r.NetAmount,
    empty: "No refunds yet. Cancelling a booking makes a draft refund; one can also be raised for an overpayment.",
  },
  {
    key: "loan-tracking", webPath: "/crm/loan-details", about: "Home loan and bank co-ordination", icon: Wallet, label: "Home Loan Tracking", group: "Finance", pages: ["crm-loan-details"], path: "/api/crm/loan-summary",
    rows: list, id: (r) => String(r.BookingId),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.UnitNo, r.ProjectName),
    status: (r) => loanStatus(r.SanctionStatus),
    amount: (r) => (r.LoanAmount ? { label: "Sanctioned", value: money(r.LoanAmount) } : null),
    lines: (r) => [
      `Booking value ${money(r.TotalValue)}`,
      joinDot(r.BankName, r.BranchName),
      (Number(r.DisbursedAmount) > 0 || r.SanctionStatus === "Disbursed") && `Disbursed (actual) ${money(r.DisbursedAmount)}`,
      r.SanctionStatus === "Disbursed" && Number(r.LoanAmount) > 0 && Math.abs(Number(r.DisbursedAmount || 0) - Number(r.LoanAmount)) > 1 && "Sanctioned and disbursed amounts don't match — check with Accounts",
      r.RmName && `Bank RM ${joinDot(r.RmName, r.RmContact)}`,
    ],
    searchIn: (r) => [r.ApplicantName, r.BookingNo, r.UnitNo, r.BankName, r.SanctionStatus, r.LoanAccountNo],
    open: (r) => (r.BookingId ? { to: "loan-tracking" as const, bookingId: Number(r.BookingId), title: r.ApplicantName || r.BookingNo || "Loan Tracking" } : null),
    mobile: (r) => r.Mobile,
    amountOf: (r) => r.LoanAmount,
    empty: "No home loan records.",
  },
  {
    // The web Refunds page's "Re-booking credits" (RebookingCredits): held credit moved onto the customer's new booking.
    key: "rebooking-credits", about: "Held credit moved onto a new booking", icon: ArrowRightLeft, label: "Re-booking Credits", group: "Finance",
    pages: ["crm-refunds"], path: "/api/crm/refunds/rebooking-transfers", webPath: "/crm/refunds#rebooking",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.CustomerName, sub: (r) => joinDot(r.FromBookingNo, r.CancellationNo),
    status: (r) => (r.Status === "Applied" ? "Applied to the booking" : r.Status === "Rejected" ? "Not applied"
      : r.IsCrossCompany && r.FundTransferStatus === "Draft" ? "Fund transfer not sent" : r.IsCrossCompany ? `Fund transfer ${r.FundTransferStatus || "pending"}` : r.Status),
    amount: (r) => ({ label: "Amount", value: money(r.Amount) }),
    lines: (r) => [
      `Moved to ${joinDot(r.ToBookingNo, r.ToProjectName, r.ToUnitNo)}${r.IsCrossCompany ? " · another company" : ""}`,
      r.FundTransferNo,
      joinDot(fmtDate(r.CreatedAt), r.CreatedByName),
    ],
    searchIn: (r) => [r.CustomerName, r.FromBookingNo, r.ToBookingNo, r.CancellationNo, r.FundTransferNo],
    dateOf: (r) => r.CreatedAt, amountOf: (r) => r.Amount,
    cardAction: [
      { label: "Send Fund Transfer", pages: ["crm-refunds"], right: "edit",
        when: (r) => !!r.IsCrossCompany && r.Status === "PendingTransfer" && r.FundTransferStatus === "Draft",
        call: (r) => ({ path: `/api/crm/refunds/rebooking-transfer/${r.Id}/submit-fund-transfer`, method: "PUT", done: (d) => d?.message || "Fund transfer sent for approval" }) },
      { label: "Check Ledger", outline: true, pages: ["crm-refunds"], right: "edit", when: (r) => r.Status === "Applied",
        call: (r) => ({ path: `/api/crm/refunds/rebooking-transfer/${r.Id}/retry-ledger`, method: "PUT", done: (d) => d?.message || "Ledger entries are up to date" }) },
    ],
    empty: "None.",
  },
  // ── Legal & Possession ─────────────────────────────────────────────────────
  {
    key: "legal-milestones", about: "Legal step tracker per booking", icon: ListChecks, label: "Legal Milestones", group: "Legal & Possession", pages: ["crm-legal-milestones"], path: "/api/crm/legal-milestones",
    rows: (b) => (Array.isArray(b) ? b : list(b?.rows)), id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.UnitNo, r.ProjectName),
    // The web's columns (CrmLegalMilestones.tsx COLS): track rule, the phases open now, what can be done now, how much is done.
    status: (r) => { const j = legalJourney(r); return j.done ? "Complete" : j.now.length ? "Action Open" : "Blocked / Waiting"; },
    amount: (r) => { const j = legalJourney(r); return { label: `${j.doneCount}/${j.totalCount} done`, value: `${j.pct}%` }; },
    lines: (r) => {
      const j = legalJourney(r);
      return [
        joinDot(r.NocResolvedType === "Bank" ? "Home loan" : "Self-funded", j.handoverFirst ? "Handover before Deed" : "Ready / Parallel", j.needsOcCc && r.OcCcReceived !== 1 && "No OC/CC"),
        ...(j.now.length ? j.now : [j.text]),
      ];
    },
    searchIn: (r) => [r.ApplicantName, r.BookingNo, r.UnitNo, r.AgreementNo, r.ProjectName],
    open: (r) => (r.BookingId ? { to: "legal-milestone" as const, bookingId: Number(r.BookingId), title: r.ApplicantName || r.BookingNo || "Legal Milestones" } : null),
    dateOf: (r) => r.UpdatedAt || r.CreatedAt,
    empty: "No legal milestone records.",
  },
  {
    createAction: { label: "Draft Agreement", pages: ["crm-agreements"], screen: "CrmAgreement" },
    key: "agreements", about: "Agreement to sell records", icon: ScrollText, label: "Agreement", group: "Legal & Possession", pages: ["crm-agreements"], path: "/api/crm/agreements",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(`${r.AgreementNo}${r.VersionNo > 1 ? ` v${r.VersionNo}` : ""}`, r.BookingNo),
    avatar: (r) => r.ApplicantName,
    status: (r) => AGREEMENT_STATUS[r.Status] ?? r.Status,
    amount: (r) => (r.GrandTotal ? { label: "Value", value: money(r.GrandTotal) } : null),
    lines: (r) => [
      joinDot(r.ProjectName, r.UnitNo),
      r.LegalExecutiveName || "No legal executive",
      agreementStep(r),
      agreementAlerts(r),
    ],
    searchIn: (r) => [r.AgreementNo, r.ApplicantName, r.BookingNo, r.UnitNo, r.ProjectName, r.Status],
    open: (r) => (r.BookingId ? { to: "agreement" as const, bookingId: Number(r.BookingId), agreementId: Number(r.Id), title: r.AgreementNo || r.ApplicantName || "Agreement" } : null),
    dateOf: (r) => r.AgreementDate, amountOf: (r) => r.GrandTotal,
    empty: "No agreements.",
  },
  {
    // The web's AFS Query Payment page (CrmAfsQueryPayment.tsx): stamp duty and registration fee tracker, Pending →
    // Info Sent (send paperwork) → Confirmed (payment received). Page right: crm-afs-query-payment.
    key: "afs-query-payment", about: "Stamp duty and registration fee tracker", icon: CalendarClock, label: "AFS Query Payment",
    group: "Legal & Possession", pages: ["crm-afs-query-payment"], path: "/api/crm/afs-query-payment",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.AfsQPNo, r.AgreementNo, r.BookingNo, r.UnitNo),
    status: (r) => r.Status === "InfoSent" ? "Info Sent" : r.Status,
    amount: (r) => (r.RequiredAmount ? { label: "Required", value: money(r.RequiredAmount) } : null),
    lines: (r) => [
      Number(r.StampDuty) > 0 && `Stamp ${money(r.StampDuty)} + Reg. fee ${money(r.RegistrationFee)}`,
      r.InfoSentAt && `Info sent ${fmtDate(r.InfoSentAt)}`,
      r.ConfirmedAt && `Confirmed ${fmtDate(r.ConfirmedAt)}`,
    ],
    searchIn: (r) => [r.ApplicantName, r.AfsQPNo, r.BookingNo, r.AgreementNo, r.UnitNo, r.Mobile],
    // A row opens its record (the web's detail dialog: fees, Send to Customer, Confirm Payment Received).
    open: (r) => ({ to: "afs-qp" as const, id: Number(r.Id), title: r.AfsQPNo || "AFS Query Payment" }),
    createAction: { label: "Start Registration Fee Tracker", pages: ["crm-afs-query-payment"], screen: "CrmAfsStart", params: { kind: "qp" } },
    mobile: (r) => r.Mobile, dateOf: (r) => r.CreatedAt, amountOf: (r) => r.RequiredAmount,
    empty: "No AFS query payment records.",
  },
  {
    // The web's AFS Registry page (CrmAfsRegistry.tsx): sub-registrar appointment tracker, Pending →
    // Scheduled (set date) → Completed (mark done). Page right: crm-afs-registry.
    key: "afs-registry", about: "Sub-registrar appointment tracker", icon: CalendarClock, label: "AFS Registry",
    group: "Legal & Possession", pages: ["crm-afs-registry"], path: "/api/crm/afs-registry",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.AfsRegNo, r.AgreementNo, r.BookingNo, r.UnitNo),
    status: (r) => r.Status,
    lines: (r) => [
      r.ScheduledDate && `Appointment ${fmtDate(r.ScheduledDate)}`,
      r.AfsRegistrationNo && `Reg. no. ${r.AfsRegistrationNo}`,
      r.CompletedDate && `Completed ${fmtDate(r.CompletedDate)}`,
    ],
    searchIn: (r) => [r.ApplicantName, r.AfsRegNo, r.BookingNo, r.AgreementNo, r.UnitNo, r.AfsRegistrationNo, r.Mobile],
    open: (r) => (r.BookingId ? { to: "agreement" as const, bookingId: Number(r.BookingId), title: r.AgreementNo || r.ApplicantName || "Agreement" } : null),
    mobile: (r) => r.Mobile, dateOf: (r) => r.ScheduledDate || r.CreatedAt,
    createAction: { label: "Start AFS Registry", pages: ["crm-afs-registry"], screen: "CrmAfsStart", params: { kind: "registry" } },
    // The web's row keys and dialogs (CrmAfsRegistry.tsx): Schedule (Pending) and Mark Completed (Scheduled).
    cardAction: [
      { label: "Schedule", pages: ["crm-afs-registry"], right: "edit", when: (r) => r.Status === "Pending",
        dialog: (r) => ({
          title: "Schedule Registry",
          date: { label: "Appointment Date *", key: "ScheduledDate", required: true },
          cancel: "Cancel", confirm: "Save", busy: "Saving…",
          path: `/api/crm/afs-registry/${r.Id}/schedule`, method: "PUT", done: () => "Scheduled",
        }),
      },
      { label: "Mark Completed", pages: ["crm-afs-registry"], right: "edit", when: (r) => r.Status === "Scheduled",
        dialog: (r) => ({
          title: "Mark Registry Completed",
          date: { label: "Completed Date", key: "CompletedDate" },
          info: "After confirming, switch to the Agreement tab and Mark as Registered.",
          cancel: "Cancel", confirm: "Confirm Completed", busy: "Saving…",
          path: `/api/crm/afs-registry/${r.Id}/complete`, method: "PUT",
          done: () => "Registry completed. Next: Mark Registered on the agreement, with the registration no. and date.",
        }),
      },
    ],
    empty: "No AFS registry records.",
  },
  {
    createAction: { label: "Request NOC", pages: ["crm-noc"], screen: "CrmNoc" },
    key: "noc", about: "No Objection Certificates", icon: ShieldCheck, label: "NOC (Org & Bank)", group: "Legal & Possession", pages: ["crm-noc"], path: "/api/crm/noc",
    rows: (b) => (Array.isArray(b) ? b : list(b?.rows)), id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.NocNo, r.BookingNo, r.UnitNo),
    status: (r) => r.Status,
    lines: (r) => [
      joinDot(r.ProjectName, r.NocType === "Bank" ? `Bank${r.BankName ? `: ${r.BankName}` : ""}` : "Developer"),
      nocNext(r),
    ],
    amount: (r) => (r.NocType === "Bank" && r.LoanAmount ? { label: "Loan amount", value: money(r.LoanAmount) } : null),
    searchIn: (r) => [r.NocNo, r.ApplicantName, r.BookingNo, r.UnitNo, r.NocType, r.Status, r.ProjectName],
    open: (r) => (r.BookingId ? { to: "noc" as const, bookingId: Number(r.BookingId), title: r.NocNo || r.ApplicantName || "NOC" } : null),
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.CreatedAt,
    empty: "No NOC yet. Request one once a booking's Agreement for Sale is registered.",
  },
  {
    key: "oc-cc", about: "Occupancy and completion certificates by project", icon: Award, label: "Occupancy & Completion", group: "Legal & Possession", pages: ["crm-oc-cc"], path: "/api/crm/oc-cc",
    // The web page (CrmOcCc.tsx): each certificate's type, scope, status and what it means for possession; a row opens
    // it (Edit / Mark as Issued), and File Application records a new one — the web's form, checks and messages.
    createAction: { label: "File Application", pages: ["crm-oc-cc"], screen: "CrmOcCcCert" },
    rows: list, id: (r) => String(r.Id),
    title: (r) => CERT_TYPE_LABEL[r.CertType] ?? r.CertType, sub: (r) => joinDot(r.ProjectName, r.BlockName ? `Block ${r.BlockName}` : "Entire project"),
    status: (r) => CERT_STATUS_LABEL[r.Status] ?? r.Status,
    lines: (r) => [
      r.Status === "Received" ? "Cleared for possession" : "Not cleared for possession",
      joinDot(r.ApplicationDate && `Applied ${fmtDate(r.ApplicationDate)}`, r.Status === "Received" && r.ReceivedDate && `Issued ${fmtDate(r.ReceivedDate)}`, r.CertificateNo),
      r.IssuedBy,
      Number(r.BookingsAwaitingPossession) > 0 && (r.Status === "Received" ? `${r.BookingsAwaitingPossession} can go on to the Pre-Possession check` : `${r.BookingsAwaitingPossession} on hold at Pre-Possession until this is issued`),
    ],
    searchIn: (r) => [r.ProjectName, r.BlockName, r.CertType, r.Status, r.CertificateNo, r.IssuedBy],
    mobile: () => null,
    open: (r) => ({ to: "oc-cc-cert" as const, cert: r }),
    dateOf: (r) => r.ApplicationDate,
    cardAction: [
      {
        label: "View Board", pages: ["crm-oc-cc"], right: "edit", outline: true,
        to: () => ({ screen: "CrmOcCcBoard", params: {} }),
      },
    ],
    empty: "No OC/CC records.",
  },
  {
    key: "possession", about: "Checklist, notice and handover", icon: KeyRound, label: "Possession & Handover", group: "Legal & Possession",
    pages: ["crm-pre-possession", "crm-possession-notice", "crm-handover"], path: "/api/crm/pre-possession/board", serverSearch: true,
    rows: (b) => list(b?.rows), id: (r) => String(r.BookingId),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.ProjectName, r.BlockName && `Block ${r.BlockName}`, possUnit(r)),
    status: (r) => POSS_STAGE_LABEL[r.Stage] ?? r.Stage,
    amount: (r) => (Number(r.Balance) > 0 ? { label: "Balance due", value: money(r.Balance) } : null),
    lines: (r) => [
      `Next step: ${possNextStep(r).text}`,
    ],
    open: (r) => (r.BookingId ? { to: "possession" as const, bookingId: Number(r.BookingId), title: r.ApplicantName || r.BookingNo || "Possession" } : null),
    amountOf: (r) => r.Balance,
    mobile: (r) => r.Mobile,
    empty: "No bookings on the possession board.",
  },
  {
    createAction: { label: "New Sale Deed", pages: ["crm-sales-deed"], screen: "CrmSaleDeed" },
    key: "sales-deed", about: "Sale deed and registration records", icon: FileText, label: "Sale Deed", group: "Legal & Possession", pages: ["crm-sales-deed"], path: "/api/crm/sales-deed",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.DeedNo, r.BookingNo),
    avatar: (r) => r.ApplicantName,
    status: (r) => r.Status,
    amount: (r) => (r.DeedValue ? { label: "Deed value", value: money(r.DeedValue) } : null),
    lines: (r) => [
      joinDot(r.ProjectName, r.UnitNo),
      r.LegalExecutiveName || "No legal executive",
      r.Status !== "Registered" && r.Status !== "Cancelled" && stepLine(DEED_STEPS, Number(r.StepIndex ?? 0) < DEED_STEPS.length ? Number(r.StepIndex ?? 0) : -1, "Complete"),
      deedAlerts(r),
      r.RegistrationDeadline && r.Status !== "Registered" && `Register by ${fmtDate(r.RegistrationDeadline)}`,
    ],
    searchIn: (r) => [r.DeedNo, r.ApplicantName, r.BookingNo, r.UnitNo, r.ProjectName, r.Status],
    open: (r) => (r.BookingId ? { to: "sale-deed" as const, bookingId: Number(r.BookingId), deedId: Number(r.Id), title: r.DeedNo || r.ApplicantName || "Sale Deed" } : null),
    dateOf: (r) => r.CreatedAt,
    empty: "No sale deeds yet. One is made once a booking's agreement is registered.",
  },
  {
    createAction: { label: "New Mutation", pages: ["crm-mutation"], screen: "CrmMutation" },
    key: "mutation", about: "Property mutation after sale deed", icon: UserCog, label: "Property Mutation", group: "Legal & Possession", pages: ["crm-mutation"], path: "/api/crm/mutation",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.UnitNo, r.ProjectName),
    status: (r) => MUTATION_STATUS[r.Status] ?? r.Status,
    lines: (r) => [
      mutationNext(r),
      joinDot(r.MutationNo, r.DeedNo && `Sale deed ${r.DeedNo}`),
    ],
    amount: (r) => (r.MutationFee ? { label: "Fee", value: money(r.MutationFee) } : null),
    searchIn: (r) => [r.ApplicantName, r.BookingNo, r.UnitNo, r.DeedNo, r.RegistrationNo, r.Status],
    open: (r) => (r.BookingId ? { to: "mutation" as const, bookingId: Number(r.BookingId), title: r.ApplicantName || r.BookingNo || "Mutation" } : null),
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.CreatedAt,
    empty: "No mutation records.",
  },
  // ── Units & Parking ────────────────────────────────────────────────────────
  {
    // Opens UnitMatrixScreen (custom nav in CrmHubScreen), not CrmRegisterScreen.
    key: "unit-matrix", about: "All units with availability status", icon: Grid3x3, label: "Unit Matrix", group: "Units & Parking", pages: ["crm-unit-matrix"], path: "/api/unit-matrix",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.UnitName, sub: (r) => joinDot(r.ProjectName, r.BlockName, r.FloorNo != null && `Floor ${r.FloorNo}`),
    status: (r) => !r.IsActive ? "Blocked" : r.LockBookingNo ? "Booked" : r.LockHoldId ? "On Hold" : "Available",
    lines: (r) => [
      joinDot(r.UnitType, r.UnitKind, r.AreaSqFt && `${r.AreaSqFt} sq ft`),
      r.LockBookingNo && `Booking: ${r.LockBookingNo}`,
    ],
    searchIn: (r) => [r.UnitName, r.ProjectName, r.BlockName, r.UnitType, r.UnitKind, r.LockBookingNo],
    open: (r) => (r.LockBookingId ? { to: "booking", bookingId: Number(r.LockBookingId), title: r.LockBookingNo || "Booking" } : null),
    projectOf: (r) => r.ProjectName,
    empty: "No units found.",
  },
  {
    // Opens ParkingMatrixScreen (custom nav in CrmHubScreen), not CrmRegisterScreen.
    key: "parking-matrix", about: "Parking slots with availability status", icon: Car, label: "Parking Matrix", group: "Units & Parking", pages: ["crm-parking-matrix"], path: "/api/parking-matrix",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.SlotNo, sub: (r) => joinDot(r.ProjectName, r.BlockName, r.ParkingType),
    status: (r) => !r.IsActive ? "Blocked" : r.LockBookingNo ? "Booked" : r.LockHoldId ? "On Hold" : "Available",
    lines: (r) => [
      r.LockBookingNo && `Booking: ${r.LockBookingNo}`,
    ],
    searchIn: (r) => [r.SlotNo, r.ProjectName, r.BlockName, r.ParkingType, r.LockBookingNo],
    open: (r) => (r.LockAllotmentBookingId ? { to: "booking", bookingId: Number(r.LockAllotmentBookingId), title: r.LockBookingNo || "Booking" } : null),
    projectOf: (r) => r.ProjectName,
    empty: "No parking slots found.",
  },
  {
    createAction: { label: "New Parking Sale", pages: ["crm-parking-booking"], screen: "CrmParkingSale" },
    key: "parking-booking", about: "Parking allotted to bookings", icon: Car, label: "Parking Booking", group: "Units & Parking", pages: ["crm-parking-booking"], path: "/api/crm/parking",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.ProjectName, r.BlockName ? `Block ${r.BlockName}` : "Any block"),
    avatar: (r) => r.ApplicantName,
    // The web's Stage & Collection (CrmParkingBooking.tsx allotmentStateLabel).
    status: (r) => (r.BookingId == null ? (r.PaymentStatus === "Paid" ? "Paid" : "Payment Pending") : r.BookingStatus === "Approved" ? "Approved Booking"
      : ({ Review: "Data Review", MarketingHeadApproval: "MH Approval", DirectorApproval: "Director Approval", Confirmed: "Confirmed" } as Record<string, string>)[r.BookingWorkflowStage || "Review"] || r.BookingStatus || "With Booking"),
    amount: (r) => ({ label: "Amount", value: money(r.TotalAmount) }),
    amountOf: (r) => r.TotalAmount, dateOf: (r) => r.CreatedAt,
    lines: (r) => [
      joinDot(`${r.CurrentParkingType || "Parking"}${r.Quantity > 1 ? ` ×${r.Quantity}` : ""}`, r.SlotNo || r.ParkingSlotNo),
      r.BookingNo ? joinDot(r.BookingNo, r.BookingIsParkingOnly ? "Parking Only" : "Unit-Linked") : joinDot(r.ApplicationNo, "Standalone"),
      `Allotted ${fmtDate(r.CreatedAt)}`,
    ],
    searchIn: (r) => [r.ApplicantName, r.BookingNo, r.SlotNo, r.ProjectName, r.PaymentStatus],
    open: (r) => ({ to: "parking-allotment" as const, allotment: r }),
    empty: "No parking allotments recorded yet.",
  },
  // ── Finance (continued) ────────────────────────────────────────────────────
  // ── Brokerage ──────────────────────────────────────────────────────────────
  {
    createAction: { label: "Add Broker to Booking", pages: ["crm-brokerage"], screen: "CrmBrokerage" },
    key: "brokerage", about: "Broker commissions on bookings", icon: Handshake, label: "Brokerage", group: "Brokerage", pages: ["crm-brokerage"], path: "/api/crm/brokerage",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName || r.BookingNo, sub: (r) => joinDot(r.BookingNo, r.ProjectName, r.UnitNo),
    status: brokerageState,
    amount: (r) => ({ label: "Net Payable", value: money(r.NetPayable ?? r.ComputedAmount) }),
    lines: (r) => [
      `Broker ${joinDot(r.BrokerName, r.BrokerFirm, r.BrokerMasterPhone)}`,
      joinDot(r.RateType === "Percentage" ? `${r.RateValue}%` : money(r.RateValue), trancheText(r), Number(r.TDSAmount) > 0 && `${money(r.ComputedAmount)} − TDS ${r.TDSPercentage}% (${money(r.TDSAmount)})`),
      brokerageFinance(r) && `Finance Payment: ${brokerageFinance(r)}`,
    ],
    mobile: () => null,
    cardAction: {
      label: "Retry", outline: true, danger: true, pages: ["crm-brokerage"], right: "edit", when: (r) => !r.IsLocked && brokerageHandoffFailed(r),
      call: (r) => ({ path: `/api/crm/brokerage/${r.Id}/retry-finance-handoff`, method: "PUT", done: (d) => `Sent to Finance${d?.financePayment?.DocNo ? ` — ${d.financePayment.DocNo}` : ""}` }),
    },
    searchIn: (r) => [r.BrokerName, r.ApplicantName, r.BookingNo, r.UnitNo, r.ProjectName, r.Status],
    open: (r) => ({ to: "brokerage" as const, brokerageId: Number(r.Id), title: r.BrokerName || r.BookingNo || "Brokerage" }),
    amountOf: (r) => r.NetPayable ?? r.ComputedAmount, dateOf: (r) => r.CreatedAt,
    empty: "No brokerage recorded yet.",
  },
  // ── After-Sales ────────────────────────────────────────────────────────────
  {
    createAction: { label: "Request Cancellation", pages: ["crm-cancellations"], screen: "CrmCancellationNew" },
    key: "cancellations", about: "Booking cancellation requests", icon: Ban, label: "Cancellations", group: "After-Sales", pages: ["crm-cancellations"], path: "/api/crm/cancellations",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.CancellationNo, r.BookingNo, r.UnitNo),
    status: (r) => cancellationStatus(r.Status),
    // The web's columns: paid till date, the charge if a refund is taken, the refund if taken.
    amount: (r) => ({ label: "Refund if taken", value: money(cancelMoney(r).net) }),
    lines: (r) => [
      joinDot(r.ProjectName, r.RequestedDate && `Requested ${fmtDate(r.RequestedDate)}`),
      `Paid till date ${money(r.AmountPaidTillDate)}`,
      `Charge if refunded ${Number(r.DeductionPercent)}% · ${money(cancelMoney(r).charge)}`,
      r.RefundNo && `Refund ${joinDot(r.RefundNo, r.SettlementStatus === "Settled" ? "Settled" : r.RefundStatus)}`,
    ],
    searchIn: (r) => [r.CancellationNo, r.ApplicantName, r.BookingNo, r.UnitNo, r.Status],
    open: (r) => ({ to: "cancellation" as const, cancellationId: Number(r.Id), title: r.CancellationNo || r.BookingNo || "Cancellation" }),
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.RequestedDate, amountOf: (r) => cancelMoney(r).net,
    empty: "No cancellations.",
  },
  {
    key: "customer-360", about: "One customer, everything", icon: Building2, label: "Customer 360", group: "After-Sales", pages: ["crm-customer-360"], path: "/api/crm/customer-360",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.CustomerName, sub: (r) => joinDot(r.CustomerNo, r.Mobile),
    avatar: (r) => r.CustomerName,
    amount: (r) => (Number(r.TotalOutstanding) > 0 ? { label: "Outstanding", value: money(r.TotalOutstanding) } : { label: "Paid", value: money(r.TotalPaid) }),
    lines: (r) => [r.Units, Number(r.ActiveBookingCount) > 0 ? plural(r.ActiveBookingCount, "active booking") : null],
    searchIn: (r) => [r.CustomerName, r.Mobile, r.CustomerNo, r.Units, r.City],
    open: (r) => ({ to: "customer", customerId: Number(r.Id), title: r.CustomerName }),
    dateOf: (r) => r.CreatedAt, amountOf: (r) => r.TotalOutstanding, projectOf: () => null,
    empty: "No customers yet.",
  },
  {
    createAction: { label: "Raise ticket", pages: ["crm-service-tickets"], screen: "CrmTicketNew" },
    key: "service-tickets", about: "Buyers' service requests", icon: Ticket, label: "Service Tickets", group: "After-Sales", pages: ["crm-service-tickets"], path: "/api/crm/service-tickets",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.Subject || r.TicketNo, sub: (r) => joinDot(r.TicketNo, r.ApplicantName, r.BookingNo, r.UnitNo),
    status: (r) => r.Status,
    lines: (r) => [
      joinDot(words(r.Category), r.Priority && `${r.Priority} priority`, r.AssigneeName ? `Assigned to ${r.AssigneeName}` : "Unassigned"),
      joinDot(r.SlaDueDate && `SLA Due ${fmtDate(r.SlaDueDate)}`, r.SlaDueDate && !["Resolved", "Closed"].includes(r.Status) && new Date(r.SlaDueDate) < new Date() && "Past SLA"),
      joinDot(`Raised ${fmtDate(r.CreatedAt)}`, r.RaisedByCustomer && "Customer portal", r.CustomerRating && `Rated ${r.CustomerRating}/5`),
    ],
    searchIn: (r) => [...buyerSearch(r), r.TicketNo, r.Subject, r.Category, r.Status],
    open: (r) => ({ to: "ticket", ticketId: Number(r.Id) }), dateOf: (r) => r.CreatedAt,
    empty: "No service tickets yet.",
  },
  {
    key: "construction-updates", about: "Site progress by project", icon: HardHat, label: "Construction Updates", group: "After-Sales", pages: ["crm-construction-updates"], path: "/api/crm/construction-updates/progress",
    rows: (b) => list(b?.projects), id: (r) => String(r.projectId),
    title: (r) => r.projectName,
    sub: (r) => (r.hasDpr ? `${r.done ?? 0} of ${r.steps ?? 0} steps done` : "No site progress recorded yet"),
    amount: (r) => (r.hasDpr ? { label: "Complete", value: `${Math.round(Number(r.pct) || 0)}%` } : null),
    lines: (r) => [
      stepName(r.now) && `Now: ${stepName(r.now)}`,
      stepName(r.next) && `Next: ${stepName(r.next)}`,
      Number(r.late) > 0 && `${r.late} running late`,
    ],
    searchIn: (r) => [r.projectName], amountOf: (r) => r.pct, projectOf: (r) => r.projectName, mobile: () => null,
    open: (r) => ({ to: "construction-updates" as const, projectId: Number(r.projectId), projectName: String(r.projectName) }),
    empty: "No projects.",
  },
  // ── Resale ─────────────────────────────────────────────────────────────────
  {
    key: "resales", about: "Property resale and buy-back cases", icon: Repeat2, label: "Resale Cases", group: "Resale", pages: ["crm-resales"], path: "/api/crm/resales",
    // The web page (CrmResales.tsx): status words, the step it is on, Cancel (with a reason) and New resale or buy-back.
    createAction: { label: "New resale or buy-back", pages: ["crm-resales"], screen: "CrmResaleNew" },
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.FromCustomerName, sub: (r) => joinDot(r.Kind === "BuyBack" ? "Buy-back" : "Resale", r.FromBookingNo, r.Kind === "BuyBack" ? "back to us" : r.ToCustomerName),
    status: (r) => (r.Status === "Draft" ? "Being prepared" : r.Status === "Rejected" ? "Sent back" : r.Status === "Pending" ? "Awaiting approval"
      : r.Status === "Approved" && r.Kind === "BuyBack" && r.PayoutNewPaymentId ? "With Finance" : r.Status),
    amount: (r) => (r.AgreedValue ? { label: r.Kind === "BuyBack" ? "Buy-back price" : "Agreed price", value: money(r.AgreedValue) } : null),
    lines: (r) => [
      joinDot(r.Property, r.Property !== r.PlotName && r.PlotName),
      r.StageLabel && r.StageCount && `Step ${r.StageNo} of ${r.StageCount}: ${r.StageLabel}${r.StageTodo ? ` · ${r.StageTodo} thing${r.StageTodo === 1 ? "" : "s"} left` : ""}`,
      r.Status === "Rejected" && r.RejectionNote,
      r.ResaleDate && fmtDate(r.ResaleDate),
    ],
    searchIn: (r) => [r.FromBookingNo, r.ToBookingNo, r.FromCustomerName, r.ToCustomerName, r.Kind, r.Status],
    open: (r) => ({ to: "resale" as const, resaleId: Number(r.Id), title: r.FromCustomerName || r.FromBookingNo || "Resale" }),
    cardAction: {
      label: "Cancel", outline: true, danger: true, pages: ["crm-resales"], right: "edit",
      when: (r) => !["Completed", "Cancelled"].includes(r.Status) && !(r.Kind === "BuyBack" && r.PayoutNewPaymentId),
      dialog: (r) => ({
        title: `Cancel ${r.Kind === "BuyBack" ? "buy-back" : "resale"} case #${r.Id}?`,
        body: "The property stays with its current owner and the case stops. Its unsigned transfer deed is cancelled with it, and the buyer's draft application is closed. A signed or registered deed, a fee invoice or payment, or a payout with Finance has to be settled first — you'll be told which.",
        notes: { label: "Reason *", placeholder: "Why is it being cancelled?", key: "reason", required: true },
        cancel: "Keep it", confirm: "Cancel the case", busy: "Cancelling…", danger: true,
        path: `/api/crm/resales/${r.Id}/cancel`, method: "PUT", done: (d) => d?.message || "Cancelled",
      }),
    },
    mobile: () => null,
    dateOf: (r) => r.ResaleDate || r.CreatedAt, amountOf: (r) => r.AgreedValue,
    empty: "No resale cases.",
  },
  {
    key: "transfer-deeds", about: "Transfer deeds for resale cases", icon: ScrollText, label: "Transfer Deeds", group: "Resale", pages: ["crm-transfer-deeds"], path: "/api/crm/transfer-deeds",
    rows: list, id: (r) => String(r.Id),
    title: (r) => `${r.SellerName || "—"} → ${r.DeedType === "Assignment" ? r.BuyerName || "—" : "Us (buy-back)"}`, sub: (r) => joinDot(r.DeedNo, r.Property, r.BookingNo),
    status: (r) => DEED_STATUS[r.Status] ?? r.Status,
    lines: (r) => [
      joinDot(r.DeedType === "Assignment" ? "Deed of assignment" : "Cancellation deed", `Case #${r.ResaleId}`),
      `Papers ${r.DocsVerified}/${r.DocsRequired} verified`,
      `Legal Executive: ${r.LegalExecutiveName || "Unassigned"}`,
    ],
    searchIn: (r) => [r.DeedNo, r.Property, r.BookingNo, r.SellerName, r.BuyerName, r.LegalExecutiveName],
    mobile: () => null, projectOf: () => null,
    open: (r) => ({ to: "transfer-deed" as const, deedId: Number(r.Id), title: r.DeedNo || r.BookingNo || "Transfer Deed" }),
    dateOf: (r) => r.CreatedAt,
    empty: "No transfer deeds.",
  },
  {
    createAction: { label: "Record a new owner", pages: ["crm-ownership-changes"], screen: "CrmOwnershipChange" },
    key: "ownership-changes", about: "A new owner recorded after the sale deed", icon: UserCog, label: "Ownership Changes", group: "Resale", pages: ["crm-ownership-changes"], path: "/api/crm/ownership-changes",
    rows: list, id: (r) => String(r.Id),
    title: (r) => `${r.FromName || "—"} → ${r.ToName || "—"}`, sub: (r) => joinDot(r.ChangeNo, r.BookingNo),
    status: (r) => OWNERSHIP_STATUS[r.Status] ?? r.Status,
    lines: (r) => [
      joinDot(r.Property, r.ProjectName),
      `Sale Deed: ${r.DeedNo || "Not entered"}`,
    ],
    searchIn: (r) => [r.ChangeNo, r.Property, r.BookingNo, r.FromName, r.ToName, r.DeedNo, r.ProjectName],
    open: (r) => ({ to: "ownership-change" as const, changeId: Number(r.Id), title: r.ChangeNo || r.BookingNo || "Ownership Change" }),
    mobile: (r) => r.ToMobile,
    dateOf: (r) => r.CreatedAt,
    empty: "No ownership changes yet.",
  },

  {
    key: "sent-back", about: "Entries sent back for an update, or resubmitted for a recheck", icon: Undo2, label: "Sent back & rechecks", group: "Buyers & Bookings",
    pages: ["crm-dashboard", "crm-bookings", "crm-applications", "crm-payments"], path: "/api/crm/dashboard/sent-back",
    rows: (b) => (Array.isArray(b?.rows) ? b.rows : []), id: (r) => `${r.Kind}-${r.RecordId}-${r.State}`,
    title: (r) => joinDot(r.area, r.RecordNo), sub: (r) => joinDot(r.BookingNo !== r.RecordNo && r.BookingNo, r.Item, r.Stage),
    status: (r) => (r.State === "SentBack" ? "Sent back" : "To recheck"),
    lines: (r) => [r.Reason, joinDot(r.ByName && `By ${r.ByName}`, r.At && fmtDate(r.At))],
    searchIn: (r) => [r.RecordNo, r.BookingNo, r.Item, r.Reason, r.ByName, r.area],
    open: (r) => {
      if (r.Kind === "crm-brokerage" && r.RecordId) return { to: "brokerage" as const, brokerageId: Number(r.RecordId), title: r.RecordNo || "Brokerage" };
      if (r.Kind === "crm-transfer-deed-date" && r.RecordId) return { to: "transfer-deed" as const, deedId: Number(r.RecordId), title: r.RecordNo || "Transfer Deed" };
      if (r.Kind === "crm-noc" && r.BookingId) return { to: "noc" as const, bookingId: Number(r.BookingId), title: r.RecordNo || "NOC" };
      if ((r.Kind === "crm-sales-deed-senior" || r.Kind === "crm-sales-deed-director") && r.BookingId) return { to: "sale-deed" as const, bookingId: Number(r.BookingId), title: r.RecordNo || "Sale Deed" };
      if (r.Kind === "crm-refund" && r.RecordId) return { to: "refund" as const, refundId: Number(r.RecordId), title: r.RecordNo || "Refund" };
      if (r.Kind === "crm-cancellation" && r.RecordId) return { to: "cancellation" as const, cancellationId: Number(r.RecordId), title: r.RecordNo || "Cancellation" };
      // A payment or waiver sent back: its booking's payment plan, where it is corrected (not a new-payment form).
      if ((r.Kind === "payment" || r.Kind === "crm-milestone-waiver") && r.BookingId) return { to: "payment-plan" as const, bookingId: Number(r.BookingId), title: `Payments — ${r.BookingNo || "Booking"}` };
      if (r.Kind === "review" && r.ApplicationId) return { to: "application" as const, applicationId: Number(r.ApplicationId) };
      return toBooking(r);
    },
    dateOf: (r) => r.At, projectOf: () => null,
    empty: "Nothing sent back or waiting for a recheck.",
  },

  // ── Setup (the web's CRM Setup menu, src/components/layout/setupMenus.ts crmSetupItems) — read on the phone ──
  {
    key: "setup-project-types", about: "What each kind of project sells", icon: LayoutGrid, label: "Project Type", group: "Setup",
    pages: ["project-type-master"], path: "/api/project-type-master",
    rows: list, id: (r) => String(r.Id), title: (r) => r.Name, sub: (r) => joinDot(r.Code, plural(r.ProjectCount, "project"), plural(r.BlockCount, "block")),
    status: (r) => (r.IsActive === false ? "Inactive" : null),
    lines: (r) => [
      [r.SellsLand && "Land", r.SellsConstruction && "Construction", r.SellsResidential && "Residential", r.SellsCommercial && "Commercial", r.HasFloors && "Floors"].filter(Boolean).join(" · "),
      r.ProjectNames, r.Description,
    ],
    searchIn: (r) => [r.Name, r.Code, r.ProjectNames], projectOf: () => null, empty: "No project types.",
    editForm: {
      pages: ["project-type-master"], path: "/api/project-type-master", noun: "project type",
      del: { ask: (r) => `Delete project type ${r.Name}? This cannot be undone.`, done: "Project type deleted",
        locked: (r) => (Number(r.ProjectCount) > 0 ? `Used by ${r.ProjectCount} project(s) — deactivate it instead` : null) },
      fields: [
        { key: "Name", label: "Type Name", kind: "text" },
        { key: "Code", label: "Code", kind: "text", hint: "e.g. ROW_HOUSING" },
        { key: "Description", label: "Description", kind: "text" },
        { key: "HasFloors", label: "Units stack on floors (Towers)", kind: "switch" },
        { key: "SellsLand", label: "Sells land (Plots)", kind: "switch" },
        { key: "SellsConstruction", label: "Sells construction (Flats/Villas)", kind: "switch" },
        { key: "SellsResidential", label: "Sells residential", kind: "switch" },
        { key: "SellsCommercial", label: "Sells commercial", kind: "switch" },
        { key: "IsActive", label: "Active", kind: "switch" },
      ],
    },
  },
  {
    key: "setup-units", about: "Every unit with its area and rate", icon: Ruler, label: "Unit Master", group: "Setup",
    pages: ["followup-unit-master"], path: "/api/unit-master",
    rows: list, id: (r) => String(r.Id), title: (r) => r.UnitName, sub: (r) => joinDot(r.ProjectName, r.BlockName, r.FloorNo != null && `Floor ${r.FloorNo}`),
    status: (r) => (r.IsActive === false ? "Inactive" : null),
    amount: (r) => (Number(r.RatePerSqFt) ? { label: "Rate / sq ft", value: money(r.RatePerSqFt) } : null),
    lines: (r) => [joinDot(r.UnitType, r.UnitKind), Number(r.AreaSqFt) > 0 && `${Number(r.AreaSqFt)} sq ft`],
    searchIn: (r) => [r.UnitName, r.ProjectName, r.BlockName, r.UnitType], amountOf: (r) => Number(r.RatePerSqFt), empty: "No units.",
    editForm: {
      // The web's unit edit (autoSetup/UnitTree.tsx): name, floor, type, the areas and rate; it sends the unit's own
      // project, block, status, kind and plans with them; units are made by Auto Project Setup (no New here).
      pages: ["followup-unit-master"], path: "/api/unit-master", noun: "unit", noAdd: true,
      check: (v) => (!String(v.UnitName ?? "").trim() ? "Enter the unit name." : null),
      extra: (r) => ({ ProjectId: r.ProjectId, BlockId: r.BlockId, IsActive: r.IsActive !== false, UnitKind: r.UnitKind || undefined,
        PaymentPlanIds: r.PaymentPlanIds ? String(r.PaymentPlanIds).split(",").map((x) => parseInt(x, 10)).filter(Number.isFinite) : [] }),
      saved: (d) => `${d?.message || "Unit updated"}${d?.roomSync?.added ? ` — ${d.roomSync.added} room(s) added from the ${d.roomSync.layout} layout` : ""}${d?.roomSync?.deactivated ? `, ${d.roomSync.deactivated} old room(s) deactivated` : ""}`,
      del: { ask: (r) => `Delete unit "${r.UnitName}"?`, done: "Unit deleted" },
      fields: [
        { key: "UnitName", label: "Unit name", kind: "text" },
        { key: "FloorNo", label: "Floor no.", kind: "number" },
        { key: "UnitType", label: "Unit type", kind: "text" },
        { key: "AreaSqFt", label: "Area (sq ft)", kind: "number" },
        { key: "CarpetAreaSqFt", label: "Carpet area (sq ft)", kind: "number" },
        { key: "BuiltUpAreaSqFt", label: "Built-up area (sq ft)", kind: "number" },
        { key: "SuperBuiltUpAreaSqFt", label: "Super built-up area (sq ft)", kind: "number" },
        { key: "OpenTerraceAreaSqFt", label: "Open terrace area (sq ft)", kind: "number" },
        { key: "RatePerSqFt", label: "Rate / sq ft (₹)", kind: "number" },
      ],
    },
  },
  {
    key: "setup-plots", about: "Plots with size, facing and rate", icon: Map, label: "Plot Master", group: "Setup",
    pages: ["crm-auto-project-setup"], path: "/api/plot-master",
    rows: (b) => (Array.isArray(b) ? b : b?.rows ?? []), id: (r) => String(r.Id), title: (r) => r.PlotName || r.PlotNo, sub: (r) => joinDot(r.ProjectName, r.BlockName, r.SurveyNo && `Survey ${r.SurveyNo}`),
    amount: (r) => (Number(r.RatePerSqFt) ? { label: "Rate / sq ft", value: money(r.RatePerSqFt) } : null),
    lines: (r) => [
      joinDot(Number(r.AreaSqFt) && `${Number(r.AreaSqFt)} sq ft`, r.PlotWidthFt && r.PlotDepthFt && `${r.PlotWidthFt} × ${r.PlotDepthFt} ft`, r.Facing && `${r.Facing} facing`, r.IsCornerPlot && "Corner"),
      r.PlannedVillaTypeName && `Planned villa: ${r.PlannedVillaTypeName}`, r.ConvertedUnitName && `Villa ${r.ConvertedUnitName}`,
    ],
    searchIn: (r) => [r.PlotName, r.PlotNo, r.ProjectName, r.BlockName, r.SurveyNo], amountOf: (r) => Number(r.RatePerSqFt), empty: "No plots.",
    editForm: {
      pages: ["crm-auto-project-setup"], path: "/api/plot-master", noun: "plot",
      del: { ask: (r) => `Delete plot ${r.PlotName || r.PlotNo}? This cannot be undone.`, done: "Plot deleted",
        locked: (r) => (r.ConvertedUnitId ? "Already converted to villa unit" : null) },
      fields: [
        { key: "PlotNo", label: "Plot No", kind: "text" },
        { key: "PlotName", label: "Plot Name", kind: "text" },
        { key: "AreaSqFt", label: "Area (sq ft)", kind: "number" },
        { key: "RatePerSqFt", label: "Rate / sq ft (₹)", kind: "number" },
        { key: "PlotWidthFt", label: "Width (ft)", kind: "number" },
        { key: "PlotDepthFt", label: "Depth (ft)", kind: "number" },
        { key: "Facing", label: "Facing (North, East...)", kind: "text" },
        { key: "IsCornerPlot", label: "Corner Plot", kind: "switch" },
        { key: "SurveyNo", label: "Survey No", kind: "text" },
      ],
    },
  },
  {
    key: "setup-blocks", about: "Blocks / towers of each project", icon: Layers, label: "Block Master", group: "Setup",
    pages: ["followup-block-master"], path: "/api/block-master",
    rows: list, id: (r) => String(r.Id), title: (r) => r.BlockName, sub: (r) => r.ProjectName,
    status: (r) => (r.IsActive === false ? "Inactive" : null),
    lines: (r) => [r.PaymentPlanNames && `Plans: ${String(r.PaymentPlanNames).split("|").join(", ")}`, r.LockBookingNo && `Locked by ${r.LockBookingNo}`],
    searchIn: (r) => [r.BlockName, r.ProjectName], empty: "No blocks.",
    editForm: {
      pages: ["followup-block-master"], path: "/api/block-master", noun: "block",
      del: { ask: (r) => `Delete block ${r.BlockName}? This cannot be undone.`, done: "Block deleted",
        locked: (r) => (r.LockBookingNo ? `Locked by booking ${r.LockBookingNo} — cannot delete` : null) },
      fields: [
        { key: "BlockName", label: "Block Name", kind: "text" },
        { key: "IsActive", label: "Active", kind: "switch" },
      ],
    },
  },
  {
    key: "setup-payment-plans", about: "Plans and their milestone percentages", icon: ClipboardList, label: "Payment Plan Master", group: "Setup",
    pages: ["crm-payment-plans"], path: "/api/crm/payment-plans?showAll=true",
    rows: list, id: (r) => String(r.Id), title: (r) => r.PlanName, sub: (r) => joinDot(plural(r.ItemCount, "milestone"), r.TotalPercent != null && `${Number(r.TotalPercent)}%`),
    status: (r) => (r.IsActive === false ? "Inactive" : null),
    amount: (r) => (Number(r.BookingAmount) ? { label: "Booking amount", value: money(r.BookingAmount) } : null),
    lines: (r) => [r.Description], searchIn: (r) => [r.PlanName, r.Description], dateOf: (r) => r.CreatedAt, projectOf: () => null, empty: "No payment plans.",
    editForm: {
      pages: ["crm-payment-plans"], path: "/api/crm/payment-plans", noun: "payment plan",
      del: { ask: (r) => `Delete plan ${r.PlanName}? This cannot be undone.`, done: "Payment plan deleted",
        locked: (r) => (Number(r.ItemCount) > 0 ? "Has milestones attached" : null) },
      fields: [
        { key: "PlanName", label: "Plan Name", kind: "text" },
        { key: "Description", label: "Description", kind: "text" },
        { key: "BookingAmount", label: "Booking Amount (₹)", kind: "number" },
        { key: "IsActive", label: "Active", kind: "switch" },
      ],
    },
  },
  {
    key: "setup-milestones", about: "The milestone names plans are built from", icon: Flag, label: "Milestone Master", group: "Setup",
    pages: ["crm-milestone-master", "crm-payment-plans"], path: "/api/crm/milestone-master",
    rows: list, id: (r) => String(r.Id), title: (r) => r.Name, sub: (r) => joinDot(`Order ${r.SortOrder ?? "—"}`, `Used in ${plural(r.PlanCount, "plan")}`),
    status: (r) => (r.IsActive === false ? "Inactive" : null), searchIn: (r) => [r.Name], projectOf: () => null, empty: "No milestones.",
    editForm: { pages: ["crm-milestone-master"], path: "/api/crm/milestone-master", noun: "milestone",
      del: { ask: (r) => `Delete the milestone ${r.Name}? This cannot be undone.`, done: "Milestone deleted",
        locked: (r) => (Number(r.PlanCount) > 0 ? `Used by ${r.PlanCount} payment plan(s) — deactivate it instead` : null) },
      fields: [
      { key: "Name", label: "Name", kind: "text" },
      { key: "SortOrder", label: "Order", kind: "number" },
      { key: "IsActive", label: "Active", kind: "switch" },
    ] },
  },
  {
    // The web's Broker Master (CrmBrokerMaster.tsx): contact, RERA, TDS. Added and changed on the web (its certificate file
    // and account-head fields); read here.
    key: "brokers", webPath: "/masters/brokers", about: "Brokers with their contact and RERA number", icon: Handshake, label: "Broker Master", group: "Setup",
    pages: ["broker-master"], path: "/api/account-head?type=BR",
    rows: (b) => (Array.isArray(b) ? b : list(b?.data ?? b?.rows)), id: (r) => String(r.LHeadId), title: (r) => r.LHeadName,
    sub: (r) => joinDot(r.LHeadContactPerson || r.LHeadEmail || "No contact listed", r.LHeadPhone),
    status: (r) => (r.LHeadStatus ? "Active" : "Inactive"), mobile: (r) => r.LHeadPhone,
    lines: (r) => [`RERA: ${r.LHeadRera || "—"}`, r.IsTdsApplicable && "TDS applies"],
    searchIn: (r) => [r.LHeadName, r.LHeadContactPerson, r.LHeadPhone, r.LHeadEmail, r.LHeadRera], projectOf: () => null, empty: "No brokers.",
  },
  // The web's Cancellation Policy (CrmCancellations.tsx PolicyPanel): the charge and refund days by how long after booking.
  {
    key: "setup-cancellation-policy", webPath: "/crm/cancellations", about: "Charge and refund days on a cancellation", icon: Ban, label: "Cancellation Policy", group: "Setup",
    pages: ["crm-cancellations"], path: "/api/crm/cancellations/policies",
    rows: (b) => list(b?.rows).map((x) => ({ ...x, DefaultDue: b?.defaults?.refundDueDays })), id: (r) => String(r.Id), title: (r) => r.PolicyName, sub: (r) => r.ProjectName || "All projects",
    status: (r) => (r.IsActive ? "Active" : "Off"),
    lines: (r) => [
      `Days since booking: ${r.DaysFromBookingMax != null ? `${r.DaysFromBookingMin ?? 0}–${r.DaysFromBookingMax}` : `${r.DaysFromBookingMin ?? 0} and more`}`,
      `Charge ${Number(r.DeductionPercent)}%`,
      `Refund due ${r.RefundDueDays != null ? `${r.RefundDueDays} days` : `${r.DefaultDue} days (default)`}`,
      r.Notes,
    ],
    searchIn: (r) => [r.PolicyName, r.ProjectName, r.Notes], projectOf: () => null, empty: "No slabs yet: every request takes the default charge.",
    cardAction: [true, false].map((on): CardAction => ({
      label: on ? "Switch Off" : "Switch On", outline: true, pages: ["crm-cancellations"], right: "edit", when: (r) => !!r.IsActive === on,
      call: (r) => ({ path: `/api/crm/cancellations/policies/${r.Id}`, method: "PUT", body: { IsActive: !on }, done: () => (on ? "Slab switched off" : "Slab switched on") }),
    })),
    editForm: { pages: ["crm-cancellations"], path: "/api/crm/cancellations/policies", noun: "Slab", addLabel: "Add Slab", addRight: "edit",
      fields: [
        { key: "PolicyName", label: "Name", kind: "text" },
        { key: "ProjectId", label: "Project", kind: "choice", options: [{ value: "", label: "All projects" }],
          optionsFrom: { path: "/api/business/dropdown", pick: (b) => list(b?.projects).map((p) => ({ value: String(p.id), label: String(p.name) })) } },
        { key: "DaysFromBookingMin", label: "Days since booking: from", kind: "number" },
        { key: "DaysFromBookingMax", label: "to", kind: "number", hint: "Blank = no end" },
        { key: "DeductionPercent", label: "Charge (%)", kind: "number" },
        { key: "RefundDueDays", label: "Refund due (days)", kind: "number", hint: "Blank = default" },
        { key: "Notes", label: "Notes", kind: "text" },
      ] },
  },
  {
    key: "setup-brokerage-tiers", about: "Commission rate by deal value", icon: Percent, label: "Brokerage Rate Tiers", group: "Setup",
    pages: ["crm-brokerage-rate-tiers"], path: "/api/crm/brokerage-rate-tiers",
    rows: list, id: (r) => String(r.Id), title: (r) => `${Number(r.RatePercent)}% commission`,
    sub: (r) => (r.MaxDealValue != null ? `${money(r.MinDealValue)} to ${money(r.MaxDealValue)}` : `${money(r.MinDealValue)} and above`),
    status: (r) => (r.IsActive === false ? "Inactive" : null), projectOf: () => null, empty: "No rate tiers.",
    editForm: { pages: ["crm-brokerage-rate-tiers"], path: "/api/crm/brokerage-rate-tiers", noun: "tier",
      del: { ask: (r) => `Delete the ${r.RatePercent}% tier (${money(r.MinDealValue)} – ${r.MaxDealValue != null ? money(r.MaxDealValue) : "and above"})? This cannot be undone.`, done: "Tier deleted" },
      fields: [
      { key: "MinDealValue", label: "Min deal value (₹)", kind: "number" },
      { key: "MaxDealValue", label: "Max deal value (₹)", kind: "number", hint: "Leave blank for no upper limit" },
      { key: "RatePercent", label: "Rate %", kind: "number" },
      { key: "IsActive", label: "Active", kind: "switch" },
    ] },
  },
  {
    key: "setup-gst-rules", about: "Which GST rate applies to which sale", icon: Percent, label: "GST Rules", group: "Setup",
    pages: ["crm-gst-rule-master"], path: "/api/crm-gst-rule",
    rows: list, id: (r) => String(r.Id), title: (r) => r.Name, sub: (r) => joinDot(r.AppliesTo, r.HsnCode && `HSN ${r.HsnCode}`, r.HsnRate != null && `${Number(r.HsnRate)}%`),
    status: (r) => (r.IsActive === false ? "Inactive" : null),
    lines: (r) => [
      (r.MinValue != null || r.MaxValue != null) && `Value ${r.MinValue != null ? money(r.MinValue) : "any"} to ${r.MaxValue != null ? money(r.MaxValue) : "any"}`,
      joinDot(r.ForCommercial && "Commercial", r.LandOwnedByCustomer && "Land owned by customer", r.Priority != null && `Priority ${r.Priority}`),
      r.HsnDescription, r.Notes,
    ],
    searchIn: (r) => [r.Name, r.AppliesTo, r.HsnCode], projectOf: () => null, empty: "No GST rules.",
  },
  // The web's Reminder Setup (src/pages/CRM/CrmReminderSetup.tsx, /api/crm/reminders): its plans, and the bookings being
  // reminded with each one's reminder number. Read on the phone; plans are set up and switched on on the web.
  {
    key: "setup-reminders", webPath: "/crm/setup/reminders", about: "Who is reminded about what, and when", icon: BellRing, label: "Reminder Setup", group: "Setup",
    pages: ["crm-reminder-setup"], path: "/api/crm/reminders/rules",
    rows: (b) => (Array.isArray(b?.rules) ? b.rules : []), id: (r) => String(r.Id), title: (r) => r.Name,
    sub: (r) => joinDot(r.SituationLabel, r.ProjectName || "All projects"),
    status: (r) => (r.IsActive ? "On" : "Off"),
    lines: (r) => [
      reminderWhen(r),
      joinDot(r.NotifyBookingOwner && "Salesperson", ...(r.Recipients || []).filter((x: Row) => x.Stage === "Remind").map((x: Row) => (x.RoleName ? `${x.RoleName} role` : x.UserName))),
      joinDot(...(r.Channels || []).filter((c: Row) => c.Audience === "Customer" && c.IsActive).map((c: Row) => REMINDER_CHANNEL[c.Channel] || c.Channel)),
      r.Activity && `${plural(r.Activity.Sent30, "reminder")} sent in 30 days`,
    ],
    searchIn: (r) => [r.Name, r.SituationLabel, r.ProjectName], projectOf: (r) => r.ProjectName || null, empty: "No reminder plans.",
  },
  {
    key: "setup-reminders-live", webPath: "/crm/setup/reminders", about: "Each booking being reminded and its reminder number", icon: BellRing, label: "Bookings Being Reminded", group: "Setup",
    pages: ["crm-reminder-setup"], path: "/api/crm/reminders/live?pageSize=200",
    rows: (b) => (Array.isArray(b?.rows) ? b.rows : []), id: (r) => `${r.RuleId}-${r.EntityKey}`, title: (r) => r.BookingNo,
    sub: (r) => joinDot(r.ApplicantName, r.ProjectName, r.UnitNo),
    status: (r) => (r.Escalated ? "Escalated" : r.SentToday ? "Sent today" : "Not yet today"),
    lines: (r) => [
      joinDot(r.RuleName, r.ReminderNo != null && `Reminder ${r.ReminderNo}`, `${plural(r.RemindersSent, "reminder")} sent`),
      joinDot(r.FirstAt && `Started ${fmtDate(r.FirstAt)}`, r.LastAt && `Last ${fmtDate(r.LastAt)}`),
      Number(r.Problems) > 0 && `${r.Problems} not sent`,
    ],
    open: (r) => ({ to: "payment-plan", bookingId: Number(r.BookingId), title: String(r.BookingNo) }),
    dateOf: (r) => r.LastAt, searchIn: (r) => [r.BookingNo, r.ApplicantName, r.RuleName], empty: "No booking is being reminded.",
  },
  {
    key: "setup-extra-charges", about: "Extra charges added to bookings", icon: PlusCircle, label: "Extra Charge Master", group: "Setup",
    pages: ["followup-extra-charge-master"], path: "/api/extra-charge-master",
    rows: list, id: (r) => String(r.Id), title: (r) => r.ChargeName, sub: (r) => joinDot(r.GstRate != null && `GST ${Number(r.GstRate)}%`, `Used on ${plural(r.UseCount, "booking")}`),
    status: (r) => (r.IsActive === false ? "Inactive" : null),
    amount: (r) => (Number(r.DefaultAmount) ? { label: "Default", value: money(r.DefaultAmount) } : null),
    searchIn: (r) => [r.ChargeName], amountOf: (r) => Number(r.DefaultAmount), projectOf: () => null, empty: "No extra charges.",
    editForm: { pages: ["followup-extra-charge-master"], path: "/api/extra-charge-master", noun: "charge",
      del: { ask: (r) => `Delete ${r.ChargeName}? This cannot be undone.`, done: "Extra charge type deleted!",
        locked: (r) => (Number(r.UseCount) > 0 ? `Used on ${r.UseCount} booking charge(s) — deactivate it instead` : null) },
      fields: [
      { key: "ChargeName", label: "Charge name", kind: "text" },
      { key: "DefaultAmount", label: "Default amount (₹)", kind: "number" },
      { key: "GstRate", label: "GST %", kind: "number" },
      { key: "IsActive", label: "Active", kind: "switch" },
    ] },
  },
  {
    key: "setup-parking-rates", about: "Parking charge per type and block", icon: Car, label: "Parking Rate Master", group: "Setup",
    pages: ["followup-parking-master"], path: "/api/parking-master",
    rows: list, id: (r) => String(r.Id), title: (r) => r.ParkingType, sub: (r) => joinDot(r.ProjectName, r.BlockName),
    status: (r) => (r.IsActive === false ? "Inactive" : null),
    amount: (r) => ({ label: "Charge", value: money(r.Charge) }),
    lines: (r) => [joinDot(r.GstRate != null && `GST ${Number(r.GstRate)}%`, r.InUse && "In use")],
    searchIn: (r) => [r.ParkingType, r.ProjectName, r.BlockName], amountOf: (r) => Number(r.Charge), empty: "No parking rates.",
    editForm: {
      pages: ["followup-parking-master"], path: "/api/parking-master", noun: "parking rate",
      del: { ask: (r) => `Delete parking rate for ${r.ParkingType}? This cannot be undone.`, done: "Parking rate deleted",
        locked: (r) => (r.InUse ? "In use on existing bookings" : null) },
      fields: [
        { key: "ParkingType", label: "Parking Type", kind: "text" },
        { key: "Charge", label: "Charge (₹)", kind: "number" },
        { key: "GstRate", label: "GST %", kind: "number" },
        { key: "IsActive", label: "Active", kind: "switch" },
      ],
    },
  },
  {
    key: "setup-parking-slots", about: "Every parking slot and who holds it", icon: Hash, label: "Parking Slot Master", group: "Setup",
    pages: ["followup-parking-slot-master"], path: "/api/parking-slot-master",
    rows: list, id: (r) => String(r.Id), title: (r) => `Slot ${r.SlotNo}`, sub: (r) => joinDot(r.ParkingType, r.ProjectName, r.BlockName),
    status: (r) => (r.IsActive === false ? "Inactive" : r.LockBookingNo ? "Allotted" : r.LockHoldId ? "On hold" : "Available"),
    lines: (r) => [r.LockBookingNo && `Booking ${r.LockBookingNo}`],
    searchIn: (r) => [r.SlotNo, r.ParkingType, r.ProjectName, r.BlockName, r.LockBookingNo], empty: "No parking slots.",
    editForm: {
      // The web's slot edit (autoSetup/ParkingSetup.tsx): number and type, with the slot's project, block and status;
      // slots are generated by Auto Project Setup's parking template (no New here).
      pages: ["followup-parking-slot-master"], path: "/api/parking-slot-master", noun: "parking slot", noAdd: true,
      extra: (r) => ({ ProjectId: r.ProjectId, BlockId: r.BlockId, IsActive: r.IsActive !== false }),
      saved: (d) => d?.message || "Parking slot updated",
      del: { ask: (r) => `Delete parking slot "${r.SlotNo}"?`, done: "Parking slot deleted" },
      fields: [
        { key: "SlotNo", label: "Slot no.", kind: "text" },
        { key: "ParkingType", label: "Parking type", kind: "text" },
      ],
    },
  },
];

export const registerByKey = (key: string) => CRM_REGISTERS.find((r) => r.key === key);
/** The web page a list mirrors (its path in the web CRM menu). */
export const webPathOf = (r: CrmRegister) => r.webPath ?? `/crm/${r.key}`;

/** The header drawer's setup items on the CRM tab, in the web Setup menu's order, by section. `web` items are set up on
 * civiliererp.in (a wizard / an account-head form, not a list) and open there. */
export const SETUP_SECTIONS: { title: string; items: ({ register: string } | { web: string; label: string; about: string; icon: LucideIcon; pages: string[] } | { nav: string; label: string; about: string; icon: LucideIcon; pages: string[] })[] }[] = [
  { title: "Projects & units", items: [
    { nav: "CrmAutoProjectSetup", label: "Auto Project Setup", about: "Create a project's blocks, units and plots", icon: Wand2, pages: ["crm-auto-project-setup"] },
    { register: "setup-project-types" }, { register: "setup-blocks" }, { register: "setup-units" }, { register: "setup-plots" },
  ] },
  { title: "Payments & tax", items: [{ register: "setup-payment-plans" }, { register: "setup-milestones" }, { register: "setup-gst-rules" }, { register: "setup-extra-charges" }, { register: "setup-cancellation-policy" }] },
  { title: "Parking", items: [{ register: "setup-parking-rates" }, { register: "setup-parking-slots" }] },
  { title: "Reminders", items: [{ register: "setup-reminders" }, { register: "setup-reminders-live" }] },
  { title: "Brokers", items: [
    { register: "brokers" },
    { register: "setup-brokerage-tiers" },
  ] },
];

/** True when the person may open any CRM page (the web's CRM menu keys) — Home and the Menu show the CRM only then. */
export function useHasCrm() {
  const { canAccessPage } = useAuth();
  return canAccessPage("crm-dashboard") || CRM_REGISTERS.some((r) => r.group !== "Setup" && r.pages.some((p) => canAccessPage(p)));
}

/** The list a paired list belongs to (Call History → Welcome Calls), if any. */
export const pairParent = (key: string) => CRM_REGISTERS.find((r) => r.pair?.key === key);
/** The lists the CRM page shows on their own: not a paired list (it opens from its parent's switch). */
export const isListedRegister = (r: CrmRegister) => !pairParent(r.key);

/** The CRM lists the bottom bar's Menu also offers (TopHeader.tsx NavMenuSheet), in this order. */
export const MENU_LISTS = ["customer-360", "service-tickets", "construction-updates"];
