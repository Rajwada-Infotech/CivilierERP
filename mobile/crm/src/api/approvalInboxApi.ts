// RN port of the fetch/type/action logic in src/pages/admin/ApprovalInbox.tsx
// (web) — same endpoint (GET /api/approval-inbox), same InboxItem shape,
// same approve/reject contract (PUT ${endpoint}/${recordId}[/suffix]/${action}).
// Module metadata (icon/color/label/endpoint) lives in approvalInboxConfig.tsx
// since it needs lucide-react-native components, not plain data.
import { fetchWithAuth } from "@/services/fetchWithAuth";

export interface InboxItem {
  Module: string;
  ModuleLabel: string;
  RecordId: string;
  Reference: string | null;
  RecordDate: string | null;
  Status: string;
  ContractorName: string | null;
  SupplierName: string | null;
  Amount: number | null;
  CreatedBy: string | null;
  /** Who made it, by their current name (CreatedBy can be an id, an email or, on a GRN, the PO number). */
  CreatedByName?: string | null;
  ApprovedBy: string | null;
  ApprovedAt: string | null;
  RejectedBy: string | null;
  RejectionNote: string | null;
  LastModified: string | null;
  GrnTotalAmount: number | null;
  GrnBasicAmount: number | null;
  BillingTermsData: string | null;
  SourceTransferDocNo: string | null;
  FromGodownName: string | null;
  ToGodownName: string | null;
  // CRM payment still waiting for Accounts to assign the deposit bank on the
  // web Received Payment page — Approve is refused by the server until then.
  NeedsReview?: boolean | number | null;
  /** Received payments only: the CRM booking it was paid for; null on any other receipt. */
  CrmBookingId?: number | null;
  // Set by the backend's visibility filter (approvalInbox.js) only when the
  // viewer is named somewhere on this record's workflow but NOT on the
  // level it's currently sitting at — e.g. a Level-1 approver looking at a
  // record that's already past their level and waiting on Level 2. Mirrors
  // the web app's InboxItem (src/pages/admin/ApprovalInbox.tsx) — omitted
  // (undefined) for every normal, actionable row.
  _canAct?: boolean;
  /** A multi-step approval names the step it is waiting on ("Final Level"). */
  _stage?: { level: number; total: number; label: string };
  /** Civil Work DPR: the activity an approval is for (it has no amount). */
  ActivityName?: string | null;
  _currentLevel?: number;
  _totalLevels?: number;
}

// Modules prefixed with "crm-" that belong to Finance payouts or retired approval cycles, not the CRM inbox.
const EXCLUDED_CRM_MODULES = new Set(["crm-refund-payment", "crm-refunds-finance", "crm-applications"]);

/** The approval types this app lists: active CRM modules and CRM-linked customer receipts. */
export const isCrmModule = (mod: string) =>
  (mod.startsWith("crm-") && !EXCLUDED_CRM_MODULES.has(mod)) || mod === "received-payment";
// A server that doesn't send CrmBookingId yet leaves it undefined: the receipt stays listed rather than going missing.
const isCrmItem = (i: InboxItem) => isCrmModule(i.Module) && !(i.Module === "received-payment" && i.CrmBookingId === null);

/** The inbox and the header badge both read this, so they always show the same CRM approvals. */
export const fetchInbox = async (): Promise<InboxItem[]> => {
  const res = await fetchWithAuth("/api/approval-inbox");
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error ?? "Couldn't load the approval inbox.");
  }
  const rows: InboxItem[] = await res.json().catch(() => []);
  return rows.filter(isCrmItem);
};

export const fetchRecordDetail = async (endpoint: string, recordId: string): Promise<Record<string, unknown> | null> => {
  const res = await fetchWithAuth(`${endpoint}/${recordId}`);
  if (!res.ok) throw new Error(String(res.status));
  const data = await res.json().catch(() => null);
  return data && typeof data === "object" ? data : null;
};

export const runApprovalAction = async (
  endpoint: string,
  recordId: string,
  action: "approve" | "reject",
  opts?: { note?: string; actionPathSuffix?: string; approveBody?: Record<string, unknown> },
) => {
  const path = opts?.actionPathSuffix
    ? `${endpoint}/${recordId}/${opts.actionPathSuffix}/${action}`
    : `${endpoint}/${recordId}/${action}`;
  const bodyData = action === "reject" ? { note: opts?.note ?? "" } : (opts?.approveBody ?? undefined);
  const res = await fetchWithAuth(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: bodyData ? JSON.stringify(bodyData) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
};

/** Accounts sets the deposit bank on a CRM-linked Received Payment before it can be approved. */
export const setReceivedPaymentDepositBank = async (id: string, bankId: number): Promise<void> => {
  const res = await fetchWithAuth(`/api/received-payment/${id}/deposit-bank`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ RPDepositBankId: bankId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
};

/** An engineer confirming their own Civil Work DPR task assignment (web: confirmEngineerAssignment). */
export const confirmEngineerAssignment = async (id: number): Promise<{ success: boolean; allApproved: boolean }> => {
  const res = await fetchWithAuth(`/api/dependency-activity-assignment/engineer-approval/${id}/confirm`, { method: "PUT" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
  return data;
};

/** Who the document is with: the supplier or contractor, else who made it (CreatedBy as it is unless it is a user id). */
export const inboxParty = (item: Pick<InboxItem, "SupplierName" | "ContractorName" | "CreatedBy" | "CreatedByName">): string =>
  item.SupplierName || item.ContractorName || (/^\d+$/.test(String(item.CreatedBy ?? "").trim()) ? item.CreatedByName : item.CreatedBy) || "—";
