import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/journal-voucher";
const REPORTS_BASE = "/api/reports/journal-voucher";

async function handleResponse<T = unknown>(res: Response): Promise<T> {
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    // ignore invalid JSON — error message falls back to HTTP status
  }
  if (!res.ok) {
    const msg = data?.message || data?.error || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data as T;
}

export interface JournalVoucherLine {
  LineID?: number;
  LHeadId: number | null;
  LHeadName?: string;
  /** Set on GET /:id (not on the create/edit payload) — used to tell a
   *  Partner Master line's Capital head from its Current head, since both
   *  share one LHeadName. See LHeadCode's "-CAP"/"-CUR" suffix convention
   *  in backend/routes/partnerMaster.js. */
  LHeadType?: string;
  LHeadCode?: string | null;
  DebitAmount: number;
  CreditAmount: number;
  Narration?: string;
}

export interface JournalVoucherSummary {
  JVID: number;
  JVNo: string | null;
  JVDate: string;
  Narration: string | null;
  CompanyId: number | null;
  ProjectId: number | null;
  CompanyName?: string | null;
  ProjectName?: string | null;
  Status: "Draft" | "Pending" | "Approved" | "Rejected";
  CreatedBy: string | null;
  CreatedByName?: string | null;
  CreatedAt: string;
  TotalAmount: number | null;
  /** Account heads on the voucher's lines, comma-separated (list only). */
  AccountNames?: string | null;
  PostedToGL?: boolean;
  /** Payment mode + settlement detail (all null on a plain journal). */
  Mode?: string | null;
  BankId?: number | null;
  BankName?: string | null;
  ChequeLotId?: number | null;
  ChequeLotNumber?: string | null;
  ChequeNo?: string | null;
  ChequeDate?: string | null;
  DigitalRefNumber?: string | null;
}

export interface JournalVoucherLedgerOption {
  id: number;
  label: string;
  code: string | null;
  type: "GL" | "C" | "S" | "B" | string;
  /** Picker group computed by the server (Landlord/Cash/Partner/Project ledger…
   *  LHeadType alone can't tell those apart). See journalVoucher/ledgerGroups.ts. */
  group: string;
  /** Last 4 digits of the bank account number — Bank ("B") heads only, null otherwise. */
  accountNoLast4: string | null;
  /** Set when a save would refuse this head (a generic "Partners Drawings" account with no partner): the picker
   *  shows it greyed out with this reason, and a line already on it in red. */
  blockedReason?: string | null;
}

export const getJournalVoucherLedgerOptions = async (): Promise<JournalVoucherLedgerOption[]> => {
  const res = await fetchWithAuth(`${BASE}/ledger-options`);
  return handleResponse<JournalVoucherLedgerOption[]>(res);
};

export interface JournalVoucherDetail extends JournalVoucherSummary {
  lines: JournalVoucherLine[];
}

export interface JournalVoucherPayload {
  JVDate: string;
  Narration?: string;
  CompanyId?: number | null;
  ProjectId?: number | null;
  lines: JournalVoucherLine[];
  Mode?: string | null;
  BankId?: number | null;
  ChequeLotId?: number | null;
  ChequeNo?: string | null;
  ChequeDate?: string | null;
  DigitalRefNumber?: string | null;
}

export interface JournalVoucherFilters {
  status?: string;
  companyId?: number | string;
  projectId?: number | string;
  dateFrom?: string;
  dateTo?: string;
  /** Number, narration, status, company, project, who made it, account names or amount. */
  search?: string;
}

export interface JournalVoucherPage {
  rows: JournalVoucherSummary[];
  /** Vouchers matching the search and filters (all pages). */
  total: number;
  page: number;
  pageSize: number;
  /** Every voucher the person can see, whatever the search or filters — for the count tiles. */
  counts: { total: number; approved: number; pending: number; draft: number };
}

function toQuery(filters: JournalVoucherFilters = {}): string {
  const qs = new URLSearchParams();
  Object.entries(filters).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") qs.set(k, String(v));
  });
  const s = qs.toString();
  return s ? `?${s}` : "";
}

export const getJournalVouchers = async (
  filters: JournalVoucherFilters = {},
): Promise<JournalVoucherSummary[]> => {
  const res = await fetchWithAuth(`${BASE}${toQuery(filters)}`);
  return handleResponse<JournalVoucherSummary[]>(res);
};

/** One page of the list, searched and filtered on the server (newest first). */
export const getJournalVoucherPage = async (
  filters: JournalVoucherFilters & { page: number; pageSize: number },
): Promise<JournalVoucherPage> => {
  const res = await fetchWithAuth(`${BASE}${toQuery(filters)}`);
  return handleResponse<JournalVoucherPage>(res);
};

export const getJournalVoucher = async (id: number): Promise<JournalVoucherDetail> => {
  const res = await fetchWithAuth(`${BASE}/${id}`);
  return handleResponse<JournalVoucherDetail>(res);
};

export const createJournalVoucher = async (payload: JournalVoucherPayload) => {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse(res);
};

export const updateJournalVoucher = async (id: number, payload: JournalVoucherPayload) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleResponse(res);
};

export const deleteJournalVoucher = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" });
  return handleResponse(res);
};

export const approveJournalVoucher = async (id: number, note?: string) => {
  const res = await fetchWithAuth(`${BASE}/${id}/approve`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ note }),
  });
  return handleResponse(res);
};

export const rejectJournalVoucher = async (id: number, note?: string) => {
  const res = await fetchWithAuth(`${BASE}/${id}/reject`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ note }),
  });
  return handleResponse(res);
};

// A JV's CREDIT line still owed — see backend/routes/journalVoucher.js's
// GET /payable-lines. Only lines from an Approved, GL-posted JV that still
// carry an unpaid balance are ever returned; a plain payment (DR LHeadId,
// CR bank) settles it.
export interface PayableJVLine {
  LineID: number;
  JVID: number;
  JVNo: string | null;
  JVDate: string;
  Narration: string | null;
  CompanyId: number | null;
  ProjectId: number | null;
  CompanyName: string | null;
  ProjectName: string | null;
  LHeadId: number;
  LHeadName: string;
  LHeadType: string;
  CreditAmount: number;
  PaidAmount: number;
  RemainingAmount: number;
}

export const getPayableJVLines = async (
  filters: { companyId?: number | string; projectId?: number | string } = {},
): Promise<PayableJVLine[]> => {
  const res = await fetchWithAuth(`${BASE}/payable-lines${toQuery(filters)}`);
  return handleResponse<PayableJVLine[]>(res);
};

export interface JournalVoucherYearSummary {
  Year: number;
  JVCount: number;
  TotalAmount: number | null;
}

export const getJournalVoucherYearSummary = async (
  filters: JournalVoucherFilters = {},
): Promise<JournalVoucherYearSummary[]> => {
  const res = await fetchWithAuth(`${REPORTS_BASE}/summary${toQuery(filters)}`);
  return handleResponse<JournalVoucherYearSummary[]>(res);
};

export const getJournalVoucherReportList = async (
  filters: JournalVoucherFilters = {},
): Promise<JournalVoucherSummary[]> => {
  const res = await fetchWithAuth(`${REPORTS_BASE}/list${toQuery(filters)}`);
  return handleResponse<JournalVoucherSummary[]>(res);
};
