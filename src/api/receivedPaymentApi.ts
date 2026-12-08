import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

const BASE = "/api/received-payment";

async function readError(res: Response, fallback: string): Promise<Error> {
  const body = await res.json().catch((): null => null);
  return new Error(body?.error || body?.message || fallback);
}

export interface ReceivedPaymentRecord {
  RPPaymentID: number;
  // Legacy fields (always present)
  RPCompanyName: string | null;
  RPReceivedFrom: string;
  RPProjectName: string;
  RPDocDate: string;
  RPMode: string;
  RPAmount: number;
  RPBankName: string | null;
  RPTransactionID: string | null;
  RPCheckNumber: string | null;
  RPChequeDate: string | null;
  RPIsPostDated: boolean;
  RPRemarks: string | null;
  RPIsEmi: boolean;
  RPEmiTotal: number | null;
  RPEmiMonths: number | null;
  RPEmiStartDate: string | null;
  RPEmiSchedule: string | null; // JSON string
  RPEmiPaying: string | null; // JSON string
  RPStatus: string;
  RPCreatedBy: string | null;
  CreatedByName?: string | null;
  RPCreatedAt: string;
  RPUpdatedBy: string | null;
  RPUpdatedAt: string | null;
  RPApprovedBy: string | null;
  RPApprovedAt: string | null;
  RPRejectedBy: string | null;
  RPRejectedAt: string | null;
  RPRejectionNote: string | null;
  // New schema columns (migration 017+, always present now)
  RPDocNo: string | null;
  RPFinYear: string | null;
  RPDocTypeId: number | null;
  RPCompanyId: number | null;
  RPProjectId: number | null;
  RPCustomerName: string | null;
  RPDepositBankId: number | null;
  RPDepositBankName: string | null;
  // Sale Invoice cash-collection link (workflow: SO → SI → Cash Payment).
  // When set, the backend force-enforces RPMode = "Cash" and overrides
  // RPDepositBankId to the Dummy Bank account regardless of what's sent.
  SourceSaleInvoiceId?: number | null;
}

export type ReceivedPaymentPayload = Omit<
  ReceivedPaymentRecord,
  | "RPPaymentID"
  | "RPCreatedAt"
  | "RPUpdatedAt"
  | "RPApprovedAt"
  | "RPRejectedAt"
>;

export interface ReceivedPaymentSummary {
  totalAmount: number;
  approvedCount: number;
  draftCount: number;
  pendingCount: number;
  rejectedCount: number;
}

export interface PaginatedReceivedPayments {
  data: ReceivedPaymentRecord[];
  page: number;
  totalPages: number;
  total: number;
  summary: ReceivedPaymentSummary;
}

export async function getReceivedPayments(
  page = 1,
  limit = 20,
  opts: { salePayment?: boolean } = {},
): Promise<PaginatedReceivedPayments> {
  const res = await fetchWithAuth(`${BASE}?page=${page}&limit=${limit}${opts.salePayment ? "&salePayment=1" : ""}`);
  if (!res.ok) throw await failure(res, "Couldn't load the received payments.");
  return res.json().catch(() => ({}));
}

export async function createReceivedPayment(
  payload: Partial<ReceivedPaymentPayload>,
): Promise<ReceivedPaymentRecord> {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await failure(res, "Couldn't create the received payment.");
  return res.json().catch(() => ({}));
}

export async function getReceivedPayment(
  id: number,
): Promise<ReceivedPaymentRecord> {
  const res = await fetchWithAuth(`${BASE}/${id}`);
  if (!res.ok) throw await readError(res, "Couldn't load the received payment.");
  return res.json();
}

export async function updateReceivedPayment(
  id: number,
  payload: Partial<ReceivedPaymentPayload>,
): Promise<ReceivedPaymentRecord> {
  const res = await fetchWithAuth(`${BASE}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw await failure(res, "Couldn't update the received payment.");
  return res.json().catch(() => ({}));
}

export async function deleteReceivedPayment(id: number): Promise<void> {
  const res = await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" });
  if (!res.ok) throw await readError(res, "Couldn't delete the received payment.");
}

export async function submitReceivedPaymentForApproval(
  id: number,
): Promise<void> {
  const res = await fetchWithAuth(`${BASE}/${id}/submit`, { method: "PATCH" });
  if (!res.ok) throw await failure(res, "Submit for approval failed");
}

// Accounts assigns the deposit bank of a Pending CRM payment (the only
// field it changes) — required before that payment can be approved.
export async function setReceivedPaymentDepositBank(
  id: number,
  bankId: number,
): Promise<{ RPPaymentID: number; RPDepositBankId: number; RPDepositBankName: string }> {
  const res = await fetchWithAuth(`${BASE}/${id}/deposit-bank`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ RPDepositBankId: bankId }),
  });
  if (!res.ok) throw await readError(res, "Couldn't set the deposit bank.");
  return res.json();
}

export async function approveReceivedPayment(
  id: number,
  action: "approve" | "reject",
  rejectionNote?: string,
): Promise<void> {
  const endpoint =
    action === "approve" ? `${BASE}/${id}/approve` : `${BASE}/${id}/reject`;
  const method = "PUT";
  const res = await fetchWithAuth(endpoint, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ note: rejectionNote }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Approval action failed");
  }
}

export interface ReceivedPaymentPostingAccount {
  id: number;
  label: string;
  code: string | null;
}
export interface ReceivedPaymentPostingEntry {
  date: string | null;
  docNo: string;
  pmtId: number;
  type: "receipt";
  amount: number;
  mode: string;
  accounts: { bank: ReceivedPaymentPostingAccount | null; customer: ReceivedPaymentPostingAccount | null };
  isPosted: boolean;
  jvNo: string | null;
}
export interface ReceivedPaymentPosting {
  amount: number;
  mode: string;
  status: string;
  accounts: { bank: ReceivedPaymentPostingAccount | null; customer: ReceivedPaymentPostingAccount | null };
  isPosted: boolean;
  jvNo: string | null;
  entries: ReceivedPaymentPostingEntry[];
}

export async function getReceivedPaymentPosting(id: number): Promise<ReceivedPaymentPosting> {
  const res = await fetchWithAuth(`${BASE}/${id}/posting`);
  if (!res.ok) throw await readError(res, "Couldn't load posting details.");
  return res.json();
}

// Alias used by ReceivedPayment.tsx
export const addReceivedPayment = createReceivedPayment;
/** Doc numbers of sale orders that already have an active (not Rejected) sale payment. */
export async function getPaidSaleOrderDocNos(): Promise<string[]> {
  const res = await fetchWithAuth(`${BASE}/sale-order-paid`);
  if (!res.ok) throw await failure(res, "Couldn't load the paid sale orders.");
  const j = await res.json().catch(() => ({}));
  return Array.isArray(j?.docNos) ? j.docNos : [];
}
