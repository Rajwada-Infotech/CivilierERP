// Approval Setup's catalogue: the workflow and level types, every module that can carry an approval
// workflow and how they group, and the workflow API calls.
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ApprovalLevel {
  id: number;
  label: string;
  userIds: number[];
  /** Role names (Role.RName) whose holders may approve at this step, besides
   *  the people named in userIds. */
  roles?: string[];
  // "any" (default) — the step is done as soon as one assigned person
  // approves. "all" — every assigned person must approve before the step
  // moves on (e.g. Director 1 AND Director 2, not just one of them).
  mode: "any" | "all";
}

export interface ApprovalWorkflow {
  id: number;
  name: string;
  type: "sequential" | "any" | "parallel";
  modules: string[];
  levels: ApprovalLevel[];
  active: boolean;
  description?: string;
  createdAt?: string;
}

// The square on / off key every sheet page uses (Master pages, Broker Master…), in place of the round switch.
export function SquareSwitch({ checked, onChange, disabled, ariaLabel }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; ariaLabel?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-4 w-7 shrink-0 border border-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-foreground/40 disabled:opacity-40 disabled:cursor-not-allowed ${checked ? "bg-foreground" : "bg-card"}`}
    >
      <span className={`absolute top-[2px] h-2.5 w-2.5 transition-all ${checked ? "left-[14px] bg-card" : "left-[2px] bg-foreground"}`} />
    </button>
  );
}

// ─── Constants ────────────────────────────────────────────────────────────────

export const MODULE_OPTIONS = [
  {
    id: "GRN",
    label: "Goods Receipt (GRN)",
    icon: "📦",
    desc: "When goods arrive at site",
  },
  {
    id: "PurchaseOrders",
    label: "Purchase Order",
    icon: "🛒",
    desc: "Before a PO is raised",
  },
  {
    id: "DocAmendment",
    label: "Amendment",
    icon: "✏️",
    desc: "An approved document amended with a reason (PO, invoice, payment, voucher, BOQ, Work Order…) — applied once approved",
  },
  {
    id: "MaterialIssues",
    label: "Material Issue",
    icon: "🚚",
    desc: "When materials leave store",
  },
  {
    id: "MaterialIssueReturn",
    label: "Material Issue Return",
    icon: "↩️",
    desc: "Before returned material is credited back to stock",
  },
  {
    id: "Expenses",
    label: "Invoice",
    icon: "🧾",
    desc: "Before an invoice is booked",
  },
  {
    id: "WorkOrderHeader",
    label: "Work Order",
    icon: "🔧",
    desc: "Before work begins",
  },
  {
    id: "NewPayment",
    label: "Payment",
    icon: "💳",
    desc: "Before payments are made",
  },
  {
    id: "CrmRefundPayment",
    label: "CRM Refund Payment",
    icon: "💸",
    desc: "A CRM refund's payout voucher — single level by default, matching Received Payments' own approval pattern rather than the general Payment workflow above",
  },
  {
    id: "MaterialRequests",
    label: "Material Request",
    icon: "📋",
    desc: "Before store issues material against a request",
  },
  {
    id: "VehicleInOut",
    label: "Vehicle In/Out",
    icon: "🚛",
    desc: "Site gate entry/exit log",
  },
  {
    id: "debit-note",
    label: "Debit Note",
    icon: "📉",
    desc: "Supplier debit note before it's finalized",
  },
  {
    id: "StockTransfer",
    label: "Stock Transfer",
    icon: "🔄",
    desc: "Stock only moves between godowns once this is fully approved",
  },
  {
    id: "SaleOrder",
    label: "Sale Order",
    icon: "🛍️",
    desc: "Inter-company / inter-project item sales",
  },
  {
    id: "JournalVoucher",
    label: "Journal Voucher",
    icon: "📒",
    desc: "Forceful account-head mismatch correction",
  },
  {
    id: "InterCompanyTransfer",
    label: "Inter-Company Transfer",
    icon: "🏭",
    desc: "Approving fires the full auto-generated document chain (SO→SI→Payment→PO→GRN→Expense→Payment)",
  },
  {
    id: "FundTransfer",
    label: "Fund Transfer",
    icon: "🏦",
    desc: "Bank-to-bank cash movement — inter-company transfers book as a loan on approval",
  },
  {
    id: "Contract",
    label: "Contract",
    icon: "📄",
    desc: "Auto-submitted for approval as soon as it's created — no Draft step",
  },
  {
    id: "BOQ",
    label: "BOQ",
    icon: "📐",
    desc: "Bill of Quantities before it's locked",
  },
  {
    id: "WorkDone",
    label: "Work Done",
    icon: "🏗️",
    desc: "Measured work-done entry before certification",
  },
  {
    id: "EngCheck",
    label: "Engineering Check",
    icon: "🔍",
    desc: "A quality check on a BOQ line (depth boring, cage length, cover block …) before the next one opens",
  },
  {
    id: "crm-agreements",
    label: "CRM Agreement (Senior Approval)",
    icon: "📝",
    desc: "Before an agreement is sent to the customer on Civilier Home",
  },
  {
    id: "crm-agreement-date",
    label: "CRM Agreement (Date Approval)",
    icon: "📅",
    desc: "Once both sides' proposed dates match, before the Agreement Date is locked",
  },
  {
    id: "crm-applications",
    label: "CRM Application",
    icon: "📥",
    desc: "Customer application before it converts to a booking",
  },
  {
    id: "crm-bookings",
    label: "CRM Booking",
    icon: "🏠",
    desc: "Unit booking confirmation",
  },
  {
    id: "crm-booking-verification",
    label: "CRM Booking — Data Verification",
    icon: "🔍",
    desc: "Ticks the Data Review checklist and sends the booking for approval (Verify & Send for Approval)",
  },
  {
    id: "crm-booking-amendment",
    label: "CRM Booking Amendment",
    icon: "✏️",
    desc: "Changes to an existing booking",
  },
  {
    id: "crm-sales-deed-senior",
    label: "CRM Sale Deed (Senior Approval)",
    icon: "📜",
    desc: "Senior sign-off on the Sale Deed",
  },
  {
    id: "crm-sales-deed-director",
    label: "CRM Sale Deed (Director Approval)",
    icon: "🖋️",
    desc: "Before Sale Deed registration proceeds",
  },
  {
    id: "crm-registry-complete",
    label: "CRM Registry Complete",
    icon: "✅",
    desc: "Confirms the Sale Deed was registered at the Sub-Registrar",
  },
  {
    id: "crm-registry-cancel",
    label: "CRM Registry Cancel",
    icon: "❌",
    desc: "Cancels a registry step",
  },
  {
    id: "crm-mutation-approve",
    label: "CRM Mutation Approve",
    icon: "🗺️",
    desc: "Confirms the municipal authority's Khata transfer",
  },
  {
    id: "crm-query-payment-confirm",
    label: "CRM Query Payment Confirm",
    icon: "🧮",
    desc: "Confirms government stamp-duty/query fee payment",
  },
  {
    id: "crm-noc",
    label: "CRM NOC",
    icon: "🔓",
    desc: "Organisation & bank No-Objection Certificate",
  },
  {
    id: "crm-brokerage",
    label: "CRM Brokerage",
    icon: "🤝",
    desc: "Broker payment/brokerage record",
  },
  {
    id: "crm-cancellations",
    label: "CRM Cancellation",
    icon: "🚫",
    desc: "Booking cancellation",
  },
  {
    id: "crm-transfer-deeds",
    label: "Transfer Deed — Legal Head",
    icon: "⚖️",
    desc: "A resale's deed of assignment or a buy-back's cancellation deed, before it goes to the parties",
  },
  {
    id: "crm-transfer-deed-date",
    label: "Transfer Deed — Date Approval",
    icon: "📅",
    desc: "The signing date every party accepted, before it is fixed",
  },
  {
    id: "crm-resales",
    label: "Property Resale & Buy-back",
    icon: "🔁",
    desc: "A sold property passing to a new buyer, or bought back by us",
  },
  {
    id: "crm-ownership-changes",
    label: "Ownership Change",
    icon: "🏠",
    desc: "A new owner after the sale deed is registered, recorded from their own registered sale deed",
  },
  {
    id: "crm-credit-notes",
    label: "Credit Note (invoice reduced)",
    icon: "🧾",
    desc: "An invoice reduced without a refund — discount, area change, price correction",
  },
  {
    id: "crm-credit-note-cancel",
    label: "Credit Note — Cancellation",
    icon: "🚫",
    desc: "Cancelling an issued credit note (a GST document)",
  },
  {
    id: "crm-milestone-waiver",
    label: "Milestone Waiver",
    icon: "🏷️",
    desc: "Waiving what a customer owes on a payment milestone",
  },
  {
    id: "crm-milestone-waiver-reversal",
    label: "Milestone Waiver — Reversal",
    icon: "↩️",
    desc: "Putting a waived milestone back as due",
  },
  {
    id: "crm-refunds",
    label: "CRM Refund",
    icon: "💸",
    desc: "Customer refund before it's paid out",
  },
  {
    id: "crm-refunds-finance",
    label: "CRM Refund — Finance",
    icon: "🏦",
    desc: "Finance's sign-off on a refund before payment",
  },
  {
    id: "received-payment",
    label: "Received Payment",
    icon: "📥",
    desc: "Money received, before it posts to the ledger",
  },
  {
    id: "crm-customer-payment",
    label: "CRM Customer Payment",
    icon: "🧾",
    desc: "A customer's payment on a booking, step by step (for example Finance, then Directors) — it counts and posts to the ledger only after the last step. Not set up: Received Payment's approval is used",
  },
  {
    id: "crm-bank-details-edit",
    label: "Edit locked bank / KYC details",
    icon: "🔐",
    desc: "Who besides the assigned salesperson may change a customer's saved bank and KYC details",
  },
  {
    id: "marketing-head",
    label: "Marketing Head",
    icon: "📣",
    desc: "Sees and manages every Sales Automation record (leads, tasks, reports, teams); escalates overdue milestones, runs the SLA engine and sees all service tickets; told when a booking is ready and when a milestone is overdue",
  },
  {
    id: "sales-team-lead",
    label: "Sales Team Lead",
    icon: "👥",
    desc: "Leads a sales team: sees the team's leads and gives them to its salespeople",
  },
  {
    id: "salesperson",
    label: "Salesperson",
    icon: "🙋",
    desc: "Works leads: can join a team, be given leads, and sees only their own",
  },
  {
    id: "crm-unit-change",
    label: "CRM Unit Change",
    icon: "🔁",
    desc: "Approves moving a buyer to another unit (same or another project). On approval the old booking closes, a new booking opens on the new unit and the money moves to it.",
  },
  {
    id: "crm-invoice-void",
    label: "CRM Invoice Void",
    icon: "🧾",
    desc: "Voids a CRM invoice so a corrected one can be generated in its place.",
  },
  {
    id: "crm-parking-release",
    label: "CRM Parking Release",
    icon: "🅿️",
    desc: "Releases an allotted parking slot back to inventory; the booking's total and milestones are recalculated.",
  },
  {
    id: "crm-sales-deed-docs",
    label: "Upload sale deed documents",
    icon: "📎",
    desc: "Who besides the assigned legal executive may upload a sale deed's documents",
  },
  {
    id: "account-heads",
    label: "Account Head",
    icon: "📒",
    desc: "A new account head before it can be used (vendors have no approval step)",
  },
  {
    id: "activity-master",
    label: "Activity Master",
    icon: "🧱",
    desc: "A project activity before it can be used",
  },
  {
    id: "engineering-activity-master",
    label: "Engineering Activity Master",
    icon: "📏",
    desc: "An engineering activity before it can be used",
  },
  {
    id: "sa-lead-transfers",
    label: "SA Lead Transfer",
    icon: "🔀",
    desc: "A team lead's request to move leads to another team",
  },
] as const;

export type ModuleId = (typeof MODULE_OPTIONS)[number]["id"];

export const MODULE_GROUPS = [
  {
    id: "material",
    label: "Material",
    icon: "🏗️",
    modules: [
      "GRN",
      "PurchaseOrders",
      "DocAmendment",
      "MaterialIssues",
      "MaterialIssueReturn",
      "MaterialRequests",
      "InterCompanyTransfer",
      "VehicleInOut",
      "debit-note",
      "StockTransfer",
    ],
  },
  {
    id: "engineering",
    label: "Engineering",
    icon: "⚙️",
    modules: ["WorkOrderHeader", "BOQ", "WorkDone", "EngCheck", "activity-master", "engineering-activity-master"],
  },
  {
    id: "finance",
    label: "Finance",
    icon: "💰",
    modules: ["NewPayment", "received-payment", "crm-customer-payment", "account-heads", "CrmRefundPayment", "Expenses", "JournalVoucher", "FundTransfer", "Contract"],
  },
  {
    id: "sales",
    label: "Sales",
    icon: "🛍️",
    modules: ["SaleOrder", "sa-lead-transfers", "marketing-head", "sales-team-lead", "salesperson"],
  },
  {
    id: "crm",
    label: "CRM",
    icon: "🏠",
    modules: [
      "crm-applications",
      "crm-invoice-void",
      "crm-unit-change",
      "crm-parking-release",
      "crm-booking-verification",
      "crm-bookings",
      "crm-booking-amendment",
      "crm-agreements",
      "crm-agreement-date",
      "crm-sales-deed-director",
      "crm-sales-deed-senior",
      "crm-registry-complete",
      "crm-registry-cancel",
      "crm-mutation-approve",
      "crm-query-payment-confirm",
      "crm-noc",
      "crm-brokerage",
      "crm-refunds-finance",
      "crm-bank-details-edit",
      "crm-sales-deed-docs",
      "crm-refunds",
      "crm-resales",
      "crm-transfer-deeds",
      "crm-transfer-deed-date",
      "crm-ownership-changes",
      "crm-credit-notes",
      "crm-credit-note-cancel",
      "crm-milestone-waiver",
      "crm-milestone-waiver-reversal",
      "crm-cancellations",
    ],
  },
] as const;

export const APPROVAL_API = "/api/approval-workflows";

// ─── API helpers ──────────────────────────────────────────────────────────────

export async function fetchWorkflows(): Promise<ApprovalWorkflow[]> {
  const res = await fetchWithAuth(APPROVAL_API);
  if (!res.ok) throw await failure(res, "Couldn't load the workflows.");
  return res.json().catch(() => ({}));
}

export async function apiSave(
  body: Omit<ApprovalWorkflow, "id" | "createdAt">,
  id?: number,
) {
  const method = id ? "PUT" : "POST";
  const url = id ? `${APPROVAL_API}/${id}` : APPROVAL_API;
  const res = await fetchWithAuth(url, { method, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Save failed");
  return res.json().catch(() => ({}));
}

export async function apiToggle(id: number) {
  const res = await fetchWithAuth(`${APPROVAL_API}/${id}/toggle`, {
    method: "PATCH",
  });
  if (!res.ok) throw await failure(res, "Toggle failed");
}

export async function apiDelete(id: number) {
  const res = await fetchWithAuth(`${APPROVAL_API}/${id}`, {
    method: "DELETE",
  });
  if (!res.ok) throw await failure(res, "Delete failed");
}
