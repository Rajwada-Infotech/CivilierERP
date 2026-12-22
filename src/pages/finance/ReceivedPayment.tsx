import React from "react";
import { DM_SANS_FACE_CSS, printWhenFontsReady } from "@/utils/documentFont";
import { useState, useEffect, useMemo, useCallback } from "react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell } from "@/components/sheet/Sheet";
import { useTheme, isLightTheme } from "@/contexts/ThemeContext";
import { Button } from "@/components/ui/button";
import { useDraftForm, preventEnterSubmit, wasPageReloaded } from "@/hooks/useDraftForm";
import { toast } from "sonner";
import { format } from "date-fns";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Plus,
  ArrowLeft,
  RotateCcw,
  ArrowDownCircle,
  CheckCircle2,
  Clock,
  IndianRupee,
  RefreshCw,
  Check,
} from "lucide-react";
import { useAmendMode } from "@/components/amendment/useAmendMode";
import {
  getReceivedPayments,
  getReceivedPayment,
  addReceivedPayment,
  updateReceivedPayment,
  deleteReceivedPayment,
  getReceivedPaymentPosting,
  type ReceivedPaymentRecord,
  type ReceivedPaymentPosting,
} from "@/api/receivedPaymentApi";
import { useSearchParams } from "react-router-dom";
import {
  type PaymentMode,
  type ReceivedPayment,
  fmt,
  EMPTY_FORM,
  FieldLabel,
  type CustomerOption,
} from "./receivedPayment/shared";
import { ReceivedPaymentList } from "./receivedPayment/ReceivedPaymentList";
import { LoanPaymentDetailsDialog } from "./receivedPayment/LoanPaymentDetailsDialog";
import { ReceiptViewModal } from "./receivedPayment/ReceiptViewModal";
import { LoanLinkSection } from "./receivedPayment/LoanLinkSection";
import { ReceiptPartySection } from "./receivedPayment/ReceiptPartySection";
import { ReceiptAmountSection } from "./receivedPayment/ReceiptAmountSection";

export type { PaymentMode, ReceivedPayment };
import {
  getPayableEmis,
  payLoan,
  getUndisbursedIncomingLoans,
  disburseLoan,
  type PayableEmi,
  type UndisbursedIncomingLoan,
} from "@/api/loanSanctionApi";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { getBanks, type BankRecord } from "@/api/bankMasterApi";
import { getContractOptions, type ContractOption } from "@/api/contractApi";
import { useFinYear } from "@/contexts/FinYearContext";
import {
  fetchDocTypes,
  fetchNextDocNumber,
} from "@/pages/material/ExpenseBooking/DocNumberPreview";
import { printStatusLabel } from "@/utils/printStatus";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/export";
import { usePageRights } from "@/hooks/usePageRights";

// ─── Export ───────────────────────────────────────────────────────────────────

// Mirrors the visible table's own column order (Doc No → Date → Fin Year →
// Company → Project → Customer → Mode → Deposit Bank → Amount → Status)
// so the export reads like the page it came from.
const EXPORT_COLUMNS: ExportColumn[] = [
  { header: "Doc No", accessor: "docNo" },
  { header: "Date", accessor: "docDate" },
  { header: "Fin Year", accessor: (r) => String((r as any).finYear || "—") },
  { header: "Company", accessor: "companyName" },
  { header: "Project", accessor: "projectName" },
  { header: "Customer", accessor: (r) => String(r.customerName || r.receivedFrom || "—") },
  { header: "Mode", accessor: "mode" },
  { header: "Deposit Bank", accessor: "depositBankName" },
  { header: "Amount", accessor: (r) => Number(r.amount || 0) },
  { header: "Status", accessor: (r) => printStatusLabel(r.status as string) },
  { header: "Transaction / Cheque Ref", accessor: (r) => String(r.transactionId || r.checkNumber || "") },
];

// ─── Types ────────────────────────────────────────────────────────────────────

// Shared between the paginated list load and the single-record deep-link
// fetch (Trial Balance's ledger drill-down navigates here as
// /received-payments?view=<id>) — same raw-row shape from the backend either
// way, so both map through here instead of duplicating the field list.
function mapReceivedPaymentRow(r: ReceivedPaymentRecord): ReceivedPayment {
  return {
    id: String(r.RPPaymentID),
    docNo: (r as any).RPDocNo || `REC/${String(r.RPPaymentID).padStart(6, "0")}`,
    createdByName: r.CreatedByName || r.RPCreatedBy || undefined,
    companyId: (r as any).RPCompanyId ?? undefined,
    companyName: r.RPCompanyName ?? "",
    projectId: (r as any).RPProjectId ?? undefined,
    projectName: r.RPProjectName,
    finYear: (r as any).RPFinYear ?? undefined,
    docTypeId: (r as any).RPDocTypeId ?? undefined,
    receivedFrom: r.RPReceivedFrom,
    customerName: (r as any).RPCustomerName ?? undefined,
    depositBankId: (r as any).RPDepositBankId ?? undefined,
    depositBankName: (r as any).RPDepositBankName ?? undefined,
    docDate: r.RPDocDate,
    mode: r.RPMode as ReceivedPayment["mode"],
    amount: Number(r.RPAmount),
    bankName: r.RPBankName ?? undefined,
    transactionId: r.RPTransactionID ?? undefined,
    checkNumber: r.RPCheckNumber ?? undefined,
    chequeDate: r.RPChequeDate ? String(r.RPChequeDate).slice(0, 10) : undefined,
    isPostDated: !!r.RPIsPostDated,
    remarks: r.RPRemarks ?? undefined,
    status: (r.RPStatus as ReceivedPayment["status"]) || "Draft",
    createdAt: r.RPCreatedAt,
    crmBookingId: (r as any).CrmBookingId ?? undefined,
  };
}

const normalizeCompanyName = (value: string | null | undefined) =>
  String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

// ─── Empty State ──────────────────────────────────────────────────────────────

// ─── Main Component ───────────────────────────────────────────────────────────

export default function ReceivedPaymentPage() {
  const { theme } = useTheme();
  const isDark = !isLightTheme(theme);
  const { finYears } = useFinYear();
  const rights = usePageRights("received-payment");

  const [payments, setPayments] = useState<ReceivedPayment[]>([]);
  const [view, setView] = useState<"list" | "form">("list");
  const [search, setSearch] = useState("");
  const [filterMode, setFilterMode] = useState("All");
  const [filterStatus, setFilterStatus] = useState("All");
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);
  const [summary, setSummary] = useState({ totalAmount: 0, approvedCount: 0, draftCount: 0, pendingCount: 0, rejectedCount: 0 });
  const [apiLoading, setApiLoading] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  // Bumped on every reset/add/edit so BankNamePicker remounts fresh —
  // editingId alone repeats "null" across successive Add clicks and
  // wouldn't force a remount, leaving a previously-typed "Other" bank name
  // stuck in the picker's own internal state.
  const [bankPickerKey, setBankPickerKey] = useState(0);
  const [actionLoading, setActionLoading] = useState(false);
  const [viewingPayment, setViewingPayment] = useState<ReceivedPayment | null>(
    null,
  );
  // Deposit-bank options for the CRM assign panel below. Resolved server-side
  // by /api/crm/project-banks/for-project/:id — the SAME rule every CRM payment
  // picker uses (banks tagged to the project, else every active bank). Keeps
  // Accounts and CRM showing an identical list instead of this page inventing
  // its own client-side company-name match.
  const [crmProjectBanks, setCrmProjectBanks] = useState<any[]>([]);
  const crmPanelProjectId =
    viewingPayment?.status === "Pending" && viewingPayment?.crmBookingId != null
      ? viewingPayment.projectId
      : undefined;
  useEffect(() => {
    if (crmPanelProjectId == null) { setCrmProjectBanks([]); return; }
    let cancelled = false;
    fetchWithAuth(`/api/crm/project-banks/for-project/${crmPanelProjectId}`)
      .then((r) => (r.ok ? r.json() : []))
      .then((d) => { if (!cancelled) setCrmProjectBanks(Array.isArray(d) ? d : []); })
      .catch(() => { if (!cancelled) setCrmProjectBanks([]); });
    return () => { cancelled = true; };
  }, [crmPanelProjectId]);

  const [detailTab, setDetailTab] = useState<"details" | "posting">("details");
  const [postingData, setPostingData] = useState<ReceivedPaymentPosting | null>(null);
  const [postingLoading, setPostingLoading] = useState(false);

  // Always reopen on Details, never leave the modal stuck on a stale
  // Posting tab from whichever payment was viewed previously.
  useEffect(() => {
    setDetailTab("details");
  }, [viewingPayment?.id]);

  // Fetch GL posting details when the Posting tab opens — same on-demand
  // fetch pattern Payment.tsx's own Posting tab uses.
  useEffect(() => {
    if (detailTab !== "posting" || !viewingPayment?.id) return;
    setPostingLoading(true);
    setPostingData(null);
    getReceivedPaymentPosting(Number(viewingPayment.id))
      .then(setPostingData)
      .catch(() => setPostingData(null))
      .finally(() => setPostingLoading(false));
  }, [detailTab, viewingPayment?.id]);

  const PAGE_SIZE = 20;

  // Deep-link support — Trial Balance's ledger drill-down navigates here as
  // /received-payments?view=<id> to open this exact receipt.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const viewId = searchParams.get("view");
    if (!viewId) return;
    // Clear the param first — do it synchronously before the async fetch so
    // a slow network or back-navigation can't retrigger the same open.
    searchParams.delete("view");
    setSearchParams(searchParams, { replace: true });
    // Number("0") === 0 — a non-positive id is invalid; don't fire a bad request.
    const id = Number(viewId);
    if (id > 0) {
      getReceivedPayment(id)
        .then((row) => setViewingPayment(mapReceivedPaymentRow(row)))
        .catch(() => toast.error(`Received payment #${id} no longer exists — it may have been deleted. Refresh the list.`));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.get("view")]);

  // ── Form state ───────────────────────────────────────────────────────────────
  // This form only shows when view === "form" (a full-page swap), so a
  // refresh loses more than field values — it also drops back to the list.
  // Restore both together: rehydrate here, mount effect below flips view
  // back to "form" if anything was actually restored.
  const [form, setForm] = useDraftForm("received-payment", EMPTY_FORM, {
    skip: editingId !== null,
  });

  // ── Loan Repayment (every loan type) ────────────────────────────────────
  // Repayment of every loan type — Customer Loan, Inter-Company, Bank Loan
  // — is recorded here exclusively; the Payment page no longer has a
  // repayment picker of its own (only a "Loan Disbursement" one, a
  // different action — see Payment.tsx). Customer Loan and Inter-Company
  // repayment is cash coming IN to this company (the lender). Bank Loan
  // repayment is genuinely outgoing (we're paying an external bank back),
  // but is tracked through this same single surface by design rather than
  // a separate outgoing page — payLoan()'s own GL posting is correct for
  // each loan type regardless of which page triggered it.
  const [loanEmiOptions, setLoanEmiOptions] = useState<PayableEmi[]>([]);
  const [loanEmisLoading, setLoanEmisLoading] = useState(false);
  const [selectedLoanEmi, setSelectedLoanEmi] = useState<PayableEmi | null>(null);
  const [loanPaymentDetailsOpen, setLoanPaymentDetailsOpen] = useState(false);
  const [loanPayMode, setLoanPayMode] = useState<"emis" | "lumpsum">("emis");
  const [selectedLoanEmiIds, setSelectedLoanEmiIds] = useState<number[]>([]);
  const [loanLumpSumAmount, setLoanLumpSumAmount] = useState("");
  const [loanLateFee, setLoanLateFee] = useState("");
  const [loanPaymentNotes, setLoanPaymentNotes] = useState("");

  useEffect(() => {
    const companyId = Number(form.companyId) || null;
    if (!companyId) {
      setLoanEmiOptions([]);
      return;
    }
    setLoanEmisLoading(true);
    getPayableEmis(companyId)
      .then(setLoanEmiOptions)
      .catch(() => setLoanEmiOptions([]))
      .finally(() => setLoanEmisLoading(false));
  }, [form.companyId]);

  const loanSiblingEmis = selectedLoanEmi
    ? loanEmiOptions.filter((e) => e.LoanId === selectedLoanEmi.LoanId).sort((a, b) => a.InstallmentNo - b.InstallmentNo)
    : [];
  const loanSelectedEmisTotal = loanSiblingEmis
    .filter((e) => selectedLoanEmiIds.includes(e.EMIId))
    .reduce((s, e) => s + Number(e.EMIAmount), 0);
  const loanOutstandingTotal = loanSiblingEmis.reduce((s, e) => s + Number(e.EMIAmount), 0);

  const clearLoanEmiLink = () => {
    setSelectedLoanEmi(null);
    setSelectedLoanEmiIds([]);
    setLoanLumpSumAmount("");
    setLoanLateFee("");
    setLoanPaymentNotes("");
  };

  const handleLoanEmiSelect = (emi: PayableEmi) => {
    setSelectedLoanEmi(emi);
    setLoanPayMode("emis");
    setSelectedLoanEmiIds([emi.EMIId]);
    setLoanLumpSumAmount("");
    setLoanLateFee("");
    setLoanPaymentNotes("");
    // form.companyId (the page's own top-level company selector, already
    // scoped server-side by /emi-payable) is left untouched — for the
    // original Customer Loan direction/Inter-Company it's already the
    // lender receiving repayment; for Bank Loan and the newer "Customer to
    // Company" Customer Loan direction (migration 402) it's already the
    // borrower (us) settling with the external party. "Customer Name" here
    // means "who this settlement is with," so it needs the OPPOSITE party
    // whenever we're the borrower: the lender (bank or customer), not us.
    // Inter-Company rows in this list are always ones where we're the
    // LENDER (the query only matches Inter-Company via LenderCompanyId —
    // see /emi-payable), so BorrowerCompanyName being set doesn't mean
    // "we're the borrower" there the way it does for Customer Loan.
    const weAreBorrower = emi.LoanType === "Bank Loan" || (emi.LoanType === "Customer Loan" && !!emi.BorrowerCompanyName);
    const counterpartyName = weAreBorrower ? emi.LenderName : emi.BorrowerName;
    setForm((prev) => ({
      ...prev,
      customerName: counterpartyName || prev.customerName,
      amount: String(Number(emi.EMIAmount)),
      remarks: `Loan EMI ${emi.InstallmentNo} — ${emi.LoanNo}`,
    }));
    setLoanPaymentDetailsOpen(true);
  };

  const toggleLoanEmiSelected = (emiId: number) => {
    setSelectedLoanEmiIds((prev) => {
      const next = prev.includes(emiId) ? prev.filter((id) => id !== emiId) : [...prev, emiId];
      const total = loanSiblingEmis.filter((e) => next.includes(e.EMIId)).reduce((s, e) => s + Number(e.EMIAmount), 0);
      setForm((f) => ({ ...f, amount: String(total) }));
      return next;
    });
  };

  // ── Bank Loan Disbursement — "we are the BORROWER, money comes IN from
  // an external bank" ───────────────────────────────────────────────────
  // The counterpart to Payment.tsx's "Loan Disbursement" picker (Inter-
  // Company/Customer Loan, money OUT). Selecting one pre-fills the
  // counterparty + amount here; the rest of the form (deposit bank, mode,
  // date) is filled normally, and POST /:id/disburse links the two once
  // this Received Payment is saved.
  const [undisbursedBankLoans, setUndisbursedBankLoans] = useState<UndisbursedIncomingLoan[]>([]);
  const [undisbursedBankLoansLoading, setUndisbursedBankLoansLoading] = useState(false);
  const [disbursingBankLoan, setDisbursingBankLoan] = useState<UndisbursedIncomingLoan | null>(null);

  const refetchUndisbursedBankLoans = useCallback(() => {
    const companyId = Number(form.companyId) || null;
    if (!companyId) {
      setUndisbursedBankLoans([]);
      return;
    }
    setUndisbursedBankLoansLoading(true);
    getUndisbursedIncomingLoans(companyId)
      .then(setUndisbursedBankLoans)
      .catch(() => setUndisbursedBankLoans([]))
      .finally(() => setUndisbursedBankLoansLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.companyId]);

  useEffect(() => { refetchUndisbursedBankLoans(); }, [refetchUndisbursedBankLoans]);

  const handleSelectBankLoanDisbursement = (loan: UndisbursedIncomingLoan) => {
    setDisbursingBankLoan(loan);
    setForm((prev) => ({
      ...prev,
      customerName: loan.LenderName || prev.customerName,
      amount: String(Number(loan.Amount)),
      remarks: `Loan disbursement — ${loan.LoanNo}`,
    }));
  };

  // Only reopen on an actual browser reload, not a plain in-app navigation
  // (e.g. clicking "Received Payment" in the sidebar remounts this
  // component too; without this check, an old leftover draft would hijack
  // that link into always opening the form instead of the list).
  useEffect(() => {
    if (!wasPageReloaded()) return;
    // Only what a person types counts. The financial year, document number and mode are filled in by the page
    // itself, so a draft holding nothing but those is an untouched form, not work in progress.
    const typed = ["customerName", "amount", "remarks", "transactionId", "checkNumber", "bankName", "depositBankId", "contractId"] as const;
    const hasContent = typed.some((k) => String((form as any)[k] ?? "").trim() !== "");
    if (hasContent) setView("form");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [date, setDate] = useState<Date | undefined>(new Date());
  const [docNoPreview, setDocNoPreview] = useState("");
  const [docNoLoading, setDocNoLoading] = useState(false);
  const [companies, setCompanies] = useState<{ id: number; label: string }[]>(
    [],
  );
  const [projects, setProjects] = useState<
    { id: number; label: string; belongsTo: number | null }[]
  >([]);
  const [banks, setBanks] = useState<BankRecord[]>([]);
  const [contracts, setContracts] = useState<ContractOption[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  // TypeOfDocId for the RECP doc type — resolved once on mount via module filter
  const [recDocTypeId, setRecDocTypeId] = useState<number | null>(null);

  const finYearOptions = finYears.filter((fy) => fy.status === "Active" && !fy.locked);
  const activeFinYear =
    finYears.find((fy) => fy.status === "Active")?.year || "";

  // Load masters
  useEffect(() => {
    // Companies: enterprise table WHERE business_type = 'C'
    fetchWithAuth("/api/enterprises/options?business_type=C")
      .then((r) => r.json().catch(() => ({})))
      .then((data: any[]) => setCompanies(Array.isArray(data) ? data : []))
      .catch(() => {});

    getBanks()
      .then((data) => setBanks(data.filter((b) => b.BStatus)))
      .catch(() => {});

    getContractOptions()
      .then(setContracts)
      .catch(() => {});

    // Projects: enterprise table WHERE business_type = 'P', with belongs_to for company filter
    fetchWithAuth("/api/enterprises/options?business_type=P")
      .then((r) => r.json().catch(() => ({})))
      .then((data: any[]) =>
        setProjects(
          (Array.isArray(data) ? data : []).map((p) => ({
            id: p.id,
            label: p.label,
            belongsTo: p.belongs_to ?? null,
          })),
        ),
      )
      .catch(() => {});

    // Customers: AccountHeadMaster WHERE LHeadType = 'A'
    fetchWithAuth("/api/account-head/options?type=A")
      .then((r) => r.json().catch(() => ({})))
      .then((data: any[]) =>
        setCustomers(
          (Array.isArray(data) ? data : []).map((x) => ({
            id: x.id ?? x.LHeadId,
            label: x.label ?? x.LHeadName ?? "",
          })),
        ),
      )
      .catch(() => {});

    // Resolve RECP doc type ID using the module= filter (Stage 3 backend)
    // fetchDocTypes passes ?module=RECP → backend filters by links_to LIKE '%Received Payment%'
    fetchDocTypes("RECP")
      .then((data) => {
        if (data.length > 0) setRecDocTypeId(data[0].TypeOfDocId);
      })
      .catch(() => {});
  }, []);

  // ── Filtered banks: only those linked to selected company ───────────────────
  const selectedCompanyLabel =
    companies.find((c) => String(c.id) === form.companyId)?.label ?? "";
  const depositBanks = useMemo(() => {
    if (!selectedCompanyLabel) return banks;

    const selectedCompany = normalizeCompanyName(selectedCompanyLabel);
    const matchedBanks = banks.filter((b) => {
      const bankCompany = normalizeCompanyName(b.BCompanyName);
      return !bankCompany || bankCompany === selectedCompany;
    });

    return matchedBanks.length > 0 ? matchedBanks : banks;
  }, [banks, selectedCompanyLabel]);

  // ── Projects — independent selection, show all ───────────────────────────────
  const filteredProjects = projects;

  // ── Doc number preview ───────────────────────────────────────────────────────
  const refreshDocNo = useCallback(
    async (docTypeId: number | null, finYear: string) => {
      if (!docTypeId) {
        setDocNoPreview("");
        return;
      }
      setDocNoLoading(true);
      try {
        const next = await fetchNextDocNumber(docTypeId, finYear || undefined);
        setDocNoPreview(next);
      } catch {
        setDocNoPreview("");
      } finally {
        setDocNoLoading(false);
      }
    },
    [],
  );

  // Auto-refresh doc number when fin year or resolved doc type changes
  useEffect(() => {
    if (!editingId && recDocTypeId) {
      refreshDocNo(recDocTypeId, form.finYear || activeFinYear);
    }
  }, [form.finYear, recDocTypeId, editingId, activeFinYear, refreshDocNo]);

  // ── Load payments ─────────────────────────────────────────────────────────────
  const loadPayments = useCallback(async (page = 1) => {
    setApiLoading(true);
    try {
      const res = await getReceivedPayments(page, PAGE_SIZE);
      setTotalPages(res.totalPages);
      setTotalCount(res.total);
      setCurrentPage(page);
      if (res.summary) setSummary(res.summary);
      setPayments(res.data.map(mapReceivedPaymentRow));
    } catch {
      toast.error("Couldn't load the received payments.");
    } finally {
      setApiLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPayments(1);
  }, [loadPayments]);

  // Export must cover every matching record, not just whatever page happens
  // to be on screen — the list is server-paginated (PAGE_SIZE=20) and the
  // backend caps ?limit= at 100 per request, so this loops pages of 100
  // until every record is collected instead of a single capped fetch.
  const fetchAllPaymentsForExport = useCallback(async (): Promise<Record<string, unknown>[]> => {
    const FETCH_LIMIT = 100;
    const first = await getReceivedPayments(1, FETCH_LIMIT);
    const all = [...first.data];
    for (let page = 2; page <= first.totalPages; page++) {
      const res = await getReceivedPayments(page, FETCH_LIMIT);
      all.push(...res.data);
    }
    return all.map(mapReceivedPaymentRow) as unknown as Record<string, unknown>[];
  }, []);

  const setField = (key: keyof typeof EMPTY_FORM, value: string | boolean) =>
    setForm((f) => ({ ...f, [key]: value }));

  const formDefaults: Record<string, any> = { ...EMPTY_FORM as Record<string, any>, finYear: activeFinYear ?? "" };
  const isDirty = Object.keys(EMPTY_FORM).some(
    (k) => String((form as Record<string, any>)[k] ?? "") !== String(formDefaults[k] ?? ""),
  );

  const canSave = !!(
    form.companyId &&
    form.projectId &&
    date &&
    form.finYear &&
    form.mode &&
    form.customerName &&
    (form.mode === "Cash" || form.depositBankId) &&
    Number(form.amount) > 0
  );

  const handleReset = () => {
    setForm({ ...EMPTY_FORM, finYear: activeFinYear });
    setBankPickerKey((k) => k + 1);
    setDate(new Date());
    setDocNoPreview("");
  };

  const cancelForm = () => {
    amend.stop();
    setView("list");
    setEditingId(null);
    setForm({ ...EMPTY_FORM, finYear: activeFinYear });
    setBankPickerKey((k) => k + 1);
  };

  // ── Open add form ─────────────────────────────────────────────────────────────
  const openAdd = () => {
    setEditingId(null);
    setForm({ ...EMPTY_FORM, finYear: activeFinYear });
    setBankPickerKey((k) => k + 1);
    setDate(new Date());
    setDocNoPreview("");
    setView("form");
  };

  // ── Open edit dialog ──────────────────────────────────────────────────────────
  // Editable from the list: Draft / Pending, or Approved when not CRM-linked (the server refuses that case and re-queues approval otherwise).
  const canEditReceipt = (p: ReceivedPayment) =>
    rights.canEdit && (p.status === "Draft" || p.status === "Pending" || (p.status === "Approved" && rights.canPostApprove && p.crmBookingId == null));
  const openEdit = (p: ReceivedPayment) => {
    setEditingId(p.id);
    setForm({
      companyId: String(p.companyId ?? ""),
      companyName: p.companyName,
      projectId: String(p.projectId ?? ""),
      projectName: p.projectName,
      finYear: p.finYear ?? "",
      docNo: p.docNo,
      customerName: p.customerName ?? "",
      depositBankId: String(p.depositBankId ?? ""),
      depositBankName: p.depositBankName ?? "",
      mode: p.mode,
      amount: String(p.amount),
      bankName: p.bankName ?? "",
      transactionId: p.transactionId ?? "",
      checkNumber: p.checkNumber ?? "",
      chequeDate: p.chequeDate ?? "",
      isPostDated: !!p.isPostDated,
      remarks: p.remarks ?? "",
      contractId: String((p as { ContractId?: number }).ContractId ?? ""),
    });
    setBankPickerKey((k) => k + 1);
    setDate(p.docDate ? new Date(p.docDate) : new Date());
    setDocNoPreview(p.docNo);
    setView("form");
  };

  // ── Submit ────────────────────────────────────────────────────────────────────
  // Amend (an approved receipt that isn't CRM-linked): the form opens as for an edit; saving raises an amendment.
  const amend = useAmendMode("received-payment", "Received Payment", {
    onRaised: () => {
      setView("list");
      setEditingId(null);
      void loadPayments(currentPage);
    },
  });

  const handleSubmit = async () => {
    if (!form.companyId) {
      toast.warning("Select the company.");
      return;
    }
    if (!form.projectId) {
      toast.warning("Select the project.");
      return;
    }
    if (!form.finYear) {
      toast.warning("Select the financial year.");
      return;
    }
    if (!date) {
      toast.warning("Pick the date the money was received.");
      return;
    }
    if (!form.customerName.trim()) {
      toast.warning("Enter the customer's name.");
      return;
    }
    if (form.mode !== "Cash" && !form.depositBankId) {
      toast.warning("Select the bank it was deposited into.");
      return;
    }
    if (!form.amount || Number(form.amount) <= 0) {
      toast.warning("Enter an amount greater than zero.");
      return;
    }

    setActionLoading(true);
    const payload = {
      RPCompanyName: selectedCompanyLabel || form.companyName,
      RPCompanyId: Number(form.companyId) || null,
      RPReceivedFrom: form.customerName.trim(),
      RPCustomerName: form.customerName.trim(),
      RPProjectName: form.projectName,
      RPProjectId: Number(form.projectId) || null,
      RPDocDate: format(date!, "yyyy-MM-dd"),
      RPFinYear: form.finYear || activeFinYear,
      RPDocTypeId: recDocTypeId,
      RPMode: form.mode,
      RPAmount: Number(form.amount),
      RPBankName: form.bankName || null,
      RPTransactionID: form.transactionId || null,
      RPCheckNumber: form.checkNumber || null,
      RPChequeDate: form.chequeDate || null,
      RPIsPostDated: !!form.isPostDated,
      RPRemarks: form.remarks || null,
      RPDepositBankId: Number(form.depositBankId) || null,
      RPDepositBankName: form.depositBankName || null,
      ContractId: form.contractId ? Number(form.contractId) : null,
    };

    try {
      if (editingId) {
        if (await amend.intercept(editingId, payload)) return;
        await updateReceivedPayment(Number(editingId), payload as any);
        toast.success("Received payment updated");
      } else {
        const created = await addReceivedPayment(payload as any);
        toast.success("Received payment recorded");

        // This Received Payment IS a Customer Loan repayment settling —
        // link it back to the loan (migration 356) the same way Finance >
        // Payment already does for the outgoing directions, so the loan's
        // own Repayment History shows how it was actually paid.
        if (selectedLoanEmi) {
          try {
            const res = await payLoan(selectedLoanEmi.LoanId, {
              receivedPaymentId: created.RPPaymentID,
              emiIds: loanPayMode === "emis" ? selectedLoanEmiIds : undefined,
              lumpSumAmount: loanPayMode === "lumpsum" ? loanLumpSumAmount : undefined,
              paymentDate: format(date!, "yyyy-MM-dd"),
              lateFee: loanLateFee || undefined,
              notes: loanPaymentNotes || `Received via Received Payment — ${payload.RPDocDate}`,
            });
            toast.success(
              res.readyToClose
                ? `All installments settled on ${selectedLoanEmi.LoanNo}. Ref: ${res.paymentRef} — go to Loan Sanction to formally close it.`
                : `Loan repayment settled on ${selectedLoanEmi.LoanNo}. Ref: ${res.paymentRef}`,
            );
            if (res.glPostingWarning) toast.error(res.glPostingWarning);
          } catch (loanErr: any) {
            toast.error(
              `Payment was recorded, but linking it to the loan failed: ${loanErr.message}. Settle it manually from Loan Sanction.`,
            );
          }
        }

        // This Received Payment IS a Bank Loan disbursement — link it back
        // to the loan (migration 401) the same way repayment above does,
        // so the loan-ledger side posts and DisbursedAt reflects a real
        // bank-side record.
        if (disbursingBankLoan) {
          try {
            await disburseLoan(disbursingBankLoan.LoanId, { receivedPaymentId: created.RPPaymentID });
            toast.success(`${disbursingBankLoan.LoanNo} linked — posts to GL when this receipt is approved.`);
            refetchUndisbursedBankLoans();
          } catch (loanErr: any) {
            toast.error(
              `Payment was recorded, but linking it to the loan failed: ${loanErr.message}. Post it manually from Loan Sanction.`,
            );
          }
        }
      }
      setDisbursingBankLoan(null);
      clearLoanEmiLink();
      setView("list");
      setEditingId(null);
      await loadPayments(currentPage);
    } catch {
      toast.error(
        editingId ? "Couldn't update the payment." : "Couldn't save the payment.",
      );
    } finally {
      setActionLoading(false);
    }
  };

  const deletePayment = async (id: string) => {
    try {
      await deleteReceivedPayment(Number(id));
      toast.success("Received payment deleted");
      await loadPayments(currentPage);
    } catch (err: any) {
      toast.error(err?.message || "Couldn't delete the payment.");
    }
  };

  // ── Filtered list ─────────────────────────────────────────────────────────────
  const filtered = payments.filter((p) => {
    const q = search.toLowerCase();
    const matchSearch =
      p.customerName?.toLowerCase().includes(q) ||
      p.receivedFrom.toLowerCase().includes(q) ||
      p.projectName.toLowerCase().includes(q) ||
      p.companyName.toLowerCase().includes(q) ||
      p.docNo.toLowerCase().includes(q) ||
      p.id.includes(q);
    return (
      matchSearch &&
      (filterMode === "All" || p.mode === filterMode) &&
      (filterStatus === "All" || p.status === filterStatus)
    );
  });

  const totalReceived = summary.totalAmount;
  const approved = summary.approvedCount;
  const submitted = summary.pendingCount;

  const stats = [
    {
      label: "Total Received",
      value: fmt(totalReceived),
      sub: "total inbound",
      icon: IndianRupee,
      ring: "ring-foreground/30",
      bg: "bg-primary/10",
      blob: "bg-foreground",
      borderL: "border-l-foreground/40",
      color: "text-foreground",
    },
    {
      label: "Total Entries",
      value: String(totalCount),
      sub: "all records",
      icon: ArrowDownCircle,
      ring: "ring-primary/20",
      bg: "bg-primary/10",
      blob: "bg-primary",
      borderL: "border-l-primary",
      color: "text-primary",
    },
    {
      label: "Cleared",
      value: String(approved),
      sub: "approved",
      icon: CheckCircle2,
      ring: "ring-foreground/30",
      bg: "bg-primary/10",
      blob: "bg-foreground",
      borderL: "border-l-foreground/40",
      color: "text-foreground",
    },
    {
      label: "Submitted",
      value: String(submitted),
      sub: "awaiting approval",
      icon: Clock,
      ring: "ring-amber-500/20",
      bg: "bg-[#ffe2021a]",
      blob: "bg-amber-500",
      borderL: "border-l-amber-500",
      color: "text-amber-500",
    },
  ];

  const needsBankRef = ["Cheque", "Demand Draft", "UPI", "IMPS", "NEFT", "RTGS", "Card"].includes(
    form.mode,
  );
  // Cheque and Demand Draft both capture an instrument number + date.
  const isInstrument = form.mode === "Cheque" || form.mode === "Demand Draft";
  const instrumentLabel = form.mode === "Demand Draft" ? "DD" : "Cheque";

  // ── Print receipt ─────────────────────────────────────────────────────────────
  const handlePrintPayment = (p: ReceivedPayment) => {
    const statusColor: Record<string, string> = {
      Draft: "#64748b",
      Pending: "#d97706",
      Approved: "#059669",
      Rejected: "#dc2626",
    };
    const sColor = statusColor[p.status] ?? "#64748b";

    const field = (label: string, value: string | null | undefined) =>
      value
        ? `<tr>
            <td style="padding:7px 12px;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;letter-spacing:.06em;white-space:nowrap;width:160px;">${label}</td>
            <td style="padding:7px 12px;font-size:13px;font-weight:500;color:#111827;">${value}</td>
           </tr>`
        : "";

    const rows = [
      field("Received From", p.customerName || p.receivedFrom),
      field("Financial Year", p.finYear || "—"),
      field("Company", p.companyName),
      field("Project", p.projectName),
      field("Deposit Bank", p.depositBankName || "—"),
      field("Customer Bank", p.bankName || "—"),
      field(p.mode === "Demand Draft" ? "DD No." : "Cheque No.", p.checkNumber || null),
      field("Transaction ID", p.transactionId || null),
      field("Remarks", p.remarks || null),
    ].join("");

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Receipt — ${p.docNo || ""}</title>
  <style>
    ${DM_SANS_FACE_CSS}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body { font-family: 'DM Sans', 'Segoe UI', Arial, sans-serif; background: #fff; color: #111827; padding: 36px; }
    table { border-collapse: collapse; width: 100%; }
    tr:nth-child(even) { background: #f9fafb; }
    @media print { body { padding: 16px; } }
  </style>
</head>
<body>
  <div style="display:flex;justify-content:space-between;align-items:flex-start;padding-bottom:16px;border-bottom:2px solid #10b981;margin-bottom:20px;">
    <div>
      <div style="font-size:18px;font-weight:800;color:#111827;">${p.companyName || "—"}</div>
      <div style="font-size:13px;font-weight:600;font-family:monospace;color:#6b7280;margin-top:2px;">${p.docNo || ""}</div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:20px;font-weight:800;color:#10b981;letter-spacing:-0.5px;">RECEIPT</div>
      <div style="margin-top:6px;">
        <span style="padding:3px 10px;border-radius:999px;font-size:11px;font-weight:700;background:${sColor}18;color:${sColor};border:1px solid ${sColor}40;">${printStatusLabel(p.status)}</span>
      </div>
      <div style="font-size:11px;color:#6b7280;margin-top:4px;">${p.docDate ? new Date(p.docDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : ""}</div>
    </div>
  </div>
  <div style="margin-bottom:20px;padding:16px 20px;background:#f0fdf4;border-radius:10px;border:1px solid #bbf7d0;display:flex;align-items:center;justify-content:space-between;">
    <div>
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:#6b7280;margin-bottom:2px;">Amount Received</div>
      <div style="font-size:28px;font-weight:800;color:#10b981;font-family:monospace;">+${fmt(p.amount)}</div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.1em;color:#6b7280;margin-bottom:2px;">Mode</div>
      <div style="font-size:15px;font-weight:700;color:#111827;">${p.mode}</div>
    </div>
  </div>
  <div style="border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;">
    <table><tbody>${rows}</tbody></table>
  </div>
  <div style="margin-top:32px;padding-top:12px;border-top:1px solid #e5e7eb;display:flex;justify-content:space-between;font-size:11px;color:#9ca3af;">
    <span>Generated by CivilierERP</span>
    <span>Printed: ${new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</span>
  </div>
</body>
</html>`;

    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, "_blank", "width=800,height=680");
    if (!win) {
      URL.revokeObjectURL(url);
      return;
    }
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    printWhenFontsReady(win);
  };

  return (
    <>
      <Breadcrumbs items={["Dashboard", "Finance", "Received Payments"]} />
      <SheetShell
        eyebrow="CivilierERP · Finance"
        title="Received payments"
        subtitle="All inbound payments received from clients & customers"
        action={
          view === "list" ? (
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {rights.canCreate && (
                <Button
                  onClick={openAdd}
                  className="shrink-0 bg-foreground text-card hover:bg-foreground/85 font-heading font-semibold uppercase tracking-[0.1em] text-[0.625rem] px-3 sm:px-4 py-2 h-auto"
                >
                  <Plus size={13} className="sm:mr-1" />
                  <span className="hidden sm:inline">New receipt</span>
                </Button>
              )}
              <ExportMenu
                data={payments as unknown as Record<string, unknown>[]}
                fetchData={fetchAllPaymentsForExport}
                columns={EXPORT_COLUMNS}
                title="Received Payments"
                filename="received-payments"
                disabled={apiLoading || payments.length === 0 || !rights.canExport}
              />
              <button
                onClick={() => loadPayments(1)}
                className="flex items-center gap-1.5 px-2.5 sm:px-3 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-foreground border border-foreground hover:bg-primary/10 transition-colors"
              >
                <RefreshCw size={13} />
                <span className="hidden sm:inline">Refresh</span>
              </button>
            </div>
          ) : undefined
        }
      >

        {view === "list" && <>
        <ReceivedPaymentList
          payments={payments}
          filtered={filtered}
          stats={stats}
          apiLoading={apiLoading}
          search={search}
          setSearch={setSearch}
          filterMode={filterMode}
          setFilterMode={setFilterMode}
          filterStatus={filterStatus}
          setFilterStatus={setFilterStatus}
          currentPage={currentPage}
          totalPages={totalPages}
          totalCount={totalCount}
          PAGE_SIZE={PAGE_SIZE}
          loadPayments={loadPayments}
          canEditReceipt={canEditReceipt}
          openEdit={openEdit}
          deletePayment={deletePayment}
          setViewingPayment={setViewingPayment}
          rights={rights}
        />
        </>}

        {/* ── Inline Add / Edit Form ──────────────────────────────────────────── */}
        {view === "form" && (
          <div onKeyDown={preventEnterSubmit} style={{ border: "1px solid hsl(var(--foreground))", background: "hsl(var(--card))" }}>
            {/* Form header */}
            <div className="flex items-center gap-3 px-5 sm:px-6 py-3.5" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
              <button
                onClick={cancelForm}
                className="flex items-center gap-1.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground hover:text-foreground transition-colors"
              >
                <ArrowLeft size={14} />
                <span className="hidden sm:inline">Back</span>
              </button>
              <span className="h-4 w-px" style={{ background: "hsl(var(--border))" }} />
              <h2 className="font-heading text-sm font-bold text-foreground">{editingId ? "Edit receipt" : "New receipt"}</h2>
            </div>

          <div className="px-5 sm:px-6 py-6">
            {/* ── Two-column layout: form left, calendar right ── */}
            <div className="grid grid-cols-1 gap-8">
              {/* LEFT — form fields */}
              <div className="space-y-5">
                {/* Row 1: Company + Project */}
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <FieldLabel required>Company</FieldLabel>
                    <Select
                      value={form.companyId}
                      onValueChange={(v) => {
                        const co = companies.find((c) => String(c.id) === v);
                        setForm((f) => ({
                          ...f,
                          companyId: v,
                          companyName: co?.label ?? "",
                          projectId: "",
                          projectName: "",
                          depositBankId: "",
                          depositBankName: "",
                        }));
                      }}
                    >
                      <SelectTrigger className="h-9 text-sm">
                        <SelectValue placeholder="Select company…" />
                      </SelectTrigger>
                      <SelectContent>
                        {companies.map((c) => (
                          <SelectItem key={c.id} value={String(c.id)}>
                            {c.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <FieldLabel required>Project</FieldLabel>
                    <Select
                      value={form.projectId}
                      onValueChange={(v) => {
                        const proj = filteredProjects.find(
                          (p) => String(p.id) === v,
                        );
                        setForm((f) => ({
                          ...f,
                          projectId: v,
                          projectName: proj?.label ?? "",
                        }));
                      }}
                    >
                      <SelectTrigger className="h-9 text-sm">
                        <SelectValue placeholder="Select project…" />
                      </SelectTrigger>
                      <SelectContent>
                        {filteredProjects.map((p) => (
                          <SelectItem key={p.id} value={String(p.id)}>
                            {p.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <LoanLinkSection
                  form={form}
                  editingId={editingId}
                  loanEmiOptions={loanEmiOptions}
                  loanEmisLoading={loanEmisLoading}
                  selectedLoanEmi={selectedLoanEmi}
                  selectedLoanEmiIds={selectedLoanEmiIds}
                  handleLoanEmiSelect={handleLoanEmiSelect}
                  clearLoanEmiLink={clearLoanEmiLink}
                  loanPayMode={loanPayMode}
                  setLoanPaymentDetailsOpen={setLoanPaymentDetailsOpen}
                  undisbursedBankLoans={undisbursedBankLoans}
                  undisbursedBankLoansLoading={undisbursedBankLoansLoading}
                  disbursingBankLoan={disbursingBankLoan}
                  setDisbursingBankLoan={setDisbursingBankLoan}
                  handleSelectBankLoanDisbursement={handleSelectBankLoanDisbursement}
                />

                <ReceiptPartySection
                  form={form}
                  setForm={setForm}
                  setField={setField}
                  date={date}
                  setDate={setDate}
                  banks={banks}
                  depositBanks={depositBanks}
                  contracts={contracts}
                  customers={customers}
                  finYearOptions={finYearOptions}
                />

                <ReceiptAmountSection
                  form={form}
                  setField={setField}
                  date={date}
                  editingId={editingId}
                  activeFinYear={activeFinYear}
                  bankPickerKey={bankPickerKey}
                  docNoLoading={docNoLoading}
                  docNoPreview={docNoPreview}
                  instrumentLabel={instrumentLabel}
                  isInstrument={isInstrument}
                  needsBankRef={needsBankRef}
                  recDocTypeId={recDocTypeId}
                  refreshDocNo={refreshDocNo}
                />
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between px-4 sm:px-6 py-3 sm:py-4" style={{ borderTop: "1px solid hsl(var(--foreground))" }}>
            <p className="text-[0.6875rem] text-muted-foreground hidden sm:block">
              {canSave
                ? <span className="text-foreground font-medium">Ready to save</span>
                : "Fill in the required fields to save"}
            </p>
            <div className="flex items-center gap-2 sm:ml-auto">
              <button
                onClick={handleReset}
                disabled={!isDirty && !editingId}
                className="flex-1 sm:flex-none px-4 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] border border-foreground/40 text-muted-foreground hover:text-foreground hover:border-foreground transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5"
              >
                <RotateCcw size={12} />
                {editingId ? "Cancel" : "Reset"}
              </button>
              <button
                onClick={handleSubmit}
                disabled={!canSave || actionLoading}
                className="flex-1 sm:flex-none px-5 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] bg-foreground text-card border border-foreground hover:bg-foreground/85 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-2 transition-opacity whitespace-nowrap"
              >
                {actionLoading ? (
                  <span className="w-3.5 h-3.5 border-2 border-current/30 border-t-current rounded-full animate-spin" />
                ) : editingId ? (
                  <Check size={14} />
                ) : (
                  <Plus size={14} />
                )}
                {actionLoading ? "Saving…" : editingId ? "Update receipt" : "Save receipt"}
              </button>
            </div>
          </div>
          </div>
        )}
      </SheetShell>

      <LoanPaymentDetailsDialog
        loanPaymentDetailsOpen={loanPaymentDetailsOpen}
        setLoanPaymentDetailsOpen={setLoanPaymentDetailsOpen}
        selectedLoanEmi={selectedLoanEmi}
        loanSiblingEmis={loanSiblingEmis}
        selectedLoanEmiIds={selectedLoanEmiIds}
        toggleLoanEmiSelected={toggleLoanEmiSelected}
        loanPayMode={loanPayMode}
        setLoanPayMode={setLoanPayMode}
        loanLumpSumAmount={loanLumpSumAmount}
        setLoanLumpSumAmount={setLoanLumpSumAmount}
        loanLateFee={loanLateFee}
        setLoanLateFee={setLoanLateFee}
        loanPaymentNotes={loanPaymentNotes}
        setLoanPaymentNotes={setLoanPaymentNotes}
        loanOutstandingTotal={loanOutstandingTotal}
        setForm={setForm}
      />

      {/* ── View Receipt Modal ───────────────────────────────────────────────── */}
      <ReceiptViewModal
        viewingPayment={viewingPayment}
        setViewingPayment={setViewingPayment}
        detailTab={detailTab}
        setDetailTab={setDetailTab}
        postingData={postingData}
        postingLoading={postingLoading}
        banks={banks}
        crmProjectBanks={crmProjectBanks}
        currentPage={currentPage}
        loadPayments={loadPayments}
        openEdit={openEdit}
        handlePrintPayment={handlePrintPayment}
        rights={rights}
        amend={amend}
      />
      {amend.dialog}
    </>
  );
}