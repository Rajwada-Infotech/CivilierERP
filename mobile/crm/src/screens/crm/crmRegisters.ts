// Every CRM list the app shows, in one place: its name and group as the web's CRM menu has them
// (src/components/layout/sidebars/CrmSidebar.ts), the page rights that show it (the same keys the server route
// checks), the route the web page reads, and how one row reads on a card. CrmRegisterScreen draws any of them;
// CrmHubScreen lists the ones the signed-in person may open. Add a list here and it appears in both.
import type { Row } from "@/api/crmApi";
import type { CsvColumn } from "@/utils/documents";
import { useAuth } from "@/auth/AuthContext";
import {
  ArrowRightLeft, Award, Ban, BellRing, Building2, CalendarClock, Car, ClipboardList, FileCheck2, FileMinus, FilePenLine, FileText,
  Flag, Grid3x3, Handshake, HardHat, Hash, KeyRound, Layers, LayoutGrid, ListChecks, Map, Percent, PhoneCall, PhoneIncoming, PlusCircle,
  Receipt, ReceiptIndianRupee, Repeat2, Ruler, ScrollText, ShieldCheck, Ticket, Undo2, UserCog, UserRound, Users, Wallet, Wand2, type LucideIcon,
} from "lucide-react-native";
import { formatCompactINR } from "@/utils/formatCurrency";
import { legalJourney } from "./CrmLegalMilestoneScreen";
import { MONEY_TONE, fmtDate, joinDot, money, words, type MoneyPart, type Part } from "./ui";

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
  | { to: "broker"; broker: Row }
  | { to: "block"; block: Row }
  | { to: "unit"; unit: Row }
  | { to: "plot"; plot: Row }
  | { to: "plan"; plan: Row }
  | { to: "parking-rate"; rate: Row }
  | { to: "parking-slot"; slot: Row }
  | { to: "booking"; bookingId: number; title: string }
  /** A booking's payment plan (the web's Payment Milestones record): the booking page showing its money only. */
  | { to: "payment-plan"; bookingId: number; title: string }
  | { to: "customer"; customerId: number; title: string }
  | { to: "ticket"; ticketId: number }
  | { to: "application"; applicationId: number }
  | { to: "parking-application"; applicationId: number }
  | { to: "document"; path: string; name: string }
  | { to: "construction-updates"; projectId: number; projectName: string }
  | { to: "oc-cc-project"; projectId: number; title: string }
  | { to: "cancellation"; cancellationId: number; title: string }
  | { to: "refund"; refundId: number; title: string }
  | { to: "invoice"; invoiceId: number; title: string }
  | { to: "invoice-billing"; bookingId: number; title: string }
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
  label: string; pages: string[]; right: "create" | "edit"; when?: (r: Row, band?: any) => boolean;
  /** Opens a record; shown to whoever may open it, so `right` is not asked. */
  open?: (r: Row) => CrmOpen | null;
  /** The user who may use the key on their own record without the right (an amendment's requester). */
  owner?: (r: Row) => unknown;
  /** The Generate invoice dialog for the row's booking. */
  invoice?: boolean;
  /** Opens this web page on civiliererp.in (work the app leaves to the web). */
  web?: (r: Row) => string;
  /** A quieter outline key (the web's line key), not the filled one; `danger` draws it red. */
  outline?: boolean;
  danger?: boolean;
  /** Only for approvers of this Approval Setup module (the web's useCanApprove). */
  approver?: string;
  /** Instead of opening a screen: the web page's own confirm dialog, then its server call and message. */
  dialog?: (r: Row) => ActionDialog;
  /** A server call made at once, no dialog (the web key that just acts), then its message. */
  call?: (r: Row) => { path: string; method: "POST" | "PUT" | "PATCH"; body?: object; done: (res: any) => string };
  to?: (r: Row, band?: any) => { screen: "CrmWelcomeCall"; params: { bookingId: number; title?: string } } | { screen: "CrmApplicationForm"; params: { applicationId?: number; customer?: { Id: number; Name: string }; step?: number } }
    | { screen: "CrmCancellationNew"; params: { bookingId: number } }
    | { screen: "CrmOnAccountAdjust"; params: { deposit: Row } }
    | { screen: "CrmCustomerForm"; params: { lead: { Id: number; LeadUid?: string; CustomerName?: string; Mobile?: string; AltMobile?: string; Email?: string } } }
    | { screen: "CrmBookingNew"; params: { applicationId: number } }
    | { screen: "CrmOcCcCert"; params: { status?: string; projectId?: number; cert?: Row; issue?: boolean } }
    | { screen: "CrmReminderSend"; params: { bookingId: number; ruleId?: number } };
}

/** A web confirm dialog as a sheet: title, a line, label/value rows, a warning, an optional notes box, its two keys. */
export interface ActionDialog {
  title: string; note?: string; rows?: [string, string][]; warn?: string | null; body?: string;
  notes?: { label: string; placeholder: string; key: string; required?: boolean; hint?: string;
    /** The web's message when a required note is left empty (the key then stays pressable). */
    missing?: string;
    /** What the box opens with (Edit Notes); it may then be saved empty. */
    value?: string };
  /** A plain information line (not a warning). */
  info?: string;
  /** A date picker sent as `key` (YYYY-MM-DD). */
  /** `missing`: the web's message when a required date is left empty (the key then stays pressable). */
  date?: { label: string; key: string; required?: boolean; missing?: string };
  /** A second call made once the first succeeds (Turn On: the preview is authorised, then the plan switched on). */
  after?: { path: string; method: "POST" | "PATCH" | "PUT"; body?: object };
  cancel: string; confirm: string; busy: string; danger?: boolean;
  path: string; method: "POST" | "PATCH" | "PUT";
  /** Sent with the notes box's value (Raise all: the project chosen on the list). */
  send?: Record<string, unknown>;
  done: (res: any, body?: any) => string;
  /** A second, informational message after success (the web's follow-up toast). */
  next?: string;
}

/** A key on the list itself (the web page's band key, e.g. Demands' Raise all), given the project the list is filtered to. */
export interface ListAction {
  label: string; pages: string[]; right: "create" | "edit" | "view";
  /** `rows`: the list's rows in the chosen project, for its company / project / block ids. */
  dialog?: (project: string | null, rows: Row[], shown: Row[]) => ActionDialog | null;
  /** Said when `dialog` finds nothing to act on. */
  empty?: string;
  /** A key that opens a screen (Customers: Import). */
  screen?: "CrmCustomerImport" | "CrmGstSimulator" | "CrmParkingMatrix" | "CrmTierCalculator";
  /** A key that acts at once (no dialog), its busy words and its message. */
  call?: { path: string; method: "POST" | "PUT"; busy: string; done: (res: any) => string };
}

/** The list's "new" key (the web list's own New button), for those with the right. */
export interface CreateAction { label: string; pages: string[]; screen: "CrmCustomerForm" | "CrmApplicationForm" | "CrmRefundNew" | "CrmParkingSale" | "CrmBookingNew" | "CrmCancellationNew" | "CrmNoc" | "CrmAgreement" | "CrmSaleDeed" | "CrmMutation" | "CrmCreditNote" | "CrmBrokerage" | "CrmOwnershipChange" | "CrmTicketNew" | "CrmOcCcCert" | "CrmResaleNew" | "CrmAfsStart" | "CrmTransferDeedOpen"; params?: object }

/** A setup list's add / edit form (the web master's own dialog): POST `path` to add, PUT `path/:Id` to change. The server
 * checks every value, so the form sends what was typed and shows the server's message. */
export interface EditField {
  /** `multi` ticks several (sent as ids); `planItems` is a payment plan's milestones and their shares. */
  key: string; label: string; kind: "text" | "number" | "switch" | "date" | "choice" | "multi" | "planItems"; hint?: string;
  /** Only on a new record (its project or block, fixed once made). */
  newOnly?: boolean;
  /** A switch that starts off on a new record; a starting value for the other kinds. */
  off?: boolean; start?: string;
  /** A choice whose value is an id: sent as a number, or null when nothing is chosen. */
  asId?: boolean;
  /** Fields emptied when this one changes (a project's block). */
  clears?: string[];
  /** For `choice`: what is said when the server has none to offer. */
  none?: string;
  /** For `choice`: the values and their words. */
  options?: { value: string; label: string }[];
  /** For `text`: typed in capitals (the web's `uppercase`); `lines` > 1 lets it wrap over that many lines. */
  upper?: boolean; lines?: number;
  /** For `switch`: the words shown beside it, on / off (default Yes / No — the web's flag fields). */
  onOff?: [string, string];
  /** For `choice`: more values read from the server, after the fixed ones. */
  optionsFrom?: { path: string | ((vals: Record<string, unknown>) => string | null); pick: (body: any, vals: Record<string, unknown>) => { value: string; label: string }[] };
}
export interface EditForm {
  /** Why a record can't be changed (a booked plot): its form opens to read, without Save. */
  locked?: (r: Row) => string | null;
  /** The web's own titles and Add key, when not "New <noun>" / "Edit <noun>"; and the right that adds, when not create. */
  addLabel?: string; addRight?: "create" | "edit";
  /** The save key's words when editing (Cancellation Policy: "Save Slab"); else "Save". */
  saveLabel?: string;
  /** The edit title when not "Edit <noun>" (Broker: "Edit Broker · name"); the save key on a new record; the line under the title. */
  editTitle?: (r: Row) => string; createLabel?: string; note?: string;
  /** The list's add key when it differs from the form's title (Broker: "New Broker" opens "New Channel Partner"). */
  addKey?: string;
  pages: string[]; path: string; noun: string; fields: EditField[];
  /** The record's id field, when not `Id` (account heads: LHeadId) — used to save and delete. */
  idKey?: string;
  /** Sent with every add and change besides the fields (the web's fixed values). */
  always?: Row;
  /** Where a change is saved, when not `path/:Id` (PUT). */
  savePath?: (r: Row) => string;
  /** No "New" key: every row already exists (one per booking). */
  noAdd?: boolean;
  /** What the web sends with a change besides the fields (the record's own project, block, status…). */
  extra?: (r: Row) => Row;
  /** The web's message after saving, from the server's answer. */
  saved?: (res: any, isNew: boolean, vals: Record<string, unknown>) => string;
  /** Read before a change, when the list row does not hold every field (a payment plan's milestones). */
  load?: { path: (r: Row) => string; pick: (body: any) => Row };
  /** A list read for the record being edited, under its fields (the web's Payment Plan Dependencies). */
  related?: { title: string; path: (r: Row) => string; empty: string; rows: (body: any) => { title: string; sub?: string; right?: string }[] };
  /** The record's values as the form holds them, where the server's differ (true/false flags as a choice's "1"/"0"). */
  prepare?: (r: Row) => Row;
  /** A copy's changes from the record it is cloned from (the web's Clone: the name gets " (Copy)"). */
  cloneAs?: (src: Row) => Row;
  /** A line under the fields that follows them as they change (the web's "What it does"). */
  live?: (vals: Record<string, unknown>) => string;
  /** The web form's own check before saving: a message, or null to save. */
  check?: (vals: Record<string, unknown>) => string | null;
  /** The web page's Delete (DELETE `path/:Id`, the page's delete right): its confirm words, its message, and why it is
   * locked when the record is in use (the server refuses those). */
  del?: { label?: string; ask: (r: Row) => string; done: string | ((r: Row) => string); locked?: (r: Row) => string | null };
}

export interface CrmRegister {
  /** The web page's "Export to Excel": its file name (by the open tab) and its columns, copied from the page's grid
   *  (each column's csv). Exports the rows on the list now — the tab, search and filters applied. */
  exportCsv?: { file: (view: string) => string; cols: (band?: any) => CsvColumn<Row>[] };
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
  /** The server pages this list: the search goes to the server (?search=) and every page is read. */
  serverSearch?: boolean;
  /** The web search box's own words. */
  searchHint?: string;
  /** The web page's tabs, each with the rows it holds; they replace the status chips. `defaultView` is the one the web
   * opens on (else the first). */
  /** `hint` is the web tile's line under the name, shown when that view is chosen. */
  /** `empty` is that view's own text when it holds nothing (OC/CC's groups). */
  views?: { key: string; label: string; hint?: string; empty?: string; test: (r: Row, body?: any) => boolean }[];
  /** The web page's own orders, in place of the general ones; the first is the list's starting order. */
  orders?: { label: string; compare: (a: Row, b: Row) => number }[];
  /** People filters the server applies (Welcome Calls' owner / caller): `param` is sent with the person's id, "" for all; `extra` adds fixed choices (Unassigned). */
  people?: { param: string; title: string; all: string; mine: string; extra?: { value: string; label: string }[] }[];
  /** The web page's own row filters, applied on the phone (Customers' billing mode, missing KYC field): shown only on `views` when given, or on every view but `notViews`. */
  picks?: { key: string; title: string; all: string; views?: string[]; notViews?: string[]; options: { value: string; label: string; test: (r: Row) => boolean }[] }[];
  defaultView?: string;
  rows: (body: any) => Row[];
  id: (r: Row) => string;
  title: (r: Row) => string;
  sub: (r: Row) => string;
  status?: (r: Row) => string | null | undefined;
  amount?: (r: Row) => { label: string; value: string } | null;
  /** The card's lines; `band` is the band's response, for figures the row doesn't carry (a broker's commission). */
  lines?: (r: Row, band?: any) => (string | null | undefined | false)[];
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
  /** The period the list opens on (Credit Notes: this financial year, as the web). Default: any time. */
  startPeriod?: "fy";
  /** The card's key — or keys, the first whose `when` holds showing (Demands: Raise, or Undo). */
  cardAction?: CardAction | CardAction[];
  listAction?: ListAction;
  /** The web page's figures band: from the rows the search and filters leave, the list's own response, or `path` (a
   * summary route, or another list the page counts). */
  band?: {
    path?: string;
    /** Several routes read together; `figures` then gets their answers as an array, in this order. */
    paths?: string[];
    figures: (body: any, rows: Row[]) => { label: string; value: string; note?: string; alert?: boolean }[];
    /** The band's lead figure and, on money pages, its split bar (Demands: overdue / raised / not raised). */
    /** The web band's footer line under the figures (Credit Notes: due soon, awaiting approval, cancelled). */
    footer?: (body: any, rows: Row[]) => string;
    lead?: (body: any, rows: Row[], approver: boolean) => { value: string; note: string; bar?: { amount: number; tone: "danger" | "accent" | "muted" }[] };
  };
  /** The premium list look (CrmRegisterScreen.tsx LedgerPage): the totals card, then one slim row each, by month. */
  ledger?: {
    /** How much of the row's amount is in, drawn round the initials. */
    ring: (r: Row) => Part[];
    amount: (r: Row) => string;
    /** The unit and project, in a line. */
    where: (r: Row) => string;
    /** Only what waits or is held back. */
    note?: (r: Row) => string;
    /** Whether that line is a warning; without it, it always is. */
    late?: (r: Row) => boolean;
    /** What the card adds up, over the rows shown; null when none of them counts. */
    total: (rows: Row[]) => { value: string; note: string; parts: MoneyPart[] } | null;
    valueLabel: string;
  };
  /** The lists one web page shows behind a switch, this one among them (Welcome Calls' five views, Invoices by booking or
   * as a register). Only this list is offered on the CRM page; the others open from its switch. */
  switcher?: { key: string; label: string }[];
  /** Each switched list's count, from one route. */
  switcherCounts?: { path: string; pick: (body: any) => Record<string, number> };
  empty: string;
  /** The line when the search or filters leave nothing (NOC: "No NOC matches these filters."). Default: "Nothing matches." */
  noMatch?: string;
  /** The web page's words when its list can't load and the server sent none. */
  loadError?: (status: number) => string;
  /** The empty-list line when it needs the response (Cancellation Policy: the default charge and days). */
  emptyOf?: (body: any) => string;
}

const list = (b: any): Row[] => (Array.isArray(b) ? b : []);
/** Commission Tiers (brokerMaster/BrokerageTiersTab.tsx): the rate when no tier covers a deal, the active ladder with its
 * gaps and overlaps, and the tier a deal value falls in. */
export const TIER_FALLBACK_RATE = 2;
export function tierCoverage(tiers: Row[]) {
  const active = tiers.filter((t) => !!t.IsActive).map((t) => ({ raw: t, id: Number(t.Id), min: Number(t.MinDealValue), max: t.MaxDealValue == null ? Infinity : Number(t.MaxDealValue) }))
    .sort((a, b) => a.min - b.min);
  const gaps: { from: number; to: number }[] = [], overlaps = new Set<number>();
  let reach = 0, reachId: number | null = null;
  for (const t of active) {
    if (t.min > reach) gaps.push({ from: reach, to: t.min });
    if (t.min < reach && reachId != null) { overlaps.add(t.id); overlaps.add(reachId); }
    if (t.max > reach) { reach = t.max; reachId = t.id; }
  }
  if (reach !== Infinity) gaps.push({ from: reach, to: Infinity });
  return { active, gaps, overlaps };
}
export function tierFor(tiers: Row[], deal: number) {
  const t = [...tierCoverage(tiers).active].reverse().find((x) => deal >= x.min && (x.max === Infinity || deal < x.max));
  const rate = t ? Number(t.raw.RatePercent) : TIER_FALLBACK_RATE;
  return { tier: t?.raw ?? null, rate, commission: (deal * rate) / 100 };
}
const BROKER_FORM: EditForm = {
  pages: ["broker-master", "crm-broker-master"], path: "/api/account-head", noun: "broker", idKey: "LHeadId",
  addLabel: "New Channel Partner", addKey: "New Broker", editTitle: (r) => `Edit Broker · ${r.LHeadName}`, createLabel: "Create Broker", saveLabel: "Save Changes",
  always: { LHeadType: "BR", LBranchName: null, LGSTState: null, LCountry: "India", LDescription: null },
  check: (v) => (!String(v.LHeadName ?? "").trim() ? "Broker name is required" : null),
  saved: (_d, isNew) => (isNew ? "Broker created" : "Broker updated"),
  del: { ask: (r) => `Delete broker "${r.LHeadName}"?`, done: "Broker deleted" },
  fields: [
    { key: "LHeadName", label: "Broker Name *", kind: "text", hint: "e.g. Ramesh Realty Brokers" },
    { key: "LHeadContactPerson", label: "Contact Person", kind: "text", hint: "Primary contact name" },
    { key: "LHeadPhone", label: "Phone", kind: "text", hint: "Mobile or office phone" },
    { key: "LHeadEmail", label: "Email", kind: "text", hint: "broker@example.com" },
    { key: "LHeadRera", label: "RERA Number", kind: "text", upper: true, hint: "e.g. A51800000123" },
    { key: "LHeadPan", label: "PAN", kind: "text", upper: true, hint: "10-character PAN" },
    { key: "LGST", label: "GSTIN", kind: "text", upper: true, hint: "15-character GSTIN" },
    { key: "LHeadPaymentTerms", label: "Payment Terms", kind: "text", hint: "e.g. Post-registration" },
    { key: "LHeadAddress", label: "Address", kind: "text", lines: 2, hint: "Office address" },
    { key: "LHeadStatus", label: "Active (offered on bookings)", kind: "switch", onOff: ["Active", "Inactive"] },
    { key: "IsTdsApplicable", label: "TDS Applicable (Sec. 194H)", kind: "switch" },
    { key: "TdsLimitApplicable", label: "Apply Threshold Limit", kind: "switch" },
    { key: "TdsSingleBillLimit", label: "TDS Limit per Bill (₹) — blank = ₹30,000 standard", kind: "number", hint: "30000" },
    { key: "TdsYearlyLimit", label: "TDS Limit per Year (₹) — blank = ₹1,00,000 standard", kind: "number", hint: "100000" },
  ],
};
/** Parking Master's shared words and sums (the web's parkingMaster/config.ts and parkingSlotMaster/config.ts). */
export const parkingTotal = (charge: unknown, gst: unknown) => { const c = Number(charge) || 0, g = gst == null ? 18 : Number(gst) || 0; return Math.round((c + (c * g) / 100) * 100) / 100; };
export const parkingScope = (r: Row) => (r.BlockId != null ? `Block: ${r.BlockName || `#${r.BlockId}`}` : "Project-Wide");
export const parkingSlotStatus = (r: Row) => (!r.IsActive ? "Blocked" : r.LockAllotmentId != null ? (r.LockBookingNo ? "Booked" : "Allotted") : r.LockHoldId != null ? "On Hold" : "Available");
export const parkingSlotLock = (r: Row) => (r.LockAllotmentId != null ? (r.LockBookingNo ? `Booked (${r.LockBookingNo})` : "Currently allotted") : r.LockHoldId != null ? "Currently on hold" : null);
/** The web's four figures, read from the slots (the rates come from the same route's rows on the Rates view). */
const parkingFigures = (rates: Row[], slots: Row[]) => {
  const price = (s: Row) => (s.ApplicableRateId != null && s.ApplicableCharge != null ? parkingTotal(s.ApplicableCharge, s.ApplicableGstRate) : null);
  const st = slots.map((s) => ({ s, status: parkingSlotStatus(s), p: price(s) }));
  const locked = slots.filter((s) => !!parkingSlotLock(s)).length;
  const noBlock = slots.filter((s) => !s.BlockId).length, unrated = st.filter((x) => x.p == null).length;
  const overrides = rates.filter((r) => r.BlockId != null).length;
  return [
    { label: "Parking Rates", value: String(rates.length), note: `${rates.length - overrides} project-wide · ${overrides} block overrides` },
    { label: "Parking Slots", value: String(slots.length), note: `${st.filter((x) => x.status === "Available").length} available · ${st.filter((x) => x.status === "Blocked").length} blocked` },
    { label: "Booked / Held", value: String(locked), note: `${money(sum(st.filter((x) => x.status === "Booked" || x.status === "Allotted"), (x) => x.p))} booked · ${money(sum(st.filter((x) => x.status === "Available"), (x) => x.p))} open` },
    { label: "Needs Attention", value: String(noBlock + unrated), note: `${noBlock} no block · ${unrated} no rate`, alert: noBlock + unrated > 0 },
  ];
};
const PARKING_BAND = { paths: ["/api/parking-master", "/api/parking-slot-master"], figures: ([rates, slots]: any[]) => parkingFigures(list(rates), list(slots)) };
/** Reminder Setup's five tabs (the web's TABS) and the days its figures and Daily Summary cover. */
const REMINDER_TABS = [{ key: "setup-reminders", label: "Reminder Plans" }, { key: "setup-reminders-live", label: "Bookings Being Reminded" },
  { key: "setup-reminders-log", label: "Sent History" }, { key: "setup-reminders-daily", label: "Daily Summary" }, { key: "setup-reminders-paused", label: "Paused" }];
const REMINDER_DAYS = 15;
/** The web's message after Send Due Now (CrmReminderSetup.tsx runNow). */
const reminderRunMessage = (d: any) => {
  const rows = list(d?.summary), sent = rows.reduce((a, x) => a + (Number(x.sent) || 0), 0), failed = rows.find((x) => x.error);
  return failed ? `${failed.rule}: ${failed.error}` : sent ? `${sent} reminder${sent === 1 ? "" : "s"} sent`
    : rows.some((x) => x.outsideHours && x.due) ? "Outside send hours: deliveries wait until the window opens." : "Nothing was due";
};
/** The web's supply-category words (CrmGstRuleMaster.tsx APPLIES_TO_LABELS). */
export const GST_APPLIES_TO: Record<string, string> = {
  UNIT_PARKING: "Unit & Parking", EXTRA_WORK: "Extra Work", CONSTRUCTION_ON_CUSTOMER_LAND: "Construction on Customer Land",
  RESALE_FEE: "Resale Fee", EXTRA_WORK_LAND: "Extra Work (Plot/Land)", RESALE_FEE_LAND: "Resale Fee (Plot/Land)",
};
export const gstAppliesLabel = (a: unknown) => GST_APPLIES_TO[String(a ?? "")] || String(a ?? "");
const triOf = (v: unknown): boolean | null => (v === true || v === 1 || v === "1" ? true : v === false || v === 0 || v === "0" ? false : null);
const triCode = (v: unknown) => { const b = triOf(v); return b === true ? "1" : b === false ? "0" : ""; };
const gstTri = (v: unknown, yes: string, no: string) => { const b = triOf(v); return b === true ? yes : b === false ? no : "Any"; };
const gstHsnMissing = (r: Row) => !!r.HsnCode && r.HsnRate == null;
const gstBand = (r: Row) => (r.MinValue == null && r.MaxValue == null ? "Any amount"
  : [r.MinValue != null && `Above ${money(r.MinValue)}`, r.MaxValue != null && `Up to ${money(r.MaxValue)}`].filter(Boolean).join(", "));
/** The rule a sale falls under — the web simulator's copy of backend/services/gstRules.js resolveHsnCode: supply category,
 * amount slab, then the most specific (land, then usage), then priority, then the oldest. */
export function gstWinner(rows: Row[], appliesTo: string, amount: number, commercial: boolean | null, land: boolean | null): Row | null {
  const fits = rows.filter((r) => {
    if (!r.IsActive || r.AppliesTo !== appliesTo) return false;
    if (r.MinValue != null && !(amount > Number(r.MinValue))) return false;
    if (r.MaxValue != null && !(amount <= Number(r.MaxValue))) return false;
    const L = triOf(r.LandOwnedByCustomer), C = triOf(r.ForCommercial);
    if (land == null ? L !== null : L !== null && L !== land) return false;
    if (commercial == null ? C !== null : C !== null && C !== commercial) return false;
    return true;
  });
  const spec = (v: unknown) => (triOf(v) == null ? 1 : 0);
  fits.sort((a, b) => spec(a.LandOwnedByCustomer) - spec(b.LandOwnedByCustomer) || spec(a.ForCommercial) - spec(b.ForCommercial)
    || Number(a.Priority ?? 100) - Number(b.Priority ?? 100) || Number(a.Id) - Number(b.Id));
  return fits[0] ?? null;
}
/** "Booking" is the plan's fixed first row, never a milestone of its own (the web's isReservedBookingName). */
const isBookingMilestone = (name: unknown) => String(name ?? "").trim().toLowerCase() === "booking";
/** The web's "What it does" for a project type (src/pages/admin/masters/projectMaster/ProjectTypesTab.tsx behaviour). */
export const projectTypeBehaviour = (r: Record<string, unknown>) => [
  r.HasFloors ? "Tower (floors)" : "Site map (plots)",
  [r.SellsLand && "land (no GST)", r.SellsConstruction && "construction (GST)"].filter(Boolean).join(" + ") || "sells nothing",
  [r.SellsResidential && "residential", r.SellsCommercial && "commercial"].filter(Boolean).join(" + ") || "no usage",
  r.AllowsMultiUnitSale ? "many units / booking" : "1 unit / booking",
].join(" · ");
/** The web's "Used By": the projects, and the blocks that chose the type themselves. */
const projectTypeUsedBy = (r: Row) => (r.ProjectCount || r.BlockCount
  ? [r.ProjectNames, r.BlockCount ? `${r.BlockCount} block(s)` : ""].filter(Boolean).join(" · ") : "Not used yet");
/** A block's figures, read as the web reads them (src/pages/admin/masters/blockMaster/config.ts normalizeBlocks). */
export const blockFacts = (r: Row) => {
  const n = (v: unknown) => Number(v ?? 0) || 0;
  const units = n(r.UnitCount), booked = n(r.BookedUnits), held = n(r.HeldUnits);
  const avail = r.AvailableUnits != null ? n(r.AvailableUnits) : Math.max(0, units - booked - held);
  const parking = n(r.ParkingSlotCount), specs = n(r.SpecCount), types = n(r.SpecUnitTypeCount), active = !!r.IsActive;
  return { units, booked, held, avail, parking, allotted: n(r.AllottedParkingCount), floors: n(r.FloorCount), specs, types, active,
    locked: !!(r.LockBookingNo || r.LockHoldId != null || units > 0 || parking > 0),
    specsPending: active && types > 0 && specs < types };
};
/** The web's RERA specs mark (BlockMaster.tsx specBadge). */
export const blockSpecMark = (r: Row) => {
  const f = blockFacts(r);
  return f.types === 0 ? "No types yet" : f.specs >= f.types ? `${f.specs}/${f.types} ready` : `${f.specs}/${f.types} pending`;
};
/** The web's plans line: the block's own, else what it inherits. */
export const blockPlans = (r: Row) => (r.PaymentPlanNames ? String(r.PaymentPlanNames).split(/[|,]/).map((s) => s.trim()).filter(Boolean).join(", ")
  : r.InheritedPlanNames ? `Inherited: ${r.InheritedPlanNames}` : "Inherited (global active)");
/** Why a block can't be deleted (blockMaster/config.ts deleteLockReason). */
export const blockDeleteLock = (r: Row) => {
  const f = blockFacts(r);
  return r.LockBookingNo ? `Unit booked (${r.LockBookingNo})` : r.LockHoldId != null ? "Unit or parking slot on hold"
    : f.units ? `${f.units} active unit${f.units === 1 ? "" : "s"}` : f.parking ? `${f.parking} active parking slot${f.parking === 1 ? "" : "s"}` : null;
};
/** A unit read as the web reads it (src/pages/admin/masters/unitMaster/config.ts normalizeUnits): its own area and
 * rate, else its block's RERA spec; the status from its locks. */
export const unitFacts = (r: Row) => {
  const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const own = { carpet: num(r.CarpetAreaSqFt), builtUp: num(r.BuiltUpAreaSqFt), sbu: num(r.SuperBuiltUpAreaSqFt), rate: num(r.RatePerSqFt) };
  const spec = { carpet: num(r.SpecCarpetAreaSqFt), builtUp: num(r.SpecBuiltUpAreaSqFt), sbu: num(r.SpecSuperBuiltUpAreaSqFt), rate: num(r.SpecBaseRatePerSqFt) };
  const sbu = own.sbu ?? spec.sbu ?? num(r.AreaSqFt), rate = own.rate ?? spec.rate, active = !!r.IsActive;
  const status = !active ? "Blocked" : r.LockBookingNo ? "Booked" : r.LockHoldId != null ? "On Hold" : r.LockApplicationNo ? "Applied" : "Available";
  return { carpet: own.carpet ?? spec.carpet, sbu, rate, active, status,
    basePrice: sbu != null && rate != null && sbu > 0 && rate > 0 ? Math.round(sbu * rate) : null,
    rateIsCustom: own.rate != null && spec.rate != null && Math.abs(own.rate - spec.rate) > 0.01,
    rooms: Number(r.RoomCount ?? 0) || 0 };
};
/** What locks a unit (unitMaster/config.ts unitLockReason). */
export const unitLock = (r: Row) => (r.LockBookingNo ? `Booked (${r.LockBookingNo})` : r.LockHoldId != null ? "On Hold"
  : r.LockApplicationNo ? `Applied (${r.LockApplicationNo})` : null);
/** The web's plans line for a unit. */
export const unitPlans = (r: Row) => (r.PaymentPlanNames ? String(r.PaymentPlanNames).split(/[|,]/).map((s) => s.trim()).filter(Boolean).join(", ")
  : r.InheritedPlanNames ? `Inherited: ${r.InheritedPlanNames}` : "Inherited (global)");
/** A plot's status, as the web reads it (src/pages/CRM/plotMaster/config.tsx plotStatus). */
export const plotStatusOf = (r: Row): { kind: "available" | "applied" | "held" | "booked" | "converted"; label: string } =>
  r.ConvertedUnitId ? { kind: "converted", label: "Converted" } : r.LockBookingNo ? { kind: "booked", label: `Booked · ${r.LockBookingNo}` }
    : r.LockApplicationNo ? { kind: "applied", label: `Applied · ${r.LockApplicationNo}` } : r.LockHoldId ? { kind: "held", label: "On hold" }
      : { kind: "available", label: "Available" };
/** The web's estimated land value: area × rate. */
export const plotValue = (r: Row) => { const a = Number(r.AreaSqFt || 0), rate = Number(r.RatePerSqFt || 0); return a > 0 && rate > 0 ? Math.round(a * rate) : null; };
/** A payment plan read as the web reads it (src/pages/CRM/paymentPlans/config.tsx normalizePlans). */
export const planFacts = (r: Row) => {
  const json = (s: unknown) => { try { const v = JSON.parse(String(s ?? "")); return Array.isArray(v) ? v : []; } catch { return []; } };
  const milestones = json(r.MilestonesJson).map((m: any) => ({ name: String(m.name ?? ""), pct: Number(m.pct) || 0 }));
  const projects: string[] = json(r.ProjectsJson).map((x: any) => String(x.ProjectName ?? ""));
  const total = Number(r.TotalPercent ?? 0) || 0;
  return { milestones, projects, tagged: projects.length > 0, active: !!r.IsActive, balanced: Math.round(total * 100) === 10000, total,
    activeBookings: Number(r.ActiveBookingCount ?? 0) || 0, totalBookings: Number(r.TotalBookingCount ?? 0) || 0, openApps: Number(r.OpenApplicationCount ?? 0) || 0 };
};
/** The web's buyer schedule: the booking amount first, then each milestone's share of the balance (simulateSchedule). */
export const planSchedule = (value: number, booking: number, milestones: { name: string; pct: number }[]) => {
  const safe = Math.max(0, Number.isFinite(value) ? value : 0), first = Math.min(safe, Math.max(0, Number.isFinite(booking) ? booking : 0)), balance = Math.max(0, safe - first);
  let cumulative = 0;
  return milestones.map((m, i) => { const amount = i === 0 ? Math.round(first) : Math.round((balance * m.pct) / 100); cumulative += amount; return { name: m.name, pct: i === 0 ? 0 : m.pct, amount, cumulative }; });
};
// Setup forms' shared choices: a project, and a block of the project chosen in the form.
const PROJECT_CHOICE: EditField = { key: "ProjectId", label: "Project", kind: "choice", newOnly: true, asId: true, clears: ["BlockId"],
  optionsFrom: { path: "/api/business/dropdown", pick: (b) => list(b?.projects).map((p) => ({ value: String(p.id), label: String(p.name) })) } };
const blockChoice = (label: string, whole?: string): EditField => ({ key: "BlockId", label, kind: "choice", newOnly: true, asId: true,
  options: whole ? [{ value: "", label: whole }] : undefined,
  optionsFrom: { path: "/api/block-master", pick: (b, v) => list(b).filter((x) => String(x.ProjectId) === String(v.ProjectId) && x.IsActive !== false).map((x) => ({ value: String(x.Id), label: String(x.BlockName) })) } });
/** Only an available plot is changed or deleted (CrmPlotMaster.tsx). */
const plotLock = (r: Row) => (r.ConvertedUnitId ? "Already converted to villa unit" : r.LockBookingNo ? `Booked (${r.LockBookingNo})` : r.LockHoldId ? "Hold active" : null);
const PARKING_TYPE_CHOICE: EditField = { key: "ParkingType", label: "Parking Type", kind: "choice",
  optionsFrom: { path: "/api/parking-master/types", pick: (b) => (Array.isArray(b) ? b : []).map((t: string) => ({ value: t, label: t })) } };
/** The web's check on a plan's milestones (PlanFormDialog.tsx save). */
export type PlanItem = { MilestoneMasterId: string; MilestoneName: string; Percent: string };
export const planItemsTotal = (items: PlanItem[]) => Math.round(items.reduce((s, i) => s + (parseFloat(i.Percent) || 0), 0) * 100) / 100;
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
/** The step an agreement is on (agreement/config.tsx agreementCurrentIndex): -1 once registered or cancelled. */
const agreementIndex = (r: Row): number => (r.Status === "Registered" || r.Status === "Cancelled" ? -1 : r.Status === "Executed" ? AGREEMENT_STEPS.length - 1
  : AGREEMENT_STEPS.findIndex(([, k], i) => r[`D_${k}`] !== 1 && (i === 0 || r[`D_${AGREEMENT_STEPS[i - 1][1]}`] === 1)));
const agreementStep = (r: Row): string => {
  if (r.Status === "Registered" || r.Status === "Cancelled") return "";
  const n = AGREEMENT_STEPS.length;
  if (r.Status === "Executed") return `Step ${n} of ${n}: executed, to register`;
  return stepLine(AGREEMENT_STEP_NAMES, agreementIndex(r), "Complete");
};
// When each step began (agreement/config.tsx STEP_SINCE, copied: the app can't load web code). Keep in step with the web.
const AGREEMENT_STEP_SINCE: ((r: Row) => string | null | undefined)[] = [
  (r) => r.CreatedAt, (r) => r.CreatedAt, (r) => r.CreatedAt, (r) => r.CreatedAt,
  (r) => r.SeniorApprovedAt, (r) => r.SentToCustomerAt, (r) => r.CustomerApprovedAt, (r) => r.AgreementDate, (r) => r.UpdatedAt,
];
/** Whole days on the current step (agreementDaysAtStep), or null when it isn't on one. */
export const agreementDaysAtStep = (r: Row): number | null => {
  const i = agreementIndex(r), since = i >= 0 ? AGREEMENT_STEP_SINCE[i]?.(r) : null;
  return since ? Math.max(0, Math.floor((Date.now() - new Date(since).getTime()) / 86_400_000)) : null;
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
/** Days the application has been with the authority (still open), or took (approved) (CrmMutation.tsx daysOpen). */
export const mutationDays = (m: Row): number | null => {
  if (!m.ApplicationDate) return null;
  const end = m.Status === "Approved" && m.ApprovedDate ? new Date(m.ApprovedDate) : new Date();
  return Math.max(0, Math.floor((end.getTime() - new Date(m.ApplicationDate).getTime()) / 86_400_000));
};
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
/** Days a NOC took to issue, or has been open since it was requested (CrmNoc.tsx daysOpen). */
export const nocDays = (n: Row): number | null => {
  const start = n.NocDate || n.CreatedAt;
  if (!start) return null;
  const end = n.Status === "Issued" && n.IssuedDate ? new Date(n.IssuedDate) : new Date();
  return Math.max(0, Math.floor((end.getTime() - new Date(start).getTime()) / 86_400_000));
};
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
/** The works under way on a site, the first three (the web's "Active now"). */
const nowText = (r: Row) => (Array.isArray(r.now) ? r.now : r.now ? [r.now] : []).slice(0, 3).map((w: any) => `${stepName(w)}${w?.pct != null ? ` (${w.pct}%)` : ""}`).join(" · ");
const stepName = (s: any) => (s == null ? "" : typeof s === "string" ? s : s.label ?? s.name ?? s.title ?? "");

// ── The lists' tabs and figures ───────────────────────────────────────────────
const ALL = "All";
/** Bookings that ended: nothing on them is due, though their unpaid milestones stay on record. */
export const CLOSED_BOOKING = ["Cancelled", "Rejected", "Transferred", "UnitChanged"];
// The server's overdue buckets (crmPayments.js LEDGER_AGES): each ledger row carries A_<key>, the web shows them as the aging chips.
const LEDGER_AGES = [["d30", "1–30 days late"], ["d60", "31–60 days late"], ["d90", "61–90 days late"], ["d90p", "Over 90 days late"]] as const;
const view = (key: string, label: string, test: (r: Row, body?: any) => boolean = () => true, hint?: string) => ({ key, label, test, hint });
const is = (s: string) => (r: Row) => r.Status === s;
const anyOf = (...s: string[]) => (r: Row) => s.includes(r.Status);
const n = (rows: Row[], test: (r: Row) => boolean = () => true) => rows.filter(test).length.toLocaleString("en-IN");
const sum = (rows: Row[], of: (r: Row) => unknown) => Math.round(rows.reduce((s, r) => s + (Number(of(r)) || 0), 0) * 100) / 100;
const cr = (v: unknown) => `₹${formatCompactINR(Number(v) || 0)}`;
const share = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
const leadLate = (r: Row) => !r.CustomerId && !!r.DateGenerated && Date.now() - new Date(r.DateGenerated).getTime() > 7 * 864e5;
const madeThisMonth = (r: Row) => { const t = new Date(); return !!r.CustomerId && !!r.CustomerCreatedAt && new Date(r.CustomerCreatedAt) >= new Date(t.getFullYear(), t.getMonth(), 1); };
const appInProcess = (r: Row) => r.Stage === "InProcess" || (r.Stage === "Converted" && r.BookingStatus !== "Approved");
const appOpen = (r: Row) => r.Stage === "InProcess" && r.Status === "Pending";
const appHasProperty = (r: Row) => !!(r.PreferredUnitId != null || r.PreferredUnitIdsCsv || r.PreferredPlotIdsCsv || r.IsParkingOnly);
/** Bookings sent back, or sent again for a recheck (GET /api/crm/dashboard/sent-back). */
/** Which application step holds what each Data Review item checks (the web's CHECKLIST_ITEM_STEP, applications/config.tsx). */
export const CHECKLIST_ITEM_STEP: Record<string, number> = {
  ProjectUnitRate: 1, PaymentPlanAmounts: 1, BrokerDetails: 1, SourceAssignment: 1, ParkingExtraCharges: 2, ApplicantKyc: 4, Documents: 6, BankDepositMode: 7,
};
export const checklistStep = (itemKey: unknown) => (typeof itemKey === "string" && CHECKLIST_ITEM_STEP[itemKey]) || 1;
/** An application's sent-back rows (GET /api/crm/dashboard/sent-back), the web's useSentBackFor. */
export const appSentBack = (b: any, appId: unknown) => list(b?.rows).filter((x) => (x.Kind === "booking" || x.Kind === "review") && Number(x.ApplicationId) === Number(appId));
/** The web's sentBackTurns (CrmListToolbar.tsx): a booking sent back to an approval stage (not Data Review) is that
 *  approver's turn, "Reapprove", shown only to someone who can approve it; else SentBack (the preparer corrects) or
 *  Resubmitted. */
const appTurn = (b: any, appId: unknown) => {
  let turn: "SentBack" | "Resubmitted" | "Reapprove" | null = null;
  for (const x of appSentBack(b, appId)) {
    const withApprover = x.State === "SentBack" && x.Kind === "booking" && !!x.Stage && x.Stage !== "Review";
    if (withApprover && !x.CanApprove) continue;
    const t = withApprover ? "Reapprove" : (x.State as "SentBack" | "Resubmitted");
    if (turn !== "SentBack") turn = turn === "Reapprove" && t === "Resubmitted" ? turn : t;
  }
  return turn;
};
const sentBackIds = (b: any, state: string) => new Set(list(b?.rows).filter((x) => x.State === state && (x.Kind === "booking" || x.Kind === "review")).map((x) => Number(x.BookingId)));
const unitChangeOpen = (r: Row) => !["Completed", "Rejected", "Withdrawn"].includes(r.Status);
const live = (r: Row) => !r.Closed;
const creditNoteIssued = (r: Row) => ["On invoice", "On advance", "Past deadline"].includes(creditNoteKind(r));
const loanIs = (s: string) => (r: Row) => (r.SanctionStatus || "NotApplied") === s;
const journeyDone = (r: Row) => Number(r.StepCount) > 0 && r.DoneCount === r.StepCount;
const NOC_STATUS: Record<string, string> = { Pending: "Awaiting approval", Approved: "To be issued" };
/** A project's applications still with the authority (the band's certificate list, crmOcCc's appsBy). */
const occcApps = (r: Row, band?: any): Row[] => list(Array.isArray(band) ? band[0] : null).filter((c) => c.Status === "Applied" && c.ProjectId === r.ProjectId);
/** The web's certification wording for a project. */
export const occcCertification = (p: Row) => (p.Received === 1 ? "Certified" : Number(p.CoveredBlocks) > 0 ? "Partly certified" : "Not certified");
const CERT_OVERDUE_DAYS = 45;
const parkingLinked = (r: Row) => r.BookingId != null && !r.BookingIsParkingOnly;
const brokerageNet = (r: Row) => r.NetPayable ?? r.ComputedAmount;
const ticketLate = (r: Row) => !!r.SlaDueDate && !["Resolved", "Closed"].includes(r.Status) && new Date(r.SlaDueDate) < new Date();
/** Days from today to the next call: below 0 overdue, NaN when none is set. */
const callDay = (r: Row) => (r.LastCallId && r.NextCallDate ? Math.round((new Date(String(r.NextCallDate).slice(0, 10)).getTime() - new Date(new Date().toLocaleDateString("en-CA")).getTime()) / 864e5) : NaN);
/** Days from today to a date (negative = past): the recheck flag's age. */
/** A legal journey's share done and its start, for the Legal Milestones orders. */
const lmDone = (r: Row) => (Number(r.StepCount) ? Number(r.DoneCount) / Number(r.StepCount) : 0);
const lmTime = (r: Row) => new Date(r.CreatedAt || 0).getTime();
const callDayOf = (d: unknown) => Math.round((new Date(String(d).slice(0, 10)).getTime() - new Date(new Date().toLocaleDateString("en-CA")).getTime()) / 86400000);
const caseOpen = (r: Row) => !["Completed", "Cancelled"].includes(r.Status);
const deedOpen = (r: Row) => !["Registered", "Cancelled"].includes(r.Status);

export const CRM_REGISTERS: CrmRegister[] = [
  // ── Buyers & Bookings ──────────────────────────────────────────────────────
  {
    searchHint: "Search name, mobile, lead ID, location, salesperson…",
    views: [
      view("waiting", "Waiting", (r) => !r.CustomerId), view("overdue", "Overdue (> 7d)", leadLate), view("converted", "Made Customers", (r) => !!r.CustomerId),
      view("month", "This Month", madeThisMonth), view(ALL, "All Leads"),
    ],
    band: { figures: (_b, rows) => [
      { label: "Waiting for Customer", value: n(rows, (r) => !r.CustomerId), note: "Ready to convert to CRM customer" },
      { label: "Waiting > 7 Days", value: n(rows, leadLate), note: "Older than 1 week", alert: rows.some(leadLate) },
      { label: "Made Customers", value: n(rows, (r) => !!r.CustomerId), note: "Already in CRM Customers" },
      { label: "Converted This Month", value: n(rows, madeThisMonth), note: "Customers created this month" },
    ] },
    key: "leads", about: "Handed over from Sales Automation", icon: UserRound, label: "Leads", group: "Buyers & Bookings", pages: ["crm-leads"], path: "/api/crm/leads",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.CustomerName || r.LeadUid, sub: (r) => joinDot(r.LeadUid, r.Mobile),
    lines: (r) => [
      joinDot([r.BhkPreference, r.PropertyType].filter(Boolean).join(" "), r.PreferredLocation, leadBudget(r)),
      joinDot(r.SourceType, r.ChannelPartnerName, r.SalespersonName),
      r.CustomerId && (r.LatestApplicationNo || (Number(r.ApplicationCount) > 0 && `${r.ApplicationCount} Application(s)`)),
      fmtDate(r.DateGenerated),
    ],
    searchIn: (r) => [r.CustomerName, r.Mobile, r.LeadUid, r.CustomerNo, r.Email, r.PreferredLocation, r.PropertyType, r.BhkPreference, r.SourceType, r.SalespersonName, r.ChannelPartnerName],
    open: (r) => (r.CustomerId ? { to: "customer", customerId: Number(r.CustomerId), title: r.CustomerName } : null),
    status: (r) => (r.CustomerId ? r.CustomerNo || "Customer" : "Waiting for Customer"),
    // A lead no customer carries yet: make the customer from it (the server refuses a lead already used).
    cardAction: [
      { label: "Create Customer", pages: ["crm-customers"], right: "create", when: (r) => !r.CustomerId,
        to: (r) => ({ screen: "CrmCustomerForm", params: { lead: { Id: Number(r.Id), LeadUid: r.LeadUid, CustomerName: r.CustomerName, Mobile: r.Mobile, AltMobile: r.AltMobile, Email: r.Email } } }) },
      { label: "View Application", pages: [], right: "edit", outline: true, when: (r) => !!r.CustomerId && !!r.LatestApplicationId, open: (r) => ({ to: "application", applicationId: Number(r.LatestApplicationId) }) },
      { label: "Start Application", pages: ["crm-applications"], right: "create", when: (r) => !!r.CustomerId && !r.LatestApplicationId,
        to: (r) => ({ screen: "CrmApplicationForm", params: { customer: { Id: Number(r.CustomerId), Name: r.CustomerName } } }) },
    ],
    dateOf: (r) => r.DateGenerated, projectOf: () => null,
    empty: "No leads handed over to the CRM.",
  },
  {
    createAction: { label: "New customer", pages: ["crm-customers"], screen: "CrmCustomerForm" },
    // The web Customers page's Import (CrmCustomerImportDialog), from the converted leads.
    listAction: { label: "Import", pages: ["crm-customers"], right: "create", screen: "CrmCustomerImport" },
    searchHint: "Search name, mobile, email, PAN, code, city…",
    views: [
      view(ALL, "All Customers"), view("buyers", "Active Buyers", (r) => Number(r.ApplicationCount) > 0),
      { ...view("kyc", "Missing KYC", (r) => !r.PanNo || !r.Email || !(r.PermanentAddress || r.CurrentAddress)), empty: "All customers have complete KYC." },
      view("invoice", "Invoice Billing", (r) => r.InvoiceMode === "Invoice"), view("none", "No Apps Yet", (r) => !(Number(r.ApplicationCount) > 0)),
    ],
    picks: [
      { key: "missing", title: "Filter missing field:", all: "Any field", views: ["kyc"], options: [
        { value: "pan", label: "Missing PAN", test: (r) => !r.PanNo },
        { value: "email", label: "Missing Email", test: (r) => !r.Email },
        { value: "address", label: "Missing Address", test: (r) => !(r.PermanentAddress || r.CurrentAddress) },
      ] },
      { key: "billing", title: "Billing mode", all: "All billing", notViews: ["invoice"], options: [
        { value: "Invoice", label: "Invoice (GST)", test: (r) => r.InvoiceMode === "Invoice" },
        { value: "NonInvoice", label: "Non-invoice", test: (r) => r.InvoiceMode !== "Invoice" },
      ] },
    ],
    noMatch: "No customers match these filters.",
    cardAction: { label: "New application", pages: ["crm-applications"], right: "create", outline: true, when: (r) => r.IsActive !== false,
      to: (r) => ({ screen: "CrmApplicationForm", params: { customer: { Id: Number(r.Id), Name: r.CustomerName } } }) },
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
    searchIn: (r) => [r.CustomerName, r.Mobile, r.CustomerNo, r.Email, r.PanNo, r.ProjectNames, r.CurrentCity, r.PermanentCity],
    ledger: {
      valueLabel: "Customers",
      ring: (r) => {
        const hasApp = Number(r.ApplicationCount) > 0;
        const kycOk = !!(r.PanNo && r.Email && (r.PermanentAddress || r.CurrentAddress));
        return hasApp
          ? [{ pct: kycOk ? 100 : 65, color: kycOk ? MONEY_TONE.received : "#FBBF24" }]
          : kycOk ? [{ pct: 35, color: MONEY_TONE.held }] : [];
      },
      amount: (r) => (Number(r.ApplicationCount) > 0 ? plural(r.ApplicationCount, "app") : "No apps yet"),
      where: (r) => joinDot(r.CustomerNo, r.CurrentCity || r.PermanentCity || r.Mobile),
      note: (r) => joinDot(!r.PanNo && "Missing PAN", String(r.ProjectNames ?? "").split("|").filter(Boolean).join(", ")),
      late: (r) => !r.PanNo,
      total: (rows) => {
        if (!rows.length) return null;
        const buyers = rows.filter((r) => Number(r.ApplicationCount) > 0).length;
        const kycMissing = rows.filter((r) => !r.PanNo || !r.Email || !(r.PermanentAddress || r.CurrentAddress)).length;
        const invoice = rows.filter((r) => r.InvoiceMode === "Invoice").length;
        return {
          value: String(rows.length),
          note: `${invoice} invoice billing`,
          // The bar splits buyers from the rest; missing KYC cuts across both, so it is only a figure.
          parts: [
            { label: "Active buyers", value: String(buyers), share: buyers, tone: MONEY_TONE.received },
            { label: "No apps yet", value: String(rows.length - buyers), share: rows.length - buyers, tone: MONEY_TONE.left },
            { label: "Missing KYC", value: String(kycMissing), share: 0 },
          ],
        };
      },
    },
    open: (r) => ({ to: "customer", customerId: Number(r.Id), title: r.CustomerName }),
    dateOf: (r) => r.CreatedAt, projectOf: () => null,
    empty: "No customers yet. Register one with New customer, or from a converted lead.",
  },
  {
    createAction: { label: "New application", pages: ["crm-applications"], screen: "CrmApplicationForm" },
    searchHint: "Search name, mobile, application no…",
    // The web's three stages, and inside In Process what each one waits on.
    views: [
      { ...view("InProcess", "In Process", appInProcess), empty: "No applications in process yet." }, view("draft", "Not submitted", (r) => appInProcess(r) && r.Status === "Draft"),
      view("noProperty", "No property selected", (r) => appOpen(r) && !appHasProperty(r)), view("unitUnavailable", "Unit unavailable", (r) => appOpen(r) && !!r.UnitUnavailableForBooking),
      view("readyToBook", "Ready to book", (r) => appOpen(r) && appHasProperty(r) && !r.UnitUnavailableForBooking && !r.UnitChangeNo),
      view("inApproval", "Booking in approval", (r) => r.Stage === "Converted" && r.BookingStatus !== "Approved"),
      { ...view("Converted", "Converted", (r) => r.Stage === "Converted" && r.BookingStatus === "Approved"), empty: "No converted applications yet." },
      { ...view("NotConverted", "Not Converted", (r) => r.Stage === "NotConverted"), empty: "No rejected or cancelled applications yet." },
    ],
    // Sent back / resubmitted bookings, for the Correct and Re-approve keys.
    band: { path: "/api/crm/dashboard/sent-back", figures: () => [] },
    noMatch: "No applications match these filters. Clear filters or try a broader search.",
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
        r.DeedStatus === "Registered" ? "Deed Registered — cancellation not applicable" : null,
      ];
    },
    searchIn: (r) => [r.ApplicantName, r.Mobile, r.ApplicationNo, r.InterestedProject, r.InterestedUnit, r.BookingNo, applicationStatus(r)],
    // An application opens itself (its steps); once it has a booking, the booking.
    // The web opens the application itself, also once it became a booking (its booking is a key inside).
    open: (r) => (r.IsParkingOnly ? { to: "parking-application" as const, applicationId: Number(r.Id) } : { to: "application" as const, applicationId: Number(r.Id) }),
    dateOf: (r) => r.DateOfApply || r.CreatedAt, amountOf: applicationValue, projectOf: (r) => applicationProperty(r).project,
    cardAction: [
      {
        // The web's retry key (CrmApplication.tsx canCreateBooking): a booking is normally made on submit.
        label: "Create booking", pages: ["crm-applications"], right: "edit",
        when: (r) => r.Status === "Pending" && r.Stage !== "Converted" && !r.UnitUnavailableForBooking && !r.UnitChangeNo
          && !!(r.PreferredUnitId != null || r.PreferredUnitIdsCsv || r.PreferredPlotIdsCsv || r.IsParkingOnly),
        call: (r) => ({ path: `/api/crm/applications/${r.Id}/create-booking`, method: "POST", done: (d) => `Booking ${d?.booking?.BookingNo || "created"} — payment milestones auto-generated` }),
      },
      // The web's row keys: Correct opens the form at the first step Data Review flagged; Re-approve opens the booking.
      { label: "Correct", pages: ["crm-applications"], right: "edit", when: (r, b) => appTurn(b, r.Id) === "SentBack",
        to: (r, b) => {
          const steps = appSentBack(b, r.Id).filter((x) => x.Kind === "review" && x.State === "SentBack").map((x) => checklistStep(x.ItemKey));
          return { screen: "CrmApplicationForm", params: { applicationId: Number(r.Id), ...(steps.length ? { step: Math.min(...steps) } : {}) } };
        } },
      { label: "Re-approve", pages: [], right: "edit", outline: true, when: (r, b) => appTurn(b, r.Id) === "Reapprove" && !!r.BookingId,
        open: (r) => ({ to: "booking", bookingId: Number(r.BookingId), title: String(r.BookingNo || "Booking") }) },
      { label: "Fix & Resubmit", pages: ["crm-applications"], right: "edit", when: (r) => r.Status === "Rejected" && !r.BookingId,
        to: (r) => ({ screen: "CrmApplicationForm", params: { applicationId: Number(r.Id) } }) },
      { label: "Request Booking Cancellation", pages: ["crm-cancellations"], right: "create", outline: true, danger: true,
        when: (r) => !!r.BookingId && r.BookingStatus !== "Cancelled" && r.DeedStatus !== "Registered",
        to: (r) => ({ screen: "CrmCancellationNew", params: { bookingId: Number(r.BookingId) } }) },
    ],
    empty: "No applications yet.",
  },
  {
    searchHint: "Search name, booking no, unit…",
    views: [
      view(ALL, "All bookings"), ...["Pending", "Approved", "Rejected", "Cancelled", "Transferred", "UnitChanged"].map((s) => view(s, words(s), (r) => r.Status === s)),
      view("SentBack", "Sent back", (r, b) => sentBackIds(b, "SentBack").has(Number(r.Id))), view("Resubmitted", "Resubmitted", (r, b) => sentBackIds(b, "Resubmitted").has(Number(r.Id))),
    ],
    band: { path: "/api/crm/dashboard/sent-back", figures: () => [] },
    key: "bookings", about: "Track approvals, payment progress, and the next step for each booking.", icon: ClipboardList, label: "Bookings", group: "Buyers & Bookings", pages: ["crm-bookings"], path: "/api/crm/bookings?includeCancelled=1",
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
    ledger: {
      valueLabel: "Value",
      ring: (r) => { const m = bookingMoney(r); const of = (v: number) => (m.grand > 0 ? Math.min(100, (v / m.grand) * 100) : 0);
        const cleared = of(m.cleared); return [{ pct: cleared, color: MONEY_TONE.received }, { pct: Math.min(of(m.onAcc), 100 - cleared), color: MONEY_TONE.held }]; },
      amount: (r) => `₹${formatCompactINR(bookingMoney(r).grand)}`,
      where: (r) => joinDot(r.UnitNo, r.ProjectName),
      note: (r) => joinDot(bookingStageNote(r), r.IsFrozen && (r.FreezeReason ? `Frozen: ${r.FreezeReason}` : "Frozen")),
      // Only bookings that still stand: their money is real.
      total: (rows) => {
        const live = rows.filter((r) => !CLOSED_BOOKING.includes(r.Status));
        if (!live.length) return null;
        const s = live.map(bookingMoney).reduce((t, m) => ({ grand: t.grand + m.grand, cleared: t.cleared + m.cleared, onAcc: t.onAcc + m.onAcc, due: t.due + m.due }));
        const inr = (v: number) => `₹${formatCompactINR(v, 2)}`;
        return { value: inr(s.grand), note: `${live.length} booking${live.length === 1 ? "" : "s"}`, parts: [
          { label: "Cleared", value: inr(s.cleared), share: s.cleared, tone: MONEY_TONE.received },
          { label: "On account", value: inr(s.onAcc), share: s.onAcc, tone: MONEY_TONE.held },
          { label: "Due", value: inr(s.due), share: s.due, tone: MONEY_TONE.left },
        ] };
      },
    },
    searchIn: (r) => [...buyerSearch(r), r.BlockName, r.Status],
    open: (r) => ({ to: "booking", bookingId: Number(r.Id), title: r.BookingNo }),
    dateOf: (r) => r.BookingDate, amountOf: (r) => bookingMoney(r).grand,
    empty: "No bookings yet. They appear when an application is approved, or when you create one.", noMatch: "No bookings match these filters.",
  },
  // The web page's five views (CrmWelcomeCalls.tsx; crmWelcomeCalls.js GET /board?tab=), one switch over them.
  ...([
    ["welcome-calls", "queue", "Welcome Calls", "The call queue is clear — every approved booking has been welcomed."],
    ["welcome-checklist", "checklist", "Checklist Due", "No welcomed bookings are waiting on verification submission."],
    ["welcome-recheck", "recheck", "Recheck", "No open checklist recheck flags."],
    ["welcome-verified", "verified", "Verified", "No verified & locked welcome call dossiers yet."],
  ] as const).map(([key, tab, label, empty]): CrmRegister => ({
    key, label, empty, about: "Approved bookings waiting for their call", icon: PhoneCall, group: "Buyers & Bookings", webPath: "/crm/welcome-calls", pages: ["crm-welcome-calls"],
    path: `/api/crm/welcome-calls/board?tab=${tab}`, serverSearch: true, searchHint: "Search customer, mobile, booking, unit…",
    switcher: tab === "queue" ? [{ key: "welcome-calls", label: "Pending Calls" }, { key: "welcome-checklist", label: "Checklist Due" }, { key: "welcome-recheck", label: "Recheck" }, { key: "welcome-verified", label: "Verified" }, { key: "call-history", label: "Call History" }] : undefined,
    switcherCounts: tab === "queue" ? { path: "/api/crm/welcome-calls/board/counts", pick: (b) => ({ "welcome-calls": b?.tabs?.queue, "welcome-checklist": b?.tabs?.checklist, "welcome-recheck": b?.tabs?.recheck, "welcome-verified": b?.tabs?.verified, "call-history": b?.tabs?.history }) } : undefined,
    views: tab === "queue" ? [
      view(ALL, "All"), view("neverCalled", "Never called", (r) => !r.LastCallId, "Approved, 0 call attempts"), view("overdue", "Overdue follow-up", (r) => callDay(r) < 0, "Scheduled date passed"),
      view("dueToday", "Due today", (r) => callDay(r) === 0, "Callback scheduled today"),
      view("unreachable3", "3+ missed calls", (r) => Number(r.ConsecutiveNonReached) >= 3, "Consecutive non-reached"), view("scheduled", "Scheduled later", (r) => callDay(r) > 0, "Future callback date set"),
    ] : tab === "checklist" ? [
      view(ALL, "All"), view("incomplete", "Items remaining", (r) => Number(r.CheckedCount) < Number(r.ChecklistTotal), "Verification not all ticked"),
      view("readyToSubmit", "Ready to submit", (r) => Number(r.CheckedCount) >= Number(r.ChecklistTotal) && !(Number(r.OpenRecheckCount) > 0), "All ticked, zero open flags"), view("hasRecheck", "Has open recheck", (r) => Number(r.OpenRecheckCount) > 0),
      view("missingFinancing", "Financing not set", (r) => !String(r.FinancingType ?? "").trim(), "Self-funded or home loan"),
      view("planDisputed", "Plan disputed", (r) => r.PaymentPlanConfirmed === false, "Customer objected to plan"),
    ] : tab === "recheck" ? [
      // The web's Recheck chips (crmWelcomeCalls.js focus=aging / multi).
      view(ALL, "All"), view("aging", "Open 3+ days", (r) => !!r.OldestFlaggedAt && callDayOf(r.OldestFlaggedAt) <= -3), view("multi", "2+ open flags", (r) => Number(r.OpenRecheckCount) >= 2),
    ] : undefined,
    people: [{ param: "assignedTo", title: "Booking owner", all: "All owners", mine: "My bookings", extra: [{ value: "unassigned", label: "Unassigned bookings" }] }],
    noMatch: "No records match the current filters. Clear filters or adjust your search.",
    rows: (b) => list(b?.rows), id: (r) => String(r.BookingId),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.ProjectName, r.UnitNo),
    status: (r) => (tab === "recheck" ? `${plural(r.OpenRecheckCount, "recheck")}` : tab === "verified" ? "Verified" : r.LastOutcome ? OUTCOME_LABEL[r.LastOutcome] ?? r.LastOutcome : "Not called"),
    lines: (r) => (tab === "queue" ? [
      joinDot(r.LastCallDate ? `Last call ${fmtDate(r.LastCallDate)}` : r.BookingDate && `Booked ${fmtDate(r.BookingDate)}`, Number(r.AttemptCount) > 0 && plural(r.AttemptCount, "call")),
      r.NextCallDate && `Next call ${fmtDate(r.NextCallDate)}`,
      Number(r.ConsecutiveNonReached) > 1 && `${r.ConsecutiveNonReached} calls in a row not reached`,
    ] : tab === "checklist" ? [
      `${r.CheckedCount} of ${r.ChecklistTotal} items checked`,
      joinDot(r.FinancingType === "LoanFinanced" ? "Loan" : r.FinancingType === "SelfFunded" ? "Self-funded" : "Financing not set", r.PaymentPlanConfirmed === false && "Plan disputed", Number(r.OpenRecheckCount) > 0 && plural(r.OpenRecheckCount, "open recheck")),
      r.LastCallDate && `Welcomed ${fmtDate(r.LastCallDate)}`,
    ] : tab === "recheck" ? [
      r.FlaggedReason, joinDot(r.RequestedByName && `By ${r.RequestedByName}`, r.OldestFlaggedAt && fmtDate(r.OldestFlaggedAt)),
    ] : [joinDot(r.SubmittedAt && `Submitted ${fmtDate(r.SubmittedAt)}`, r.SubmittedByName), r.AgreementNo && `Agreement ${r.AgreementNo}`]),
    dateOf: (r) => (tab === "verified" ? r.SubmittedAt : r.NextCallDate) || r.BookingDate,
    open: (r) => (r.BookingId ? { to: "welcome-call" as const, bookingId: Number(r.BookingId), title: r.ApplicantName || "Welcome Call" } : null),
    mobile: (r) => r.Mobile,
    cardAction: tab === "queue" ? { label: "Log call", pages: ["crm-welcome-calls"], right: "create", to: (r) => ({ screen: "CrmWelcomeCall", params: { bookingId: Number(r.BookingId), title: r.ApplicantName } }) } : undefined,
  })),
  {
    searchHint: "Search customer, mobile, booking or project…",
    views: [view(ALL, "All"), view("Pending", "Pending", (r) => !r.IsComplete), view("Complete", "Complete", (r) => !!r.IsComplete)],
    band: {
      lead: (_b, rows) => {
        const done = rows.filter((r) => r.IsComplete).length, left = rows.length - done, welcomed = rows.filter((r) => !r.IsComplete && r.LastCallOutcome === "Welcomed").length;
        return { value: `${share(done, rows.length)}%`, note: left > 0 ? `${left} booking${left === 1 ? "" : "s"} pending KYC · ${welcomed} already welcomed` : "Every approved booking has complete Bank & KYC on file." };
      },
      figures: (_b, rows) => [
        { label: "Approved bookings", value: n(rows), note: "Under active filters" },
        { label: "KYC pending", value: n(rows, (r) => !r.IsComplete), note: `${n(rows, (r) => !r.IsComplete && r.LastCallOutcome === "Welcomed")} already welcomed`, alert: rows.some((r) => !r.IsComplete) },
        { label: "KYC complete", value: n(rows, (r) => !!r.IsComplete), note: "Ready for agreement" },
        { label: "Self / Loan", value: `${n(rows, (r) => r.FinancingType === "SelfFunded")} / ${n(rows, (r) => r.FinancingType === "LoanFinanced")}`, note: "Financing mix" },
      ],
    },
    key: "customer-bank-details", about: "Bank, identity, income and financing for each approved booking, captured before the agreement is prepared.", icon: FileText, label: "Customer Bank Details", group: "Buyers & Bookings", pages: ["crm-customer-bank-details"], path: "/api/crm/customer-bank-details",
    // The web page's table (CrmCustomerBankDetails.tsx): KYC Complete / Pending, financing, welcome call; a row opens Bank and KYC.
    rows: list, id: (r) => String(r.BookingId),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.ProjectName, r.UnitNo),
    status: (r) => (r.IsComplete ? "Complete" : "Pending"),
    lines: (r) => [
      r.Mobile,
      joinDot(`Financing: ${r.FinancingType === "LoanFinanced" ? "Loan" : r.FinancingType === "SelfFunded" ? "Self-funded" : "—"}`,
        r.LastCallOutcome === "Welcomed" ? "Welcomed" : "Welcome Pending"),
    ],
    searchIn: (r) => [r.ApplicantName, r.BookingNo, r.ProjectName, r.Mobile, r.UnitNo],
    open: (r) => (r.BookingId ? { to: "bank-details", bookingId: Number(r.BookingId), row: r } : null),
    mobile: (r) => r.Mobile,
    empty: "No approved bookings yet.", noMatch: "No approved bookings match the active filters.",
  },
  {
    searchHint: "Search booking, customer, unit, reason…",
    views: [...["Pending", "Approved", "Rejected"].map((s) => view(s, s, is(s))), view(ALL, "All requests")],
    band: {
      lead: (_b, rows, approver) => ({ value: n(rows, is("Pending")), note: approver ? "Waiting for your decision" : "Waiting for an approver" }),
      figures: (_b, rows) => [
        { label: "Approved", value: n(rows, is("Approved")), note: "Applied to booking" }, { label: "Rejected", value: n(rows, is("Rejected")), note: "Not applied" },
        { label: "All requests", value: n(rows), note: "Under current filters" },
      ],
    },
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
    searchIn: (r) => [r.ApplicantName, r.BookingNo, r.Status, r.UnitNo, r.ProjectName, r.Reason, r.RequestedByName],
    open: (r) => ({
      to: "booking-amendment" as const,
      amendmentId: Number(r.Id),
      title: `${r.BookingNo || "Amendment"} · ${amendChange(r)}`,
      amendment: r,
    }),
    dateOf: (r) => r.RequestedAt,
    cardAction: [...["approve", "reject"].map((action): CardAction => ({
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
    })), {
      label: "Withdraw request", outline: true, pages: ["crm-bookings"], right: "edit", owner: (r) => r.RequestedBy, when: (r) => r.Status === "Pending",
      dialog: (r) => ({
        title: `Withdraw Amendment · ${r.BookingNo}`, rows: [["Change", amendChange(r)], ["Customer", r.ApplicantName]],
        notes: { label: "Withdrawal reason (optional)", placeholder: "Why is this request being withdrawn?", key: "Notes" },
        cancel: "Cancel", confirm: "Withdraw request", busy: "Working…", path: `/api/crm/booking-amendments/${r.Id}/withdraw`, method: "PUT", done: () => "Amendment request withdrawn",
      }),
    }, { label: "Open booking", outline: true, pages: [], right: "edit", open: toBooking }],
    empty: "Nothing waiting for a decision.", noMatch: "No amendment requests match these filters.",
  },
  {
    searchHint: "Search customer, booking, unit, request no.",
    views: [
      view("Open", "Open", unitChangeOpen), ...["Draft", "Pending", "MovingMoney", "Failed", "Completed", "Rejected", "Withdrawn"].map((s) => view(s, UNIT_CHANGE_STATUS[s] ?? s, is(s))), view(ALL, "All"),
    ],
    band: {
      lead: (_b, rows) => ({ value: n(rows, unitChangeOpen), note: "Open" }),
      figures: (_b, rows) => [
        { label: "Awaiting approval", value: n(rows, is("Pending")) }, { label: "Money on its way", value: n(rows, is("MovingMoney")) },
        { label: "Stopped part-way", value: n(rows, is("Failed")), alert: rows.some(is("Failed")) }, { label: "Completed", value: n(rows, is("Completed")) },
      ],
    },
    cardAction: {
      label: "Withdraw Request", outline: true, danger: true, pages: ["crm-bookings"], right: "edit",
      when: (r) => ["Draft", "Pending"].includes(r.Status) || (r.Status === "Failed" && !r.TargetBookingId),
      dialog: (r) => ({
        title: "Withdraw Unit Change", note: joinDot(r.RequestNo, r.CustomerName),
        body: "The request stays on record as Withdrawn. The new unit's hold is released and the booking carries on as it was.",
        notes: { label: "Why it is withdrawn *", placeholder: "", key: "reason", required: true },
        cancel: "Keep It", confirm: "Withdraw Request", busy: "Withdrawing…", danger: true,
        path: `/api/crm/bookings/unit-changes/${r.Id}/withdraw`, method: "PUT", done: () => `${r.RequestNo} withdrawn`,
      }),
    },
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
    searchIn: (r) => [r.CustomerName, r.Mobile, r.RequestNo, r.SourceBookingNo, r.TargetBookingNo, r.SourceUnitName, r.TargetUnitName],
    open: (r) => ({ to: "unit-change" as const, changeId: Number(r.Id), title: r.CustomerName || r.RequestNo || "Unit Change" }),
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.CreatedAt,
    empty: "No unit changes here.", noMatch: "No unit change matches this search.",
  },
  {
    searchHint: "Search customer, mobile, booking, caller, notes…",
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
    searchIn: (r) => [...buyerSearch(r), r.Outcome, r.CalledByName, r.Notes],
    open: (r) => (r.BookingId ? { to: "welcome-call" as const, bookingId: Number(r.BookingId), title: r.ApplicantName || r.BookingNo || "Welcome Call" } : null),
    mobile: (r) => r.Mobile,
    empty: "No welcome calls have been logged yet.",
    noMatch: "No records match the current filters. Clear filters or adjust your search.",
    // The web's Call History tiles (crmWelcomeCalls.js focus=…) and its owner / caller filters.
    views: [
      view(ALL, "All"), view("welcomed", "Welcomed", (r) => r.Outcome === "Welcomed", "Successful welcome calls"),
      view("callback", "Callback asked", (r) => r.Outcome === "RequestedCallback", "Follow-up requested"),
      view("notReached", "Not reached", (r) => ["NotReachable", "Busy", "SwitchedOff", "VoiceMail"].includes(r.Outcome), "Not reachable / Busy / VM / Off"),
      view("planDisputed", "Plan disputed", (r) => r.PaymentPlanConfirmed === false || r.PaymentPlanConfirmed === 0, "Payment plan objected"),
      view("submitted", "Checklist locked", (r) => Number(r.HasSubmittedChecklist) === 1, "Verification PDF signed off"),
    ],
    people: [...[{ param: "assignedTo", title: "Booking owner", all: "All owners", mine: "My bookings", extra: [{ value: "unassigned", label: "Unassigned bookings" }] }], { param: "calledBy", title: "Called by", all: "All callers", mine: "My calls" }],
  },
  // ── Finance ────────────────────────────────────────────────────────────────
  {
    searchHint: "Customer, mobile, booking or unit",
    views: [
      view(ALL, "All bookings"), view("all", "Live", live), view("attention", "Needs action", (r) => live(r) && (Number(r.OverdueAmount) > 0 || Number(r.A_soon) > 0)),
      view("overdue", "Overdue", (r) => live(r) && Number(r.OverdueAmount) > 0),
      ...LEDGER_AGES.map(([k, l]) => view(`age-${k}`, l, (r) => live(r) && Number(r[`A_${k}`]) > 0)),
      view("soon", "Due in 30 days", (r) => live(r) && Number(r.A_soon) > 0),
      view("finance", "Pending with Finance", (r) => live(r) && Number(r.WithFinance) > 0), view("recorded", "Awaiting booking approval", (r) => live(r) && Number(r.Recorded) > 0),
      view("collected", "Fully received", (r) => live(r) && Number(r.PlanCount) > 0 && Number(r.Collected) + 0.009 >= Number(r.TotalDue)), view("closed", "Closed", (r) => !live(r)),
    ],
    // The web's band counts live bookings only (crmPayments.js /ledger/summary), worked out here from the rows shown.
    band: { figures: (_b, all) => {
      const rows = all.filter(live), t = (k: string) => sum(rows, (r) => r[k]);
      const due = t("TotalDue"), paid = t("Settled") + t("Held"), left = t("ToCollect"), late = t("OverdueAmount");
      return [
        { label: "Total scheduled", value: cr(due), note: `${share(paid, due)}% received · ${rows.length} live booking${rows.length === 1 ? "" : "s"}` },
        { label: "Approved by Finance", value: cr(paid), note: `${cr(t("Settled"))} adjusted · ${cr(t("Held"))} held` },
        { label: "Verification pipeline", value: cr(t("WithFinance") + t("Recorded")), note: `${cr(t("WithFinance"))} Finance (${n(rows, (r) => Number(r.WithFinance) > 0)}) · ${cr(t("Recorded"))} pre-approval` },
        { label: "Balance to collect", value: cr(left), note: `${cr(late)} overdue (${n(rows, (r) => Number(r.OverdueAmount) > 0)}) · ${cr(Math.max(0, left - late))} upcoming`, alert: late > 0 },
        ...(late > 0 ? [{ label: "Overdue aging", value: cr(late), alert: true,
          note: LEDGER_AGES.map(([k, l]) => [l, t(`A_${k}`), rows.filter((r) => Number(r[`A_${k}`]) > 0).length] as const).filter(([, , c]) => c > 0).map(([l, a, c]) => `${l} ${cr(a)} (${c})`).join(" · ") }] : []),
      ];
    } },
    key: "payment-milestones", webPath: "/crm/payments", about: "Each booking's plan: due, collected, to collect", icon: ClipboardList, label: "Payment Milestones", group: "Finance",
    pages: ["crm-payments"], path: "/api/crm/payments/ledger?focus=everything",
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
    ledger: {
      valueLabel: "Total scheduled",
      ring: (r) => {
        const due = Number(r.TotalDue) || 0;
        const of = (v: number) => (due > 0 ? Math.min(100, (v / due) * 100) : 0);
        const settled = of(Number(r.Settled) || 0);
        return [{ pct: settled, color: MONEY_TONE.received }, { pct: Math.min(of(Number(r.Held) || 0), 100 - settled), color: MONEY_TONE.held }];
      },
      amount: (r) => (r.Closed ? "Closed" : Number(r.ToCollect) > 0 ? `₹${formatCompactINR(Number(r.ToCollect))}` : "Paid"),
      where: (r) => joinDot(r.BookingNo, r.UnitNo, r.ProjectName),
      note: (r) => joinDot(Number(r.OverdueAmount) > 0 && `${money(r.OverdueAmount)} overdue · ${r.DaysLate}d late`, Number(r.WithFinance) > 0 && `${money(r.WithFinance)} with Finance`),
      total: (rows) => {
        const liveRows = rows.filter(live);
        if (!liveRows.length) return null;
        const t = (k: string) => sum(liveRows, (r) => r[k]);
        const due = t("TotalDue"), settled = t("Settled"), held = t("Held"), left = t("ToCollect");
        const inr = (v: number) => `₹${formatCompactINR(v, 2)}`;
        return {
          value: inr(due),
          note: `${share(settled + held, due)}% received · ${liveRows.length} booking${liveRows.length === 1 ? "" : "s"}`,
          parts: [
            { label: "Cleared", value: inr(settled), share: settled, tone: MONEY_TONE.received },
            { label: "On account", value: inr(held), share: held, tone: MONEY_TONE.held },
            { label: "To collect", value: inr(left), share: left, tone: MONEY_TONE.left },
          ],
        };
      },
    },
    open: (r) => ({ to: "payment-plan" as const, bookingId: Number(r.BookingId), title: `Payments — ${r.BookingNo || r.ApplicantName || "Booking"}` }),
    mobile: (r) => r.Mobile,
    empty: "No bookings with a payment plan.",
  },
  {
    searchHint: "Customer, booking or milestone",
    views: [view(ALL, "All demands"), ...["Overdue", "Not raised", "Raised", "Paid"].map((s) => view(s, s === "Raised" ? "Raised, awaiting payment" : s, (r) => demandState(r) === s))],
    key: "demands", about: "Raised when a milestone falls due, or by hand here. A demand needs no approval.", icon: ReceiptIndianRupee, label: "Demands", group: "Finance", pages: ["crm-payments"], path: "/api/crm/payments/demands?view=all",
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
    ledger: {
      valueLabel: "Balance to collect",
      ring: (r) => {
        const due = Number(r.AmountDue) || 0;
        const of = (v: number) => (due > 0 ? Math.min(100, (v / due) * 100) : 0);
        const paid = of(Number(r.AmountPaid) || 0);
        return [{ pct: paid, color: MONEY_TONE.received }, { pct: Math.min(of(demandHeld(r)), 100 - paid), color: MONEY_TONE.held }];
      },
      amount: (r) => `₹${formatCompactINR(Number(r.AmountDue) || 0)}`,
      where: (r) => joinDot(`${r.MilestoneNo}. ${r.MilestoneName}`, r.UnitNo, r.ProjectName),
      note: (r) => joinDot(r.DemandNo, r.IsOverdue && r.DaysOverdue != null ? `${r.DaysOverdue}d overdue` : r.DueDate ? `Due ${fmtDate(r.DueDate)}` : null, demandLocked(r) && "Locked"),
      late: (r) => !!r.IsOverdue,
      total: (rows) => {
        if (!rows.length) return null;
        const over = sum(rows.filter((r) => demandState(r) === "Overdue"), (r) => r.Missing);
        const raised = sum(rows.filter((r) => demandState(r) === "Raised"), (r) => r.Missing);
        const pending = sum(rows.filter((r) => demandState(r) === "Not raised"), (r) => r.Missing);
        const paid = sum(rows, (r) => r.AmountPaid);
        const openCount = rows.filter((r) => demandState(r) !== "Paid").length;
        const inr = (v: number) => `₹${formatCompactINR(v, 2)}`;
        return {
          value: inr(over + raised + pending),
          note: openCount && paid > 0 ? `${openCount} open · ${inr(paid)} paid` : `${openCount} open`,
          // The parts of the balance, so they add up to the figure above; a paid-only list shows what was paid.
          parts: openCount ? [
            { label: "Overdue", value: inr(over), share: over, tone: "#F87171" },
            { label: "Raised", value: inr(raised), share: raised, tone: MONEY_TONE.held },
            { label: "Not raised", value: inr(pending), share: pending, tone: MONEY_TONE.left },
          ] : [
            { label: "Paid", value: inr(paid), share: paid, tone: MONEY_TONE.received },
          ],
        };
      },
    },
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
      dialog: (project, rows) => {
        // The web sends the company / project / block chosen on the page; the app list's one choice is the project, so they come from its rows.
        const one = (k: string) => { const v = new Set(rows.map((r) => r[k]).filter((x) => x != null)); return v.size === 1 ? Number([...v][0]) : undefined; };
        const scope = project ? { companyId: one("CompanyId"), projectId: one("ProjectId"), blockId: one("BlockId") } : {};
        return ({
        title: "Raise all eligible demands",
        note: `Raises a demand for every milestone that is due, or has no due date, and still has a balance, in the company / project / block chosen on the page${project ? "" : " (none chosen: every project you can see)"}. Milestones not yet due, raised or paid are skipped.`,
        notes: { label: "Only this milestone (optional)", placeholder: "e.g. Slab completion", key: "milestoneName" },
        cancel: "Cancel", confirm: "Raise all", busy: "Raising…",
        path: "/api/crm/payments/demands/bulk", method: "POST", send: scope.projectId ? scope : { projectName: project || undefined },
        done: (b) => `Raised ${b.raised} demand${b.raised !== 1 ? "s" : ""}${b.skipped ? ` · ${b.skipped} already raised` : ""}${b.errors?.length ? ` · ${b.errors.length} error(s)` : ""}`,
      });
      },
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
    searchHint: "Receipt, booking, customer or mobile",
    views: [view(ALL, "All receipts"), ...["Not sent to Finance", "Pending with Finance", "Approved by Finance", "Bounced"].map((s) => view(s, s, (r) => receiptState(r) === s))],
    band: {
      lead: (_b, rows) => {
        const ok = sum(rows.filter((r) => receiptState(r) === "Approved by Finance"), (r) => r.Amount), got = sum(rows.filter((r) => r.Status !== "Bounced"), (r) => r.Amount);
        return { value: cr(ok), note: `approved by Finance of ${cr(got)} received · ${share(ok, got)}%` };
      },
      figures: (_b, rows) => {
        const one = (label: string, note: (c: string) => string) => { const m = rows.filter((r) => receiptState(r) === label); return { label, value: cr(sum(m, (r) => r.Amount)), note: note(plural(m.length, "receipt")), alert: label === "Bounced" && m.length > 0 }; };
        return [one("Approved by Finance", (c) => c), one("Pending with Finance", (c) => c), one("Not sent to Finance", () => "Sent on Director approval"), one("Bounced", (c) => `${c}, not counted`)];
      },
    },
    key: "money-receipts", about: "Made automatically for every payment received. A receipt needs no approval.", icon: ListChecks, label: "Money Receipts", group: "Finance", pages: ["crm-money-receipts"], path: "/api/crm/money-receipts", serverSearch: true,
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
    searchHint: "Search customer, booking, receipt, project, unit…",
    views: [view(ALL, "All"), ...["Unapplied", "PartiallyApplied", "Applied", "Bounced"].map((s) => view(s, s === "PartiallyApplied" ? "Partly applied" : s, is(s))),
      // The web's "All modes" filter (CrmOnAccount.tsx MODES).
      ...["Cash", "Cheque", "NEFT", "RTGS", "UPI", "IMPS", "Online"].map((m) => view(`mode-${m}`, m, (r) => r.PaymentMode === m))],
    key: "on-account", about: "Customers' advance deposits: every rupee received, applied to milestones, and still available, across the bookings.", icon: Wallet, label: "On Account", group: "Finance", pages: ["crm-payments"], path: "/api/crm/payments/on-account", serverSearch: true,
    rows: (b) => list(b?.deposits), id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.ReceiptNo || "Pending", r.BookingNo, r.ProjectName, r.UnitNo),
    // The web's figures (CrmOnAccount.tsx), from GET /on-account/summary.
    band: { path: "/api/crm/payments/on-account/summary",
      lead: (s) => ({ value: `${share(Number(s?.TotalApplied) || 0, Number(s?.TotalReceived) || 0)}%`, note: `${money(s?.TotalAvailable)} available across ${(s?.UnappliedCount ?? 0) + (s?.PartialCount ?? 0)} open deposits` }),
      figures: (s) => {
      return [
        { label: "Received", value: money(s?.TotalReceived), note: `${s?.TotalCount ?? 0} deposits${s?.BouncedCount ? ` · ${s.BouncedCount} bounced` : ""}` },
        { label: "Applied", value: money(s?.TotalApplied), note: `${s?.AppliedCount ?? 0} fully applied` },
        { label: "Available", value: money(s?.TotalAvailable), note: `${(s?.UnappliedCount ?? 0) + (s?.PartialCount ?? 0)} open · ${money(s?.UnappliedBalance ?? 0)} unapplied` },
        { label: "Partly applied left", value: money(s?.PartialBalance), note: `${s?.PartialCount ?? 0} partly applied` },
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
    // The web Invoices page opens on "By booking": what each plan has invoiced and what is due for it (CrmInvoices.tsx).
    key: "invoices", about: "Tax invoices raised on bookings", icon: Receipt, label: "Invoices", group: "Finance", pages: ["crm-invoices"], path: "/api/crm/invoices/ledger",
    searchHint: "Customer, booking, or invoice no.",
    switcher: [{ key: "invoices", label: "By booking" }, { key: "invoice-register", label: "Invoice register" }],
    views: [
      view(ALL, "All bookings"), view("ready", "Due for invoicing", (r) => Number(r.ReadyAmount) > 0), view("final", "Final invoice due", (r) => !!r.FinalDue),
      view("uninvoiced", "Advance received", (r) => Number(r.ReceivedNotInvoiced) > 0), view("none", "Not invoiced", (r) => live(r) && !(Number(r.MilestoneInvoiced) > 0)),
      view("partial", "Partially invoiced", (r) => live(r) && Number(r.MilestoneInvoiced) > 0 && Number(r.MilestoneInvoiced) < Number(r.MilestoneTotal)),
      view("full", "Fully invoiced", (r) => live(r) && Number(r.MilestoneTotal) > 0 && Number(r.MilestoneInvoiced) >= Number(r.MilestoneTotal)), view("closed", "Closed", (r) => !live(r)),
    ],
    band: { path: "/api/crm/invoices/ledger/summary", figures: (s) => {
      const finals = Number(s?.counts?.final) || 0, awaiting = Math.max(0, (Number(s?.notInvoiced) || 0) - (Number(s?.ready) || 0)), made = Math.max(0, (Number(s?.readyCount) || 0) - finals), wait = awaiting > 0 ? ` · ${cr(awaiting)} awaiting demand` : "";
      const due = [made > 0 && plural(made, "milestone"), finals > 0 && plural(finals, "final invoice")].filter(Boolean).join(", "), adv = Number(s?.counts?.uninvoiced) || 0;
      return [
        { label: "Total invoiced", value: cr(s?.planInvoiced), note: `of ${cr(s?.planDue)} scheduled (${share(Number(s?.planInvoiced) || 0, Number(s?.planDue) || 0)}%)` },
        { label: "Due for invoicing", value: cr(s?.ready), note: `${due || "None due"}${wait}` },
        { label: "Advance received", value: cr(s?.receivedNotInvoiced), note: adv ? `Not yet invoiced across ${plural(adv, "booking")}` : "No uninvoiced advances", alert: adv > 0 },
        { label: "Net invoiced", value: cr(s?.netInvoiced), note: `${cr(s?.credited)} in credit notes · ${s?.invoices?.liveCount ?? 0} issued${s?.invoices?.voidCount ? ` · ${s.invoices.voidCount} void` : ""}` },
        // The web's line under the band: what is invoiced outside the plan, and the void invoices kept on record.
        ...(Number(s?.otherInvoiced) > 0 || Number(s?.invoices?.voidCount) > 0 ? [{ label: "Outside the plan", value: cr(s?.otherInvoiced),
          note: [Number(s?.otherInvoiced) > 0 ? `${money(s.otherInvoiced)} invoiced outside the payment plan (transfer fees, maintenance, or other charges).` : null,
            Number(s?.invoices?.voidCount) > 0 ? `${plural(s.invoices.voidCount, "void invoice")} retained in the audit register.` : null].filter(Boolean).join(" ") }] : []),
      ];
    } },
    rows: list, id: (r) => String(r.BookingId),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.UnitNo, r.ProjectName),
    status: (r) => (r.Closed ? r.BookingStatus : r.FinalDue ? "Final invoice due" : Number(r.ReadyAmount) > 0 ? "Due for invoicing" : r.NonInvoice && !r.HasFinal ? "Final invoice only" : null),
    amount: (r) => (Number(r.ReadyAmount) > 0 ? { label: "Due for invoicing", value: money(r.ReadyAmount) } : { label: "Net invoiced", value: money(r.NetInvoiced) }),
    lines: (r) => [
      joinDot(r.NonInvoice && !r.HasFinal ? "Final invoice only" : `${r.MilestoneInvoiced} of ${plural(r.MilestoneTotal, "milestone")}`, `${share(Number(r.PlanInvoiced) || 0, Number(r.PlanDue) || 0)}% of ${money(r.PlanDue)}`),
      Number(r.ReceivedNotInvoiced) > 0 && `Advance received ${money(r.ReceivedNotInvoiced)}`,
      Number(r.Invoiced) > 0 && joinDot(plural(r.LiveCount, "invoice"), Number(r.VoidCount) > 0 && `${r.VoidCount} void`, r.LastInvoiceDate && `last ${fmtDate(r.LastInvoiceDate)}`),
      Number(r.Credited) > 0 && `Credit notes ${money(r.Credited)}`,
    ],
    searchIn: (r) => [r.ApplicantName, r.Mobile, r.BookingNo, r.UnitNo, r.ProjectName],
    open: (r) => ({ to: "invoice-billing" as const, bookingId: Number(r.BookingId), title: r.BookingNo || r.ApplicantName || "Billing & invoices" }),
    mobile: (r) => r.Mobile, dateOf: (r) => r.LastInvoiceDate, amountOf: (r) => r.ReadyAmount,
    // The web's ticked bookings → Generate: here, the bookings on the list now (its tab, search and project).
    listAction: {
      label: "Invoice all due", pages: ["crm-invoices"], right: "create",
      empty: "None of the selected bookings have milestones due for invoicing",
      dialog: (_p, _rows, shown) => {
        const picked = shown.filter((r) => Number(r.ReadyAmount) > 0 && !r.FinalDue && !r.Closed);
        const items = picked.flatMap((r) => ((r.ReadyMilestoneIds as number[]) || []).map((milestoneId) => ({ bookingId: Number(r.BookingId), milestoneId })));
        if (!items.length) return null;
        return {
          title: `Generate ${plural(items.length, "invoice")}?`, rows: [["Invoice amount", money(sum(picked, (r) => r.ReadyAmount))]],
          body: `Across ${plural(picked.length, "booking")}. Each receives the next sequence number and appears in the customer portal.`,
          info: "An invoice cannot be deleted once generated — it can only be voided with a reason.",
          cancel: "Cancel", confirm: "Generate", busy: "Generating…", path: "/api/crm/bookings/invoices/bulk-generate", method: "POST", send: { items },
          done: (d) => [d?.succeeded?.length ? `${plural(d.succeeded.length, "invoice")} generated` : null, d?.skipped?.length ? `${d.skipped.length} not generated: ${d.skipped.map((x: Row) => x.reason).join("; ")}` : null].filter(Boolean).join(" · "),
        };
      },
    },
    cardAction: [
      { label: "Final statement", outline: true, pages: [], right: "edit", when: (r) => !!r.StatementDue, open: (r) => ({ to: "document", path: `/api/crm/invoices/booking/${r.BookingId}/statement`, name: `Final-Statement-${r.BookingNo}.pdf` }) },
      { label: "Final invoice", pages: ["crm-invoices"], right: "create", when: (r) => !r.StatementDue && live(r) && !r.HasFinal && !!r.FinalDue,
        dialog: (r) => ({
          title: "Generate final invoice?", rows: [["Total", money(r.PlanDue)]],
          body: `Issues the final tax invoice for ${r.ApplicantName} (${r.BookingNo}). It will receive the next sequence number and appear in the customer portal.`,
          cancel: "Cancel", confirm: "Generate", busy: "Generating…", path: `/api/crm/bookings/${r.BookingId}/invoices/final`, method: "POST", done: (d) => d?.message || "Final invoice generated",
        }) },
      { label: "Invoice", outline: true, pages: ["crm-invoices"], right: "create", invoice: true, when: (r) => !r.StatementDue && live(r) && !r.HasFinal && !r.FinalDue && !r.NonInvoice },
    ],
    empty: "No bookings here.",
  },
  {
    key: "invoice-register", webPath: "/crm/invoices", about: "Tax invoices raised on bookings", icon: Receipt, label: "Invoice register", group: "Finance", pages: ["crm-invoices"], path: "/api/crm/invoices",
    searchHint: "Customer, booking, or invoice no.", views: [view("Issued", "Issued invoices", (r) => r.Status !== "Void"), view("Void", "Void invoices", is("Void")),
      // The web's "All invoice types" filter, over the issued invoices.
      ...["Milestone", "OnAccount", "Final", "Maintenance", "Other"].map((t) => view(`type-${t}`, invoiceType(t), (r) => r.Status !== "Void" && r.InvoiceType === t))],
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
    searchHint: "Document, customer, booking or invoice",
    views: [view(ALL, "All"), ...[["Awaiting approval", "Awaiting approval"], ["On invoice", "On invoices"], ["On advance", "On advances"], ["Past deadline", "Past deadline"], ["Cancelled", "Cancelled"]]
      .map(([k, l]) => view(k, l, (r) => creditNoteKind(r) === k))],
    switcher: [{ key: "credit-notes", label: "Credit Notes" }, { key: "credit-notes-due", label: "To issue" }],
    band: {
      path: "/api/crm/refunds/gst-notes/pending",
      lead: (_b, rows) => { const m = rows.filter(creditNoteIssued); return { value: cr(sum(m, (r) => r.TotalAmount)), note: `in issued documents · GST ${money(sum(m, (r) => r.GstAmount))}` }; },
      figures: (b, rows) => {
        const one = (kind: string, label: string, word: string) => { const m = rows.filter((r) => creditNoteKind(r) === kind); return { label, value: cr(sum(m, (r) => r.TotalAmount)), note: `GST ${money(sum(m, (r) => r.GstAmount))} · ${plural(m.length, word)}` }; };
        const due = list(b).length;
        return [one("On invoice", "On invoices", "note"), one("On advance", "On advances", "voucher"), one("Past deadline", "Past deadline", "certificate"),
          { label: "To issue", value: String(due), note: due ? "Paid refunds with no credit note" : "All issued", alert: due > 0 }];
      },
      // The web's footer (CrmCreditNotes.tsx notes): due within 30 days, requests not counted, cancelled kept.
      footer: (_b, rows) => {
        const soon = rows.filter((r) => creditNoteKind(r) === "On invoice" && r.DeadlineDate && (new Date(r.DeadlineDate).getTime() - Date.now()) / 86400000 <= 30
          && new Date(r.DeadlineDate).getTime() >= Date.now() - 86400000).length;
        const req = rows.filter((r) => creditNoteKind(r) === "Awaiting approval"), off = rows.filter((r) => creditNoteKind(r) === "Cancelled").length;
        return [soon ? `${soon} credit note${soon === 1 ? "" : "s"} must be declared within 30 days.` : null,
          req.length ? `${req.length} awaiting approval, ${money(sum(req, (r) => r.TotalAmount))}, not counted above.` : null,
          off ? `${off} cancelled and kept on record.` : null].filter(Boolean).join(" ");
      },
    },
    key: "credit-notes", about: "GST documents for money given back.", startPeriod: "fy", icon: FileMinus, label: "Credit Notes", group: "Finance", pages: ["crm-refunds"], path: "/api/crm/refunds/gst-notes",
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
    empty: "No credit notes for this period and these filters.",
  },
  {
    key: "credit-notes-due", webPath: "/crm/credit-notes", about: "Paid refunds with no credit note", icon: FileMinus, label: "To issue", group: "Finance", pages: ["crm-refunds"], path: "/api/crm/refunds/gst-notes/pending",
    searchHint: "Document, customer, booking or invoice",
    rows: list, id: (r) => String(r.RefundId), title: (r) => r.CustomerName, sub: (r) => joinDot(r.Property, r.ProjectName),
    amount: (r) => ({ label: "Amount paid", value: money(r.NetAmount) }), lines: (r) => [joinDot(r.RefundNo, r.PaidAt && `Paid ${fmtDate(r.PaidAt)}`, Number(r.CancelledCount) > 0 && "earlier credit note cancelled")],
    searchIn: (r) => [r.CustomerName, r.Property, r.ProjectName, r.RefundNo], dateOf: (r) => r.PaidAt, amountOf: (r) => r.NetAmount,
    open: (r) => ({ to: "refund" as const, refundId: Number(r.RefundId), title: r.RefundNo || "Refund" }),
    cardAction: [false, true].map((re): CardAction => ({ label: re ? "Re-issue" : "Issue credit note", pages: ["crm-refunds"], right: "edit", when: (r) => Number(r.CancelledCount) > 0 === re,
      call: (r) => ({ path: `/api/crm/refunds/${r.RefundId}/gst-notes${re ? "/reissue" : ""}`, method: "POST", done: () => "Credit note issued" }) })),
    empty: "Every paid refund that carried GST has its credit note.",
  },
  {
    searchHint: "Customer, mobile, refund or booking",
    views: [
      view(ALL, "All refunds"), view("CRM", "With CRM", anyOf("Draft", "Pending")), view("Voucher", "Voucher not raised", anyOf("Approved", "FinancePending")),
      view("FinanceApproved", "With Finance", is("FinanceApproved")), ...["Paid", "Rejected", "Withdrawn"].map((s) => view(s, s, is(s))), view("Overdue", "RERA overdue", (r) => !!r.IsOverdue),
    ],
    band: {
      lead: (_b, rows) => {
        const paid = sum(rows.filter(is("Paid")), (r) => r.NetAmount), raised = sum(rows.filter((r) => !anyOf("Rejected", "Withdrawn")(r)), (r) => r.NetAmount);
        return { value: cr(paid), note: `paid of ${cr(raised)} raised · ${share(paid, raised)}%` };
      },
      figures: (_b, rows) => {
        const net = (m: Row[]) => cr(sum(m, (r) => r.NetAmount)), paid = rows.filter(is("Paid")), fin = rows.filter(anyOf("Approved", "FinancePending", "FinanceApproved")), crm = rows.filter(anyOf("Draft", "Pending"));
        return [{ label: "Paid", value: net(paid), note: plural(paid.length, "refund") }, { label: "With Finance", value: net(fin), note: `${fin.length} to pay out` },
          { label: "With CRM", value: net(crm), note: `${crm.length} to send or approve` }, { label: "RERA overdue", value: n(rows, (r) => !!r.IsOverdue), note: "Past the refund due date", alert: rows.some((r) => !!r.IsOverdue) }];
      },
    },
    key: "refunds", switcher: [{ key: "refunds", label: "Refunds" }, { key: "credit-notes", label: "Credit Notes" }], about: "Money given back: a cancelled booking's held credit or an overpayment, approved by CRM and paid through Finance.", icon: Undo2, label: "Refunds", group: "Finance", pages: ["crm-refunds"], path: "/api/crm/refunds",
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
    searchIn: (r) => [r.RefundNo, r.ProjectName, r.CustomerName, r.ApplicantName, r.Mobile, r.BookingNo, r.UnitNo, r.Status],
    open: (r) => ({ to: "refund" as const, refundId: Number(r.Id), title: r.RefundNo || r.BookingNo || "Refund" }),
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.RequestedAt || r.CreatedAt, amountOf: (r) => r.NetAmount,
    empty: "No refunds yet. Cancelling a booking makes a draft refund; one can also be raised for an overpayment.",
  },
  {
    searchHint: "Search booking, customer, bank, RM, unit…",
    views: [view(ALL, "All"), ...["NotApplied", "Applied", "Sanctioned", "Disbursed", "Rejected"].map((s) => view(s, loanStatus(s), loanIs(s)))],
    band: { figures: (_b, rows) => {
      const ok = rows.filter((r) => loanIs("Sanctioned")(r) || loanIs("Disbursed")(r));
      return [
        { label: "Not applied", value: n(rows, loanIs("NotApplied")), note: "Bookings without a loan yet" },
        { label: "Applied", value: n(rows, loanIs("Applied")), note: `${n(rows, loanIs("Rejected"))} rejected`, alert: rows.some(loanIs("Rejected")) },
        { label: "Sanctioned", value: String(ok.length), note: money(sum(ok, (r) => r.LoanAmount)) },
        { label: "Disbursed", value: n(rows, loanIs("Disbursed")), note: `${money(sum(rows, (r) => r.DisbursedAmount))} via home-loan receipts` },
      ];
    } },
    key: "loan-tracking", webPath: "/crm/loan-details", about: "Every booking's home loan: the bank, sanction and disbursement, compared with what actually came in on home-loan receipts.", icon: Wallet, label: "Home Loan Tracking", group: "Finance", pages: ["crm-loan-details"], path: "/api/crm/loan-summary",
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
    searchIn: (r) => [r.ApplicantName, r.BookingNo, r.UnitNo, r.BankName, r.SanctionStatus, r.LoanAccountNo, r.RmName, r.ProjectName],
    open: (r) => (r.BookingId ? { to: "loan-tracking" as const, bookingId: Number(r.BookingId), title: r.ApplicantName || r.BookingNo || "Loan Tracking" } : null),
    mobile: (r) => r.Mobile,
    amountOf: (r) => r.LoanAmount,
    empty: "No home loan records.", noMatch: "No booking matches this filter.",
  },
  {
    // The web Refunds page's "Re-booking credits" (RebookingCredits): held credit moved onto the customer's new booking.
    searchHint: "Customer, booking or cancellation no.",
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
    searchHint: "Customer or booking",
    views: [
      view(ALL, "All journeys"), ...[["agreement", "Agreement"], ["afsVisit1", "Agreement reg."], ["noc", "NOC"], ["possession", "Possession"], ["saleDeed", "Sale deed"], ["afsVisit2", "Deed reg."], ["mutation", "Mutation"]]
        .map(([k, l]) => view(k, l, (r) => Number(r[`P_${k}`]) === 1)), view("Complete", "Complete", journeyDone),
    ],
    band: { figures: (_b, rows) => [
      { label: "Journeys complete", value: `${n(rows, journeyDone)} of ${rows.length}` },
      { label: "Average completion", value: `${rows.length ? Math.round(sum(rows, (r) => (Number(r.StepCount) > 0 ? (Number(r.DoneCount) / Number(r.StepCount)) * 100 : 0)) / rows.length) : 0}%`, note: "Across filtered journeys" },
      { label: "Agreement registered", value: n(rows, (r) => Number(r.P_afsVisit1) === 2), note: `${n(rows, (r) => Number(r.P_agreement) === 2)} executed · Visit 1 done` },
      { label: "Sale deed registered", value: n(rows, (r) => Number(r.P_afsVisit2) === 2), note: "Visit 2 complete" },
    ] },
    editForm: { pages: ["crm-legal-milestones"], path: "/api/crm/legal-milestones", noun: "Legal Workflow", addLabel: "Start Legal Workflow", addKey: "Start Workflow", createLabel: "Start Workflow",
      note: "Tracks the booking's legal journey from the agreement through mutation.",
      fields: [{ key: "BookingId", label: "Booking", kind: "choice", asId: true, newOnly: true, none: "No booking is eligible",
        hint: "No booking is eligible: it needs to be approved, active, not frozen, have an agreement on file, and no legal workflow yet.",
        optionsFrom: { path: "/api/crm/legal-milestones/eligible-bookings", pick: (b) => list(b).map((x) => ({ value: String(x.Id), label: `${x.BookingNo} · ${x.ApplicantName}` })) } }],
      check: (v) => (v.BookingId ? null : "Select a booking."), saved: () => "Legal workflow started" },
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
    empty: "No legal workflow started yet.", noMatch: "No journey matches these filters.",
    // The web's orders (crmLegalMilestones.js LM_ORDER); "Least done" first, as there.
    orders: [
      { label: "Least done", compare: (a, b) => lmDone(a) - lmDone(b) || lmTime(a) - lmTime(b) },
      { label: "Most done", compare: (a, b) => lmDone(b) - lmDone(a) || lmTime(b) - lmTime(a) },
      { label: "Name", compare: (a, b) => String(a.ApplicantName ?? "").localeCompare(String(b.ApplicantName ?? "")) },
      { label: "Newest", compare: (a, b) => lmTime(b) - lmTime(a) },
    ],
  },
  {
    createAction: { label: "Draft Agreement", pages: ["crm-agreements"], screen: "CrmAgreement" },
    searchHint: "Search customer, agreement no., booking no…",
    views: [view(ALL, "All agreements"), ...["Draft", "Executed", "Registered", "Cancelled"].map((s) => view(s, AGREEMENT_STATUS[s], is(s)))],
    band: {
      // The web header's badge: "{registered} / {live} registered ({x}%)", cancelled left out.
      lead: (_b, rows) => { const live = rows.filter((r) => r.Status !== "Cancelled").length, done = rows.filter(is("Registered")).length;
        return { value: `${done} / ${live}`, note: `registered (${live > 0 ? Math.round((done / live) * 100) : 0}%)` }; },
      figures: (_b, rows) => [
      { label: "In preparation", value: n(rows, is("Draft")) }, { label: "Executed · Visit 1 pending", value: n(rows, is("Executed")) },
      { label: "Registered (Visit 1 done)", value: n(rows, is("Registered")) },
      { label: "Needs action (all)", value: n(rows, (r) => !!agreementAlerts(r)), note: `${rows.length} total${rows.some(is("Cancelled")) ? ` · ${n(rows, is("Cancelled"))} cancelled` : ""}` },
    ] },
    key: "agreements", about: "Auto-created on Approved Booking + Welcomed Call + Milestone 1 coverage. Track Legal Executive prep, Senior & Customer approvals, Signing Date agreement, Execution, and Visit 1 Registration.", icon: ScrollText, label: "Agreement", group: "Legal & Possession", pages: ["crm-agreements"], path: "/api/crm/agreements",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(`${r.AgreementNo}${r.VersionNo > 1 ? ` v${r.VersionNo}` : ""}`, r.BookingNo),
    avatar: (r) => r.ApplicantName,
    status: (r) => AGREEMENT_STATUS[r.Status] ?? r.Status,
    amount: (r) => (r.GrandTotal ? { label: "Value", value: money(r.GrandTotal) } : null),
    lines: (r) => [
      joinDot(r.ProjectName, r.UnitNo),
      r.LegalExecutiveName || "No legal executive",
      agreementStep(r),
      agreementDaysAtStep(r) != null && `Days at step: ${agreementDaysAtStep(r)}`,
      agreementAlerts(r),
    ],
    searchIn: (r) => [r.AgreementNo, r.ApplicantName, r.BookingNo, r.UnitNo, r.ProjectName, r.Status],
    open: (r) => (r.BookingId ? { to: "agreement" as const, bookingId: Number(r.BookingId), agreementId: Number(r.Id), title: r.AgreementNo || r.ApplicantName || "Agreement" } : null),
    dateOf: (r) => r.AgreementDate, amountOf: (r) => r.GrandTotal,
    empty: "No agreement yet. One is made automatically once a booking clears Booking Approval, Welcomed Call & Milestone 1.", noMatch: "No agreement matches these filters.",
  },
  {
    // The web's AFS Query Payment page (CrmAfsQueryPayment.tsx): stamp duty and registration fee tracker, Pending →
    // Info Sent (send paperwork) → Confirmed (payment received). Page right: crm-afs-query-payment.
    views: [view(ALL, "All"), view("Pending", "Pending", is("Pending")), view("InfoSent", "Info Sent", is("InfoSent")), view("Confirmed", "Confirmed", is("Confirmed"))],
    searchHint: "Search name, AQP no, booking, unit…",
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
    views: [view(ALL, "All"), ...["Pending", "Scheduled", "Completed"].map((s) => view(s, s, is(s)))],
    searchHint: "Search name, AREG no, booking, unit…",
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
          date: { label: "Appointment Date *", key: "ScheduledDate", required: true, missing: "Pick the registry date." },
          cancel: "Cancel", confirm: "Save", busy: "Saving…",
          path: `/api/crm/afs-registry/${r.Id}/schedule`, method: "PUT",
          done: (_res, body) => `Registry scheduled for ${new Date(body?.ScheduledDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}`,
        }),
      },
      { label: "Mark Completed", pages: ["crm-afs-registry"], right: "edit", when: (r) => r.Status === "Scheduled",
        dialog: (r) => ({
          title: "Mark Registry Completed",
          date: { label: "Completed Date", key: "CompletedDate" },
          info: "After confirming, switch to the Agreement tab and Mark as Registered.",
          cancel: "Cancel", confirm: "Confirm Completed", busy: "Saving…",
          path: `/api/crm/afs-registry/${r.Id}/complete`, method: "PUT",
          done: () => "Registry completed: now mark the agreement registered above.",
        }),
      },
    ],
    empty: "No AFS registry records.",
  },
  {
    createAction: { label: "Request NOC", pages: ["crm-noc"], screen: "CrmNoc" },
    searchHint: "Customer, booking, unit or NOC no.",
    views: [view(ALL, "All NOCs"), ...["Pending", "Approved", "Issued", "Rejected"].map((s) => view(s, NOC_STATUS[s] ?? s, is(s)))],
    band: {
      path: "/api/crm/noc/eligible-bookings",
      lead: (_b, rows) => ({ value: `${n(rows, is("Issued"))} of ${rows.length}`, note: "NOCs issued" }),
      figures: (b, rows) => [
        { label: "Awaiting approval", value: n(rows, is("Pending")), note: "In the Approval Inbox" }, { label: "To be issued", value: n(rows, is("Approved")), note: "Approved, certificate not handed over" },
        { label: "Rejected", value: n(rows, is("Rejected")), note: "To correct and send again", alert: rows.some(is("Rejected")) },
        { label: "Ready to request", value: Array.isArray(b) ? String(b.length) : "—", note: "Agreement registered, no NOC yet" },
      ],
    },
    key: "noc", about: "One per booking once the Agreement for Sale is registered: from the bank when it is loan-financed, from the developer otherwise. Handover waits for it.", icon: ShieldCheck, label: "NOC (Org & Bank)", group: "Legal & Possession", pages: ["crm-noc"], path: "/api/crm/noc",
    rows: (b) => (Array.isArray(b) ? b : list(b?.rows)), id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.NocNo, r.BookingNo, r.UnitNo),
    status: (r) => NOC_STATUS[r.Status] ?? r.Status,
    lines: (r) => [
      joinDot(r.ProjectName, r.NocType === "Bank" ? `Bank${r.BankName ? `: ${r.BankName}` : ""}` : "Developer"),
      nocNext(r),
      // The web list's Days column: days it took to issue, or days since it was requested.
      nocDays(r) != null && (r.Status === "Issued" ? `${nocDays(r)} days to issue` : `${nocDays(r)} days since requested`),
    ],
    amount: (r) => (r.NocType === "Bank" && r.LoanAmount ? { label: "Loan amount", value: money(r.LoanAmount) } : null),
    searchIn: (r) => [r.NocNo, r.ApplicantName, r.BookingNo, r.UnitNo, r.NocType, r.Status, r.ProjectName],
    open: (r) => (r.BookingId ? { to: "noc" as const, bookingId: Number(r.BookingId), title: r.NocNo || r.ApplicantName || "NOC" } : null),
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.CreatedAt,
    empty: "No NOC yet. Request one once a booking's Agreement for Sale is registered.", noMatch: "No NOC matches these filters.",
  },
  {
    // The web page (CrmOcCc.tsx): every project under what must happen next — File application, Follow up with
    // authority, Certified — with the money on hold; a project opens its own page (blocks, certificates, bookings on hold).
    // Rows: GET /oc-cc/board's projects, each with its blocks and held bookings; the band reads the certificates.
    searchHint: "Project",
    views: [
      view(ALL, "All"),
      { ...view("file", "File application", (r, b) => r.Received !== 1 && !occcApps(r, b).length), empty: "Every uncertified project has an application filed." },
      { ...view("follow", "Follow up with authority", (r, b) => r.Received !== 1 && occcApps(r, b).length > 0), empty: "No application is pending with an authority." },
      { ...view("certified", "Certified", (r) => r.Received === 1), empty: "No project is certified yet." },
    ],
    band: {
      paths: ["/api/crm/oc-cc"],
      lead: (_b, rows) => { const held = rows.flatMap((r) => r._held as Row[]);
        return { value: cr(sum(held, (r) => r.RequiredAmount)), note: `booking value on hold across ${plural(held.length, "booking")}` }; },
      figures: ([certs], rows) => {
        const held = rows.flatMap((r) => r._held as Row[]), all = list(certs), got = sum(held, (r) => r.Collected), left = sum(held, (r) => r.Balance), extra = got + left - sum(held, (r) => r.RequiredAmount);
        const late = all.filter((r) => r.Status === "Applied" && r.ApplicationDate && Date.now() - new Date(r.ApplicationDate).getTime() > CERT_OVERDUE_DAYS * 864e5).length;
        return [
          { label: "Collected", value: cr(got), note: extra > 0.009 ? `Includes ${cr(extra)} above booking value` : "On bookings on hold" }, { label: "Balance due", value: cr(left), note: "On bookings on hold", alert: left > 0 },
          { label: "Projects certified", value: `${rows.filter((p) => p.Received === 1).length} of ${rows.length}`, note: `${plural(all.filter(is("Received")).length, "certificate")} issued` },
          { label: "Applications filed", value: n(all, is("Applied")), note: late ? `${late} pending over ${CERT_OVERDUE_DAYS} days` : `None pending over ${CERT_OVERDUE_DAYS} days` },
        ];
      },
    },
    key: "oc-cc", about: "Bookings in a project or block without an issued certificate cannot proceed to possession.", icon: Award, label: "Occupancy & Completion", group: "Legal & Possession", pages: ["crm-oc-cc"], path: "/api/crm/oc-cc/board",
    createAction: { label: "Record Certificate", pages: ["crm-oc-cc"], screen: "CrmOcCcCert", params: { status: "Received" } },
    rows: (b) => list(b?.projects).map((p): Row => ({ ...p, _blocks: list(b?.blocks).filter((x) => x.ProjectId === p.ProjectId), _held: list(b?.held).filter((x) => x.ProjectId === p.ProjectId) }))
      // Within each group the most money held first, as the web lists them.
      .sort((a, b) => sum(b._held, (r) => r.Balance) - sum(a._held, (r) => r.Balance) || (b.WaitingBookings || 0) - (a.WaitingBookings || 0) || String(a.ProjectName).localeCompare(String(b.ProjectName))),
    id: (r) => String(r.ProjectId), title: (r) => r.ProjectName,
    sub: (r) => (r.ActiveBlocks > 0 ? `${r.CoveredBlocks} of ${r.ActiveBlocks} blocks certified` : "Project level"),
    status: occcCertification,
    amount: (r) => { const left = sum(r._held, (x) => x.Balance); return left > 0 ? { label: "Balance due", value: money(left) } : null; },
    lines: (r, b) => {
      const apps = occcApps(r, b), age = Math.max(0, ...apps.map((a) => Math.floor((Date.now() - new Date(a.ApplicationDate || Date.now()).getTime()) / 864e5)));
      return [
        r.Received === 1 ? r.ReceivedDate && `Certified since ${fmtDate(r.ReceivedDate)}` : apps.length && `${apps.length} filed · oldest ${age} days`,
        Number(r.WaitingBookings) > 0 ? `${plural(r.WaitingBookings, "booking")} on hold · ${money(sum(r._held, (x) => x.RequiredAmount))} booking value` : `${plural(r.LiveBookings, "active booking")}`,
      ];
    },
    searchIn: (r) => [r.ProjectName],
    mobile: () => null,
    open: (r) => ({ to: "oc-cc-project" as const, projectId: Number(r.ProjectId), title: r.ProjectName }),
    cardAction: [
      { label: "File Application", pages: ["crm-oc-cc"], right: "create", when: (r, b) => r.Received !== 1 && !occcApps(r, b).length,
        to: (r) => ({ screen: "CrmOcCcCert", params: { status: "Applied", projectId: Number(r.ProjectId) } }) },
      { label: "Mark as Issued", pages: ["crm-oc-cc"], right: "edit", when: (r, b) => r.Received !== 1 && occcApps(r, b).length > 0,
        to: (r, b) => ({ screen: "CrmOcCcCert", params: { cert: occcApps(r, b)[0], issue: true } }) },
    ],
    empty: "No project found.",
  },
  {
    searchHint: "Customer, booking, unit or mobile",
    views: [view(ALL, "All bookings"), ...["NotReady", "Checklist", "Notice", "Handover", "Completed", "Closed"].map((s) => view(s, POSS_STAGE_LABEL[s], (r) => r.Stage === s))],
    band: {
      lead: (b) => ({ value: `${b?.counts?.Completed ?? 0} of ${(b?.counts?.All ?? 0) - (b?.counts?.Closed ?? 0)}`, note: "bookings handed over" }),
      figures: (b) => {
        const c = b?.counts ?? {}, s = b?.summary ?? {}, care = Number(s.Overdue ?? 0) + Number(s.Disputed ?? 0) + Number(s.OpenSnags ?? 0);
        return [
          { label: "Collected", value: cr(s.Collected), note: "On open bookings" }, { label: "Balance due", value: cr(s.Balance), note: "On open bookings" },
          { label: "In progress", value: String((c.Checklist ?? 0) + (c.Notice ?? 0) + (c.Handover ?? 0)), note: `${c.NotReady ?? 0} not ready to start` },
          { label: "Needs attention", value: String(care), note: care > 0 ? `${s.Overdue ?? 0} overdue · ${s.Disputed ?? 0} disputed · ${s.OpenSnags ?? 0} snags` : "Nothing overdue or disputed", alert: care > 0 },
        ];
      },
    },
    key: "possession", about: "Pre-possession checklist, possession notice and handover for every booking.", icon: KeyRound, label: "Possession & Handover", group: "Legal & Possession",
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
    empty: "No booking matches these filters.",
  },
  {
    createAction: { label: "New Sale Deed", pages: ["crm-sales-deed"], screen: "CrmSaleDeed" },
    searchHint: "Customer, deed or booking",
    views: [view(ALL, "All sale deeds"), ...["Draft", "Executed", "Registered", "Overdue", "Cancelled"].map((s) => view(s, words(s), is(s)))],
    band: {
      path: "/api/crm/sales-deed/insights",
      lead: (_b, rows) => ({ value: `${n(rows, is("Registered"))} of ${n(rows, (r) => r.Status !== "Cancelled")}`, note: "deeds registered" }),
      figures: (b, rows) => [
        { label: "In preparation", value: n(rows, (r) => !["Registered", "Cancelled", "Executed"].includes(r.Status)), note: "Paperwork to execution" },
        { label: "Executed, to register", value: n(rows, is("Executed")), note: "With the Sub-Registrar" },
        { label: "Overdue", value: n(rows, is("Overdue")), note: "Past the registration deadline", alert: rows.some(is("Overdue")) },
        { label: "Net payable to government", value: b?.money ? cr(b.money.netPayable) : "—", note: "Stamp duty and fee, less agreement stamp duty" },
      ],
    },
    key: "sales-deed", about: "Conveyance deeds transferring legal ownership: paperwork, senior, customer and director approval, stamp duty, execution, then registry.", icon: FileText, label: "Sale Deed", group: "Legal & Possession", pages: ["crm-sales-deed"], path: "/api/crm/sales-deed",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.DeedNo, r.BookingNo),
    avatar: (r) => r.ApplicantName,
    status: (r) => r.Status,
    amount: (r) => (r.DeedValue ? { label: "Deed value", value: money(r.DeedValue) } : null),
    lines: (r) => [
      joinDot(r.ProjectName, r.UnitNo),
      r.LegalExecutiveName || "No legal executive",
      r.BookingStatus === "Cancelled" && "Booking cancelled: locked",
      r.Status !== "Registered" && r.Status !== "Cancelled" && stepLine(DEED_STEPS, Number(r.StepIndex ?? 0) < DEED_STEPS.length ? Number(r.StepIndex ?? 0) : -1, "Complete"),
      deedAlerts(r),
      r.RegistrationDeadline && r.Status !== "Registered" && `Register by ${fmtDate(r.RegistrationDeadline)}`,
    ],
    searchIn: (r) => [r.DeedNo, r.ApplicantName, r.BookingNo, r.UnitNo, r.ProjectName, r.Status],
    open: (r) => (r.BookingId ? { to: "sale-deed" as const, bookingId: Number(r.BookingId), deedId: Number(r.Id), title: r.DeedNo || r.ApplicantName || "Sale Deed" } : null),
    dateOf: (r) => r.CreatedAt,
    empty: "No sale deeds yet. One is made once a booking's agreement is registered.", noMatch: "No sale deed matches these filters.",
  },
  {
    createAction: { label: "New Mutation", pages: ["crm-mutation"], screen: "CrmMutation" },
    searchHint: "Customer, booking, unit or mutation no.",
    views: [view(ALL, "All mutations"), ...["Applied", "QueryRaised", "Approved"].map((s) => view(s, MUTATION_STATUS[s] ?? s, is(s)))],
    band: {
      path: "/api/crm/mutation/eligible-bookings",
      lead: (_b, rows) => ({ value: `${n(rows, is("Approved"))} of ${rows.length}`, note: "mutations approved" }),
      figures: (b, rows) => [
        { label: "With the authority", value: n(rows, is("Applied")), note: "Awaiting the new khata" }, { label: "Query raised", value: n(rows, is("QueryRaised")), note: "Documents to correct", alert: rows.some(is("QueryRaised")) },
        { label: "Ready to start", value: Array.isArray(b) ? String(b.length) : "—", note: "Sale deed registered, no mutation yet" }, { label: "Mutation fees", value: cr(sum(rows, (r) => r.MutationFee)), note: "On these mutations" },
      ],
    },
    key: "mutation", about: "The khata transfer that puts the buyer's name on the municipal land records, once the sale deed is registered.", icon: UserCog, label: "Property Mutation", group: "Legal & Possession", pages: ["crm-mutation"], path: "/api/crm/mutation",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.BookingNo, r.UnitNo, r.ProjectName),
    status: (r) => MUTATION_STATUS[r.Status] ?? r.Status,
    lines: (r) => [
      mutationNext(r),
      joinDot(r.MutationNo, r.DeedNo && `Sale deed ${r.DeedNo}`),
      // The web list's Days column: days the authority took, or has had it so far.
      mutationDays(r) != null && (r.Status === "Approved" ? `${mutationDays(r)} days the authority took` : `${mutationDays(r)} days with the authority so far`),
    ],
    amount: (r) => (r.MutationFee ? { label: "Fee", value: money(r.MutationFee) } : null),
    searchIn: (r) => [r.ApplicantName, r.BookingNo, r.UnitNo, r.DeedNo, r.RegistrationNo, r.Status],
    open: (r) => (r.BookingId ? { to: "mutation" as const, bookingId: Number(r.BookingId), title: r.ApplicantName || r.BookingNo || "Mutation" } : null),
    mobile: (r) => r.Mobile,
    dateOf: (r) => r.CreatedAt,
    empty: "No mutation yet. Start one once a booking's sale deed is registered.", noMatch: "No mutation matches these filters.",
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
    searchHint: "Search customer, mobile, app, booking, slot, receipt…",
    switcher: [{ key: "parking-booking", label: "Parking Bookings" }, { key: "parking-applications", label: "In-Process Apps" }],
    views: [
      view("parkingBooking", "Parking Bookings", (r) => !!r.BookingIsParkingOnly), view("linked", "With Unit Booking", parkingLinked), view(ALL, "All Slots"),
      view("pending", "Legacy Pending", (r) => r.BookingId == null && r.PaymentStatus !== "Paid"), view("paid", "Legacy Paid", (r) => r.BookingId == null && r.PaymentStatus === "Paid"),
    ],
    band: { path: "/api/crm/bookings?isParkingOnly=1", figures: (b, rows) => {
      const t = (m: Row[]) => sum(m, (r) => r.TotalAmount);
      const deals = list(b).filter((r) => !["Cancelled", "Rejected", "Expired", "Transferred", "UnitChanged"].includes(r.Status)), slots = rows.filter((r) => !!r.BookingIsParkingOnly), linked = rows.filter(parkingLinked);
      const old = rows.filter((r) => r.BookingId == null), due = old.filter((r) => r.PaymentStatus !== "Paid");
      const sold = deals.length ? sum(deals, (r) => r.GrandTotal || r.ParkingTotal) : t(slots), got = sum(deals, (r) => Number(r.TotalCleared || 0) + Number(r.ApprovedOnAccount || 0));
      return [
        { label: "Parking-only sales", value: cr(sold), note: `${plural(deals.length || new Set(slots.map((r) => r.BookingId)).size, "booking")} · ${plural(slots.length, "slot")}` },
        { label: "Collected & held", value: cr(got + t(old) - t(due)), note: sold > 0 ? `${Math.min(100, share(got, sold))}% of parking-only` : "From parking sales" },
        { label: "With unit booking", value: cr(t(linked)), note: plural(linked.length, "add-on slot") },
        { label: "Pending & pipeline", value: cr(Math.max(0, sold - got) + t(due)), note: `${due.length} legacy due` },
      ];
    } },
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
    searchIn: (r) => [r.ApplicantName, r.Mobile, r.ApplicationNo, r.BookingNo, r.SlotNo, r.ParkingSlotNo, r.ReceiptNo, r.ProjectName, r.PaymentStatus],
    open: (r) => ({ to: "parking-allotment" as const, allotment: r }),
    empty: "No parking allotments recorded yet.",
  },
  {
    key: "parking-applications", webPath: "/crm/parking-booking", about: "Parking sales not yet booked", icon: Car, label: "In-Process Apps", group: "Units & Parking", pages: ["crm-parking-booking"], path: "/api/crm/applications?isParkingOnly=1",
    searchHint: "Search customer, mobile, app, booking, slot, receipt…",
    rows: (b) => list(b).filter((r) => r.Stage === "InProcess"), id: (r) => String(r.Id),
    title: (r) => r.ApplicantName, sub: (r) => joinDot(r.ApplicationNo, r.Mobile), avatar: (r) => r.ApplicantName, status: applicationStatus,
    lines: (r) => [joinDot(applicationProperty(r).project, applicationProperty(r).unit), joinDot(`Applied ${fmtDate(r.DateOfApply || r.CreatedAt)}`, r.AssigneeName || "Unassigned")],
    searchIn: (r) => [r.ApplicantName, r.Mobile, r.ApplicationNo, r.ParkingHoldSlots, r.InterestedProject, r.ProjectMasterName], projectOf: (r) => applicationProperty(r).project,
    open: (r) => ({ to: "parking-application" as const, applicationId: Number(r.Id) }), dateOf: (r) => r.DateOfApply || r.CreatedAt,
    empty: "No parking applications in process.",
  },
  // ── Finance (continued) ────────────────────────────────────────────────────
  // ── Brokerage ──────────────────────────────────────────────────────────────
  {
    createAction: { label: "Add Broker to Booking", pages: ["crm-brokerage"], screen: "CrmBrokerage" },
    searchHint: "Search customer, booking, broker…",
    views: [view(ALL, "All"), view("Pending", "Pending", is("Pending")), view("Approved", "With Finance", is("Approved")), view("Paid", "Paid", is("Paid"))],
    band: {
      lead: (_b, rows) => {
        const net = (m: Row[]) => sum(m, brokerageNet), total = net(rows.filter((r) => !r.IsLocked)), paid = net(rows.filter(is("Paid")));
        return total > 0 ? { value: `${share(paid, total)}%`, note: `${money(paid)} paid out of ${money(total)} unlocked brokerage` } : { value: String(rows.length), note: `${plural(rows.length, "brokerage tranche")} tracked` };
      },
      figures: (_b, rows) => {
        const one = (s: string) => rows.filter((r) => !r.IsLocked && r.Status === s), net = (m: Row[]) => money(sum(m, brokerageNet));
        return [{ label: "Pending", value: net(one("Pending")), note: `${one("Pending").length} to approve` }, { label: "With Finance", value: net(one("Approved")), note: `${one("Approved").length} approved, being paid` },
          { label: "Paid", value: net(one("Paid")), note: `${one("Paid").length} paid out` }, { label: "Locked", value: n(rows, (r) => !!r.IsLocked), note: "Unlock at agreement" }];
      },
    },
    key: "brokerage", about: "Each booking's broker and the brokerage owed — approved here and handed off to Finance for payment.", icon: Handshake, label: "Brokerage", group: "Brokerage", pages: ["crm-brokerage"], path: "/api/crm/brokerage",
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
    empty: "No brokerage recorded yet.", noMatch: "No brokerage matches.",
  },
  // ── After-Sales ────────────────────────────────────────────────────────────
  {
    createAction: { label: "Request Cancellation", pages: ["crm-cancellations"], screen: "CrmCancellationNew" },
    searchHint: "Search customer, booking, cancellation no.",
    views: [view(ALL, "All"), ...["Pending", "Approved", "Rejected", "Withdrawn"].map((s) => view(s, s === "Pending" ? "Awaiting approval" : s, is(s)))],
    band: {
      lead: (_b, rows) => ({ value: cr(sum(rows, (r) => r.AmountPaidTillDate)), note: "Paid till date" }),
      figures: (_b, rows) => [
        { label: "Awaiting approval", value: n(rows, is("Pending")) }, { label: "Approved", value: n(rows, is("Approved")) },
        { label: "Refunds overdue", value: n(rows, (r) => !!r.IsRefundOverdue), alert: rows.some((r) => !!r.IsRefundOverdue) }, { label: "Rejected or withdrawn", value: n(rows, anyOf("Rejected", "Withdrawn")) },
      ],
    },
    key: "cancellations", switcher: [{ key: "cancellations", label: "Cancellations" }, { key: "setup-cancellation-policy", label: "Cancellation Policy" }], about: "Booking cancellation requests", icon: Ban, label: "Cancellations", group: "After-Sales", pages: ["crm-cancellations"], path: "/api/crm/cancellations",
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
    searchHint: "Search name, mobile, unit, customer no.",
    views: [view(ALL, "All"), view("outstanding", "Has due", (r) => Number(r.TotalOutstanding) > 0),
      view("paid", "Settled", (r) => Number(r.ActiveBookingCount) > 0 && !(Number(r.TotalOutstanding) > 0)), view("none", "No booking", (r) => !(Number(r.ActiveBookingCount) > 0))],
    band: { figures: (_b, rows) => [
      { label: "Customers", value: n(rows), note: `${n(rows, (r) => Number(r.ActiveBookingCount) > 0)} with bookings` },
      { label: "Live bookings", value: String(sum(rows, (r) => r.ActiveBookingCount)) },
      { label: "Received", value: money(sum(rows, (r) => r.TotalPaid)) },
      { label: "Outstanding", value: money(sum(rows, (r) => r.TotalOutstanding)), alert: sum(rows, (r) => r.TotalOutstanding) > 0 },
    ] },
    key: "customer-360", about: "One customer, everything", icon: Building2, label: "Customer 360", group: "After-Sales", pages: ["crm-customer-360"], path: "/api/crm/customer-360",
    rows: list, id: (r) => String(r.Id),
    title: (r) => r.CustomerName,
    sub: (r) => joinDot(r.CustomerNo, r.Mobile, [r.City, r.State].filter(Boolean).join(", ")),
    avatar: (r) => r.CustomerName,
    status: (r) => (Number(r.TotalOutstanding) > 0 ? "Due" : Number(r.ActiveBookingCount) > 0 ? "Paid" : Number(r.ApplicationCount) > 0 ? "Applied" : undefined),
    amount: (r) => (Number(r.TotalOutstanding) > 0 ? { label: "Outstanding", value: money(r.TotalOutstanding) } : { label: "Received", value: money(r.TotalPaid) }),
    lines: (r) => {
      const unitNames = Array.isArray(r.Units)
        ? r.Units.map((u: Row) => joinDot(u?.ProjectName, u?.UnitNo)).filter(Boolean)
        : typeof r.Units === "string" && r.Units.trim()
          ? [r.Units.trim()]
          : [];
      const unitSummary = unitNames.length > 2
        ? `${unitNames.slice(0, 2).join(" · ")} +${unitNames.length - 2} more`
        : unitNames.join(" · ");
      const counts = joinDot(
        Number(r.ActiveBookingCount) > 0 ? plural(r.ActiveBookingCount, "active booking") : null,
        Number(r.ApplicationCount) > 0 ? plural(r.ApplicationCount, "application") : null,
      );
      return [unitSummary || null, counts || null];
    },
    searchIn: (r) => {
      const unitNames = Array.isArray(r.Units)
        ? r.Units.map((u: Row) => joinDot(u?.ProjectName, u?.UnitNo)).filter(Boolean)
        : [r.Units];
      return [r.CustomerName, r.Mobile, r.CustomerNo, r.City, r.State, ...unitNames];
    },
    open: (r) => ({ to: "customer", customerId: Number(r.Id), title: r.CustomerName }),
    dateOf: (r) => r.CreatedAt,
    amountOf: (r) => r.TotalOutstanding,
    projectOf: (r) => (Array.isArray(r.Units) && r.Units[0]?.ProjectName ? String(r.Units[0].ProjectName) : null),
    empty: "No customers yet.",
  },
  {
    createAction: { label: "Raise ticket", pages: ["crm-service-tickets"], screen: "CrmTicketNew" },
    searchHint: "Search ticket, customer, subject…",
    views: [view(ALL, "All"), ...["Open", "Assigned", "InProgress", "Resolved", "Closed", "Reopened"].map((s) => view(s, words(s), is(s))), view("Overdue", "Past SLA", ticketLate)],
    band: {
      lead: (_b, rows) => { const done = rows.filter(anyOf("Resolved", "Closed")).length; return { value: `${share(done, rows.length)}%`, note: `${done} of ${plural(rows.length, "ticket")} resolved or closed` }; },
      figures: (_b, rows) => [
        { label: "Open", value: n(rows, anyOf("Open", "Reopened")), note: `${n(rows, is("Reopened"))} reopened` }, { label: "Being worked", value: n(rows, anyOf("Assigned", "InProgress")), note: `${n(rows, is("InProgress"))} in progress` },
        { label: "Past SLA", value: n(rows, ticketLate), note: "Not resolved in time", alert: rows.some(ticketLate) }, { label: "Resolved", value: n(rows, is("Resolved")), note: `${n(rows, is("Closed"))} closed` },
      ],
    },
    key: "service-tickets", about: "Warranty claims, complaints and service requests from owners: assigned, worked, resolved against their SLA, and closed or reopened.", icon: Ticket, label: "Service Tickets", group: "After-Sales", pages: ["crm-service-tickets"], path: "/api/crm/service-tickets",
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
    cardAction: [
      { label: "Start work", pages: ["crm-service-tickets"], right: "edit", when: anyOf("Assigned", "Reopened"),
        call: (r) => ({ path: `/api/crm/service-tickets/${r.Id}/mark-in-progress`, method: "PUT", done: () => "Ticket In Progress" }) },
      { label: "Reopen ticket", outline: true, pages: ["crm-service-tickets"], right: "edit", when: anyOf("Resolved", "Closed"),
        dialog: (r) => ({
          title: `Reopen ${r.TicketNo}`, note: "Explain why it needs reopening. It's kept for the audit trail.",
          notes: { label: "Reason *", placeholder: "Reason for reopening…", key: "Reason", required: true },
          cancel: "Cancel", confirm: "Reopen", busy: "Reopening…", path: `/api/crm/service-tickets/${r.Id}/reopen`, method: "PUT", done: () => "Ticket Reopened",
        }) },
      { label: "Open Booking", outline: true, pages: [], right: "edit", open: toBooking },
    ],
    empty: "No service tickets raised yet", noMatch: "No ticket matches.",
  },
  {
    searchHint: "Search project or active work…",
    switcher: [{ key: "construction-updates", label: "Projects" }, { key: "buyer-updates", label: "Buyer updates" }],
    views: [view(ALL, "Projects", (r) => !!r.hasDpr), { ...view("late", "Behind schedule", (r) => !!r.hasDpr && Number(r.late) > 0), empty: "No projects have tasks behind schedule." }],
    band: { figures: (_b, all) => {
      const rows = all.filter((r) => !!r.hasDpr), t = (k: string) => sum(rows, (r) => r[k]), weight = sum(rows, (r) => r.steps || 1);
      return [
        { label: "Overall completion", value: `${weight > 0 ? Math.round((sum(rows, (r) => Number(r.pct || 0) * Number(r.steps || 1)) / weight) * 10) / 10 : 0}%` },
        { label: "Tasks completed", value: t("done").toLocaleString("en-IN"), note: `of ${t("steps").toLocaleString("en-IN")}` }, { label: "In progress", value: t("moving").toLocaleString("en-IN"), note: "Active site activities" },
        { label: "Behind schedule", value: t("late").toLocaleString("en-IN"), note: t("late") > 0 ? undefined : "All tasks on schedule", alert: t("late") > 0 },
      ];
    } },
    key: "construction-updates", about: "Live site progression from Daily Progress Reports (DPR), paired with buyer-facing updates.", icon: HardHat, label: "Construction Updates", group: "After-Sales", pages: ["crm-construction-updates"], path: "/api/crm/construction-updates/progress",
    rows: (b) => list(b?.projects), id: (r) => String(r.projectId),
    title: (r) => r.projectName,
    sub: (r) => (r.hasDpr ? `${r.done ?? 0} of ${r.steps ?? 0} steps done` : "No site progress recorded yet"),
    amount: (r) => (r.hasDpr ? { label: "Complete", value: `${Math.round(Number(r.pct) || 0)}%` } : null),
    lines: (r) => [
      r.hasDpr && (nowText(r) ? `Current work: ${nowText(r)}` : r.allDone ? "All tasks completed" : "No active work"),
      stepName(r.next) && `Next: ${stepName(r.next)}`,
      Number(r.late) > 0 && `${r.late} running late`,
    ],
    searchIn: (r) => [r.projectName, ...(Array.isArray(r.now) ? r.now.map(stepName) : [stepName(r.now)])], amountOf: (r) => r.pct, projectOf: (r) => r.projectName, mobile: () => null,
    open: (r) => ({ to: "construction-updates" as const, projectId: Number(r.projectId), projectName: String(r.projectName) }),
    empty: "No construction progress recorded yet.",
  },
  {
    key: "buyer-updates", webPath: "/crm/construction-updates", about: "Updates sent to buyers", icon: HardHat, label: "Buyer updates", group: "After-Sales", pages: ["crm-construction-updates"], path: "/api/crm/construction-updates",
    searchHint: "Search project, stage, or summary…",
    rows: list, id: (r) => `${r.Id}-${r.ProjectId}-${r.UpdateDate}`, title: (r) => r.ProjectName, sub: (r) => joinDot(r.Stage, fmtDate(r.UpdateDate)),
    amount: (r) => (r.PercentComplete != null ? { label: "Complete", value: `${r.PercentComplete}%` } : null), lines: (r) => [r.Summary, r.CreatedByName && `By ${r.CreatedByName}`],
    searchIn: (r) => [r.ProjectName, r.Stage, r.Summary], mobile: () => null, dateOf: (r) => r.UpdateDate,
    open: (r) => ({ to: "construction-updates" as const, projectId: Number(r.ProjectId), projectName: String(r.ProjectName) }),
    empty: "No buyer-facing construction updates have been posted yet.",
  },
  // ── Resale ─────────────────────────────────────────────────────────────────
  {
    searchHint: "Search property, booking, seller, buyer, stage…",
    views: [view(ALL, "All"), view("open", "In progress", caseOpen), view("Resale", "Resales", (r) => r.Kind !== "BuyBack"), view("BuyBack", "Buy-backs", (r) => r.Kind === "BuyBack"),
      view("Completed", "Completed", is("Completed")), view("Cancelled", "Cancelled", is("Cancelled"))],
    band: {
      lead: (_b, rows) => ({ value: `${share(rows.filter(is("Completed")).length, rows.length)}%`, note: `${n(rows, is("Completed"))} of ${plural(rows.length, "case")} completed · ${n(rows, caseOpen)} open` }),
      figures: (_b, rows) => [
        { label: "In progress", value: n(rows, caseOpen), note: "Open cases" }, { label: "Resales", value: n(rows, (r) => r.Kind !== "BuyBack"), note: "To another buyer" },
        { label: "Buy-backs", value: n(rows, (r) => r.Kind === "BuyBack"), note: "Bought back by us" }, { label: "Completed", value: n(rows, is("Completed")), note: `${n(rows, is("Cancelled"))} cancelled` },
      ],
    },
    key: "resales", about: "A sold property passing to a new buyer (once the seller is clear, the buyer is set up, the fee is paid and the deed of assignment is registered), or bought back by us at an agreed price and returned to stock.", icon: Repeat2, label: "Resale Cases", group: "Resale", pages: ["crm-resales"], path: "/api/crm/resales",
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
    searchIn: (r) => [r.Property, r.FromBookingNo, r.ToBookingNo, r.FromCustomerName, r.ToCustomerName, r.StageLabel],
    open: (r) => ({ to: "resale" as const, resaleId: Number(r.Id), title: r.FromCustomerName || r.FromBookingNo || "Resale" }),
    cardAction: {
      label: "Cancel Case", outline: true, danger: true, pages: ["crm-resales"], right: "edit",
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
    empty: "No resale or buy-back cases yet.", noMatch: "No case matches this filter.",
  },
  {
    searchHint: "Search deed, property, booking, party…",
    views: [view(ALL, "All deeds"), view("open", "In progress", deedOpen), view("Registered", "Registered", is("Registered")), view("Cancelled", "Cancelled", is("Cancelled"))],
    band: {
      lead: (_b, rows) => ({ value: `${share(rows.filter(is("Registered")).length, rows.length)}%`, note: `${n(rows, is("Registered"))} registered out of ${plural(rows.length, "transfer deed")}` }),
      figures: (_b, rows) => [
        { label: "Transfer deeds", value: n(rows), note: "Assignment and cancellation" }, { label: "In progress", value: n(rows, deedOpen), note: "Papers to registry" },
        { label: "Registered", value: n(rows, is("Registered")), note: "At the Sub-Registrar" }, { label: "Cancelled", value: n(rows, is("Cancelled")), note: "Stopped with their case" },
      ],
    },
    createAction: { label: "Open Transfer Deed", pages: ["crm-transfer-deeds"], screen: "CrmTransferDeedOpen" },
    key: "transfer-deeds", about: "Deeds of assignment (resale: seller, buyer and us) and cancellation deeds (buy-back: seller and us), from papers through legal approval, parties, signing date, stamp duty, and registration.", icon: ScrollText, label: "Transfer Deeds", group: "Resale", pages: ["crm-transfer-deeds"], path: "/api/crm/transfer-deeds",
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
    empty: "No transfer deeds yet — a resale or buy-back case opens one at its deed step.", noMatch: "No transfer deed matches.",
  },
  {
    createAction: { label: "Record a new owner", pages: ["crm-ownership-changes"], screen: "CrmOwnershipChange" },
    searchHint: "Search property, owner, deed no…",
    views: [view(ALL, "All records"), view("open", "Being prepared", anyOf("Draft", "Rejected")), view("Pending", "Waiting", is("Pending")), view("Approved", "Owner changed", is("Approved")), view("Cancelled", "Cancelled", is("Cancelled"))],
    band: {
      lead: (_b, rows) => ({ value: `${share(rows.filter(is("Approved")).length, rows.length)}%`, note: `${n(rows, is("Approved"))} owner changed out of ${plural(rows.length, "record")}` }),
      figures: (_b, rows) => [
        { label: "Records", value: n(rows), note: "New owners after conveyance" }, { label: "Being prepared", value: n(rows, anyOf("Draft", "Rejected")), note: `${n(rows, is("Rejected"))} sent back` },
        { label: "Waiting", value: n(rows, is("Pending")), note: "In the Approval Inbox" }, { label: "Owner changed", value: n(rows, is("Approved")), note: `${n(rows, is("Cancelled"))} cancelled` },
      ],
    },
    key: "ownership-changes", about: "Record a new owner after conveyance from their own registered sale deed. Once approved, the booking — with maintenance, tickets and portal — moves to them.", icon: UserCog, label: "Ownership Changes", group: "Resale", pages: ["crm-ownership-changes"], path: "/api/crm/ownership-changes",
    rows: list, id: (r) => String(r.Id),
    title: (r) => `${r.FromName || "—"} → ${r.ToName || "—"}`, sub: (r) => joinDot(r.ChangeNo, r.BookingNo),
    status: (r) => OWNERSHIP_STATUS[r.Status] ?? r.Status,
    lines: (r) => [
      joinDot(r.Property, r.ProjectName),
      r.DeedNo ? `Sale deed ${r.DeedNo}` : "Sale deed details not in yet",
    ],
    searchIn: (r) => [r.ChangeNo, r.Property, r.BookingNo, r.FromName, r.ToName, r.DeedNo, r.ProjectName],
    open: (r) => ({ to: "ownership-change" as const, changeId: Number(r.Id), title: r.ChangeNo || r.BookingNo || "Ownership Change" }),
    mobile: (r) => r.ToMobile,
    dateOf: (r) => r.CreatedAt,
    empty: "No ownership changes yet.", noMatch: "No record matches.",
  },

  {
    searchHint: "Booking, entry or reason",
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
    pages: ["project-type-master", "project-master"], path: "/api/project-type-master",
    rows: list, id: (r) => String(r.Id), title: (r) => r.Name, sub: (r) => r.Code,
    status: (r) => (r.IsActive ? "Active" : "Inactive"),
    lines: (r) => [projectTypeBehaviour(r), `Used by ${projectTypeUsedBy(r)}`, r.Description],
    // The web page's four figures, with its own notes.
    band: { figures: (_b, rows) => [
      { label: "Types", value: String(rows.length), note: "in all" },
      { label: "Active", value: String(rows.filter((r) => r.IsActive).length), note: "offered for projects and blocks" },
      { label: "In use", value: String(rows.filter((r) => r.ProjectCount || r.BlockCount).length), note: "set on a project or block" },
      { label: "Inactive", value: String(rows.filter((r) => !r.IsActive).length), note: "kept on old records" },
    ] },
    searchIn: (r) => [r.Name, r.Code, r.ProjectNames], projectOf: () => null, empty: "No project types.",
    editForm: {
      pages: ["project-type-master", "project-master"], path: "/api/project-type-master", noun: "project type",
      del: { ask: (r) => `Delete project type ${r.Name}? This cannot be undone.`, done: "Project type removed",
        locked: (r) => (Number(r.ProjectCount) > 0 ? `Used by ${r.ProjectCount} project(s) — deactivate it instead` : null) },
      // The web's required Type Name and Code (MasterPage `required`).
      check: (v) => (!String(v.Name ?? "").trim() ? "Type Name is required." : !String(v.Code ?? "").trim() ? "Code is required." : null),
      live: (v) => `What it does: ${projectTypeBehaviour(v)}`,
      saved: (_d, isNew) => (isNew ? "Project type created" : "Project type updated"),
      fields: [
        { key: "Name", label: "Type Name *", kind: "text" },
        { key: "Code", label: "Code *", kind: "text", hint: "e.g. ROW_HOUSING", upper: true },
        { key: "Description", label: "Description", kind: "text", lines: 3 },
        { key: "HasFloors", label: "Units stack on floors", kind: "switch", hint: "Tower: block › floor › flat. Off = plots on a site map." },
        { key: "SellsLand", label: "Sells land", kind: "switch", off: true, hint: "Plots may be booked — no GST on land." },
        { key: "SellsConstruction", label: "Sells construction", kind: "switch", hint: "Flats / villas may be booked — GST applies." },
        { key: "AllowsMultiUnitSale", label: "Several units per booking", kind: "switch", off: true, hint: "Off = one unit per booking." },
        { key: "SellsResidential", label: "Sells residential", kind: "switch", hint: "Flats / villas whose kind isn't commercial." },
        { key: "SellsCommercial", label: "Sells commercial", kind: "switch", off: true, hint: "Shops / offices (kinds marked commercial)." },
        { key: "SortOrder", label: "Sort Order", kind: "number", start: "100" },
        { key: "IsActive", label: "Status", kind: "switch", onOff: ["Active", "Inactive"] },
      ],
    },
  },
  {
    searchHint: "Search unit, block, project, booking, plan…",
    key: "setup-units", about: "Every unit with its area and rate", icon: Ruler, label: "Unit Master", group: "Setup",
    pages: ["followup-unit-master"], path: "/api/unit-master",
    rows: list, id: (r) => String(r.Id), title: (r) => r.UnitName, sub: (r) => joinDot(r.ProjectName, r.BlockName, r.FloorNo != null && `Floor ${r.FloorNo}`),
    status: (r) => unitFacts(r).status,
    amount: (r) => { const f = unitFacts(r); return f.basePrice != null ? { label: "Base price", value: money(f.basePrice) } : null; },
    lines: (r) => {
      const f = unitFacts(r);
      return [
        joinDot(r.UnitType, r.UnitKindName || r.UnitKind, r.IsCommercial && "Comm", f.rooms && `${f.rooms} rm`),
        f.sbu != null && joinDot(`${f.sbu.toLocaleString("en-IN")} sq ft SBU`, f.carpet != null && `Carpet ${f.carpet.toLocaleString("en-IN")}`),
        f.rate != null && `${money(f.rate)}/sf${f.rateIsCustom ? "* (Custom rate differs from Block RERA Spec)" : ""}`,
        `Plans: ${unitPlans(r)}`,
        unitLock(r) && `Locked: ${unitLock(r)}`,
      ];
    },
    open: (r) => ({ to: "unit" as const, unit: r }),
    views: [
      { key: "all", label: "All Units", test: () => true },
      ...["Available", "Booked", "On Hold", "Applied", "Blocked"].map((s) => ({ key: s, label: s, test: (r: Row) => unitFacts(r).status === s })),
    ],
    // The web page's KPI strip.
    band: { figures: (_b, rows) => {
      const fs = rows.map(unitFacts), count = (s: string) => fs.filter((f) => f.status === s).length;
      const booked = count("Booked"), hold = count("On Hold"), applied = count("Applied"), avail = count("Available");
      const priced = fs.filter((f) => f.basePrice != null && f.active);
      return [
        { label: "Total Units", value: rows.length.toLocaleString("en-IN"), note: `${booked} booked · ${hold + applied} hold/applied` },
        { label: "Available", value: avail.toLocaleString("en-IN"), note: `${rows.length ? Math.round((avail / rows.length) * 100) : 0}%` },
        { label: "Booked / Reserved", value: String(booked + hold + applied), note: `${booked} bkd · ${hold} hold · ${applied} app` },
        { label: "Blocked", value: String(count("Blocked")), note: "Deactivated inventory" },
        { label: "Indicative Value", value: priced.length ? money(priced.reduce((s, f) => s + (f.basePrice ?? 0), 0)) : "—",
          note: `${priced.length} priced active unit${priced.length === 1 ? "" : "s"}` },
      ];
    } },
    searchIn: (r) => [r.UnitName, r.ProjectName, r.BlockName, r.UnitType], amountOf: (r) => unitFacts(r).basePrice, empty: "No units.",
    editForm: {
      // The web's unit edit (autoSetup/UnitTree.tsx): name, floor, type, the areas and rate; it sends the unit's own
      // project, block, status, kind and plans with them; units are made by Auto Project Setup (no New here).
      pages: ["followup-unit-master", "crm-auto-project-setup"], path: "/api/unit-master", noun: "unit", noAdd: true,
      check: (v) => (!String(v.UnitName ?? "").trim() ? "Enter the unit name." : null),
      extra: (r) => ({ ProjectId: r.ProjectId, BlockId: r.BlockId, IsActive: r.IsActive !== false, UnitKind: r.UnitKind || undefined,
        PaymentPlanIds: r.PaymentPlanIds ? String(r.PaymentPlanIds).split(",").map((x) => parseInt(x, 10)).filter(Number.isFinite) : [] }),
      saved: (d) => `${d?.message || "Unit updated"}${d?.roomSync?.added ? ` — ${d.roomSync.added} room(s) added from the ${d.roomSync.layout} layout` : ""}${d?.roomSync?.deactivated ? `, ${d.roomSync.deactivated} old room(s) deactivated` : ""}`,
      locked: unitLock,
      del: { ask: (r) => `Delete unit "${r.UnitName}"?`, done: "Unit deleted", locked: unitLock },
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
    searchHint: "Search plot, survey, project, villa…",
    key: "setup-plots", about: "Plots with size, facing and rate", icon: Map, label: "Plot Master", group: "Setup",
    pages: ["crm-auto-project-setup"], path: "/api/plot-master",
    rows: (b) => (Array.isArray(b) ? b : b?.rows ?? []), id: (r) => String(r.Id),
    title: (r) => `${r.PlotName || r.PlotNo}${r.PlotNo && r.PlotName && r.PlotNo !== r.PlotName ? ` (${r.PlotNo})` : ""}`,
    sub: (r) => joinDot(r.ProjectName, r.BlockName && `Block ${r.BlockName}`, r.SurveyNo && `Survey ${r.SurveyNo}`),
    status: (r) => plotStatusOf(r).label,
    amount: (r) => { const v = plotValue(r); return v != null ? { label: "Est. value", value: money(v) } : null; },
    lines: (r) => [
      joinDot(Number(r.AreaSqFt) && `${Number(r.AreaSqFt).toLocaleString("en-IN")} sq ft`, Number(r.RatePerSqFt) && `${money(r.RatePerSqFt)}/sq ft`,
        r.PlotWidthFt && r.PlotDepthFt && `${r.PlotWidthFt} × ${r.PlotDepthFt} ft`),
      joinDot(r.Facing && `${r.FacingName || r.Facing} facing`, r.IsCornerPlot && "Corner", r.RoadWidthFt && `${r.RoadWidthFt} ft road`),
      r.PlannedVillaTypeName && !r.ConvertedUnitId && `Plans ${r.PlannedVillaTypeName}`, r.ConvertedUnitName && `Villa ${r.ConvertedUnitName}`,
    ],
    open: (r) => ({ to: "plot" as const, plot: r }),
    views: [
      { key: "all", label: "All plots", test: () => true },
      { key: "available", label: "Available", test: (r) => plotStatusOf(r).kind === "available" },
      { key: "locked", label: "Applied / Held", test: (r) => ["applied", "held"].includes(plotStatusOf(r).kind) },
      { key: "booked", label: "Booked", test: (r) => plotStatusOf(r).kind === "booked" },
      { key: "converted", label: "Converted", test: (r) => plotStatusOf(r).kind === "converted" },
    ],
    // The web page's inventory summary.
    band: { figures: (_b, rows) => {
      const k = rows.map((r) => plotStatusOf(r).kind), n = (...s: string[]) => k.filter((x) => s.includes(x)).length;
      const pct = (v: number) => `${rows.length ? Math.round((v / rows.length) * 100) : 0}%`;
      const area = rows.reduce((s, r) => s + Number(r.AreaSqFt || 0), 0), value = rows.reduce((s, r) => s + (plotValue(r) ?? 0), 0);
      return [
        { label: "Total Inventory", value: String(rows.length), note: `${area > 0 ? `${area.toLocaleString("en-IN")} sq ft` : "Area pending"}${value > 0 ? ` · ${money(value)}` : ""}` },
        { label: "Available", value: String(n("available")), note: pct(n("available")) },
        { label: "Locked & Booked", value: String(n("applied", "held", "booked")), note: `${n("applied", "held")} held · ${n("booked")} booked` },
        { label: "Converted to Villas", value: String(n("converted")), note: pct(n("converted")) },
      ];
    } },
    searchIn: (r) => [r.PlotName, r.PlotNo, r.ProjectName, r.BlockName, r.SurveyNo], amountOf: (r) => Number(r.RatePerSqFt), empty: "No plots.",
    editForm: {
      pages: ["crm-auto-project-setup"], path: "/api/plot-master", noun: "plot", addLabel: "Add plot", locked: plotLock,
      saved: (_d, isNew) => (isNew ? "Plot created — place it on the layout" : "Plot updated"),
      check: (v) => ("ProjectId" in v && (!v.ProjectId || !v.BlockId) ? "Choose a project and block for the new plot"
        : !String(v.PlotNo ?? "").trim() || !String(v.PlotName ?? "").trim() ? "Enter the plot number and plot name" : null),
      del: { ask: (r) => `Delete plot ${r.PlotName || r.PlotNo}? This cannot be undone.`, done: "Plot deleted",
        locked: plotLock },
      fields: [
        PROJECT_CHOICE, blockChoice("Block"),
        { key: "PlotNo", label: "Plot number", kind: "text" },
        { key: "PlotName", label: "Plot name", kind: "text" },
        { key: "SurveyNo", label: "Survey number", kind: "text" },
        { key: "Facing", label: "Facing", kind: "choice", options: [{ value: "", label: "Not set" }],
          optionsFrom: { path: "/api/plot-facing-master", pick: (b) => list(b).filter((x) => x.IsActive !== false).map((x) => ({ value: String(x.Code), label: `${x.Name}${Number(x.PremiumPercent) ? ` (+${x.PremiumPercent}%)` : ""}` })) } },
        { key: "PlannedVillaTypeId", label: "Planned villa type", kind: "choice", asId: true, options: [{ value: "", label: "Not planned" }],
          optionsFrom: { path: (v) => (v.ProjectId ? `/api/villa-type-master?projectId=${v.ProjectId}` : null), pick: (b) => list(b).map((x) => ({ value: String(x.Id), label: `${x.Code} — ${x.Name}` })) } },
        { key: "AreaSqFt", label: "Area (sq ft)", kind: "number" },
        { key: "RatePerSqFt", label: "Rate ₹ / sq ft", kind: "number" },
        { key: "PlotWidthFt", label: "Width (ft)", kind: "number" },
        { key: "PlotDepthFt", label: "Depth (ft)", kind: "number" },
        { key: "RoadWidthFt", label: "Road width (ft)", kind: "number" },
        { key: "GuidelineRatePerSqFt", label: "Guideline rate ₹ / sq ft", kind: "number" },
        { key: "IsCornerPlot", label: "Corner plot", kind: "switch", off: true },
      ],
    },
  },
  {
    searchHint: "Search block, project, company, plans…",
    key: "setup-blocks", about: "Blocks / towers of each project", icon: Layers, label: "Block Master", group: "Setup",
    pages: ["followup-block-master"], path: "/api/block-master",
    rows: list, id: (r) => String(r.Id), title: (r) => r.BlockName, sub: (r) => r.ProjectName,
    status: (r) => (r.IsActive ? "Active" : "Inactive"),
    lines: (r) => {
      const f = blockFacts(r);
      return [
        r.TypeName ? `${r.TypeName}${r.HasOwnType ? " (Own)" : ""}` : "Type not set",
        `${f.units} units${f.units ? ` · ${f.avail} avail · ${f.booked} bkd${f.held ? ` · ${f.held} hold` : ""}` : ""}`,
        f.parking ? `Parking ${f.parking} · ${f.allotted} allotted · ${f.floors} fl` : null,
        `Plans: ${blockPlans(r)}`,
        `RERA specs: ${blockSpecMark(r)}`,
        r.LockBookingNo ? `Locked by ${r.LockBookingNo}` : r.LockHoldId != null ? "Hold active" : null,
      ];
    },
    open: (r) => ({ to: "block" as const, block: r }),
    views: [
      { key: "all", label: "All Blocks", test: () => true },
      { key: "active", label: "Active", test: (r) => !!r.IsActive },
      { key: "inactive", label: "Inactive", test: (r) => !r.IsActive },
      { key: "specs_pending", label: "Specs Pending", test: (r) => blockFacts(r).specsPending },
      { key: "locked", label: "Locked", test: (r) => blockFacts(r).locked },
    ],
    // The web page's KPI strip.
    band: { figures: (_b, rows) => {
      const fs = rows.map(blockFacts), sum = (k: "units" | "avail" | "booked" | "parking") => fs.reduce((s, f) => s + f[k], 0);
      const active = fs.filter((f) => f.active).length, projects = new Set(rows.map((r) => r.ProjectId)).size;
      return [
        { label: "Total Blocks", value: String(rows.length), note: `Across ${projects} project${projects === 1 ? "" : "s"}` },
        { label: "Active", value: String(active), note: `${rows.length ? Math.round((active / rows.length) * 100) : 0}%` },
        { label: "Inventory", value: sum("units").toLocaleString("en-IN"), note: `${sum("avail")} avail · ${sum("booked")} bkd · ${sum("parking")} parking` },
        { label: "RERA Specs Pending", value: String(fs.filter((f) => f.specsPending).length), alert: fs.some((f) => f.specsPending) },
        { label: "Inventory Locked", value: String(fs.filter((f) => f.locked).length), note: "Has units/slots — delete protected" },
      ];
    } },
    searchIn: (r) => [r.BlockName, r.ProjectName], empty: "No blocks.",
    editForm: {
      pages: ["followup-block-master"], path: "/api/block-master", noun: "block",
      extra: (r) => ({ ProjectId: r.ProjectId }),
      saved: (d, isNew) => d?.message || (isNew ? "Block created" : "Block updated"),
      check: (v) => ("ProjectId" in v && !v.ProjectId ? "Select a Project for this block" : !String(v.BlockName ?? "").trim() ? "Block Name is required" : null),
      del: { ask: (r) => `Delete block ${r.BlockName}? This cannot be undone.`, done: "Block deleted", locked: blockDeleteLock },
      fields: [
        { ...PROJECT_CHOICE, clears: ["PaymentPlanIds"] },
        { key: "BlockName", label: "Block / Tower Name", kind: "text", hint: "e.g. Tower A, Magnolia Block, Phase II" },
        { key: "ProjectTypeId", label: "Block Type Override", kind: "choice", asId: true, options: [{ value: "", label: "Inherit from Project" }],
          optionsFrom: { path: "/api/block-master/project-types", pick: (b) => list(b).map((x) => ({ value: String(x.Id), label: String(x.Name) })) } },
        // The project's own plans when it has any, else every active plan (the web's rule, BlockWorkspaceDialog.tsx).
        { key: "PaymentPlanIds", label: "Payment Plans", kind: "multi", hint: "None picked: the block uses the project's plans.",
          optionsFrom: { path: "/api/crm/payment-plans?isActive=1", pick: (b, v) => {
            const active = list(b).filter((p) => p.IsActive !== false);
            const own = active.filter((p) => String(p.ProjectIds ?? "").split(",").includes(String(v.ProjectId)));
            return (own.length ? own : active).map((p) => ({ value: String(p.Id), label: String(p.PlanName) }));
          } } },
        { key: "IsActive", label: "Operational Status", kind: "switch", onOff: ["Active", "Inactive"] },
      ],
    },
  },
  {
    searchHint: "Search plan, project, milestone…",
    key: "setup-payment-plans", switcher: [{ key: "setup-payment-plans", label: "Payment Plans" }, { key: "setup-milestones", label: "Milestone Catalog" }], about: "Plans and their milestone percentages", icon: ClipboardList, label: "Payment Plan Master", group: "Setup",
    pages: ["crm-payment-plans"], path: "/api/crm/payment-plans?showAll=true",
    rows: list, id: (r) => String(r.Id), title: (r) => r.PlanName, sub: (r) => joinDot(plural(r.ItemCount, "milestone"), r.TotalPercent != null && `${Number(r.TotalPercent)}%`),
    status: (r) => (r.IsActive ? "Active" : "Inactive"),
    amount: (r) => (Number(r.BookingAmount) ? { label: "Booking amount", value: money(r.BookingAmount) } : null),
    lines: (r) => {
      const f = planFacts(r);
      return [
        f.milestones.slice(1).map((m) => `${m.name} ${m.pct}%`).join(" · "),
        !f.balanced && `Unbalanced — schedule totals ${f.total}%`,
        `Scope: ${f.tagged ? f.projects.join(", ") : "Global fallback"}`,
        `Usage: ${f.activeBookings} active booking${f.activeBookings === 1 ? "" : "s"}${f.openApps ? ` · ${f.openApps} open application${f.openApps === 1 ? "" : "s"}` : ""}`,
        r.Description,
      ];
    },
    open: (r) => ({ to: "plan" as const, plan: r }),
    views: [
      { key: "all", label: "All Plans", test: () => true },
      { key: "active", label: "Active", test: (r) => !!r.IsActive },
      { key: "inactive", label: "Inactive", test: (r) => !r.IsActive },
      { key: "tagged", label: "Tagged", test: (r) => planFacts(r).tagged },
      { key: "fallback", label: "Global", test: (r) => !planFacts(r).tagged },
      { key: "unbalanced", label: "Unbalanced", test: (r) => !planFacts(r).balanced },
    ],
    // The web page's KPI strip.
    band: { figures: (_b, rows) => {
      const fs = rows.map(planFacts), n = (t: (f: ReturnType<typeof planFacts>) => boolean) => fs.filter(t).length;
      return [
        { label: "Total Plans", value: String(rows.length), note: `${n((f) => f.balanced)} balanced 100%` },
        { label: "Active", value: String(n((f) => f.active)), note: `${n((f) => !f.active)} inactive` },
        { label: "Project Scoped", value: String(n((f) => f.tagged)), note: `${n((f) => !f.tagged)} global fallback` },
        { label: "Booked / Locked", value: String(n((f) => f.activeBookings > 0)), note: "Plans in active bookings" },
        { label: "Unbalanced", value: String(n((f) => !f.balanced)), note: "Schedule total != 100%", alert: fs.some((f) => !f.balanced) },
      ];
    } },
    searchIn: (r) => [r.PlanName, r.Description, ...planFacts(r).projects, ...planFacts(r).milestones.map((m) => m.name)], dateOf: (r) => r.CreatedAt, projectOf: () => null, empty: "No payment plans.",
    editForm: {
      pages: ["crm-payment-plans"], path: "/api/crm/payment-plans", noun: "payment plan", addLabel: "New Payment Plan",
      cloneAs: (s) => ({ PlanName: `${s.PlanName} (Copy)`, IsActive: true, Id: undefined }),
      load: { path: (r) => `/api/crm/payment-plans/${r.Id}`, pick: (b) => ({ ...b?.plan, Items: list(b?.items).slice(1).map((i) => ({ MilestoneMasterId: i.MilestoneMasterId ? String(i.MilestoneMasterId) : "", MilestoneName: i.MilestoneName, Percent: String(i.Percent) })) }) },
      saved: (d, isNew) => (isNew ? "Payment plan created" : Number(d?.bookingsUsingPlan) > 0 ? `Payment plan updated. ${d.bookingsUsingPlan} existing booking(s) keep their original schedule; new bookings pick up this split.` : "Payment plan updated"),
      check: (v) => {
        const items = (v.Items as PlanItem[]) ?? [], amount = String(v.BookingAmount ?? "").trim(), total = planItemsTotal(items);
        if (!String(v.PlanName ?? "").trim()) return "Plan name is required";
        if (!amount || !(Number(amount) >= 0)) return "Enter a valid non-negative booking amount";
        if (!items.length) return "Add at least one milestone after Booking";
        if (Math.round(total * 100) !== 10000) return `Milestones after Booking must total 100% (currently ${total}%)`;
        return items.some((i) => !i.MilestoneMasterId) ? "Pick a milestone from Milestone Master for every row" : null;
      },
      // Locked for the reasons the server refuses (crmPaymentPlans.js DELETE).
      del: { ask: (r) => `Delete payment plan "${r.PlanName}"? This removes its milestone schedule and project/block/unit tags.`, done: "Payment plan deleted",
        locked: (r) => (Number(r.ActiveBookingCount) > 0 ? "This plan is applied to one or more active bookings — deactivate it instead of deleting."
          : Number(r.TotalBookingCount) > 0 ? "Past bookings (cancelled or closed) used this plan — deactivate it instead of deleting."
          : Number(r.OpenApplicationCount) > 0 ? "An open application uses this plan — deactivate it instead of deleting."
          : r.ProjectIds ? "This plan is tagged to one or more active Projects — untag it or deactivate it instead of deleting." : null) },
      fields: [
        { key: "PlanName", label: "Plan Name", kind: "text", hint: "e.g. Construction Linked Plan (CLP)" },
        { key: "Description", label: "Description", kind: "text", hint: "Optional short note for sales team" },
        { key: "BookingAmount", label: "Booking Amount (₹)", kind: "number" },
        { key: "Items", label: "Schedule Milestones", kind: "planItems",
          optionsFrom: { path: "/api/crm/milestone-master", pick: (b) => list(b).filter((m) => m.IsActive !== false && String(m.Name).trim().toLowerCase() !== "booking").map((m) => ({ value: String(m.Id), label: String(m.Name) })) } },
        { key: "ProjectIds", label: "Project Cascade Scope", kind: "multi",
          hint: "Optional — untagged plans appear globally as fallbacks; tagged plans restrict availability to those Projects (blocks/units narrow further below).",
          optionsFrom: { path: "/api/business/dropdown", pick: (b) => list(b?.projects).map((p) => ({ value: String(p.id), label: String(p.name) })) } },
        { key: "IsActive", label: "Operational Status", kind: "switch" },
      ],
    },
  },
  {
    key: "setup-milestones", about: "The milestone names plans are built from", icon: Flag, label: "Milestone Master", group: "Setup",
    pages: ["crm-milestone-master", "crm-payment-plans"], path: "/api/crm/milestone-master",
    // The web's Milestone Catalog (src/pages/CRM/milestoneMaster/MilestoneCatalogDialog.tsx).
    rows: list, id: (r) => String(r.Id), title: (r) => `#${r.SortOrder ?? 0} ${r.Name}`,
    sub: (r) => (isBookingMilestone(r.Name) ? "Fixed booking amount in every plan" : `Used in ${plural(r.PlanCount, "plan")}`),
    status: (r) => (isBookingMilestone(r.Name) ? "Reserved" : r.IsActive ? "Active" : "Inactive"), searchIn: (r) => [r.Name], projectOf: () => null,
    searchHint: "Search milestone stage…", empty: "No milestones match this filter.",
    views: [
      { key: "all", label: "All", test: () => true },
      { key: "active", label: "Active", test: (r) => !!r.IsActive },
      { key: "inactive", label: "Inactive", test: (r) => !r.IsActive },
      { key: "in_use", label: "In Plans", test: (r) => Number(r.PlanCount) > 0 },
      { key: "unused", label: "Unused", test: (r) => !(Number(r.PlanCount) > 0) },
    ],
    // The web's milestone form (milestoneMaster/MilestoneFormDialog.tsx): its checks, words and messages.
    editForm: { pages: ["crm-milestone-master", "crm-payment-plans"], path: "/api/crm/milestone-master", noun: "milestone",
      locked: (r) => (isBookingMilestone(r.Name) ? '"Booking" is reserved for fixed Booking amounts in Payment Plans.' : null),
      check: (v) => (!String(v.Name ?? "").trim() ? "Milestone name is required"
        : isBookingMilestone(v.Name) ? '"Booking" is a fixed amount handled automatically in Payment Plans.' : null),
      saved: (_d, isNew, v) => `Milestone "${String(v.Name ?? "").trim()}" ${isNew ? "created" : "updated"}`,
      related: { title: "Payment Plan Dependencies", path: (r) => `/api/crm/milestone-master/${r.Id}/inspector`,
        empty: "Not used in any payment plan yet — safe to delete.",
        rows: (b) => list(b?.plans).map((p) => ({ title: String(p.PlanName), sub: p.IsActive ? "Active" : "Inactive", right: `${p.SharePercent}%` })) },
      del: { ask: (r) => `Permanently delete milestone "${r.Name}"?`, done: (r) => `Milestone "${r.Name}" deleted`,
        locked: (r) => (isBookingMilestone(r.Name) ? '"Booking" is reserved for fixed Booking amounts in Payment Plans.'
          : Number(r.PlanCount) > 0 ? `"${r.Name}" is used in ${r.PlanCount} payment plan(s) and cannot be deleted.` : null) },
      fields: [
      { key: "Name", label: "Milestone Name *", kind: "text", hint: "e.g. Foundation & Plinth" },
      { key: "SortOrder", label: "Display Order", kind: "number" },
      { key: "IsActive", label: "Operational Status", kind: "switch", onOff: ["Active", "Inactive"] },
    ] },
  },
  {
    // The web's Broker Master (CrmBrokerMaster.tsx): contact, RERA, TDS. Added and changed on the web (its certificate file
    // and account-head fields); read here.
    searchHint: "Search broker name, contact, phone, RERA, PAN…",
    views: [
      view(ALL, "All Brokers"), view("active", "Active", (r) => !!r.LHeadStatus), view("inactive", "Inactive", (r) => !r.LHeadStatus), view("rera", "RERA Verified", (r) => !!r.LHeadRera),
      { key: "with_deals", label: "With Deals", test: (r, b) => list(b?.[0]).some((s) => Number(s.BrokerId) === Number(r.LHeadId) && Number(s.DealCount) > 0) },
    ],
    band: { paths: ["/api/crm/brokerage/broker-summary", "/api/crm/brokerage-rate-tiers"], figures: ([b, tiers], rows) => [
      { label: "Channel Partners", value: String(rows.length), note: `${n(rows, (r) => !!r.LHeadStatus)} active · ${n(rows, (r) => !r.LHeadStatus)} inactive` },
      { label: "RERA Verified", value: n(rows, (r) => !!r.LHeadRera), note: `${n(rows, (r) => !!r.LHeadCertificateFileName)} certificates on file` },
      { label: "Deals & Commission", value: money(sum(list(b), (s) => s.TotalCommission)), note: `${sum(list(b), (s) => s.DealCount)} linked deals · Paid ${money(sum(list(b), (s) => s.TotalPaid))}` },
      { label: "Commission Tiers", value: String(list(tiers).filter((t) => !!t.IsActive).length), note: "Active deal-value slabs" },
    ] },
    key: "brokers", switcher: [{ key: "brokers", label: "Brokers" }, { key: "setup-brokerage-tiers", label: "Commission Tiers" }], webPath: "/masters/brokers", about: "Brokers with their contact and RERA number", icon: Handshake, label: "Broker Master", group: "Setup",
    pages: ["broker-master", "crm-broker-master"], path: "/api/account-head?type=BR",
    rows: (b) => (Array.isArray(b) ? b : list(b?.data ?? b?.rows)), id: (r) => String(r.LHeadId), title: (r) => r.LHeadName,
    sub: (r) => joinDot(r.LHeadContactPerson || r.LHeadEmail || "No contact listed", r.LHeadPhone),
    status: (r) => (r.LHeadStatus ? "Active" : "Inactive"), mobile: (r) => r.LHeadPhone,
    lines: (r, band) => {
      // The web list's RERA & Compliance tags and its Commission & Payout column (broker-summary, read by the band).
      const s = list(Array.isArray(band) ? band[0] : null).find((x) => Number(x.BrokerId) === Number(r.LHeadId));
      return [joinDot(`RERA: ${r.LHeadRera || "—"}`, r.LHeadCertificateFileName && "Cert on file", r.IsTdsApplicable && "TDS 194H"),
        s && Number(s.DealCount) > 0 && `Commission ${money(s.TotalCommission)} · Paid ${money(s.TotalPaid)}`];
    },
    open: (r) => ({ to: "broker" as const, broker: r }),
    searchIn: (r) => [r.LHeadName, r.LHeadContactPerson, r.LHeadPhone, r.LHeadEmail, r.LHeadRera, r.LHeadPan], projectOf: () => null, empty: "No brokers added yet. Add your first broker to link deals and track commissions.",
    noMatch: "No matching brokers. Try clearing your search or switching tabs.",
    // The web's broker form (CrmBrokerMaster.tsx buildPayload): an account head of type BR; the certificate file stays on the web.
    editForm: BROKER_FORM,
  },
  // The web's Cancellation Policy (CrmCancellations.tsx PolicyPanel): the charge and refund days by how long after booking.
  {
    key: "setup-cancellation-policy", webPath: "/crm/cancellations", about: "The charge kept if a cancelled customer takes a refund, and the days the refund is due in, by how long after booking the cancellation comes. A request keeps the figures it was raised with.", icon: Ban, label: "Cancellation Policy", group: "Setup",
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
    emptyOf: (b) => `No slabs yet: every request is charged ${b?.defaults?.deductionPercent}% and its refund is due in ${b?.defaults?.refundDueDays} days.`,
    // The web's band (PolicyPanel MoneyBand): active slabs, projects with their own, and the defaults.
    band: { figures: (b, rows) => {
      const active = rows.filter((r) => !!r.IsActive);
      return [
        { label: "Active slabs", value: String(active.length) },
        { label: "Projects with their own slabs", value: String(new Set(active.map((r) => r.ProjectId).filter((x) => x != null)).size) },
        { label: "Default charge", value: `${b?.defaults?.deductionPercent ?? "—"}%` },
        { label: "Default refund due", value: `${b?.defaults?.refundDueDays ?? "—"} days` },
      ];
    } },
    cardAction: [true, false].map((on): CardAction => ({
      label: on ? "Switch Off" : "Switch On", outline: true, pages: ["crm-cancellations"], right: "edit", when: (r) => !!r.IsActive === on,
      call: (r) => ({ path: `/api/crm/cancellations/policies/${r.Id}`, method: "PUT", body: { IsActive: !on }, done: () => (on ? "Slab switched off" : "Slab switched on") }),
    })),
    editForm: { pages: ["crm-cancellations"], path: "/api/crm/cancellations/policies", noun: "Slab", addLabel: "Add Slab", saveLabel: "Save Slab", addRight: "edit",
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
    pages: ["crm-brokerage-rate-tiers", "broker-master", "crm-broker-master"], path: "/api/crm/brokerage-rate-tiers",
    // The web's Commission Tiers tab (brokerMaster/BrokerageTiersTab.tsx): the ladder, its coverage check and calculator.
    // Each tier knows whether it overlaps another (the web's "Overlaps another tier" status).
    rows: (b) => { const all = list(b), o = tierCoverage(all).overlaps; return all.map((t) => ({ ...t, Overlaps: o.has(Number(t.Id)) })); },
    id: (r) => String(r.Id), title: (r) => `${Number(r.RatePercent)}% commission`,
    sub: (r) => (r.MaxDealValue != null ? `${money(r.MinDealValue)} to under ${money(r.MaxDealValue)}` : `${money(r.MinDealValue)} and above`),
    lines: (r, _b) => [`${money(r.MinDealValue)} – ${r.MaxDealValue != null ? money(r.MaxDealValue) : "No upper cap"}`],
    status: (r) => (r.Overlaps ? "Overlaps another tier" : r.IsActive ? "Active" : "Inactive"), projectOf: () => null, empty: "No commission tiers configured yet",
    band: { figures: (_b, rows) => { const c = tierCoverage(rows); return [
      { label: "Active Tiers", value: String(c.active.length), note: `Fallback ${TIER_FALLBACK_RATE}% where no tier covers` },
      c.overlaps.size || (c.active.length && c.gaps.length)
        ? { label: "Coverage", value: c.overlaps.size ? `${c.overlaps.size} overlapping` : `${c.gaps.length} gap(s)`, alert: true,
          note: [c.overlaps.size ? `${c.overlaps.size} overlapping tier(s) detected — edit ranges to avoid conflicts.` : "",
            c.active.length && c.gaps.length ? `Uncovered deal values (${c.gaps.map((g) => `${money(g.from)} – ${g.to === Infinity ? "above" : money(g.to)}`).join(", ")}) fall back to ${TIER_FALLBACK_RATE}%.` : ""].join(" ").trim() }
        : { label: "Coverage", value: "Full", note: "Full deal-value coverage active with zero overlaps." },
    ]; } },
    listAction: { label: "Commission Calculator", pages: ["crm-brokerage-rate-tiers", "broker-master", "crm-broker-master"], right: "view", screen: "CrmTierCalculator" },
    editForm: { pages: ["crm-brokerage-rate-tiers", "broker-master", "crm-broker-master"], path: "/api/crm/brokerage-rate-tiers", noun: "tier",
      addLabel: "New Commission Tier", addKey: "New Tier", editTitle: () => "Edit Commission Tier", createLabel: "Create Tier", saveLabel: "Save Changes",
      note: "Set a deal value range and default commission percentage for new bookings.",
      del: { ask: (r) => `Delete the ${r.RatePercent}% tier (${money(r.MinDealValue)} – ${r.MaxDealValue != null ? money(r.MaxDealValue) : "and above"})? This cannot be undone.`, done: "Commission tier deleted" },
      check: (v) => (String(v.MinDealValue ?? "") === "" || String(v.RatePercent ?? "") === "" ? "Minimum deal value and commission rate are required" : null),
      saved: (_d, isNew) => (isNew ? "Commission tier created" : "Commission tier updated"),
      fields: [
      { key: "MinDealValue", label: "From Deal Value (₹)", kind: "number", hint: "e.g. 0" },
      { key: "MaxDealValue", label: "Up to (₹)", kind: "number", hint: "No upper limit" },
      { key: "RatePercent", label: "Commission Rate (%) *", kind: "number", hint: "e.g. 2" },
      { key: "IsActive", label: "Active (automatically applied on new bookings)", kind: "switch", onOff: ["Active", "Inactive"] },
    ] },
  },
  {
    searchHint: "Search rule name, category, HSN code, usage…",
    key: "setup-gst-rules", about: "Which GST rate applies to which sale", icon: Percent, label: "GST Rules", group: "Setup",
    pages: ["crm-gst-rule-master"], path: "/api/crm-gst-rule",
    // The web's GST Rule Master (src/pages/CRM/CrmGstRuleMaster.tsx): its figures, tabs, warning, form and Retire.
    rows: list, id: (r) => String(r.Id), title: (r) => r.Name,
    sub: (r) => joinDot(gstAppliesLabel(r.AppliesTo), r.HsnCode ? `HSN ${r.HsnCode}` : "No HSN"),
    status: (r) => (r.IsActive ? "Active" : "Retired"),
    amount: (r) => ({ label: "GST rate", value: r.HsnRate != null ? `${Number(r.HsnRate)}%` : "Missing HSN" }),
    lines: (r) => [
      gstBand(r),
      joinDot(`Usage: ${gstTri(r.ForCommercial, "Commercial", "Residential")}`, `Land: ${gstTri(r.LandOwnedByCustomer, "Customer's land", "Developer land")}`, `Priority ${Number(r.Priority ?? 100)}`),
      r.HsnDescription, r.Notes,
    ],
    views: [
      { key: "all", label: "All Rules", test: () => true },
      { key: "active", label: "Active", test: (r) => !!r.IsActive },
      { key: "missing_hsn", label: "Missing HSN", test: (r) => !!r.IsActive && gstHsnMissing(r) },
      { key: "retired", label: "Retired", test: (r) => !r.IsActive },
    ],
    band: { path: "/api/crm-gst-rule/options", figures: (b, rows) => {
      const active = rows.filter((r) => r.IsActive);
      const cov = b?.coverage;
      return [
        { label: "Total Rules", value: String(rows.length), note: `${new Set(active.map((r) => r.AppliesTo)).size} supply categories` },
        { label: "Active Rules", value: String(active.length) },
        { label: "Missing HSN Link", value: String(active.filter(gstHsnMissing).length), alert: active.some(gstHsnMissing) },
        { label: "Retired Rules", value: String(rows.length - active.length), note: "Kept for historical bookings" },
        ...(cov && cov.commercialUnits > 0 && cov.commercialRules === 0 ? [{ label: "Commercial units", value: String(cov.commercialUnits), alert: true,
          note: `${cov.commercialUnits} active commercial unit(s) exist, but no active rule targets Commercial units only. They are currently falling back to generic/residential rules.` }] : []),
      ];
    } },
    listAction: { label: "Simulator", pages: ["crm-gst-rule-master"], right: "view", screen: "CrmGstSimulator" },
    // The web's Reactivate on a retired rule (CrmGstRuleMaster.tsx): the rule sent again with IsActive on.
    cardAction: { label: "Reactivate", outline: true, pages: ["crm-gst-rule-master"], right: "edit", when: (r) => !r.IsActive,
      call: (r) => ({ path: `/api/crm-gst-rule/${r.Id}`, method: "PUT", done: () => "GST rule reactivated",
        body: { Name: r.Name, AppliesTo: r.AppliesTo, HsnCode: r.HsnCode, MinValue: r.MinValue, MaxValue: r.MaxValue, ForCommercial: r.ForCommercial,
          LandOwnedByCustomer: r.LandOwnedByCustomer, Priority: r.Priority, Notes: r.Notes, IsActive: true } }) },
    searchIn: (r) => [r.Name, r.AppliesTo, gstAppliesLabel(r.AppliesTo), r.HsnCode, r.Notes], projectOf: () => null, empty: "No GST rules.",
    editForm: { pages: ["crm-gst-rule-master"], path: "/api/crm-gst-rule", noun: "GST rule",
      prepare: (r) => ({ ...r, ForCommercial: triCode(r.ForCommercial), LandOwnedByCustomer: triCode(r.LandOwnedByCustomer) }),
      check: (v) => (!String(v.Name ?? "").trim() || !v.AppliesTo || !v.HsnCode ? "Rule name, supply category, and HSN code are required" : null),
      saved: (_d, isNew) => (isNew ? "GST rule created" : "GST rule updated"),
      del: { label: "Retire", ask: (r) => `Retire GST rule "${r.Name}"? Past bookings keep their tax snapshot.`, done: "GST rule retired",
        locked: (r) => (!r.IsActive ? "Already retired — switch Status to Active and save to reactivate." : null) },
      fields: [
        { key: "Name", label: "Rule Name *", kind: "text", hint: "e.g. Affordable Housing (<= 45L)" },
        { key: "AppliesTo", label: "Supply Category (Applies To) *", kind: "choice",
          optionsFrom: { path: "/api/crm-gst-rule/options", pick: (b) => (Array.isArray(b?.appliesTo) ? b.appliesTo : Object.keys(GST_APPLIES_TO)).map((a: string) => ({ value: a, label: gstAppliesLabel(a) })) } },
        { key: "HsnCode", label: "HSN Code (rate comes from HSN Master) *", kind: "choice",
          optionsFrom: { path: "/api/crm-gst-rule/options", pick: (b) => list(b?.hsn).map((h) => ({ value: String(h.code), label: String(h.label) })) } },
        { key: "MinValue", label: "Above Amount (₹) — exclusive lower bound", kind: "number", hint: "No lower limit" },
        { key: "MaxValue", label: "Up to & Including (₹) — inclusive upper bound", kind: "number", hint: "No upper limit" },
        { key: "ForCommercial", label: "Unit Usage", kind: "choice", options: [{ value: "", label: "Any usage" }, { value: "0", label: "Residential units only" }, { value: "1", label: "Commercial units only" }] },
        { key: "LandOwnedByCustomer", label: "Land Owned by Customer", kind: "choice", options: [{ value: "", label: "Any" }, { value: "0", label: "No (Developer / Company land)" }, { value: "1", label: "Yes (Customer's land)" }] },
        { key: "Priority", label: "Priority — lower number wins if specificity ties", kind: "number", start: "100" },
        { key: "Notes", label: "Notes", kind: "text", lines: 2, hint: "Optional internal note or circular reference" },
        { key: "IsActive", label: "Status", kind: "switch", onOff: ["Active", "Retired"] },
      ] },
  },
  // The web's Reminder Setup (src/pages/CRM/CrmReminderSetup.tsx, /api/crm/reminders): its plans, and the bookings being
  // reminded with each one's reminder number. Read on the phone; plans are set up and switched on on the web.
  {
    searchHint: "Search reminder plans…",
    key: "setup-reminders", switcher: REMINDER_TABS, webPath: "/crm/setup/reminders", about: "Who is reminded about what, and when", icon: BellRing, label: "Reminder Setup", group: "Setup",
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
    // The web's plan filter and its four figures (Active Plans, Delivered Today, Delivery Rate, Reminding · Paused).
    views: [
      { key: "all", label: "All statuses", test: () => true },
      { key: "on", label: "Active (On)", test: (r) => !!r.IsActive },
      { key: "off", label: "Switched Off", test: (r) => !r.IsActive },
      { key: "preview", label: "Needs preview", test: (r) => !r.IsActive && !!r.NeedsPreview },
    ],
    band: { paths: [`/api/crm/reminders/daily?days=${REMINDER_DAYS}`, "/api/crm/reminders/pauses"], figures: ([daily, pauses], rows) => {
      const d = list(daily?.rows), today = String(daily?.today ?? "").slice(0, 10);
      const sent = sum(d, (x) => x.Sent), notSent = sum(d, (x) => x.NotSent), failed = sum(d, (x) => x.Failed), tries = sent + notSent + failed;
      const todaySent = sum(d.filter((x) => String(x.Day).slice(0, 10) === today), (x) => x.Sent);
      const problems = sum(rows, (r) => r.OpenProblems);
      return [
        { label: "Active Plans", value: `${rows.filter((r) => r.IsActive).length} / ${rows.length}`, note: `${rows.filter((r) => !r.IsActive && r.NeedsPreview).length} need preview` },
        { label: "Delivered Today", value: String(todaySent) },
        { label: `Delivery Rate (${REMINDER_DAYS}d)`, value: tries > 0 ? `${((sent / tries) * 100).toFixed(1)}%` : "—", note: `${sent} sent · ${notSent + failed} not sent`, alert: failed > 0 },
        { label: "Reminding · Paused", value: `${sum(rows, (r) => r.LiveBookings)} · ${list(pauses?.rows).filter((x) => x.IsLive).length}`,
          note: problems ? `${problems} open ${problems === 1 ? "problem" : "problems"}` : undefined, alert: problems > 0 },
      ];
    } },
    cardAction: [
      { label: "Edit on web", outline: true, pages: ["crm-reminder-setup"], right: "edit", web: () => "/crm/setup/reminders" },
      { label: "Turn On", pages: ["crm-reminder-setup"], right: "edit", when: (r) => !r.IsActive, dialog: (r) => ({
        title: `Turn on "${r.Name}"?`, info: r.NeedsPreview ? "Its preview is checked first, then it starts sending." : undefined,
        cancel: "Cancel", confirm: "Turn On", busy: "Turning on…", path: "/api/crm/reminders/check", method: "POST", send: { ruleId: r.Id, authorize: true },
        after: { path: `/api/crm/reminders/rules/${r.Id}/active`, method: "PATCH", body: { IsActive: true } }, done: () => "Reminder plan turned on" }) },
      { label: "Send Due Now", pages: ["crm-reminder-setup"], right: "edit", outline: true, when: (r) => !!r.IsActive, dialog: (r) => ({
        title: `Send due reminders for "${r.Name}" now?`, cancel: "Cancel", confirm: "Send Due Now", busy: "Running…",
        path: "/api/crm/reminders/run", method: "POST", send: { ruleId: r.Id }, done: reminderRunMessage }) },
      { label: "Switch Off", pages: ["crm-reminder-setup"], right: "edit", outline: true, danger: true, when: (r) => !!r.IsActive,
        call: (r) => ({ path: `/api/crm/reminders/rules/${r.Id}/active`, method: "PATCH", body: { IsActive: false }, done: () => "Reminder switched off" }) },
    ],
  },
  {
    searchHint: "Booking, customer, project, unit…",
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
    cardAction: [
      { label: "Send", pages: ["crm-reminder-setup"], right: "edit", to: (r) => ({ screen: "CrmReminderSend", params: { bookingId: Number(r.BookingId), ruleId: Number(r.RuleId) || undefined } }) },
      { label: "Pause", pages: ["crm-reminder-setup"], right: "edit", outline: true, dialog: (r) => ({
        title: `Pause reminders · ${r.BookingNo}`, note: joinDot(r.ApplicantName, r.ProjectName, r.UnitNo),
        notes: { label: "Reason", placeholder: "Why the reminders are on hold", key: "Reason", required: true },
        date: { label: "Pause until", key: "PausedUntil" }, info: "Leave the date blank to pause until resumed manually.",
        cancel: "Cancel", confirm: "Pause", busy: "Pausing…", path: "/api/crm/reminders/pauses", method: "POST",
        send: { BookingId: Number(r.BookingId), RuleId: null }, done: () => "Reminders paused" }) },
    ],
  },
  {
    searchHint: "Booking, customer, reminder, message…",
    key: "setup-reminders-log", webPath: "/crm/setup/reminders", about: "Every reminder sent and how it went", icon: BellRing, label: "Sent History", group: "Setup",
    pages: ["crm-reminder-setup"], path: "/api/crm/reminders/log?page=1&pageSize=200",
    rows: (b) => list(b?.rows), id: (r) => String(r.Id), title: (r) => r.BookingNo || r.UserName || "—",
    sub: (r) => joinDot(r.ApplicantName, r.RuleName, r.Occurrence != null && `Reminder ${r.Occurrence}`),
    status: (r) => r.Status,
    lines: (r) => [joinDot(REMINDER_CHANNEL[r.Channel] || r.Channel, r.Audience, r.UserName || (String(r.Recipient).startsWith("booking:") ? "The customer" : r.Recipient)), r.Title, r.Status !== "Sent" && r.Detail, r.SentAt && fmtDate(r.SentAt)],
    views: [
      { key: "all", label: "Any status", test: () => true },
      { key: "sent", label: "Sent", test: (r) => r.Status === "Sent" },
      { key: "problems", label: "Problems", test: (r) => r.Status !== "Sent" && !r.ClearedAt },
    ],
    cardAction: { label: "Send Again", pages: ["crm-reminder-setup"], right: "edit", outline: true, when: (r) => r.Status !== "Sent",
      call: (r) => ({ path: `/api/crm/reminders/log/${r.Id}/resend`, method: "POST", done: (d) => (d?.status === "Sent" ? "Reminder sent again" : d?.detail || "The reminder still couldn't be sent.") }) },
    dateOf: (r) => r.SentAt, searchIn: (r) => [r.BookingNo, r.ApplicantName, r.RuleName, r.Title, r.Recipient], empty: "No reminders sent yet.",
  },
  {
    searchHint: "Reminder, channel…",
    key: "setup-reminders-daily", webPath: "/crm/setup/reminders", about: "Day-by-day delivery breakdown", icon: BellRing, label: "Daily Summary", group: "Setup",
    pages: ["crm-reminder-setup"], path: `/api/crm/reminders/daily?days=${REMINDER_DAYS}`,
    rows: (b) => list(b?.rows), id: (r) => `${r.Day}-${r.RuleId ?? r.RuleName}-${r.Channel}`, title: (r) => fmtDate(r.Day),
    sub: (r) => joinDot(r.RuleName, REMINDER_CHANNEL[r.Channel] || r.Channel),
    status: (r) => (Number(r.Failed) > 0 ? "Failed" : Number(r.NotSent) > 0 ? "Not Sent" : null),
    lines: (r) => [joinDot(`${Number(r.Sent) || 0} sent`, `${Number(r.NotSent) || 0} not sent`, `${Number(r.Failed) || 0} failed`, plural(Number(r.Bookings) || 0, "booking"))],
    dateOf: (r) => r.Day, searchIn: (r) => [r.RuleName, r.Channel], empty: "Nothing sent in this period.",
  },
  {
    searchHint: "Booking, customer, reason…",
    key: "setup-reminders-paused", webPath: "/crm/setup/reminders", about: "Bookings whose automatic reminders are temporarily on hold.", icon: BellRing, label: "Paused", group: "Setup",
    pages: ["crm-reminder-setup"], path: "/api/crm/reminders/pauses",
    rows: (b) => list(b?.rows), id: (r) => String(r.Id), title: (r) => r.BookingNo, sub: (r) => joinDot(r.ApplicantName, r.RuleName || "All reminders"),
    status: (r) => (r.IsLive ? "Paused" : "Ended"),
    lines: (r) => [r.Reason, joinDot(r.PausedUntil ? `Until ${fmtDate(r.PausedUntil)}` : "Until resumed", r.PausedAt && `Paused ${fmtDate(r.PausedAt)}`, r.PausedByName && `by ${r.PausedByName}`), r.EndedAt && `Ended ${fmtDate(r.EndedAt)}`],
    views: [{ key: "live", label: "Paused", test: (r) => !!r.IsLive }, { key: "all", label: "Show history", test: () => true }],
    cardAction: { label: "Resume", pages: ["crm-reminder-setup"], right: "edit", when: (r) => !!r.IsLive,
      call: (r) => ({ path: `/api/crm/reminders/pauses/${r.Id}/end`, method: "PUT", done: () => "Reminders resumed" }) },
    open: (r) => ({ to: "payment-plan", bookingId: Number(r.BookingId), title: String(r.BookingNo) }),
    dateOf: (r) => r.PausedAt, searchIn: (r) => [r.BookingNo, r.ApplicantName, r.RuleName, r.Reason], empty: "No paused bookings.",
  },
  {
    searchHint: "Search extra charge name…",
    key: "setup-extra-charges", about: "Extra charges added to bookings", icon: PlusCircle, label: "Extra Charge Master", group: "Setup",
    pages: ["followup-extra-charge-master"], path: "/api/extra-charge-master",
    // The web's Extra Charge Master (src/pages/admin/masters/ExtraChargeMaster.tsx): its figures, tabs, form and usage.
    rows: list, id: (r) => String(r.Id), title: (r) => r.ChargeName,
    sub: (r) => joinDot(`Default GST ${r.GstRate != null ? Number(r.GstRate) : 18}%`, plural(Number(r.ActiveUseCount ?? r.UseCount) || 0, "booking")),
    status: (r) => (r.IsActive ? "Active" : "Inactive"),
    amount: (r) => (r.DefaultAmount != null ? { label: "Suggested Amount", value: money(r.DefaultAmount) } : null),
    lines: (r) => [Number(r.TotalBilledAmount) > 0 && `Total billed ${money(r.TotalBilledAmount)}`],
    views: [
      { key: "all", label: "All Charges", test: () => true },
      { key: "active", label: "Active", test: (r) => !!r.IsActive },
      { key: "in_use", label: "Used on Bookings", test: (r) => Number(r.UseCount) > 0 },
      { key: "inactive", label: "Inactive", test: (r) => !r.IsActive },
    ],
    band: { figures: (_b, rows) => {
      const active = rows.filter((r) => r.IsActive).length;
      return [
        { label: "Charge Types", value: String(rows.length), note: `${active} active · ${rows.length - active} inactive` },
        { label: "Active Charges", value: String(active), note: "Available on bookings" },
        { label: "Billed on Bookings", value: money(sum(rows, (r) => r.TotalBilledAmount)),
          note: `${sum(rows, (r) => Number(r.ActiveUseCount ?? r.UseCount) || 0)} booking charges (${rows.filter((r) => Number(r.UseCount) > 0).length} types)` },
        { label: "Inactive", value: String(rows.length - active), note: "Kept on past bookings" },
      ];
    } },
    searchIn: (r) => [r.ChargeName], amountOf: (r) => Number(r.DefaultAmount), projectOf: () => null, empty: "No extra charges.",
    editForm: { pages: ["followup-extra-charge-master"], path: "/api/extra-charge-master", noun: "extra charge",
      check: (v) => (!String(v.ChargeName ?? "").trim() ? "Charge name is required" : null),
      saved: (_d, isNew) => (isNew ? "Extra charge created" : "Extra charge updated"),
      live: (v) => { const a = Number(v.DefaultAmount) || 0; const g = v.GstRate === "" || v.GstRate == null ? 18 : Number(v.GstRate) || 0;
        return `Suggested Total (incl. GST): ${money(a + (a * g) / 100)}`; },
      related: { title: "Bookings using this charge", path: (r) => `/api/extra-charge-master/${r.Id}/usage`, empty: "Not used on any booking yet.",
        rows: (b) => list(b).map((u) => ({ title: joinDot(u.BookingNo || u.ApplicationNo, u.ApplicantName), sub: joinDot(u.ProjectName, u.UnitNo, u.Description, u.GstRate != null && `GST ${Number(u.GstRate)}%`), right: money(u.TotalAmount ?? u.Amount) })) },
      del: { ask: (r) => `Delete "${r.ChargeName}"? This cannot be undone.`, done: "Extra charge deleted",
        locked: (r) => (Number(r.UseCount) > 0 ? `Used on ${r.UseCount} booking charge(s) — deactivate it instead.` : null) },
      fields: [
      { key: "ChargeName", label: "Charge Name *", kind: "text", hint: "e.g. Club Membership Fee" },
      { key: "DefaultAmount", label: "Suggested Amount (₹) — editable on each booking", kind: "number", hint: "Optional" },
      { key: "GstRate", label: "Default GST (%) — fallback rate (0–100%)", kind: "number", start: "18" },
      { key: "IsActive", label: "Active (offered when adding extra charges to bookings)", kind: "switch", onOff: ["Active", "Inactive"] },
    ] },
  },
  {
    key: "setup-parking-rates", switcher: [{ key: "setup-parking-rates", label: "Rates" }, { key: "setup-parking-slots", label: "Slots" }], about: "Parking charge per type and block", icon: Car, label: "Parking Master", group: "Setup",
    pages: ["followup-parking-master"], path: "/api/parking-master",
    // The web's Parking Master (src/pages/admin/masters/ParkingMaster.tsx): its figures, rate tabs and rate card.
    rows: list, id: (r) => String(r.Id), title: (r) => r.ParkingType, sub: (r) => joinDot(r.ProjectName, parkingScope(r)),
    status: (r) => (r.IsActive ? "Active" : "Inactive"),
    amount: (r) => ({ label: "Total (Incl. GST)", value: money(parkingTotal(r.Charge, r.GstRate)) }),
    lines: (r) => [joinDot(`Base ${money(r.Charge)}`, `GST ${r.GstRate != null ? Number(r.GstRate) : 18}%`),
      joinDot(plural(Number(r.ActiveSlotCount) || 0, "slot"), `${Number(r.ActiveAllotmentCount) || 0} allotments`)],
    views: [
      { key: "all", label: "All Rates", test: () => true },
      { key: "active", label: "Active", test: (r) => !!r.IsActive },
      { key: "inactive", label: "Inactive", test: (r) => !r.IsActive },
      { key: "block_override", label: "Block Overrides", test: (r) => r.BlockId != null },
      { key: "project_wide", label: "Project-Wide", test: (r) => r.BlockId == null },
      { key: "allotted", label: "Allotted", test: (r) => !!r.InUse },
    ],
    band: PARKING_BAND,
    listAction: { label: "Overview", pages: ["followup-parking-master"], right: "view", screen: "CrmParkingMatrix" },
    open: (r) => ({ to: "parking-rate", rate: r }),
    searchIn: (r) => [r.ParkingType, r.ProjectName, r.BlockName], amountOf: (r) => Number(r.Charge), empty: "No parking rates.",
    editForm: {
      pages: ["followup-parking-master"], path: "/api/parking-master", noun: "parking rate",
      extra: (r) => ({ ProjectId: r.ProjectId, BlockId: r.BlockId ?? null }),
      saved: (d) => d?.message || "Saved",
      check: (v) => {
        const charge = String(v.Charge ?? "").trim(), gst = String(v.GstRate ?? "").trim();
        if ("ProjectId" in v && !v.ProjectId) return "Please select a project";
        if (!v.ParkingType) return "Please select a parking type";
        if (!charge || !(Number(charge) >= 0)) return "Enter a valid non-negative base charge";
        return gst && !(Number(gst) >= 0 && Number(gst) <= 100) ? "GST rate must be between 0 and 100" : null;
      },
      del: { label: "Deactivate", ask: (r) => `Deactivate "${r.ParkingType}" parking rate (${money(parkingTotal(r.Charge, r.GstRate))}) for ${r.ProjectName} (${parkingScope(r)})?`,
        done: "Parking rate deactivated", locked: (r) => (r.InUse ? "This parking rate has been allotted to bookings and cannot be deleted. Deactivate it instead." : null) },
      fields: [
        PROJECT_CHOICE, blockChoice("Block Scope", "All Blocks (Project-Wide)"),
        PARKING_TYPE_CHOICE,
        { key: "Charge", label: "Base Charge (₹)", kind: "number", hint: "e.g. 250000" },
        { key: "GstRate", label: "GST Rate (%)", kind: "number", hint: "18", start: "18" },
        { key: "IsActive", label: "Active", kind: "switch" },
      ],
    },
  },
  {
    key: "setup-parking-slots", about: "Every parking slot and who holds it", icon: Hash, label: "Parking Slot Master", group: "Setup",
    pages: ["followup-parking-slot-master", "followup-parking-master"], path: "/api/parking-slot-master",
    rows: list, id: (r) => String(r.Id), title: (r) => `Slot ${r.SlotNo}`, sub: (r) => joinDot(r.ParkingType, r.ProjectName, r.BlockName || "No block"),
    status: (r) => parkingSlotStatus(r),
    amount: (r) => ({ label: "Price", value: r.ApplicableRateId != null && r.ApplicableCharge != null ? money(parkingTotal(r.ApplicableCharge, r.ApplicableGstRate)) : "Not set" }),
    lines: (r) => [parkingSlotLock(r), r.LockApplicantName, !r.BlockId && "No block"],
    views: [
      { key: "all", label: "All Slots", test: () => true },
      { key: "available", label: "Available", test: (r) => parkingSlotStatus(r) === "Available" },
      { key: "locked", label: "Booked / Held", test: (r) => !!parkingSlotLock(r) },
      { key: "blocked", label: "Blocked", test: (r) => parkingSlotStatus(r) === "Blocked" },
      { key: "no_block", label: "No Block", test: (r) => !r.BlockId },
    ],
    band: PARKING_BAND,
    open: (r) => ({ to: "parking-slot", slot: r }),
    searchIn: (r) => [r.SlotNo, r.ParkingType, r.ProjectName, r.BlockName, r.LockBookingNo], empty: "No parking slots.",
    editForm: {
      // The web's slot edit (autoSetup/ParkingSetup.tsx): number and type, with the slot's project, block and status;
      // slots are generated by Auto Project Setup's parking template (no New here).
      pages: ["followup-parking-slot-master", "followup-parking-master", "crm-auto-project-setup"], path: "/api/parking-slot-master", noun: "parking slot", noAdd: true,
      extra: (r) => ({ ProjectId: r.ProjectId, BlockId: r.BlockId, IsActive: r.IsActive !== false }),
      saved: (d) => d?.message || "Parking slot updated",
      del: { ask: (r) => `Permanently delete parking slot "${r.SlotNo}" in ${r.ProjectName}?`, done: "Parking slot deleted",
        locked: (r) => (parkingSlotLock(r) ? `Slot ${r.SlotNo} is ${parkingSlotLock(r)} and cannot be deleted.` : null) },
      fields: [
        { key: "SlotNo", label: "Slot no.", kind: "text" },
        { ...PARKING_TYPE_CHOICE, label: "Parking type" },
      ],
    },
  },
];

// ── Export to Excel ─────────────────────────────────────────────────────────────────────────────────────────────
// Each web page's export columns (its grid's csv, the columns a viewer sees by default), copied: the app can't load web
// code. Keep in step with the web page named on each.
const personName = (v: unknown) => String(v || "").toLowerCase().replace(/(^|[\s.&-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
const dayOf = (v: unknown) => (v ? String(v).slice(0, 10) : "");
const shortDate = (v: unknown) => (v ? new Date(String(v)).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—");
const istDateTime = (v: unknown) => (v ? new Date(String(v)).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) : "—");
const pctText = (v: unknown) => `${Math.round(Number(v) || 0)}%`;
const unitPair = (r: Row) => [r.ProjectName, r.UnitNo].filter(Boolean).join(" / ");
const asLower = (v: unknown) => String(v || "").toLowerCase();
const fileOf = (base: string) => (view: string) => `${base}-${asLower(view)}`;
const WELCOME_FINANCING = (ft: unknown) => (ft === "SelfFunded" ? "Self-funded" : ft === "LoanFinanced" ? "Home loan" : "Not set");
const welcomeBoardCols = (tab: string): CsvColumn<Row>[] => {
  const lastCall: CsvColumn<Row> = ["Last call", (r) => (r.LastOutcome ? `${OUTCOME_LABEL[r.LastOutcome] || r.LastOutcome}${r.LastCallDate ? ` (${fmtDate(r.LastCallDate)})` : ""}` : "Never called")];
  const followUp: CsvColumn<Row> = ["Follow-up due", (r) => dayOf(r.NextCallDate)];
  const checklist: CsvColumn<Row> = ["Checklist", (r) => `${r.CheckedCount}/${r.ChecklistTotal}${r.OpenRecheckCount ? ` (${r.OpenRecheckCount} flagged)` : ""}`];
  const financing: CsvColumn<Row> = ["Financing & plan", (r) => [WELCOME_FINANCING(r.FinancingType), r.BankPrefNames, r.PaymentPlanConfirmed === false ? "Plan disputed" : r.PaymentPlanConfirmed === true ? "Plan confirmed" : ""].filter(Boolean).join(" · ")];
  const owner: CsvColumn<Row> = ["Owner", (r) => r.AssignedToName || "Unassigned"];
  const flags: CsvColumn<Row> = ["Open flags", (r) => `${r.OpenRecheckCount} open${r.FlaggedReason ? ` — ${r.FlaggedReason}` : ""}`];
  const flaggedSince: CsvColumn<Row> = ["Flagged since", (r) => dayOf(r.OldestFlaggedAt)];
  const verified: CsvColumn<Row> = ["Verified", (r) => dayOf(r.SubmittedAt)];
  const agreement: CsvColumn<Row> = ["Agreement", (r) => (r.AgreementNo ? `${r.AgreementNo} (${r.AgreementStatus || ""})` : "")];
  return [
    ["Customer", (r) => personName(r.ApplicantName)], ["Booking", (r) => r.BookingNo], ["Property", (r) => [r.ProjectName, r.UnitNo, r.BlockName].filter(Boolean).join(" / ")],
    ...(tab === "queue" ? [lastCall, followUp, owner, checklist, financing] : tab === "checklist" ? [checklist, financing, owner, lastCall]
      : tab === "recheck" ? [flags, flaggedSince, owner, checklist, lastCall] : [financing, verified, agreement, owner, lastCall]),
    ["Last caller", (r) => r.LastCalledByName || ""], ["Attempts", (r) => r.AttemptCount ?? 0], ["Booking value", (r) => r.GrandTotal ?? r.TotalValue ?? ""],
    ["Discussed agr. date", (r) => dayOf(r.PreferredAgreementDate)], ["Mobile", (r) => r.Mobile || ""], ["Email", (r) => r.Email || ""],
  ];
};
const REFUND_STATUS: Record<string, string> = { Draft: "Not sent yet", Pending: "Awaiting CRM approval", Approved: "Voucher not raised", FinancePending: "Voucher not raised", FinanceApproved: "With Finance" };
const REFUND_SOURCE: Record<string, string> = { CancellationHeldCredit: "Cancelled booking", OverpaymentOnAccount: "Overpayment", Manual: "Manual" };
const NOC_STATUS_TEXT: Record<string, string> = { Pending: "Awaiting approval", Approved: "To be issued", Issued: "Issued", Rejected: "Rejected" };
const EXPORTS: Record<string, CrmRegister["exportCsv"]> = {
  // CrmAgreement.tsx COLS
  agreements: { file: fileOf("agreements"), cols: () => [
    ["Customer", (r) => personName(r.ApplicantName)], ["Unit and legal executive", unitPair],
    ["Progress", (r) => (r.Status === "Registered" ? "Registered" : r.Status === "Cancelled" ? "Cancelled" : agreementStep(r))],
    ["Needs action", (r) => agreementAlerts(r).split(" · ").filter(Boolean).join("; ")], ["Days at step", (r) => agreementDaysAtStep(r)],
    ["Value", (r) => r.GrandTotal], ["Stage", (r) => r.Status], ["Signing date", (r) => fmtDate(r.AgreementDate)], ["AFS Reg. No.", (r) => r.AfsRegistrationNo || ""],
    ["Mandatory papers", (r) => `${Number(r.MandatoryUploadedCount) || 0}/${Number(r.MandatoryDocCount) || 0}`], ["Senior approval", (r) => r.SeniorApprovalStatus],
    ["Customer approval", (r) => r.CustomerApprovalStatus], ["Sent to customer", (r) => fmtDate(r.SentToCustomerAt)], ["Registration no.", (r) => r.AfsRegistrationNo],
    ["Registered on", (r) => fmtDate(r.AfsRegistrationDate)],
  ] },
  // CrmApplication.tsx COLS (the columns shown by default)
  applications: { file: () => "applications", cols: () => [
    ["Application", (r) => r.ApplicationNo], ["Applicant", (r) => r.ApplicantName],
    ["Property", (r) => { const p = applicationProperty(r); return [p.project, p.unit].filter(Boolean).join(" / "); }],
    ["Booking", (r) => r.BookingNo || ""], ["Value", (r) => applicationValue(r) || ""], ["Assigned to", (r) => r.AssigneeName || ""], ["Status", (r) => r.Status],
  ] },
  // CrmBooking.tsx COLS (the columns shown by default)
  bookings: { file: () => "bookings", cols: () => [
    ["Booking", (r) => r.BookingNo], ["Booking date", (r) => dayOf(r.BookingDate)], ["Customer", (r) => r.ApplicantName],
    ["Property", (r) => [r.ProjectName, r.UnitNo, r.BlockName, r.FloorName].filter(Boolean).join(" / ")], ["Value / received", (r) => bookingMoney(r).grand],
    ["Status", (r) => [String(r.Status || "").replace(/([a-z])([A-Z])/g, "$1 $2"), bookingStageNote(r)].filter(Boolean).join(" · ")],
  ] },
  // CrmBookingAmendments.tsx COLS
  "booking-amendments": { file: () => "booking-amendments", cols: () => [
    ["Booking", (r) => `${r.BookingNo} — ${r.ApplicantName}${r.UnitNo ? ` (${r.UnitNo})` : ""}`],
    ["Change", (r) => { const sm = amendProposed(r).slice(0, 3).map(([l, v]) => `${l}: ${v}`).join(" · "); return `${amendChange(r)}${sm ? ` — ${sm}` : ""}${r.Reason ? ` (Reason: ${r.Reason})` : ""}`; }],
    ["Requested", (r) => `${r.RequestedByName || ""} ${istDateTime(r.RequestedAt)}`.trim()], ["Status", (r) => r.Status],
  ] },
  // CrmCancellations.tsx COLS
  cancellations: { file: fileOf("cancellations"), cols: () => [
    ["Customer", (r) => r.ApplicantName], ["Project · unit", (r) => [r.ProjectName, r.UnitNo].filter(Boolean).join(" · ")],
    ["Progress", (r) => cancellationStatus(r.Status)], ["Status", (r) => cancellationStatus(r.Status)], ["Paid till date", (r) => r.AmountPaidTillDate],
    ["Charge if refunded", (r) => cancelMoney(r).charge], ["Refund if taken", (r) => cancelMoney(r).net], ["Requested", (r) => shortDate(r.RequestedDate)],
  ] },
  // CrmConstructionUpdates.tsx projectCols / noteCols
  "construction-updates": { file: (v) => `construction-progress-${v === "late" ? "late" : "projects"}`, cols: () => [
    ["Project", (r) => r.projectName], ["Stage progression", (r) => pctText(r.pct)], ["Tasks", (r) => `${r.done ?? 0} of ${r.steps ?? 0}`],
    ["Active work", (r) => (r.now?.length ? r.now.map((w: Row) => `${w.name} ${Math.round(Number(w.pct) || 0)}%`).join(", ") : r.allDone ? "All complete" : "—")],
    ["Next stage", (r) => (r.allDone ? "Finished" : r.next || "—")], ["Schedule", (r) => (Number(r.late || 0) > 0 ? `${r.late} behind` : r.allDone ? "Complete" : "On track")],
  ] },
  "buyer-updates": { file: () => "buyer-construction-updates", cols: () => [
    ["Date", (r) => fmtDate(r.UpdateDate)], ["Project", (r) => r.ProjectName || "—"], ["Completion", (r) => (r.PercentComplete != null ? pctText(r.PercentComplete) : "—")],
    ["Stage", (r) => r.Stage || "—"], ["Summary for buyers", (r) => r.Summary], ["Posted by", (r) => r.CreatedByName || "—"],
  ] },
  // CrmCustomer360.tsx GRID_COLS (the columns shown by default)
  "customer-360": { file: (v) => `customers-${v}`, cols: () => [
    ["Customer", (r) => r.CustomerName], ["Customer no.", (r) => r.CustomerNo], ["Mobile", (r) => r.Mobile], ["City", (r) => [r.City, r.State].filter(Boolean).join(", ")],
    ["Units", (r) => list(r.Units).map((u) => [u.ProjectName, u.UnitNo].filter(Boolean).join(" · ") || "—").join("; ")],
    ["Applications", (r) => r.ApplicationCount], ["Live bookings", (r) => r.ActiveBookingCount], ["Received", (r) => r.TotalPaid], ["Outstanding", (r) => r.TotalOutstanding],
  ] },
  // CrmDemands.tsx cols
  demands: { file: (v) => `demands-${v === ALL ? "all" : v}`, cols: () => [
    ["Customer", (r) => r.ApplicantName], ["Milestone", (r) => r.MilestoneName], ["Due date", (r) => (r.DueDate ? fmtDate(r.DueDate) : "")], ["Amount", (r) => r.AmountDue],
    ["Balance", (r) => r.Missing], ["Status", (r) => demandState(r)], ["Booking", (r) => r.BookingNo], ["Project", (r) => r.ProjectName], ["Unit", (r) => r.UnitNo],
    ["Mobile", (r) => r.Mobile], ["Owner", (r) => r.AssignedToName], ["Share of value", (r) => r.Percent], ["Adjusted", (r) => r.AmountPaid], ["Demand no", (r) => r.DemandNo],
    ["Receipt", (r) => r.ReceiptNos], ["Invoice", (r) => r.InvoiceNo], ["Notes", (r) => r.DemandNotes],
  ] },
  // CrmInvoices.tsx bookingCols / allInvoiceCols
  invoices: { file: (v) => `invoicing-${v === ALL ? "everything" : v}`, cols: () => [
    ["Customer", (r) => r.ApplicantName], ["Billing progress", (r) => r.PlanInvoiced], ["Milestones", (r) => `${r.MilestoneInvoiced} of ${r.MilestoneTotal}`],
    ["Due for invoicing", (r) => r.ReadyAmount], ["Advance received", (r) => r.ReceivedNotInvoiced], ["Credit notes", (r) => r.Credited], ["Net invoiced", (r) => r.NetInvoiced],
    ["Owner", (r) => r.AssignedToName], ["Booking", (r) => r.BookingNo], ["Unit", (r) => r.UnitNo], ["Project", (r) => r.ProjectName], ["Payment plan", (r) => r.PlanDue],
    ["Not invoiced", (r) => r.NotInvoiced], ["Additional charges", (r) => r.OtherInvoiced], ["Last invoice", (r) => r.LastInvoiceDate], ["Mobile", (r) => r.Mobile],
  ] },
  "invoice-register": { file: (v) => (v === "Issued" ? "invoices-invoices" : v === "Void" ? "invoices-void" : `invoicing-${v === ALL ? "everything" : v}`), cols: () => [
    ["Invoice", (r) => r.InvoiceNo], ["Date", (r) => r.InvoiceDate], ["Customer", (r) => r.ApplicantName], ["Booking", (r) => r.BookingNo], ["Unit", (r) => r.UnitNo],
    ["Type", (r) => r.InvoiceType], ["Taxable value", (r) => r.TaxableValue], ["GST", (r) => r.GstAmount], ["Amount", (r) => r.Amount], ["Credit note", (r) => r.CreditedAmount],
    ["Demand", (r) => r.DemandNos], ["Receipt", (r) => r.ReceiptNos], ["Status", (r) => r.Status], ["Generated by", (r) => r.CreatedByName], ["Project", (r) => r.ProjectName],
    ["Mobile", (r) => r.Mobile], ["Void reason", (r) => r.VoidReason],
  ] },
  // CrmCustomers.tsx COLS
  customers: { file: () => "crm-customers", cols: () => [
    ["Customer", (r) => `${r.CustomerName || ""} (${r.CustomerNo || ""})`], ["Contact", (r) => [r.Mobile, r.Email].filter(Boolean).join(" / ")],
    ["KYC", (r) => r.PanNo || "Missing PAN"],
    ["City / State", (r) => [r.PermanentCity || r.CurrentCity, r.PermanentState || r.CurrentState, r.PermanentPincode || r.CurrentPincode].filter(Boolean).join(", ")],
    ["Projects", (r) => String(r.ProjectNames || "").split("|").filter(Boolean).join(", ")], ["Billing Mode", (r) => (r.InvoiceMode === "Invoice" ? "Invoice (GST)" : "Non-invoice")],
    ["Applications", (r) => Number(r.ApplicationCount || 0)], ["Registered", (r) => dayOf(r.CreatedAt)],
  ] },
  // CrmLegalMilestones.tsx COLS (the columns shown by default)
  "legal-milestones": { file: () => "legal-journeys", cols: () => [
    ["Customer", (r) => personName(r.ApplicantName)], ["Project & Track Rule", unitPair],
    ["Legal Phases (7)", (r) => legalJourney(r).caption], ["Actionable Now", (r) => legalJourney(r).now.join("; ")],
  ] },
  // CrmMoneyReceipts.tsx cols
  "money-receipts": { file: (v) => `money-receipts-${v}`, cols: () => [
    ["Customer", (r) => r.ApplicantName], ["Receipt", (r) => r.ReceiptNo], ["Mode · Ref. no.", (r) => r.PaymentMode], ["Amount", (r) => r.Amount], ["Status", (r) => receiptState(r)],
    ["Booking", (r) => r.BookingNo], ["Unit", (r) => r.UnitNo], ["Project", (r) => r.ProjectName], ["Mobile", (r) => r.Mobile], ["Taxable value", (r) => r.BaseAmount],
    ["GST", (r) => r.GSTAmount], ["Cheque date", (r) => r.ChequeDate], ["Finance doc", (r) => r.RPDocNo],
  ] },
  // CrmMutation.tsx COLS
  mutation: { file: fileOf("property-mutations"), cols: () => [
    ["Customer", (r) => personName(r.ApplicantName)], ["Project and unit", unitPair], ["Progress", (r) => ({ ...MUTATION_STATUS, Approved: "Approved" } as Record<string, string>)[r.Status] || r.Status],
    ["Next step", (r) => mutationNext(r)], ["Days", (r) => mutationDays(r)], ["Fee", (r) => r.MutationFee], ["Applied on", (r) => fmtDate(r.ApplicationDate)],
    ["Old khata", (r) => r.OldKhataNo], ["New khata", (r) => r.NewKhataNo], ["Authority's mutation no.", (r) => r.ApprovedNo], ["Approved on", (r) => fmtDate(r.ApprovedDate)],
    ["Sale deed", (r) => r.DeedNo], ["Documents verified", (r) => `${r.DocsVerified ?? 0}/${r.DocsRequired ?? 0}`],
  ] },
  // CrmNoc.tsx COLS
  noc: { file: fileOf("nocs"), cols: () => [
    ["Customer", (r) => personName(r.ApplicantName)], ["Project, unit and issuer", unitPair], ["Progress", (r) => NOC_STATUS_TEXT[r.Status] || r.Status],
    ["Next step", (r) => nocNext(r)], ["Days", (r) => nocDays(r)], ["Loan amount", (r) => (r.NocType === "Bank" ? r.LoanAmount : "")], ["NOC no.", (r) => r.NocNo],
    ["Booking", (r) => r.BookingNo], ["Issued by", (r) => nocType(r)], ["Lender", (r) => (r.NocType === "Bank" ? r.BankName : "")], ["Loan account", (r) => r.LoanAccountNo],
    ["Requested on", (r) => fmtDate(r.NocDate)], ["Approved on", (r) => fmtDate(r.ApprovalDate)], ["Issued on", (r) => fmtDate(r.IssuedDate)], ["Agreement", (r) => r.AgreementNo],
    ["Reason", (r) => r.Reason], ["Notes", (r) => r.Notes],
  ] },
  // CrmOcCc.tsx projectExportCols
  "oc-cc": { file: () => "certificates-by-project", cols: (b) => [
    ["Project", (r) => r.ProjectName], ["Blocks certified", (r) => `${r.CoveredBlocks} of ${r.ActiveBlocks}`], ["Applications filed", (r) => list(b?.applications ?? (Array.isArray(b) ? b[0] : null)).filter((c) => c.ProjectId === r.ProjectId).length || occcApps(r, b).length],
    ["Bookings on hold", (r) => r.WaitingBookings], ["Booking value on hold", (r) => sum(r._held, (x) => x.RequiredAmount)], ["Collected", (r) => sum(r._held, (x) => x.Collected)],
    ["Balance due", (r) => sum(r._held, (x) => x.Balance)],
  ] },
  // payments/parts.tsx LEDGER_COLS (every column: the web exports them all)
  "payment-milestones": { file: (v) => `payment-milestones-${v === ALL ? "everything" : v}`, cols: () => [
    ["Customer", (r) => r.ApplicantName], ["Received", (r) => Number(r.Collected) + Number(r.WithFinance) + Number(r.Recorded)], ["Approved by Finance", (r) => r.Collected],
    ["Not yet approved", (r) => Number(r.WithFinance) + Number(r.Recorded)], ["Balance", (r) => r.ToCollect], ["Overdue", (r) => r.OverdueAmount], ["Owner", (r) => r.AssignedToName],
    ["Booking", (r) => r.BookingNo], ["Unit", (r) => r.UnitNo], ["Project", (r) => r.ProjectName], ["Total due", (r) => r.TotalDue], ["Pending with Finance", (r) => r.WithFinance],
    ["On account", (r) => r.Held], ["Not yet due", (r) => Math.max(0, Math.round((Number(r.ToCollect) - Number(r.OverdueAmount)) * 100) / 100)],
    ...LEDGER_AGES.map(([k, l]): CsvColumn<Row> => [l.replace(" late", ""), (r) => r[`A_${k}`]]),
    ["Oldest (days)", (r) => r.DaysLate], ["Mobile", (r) => r.Mobile],
  ] },
  // CrmPossession.tsx COLS
  possession: { file: (v) => `possession-${v}`, cols: () => [
    ["Customer", (r) => asLower(r.ApplicantName)], ["Project and unit", (r) => [r.ProjectName, r.BlockName, r.UnitNo].filter(Boolean).join(" / ")],
    ["Progress", (r) => POSS_STAGE_LABEL[r.Stage]], ["Next step", (r) => possNextStep(r).text], ["Balance due", (r) => r.Balance],
  ] },
  // CrmRefunds.tsx COLS
  refunds: { file: (v) => `refunds-${v}`, cols: () => [
    ["Customer", (r) => personName(r.CustomerName)], ["Progress", (r) => REFUND_STATUS[r.Status] || r.Status], ["Waiting on", (r) => refundWaitingOn(r)],
    ["Net payout", (r) => r.NetAmount], ["Source of funds", (r) => REFUND_SOURCE[r.SourceType] || r.SourceType], ["RERA due", (r) => r.RefundDueDate],
  ] },
  // CrmSalesDeed.tsx COLS
  "sales-deed": { file: fileOf("sale-deeds"), cols: () => [
    ["Customer", (r) => personName(r.ApplicantName)], ["Unit and legal executive", unitPair],
    ["Progress", (r) => (r.Status === "Registered" ? "Registered" : r.Status === "Cancelled" ? "Cancelled" : stepLine(DEED_STEPS, Number(r.StepIndex ?? 0) < DEED_STEPS.length ? Number(r.StepIndex ?? 0) : -1, "Complete"))],
    ["Needs action", (r) => deedAlerts(r).split(" · ").filter(Boolean).join("; ")], ["Register by", (r) => fmtDate(r.RegistrationDeadline)], ["Deed value", (r) => r.DeedValue],
    ["Status", (r) => r.Status], ["Deed date", (r) => fmtDate(r.DeedDate)], ["Papers uploaded", (r) => `${Number(r.MandatoryUploadedCount) || 0}/${Number(r.MandatoryDocCount) || 0}`],
    ["Stamp duty", (r) => r.StampDuty], ["Stamp duty payment", (r) => r.ListQpStatus], ["Registry", (r) => r.ListRegistryStatus], ["Registration no.", (r) => r.RegistrationNo],
    ["Registered on", (r) => fmtDate(r.RegistrationDate)],
  ] },
  // CrmUnitChanges.tsx COLS
  "unit-changes": { file: () => "unit-changes", cols: () => [
    ["Customer", (r) => `${asLower(r.CustomerName)}${r.RequestNo ? ` (${r.RequestNo})` : ""}`],
    ["From", (r) => [r.SourceBookingNo, r.SourceProjectName, r.SourceUnitName].filter(Boolean).join(" · ")],
    ["To", (r) => [r.TargetBookingNo || "New booking on approval", r.TargetProjectName, r.TargetUnitName].filter(Boolean).join(" · ")],
    ["Status", (r) => ({ Open: "Open", ...UNIT_CHANGE_STATUS } as Record<string, string>)[r.Status] ?? r.Status],
    ["Received", (r) => (r.ClearedAtRequest == null ? "" : Number(r.ClearedAtRequest || 0) + Number(r.AvailableCreditAtRequest || 0))],
    ["New price", (r) => r.TargetEstimateAtRequest ?? ""], ["Raised", (r) => shortDate(r.CreatedAt)],
  ] },
  // CrmWelcomeCall.tsx buildBoardCols (each tab) / buildHistoryCols
  ...Object.fromEntries([["welcome-calls", "queue"], ["welcome-checklist", "checklist"], ["welcome-recheck", "recheck"], ["welcome-verified", "verified"]]
    .map(([k, tab]) => [k, { file: () => `welcome-calls-${tab}`, cols: () => welcomeBoardCols(tab) }])),
  "call-history": { file: () => "welcome-calls-history", cols: () => [
    ["Customer", (r) => personName(r.ApplicantName)], ["Booking & property", (r) => [r.BookingNo, r.ProjectName, r.UnitNo].filter(Boolean).join(" / ")],
    ["Called on", (r) => istDateTime(r.CallDate || r.CreatedAt)], ["Outcome", (r) => OUTCOME_LABEL[r.Outcome] || r.Outcome || ""], ["Called by", (r) => r.CalledByName || ""],
    ["Follow-up", (r) => dayOf(r.NextCallDate)], ["Notes", (r) => r.Notes || ""], ["Duration (s)", (r) => r.DurationSeconds ?? ""], ["Booking owner", (r) => r.AssignedToName || ""],
    ["Discussed agr. date", (r) => dayOf(r.PreferredAgreementDate)], ["Plan dispute reason", (r) => r.PaymentPlanDisputeReason || ""], ["Mobile", (r) => r.Mobile || ""],
  ] },
};
for (const r of CRM_REGISTERS) if (EXPORTS[r.key]) r.exportCsv = EXPORTS[r.key];
// Each web page's words when its list can't load and the server sent none (the page's fetch fallback).
const s = (t: string) => (code: number) => `${t} (${code}).`, plain = (t: string) => () => t;
const LOAD_ERRORS: Record<string, (status: number) => string> = {
  agreements: s("Couldn't load the agreements"), applications: s("Couldn't load the applications"), bookings: s("Couldn't load the bookings"),
  "booking-amendments": plain("Couldn't load booking amendments."), cancellations: s("Couldn't load the cancellations"),
  "construction-updates": plain("Couldn't load construction progress."), "customer-360": s("Couldn't load the customers"), customers: s("Couldn't load the customers"),
  demands: plain("Couldn't load demands."), invoices: plain("Couldn't load the bookings."), "invoice-register": plain("Couldn't load invoices."),
  "legal-milestones": s("Couldn't load the legal journeys"), "money-receipts": s("Couldn't load money receipts"), "oc-cc": s("Couldn't load the projects"),
  "payment-milestones": s("Couldn't load the bookings"), refunds: plain("Couldn't load the refunds."), "sales-deed": s("Couldn't load the sale deeds"),
  "service-tickets": s("Couldn't load the tickets"), "loan-tracking": s("Couldn't load the loans"), leads: s("Couldn't load the leads"),
  "ownership-changes": plain("Couldn't load ownership changes."), resales: plain("Couldn't load resale cases."), "transfer-deeds": plain("Couldn't load transfer deeds."),
  "on-account": s("Couldn't load on-account deposits"), brokerage: plain("Couldn't load the brokerage records."), brokers: plain("Couldn't load brokers."),
  "call-history": plain("Couldn't load call history."), "afs-registry": plain("Couldn't load the registry."), "afs-query-payment": plain("Couldn't load the registration fees."),
  ...Object.fromEntries(["welcome-calls", "welcome-checklist", "welcome-recheck", "welcome-verified"].map((k) => [k, plain("Couldn't load records.")])),
};
for (const r of CRM_REGISTERS) if (LOAD_ERRORS[r.key]) r.loadError = LOAD_ERRORS[r.key];

export const registerByKey = (key: string) => CRM_REGISTERS.find((r) => r.key === key);
/** The web page a list mirrors (its path in the web CRM menu). */
export const webPathOf = (r: CrmRegister) => r.webPath ?? `/crm/${r.key}`;

/** The header drawer's setup items on the CRM tab, in the web Setup menu's order, by section. `web` items are set up on
 * civiliererp.in (a wizard / an account-head form, not a list) and open there. */
export const SETUP_SECTIONS: { title: string; items: ({ register: string; label?: string } | { web: string; label: string; about: string; icon: LucideIcon; pages: string[] } | { nav: string; label: string; about: string; icon: LucideIcon; pages: string[] })[] }[] = [
  // One list in the web Setup menu's order (src/components/layout/setupMenus.ts). The web's other setup pages sit
  // inside these: Milestone Catalog in Payment Plans, Commission Tiers in Broker Master, Bookings Being Reminded in
  // Reminder Setup, Rates and Slots in Parking Master (each a switch on its list); Project Types from Auto Project Setup;
  // Cancellation Policy in Cancellations.
  { title: "CRM Setup", items: [
    { nav: "CrmAutoProjectSetup", label: "Auto Project Setup", about: "Create a project's blocks, units and plots", icon: Wand2, pages: ["crm-auto-project-setup"] },
    { register: "setup-units" }, { register: "setup-plots" }, { register: "setup-blocks" }, { register: "brokers" },
    { register: "setup-payment-plans" }, { register: "setup-gst-rules" }, { register: "setup-reminders" },
    { register: "setup-parking-rates" }, { register: "setup-extra-charges" },
  ] },
];

/** True when the person may open any CRM page (the web's CRM menu keys) — Home and the Menu show the CRM only then. */
export function useHasCrm() {
  const { canAccessPage } = useAuth();
  return canAccessPage("crm-dashboard") || CRM_REGISTERS.some((r) => r.group !== "Setup" && r.pages.some((p) => canAccessPage(p)));
}

/** The list whose switch a list opens from (Call History → Welcome Calls), if any. */
export const switchParent = (key: string) => CRM_REGISTERS.find((r) => r.key !== key && r.switcher?.some((s) => s.key === key));
/** The lists the CRM page shows on their own: not one opened from another's switch. */
export const isListedRegister = (r: CrmRegister) => !switchParent(r.key);

/** The CRM lists the bottom bar's Menu also offers (TopHeader.tsx NavMenuSheet), in this order. */
export const MENU_LISTS = ["customer-360", "service-tickets", "construction-updates"];
