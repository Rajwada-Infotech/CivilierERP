import { SearchableNativeSelect } from "@/components/SearchableNativeSelect";
import { useLiveData } from "@/hooks/useLiveData";
import { autoPostKey, autoPostUrl, nextEntryToAutoPost } from "./paymentAutoPost";
import React from "react";
import { printPayment, downloadPaymentPdf } from "@/utils/paymentDocument";
import { useState, useCallback, useEffect, useMemo } from "react";
import { useSearchParams, useLocation } from "react-router-dom";
import { usePageRights } from "@/hooks/usePageRights";
import { useDraftForm, preventEnterSubmit, wasPageReloaded } from "@/hooks/useDraftForm";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell } from "@/components/sheet/Sheet";
import { useTheme, isLightTheme } from "@/contexts/ThemeContext";
import { useTds } from "@/contexts/TdsContext";
import { Button } from "@/components/ui/button";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getPayments,
  getPaymentById,
  addPayment,
  updatePayment,
  deletePayment,
  getPaymentChain,
} from "@/api/newPaymentApi";
import type { PaymentChainResponse, PaymentChainItem, DisplayStatus } from "@/api/newPaymentApi";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { getOABalanceByRef, getOAAdjustmentsForInvoice, type OAInvoiceAdjustment } from "@/api/onAccountApi";
import { getPaymentReasonOptions } from "@/api/paymentReasonApi";
import { getCompanyById } from "@/api/enterpriseApi";
import type { CompanyDetail } from "@/api/enterpriseApi";
import { ExportMenu } from "@/components/ExportMenu";
import { toast } from "sonner";
import { formatINR as formatINRWhole } from "@/utils/formatCurrency";

// A payment is recorded to the paisa (₹29.50), so this page shows it that way everywhere — the list used to round it to
// ₹30 while the posting view showed ₹29.50. Same fix as the Journal Voucher page.
const formatINR = (value: unknown, options?: { decimals?: number }) => formatINRWhole(value, { decimals: 2, ...options });
import {
  Banknote,
  CheckCircle2,
  ArrowLeft,
  Plus,
  RotateCcw,
  Check,
  Edit,
  Trash2,
  AlertCircle,
  FileText,
  ChevronDown,
  Receipt,
  Building2,
  FolderKanban,
  CalendarDays,
  Landmark,
  Wallet,
  Link2,
  X,
  TrendingUp,
  Truck,
  Hash,
  BookOpen,
  CalendarClock,
  AlertTriangle,
  Search,
  RefreshCw,
  History,
  Users,
  Layers,
} from "lucide-react";
import { useAmendMode } from "@/components/amendment/useAmendMode";
import { useApprovalTrailsBulk } from "@/hooks/useApprovalTrailsBulk";
import { computeGrnNetWithTerms } from "@/pages/material/ExpenseBooking/helpers";

// ─── Extracted modules (types, constants, API helpers, sub-components) ────────
import type {
  DbPayment,
  BankOption,
  ExpenseOption,
  PaymentRecord,
  ChainSummary,
  BookingFilters,
  GRNRef,
  MergedInvoiceSelection,
  ReissueCtx,
} from "./payment/types";
import { PAYMENT_MODES } from "./payment/types";
import { EXPORT_COLUMNS } from "./payment/constants";
import {
  fetchBankOptions,
  bankNameFromIfsc,
  normaliseExpenseOptions,
  fetchExpenseDetail,
  fetchExpenseGRNs,
  fetchPaymentSummary,
  fetchWorkDoneById,
  fetchCompanyOptions,
  fetchProjectOptions,
  fetchSupplierOptions,
  fetchFinYearOptions,
  PARTY_TYPE_LABELS,
} from "./payment/api";
import { blankForm, dbToRecord } from "./payment/formHelpers";
import { Field, SectionHeader, ReadOnlyField, AutoFillBanner } from "./payment/components/FormFields";
import { FilterBar } from "./payment/components/FilterBar";
import { ExpenseBookingPicker } from "./payment/components/ExpenseBookingPicker";
import { ModeInfoBanner } from "./payment/components/ModeInfoBanner";
import { ChequePanel } from "./payment/components/ChequePanel";
import { DigitalRefPanel } from "./payment/components/DigitalRefPanel";
import { CardPanel } from "./payment/components/CardPanel";
import { PaymentDetailModal } from "./payment/components/PaymentDetailModal";
import { PaymentList } from "./payment/components/PaymentList";
import { ExpenseHeadAllocationEditor } from "@/pages/material/ExpenseBooking/ExpenseHeadAllocationEditor";
import { getUndisbursedLoans, postLoanToGL, type UndisbursedLoan } from "@/api/loanSanctionApi";
import { computePaymentStatus, deriveBillStatus, resolveOutstanding } from "./payment/partialPayment";
import { previewOAAdjustment } from "@/api/onAccountAdjustment";
import { getPayableJVLines, type PayableJVLine } from "@/api/journalVoucherApi";
import { DateInput } from "@/components/ui/date-input";
import { BodyPortal } from "@/components/ui/body-portal";

// Same helper ReceivedPayment.tsx uses to compare company names for the
// bank-company scoping filter below — tolerant of casing/whitespace so
// "ABC Test Company " and "abc test company" still match.
const normalizeCompanyName = (value: string | null | undefined) =>
  String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

// ─── Main component ───────────────────────────────────────────────────────────

const Payment: React.FC = () => {
  const rights = usePageRights("new-payment");
  const { theme } = useTheme();
  const { tdsRecords } = useTds();
  const isDark = !isLightTheme(theme);
  const queryClient = useQueryClient();
  const location = useLocation();
  const [page, setPage] = useState(1);
  const [supplierFilter, setSupplierFilter] = useState("");
  const [companyFilter, setCompanyFilter] = useState(""); // stores numeric ID for display
  const [companyNameFilter, setCompanyNameFilter] = useState(""); // stores label for backend
  const [projectFilter, setProjectFilter] = useState("");
  const [finYearFilter, setFinYearFilter] = useState("");
  const [docNumberFilter, setDocNumberFilter] = useState("");
  const [chequeNoFilter, setChequeNoFilter] = useState("");
  // Payment Date range (np.PDate) — was a single exact-match date filter,
  // now a From/To range for a more useful list-view search.
  const [dateFromFilter, setDateFromFilter] = useState("");
  const [dateToFilter, setDateToFilter] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  // Direct Expense Payment (migration 303) — a payment mode with no linked
  // invoice/party, paid straight against one or more Expense Heads instead.
  const [showExpenseHeadPayment, setShowExpenseHeadPayment] = useState(false);
  // TDS (migration 304) — live-checked against the chosen Payee/Party for a
  // direct (no invoice linked) payment. An invoice-linked payment always
  // inherits its invoice's own snapshot server-side instead — no dropdown.
  const [tdsEligibility, setTdsEligibility] = useState<{ tdsApplicable: boolean; thresholdMet: boolean; cumulativeAmount: number; singleBillThreshold?: number; yearlyThreshold?: number } | null>(null);
  // Live preview of what an invoice-linked payment will inherit/enforce —
  // calls the exact same resolver the save itself uses, so this can never
  // disagree with what actually happens on save.
  const [invoiceTdsPreview, setInvoiceTdsPreview] = useState<{
    blocked: boolean; message?: string; eligible: boolean; thresholdMet: boolean;
    tdsAmount: number; tdsNature?: string | null; tdsName?: string | null; tdsPercentage?: number | null;
  } | null>(null);
  const PAGE_SIZE = 20;

  const [view, setView] = useState<"list" | "form">("list");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useDraftForm<Omit<PaymentRecord, "id">>(
    "finance-payment",
    blankForm(),
    { skip: editingId !== null },
  );
  const [saving, setSaving] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  // Re-issue (bounced cheque replacement) context
  const [reissueCtx, setReissueCtx] = useState<ReissueCtx | null>(null);
  const [bounceCharge, setBounceCharge] = useState<string>("");
  const [viewingRec, setViewingRec] = useState<PaymentRecord | null>(null);
  const [viewingCompanyDetail, setViewingCompanyDetail] =
    useState<CompanyDetail | null>(null);
  const [viewingChain, setViewingChain] = useState<ChainSummary | null>(null);
  const [viewingGrnTotal, setViewingGrnTotal] = useState<number>(0);
  const [viewingOaBalance, setViewingOaBalance] = useState<number>(0);
  const [paymentChainData, setPaymentChainData] = useState<PaymentChainResponse | null>(null);
  const [loadingChain, setLoadingChain] = useState(false);
  const [detailTab, setDetailTab] = useState<"details" | "chain" | "posting">("details");
  const [pmtPostingData, setPmtPostingData] = useState<any | null>(null);
  const [pmtPostingLoading, setPmtPostingLoading] = useState(false);
  const [pmtPosting, setPmtPosting] = useState(false);
  const [pmtPostingError, setPmtPostingError] = useState<string | null>(null);
  // Entries whose auto-post failed. They are NOT tried again by themselves - doing so looped at network speed
  // (every failure re-ran the effect, which posted the same entry again), and under a rate limit that storm
  // locked everyone out. "Retry" below clears this and posts once more, on request.
  const [pmtPostFailed, setPmtPostFailed] = useState<Set<string>>(new Set());
  const [formChainData, setFormChainData] = useState<PaymentChainResponse | null>(null);
  const [loadingFormChain, setLoadingFormChain] = useState(false);
  // Known totalPaid injected by "Pay Remaining" — overrides stale opt.totalPaid from DB
  const [formKnownTotalPaid, setFormKnownTotalPaid] = useState<number | null>(null);
  // Same pattern, for TDS: set from the freshly-fetched invoice detail at
  // selection time (handleExpenseSelect), so the Invoice Balance card and
  // Payment Breakdown panel read a guaranteed-current value instead of
  // expenseOptions.find(...).tdsAmount — that list is a react-query cache
  // fetched once per page load and not necessarily current if the linked
  // invoice's TDS changed since.
  const [formKnownTdsAmount, setFormKnownTdsAmount] = useState<number | null>(null);
  // Live remaining from payment-summary (excludes bounced) — used in partial payment panel
  const [formLiveRemaining, setFormLiveRemaining] = useState<number | null>(null);
  // On Account balance for the selected invoice's party
  const [oaBalance, setOaBalance] = useState<number>(0);
  // "Use on-account balance for this payment" checkbox — defaults to true
  // (preserves the existing auto-apply-at-approval behavior); unchecking
  // keeps the party's balance untouched (OASkipAutoApply on save).
  const [useOnAccountBalance, setUseOnAccountBalance] = useState(false);
  // Context injected from the On A/C Adjustment page
  const [oaAdjustCtx, setOaAdjustCtx] = useState<{
    partyId: number; partyName: string; partyTypeCode: string; availableBalance: number; sourceDocNo: string;
    invoiceDocNo?: string | null; invoiceRemaining?: number | null;
  } | null>(null);

  // Open the detail modal and eagerly fetch the company logo
  const openViewRec = async (rec: PaymentRecord) => {
    setViewingRec(rec);
    setViewingCompanyDetail(null);
    setViewingChain(null);
    setViewingGrnTotal(0);
    setViewingOaBalance(0);
    setPaymentChainData(null);
    setDetailTab("details");
    setPmtPostingData(null);
    const matched = companyOptions.find(
      (c) => c.label === rec.company || String(c.id) === rec.company,
    );
    if (matched) {
      try {
        const detail = await getCompanyById(Number(matched.id));
        setViewingCompanyDetail(detail);
      } catch {
        /* logo not critical */
      }
    }
    if (rec.expenseId) {
      fetchPaymentSummary(rec.expenseId)
        .then(setViewingChain)
        .catch(() => {});
      // Fetch GRN breakdown to get GST-inclusive total (bypasses stale ENetAmount in payment-summary)
      fetchWithAuth(`/api/expense-booking/${rec.expenseId}`)
        .then((r) => r.ok ? r.json() : null)
        .then(async (eb: any) => {
          if (eb?.ESourceType === "GRN" && eb?.ESourceId) {
            const br = await fetchWithAuth(`/api/grns/${eb.ESourceId}/gst-breakdown`);
            if (br.ok) {
              const bd = await br.json();
              const total = bd?.totals?.totalInclGST ?? 0;
              if (total > 0) setViewingGrnTotal(total);
            }
          }
        })
        .catch(() => {});
    }
    if (rec.expenseRef) {
      setLoadingChain(true);
      getPaymentChain(rec.expenseRef)
        .then(setPaymentChainData)
        .catch(() => {})
        .finally(() => setLoadingChain(false));
      getOABalanceByRef(rec.expenseRef)
        .then((b) => setViewingOaBalance(b.balance ?? 0))
        .catch(() => {});
    }
  };

  // Reopen the form view if a draft was restored from localStorage — but
  // only on an actual browser reload, not a plain in-app navigation (e.g.
  // clicking "Payment" in the sidebar remounts this component too; without
  // this check, an old leftover draft would hijack that link into always
  // opening the form instead of the list).
  useEffect(() => {
    if (!wasPageReloaded()) return;
    if (form.paymentName || form.paidTo || form.amount || form.notes) {
      setView("form");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Fetch payment posting data when posting tab opens — also needed on the
  // Payment Chain tab for a direct payment (no expenseRef, no JVLineId
  // settlement): its own GL posting still gets a real voucher number
  // (VoucherNo on the journal header, /:id/posting's jvNo), which is what
  // actually showed as "JV-2026-00115" for a standalone TDS payment like
  // PAY-2026-00286 — a different thing from JVLineId/jvNo (a payment
  // settling someone ELSE's Journal Voucher line).
  useEffect(() => {
    if ((detailTab !== "posting" && detailTab !== "chain") || !viewingRec?.id) return;
    setPmtPostingLoading(true);
    setPmtPostingData(null);
    setPmtPostFailed(new Set());
    setPmtPostingError(null);
    const url = viewingRec.expenseRef
      ? `/api/new-payment/chain-posting/${encodeURIComponent(viewingRec.expenseRef)}`
      : `/api/new-payment/${viewingRec.id}/posting`;
    fetchWithAuth(url)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setPmtPostingData(d ?? null))
      .catch(() => setPmtPostingData(null))
      .finally(() => setPmtPostingLoading(false));
  }, [detailTab, viewingRec?.id, viewingRec?.expenseRef]);

  // Auto-post as soon as posting data has loaded — no manual "Post to GL"
  // click. Entries post one at a time (posting the next only after the
  // current one resolves, via re-running whenever pmtPostingData changes)
  // rather than all at once, since each hits the same doc-number lock.
  useEffect(() => {
    if (detailTab !== "posting" || pmtPostingLoading || pmtPosting) return;
    // Posting is a write: the server refuses it (403) for anyone without the Create right on Payments. Someone who
    // can only look at a payment must not fire it at all - it used to be refused, tried again, refused again...
    if (!rights.canCreate) return;
    const entries: any[] = pmtPostingData?.entries ?? [];
    // Debit Notes (routes/debitNote.js) post themselves immediately on save
    // — there's no /:id/post-to-gl for a debit note id, so this loop must
    // never try to "auto-post" one the way it does payments/bounce charges.
    const next = nextEntryToAutoPost(entries, pmtPostFailed);
    if (!next) return;
    const failKey = autoPostKey(next);
    const url = autoPostUrl(next);
    setPmtPosting(true);
    setPmtPostingError(null);
    fetchWithAuth(url, { method: "POST" })
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body?.error ?? "Couldn't post this payment to the ledger.");
        setPmtPostingData((prev: any) => ({
          ...prev,
          entries: prev.entries.map((e: any) =>
            e.pmtId === next.pmtId && e.type === next.type
              ? { ...e, isPosted: true, jvNo: body.jvNo }
              : e,
          ),
        }));
      })
      .catch((err: any) => {
        setPmtPostingError(err.message ?? "Couldn't post this payment to the ledger.");
        setPmtPostFailed((prev) => new Set(prev).add(failKey));
      })
      .finally(() => setPmtPosting(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailTab, pmtPostingLoading, pmtPostingData, pmtPosting, pmtPostFailed, rights.canCreate]);

  // Deep-link support — Trial Balance drill-down (Level 3) navigates here as
  // /payments?view=<PPaymentID>, so this payment's receipt should open
  // automatically in view mode, regardless of which page it's on.
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const viewId = searchParams.get("view");
    if (!viewId) return;
    const id = parseInt(viewId, 10);
    // Number.isFinite(0) === true — the existing isFinite guard doesn't catch
    // ?view=0. Add > 0 so an invalid id never fires a real API request.
    if (!Number.isFinite(id) || id <= 0) {
      // Invalid param — clear it immediately without making any API call.
      searchParams.delete("view");
      setSearchParams(searchParams, { replace: true });
      return;
    }
    // Clear the param synchronously before the async fetch.
    searchParams.delete("view");
    setSearchParams(searchParams, { replace: true });
    getPaymentById(id)
      .then((row) => {
        if (row) openViewRec(dbToRecord(row));
        else toast.error(`Payment #${id} no longer exists — it may have been deleted. Refresh the list.`);
      })
      .catch(() => toast.error("Couldn't load the linked payment."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.get("view")]);

  // Detect On A/C Adjustment context passed from OnAccountAdjustment page
  useEffect(() => {
    const oa = (location.state as any)?.oaAdjust;
    if (!oa?.partyId) return;
    setOaAdjustCtx(oa);
    setOaBalance(oa.availableBalance ?? 0);
    setView("form");
    // Pre-fill the supplier/contractor name so the user doesn't have to type it
    setForm((prev) => ({
      ...prev,
      paidTo: oa.partyName ?? prev.paidTo,
    }));
    window.history.replaceState({}, "", location.pathname);
  }, []);

  // Detect bounce re-issue context passed from BRS page
  useEffect(() => {
    const ri = (location.state as any)?.reissue;
    if (!ri?.replacesPaymentId) return;
    setReissueCtx(ri);
    setBounceCharge("");
    setView("form");
    window.history.replaceState({}, "", location.pathname);

    // Fetch the full original payment record to pre-fill all fields
    fetchWithAuth(`/api/new-payment/${ri.replacesPaymentId}`)
      .then((r) => r.ok ? r.json() : null)
      .then((data: any) => {
        if (!data) return;
        setForm((prev) => ({
          ...prev,
          paymentName: data.PPaymentName ?? ri.paymentName ?? prev.paymentName,
          amount:      data.PAmount      != null ? parseFloat(data.PAmount) : (ri.amount ?? prev.amount),
          expenseRef:  data.PExpenseRef  ?? ri.expenseRef  ?? prev.expenseRef,
          company:     data.PCompanyName ?? data.PCompany  ?? ri.company    ?? prev.company,
          project:     data.PProjectName ?? data.PProject  ?? ri.project    ?? prev.project,
          projectSite: data.PProjectName ?? data.PProject  ?? ri.project    ?? prev.projectSite,
          bankId:      data.PBankID      ?? ri.bankId      ?? prev.bankId,
          paidTo:      data.PSupplierName ?? prev.paidTo,
          supplierContact: data.PSupplierContact ?? prev.supplierContact,
          docType:     data.PDocType     ?? prev.docType,
        }));
      })
      .catch(() => {
        // Fallback to the BRS-provided summary if the fetch fails
        setForm((prev) => ({
          ...prev,
          paymentName: ri.paymentName ?? prev.paymentName,
          amount:      ri.amount      ?? prev.amount,
          expenseRef:  ri.expenseRef  ?? prev.expenseRef,
          company:     ri.company     ?? prev.company,
          project:     ri.project     ?? prev.project,
          bankId:      ri.bankId      ?? prev.bankId,
        }));
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  // Print / Generate PDF — both render the shared letterhead document
  // (paymentDocument.ts -> letterheadDocument.ts), so the two always match.
  const handlePrintPayment = (
    rec: PaymentRecord,
    companyDetail: CompanyDetail | null,
    chain: ChainSummary | null = null,
  ) => {
    printPayment(rec, companyDetail, chain);
  };

  const handleGeneratePdfPayment = async (
    rec: PaymentRecord,
    companyDetail: CompanyDetail | null,
    chain: ChainSummary | null = null,
  ) => {
    const toastId = toast.loading("Generating PDF...");
    try {
      await downloadPaymentPdf(rec, companyDetail, chain);
      toast.success("PDF downloaded", { id: toastId });
    } catch {
      toast.error("Couldn't generate PDF", { id: toastId });
    }
  };
  const [loadingExpense, setLoadingExpense] = useState(false);
  const [syncingBalances, setSyncingBalances] = useState(false);
  const [linkedGRNs, setLinkedGRNs] = useState<GRNRef[]>([]);
  const [grnGstBreakdown, setGrnGstBreakdown] = useState<{
    items: {
      itemName: string;
      hsnCode: string;
      gstPercent: number;
      receivedQty: number;
      totalAmountInclGST: number;
      baseAmount: number;
      cgstRate: number;
      cgstAmount: number;
      sgstRate: number;
      sgstAmount: number;
      gstAmount: number;
    }[];
    totals: {
      totalBase: number;
      totalCGST: number;
      totalSGST: number;
      totalGST: number;
      totalInclGST: number;
    };
  } | null>(null);
  const [oaAdjustmentsForInvoice, setOaAdjustmentsForInvoice] = useState<
    OAInvoiceAdjustment[]
  >([]);
  const [, setSupplierBookingFilter] = useState("");
  const [bookingFilters, setBookingFilters] = useState<BookingFilters>({
    company: "",
    project: "",
    year: "",
    supplier: "",
  });

  // ── Queries ────────────────────────────────────────────────────────────────

  const {
    data: dbData,
    isLoading,
    isError,
    error: loadError,
    refetch: refetchPayments,
  } = useQuery({
    queryKey: [
      "payments",
      page,
      supplierFilter,
      companyNameFilter,
      projectFilter,
      finYearFilter,
      docNumberFilter,
      chequeNoFilter,
      dateFromFilter,
      dateToFilter,
    ],
    queryFn: () =>
      getPayments(
        page,
        PAGE_SIZE,
        supplierFilter,
        companyNameFilter,
        projectFilter,
        finYearFilter,
        docNumberFilter,
        "",
        "",
        "",
        "",
        dateFromFilter,
        dateToFilter,
        chequeNoFilter,
      ),
    staleTime: 0,
  });

  const { data: banks = [] } = useQuery<BankOption[]>({
    queryKey: ["bank-options-payment"],
    queryFn: fetchBankOptions,
  });

  // ── Banks scoped to the selected company ────────────────────────────────
  // Same convention ReceivedPayment.tsx already uses: a bank with no
  // company tagged is shared across every company, so it stays in the
  // list regardless; one tagged to a DIFFERENT company is hidden. Falls
  // back to the full list if the filter would otherwise leave nothing to
  // pick — better an unscoped dropdown than a dead end.
  const filteredBanks = useMemo(() => {
    let list = banks;
    if (form.company) {
      const selected = normalizeCompanyName(form.company);
      const matched = banks.filter((b) => {
        const bankCompany = normalizeCompanyName(b.companyName);
        return !bankCompany || bankCompany === selected;
      });
      list = matched.length > 0 ? matched : banks;
    }
    // The bank already saved on this record must always stay selectable,
    // even if it's tagged to a different company than the one currently
    // chosen (e.g. loading an existing payment created under a different
    // company context). Otherwise the <select> silently renders as
    // unselected — its value matches no option — and Save then fails
    // trying to write a NULL bank name for a bank that IS actually set,
    // just invisible to this filtered list. Found live: a CRM refund's
    // payment voucher (PCompany="ABC TEST COMPANY") had PBankID pointing
    // at a bank tagged to "Civilier Construction Pvt Ltd".
    if (form.bankId != null && !list.some((b) => String(b.id) === String(form.bankId))) {
      const current = banks.find((b) => String(b.id) === String(form.bankId));
      if (current) list = [current, ...list];
    }
    return list;
  }, [banks, form.company, form.bankId]);

  const { data: enterprises = [] } = useQuery<{ id: number; label: string }[]>({
    queryKey: ["company-options-payment-filter"],
    queryFn: fetchCompanyOptions,
  });

  // Companies fetched with business_type=C from enterprise table
  const companyOptions = enterprises;

  // ── Contract source ─────────────────────────────────────────────────────────
  const [selectedContract, setSelectedContract] = useState<any | null>(null);

  // TDS eligibility — live-checked against the chosen Payee/Party for a
  // direct (no invoice linked) payment. Reuses the same generic endpoint
  // the Invoice form uses (AccountHeadMaster eligibility isn't module-
  // specific — Payee/Party here is the exact same Supplier/Contractor
  // master row an Invoice's supplier resolves to).
  useEffect(() => {
    // An invoice-linked payment inherits the invoice's TDS; everything else — a
    // direct payment, a standalone advance, or a Contract advance — picks its own.
    // A payment settling a Journal Voucher line (jvLineId) is a third case: TDS,
    // if any, was already withheld when the JV itself was posted, so this
    // payment must not ask for (or apply) TDS of its own — see the matching
    // fix in backend/routes/newPayment.js.
    // A merged payment (migration 501) is the same "already handled, don't
    // ask again" case as a plain invoice-linked payment — see the matching
    // guard in validate() above.
    if ((form.expenseRef && !selectedContract) || form.jvLineId || form.mergedInvoices.length > 0 || !form.partyId || !form.company) {
      setTdsEligibility(null);
      return;
    }
    const companyIdNum = companyOptions.find((c) => c.label === form.company)?.id;
    if (!companyIdNum) {
      setTdsEligibility(null);
      return;
    }
    let cancelled = false;
    const qs = new URLSearchParams({
      supplierId: String(form.partyId),
      companyId: String(companyIdNum),
      amount: String(form.amount || 0),
    });
    if (form.date) qs.set("date", form.date);
    fetchWithAuth(`/api/expense-booking/tds-eligibility?${qs.toString()}`)
      .then((r) => r.json().catch(() => null))
      .then((data) => {
        if (!cancelled) setTdsEligibility(data);
      })
      .catch(() => {
        if (!cancelled) setTdsEligibility(null);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.expenseRef, selectedContract, form.partyId, form.company, form.amount, form.date, companyOptions]);

  // TDS field for payments that aren't linked to an invoice (direct payment,
  // standalone advance, Contract advance). Shown once the party is TDS-applicable;
  // when it can't be shown, say why instead of leaving the option silently absent.
  // The ₹30k/₹1L threshold itself is enforced server-side on save.
  const renderTdsField = () => {
    if (!form.partyId) return null;
    if (!form.company) {
      return (
        <Field label="TDS">
          <p className="text-[0.6875rem] text-muted-foreground pt-2">Select the company to check TDS for this party.</p>
        </Field>
      );
    }
    if (!tdsEligibility) return null;
    if (!tdsEligibility.tdsApplicable) {
      return (
        <Field label="TDS">
          <p className="text-[0.6875rem] text-muted-foreground pt-2">
            TDS isn't enabled for this party — turn on "TDS Applicable" in their master to deduct it.
          </p>
        </Field>
      );
    }
    const pct = Number(form.tdsPercentage) || 0;
    const tdsAmt = form.tdsId ? Math.round(((Number(form.amount) || 0) * pct) / 100 * 100) / 100 : 0;
    return (
      <Field
        label="TDS"
        hint={
          tdsEligibility.thresholdMet
            ? "This party has crossed the TDS threshold — select the applicable TDS"
            : `Not yet required — ₹${tdsEligibility.cumulativeAmount.toLocaleString("en-IN")} paid this year so far; this party's limit is ₹${(tdsEligibility.singleBillThreshold ?? 30000).toLocaleString("en-IN")} per bill / ₹${(tdsEligibility.yearlyThreshold ?? 100000).toLocaleString("en-IN")} per year — optional`
        }
      >
        <select
          value={form.tdsId ?? ""}
          onChange={(e) => {
            const id = e.target.value ? Number(e.target.value) : null;
            const rec = tdsRecords.find((t) => Number(t.id) === id);
            set("tdsId", id);
            set("tdsPercentage", rec?.percentage ?? null);
            set("tdsAmount", rec ? Math.round(((Number(form.amount) || 0) * rec.percentage) / 100 * 100) / 100 : 0);
          }}
          className="w-full appearance-none pl-3 pr-7 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
        >
          <option value="">-- No TDS --</option>
          {tdsRecords.filter((t) => t.status).map((t) => (
            <option key={t.id} value={t.id}>
              {t.name || t.nature} — {t.percentage}%
            </option>
          ))}
        </select>
        {!!form.tdsId && (
          <p className="text-[0.6875rem] text-muted-foreground mt-1">
            TDS ₹{tdsAmt.toLocaleString("en-IN")} · Net ₹{Math.max(0, (Number(form.amount) || 0) - tdsAmt).toLocaleString("en-IN")}
          </p>
        )}
      </Field>
    );
  };

  const { data: projectOptions = [] } = useQuery<
    {
      id: number;
      label: string;
      belongs_to?: number | null;
      company_id?: number | null;
      tagged_company_ids?: string | null;
    }[]
  >({
    queryKey: ["project-options-payment-filter"],
    queryFn: fetchProjectOptions,
  });

  // A project is available to a company if it's the project's primary
  // (owning) company, or the company is tagged onto the project via
  // Project Master's multi-company tagging (dbo.ProjectCompanies).
  const isProjectVisibleToCompany = useMemo(
    () => (p: { company_id?: number | null; tagged_company_ids?: string | null }, companyId: string | number) =>
      String(p.company_id) === String(companyId) ||
      (p.tagged_company_ids?.split(",") ?? []).includes(String(companyId)),
    [],
  );

  const { data: supplierOptions = [] } = useQuery<
    { id: number; label: string; type?: string; category?: string | null }[]
  >({
    queryKey: ["supplier-options-payment-filter"],
    queryFn: fetchSupplierOptions,
  });
  // Parties grouped by category (Vendors / Suppliers / Landlords / Contractors / Brokers / Customers / Partners), so
  // a picker isn't one flat block — anything without a recognised type falls under "Other". The Payee picker and
  // the list's Supplier / Contractor / Broker filter both read it.
  const partyGroups = useMemo(() => {
    const groups = new Map<string, typeof supplierOptions>();
    supplierOptions.forEach((s) => {
      // A landlord is saved as a supplier-type account whose category is "Landlord".
      const key = (s.category ?? "").trim() === "Landlord" ? "Landlords" : PARTY_TYPE_LABELS[(s.type ?? "").trim()] ?? "Other";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(s);
    });
    const order = ["Vendors", "Suppliers", "Landlords", "Contractors", "Brokers", "Customers", "Partners", "Employees", "Other"];
    return [...groups.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b)).map((label) => ({ label, parties: groups.get(label)! }));
  }, [supplierOptions]);
  // A ledger, vendor, contractor, broker, customer or partner added anywhere appears in the Payee / filter pickers at once.
  useLiveData("ledgers", () => {
    void queryClient.invalidateQueries({ queryKey: ["supplier-options-payment-filter"] });
  });

  const { data: finYearOptions = [] } = useQuery<
    { id: number; label: string }[]
  >({
    queryKey: ["fin-year-options-payment-filter"],
    queryFn: fetchFinYearOptions,
  });

  const dbItems: DbPayment[] = Array.isArray(dbData?.data) ? dbData.data : [];
  const totalPages: number = dbData?.totalPages ?? 1;
  const totalRecords: number = dbData?.total ?? 0;
  const records: PaymentRecord[] = dbItems.map(dbToRecord);

  // One request for every visible row's approval trail instead of one per
  // row — see useApprovalTrailsBulk's own comment.
  const { trails: approvalTrails, isLoading: approvalTrailsLoading } = useApprovalTrailsBulk(
    "NewPayment",
    records.map((rec) => rec.id),
  );

  // Export must cover every matching record, not just the current page —
  // the list endpoint caps `limit` at 100 server-side, so page through
  // everything under the SAME filters already applied to the visible table.
  const fetchAllPaymentsForExport = useCallback(async () => {
    const pageLimit = 100;
    let all: DbPayment[] = [];
    let p = 1;
    let pages = 1;
    do {
      const data = await getPayments(
        p,
        pageLimit,
        supplierFilter,
        companyNameFilter,
        projectFilter,
        finYearFilter,
        docNumberFilter,
        "",
        "",
        "",
        "",
        dateFromFilter,
        dateToFilter,
        chequeNoFilter,
      );
      all = all.concat(Array.isArray(data?.data) ? data.data : []);
      pages = data?.totalPages ?? 1;
      p += 1;
    } while (p <= pages);
    return all.map(dbToRecord) as unknown as Record<string, unknown>[];
  }, [supplierFilter, companyNameFilter, projectFilter, finYearFilter, docNumberFilter, chequeNoFilter, dateFromFilter, dateToFilter]);

  // Fetch full detail (name + logo + address) for the selected company — used in PDF export
  const { data: selectedCompanyDetail = null } = useQuery<CompanyDetail | null>(
    {
      queryKey: ["company-detail-export", companyFilter],
      queryFn: () =>
        companyFilter
          ? getCompanyById(Number(companyFilter))
          : Promise.resolve(null),
      enabled: !!companyFilter,
    },
  );

  const { data: paymentReasons = [] } = useQuery({
    queryKey: ["payment-reason-options"],
    queryFn: getPaymentReasonOptions,
    staleTime: 5 * 60_000,
  });

  const { data: expenseOptions = [], refetch: refetchExpenseOptions } = useQuery<ExpenseOption[]>({
    queryKey: ["expense-options-payment", oaAdjustCtx?.partyId ?? null],
    queryFn: async () => {
      const url = oaAdjustCtx?.partyId
        ? `/api/expense-booking/options?partyId=${oaAdjustCtx.partyId}`
        : "/api/expense-booking/options";
      const res = await fetchWithAuth(url);
      if (!res.ok) return [];
      const raw = await res.json().catch(() => ({}));
      const items: any[] = Array.isArray(raw) ? raw : (raw?.data ?? []);
      return normaliseExpenseOptions(items);
    },
    staleTime: 0,
    // staleTime: 0 only means "eligible to refetch" — it does NOT force a
    // refetch on its own once this query has already run once in this tab.
    // This list backs the invoice picker (amount, remainingAmount, TDS) and
    // the Invoice Balance / Payment Breakdown cards; without this, all three
    // can silently show whatever an invoice's numbers were the first time
    // this page happened to fetch them, even after real edits (TDS applied,
    // payments made) change the true remainingAmount server-side.
    refetchOnMount: "always",
  });

  // ── Journal Voucher source ───────────────────────────────────────────────────
  // Settle a JV's unpaid liability leg (DR that same head, CR bank — the
  // GL posting is identical to any other payment; see
  // backend/routes/journalVoucher.js's GET /payable-lines for eligibility).
  const [selectedJVLine, setSelectedJVLine] = useState<PayableJVLine | null>(null);
  // On an edit: the invoice / JV was changed here, so the save carries the new tag. Otherwise the saved tag is left alone.
  const [tagTouched, setTagTouched] = useState(false);
  const { data: jvLineOptions = [], isLoading: jvLinesLoading } = useQuery<PayableJVLine[]>({
    queryKey: ["payment-payable-jv-lines"],
    queryFn: () => getPayableJVLines(),
    staleTime: 30_000,
  });
  const handleJVLineSelect = (line: PayableJVLine) => {
    setSelectedContract(null);
    setLinkedGRNs([]);
    setSelectedJVLine(line);
    setForm((prev) => (prev.mergedInvoices.length ? { ...prev, mergedInvoices: [] } : prev));
    const companyOpt = companyOptions.find((c) => c.id === line.CompanyId);
    const projectOpt = projectOptions.find((p) => p.id === line.ProjectId);
    const companyLabel = companyOpt?.label || line.CompanyName || String(line.CompanyId || "");
    const projectLabel = projectOpt?.label || line.ProjectName || String(line.ProjectId || "");
    setForm((prev) => ({
      ...prev,
      paymentName: `Payment against ${line.JVNo || `JV-${line.JVID}`} — ${line.LHeadName}`,
      expenseId: "",
      expenseRef: "",
      parentDocNo: "",
      rootExBDocNo: "",
      docType: "",
      contractId: "",
      jvLineId: line.LineID,
      company: companyLabel,
      project: projectLabel,
      projectSite: projectLabel,
      partyId: line.LHeadId,
      paidTo: line.LHeadName,
      amount: Math.max(Number(line.RemainingAmount) || 0, 0),
    }));
  };
  const clearJVLineLink = () => {
    // Nothing picked here, only a saved tag: just drop it. Picking an invoice comes through here too, and must keep what it filled in.
    if (!selectedJVLine) {
      setForm((prev) => (prev.jvLineId ? { ...prev, jvLineId: null } : prev));
      return;
    }
    setSelectedJVLine(null);
    setForm((prev) => ({
      ...prev,
      paymentName: "",
      jvLineId: null,
      company: "",
      project: "",
      projectSite: "",
      partyId: null,
      paidTo: "",
      amount: null,
    }));
  };

  // TDS — invoice-linked payment. Live preview of exactly what will be
  // inherited (or what will block the save) once an invoice is picked —
  // calls the exact same resolver the save itself uses.
  useEffect(() => {
    if (!form.expenseRef || selectedContract) {
      setInvoiceTdsPreview(null);
      return;
    }
    const companyIdNum = companyOptions.find((c) => c.label === form.company)?.id;
    let cancelled = false;
    const qs = new URLSearchParams({ expenseRef: form.expenseRef });
    if (companyIdNum) qs.set("companyId", String(companyIdNum));
    if (form.date) qs.set("date", form.date);
    fetchWithAuth(`/api/new-payment/tds-preview?${qs.toString()}`)
      .then((r) => r.json().catch(() => null))
      .then((data) => {
        if (!cancelled) setInvoiceTdsPreview(data);
      })
      .catch(() => {
        if (!cancelled) setInvoiceTdsPreview(null);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.expenseRef, selectedContract, form.company, form.date, companyOptions]);
  const { data: contractOptions = [], isLoading: contractsLoading } = useQuery<any[]>({
    queryKey: ["payment-contracts"],
    queryFn: async () => {
      const r = await fetchWithAuth("/api/contract?status=Approved");
      return r.ok ? r.json() : [];
    },
    staleTime: 60_000,
  });
  const handleContractSelect = (contract: any) => {
    const purpose = `Payment to ${contract.ContactPerson || "Contractor"} for ${contract.Reason || contract.NatureOfContract || "contract work"}`;
    setSelectedContract(contract);
    setLinkedGRNs([]);
    setForm((prev) => (prev.mergedInvoices.length ? { ...prev, mergedInvoices: [] } : prev));
    // Resolve Company/Project against the actual dropdown option lists
    // rather than trusting the contract's own denormalized name strings —
    // the Company/Project <select>s match by exact label string, and a
    // casing/whitespace difference between dbo.enterprise (source of these
    // dropdowns) and the contract's own joined name silently left the
    // select unmatched (shows "Select company…" despite a value being set).
    // Matching by id first and reading the label back from the option list
    // guarantees it's a string the select actually has.
    const companyOpt = companyOptions.find((c) => c.id === contract.CompanyId);
    const projectOpt = projectOptions.find((p) => p.id === contract.ProjectId);
    const companyLabel = companyOpt?.label || contract.CompanyName || String(contract.CompanyId || "");
    const projectLabel = projectOpt?.label || contract.ProjectName || String(contract.ProjectId || "");
    setForm((prev) => ({
      ...prev,
      paymentName: purpose,
      expenseRef: contract.DocNo || "",
      // Clear any stale invoice-side link — picking a contract supersedes
      // it. Previously this cleanup happened via a *separate* onChange("")
      // call fired right after this handler by the picker, which raced
      // with this setForm and usually won, wiping out the company/project/
      // party fields being set below. Doing it in the same update instead.
      expenseId: "",
      parentDocNo: "",
      rootExBDocNo: "",
      docType: "",
      contractId: contract.ContractId != null ? String(contract.ContractId) : "",
      company: companyLabel,
      project: projectLabel,
      projectSite: projectLabel,
      // Payee/Party was never set here before — the field stayed on
      // whatever (or nothing) was previously selected.
      partyId: contract.ContactPartyId ?? prev.partyId,
      paidTo: contract.ContactPerson || prev.paidTo,
      // Default to what's still outstanding on the contract, not its full
      // value — most payments against an already-active contract are
      // another advance/installment, not the whole thing at once. Falls
      // back to the full contract amount only for a brand-new contract
      // with nothing paid yet (PendingAmount === ContractAmount then
      // anyway, so this is really just a null/undefined guard).
      amount:
        contract.PendingAmount != null
          ? Math.max(Number(contract.PendingAmount), 0)
          : (contract.ContractAmount ?? prev.amount),
    }));
  };
  const clearContractLink = () => {
    setSelectedContract(null);
    setForm((prev) => ({
      ...prev,
      paymentName: "",
      expenseRef: "",
      contractId: "",
      company: "",
      project: "",
      projectSite: "",
      partyId: null,
      paidTo: "",
      amount: null,
    }));
  };

  // ── Loan Disbursement (Inter-Company) ───────────────────────────────────
  // The only loan-related action left on this page — repayment of every
  // loan type now happens exclusively through Received Payment (see its
  // own Loan Repayment picker). Disbursement is the initial money-out
  // event: pick a Sanctioned, undisbursed Inter-Company loan and post it.
  // No NewPayment record and no fresh bank/cheque entry needed — the
  // loan's own sanction already carries its Lender/Borrower Bank A/C, and
  // POST /:id/post-to-gl posts both companies' legs from those, the same
  // mechanism that used to fire automatically at sanction time.
  const loanDisbursementCompanyId = companyOptions.find((c) => c.label === bookingFilters.company)?.id;
  const {
    data: undisbursedLoans = [],
    isLoading: undisbursedLoansLoading,
    refetch: refetchUndisbursedLoans,
  } = useQuery<UndisbursedLoan[]>({
    queryKey: ["payment-undisbursed-loans", loanDisbursementCompanyId],
    queryFn: () => getUndisbursedLoans(loanDisbursementCompanyId!),
    enabled: !!loanDisbursementCompanyId,
    staleTime: 30_000,
  });
  const [disbursingLoanId, setDisbursingLoanId] = useState<number | null>(null);
  const handleDisburseLoan = async (loan: UndisbursedLoan) => {
    // Customer Loan only needs the lender bank (the other side is the customer's loan ledger).
    if (loan.LoanType !== "Inter-Company" && !loan.LenderBankAccountId) {
      toast.error(`${loan.LoanNo} has no Lender Bank A/C — add it from Loan Sanction before disbursing.`);
      return;
    }
    if (loan.LoanType === "Inter-Company" && (!loan.LenderBankAccountId || !loan.BorrowerBankAccountId)) {
      toast.error(
        `${loan.LoanNo} is missing a Lender or Borrower Bank A/C — add it from Loan Sanction before disbursing.`,
      );
      return;
    }
    setDisbursingLoanId(loan.LoanId);
    try {
      const res = await postLoanToGL(loan.LoanId);
      toast.success(`${loan.LoanNo} disbursed — JV ${res.voucherNo}`);
      refetchUndisbursedLoans();
    } catch (err: any) {
      toast.error(err.message || "Couldn't disburse the loan.");
    } finally {
      setDisbursingLoanId(null);
    }
  };

  // ── Stats ──────────────────────────────────────────────────────────────────

  // Across every payment matching the filters (server-side summary), not just the rows on this page.
  const listSummary = (dbData as { summary?: { totalAmount: number; chequeCount: number; cashCount: number } } | undefined)?.summary;
  const totalAmount = listSummary?.totalAmount ?? dbItems.reduce((s, p) => s + (p.PAmount || 0), 0);
  const chequeCount = listSummary?.chequeCount ?? dbItems.filter(
    (p) => p.PMode === "Cheque" || p.PMode === "Post-Dated Cheque",
  ).length;
  const cashCount = listSummary?.cashCount ?? dbItems.filter((p) => p.PMode === "Cash").length;

  // ── Form helpers ───────────────────────────────────────────────────────────

  const set = <K extends keyof Omit<PaymentRecord, "id">>(
    field: K,
    value: Omit<PaymentRecord, "id">[K],
  ) => setForm((prev) => ({ ...prev, [field]: value }));

  const openNew = () => {
    setEditingId(null);
    setForm(blankForm());
    setLinkedGRNs([]);
    setSupplierBookingFilter("");
    setBookingFilters({ company: "", project: "", year: "", supplier: "" });
    setSelectedContract(null);
    setSelectedJVLine(null);
    setFormLiveRemaining(null);
    setFormKnownTotalPaid(null);
    setFormKnownTdsAmount(null);
    setView("form");
    window.scrollTo({ top: 0, behavior: "smooth" });
    // The invoice picker (amount, remainingAmount, TDS) reads from this
    // list — this page's query mounts once and never remounts as the user
    // toggles list/form internally, so staleTime/refetchOnMount alone won't
    // catch edits made to an invoice since this page was first opened.
    // Force it current every time a fresh payment form is opened.
    refetchExpenseOptions();
  };

  const openEdit = (rec: PaymentRecord) => {
    setTagTouched(false);
    setSelectedContract(null);
    setSelectedJVLine(null);
    setEditingId(rec.id);
    refetchExpenseOptions();
    const { id, ...rest } = rec;
    const matchedOption = rest.expenseRef
      ? expenseOptions.find(
          (o) =>
            o.label.startsWith(rest.expenseRef + " ") ||
            o.label.startsWith(rest.expenseRef + " —"),
        )
      : undefined;
    setForm({ ...rest, expenseId: matchedOption?.id ?? "" });
    setLinkedGRNs([]);
    setSupplierBookingFilter("");
    setBookingFilters({ company: "", project: "", year: "", supplier: "" });
    setView("form");
  };

  const cancelForm = () => {
    amend.stop();
    setView("list");
    setEditingId(null);
    setForm(blankForm());
    setLinkedGRNs([]);
    setSupplierBookingFilter("");
    setBookingFilters({ company: "", project: "", year: "", supplier: "" });
    setSelectedContract(null);
    setSelectedJVLine(null);
  };

  const blank = blankForm();
  const isDirty = (Object.keys(blank) as (keyof typeof blank)[]).some(
    (k) => String(form[k] ?? "") !== String(blank[k] ?? ""),
  );

  const canSave = !!(
    form.paymentName.trim() &&
    form.mode &&
    form.date &&
    (Number(form.amount) > 0 || form.expenseRef)
  );

  const handleReset = () => {
    setForm(blankForm());
    setLinkedGRNs([]);
    setSupplierBookingFilter("");
    setBookingFilters({ company: "", project: "", year: "", supplier: "" });
  };

  // ── Mode change — clear irrelevant fields ──────────────────────────────────

  const handleModeChange = (newMode: string) => {
    const today = new Date().toISOString().slice(0, 10);
    setForm((prev) => ({
      ...prev,
      mode: newMode,
      isPostDated: newMode === "Post-Dated Cheque",
      // Clear cheque fields when switching away from cheque modes
      ...(newMode !== "Cheque" && newMode !== "Post-Dated Cheque"
        ? {
            chequeNo: "",
            chequeLotId: null,
            chequeLotNumber: "",
            chequeDate: "",
            chequeAccountNumber: "",
            chequeIfsc: "",
          }
        : newMode === "Cheque"
          ? {
              // Plain (non-PDC) cheque: defaults to today but is editable —
              // backdate it to whenever the cheque was actually issued.
              // Never clobber a date the user already picked.
              chequeDate: prev.chequeDate || today,
            }
          : {
              // Post-Dated Cheque: auto-fill today as a starting point only
              // if not already set — the user is expected to pick a future
              // date, so don't clobber one they've already chosen.
              chequeDate: prev.chequeDate || today,
            }),
      // Clear digital fields when switching away from digital modes
      ...(!["NEFT", "UPI", "RTGS", "IMPS", "Card"].includes(newMode)
        ? {
            neftNumber: "",
            upiTransactionId: "",
            rtgsReference: "",
            impsReference: "",
            cardReference: "",
            cardId: null,
          }
        : {}),
    }));
  };

  // ── Expense booking selection → auto-fill ──────────────────────────────────

  const handleExpenseSelect = useCallback(
    async (expenseId: string, amountOverride?: number) => {
      // Picking a single invoice (or clearing) always drops a prior "merge
      // invoices" selection — composes correctly with every setForm call
      // below since they're all functional updaters applied in sequence.
      setForm((prev) => (prev.mergedInvoices.length ? { ...prev, mergedInvoices: [] } : prev));
      // Reset known total paid unless this is a Pay Remaining call (amountOverride set)
      if (amountOverride == null) setFormKnownTotalPaid(null);
      if (!expenseId) {
        setFormKnownTdsAmount(null);
        setForm((prev) => ({
          ...prev,
          expenseId: "",
          expenseRef: "",
          parentDocNo: "",
          rootExBDocNo: "",
          project: "",
          company: "",
          amount: null,
          docType: "",
          partyId: null,
          paidTo: "",
        }));
        return;
      }

      const selectedOption = expenseOptions.find((o) => o.id === expenseId);
      if (selectedOption?.type === "emi") {
        setFormKnownTdsAmount(null);
        const parentDocNo =
          selectedOption.parentDocNo ||
          selectedOption.refNumber?.replace(/-EMI-\d+$/i, "") ||
          selectedOption.docNo?.replace(/-EMI-\d+$/i, "") ||
          "";
        const padded = String(selectedOption.installmentNo ?? 1).padStart(
          2,
          "0",
        );
        const emiSuffix = `EMI-${padded}`;
        const ref =
          selectedOption.refNumber ||
          (selectedOption.parentDocNo
            ? `${selectedOption.parentDocNo}-${emiSuffix}`
            : selectedOption.docNo
              ? `${selectedOption.docNo}-${emiSuffix}`
              : emiSuffix);
        setForm((prev) => ({
          ...prev,
          expenseId,
          expenseRef: ref,
          parentDocNo,
          rootExBDocNo: parentDocNo,
          project: selectedOption.projectName || "",
          company: (() => {
            const name = selectedOption.companyName;
            if (name && name.trim()) return name.trim();
            const matched = companyOptions.find(
              (c) => c.id === selectedOption.companyId,
            );
            return matched?.label || String(selectedOption.companyId ?? "");
          })(),
          amount: selectedOption.amount ?? null,
          docType: `EMI-${padded}`,
          partyId: selectedOption.partyId ?? null,
          paidTo: selectedOption.supplierName || prev.paidTo,
        }));
        if (selectedOption.expenseBookingId) {
          fetchExpenseGRNs(String(selectedOption.expenseBookingId))
            .then((grns) => {
              setLinkedGRNs(grns);
              if (grns.length > 0 && grns[0].ProjectName) {
                setForm((prev) => ({
                  ...prev,
                  projectSite: grns[0].ProjectName!,
                }));
              }
            })
            .catch(() => setLinkedGRNs([]));
        }
        return;
      }

      setLoadingExpense(true);
      try {
        const detail = await fetchExpenseDetail(expenseId);
        if (!detail) throw new Error("Not found");
        const parentDocNo = detail.ParentDocNo || detail.EDocNo || "";
        const rootExBDocNo = detail.RootExBDocNo || detail.EDocNo || "";
        // Freshly-fetched, never from the (possibly stale) expenseOptions
        // cache — this is what the Invoice Balance card and Payment
        // Breakdown panel now read via formKnownTdsAmount instead of
        // re-deriving their own value from expenseOptions.find(...).
        const freshTdsAmt =
          (detail as any).TDSAmount != null
            ? parseFloat(String((detail as any).TDSAmount)) || 0
            : (selectedOption?.tdsAmount ?? 0);
        setFormKnownTdsAmount(freshTdsAmt);
        setForm((prev) => ({
          ...prev,
          expenseId,
          expenseRef: detail.EDocNo || "",
          parentDocNo,
          rootExBDocNo,
          project: detail.EProjectDisplayName || detail.EProjectName || "",
          company: (() => {
            const name = (detail as any).ECompanyName;
            if (name && name.trim()) return name.trim();
            // Fall back to label from the enterprise options list
            const matched = companyOptions.find(
              (c) => c.id === detail.ECompanyId,
            );
            return matched?.label || String(detail.ECompanyId ?? "");
          })(),
          // If an override is provided (Pay Remaining flow), always use it.
          // Otherwise compute what's actually still payable: gross amount,
          // minus TDS withheld at source, minus whatever's already been
          // paid. Computed directly from amount/tdsAmount/totalPaid rather
          // than trusting selectedOption.remainingAmount (ExpenseBooking.
          // ERemainingAmount) to already be correct — that column is only
          // refreshed at invoice approval and on payment changes, so an
          // invoice whose TDS was added afterward (e.g. via an amendment)
          // could still have it stuck at the pre-TDS figure.
          // Fall back to full invoice amount if nothing better is available.
          amount: (() => {
            if (amountOverride != null) return amountOverride;
            const fullAmt = detail.ENetAmount
              ? parseFloat(String(detail.ENetAmount))
              : (detail as any).EGrnTotalAmount
                ? parseFloat((detail as any).EGrnTotalAmount)
                : (detail.EAmount ?? null);
            if (fullAmt == null) return fullAmt;
            const paidSoFar = selectedOption?.totalPaid ?? 0;
            const trueRemaining = Math.max(0, fullAmt - freshTdsAmt - paidSoFar);
            return trueRemaining > 0 ? trueRemaining : fullAmt - freshTdsAmt;
          })(),
          docType: detail.DocTypeName || detail.EDocumentType || "",
          // For GRN: baseAmount = pre-tax base (totalBase), rates from DB.
          // GST breakdown API will override these with precise per-item values.
          // If EGrnTotalAmount is set but breakdown hasn't loaded yet,
          // zero out GST rates to avoid double-counting on the incl-GST figure.
          baseAmount: (detail as any).EGrnTotalAmount
            ? parseFloat((detail as any).EGrnTotalAmount) // will be overridden by GRN breakdown
            : (detail.EAmount ?? null),
          // Zero out GST rates for GRN records — the GRN breakdown fetch below
          // will set correct totalBase + rates. Without this, if the breakdown
          // API fails, cgstRate applied on EGrnTotalAmount (incl-GST) would double-count GST.
          cgstRate: (detail as any).EGrnTotalAmount
            ? 0
            : (detail.ECgstRate ?? null),
          sgstRate: (detail as any).EGrnTotalAmount
            ? 0
            : (detail.ESgstRate ?? null),
          igstRate: (detail as any).EGrnTotalAmount
            ? 0
            : (detail.EIgstRate ?? null),
          billingTermsData:
            detail.EBillingTermsData ?? detail.EDiscountData ?? null,
          partyId: selectedOption?.partyId ?? null,
          paidTo: selectedOption?.supplierName || prev.paidTo,
        }));

        // For WORK_DONE entries, resolve project from the linked WorkDone record
        if (detail.EDocumentType === "WORK_DONE" && detail.ESourceId) {
          const wd = await fetchWorkDoneById(detail.ESourceId);
          if (wd?.ProjectName) {
            setForm((prev) => ({ ...prev, projectSite: wd.ProjectName! }));
          }
        }

        const grns = await fetchExpenseGRNs(expenseId);
        setLinkedGRNs(grns);
        if (grns.length > 0 && grns[0].ProjectName) {
          setForm((prev) => ({ ...prev, projectSite: grns[0].ProjectName! }));
        } else if (detail.EProjectDisplayName || detail.EProjectName) {
          setForm((prev) => ({
            ...prev,
            projectSite:
              detail.EProjectDisplayName || detail.EProjectName || "",
          }));
        }

        // Helper: given a GRNID, fetch its item-level GST breakdown and populate
        // grnGstBreakdown + form rates. Used by both GRN-direct and PO-indirect paths.
        const applyGrnBreakdown = async (grnId: number | string) => {
          try {
            const bdRes = await fetchWithAuth(
              `/api/grns/${grnId}/gst-breakdown`,
            );
            if (bdRes.ok) {
              const bd = await bdRes.json();
              setGrnGstBreakdown(bd);
              // Override form amounts with correct values from GRN item-level GST breakdown,
              // then apply billing terms (pre/post-GST) to arrive at the true Net Payable.
              if (bd?.totals?.totalInclGST > 0) {
                setGrnGstBreakdown(bd);
                const t = bd.totals;
                const avgCGST =
                  t.totalBase > 0 ? (t.totalCGST / t.totalBase) * 100 : 0;
                const avgSGST =
                  t.totalBase > 0 ? (t.totalSGST / t.totalBase) * 100 : 0;

                // Parse billing terms from the expense detail
                let billingTerms: any[] = [];
                try {
                  const raw =
                    detail.EBillingTermsData ?? detail.EDiscountData ?? null;
                  if (raw) {
                    let parsed = JSON.parse(raw);
                    if (typeof parsed === "string") parsed = JSON.parse(parsed);
                    billingTerms = Array.isArray(parsed) ? parsed : [];
                  }
                } catch {
                  /* ignore parse errors */
                }

                // Compute net payable: apply billing terms on GRN gross with
                // correct pre/post-GST ordering (same logic as MaterialExpenseBooking)
                const netPayable =
                  billingTerms.length > 0
                    ? computeGrnNetWithTerms(
                        t.totalInclGST,
                        billingTerms,
                        t.totalBase,
                      )
                    : Math.round(t.totalInclGST * 100) / 100;

                // netPayable is the full GST-inclusive gross — it does NOT yet
                // account for TDS withheld or anything already paid. Left
                // unadjusted, this silently overwrote the correct TDS-net/
                // paid-net amount the synchronous set above (line ~1433)
                // already computed, making form.amount exceed the invoice's
                // real outstanding balance by the TDS amount (and any prior
                // payments) — which then made the Payment Breakdown card's
                // "entered > prevOutstanding" check misfire and mislabel a
                // perfectly normal payment as "On A/c" overpayment. Apply
                // the same TDS/paid-so-far subtraction here.
                const paidSoFarGrn = selectedOption?.totalPaid ?? 0;
                const trueRemainingGrn = Math.max(0, netPayable - freshTdsAmt - paidSoFarGrn);
                const netPayableAfterTdsAndPaid =
                  trueRemainingGrn > 0 ? trueRemainingGrn : netPayable - freshTdsAmt;

                setForm((prev) => ({
                  ...prev,
                  amount: amountOverride != null ? amountOverride : netPayableAfterTdsAndPaid,
                  baseAmount: Math.round(t.totalBase * 100) / 100,
                  cgstRate: Math.round(avgCGST * 100) / 100,
                  sgstRate: Math.round(avgSGST * 100) / 100,
                  igstRate: 0,
                }));
              }
            }
          } catch {
            /* non-fatal */
          }
        };

        // Same as applyGrnBreakdown, but sums the breakdown across every
        // linked GRN instead of fetching just one — the total for a
        // combined invoice is the sum of all its source GRNs, not any
        // single one of them.
        const applyMultiGrnBreakdown = async (grnIds: number[]) => {
          try {
            const results = await Promise.all(
              grnIds.map((id) =>
                fetchWithAuth(`/api/grns/${id}/gst-breakdown`)
                  .then((r) => (r.ok ? r.json() : null))
                  .catch(() => null),
              ),
            );
            const valid = results.filter(
              (bd): bd is NonNullable<typeof bd> =>
                !!bd && bd.totals?.totalInclGST > 0,
            );
            if (valid.length === 0) return;

            const totals = valid.reduce(
              (acc, bd) => ({
                totalBase: acc.totalBase + (bd.totals.totalBase || 0),
                totalCGST: acc.totalCGST + (bd.totals.totalCGST || 0),
                totalSGST: acc.totalSGST + (bd.totals.totalSGST || 0),
                totalGST: acc.totalGST + (bd.totals.totalGST || 0),
                totalInclGST: acc.totalInclGST + (bd.totals.totalInclGST || 0),
              }),
              { totalBase: 0, totalCGST: 0, totalSGST: 0, totalGST: 0, totalInclGST: 0 },
            );
            const items = valid.flatMap((bd) => bd.items ?? []);
            const combined = { items, totals };
            setGrnGstBreakdown(combined);

            const avgCGST =
              totals.totalBase > 0 ? (totals.totalCGST / totals.totalBase) * 100 : 0;
            const avgSGST =
              totals.totalBase > 0 ? (totals.totalSGST / totals.totalBase) * 100 : 0;

            let billingTerms: any[] = [];
            try {
              const raw = detail.EBillingTermsData ?? detail.EDiscountData ?? null;
              if (raw) {
                let parsed = JSON.parse(raw);
                if (typeof parsed === "string") parsed = JSON.parse(parsed);
                billingTerms = Array.isArray(parsed) ? parsed : [];
              }
            } catch {
              /* ignore parse errors */
            }

            const netPayable =
              billingTerms.length > 0
                ? computeGrnNetWithTerms(
                    totals.totalInclGST,
                    billingTerms,
                    totals.totalBase,
                  )
                : Math.round(totals.totalInclGST * 100) / 100;

            // Same TDS/paid-so-far adjustment as applyGrnBreakdown — see the
            // comment there for why this is required (netPayable is the raw
            // GST-inclusive gross across every linked GRN, not yet net of
            // TDS or prior payments).
            const paidSoFarMulti = selectedOption?.totalPaid ?? 0;
            const trueRemainingMulti = Math.max(0, netPayable - freshTdsAmt - paidSoFarMulti);
            const netPayableAfterTdsAndPaid =
              trueRemainingMulti > 0 ? trueRemainingMulti : netPayable - freshTdsAmt;

            setForm((prev) => ({
              ...prev,
              amount: amountOverride != null ? amountOverride : netPayableAfterTdsAndPaid,
              baseAmount: Math.round(totals.totalBase * 100) / 100,
              cgstRate: Math.round(avgCGST * 100) / 100,
              sgstRate: Math.round(avgSGST * 100) / 100,
              igstRate: 0,
            }));
          } catch {
            /* non-fatal */
          }
        };

        // Multi-GRN combined invoices (see MaterialExpenseBooking's
        // "combine multiple GRNs" flow) have several source GRNs, not one —
        // applyGrnBreakdown(detail.ESourceId) would only fetch the primary
        // GRN's breakdown and silently overwrite the correct combined
        // amount with just that one GRN's total. Sum every linked GRN's
        // breakdown instead.
        let linkedGrnIds: number[] = [];
        try {
          const raw = (detail as any).ELinkedGrnIds;
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) linkedGrnIds = parsed;
          }
        } catch {
          /* not multi-GRN */
        }

        // If this expense is linked to a GRN directly, fetch the per-item GST breakdown.
        // For PO/WO_PO-linked bookings, find the GRN created against that PO and use its breakdown —
        // because the actual GST lives in the GRN items (PO stores rates but GRN stores received actuals).
        if (linkedGrnIds.length > 1) {
          await applyMultiGrnBreakdown(linkedGrnIds);
        } else if (detail.ESourceType === "GRN" && detail.ESourceId) {
          await applyGrnBreakdown(detail.ESourceId);
        } else if (
          (detail.ESourceType === "PO" || detail.ESourceType === "WO_PO") &&
          detail.ESourceId
        ) {
          try {
            const poGrnsRes = await fetchWithAuth(
              `/api/grns/by-po/${detail.ESourceId}`,
            );
            if (poGrnsRes.ok) {
              const poGrns: { GRNID: number }[] = await poGrnsRes.json();
              if (Array.isArray(poGrns) && poGrns.length > 0) {
                // grns returned newest-first; use most recent GRN's breakdown
                await applyGrnBreakdown(poGrns[0].GRNID);
              }
            }
          } catch {
            /* non-fatal — breakdown stays null, standard cgstRate/sgstRate used */
          }
        } else {
          setGrnGstBreakdown(null);
        }

        // Show any On Account adjustments already applied to this invoice
        // (see backend/utils/oaAdjustments.js) — e.g. "On A/C adjusted with
        // ₹30,000 from Shiv Shakti Building Materials" — so picking the
        // same invoice again for payment doesn't look like the adjustment
        // never happened.
        getOAAdjustmentsForInvoice(detail.EDocNo || "").then(
          setOaAdjustmentsForInvoice,
        );

        // When amountOverride is provided (Pay Remaining / partial invoice click),
        // use it directly — it was computed from live chain data.
        // Otherwise, the useEffect on formChainData handles setting formLiveRemaining
        // once the chain loads (correct: uses ENetAmount and excludes bounce charges).
        if (amountOverride != null) {
          setFormLiveRemaining(amountOverride);
        }
      } catch {
        toast.error("Couldn't load expense booking details.");
      } finally {
        setLoadingExpense(false);
      }
    },
    [expenseOptions, companyOptions],
  );

  // "Merge invoices into one payment" — the picker already enforces same
  // company/project/supplier client-side; the backend re-validates all of
  // it (and resolves the authoritative amounts) regardless when saved.
  const handleMergeConfirm = useCallback(
    (selected: ExpenseOption[]) => {
      setFormKnownTotalPaid(null);
      setFormKnownTdsAmount(null);
      setSelectedContract(null);
      setSelectedJVLine(null);
      const mergedInvoices: MergedInvoiceSelection[] = selected.map((o) => {
        const payable = o.amount != null ? Math.max(0, o.amount - (o.tdsAmount ?? 0)) : 0;
        const due = o.remainingAmount != null && o.remainingAmount > 0 && o.remainingAmount < payable
          ? o.remainingAmount
          : payable;
        return { expenseBookingId: o.expenseBookingId ?? Number(o.id), docNo: o.docNo || o.label, amount: due, projectName: o.projectName || "" };
      });
      const total = mergedInvoices.reduce((s, m) => s + m.amount, 0);
      const anchor = selected[0];
      setForm((prev) => ({
        ...prev,
        expenseId: "",
        expenseRef: "",
        parentDocNo: "",
        rootExBDocNo: "",
        mergedInvoices,
        contractId: "",
        jvLineId: null,
        amount: total,
        project: anchor?.projectName || prev.project,
        projectSite: anchor?.projectName || prev.projectSite,
        company: (() => {
          const name = anchor?.companyName;
          if (name && name.trim()) return name.trim();
          const matched = companyOptions.find((c) => c.id === anchor?.companyId);
          return matched?.label || String(anchor?.companyId ?? prev.company);
        })(),
        partyId: anchor?.supplierId ?? null,
        paidTo: anchor?.supplierName || prev.paidTo,
      }));
    },
    [companyOptions],
  );
  // Every project of a merge: the invoices being merged now, or - on a saved merged payment being edited, where the invoices are not
  // re-picked - the projects the list already resolved for it (PMergedProjectNames, joined with ", ").
  const mergedProjectNames = [...new Set(
    (form.mergedInvoices.length > 0
      ? form.mergedInvoices.map((m) => m.projectName || "")
      : String(form.mergedProjects ?? "").split(", ")
    ).map((n) => n.trim()).filter(Boolean),
  )];
  const handleMergeClear = useCallback(() => {
    setForm((prev) => ({ ...prev, mergedInvoices: [] }));
  }, []);
  const mergedSummary = form.mergedInvoices.length > 0
    ? { count: form.mergedInvoices.length, totalAmount: form.mergedInvoices.reduce((s, m) => s + m.amount, 0), label: form.mergedInvoices.length === 1 ? form.mergedInvoices[0].docNo : `${form.mergedInvoices.length} invoices` }
    : null;

  // Auto-select the matching invoice for re-issue once expenseOptions loads
  useEffect(() => {
    if (!reissueCtx || !expenseOptions.length || form.expenseId) return;
    const ref = reissueCtx.expenseRef;
    if (!ref) return;
    const opt =
      expenseOptions.find((o) => o.docNo === ref) ??
      expenseOptions.find(
        (o) =>
          o.label.startsWith(ref + " ") || o.label.startsWith(ref + " —"),
      );
    if (opt) handleExpenseSelect(opt.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenseOptions, reissueCtx]);

  // Auto-select the invoice + fill filters when coming from On A/C Adjustment
  useEffect(() => {
    if (!oaAdjustCtx?.invoiceDocNo || !expenseOptions.length || form.expenseId) return;
    const ref = oaAdjustCtx.invoiceDocNo;
    const opt =
      expenseOptions.find((o) => o.docNo === ref) ??
      expenseOptions.find((o) => o.value === ref) ??
      expenseOptions.find((o) => o.label.startsWith(ref + " ") || o.label.startsWith(ref + " —"));
    if (!opt) return;
    // Fill the filter bar so it matches the invoice context
    setBookingFilters({
      company: opt.companyName ?? "",
      project: opt.projectName ?? "",
      year: opt.financialYear ?? "",
      supplier: opt.supplierName ?? opt.partyName ?? "",
    });
    // Select the invoice — this fills company, project, amount in the form
    handleExpenseSelect(opt.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expenseOptions, oaAdjustCtx?.invoiceDocNo]);

  // When OA Adjust context is active: cap the payment amount at min(invoiceAmount, oaBalance)
  useEffect(() => {
    if (!oaAdjustCtx || form.amount == null || form.amount <= 0) return;
    const oaBal = oaAdjustCtx.availableBalance;
    const cappedAmount = Math.min(form.amount, oaBal);
    if (cappedAmount !== form.amount) {
      setForm((prev) => ({ ...prev, amount: cappedAmount }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.amount, oaAdjustCtx?.availableBalance]);

  // Fetch On Account balance when invoice changes
  useEffect(() => {
    setUseOnAccountBalance(false); // off by default: the balance is shown, and only adjusted if the user turns it on
    if (!form.expenseRef) { setOaBalance(0); return; }
    getOABalanceByRef(form.expenseRef)
      .then((d) => setOaBalance(d.balance ?? 0))
      .catch(() => setOaBalance(0));
  }, [form.expenseRef]);

  // Invoice outstanding before any on-account offset — same computation the
  // "On Account Balance" card's preview uses, hoisted here so the actual
  // Amount field (what gets paid via this bank/cheque transaction) can react
  // to it too instead of only the informational preview text reacting.
  const oaInvoiceRemaining = useMemo(() => {
    if (!form.expenseRef) return 0;
    const opt = expenseOptions.find(
      (o) => o.id === form.expenseId || o.docNo === form.expenseRef,
    );
    const grnTotal = grnGstBreakdown?.totals?.totalInclGST ?? 0;
    const netAmt = grnTotal > 0 ? grnTotal : (opt?.amount ?? 0);
    return resolveOutstanding(netAmt, formLiveRemaining, formKnownTotalPaid ?? opt?.totalPaid);
  }, [form.expenseRef, form.expenseId, expenseOptions, grnGstBreakdown, formLiveRemaining, formKnownTotalPaid]);

  const oaPreview = useMemo(
    () => (oaBalance > 0.01 ? previewOAAdjustment(oaBalance, oaInvoiceRemaining) : null),
    [oaBalance, oaInvoiceRemaining],
  );

  // Real-time: the actual bank/cheque Amount due is the invoice outstanding
  // minus whatever on-account credit is being applied — recompute the moment
  // the toggle changes (or the balance/invoice does), not just the preview text.
  useEffect(() => {
    if (!form.expenseRef || !oaPreview || oaPreview.applyAmount <= 0) return;
    const target = useOnAccountBalance ? oaPreview.invoiceRemainingAfter : oaInvoiceRemaining;
    setForm((prev) => (prev.amount === target ? prev : { ...prev, amount: target }));
  }, [useOnAccountBalance, oaPreview, oaInvoiceRemaining, form.expenseRef]);

  // Fetch payment chain for the form view whenever an invoice is linked
  useEffect(() => {
    if (!form.expenseRef) {
      setFormChainData(null);
      return;
    }
    let cancelled = false;
    setLoadingFormChain(true);
    getPaymentChain(form.expenseRef)
      .then((data) => { if (!cancelled) setFormChainData(data); })
      .catch(() => { if (!cancelled) setFormChainData(null); })
      .finally(() => { if (!cancelled) setLoadingFormChain(false); });
    return () => { cancelled = true; };
  }, [form.expenseRef]);

  // Once chain data loads, derive the live remaining from chain payments (source of truth).
  // ENetAmount is the net payable (base + GST + adjustments), minus TDS
  // withheld at source (never actually paid to the supplier — see
  // backend/utils/syncBillStatus.js for the same formula server-side).
  // BounceCharge is excluded because it's paid to the bank, not the supplier.
  useEffect(() => {
    if (!formChainData || editingId) return;
    const inv = formChainData.invoice;
    if (!inv) return;
    const grossAmt = parseFloat(String(inv.ENetAmount ?? inv.EAmount ?? 0)) || 0;
    const fullAmt = Math.max(0, grossAmt - (parseFloat(String(inv.TDSAmount ?? 0)) || 0));
    if (!fullAmt) return;
    const { totalPaid: paidExcludingBounced, remaining: liveRemaining } =
      computePaymentStatus(fullAmt, formChainData.payments);
    // formLiveRemaining is always the true invoice outstanding (excludes bounced payments).
    setFormLiveRemaining(liveRemaining);

    // When re-issuing a bounced cheque, pre-fill with the bounced payment's original amount
    // (not the full outstanding) — re-issue clears only that specific bounced cheque.
    if (reissueCtx) {
      const bouncedPayment = formChainData.payments.find(
        (p) => p.PPaymentID === reissueCtx.replacesPaymentId
      );
      if (bouncedPayment) {
        const bouncedAmt = parseFloat(String(bouncedPayment.PAmount ?? 0)) || 0;
        setForm((prev) => ({ ...prev, amount: bouncedAmt }));
      }
      return;
    }

    if (paidExcludingBounced > 0 && liveRemaining > 0) {
      setForm((prev) => ({ ...prev, amount: liveRemaining }));
    }
  }, [formChainData, editingId, reissueCtx]);

  const clearExpenseLink = () => {
    setForm((prev) => ({
      ...prev,
      expenseId: "",
      expenseRef: "",
      parentDocNo: "",
      rootExBDocNo: "",
      project: "",
      company: "",
      amount: null,
      docType: "",
      baseAmount: null,
      cgstRate: null,
      sgstRate: null,
      igstRate: null,
      billingTermsData: null,
    }));
    setLinkedGRNs([]);
    setGrnGstBreakdown(null);
    setOaAdjustmentsForInvoice([]);
    setFormLiveRemaining(null);
    setFormKnownTotalPaid(null);
    setSupplierBookingFilter("");
  };

  // ── Bank selection ─────────────────────────────────────────────────────────

  const handleBankSelect = (bankIdStr: string) => {
    if (!bankIdStr) {
      set("bankId", null);
      set("bankName", "");
      return;
    }
    const bank = banks.find((b) => String(b.id) === bankIdStr);
    set("bankId", bank?.id ?? null);
    set("bankName", bank?.label?.split(" — ")[0] ?? "");
    // Reset cheque lot when bank changes
    set("chequeLotId", null);
    set("chequeLotNumber", "");
    set("chequeNo", "");
    // Reset selected card when bank changes (cards are bank-specific)
    set("cardId", null);
    // A Cash in Hand bank isn't a real bank account — picking one locks the
    // Payment Mode to Cash the same way clicking the Cash chip would,
    // instead of leaving it possible to record e.g. a Cheque "from"
    // cash-in-hand. Matched by LHeadCode prefix, not the display label, so
    // a rename in Bank Master can't silently break it — "CASH-IN-HAND" is
    // the original global head (migration 418), "CASH-C-<companyId>" is
    // each company's own (see generalLedger.js's ensureCashInHandHead).
    if (bank?.code?.startsWith("CASH-")) {
      handleModeChange("Cash");
    }
  };

  // ── Validation ─────────────────────────────────────────────────────────────

  const validate = (): boolean => {
    if (!form.paymentName.trim()) {
      toast.warning("Enter what this payment is for.");
      return false;
    }
    if (!form.mode) {
      toast.warning("Select how this is being paid.");
      return false;
    }
    if (!form.date) {
      toast.warning("Pick the payment date.");
      return false;
    }

    const isChequeMode =
      form.mode === "Cheque" || form.mode === "Post-Dated Cheque";
    const isDigitalMode = ["NEFT", "UPI", "RTGS", "IMPS", "Card"].includes(
      form.mode,
    );

    if (isChequeMode) {
      if (!form.bankId) {
        toast.warning("Select the bank account to pay from.");
        return false;
      }
      if (!form.chequeLotId) {
        toast.warning("This bank has no active cheque book. Add one in Cheque Master, or pick another bank.");
        return false;
      }
      if (!form.chequeNo) {
        toast.warning("Select a cheque number from the cheque book.");
        return false;
      }
      if (form.mode === "Post-Dated Cheque" && !form.chequeDate) {
        toast.warning("Pick the date written on the post-dated cheque.");
        return false;
      }
      if (form.mode === "Post-Dated Cheque" && form.chequeDate) {
        const validUntil = new Date(form.chequeDate);
        validUntil.setMonth(validUntil.getMonth() + 3);
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        if (validUntil < today) {
          toast.warning("This post-dated cheque's date has passed. Pick a current cheque date.");
          return false;
        }
      }
      // Plain Cheque (not PDC) can be backdated to when it was actually
      // issued, but never dated in the future — a future-dated cheque is by
      // definition a Post-Dated Cheque, its own mode.
      if (form.mode === "Cheque" && form.chequeDate) {
        const todayStr = new Date().toISOString().slice(0, 10);
        if (form.chequeDate > todayStr) {
          toast.warning("Cheque date cannot be in the future — use Post-Dated Cheque for a future date.");
          return false;
        }
      }
    }

    if (form.mode === "Cash" && !form.amount) {
      toast.warning("Enter the cash amount.");
      return false;
    }

    if ((form.expenseHeadAllocations?.length ?? 0) > 0) {
      const allocSum = Math.round(
        (form.expenseHeadAllocations ?? []).reduce((s, r) => s + (Number(r.amount) || 0), 0) * 100,
      ) / 100;
      const target = Math.round((form.amount ?? 0) * 100) / 100;
      if (Math.abs(allocSum - target) > 0.5) {
        toast.error(
          `Expense Head amounts (₹${allocSum.toFixed(2)}) must add up to the payment amount (₹${target.toFixed(2)}).`,
        );
        return false;
      }
      if ((form.expenseHeadAllocations ?? []).some((r) => !r.lHeadId)) {
        toast.warning("Select a ledger on every Expense Head row.");
        return false;
      }
    }

    // A merged payment (migration 501) is the invoice-linked case too, just
    // several invoices at once — every one of them already had its own TDS
    // withheld individually when THAT invoice was posted, so (unlike a
    // genuine direct/no-invoice payment) it never needs a fresh TDS pick
    // here. Without this guard, merging cleared form.expenseRef and this
    // check misread that as "no invoice linked, TDS due" for a payment that
    // in fact settles several TDS-already-handled invoices.
    if (form.mergedInvoices.length === 0 && (!form.expenseRef || selectedContract) && tdsEligibility?.thresholdMet && !form.tdsId) {
      toast.warning("TDS is due on this payment — select the TDS section.");
      return false;
    }

    if (form.expenseRef && !selectedContract && invoiceTdsPreview?.blocked) {
      toast.error(invoiceTdsPreview.message || "TDS is due on this invoice but none was selected — please correct the invoice first.");
      return false;
    }

    if (form.mode === "Bank Charges" && !form.bankId) {
      toast.warning("Select the bank account that charged it.");
      return false;
    }

    if (isDigitalMode) {
      if (!form.bankId) {
        toast.warning("Select the bank account to pay from.");
        return false;
      }
      if (form.mode === "NEFT" && !form.neftNumber.trim()) {
        toast.warning("Enter the NEFT UTR number.");
        return false;
      }
      if (form.mode === "UPI" && !form.upiTransactionId.trim()) {
        toast.warning("Enter the UPI transaction ID.");
        return false;
      }
      if (form.mode === "RTGS" && !form.rtgsReference.trim()) {
        toast.warning("Enter the RTGS reference number.");
        return false;
      }
      if (form.mode === "IMPS" && !form.impsReference.trim()) {
        toast.warning("Enter the IMPS reference number.");
        return false;
      }
      if (form.mode === "Card" && !form.cardReference.trim()) {
        toast.warning("Enter the card transaction or approval ID.");
        return false;
      }
    }

    return true;
  };

  // ── Save ───────────────────────────────────────────────────────────────────

  // Amend (an approved payment): the form opens as for an edit; saving raises an amendment for approval instead.
  const amend = useAmendMode("payment", "Payment", { onRaised: () => cancelForm() });

  const handleSave = async () => {
    if (!validate()) return;

    const payload = {
      // BaseTransactionSchema fields
      companyId: form.company || null,
      projectId: form.projectSite || form.project || null,
      docDate: form.date || "",
      docTypeId: form.docType || null,
      remarks: form.paymentName || null,
      notes: form.notes || null,
      // PaymentPayloadSchema fields
      supplierId: form.expenseRef || null,
      partyId: form.partyId ?? null,
      bankId: form.bankId ?? null,
      amount: form.amount ?? 0,
      // "Merge invoices into one payment" (migration 501) — the backend
      // re-resolves company/project/party/amount from these ids itself
      // (never trusts the client's own values for a merge), so what's sent
      // above for those fields only matters for the non-merged case.
      ExpenseBookingIds: form.mergedInvoices.length > 0
        ? form.mergedInvoices.map((m) => m.expenseBookingId)
        : undefined,
      // Extended payment fields (passed through for backend processing)
      // NewPayment.PBankName is NOT NULL — `form.bankName || null` sent a
      // hard NULL (violating that constraint) any time bankName happened
      // to be empty, which is exactly the state a record loads into when
      // it was created without one (e.g. a CRM refund's spawned voucher —
      // see crmRefunds.js's finance-approve route) and the bank picker's
      // own filteredBanks list didn't yet include the already-assigned
      // bank to re-select it from. Re-derive fresh from whichever bank is
      // actually selected right now so it's never out of sync with
      // bankId, and fall back to "" (a real, valid string for this
      // column) rather than null.
      bankName: (form.bankId != null
        ? banks.find((b) => String(b.id) === String(form.bankId))?.label?.split(" — ")[0]
        : null) || form.bankName || "",
      parentDocNo: form.parentDocNo || null,
      rootExBDocNo: form.rootExBDocNo || null,
      mode: form.mode || null,
      // Cheque
      chequeNo: form.chequeNo || null,
      chequeLotId: form.chequeLotId ?? null,
      chequeLotNumber: form.chequeLotNumber || null,
      chequeDate: form.chequeDate || null,
      chequeAccountNumber: form.chequeAccountNumber || null,
      chequeIfsc: form.chequeIfsc || null,
      isPostDated: form.isPostDated,
      // Digital
      neftNumber: form.neftNumber || null,
      upiTransactionId: form.upiTransactionId || null,
      rtgsReference: form.rtgsReference || null,
      impsReference: form.impsReference || null,
      cardReference: form.cardReference || null,
      cardId: form.cardId ?? null,
      ContractId: form.contractId ? Number(form.contractId) : null,
      JVLineId: form.jvLineId ?? null,
      tagChange: !!editingId && tagTouched,
      // Direct Expense Payment (migration 303) — pay one or more Expense
      // Heads straight from the bank instead of a Party/Invoice.
      EExpenseHeadAllocations:
        form.expenseHeadAllocations && form.expenseHeadAllocations.length > 0
          ? form.expenseHeadAllocations
              .filter((r) => r.lHeadId && r.amount > 0)
              .map((r) => ({ lHeadId: r.lHeadId, amount: r.amount }))
          : [],
      // TDS (migration 304) — only meaningful for a direct (no invoice
      // linked) payment; ignored server-side for an invoice-linked one,
      // which always inherits the invoice's own snapshot instead.
      TDSId: form.tdsId || null,
      // "Keep the balance on his on account" — unchecked means don't let the
      // approve-time hook auto-apply this party's on-account balance.
      oaSkipAutoApply: oaBalance > 0.01 ? !useOnAccountBalance : undefined,
      // Re-issue fields
      ...(reissueCtx ? {
        ReplacesPaymentId: reissueCtx.replacesPaymentId,
        BounceCharge: bounceCharge ? parseFloat(bounceCharge) : null,
        // Total = original amount + bounce charge
        amount: (form.amount ?? 0) + (bounceCharge ? parseFloat(bounceCharge) : 0),
      } : {}),
    } as any;

    try {
      setSaving(true);
      if (editingId) {
        if (await amend.intercept(editingId, payload)) return;
        await updatePayment(editingId, payload);
        toast.success("Payment updated");
      } else {
        await addPayment(payload);
        toast.success(reissueCtx ? "Re-issue payment saved. Linked to original." : "Payment saved.");
      }
      queryClient.invalidateQueries({ queryKey: ["payments"], exact: false });
      queryClient.invalidateQueries({ queryKey: ["expense-options-payment"] });
      queryClient.invalidateQueries({ queryKey: ["payment-payable-jv-lines"] });
      cancelForm();
    } catch (err: any) {
      toast.error("Couldn't save the payment. " + err.message);
    } finally {
      setSaving(false);
    }
  };

  // ── Delete ─────────────────────────────────────────────────────────────────

  const handleDelete = async (id: string) => {
    try {
      await deletePayment(id);
      toast.success("Payment deleted");
      queryClient.invalidateQueries({ queryKey: ["payments"], exact: false });
      queryClient.invalidateQueries({ queryKey: ["expense-options-payment"] });
      queryClient.invalidateQueries({ queryKey: ["payment-payable-jv-lines"] });
      setDeleteId(null);
    } catch (err: any) {
      toast.error("Couldn't delete the payment. " + err.message);
    }
  };

  // ── Derived ────────────────────────────────────────────────────────────────

  const isChequeMode =
    form.mode === "Cheque" || form.mode === "Post-Dated Cheque";
  const isDigitalMode = ["NEFT", "UPI", "RTGS", "IMPS", "Card"].includes(
    form.mode,
  );
  const isCashMode = form.mode === "Cash";

  // ─────────────────────────────────────────────────────────────────────────────

  return (
    <>
      {amend.dialog}
      <Breadcrumbs items={["Dashboard", "Finance", "Payments"]} />
      <SheetShell
        eyebrow="CivilierERP · Finance"
        title="Payments"
        subtitle="Record and track payments linked to expense bookings"
        action={
          view === "list" ? (
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {rights.canCreate && (
                <Button
                  onClick={openNew}
                  className="shrink-0 bg-foreground text-card hover:bg-foreground/85 font-heading font-semibold uppercase tracking-[0.1em] px-3 sm:px-4 py-2 text-[0.625rem] h-auto"
                >
                  <Plus size={13} className="sm:mr-1" />
                  <span className="hidden sm:inline">New Payment</span>
                </Button>
              )}
              <ExportMenu
                data={records as unknown as Record<string, unknown>[]}
                fetchData={fetchAllPaymentsForExport}
                columns={EXPORT_COLUMNS}
                title="Payment Management"
                filename="payments"
                subtitle={
                  companyFilter
                    ? `Company: ${companyOptions.find((c) => String(c.id) === companyFilter)?.label || companyFilter}`
                    : undefined
                }
                companyName={
                  selectedCompanyDetail?.name ||
                  selectedCompanyDetail?.short_name ||
                  undefined
                }
                logoBase64={selectedCompanyDetail?.logo || undefined}
                disabled={
                  !rights.canExport || isLoading || records.length === 0
                }
              />
              <button
                onClick={() => refetchPayments()}
                className="flex items-center gap-1.5 px-2.5 sm:px-3 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-foreground border border-foreground hover:bg-primary/10 transition-colors"
              >
                <RefreshCw size={13} />
                <span className="hidden sm:inline">Refresh</span>
              </button>
            </div>
          ) : undefined
        }
      >
        {/* ── Summary stats ── */}
        {view === "list" && (
          <div className="statrow">
            {[
              { label: "Total paid", value: formatINR(totalAmount), note: "all matching payments" },
              { label: "By cheque", value: String(chequeCount), note: "payments" },
              { label: "By cash", value: String(cashCount), note: "payments" },
            ].map((x) => (
              <div key={x.label}>
                <p className="label">{x.label}</p>
                <p className="figure" style={{ fontSize: "clamp(22px, 2.4vw, 32px)", marginTop: 9, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{x.value}</p>
                <p style={{ fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.note}</p>
              </div>
            ))}
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════════════ */}
        {/* FORM VIEW                                                          */}
        {/* ══════════════════════════════════════════════════════════════════ */}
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
              <h2 className="font-heading text-sm font-bold text-foreground">{editingId ? "Edit payment" : "New payment"}</h2>
            </div>

            <div className="px-5 sm:px-6 py-6 space-y-7">
              {/* ── 1. Link Expense Booking ── */}
              <div className="space-y-3">
                <SectionHeader icon={Link2} label="Expense Booking" />

                {/* Filter bar + picker — only shown before a booking is linked */}
                {!form.expenseRef &&
                  (() => {
                    const filteredOptions = expenseOptions.filter((o) => {
                      // Never show fully-paid invoices in the new payment dropdown
                      if ((o as any).billStatus === "Paid") return false;
                      if (
                        bookingFilters.company &&
                        (o.companyName ?? "") !== bookingFilters.company
                      )
                        return false;
                      if (
                        bookingFilters.project &&
                        (o.projectName ?? "") !== bookingFilters.project
                      )
                        return false;
                      if (
                        bookingFilters.year &&
                        (o.financialYear ?? "") !== bookingFilters.year
                      )
                        return false;
                      if (
                        bookingFilters.supplier &&
                        (o.supplierName ?? "") !== bookingFilters.supplier
                      )
                        return false;
                      return true;
                    });

                    return (
                      <div className="space-y-3">
                        <FilterBar
                          companyOptions={companyOptions}
                          projectOptions={projectOptions}
                          supplierOptions={supplierOptions}
                          finYearOptions={finYearOptions}
                          filters={bookingFilters}
                          selectedCompanyId={
                            bookingFilters.company
                              ? (companyOptions.find(
                                  (c) => c.label === bookingFilters.company,
                                )?.id ?? null)
                              : null
                          }
                          onChange={(key, val) => {
                            setBookingFilters((prev) => {
                              const next = { ...prev, [key]: val };
                              // When company changes, clear project if it no longer belongs to the new company
                              if (key === "company") {
                                const newCompanyId = val
                                  ? (companyOptions.find((c) => c.label === val)
                                      ?.id ?? null)
                                  : null;
                                if (prev.project) {
                                  const projStillValid = newCompanyId
                                    ? projectOptions.some(
                                        (p) =>
                                          p.label === prev.project &&
                                          (p.belongs_to === newCompanyId ||
                                            isProjectVisibleToCompany(p, newCompanyId)),
                                      )
                                    : true;
                                  if (!projStillValid) next.project = "";
                                }
                              }
                              return next;
                            });
                          }}
                        />
                        {!!loanDisbursementCompanyId && (undisbursedLoansLoading || undisbursedLoans.length > 0) && (
                          <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
                            <p className="text-xs font-heading font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                              Loan Disbursement — loans not yet posted to GL
                            </p>
                            {undisbursedLoansLoading ? (
                              <p className="text-[0.6875rem] text-muted-foreground">Checking for undisbursed loans…</p>
                            ) : (
                              <div className="space-y-1.5">
                                {undisbursedLoans.map((loan) => {
                                  const isInterCompany = loan.LoanType === "Inter-Company";
                                  return (
                                    <div
                                      key={loan.LoanId}
                                      className="flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-md bg-background border border-border"
                                    >
                                      <div className="min-w-0">
                                        <p className="font-heading tabular-nums text-xs font-semibold text-foreground truncate">
                                          {loan.LoanNo}{" "}
                                          {isInterCompany
                                            ? loan.BorrowerCompanyName ? `— to ${loan.BorrowerCompanyName}` : ""
                                            : loan.BorrowerCustomerName ? `— to ${loan.BorrowerCustomerName}` : ""}
                                        </p>
                                        <p className="text-[0.6875rem] text-muted-foreground">
                                          {formatINR(loan.Amount)} · sanctioned {new Date(loan.LoanDate).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                                          {!isInterCompany && " · Customer Loan"}
                                        </p>
                                      </div>
                                      <button
                                        type="button"
                                        disabled={disbursingLoanId === loan.LoanId}
                                        onClick={() => handleDisburseLoan(loan)}
                                        className="shrink-0 px-3 py-1 rounded-md text-[0.6875rem] font-heading font-semibold bg-amber-600 text-white hover:bg-amber-600/90 transition-colors disabled:opacity-50"
                                      >
                                        {disbursingLoanId === loan.LoanId ? "Disbursing…" : "Disburse"}
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        )}
                        <ExpenseBookingPicker
                          options={filteredOptions}
                          value={form.expenseId}
                          onChange={(id, amount) => {
                            setTagTouched(true);
                            return handleExpenseSelect(id, amount);
                          }}
                          loading={loadingExpense}
                          contracts={contractOptions}
                          contractsLoading={contractsLoading}
                          selectedContract={selectedContract}
                          onContractSelect={(c) => {
                            setTagTouched(true);
                            handleContractSelect(c);
                          }}
                          onContractClear={clearContractLink}
                          jvLines={jvLineOptions}
                          jvLinesLoading={jvLinesLoading}
                          selectedJVLine={selectedJVLine}
                          savedTag={
                            !editingId || tagTouched
                              ? null
                              : form.jvNo
                                ? { kind: "JV", label: form.jvNo }
                                : form.mergedDocNos?.length
                                  ? { kind: "Merged", label: form.mergedDocNos.join(", ") }
                                  : form.expenseRef
                                    ? { kind: "EXB", label: form.expenseRef }
                                    : null
                          }
                          onJVLineSelect={(line) => {
                            setTagTouched(true);
                            handleJVLineSelect(line);
                          }}
                          onJVLineClear={clearJVLineLink}
                          onMergeConfirm={(selected) => {
                            setTagTouched(true);
                            handleMergeConfirm(selected);
                          }}
                          mergedSummary={mergedSummary}
                          onMergeClear={handleMergeClear}
                          onRefreshOptions={refetchExpenseOptions}
                        />
                        <div className="flex items-center gap-2 pt-1">
                          {filteredOptions.length === 0 && !loadingExpense && (
                            <p className="text-[0.6875rem] text-muted-foreground">Invoice not visible?</p>
                          )}
                          <button
                            type="button"
                            disabled={syncingBalances}
                            className="flex items-center gap-1 text-[0.6875rem] text-primary underline underline-offset-2 hover:opacity-80 transition-opacity disabled:opacity-50"
                            onClick={async () => {
                              setSyncingBalances(true);
                              try {
                                const r = await fetchWithAuth("/api/new-payment/recalculate-balances", { method: "POST" });
                                const d = await r.json().catch(() => ({}));
                                await queryClient.invalidateQueries({ queryKey: ["expense-options-payment"] });
                                toast.success(`Balances synced (${d.updated ?? 0} invoices updated)`);
                              } catch {
                                toast.error("Couldn't recalculate the invoice balances. Please try again.");
                              } finally {
                                setSyncingBalances(false);
                              }
                            }}
                          >
                            {syncingBalances && <div className="w-2.5 h-2.5 border border-primary border-t-transparent rounded-full animate-spin" />}
                            {syncingBalances ? "Syncing…" : "Sync invoice balances"}
                          </button>
                        </div>
                      </div>
                    );
                  })()}

                {!form.expenseRef && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-1">
                    <Field label="Company">
                      <div className="relative">
                        <Building2
                          size={13}
                          className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                        />
                        <select
                          value={(() => {
                            const asNum = parseInt(form.company, 10);
                            if (
                              !isNaN(asNum) &&
                              String(asNum) === form.company.trim()
                            )
                              return String(asNum);
                            const matched = companyOptions.find(
                              (c) => c.label === form.company,
                            );
                            return matched ? String(matched.id) : "";
                          })()}
                          onChange={(e) => {
                            const id = e.target.value;
                            const label =
                              companyOptions.find((c) => String(c.id) === id)
                                ?.label || "";
                            set("company", label);
                            set("project", "");
                            set("projectSite", "");
                          }}
                          className="w-full appearance-none pl-8 pr-7 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                        >
                          <option value="">Select company…</option>
                          {companyOptions.map((c) => (
                            <option key={c.id} value={String(c.id)}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                        <ChevronDown
                          size={11}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                        />
                      </div>
                    </Field>
                    <Field label="Project / Site">
                      {/* A merge across the company's projects names every one of them, not just the first. */}
                      {mergedProjectNames.length > 1 ? (
                        <div className="flex items-center gap-2">
                          <FolderKanban size={13} className="text-muted-foreground shrink-0" />
                          <ReadOnlyField value={mergedProjectNames.join(", ")} placeholder="" />
                        </div>
                      ) : (
                      <div className="relative">
                        <FolderKanban
                          size={13}
                          className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                        />
                        <select
                          value={(() => {
                            const matched = projectOptions.find(
                              (p) =>
                                p.label === form.project ||
                                p.label === form.projectSite,
                            );
                            return matched ? String(matched.id) : "";
                          })()}
                          onChange={(e) => {
                            const id = e.target.value;
                            const label =
                              projectOptions.find((p) => String(p.id) === id)
                                ?.label || "";
                            set("project", label);
                            set("projectSite", label);
                          }}
                          className="w-full appearance-none pl-8 pr-7 py-2 rounded-lg border border-border bg-background text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                        >
                          <option value="">Select project…</option>
                          {(() => {
                            const asNum = parseInt(form.company, 10);
                            const companyId =
                              !isNaN(asNum) &&
                              String(asNum) === form.company.trim()
                                ? asNum
                                : (companyOptions.find(
                                    (c) => c.label === form.company,
                                  )?.id ?? null);
                            return (
                              companyId
                                ? projectOptions.filter((p) =>
                                    isProjectVisibleToCompany(p, companyId),
                                  )
                                : projectOptions
                            ).map((p) => (
                              <option key={p.id} value={String(p.id)}>
                                {p.label}
                              </option>
                            ));
                          })()}
                        </select>
                        <ChevronDown
                          size={11}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                        />
                      </div>
                      )}
                    </Field>
                    <Field
                      label="Payee / Party"
                      hint="Required for On Account tracking — who this payment is being made to"
                    >
                      {/* Searchable: type part of a name (or its group - Vendors, Contractors...) to narrow the list. */}
                      <div className="relative">
                        <SearchableNativeSelect
                          value={form.partyId !== null ? String(form.partyId) : ""}
                          searchPlaceholder="Search party…"
                          onChange={(e) => {
                            const id = e.target.value;
                            const opt = supplierOptions.find((s) => String(s.id) === id);
                            set("partyId", id ? Number(id) : null);
                            set("paidTo", opt?.label || "");
                          }}
                        >
                          <option value="">Select party…</option>
                          {partyGroups.map((g) => (
                            <optgroup key={g.label} label={g.label}>
                              {g.parties.map((s) => (
                                <option key={s.id} value={String(s.id)}>
                                  {s.label}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </SearchableNativeSelect>
                      </div>
                    </Field>
                    {renderTdsField()}
                  </div>
                )}

                {/* Direct Expense Payment (migration 303) — an alternative to
                    picking a Party above: split the payment across one or
                    more Expense Heads instead, debited directly with no
                    counter-party at all (e.g. paying a courier or bank
                    charge with no invoice/vendor on file). */}
                {!form.expenseRef && !selectedContract && (() => {
                  const expanded = showExpenseHeadPayment || (form.expenseHeadAllocations?.length ?? 0) > 0;
                  return (
                    <div className="space-y-2">
                      {!expanded ? (
                        <button
                          type="button"
                          onClick={() => setShowExpenseHeadPayment(true)}
                          className="text-[0.6875rem] text-primary underline underline-offset-2 hover:opacity-80 transition-opacity"
                        >
                          or pay Expense Head(s) directly →
                        </button>
                      ) : (
                        <Field
                          label="Expense Head"
                          hint="Pay one or more ledger heads directly — no party required. Must add up to the amount below."
                        >
                          <ExpenseHeadAllocationEditor
                            rows={form.expenseHeadAllocations ?? []}
                            onChange={(rows) => set("expenseHeadAllocations", rows)}
                            targetAmount={form.amount ?? 0}
                          />
                          {(form.expenseHeadAllocations?.length ?? 0) === 0 && (
                            <button
                              type="button"
                              onClick={() => setShowExpenseHeadPayment(false)}
                              className="mt-1.5 text-[0.6875rem] text-muted-foreground hover:text-foreground transition-colors"
                            >
                              Cancel — pay a Party instead
                            </button>
                          )}
                        </Field>
                      )}
                    </div>
                  );
                })()}

                {form.expenseRef && selectedContract && (
                  <AutoFillBanner
                    docNo={selectedContract.DocNo || form.expenseRef}
                    label="Linked to contract"
                    onClear={clearContractLink}
                  />
                )}

                {form.expenseRef && !selectedContract && (
                  <AutoFillBanner
                    docNo={form.expenseRef}
                    onClear={clearExpenseLink}
                  />
                )}

                {/* TDS (migration 304) — invoice-linked payment always
                    inherits the invoice's own snapshot read-only; this is
                    a live preview of exactly what will be applied (or what
                    will block the save) on save, from the same resolver. */}
                {form.expenseRef && !selectedContract && invoiceTdsPreview?.blocked && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3">
                    <AlertCircle size={14} className="text-destructive shrink-0 mt-0.5" />
                    <p className="text-xs text-destructive">
                      {invoiceTdsPreview.message || "TDS is due on this invoice but none was selected — please correct the invoice before paying it."}
                    </p>
                  </div>
                )}
                {form.expenseRef && !selectedContract && !invoiceTdsPreview?.blocked && invoiceTdsPreview?.thresholdMet && (invoiceTdsPreview.tdsAmount ?? 0) > 0 && (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/25 bg-amber-500/5 px-4 py-3">
                    <div className="flex items-center gap-2 text-xs text-foreground">
                      <span>
                        TDS <span className="font-semibold">{invoiceTdsPreview.tdsName || invoiceTdsPreview.tdsNature}</span>
                        {invoiceTdsPreview.tdsPercentage != null && <span className="text-muted-foreground"> — {invoiceTdsPreview.tdsPercentage}%</span>}
                        {" "}(inherited from invoice)
                      </span>
                    </div>
                    <span className="text-xs font-heading tabular-nums text-muted-foreground whitespace-nowrap">
                      TDS {formatINR(invoiceTdsPreview.tdsAmount)} · Net {formatINR(Math.max(0, (form.amount || 0) - invoiceTdsPreview.tdsAmount))}
                    </span>
                  </div>
                )}

                {form.expenseRef && selectedContract && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-1">
                    <Field label="Company">
                      <div className="flex items-center gap-2">
                        <Building2
                          size={13}
                          className="text-muted-foreground shrink-0"
                        />
                        <ReadOnlyField
                          value={form.company}
                          placeholder="From contract"
                        />
                      </div>
                    </Field>
                    <Field label="Project / Site">
                      <div className="flex items-center gap-2">
                        <FolderKanban
                          size={13}
                          className="text-muted-foreground shrink-0"
                        />
                        <ReadOnlyField
                          value={form.projectSite}
                          placeholder="From contract"
                        />
                      </div>
                    </Field>
                    <Field label="Contractor">
                      <div className="flex items-center gap-2">
                        <Users
                          size={13}
                          className="text-muted-foreground shrink-0"
                        />
                        <ReadOnlyField
                          value={selectedContract.ContactPerson || form.paidTo || ""}
                          placeholder="From contract"
                        />
                      </div>
                    </Field>
                    <Field label="Contract Doc No">
                      <div className="flex items-center gap-2">
                        <FileText
                          size={13}
                          className="text-muted-foreground shrink-0"
                        />
                        <ReadOnlyField
                          value={selectedContract.DocNo || form.expenseRef}
                          placeholder="Auto-fetched"
                        />
                      </div>
                    </Field>
                    {renderTdsField()}
                  </div>
                )}

                {form.expenseRef && !selectedContract && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-1">
                    <Field label="Company">
                      <div className="flex items-center gap-2">
                        <Building2
                          size={13}
                          className="text-muted-foreground shrink-0"
                        />
                        <ReadOnlyField
                          value={(() => {
                            // form.company may be a raw ID string if ECompanyName was blank
                            const asNum = parseInt(form.company, 10);
                            if (
                              !isNaN(asNum) &&
                              String(asNum) === form.company.trim()
                            ) {
                              return (
                                companyOptions.find((c) => c.id === asNum)
                                  ?.label || form.company
                              );
                            }
                            return form.company;
                          })()}
                          placeholder="From expense booking"
                        />
                      </div>
                    </Field>
                    <Field label="Project / Site">
                      <div className="flex items-center gap-2">
                        <FolderKanban
                          size={13}
                          className="text-muted-foreground shrink-0"
                        />
                        <ReadOnlyField
                          value={form.projectSite}
                          placeholder="From linked GRN"
                        />
                      </div>
                    </Field>
                    <Field label="Supplier / Party">
                      <div className="flex items-center gap-2">
                        <FolderKanban
                          size={13}
                          className="text-muted-foreground shrink-0"
                        />
                        <ReadOnlyField
                          value={
                            expenseOptions.find((o) => o.id === form.expenseId)
                              ?.supplierName || form.paidTo || ""
                          }
                          placeholder={reissueCtx ? "—" : "From expense booking"}
                        />
                      </div>
                    </Field>
                    <Field label="Doc Type">
                      <div className="flex items-center gap-2">
                        <FileText
                          size={13}
                          className="text-muted-foreground shrink-0"
                        />
                        <ReadOnlyField
                          value={form.docType}
                          placeholder="From expense booking"
                        />
                      </div>
                    </Field>
                  </div>
                )}

                {form.expenseRef && linkedGRNs.length > 0 && (
                  <div className="mt-3">
                    <div className="rounded-xl border border-foreground/40 bg-primary/10 px-4 py-3 space-y-2">
                      <div className="flex items-center gap-2 text-xs font-heading font-semibold text-foreground">
                        <Truck size={12} /> Linked GRNs ({linkedGRNs.length})
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {linkedGRNs.map((g) => (
                          <div
                            key={g.GRNID}
                            className="flex items-center gap-2 px-3 py-1.5 rounded-lg border border-foreground/40 bg-background text-xs"
                          >
                            <Truck
                              size={11}
                              className="text-foreground shrink-0"
                            />
                            <span className="font-heading tabular-nums font-semibold text-foreground">
                              {g.GRNNo}
                            </span>
                            {g.PONumber && (
                              <span className="text-muted-foreground hidden sm:inline">
                                · PO: {g.PONumber}
                              </span>
                            )}
                            {g.GRNDate && (
                              <span className="text-muted-foreground">
                                {g.GRNDate.slice(0, 10)}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* ── Outstanding Balance Card ── */}
              {form.expenseRef && (() => {
                const opt = expenseOptions.find((o) => o.id === form.expenseId || o.docNo === form.expenseRef);
                if (!opt || opt.type === "emi") return null;
                // opt.amount is the stored ENetAmount (GST + billing terms
                // already applied server-side) — normally correct, but a
                // handful of GRN-linked bookings have it stuck at the base
                // (pre-GST) amount from before ENetAmount was computed
                // correctly at save time. When there are no active billing
                // terms on this invoice, the live GST-inclusive GRN total is
                // exactly what ENetAmount should equal, so prefer it when it
                // disagrees — self-heals the stale-data case without
                // touching billing-terms-adjusted invoices, where opt.amount
                // legitimately differs from the raw GST-inclusive total.
                let hasActiveBillingTerms = false;
                try {
                  const bt = form.billingTermsData
                    ? JSON.parse(form.billingTermsData)
                    : [];
                  hasActiveBillingTerms =
                    Array.isArray(bt) && bt.some((t: any) => t?.applicable);
                } catch {
                  /* malformed/legacy data — treat as no active terms */
                }
                const grnInclTotal = grnGstBreakdown?.totals?.totalInclGST ?? 0;
                const netAmt =
                  !hasActiveBillingTerms &&
                  grnInclTotal > 0 &&
                  Math.abs(grnInclTotal - (opt.amount ?? 0)) > 0.01
                    ? grnInclTotal
                    : (opt.amount ?? 0);
                // TDS withheld at source is never paid to the supplier — the
                // amount actually payable in cash is netAmt minus it. Computed
                // directly from opt.tdsAmount rather than trusting
                // opt.remainingAmount (ExpenseBooking.ERemainingAmount) to
                // already reflect it: that column is only refreshed at
                // approval and on payment changes, so an invoice whose TDS
                // was added afterward (e.g. via an amendment) can still be
                // stuck showing its pre-TDS figure.
                const tdsAmt = formKnownTdsAmount ?? opt.tdsAmount ?? 0;
                const payableAfterTds = Math.max(0, netAmt - tdsAmt);
                // Use live chain-derived values when available (excludes bounced, subtracts bounce charges).
                // formLiveRemaining is already TDS-net (see the effect that sets it), so
                // paid-so-far is payableAfterTds minus it, not netAmt minus it.
                const livePaid = formLiveRemaining != null ? Math.max(0, payableAfterTds - formLiveRemaining) : null;
                // Real cash paid only — TDS is withheld, not paid to the
                // supplier, so it must never be counted as "Paid" here (it
                // gets its own card below instead). opt.totalPaid's fallback
                // path historically folded TDS into the paid figure the
                // moment it was applied to the invoice; strip it back out.
                const paid = livePaid ?? Math.max(0, (opt.totalPaid ?? 0) - tdsAmt);
                const remaining = formLiveRemaining ?? Math.max(0, payableAfterTds - paid);
                const bStatus = deriveBillStatus(paid, remaining, payableAfterTds);
                return (
                  <div className="rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-primary flex items-center gap-1.5">
                        <Wallet size={9} /> Invoice Balance
                      </p>
                      <span className={`text-[0.625rem] font-semibold px-2 py-0.5 rounded-none border ${
                        bStatus === "Paid"
                          ? "bg-primary/10 border-foreground/40 text-foreground"
                          : bStatus === "Partially Paid"
                          ? "bg-[#ffe2021a] border-amber-500/20 text-amber-700 dark:text-amber-400"
                          : "bg-destructive/10 border-destructive/40 text-destructive"
                      }`}>
                        {bStatus}
                      </span>
                    </div>
                    <div className={`grid gap-2 ${tdsAmt > 0 ? "grid-cols-4" : "grid-cols-3"}`}>
                      <div className="text-center">
                        <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">Invoice Total</p>
                        <p className="font-heading tabular-nums text-xs font-bold text-foreground">{formatINR(netAmt)}</p>
                      </div>
                      {tdsAmt > 0 && (
                        <div className="text-center">
                          <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">TDS Deducted</p>
                          <p className="font-heading tabular-nums text-xs font-bold text-amber-600 dark:text-amber-400">{formatINR(tdsAmt)}</p>
                        </div>
                      )}
                      <div className="text-center">
                        <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">Paid</p>
                        <p className="font-heading tabular-nums text-xs font-bold text-foreground">{formatINR(paid)}</p>
                      </div>
                      <div className="text-center">
                        <p className="text-[0.5625rem] text-muted-foreground uppercase tracking-wider">Outstanding</p>
                        <p className={`font-heading tabular-nums text-xs font-bold ${remaining > 0 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}>
                          {formatINR(remaining)}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* ── Merged Invoices breakdown ── ("merge invoices into one
                  payment" — the amount paid is one combined total, but each
                  invoice's own due amount stays visible here, same as how
                  the GL posting itself breaks the Dr-Supplier leg down per
                  invoice instead of one lump line.) */}
              {form.mergedInvoices.length > 0 && (
                <div className="rounded-xl border border-primary/20 bg-primary/5 px-4 py-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-primary flex items-center gap-1.5">
                      <Layers size={9} /> Merged Invoices ({form.mergedInvoices.length})
                    </p>
                    <span className="font-heading tabular-nums text-xs font-bold text-foreground">{formatINR(form.mergedInvoices.reduce((s, m) => s + m.amount, 0))}</span>
                  </div>
                  <div className="divide-y divide-border/60">
                    {form.mergedInvoices.map((m) => (
                      <div key={m.expenseBookingId} className="flex items-center justify-between gap-2 py-1.5">
                        <span className="font-heading tabular-nums text-[0.6875rem] text-foreground truncate">{m.docNo}</span>
                        <span className="font-heading tabular-nums text-[0.6875rem] font-semibold text-foreground shrink-0">{formatINR(m.amount)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* ── On A/C Adjustment context banner ── */}
              {oaAdjustCtx && (
                <div className="rounded-xl border border-foreground/40 bg-primary/10 px-4 py-3 flex items-center justify-between">
                  <div>
                    <p className="text-[0.625rem] font-semibold uppercase tracking-widest text-foreground">
                      On A/C Adjustment — {oaAdjustCtx.partyName}
                    </p>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Select an invoice for this party — the On A/C balance will auto-apply on save
                    </p>
                    <p className="text-[0.625rem] text-muted-foreground mt-0.5">
                      Source: {oaAdjustCtx.sourceDocNo}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="font-heading tabular-nums text-sm font-bold text-foreground">
                      {typeof formatINR === "function" ? formatINR(oaAdjustCtx.availableBalance) : `₹${oaAdjustCtx.availableBalance}`}
                    </span>
                    <button
                      type="button"
                      onClick={() => { setOaAdjustCtx(null); setOaBalance(0); }}
                      className="text-[0.625rem] text-muted-foreground hover:text-foreground underline"
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              )}

              {/* ── On Account Balance section ── */}
              {form.expenseRef && oaBalance > 0.01 && (() => {
                const preview = oaPreview;
                if (!preview || preview.applyAmount <= 0) return null; // invoice already fully covered — nothing to offer

                return (
                  <div className="rounded-2xl border border-foreground/40 bg-gradient-to-br via-foreground/20/[0.07] via-foreground/20/[0.03] to-transparent overflow-hidden shadow-sm">
                    <div className="flex items-center justify-between gap-3 px-4 py-3.5 border-b border-foreground/40">
                      <div className="flex items-center gap-2.5">
                        <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-primary/10 shrink-0">
                          <Wallet size={15} className="text-foreground" />
                        </div>
                        <div>
                          <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-foreground">
                            On Account Balance
                          </p>
                          <p className="text-[0.625rem] text-muted-foreground mt-0.5">Available for this supplier</p>
                        </div>
                      </div>
                      <span className="font-heading tabular-nums text-lg font-bold text-foreground">
                        {formatINR(oaBalance)}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => setUseOnAccountBalance(!useOnAccountBalance)}
                      className="w-full flex items-start gap-3 px-4 py-3.5 text-left hover:bg-primary/10 transition-colors"
                    >
                      {/* Toggle switch */}
                      <span
                        className={`relative shrink-0 mt-0.5 w-9 h-5 rounded-full transition-colors ${useOnAccountBalance ? "bg-foreground" : "bg-muted-foreground/25"}`}
                      >
                        <span
                          className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow-sm transition-transform ${useOnAccountBalance ? "translate-x-4" : "translate-x-0"}`}
                        />
                      </span>
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-semibold text-foreground">
                          Use on-account balance for this payment
                        </p>
                        {useOnAccountBalance ? (
                          <div className="mt-2 rounded-lg border border-foreground/40 bg-background/60 divide-y divide-emerald-500/10 overflow-hidden">
                            <div className="flex items-center justify-between px-3 py-1.5 text-[0.6875rem]">
                              <span className="text-muted-foreground">Adjusted from balance</span>
                              <span className="font-heading tabular-nums font-semibold text-foreground">
                                {formatINR(preview.applyAmount)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between px-3 py-1.5 text-[0.6875rem]">
                              <span className="text-muted-foreground">
                                {preview.isFullyCovered ? "Invoice status" : "Remaining outstanding"}
                              </span>
                              {preview.isFullyCovered ? (
                                <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                                  <CheckCircle2 size={11} /> Fully settled
                                </span>
                              ) : (
                                <span className="font-heading tabular-nums font-semibold text-amber-600 dark:text-amber-400">
                                  {formatINR(preview.invoiceRemainingAfter)}
                                </span>
                              )}
                            </div>
                          </div>
                        ) : (
                          <p className="text-[0.6875rem] text-muted-foreground mt-1">
                            Balance stays untouched — {formatINR(oaBalance)} kept on his on-account.
                          </p>
                        )}
                      </div>
                    </button>
                  </div>
                );
              })()}

              {/* ── 2. Payment Details ── */}
              <div className="space-y-3">
                <SectionHeader icon={Receipt} label="Payment Details" />
                {editingId && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <Field label="Doc No">
                      <ReadOnlyField value={form.docNo} placeholder="—" />
                    </Field>
                    <Field label="Root ExB Doc No">
                      <ReadOnlyField
                        value={form.rootExBDocNo}
                        placeholder="Standalone payment"
                      />
                    </Field>
                  </div>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field label="Payment Purpose" required>
                    <select
                      value={form.paymentName}
                      onChange={(e) => set("paymentName", e.target.value)}
                      className="w-full appearance-none px-3 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">— Select reason —</option>
                      {/* An existing payment's purpose can be free text that predates
                          the reasons master, or a reason since renamed/removed there —
                          without this, re-saving such a record would silently swap it
                          for whatever option the browser falls back to selecting. */}
                      {form.paymentName &&
                        !paymentReasons.some((r) => r.name === form.paymentName) && (
                          <option value={form.paymentName}>{form.paymentName}</option>
                        )}
                      {paymentReasons.map((r) => (
                        <option key={r.id} value={r.name}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="Payment Date" required>
                    <div className="relative">
                      <CalendarDays
                        size={13}
                        className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                      />
                      <DateInput
                        value={form.date}
                        onChange={(e) => set("date", e.target.value)}
                        className="w-full pl-8 pr-3 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 transition [&::-webkit-calendar-picker-indicator]:opacity-60 [&::-webkit-calendar-picker-indicator]:invert [&::-webkit-calendar-picker-indicator]:cursor-pointer"
                      />
                    </div>
                  </Field>
                </div>

                <Field label="Remarks">
                  <textarea
                    value={form.notes}
                    onChange={(e) => set("notes", e.target.value)}
                    placeholder="Any additional notes for this payment (optional)"
                    rows={2}
                    className="w-full px-3 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary resize-none"
                  />
                </Field>

                {oaAdjustmentsForInvoice.length > 0 && (
                  <div className="rounded-lg border border-foreground/40 bg-primary/10 px-3 py-2 space-y-1">
                    {oaAdjustmentsForInvoice.map((adj, i) => (
                      <p key={i} className="text-xs text-foreground flex items-center gap-1.5">
                        <Wallet size={12} className="shrink-0" />
                        On A/C adjusted with <span className="font-heading tabular-nums font-semibold">{formatINR(adj.amount)}</span> from <span className="font-semibold">{adj.partyName}</span>
                      </p>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <Field
                    label="Amount (₹)"
                    required={isCashMode}
                    hint={
                      grnGstBreakdown
                        ? "Auto-filled from GRN item totals (incl. GST) — editable if needed."
                        : selectedContract
                          ? "Defaults to the contract's pending balance — lower this for a partial advance."
                          : form.expenseRef
                            ? "Net amount from expense booking — editable if needed."
                            : undefined
                    }
                  >
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-xs font-semibold pointer-events-none">
                        ₹
                      </span>
                      <input
                        type="number"
                        min={0}
                        step={0.01}
                        value={form.amount ?? ""}
                        onChange={(e) =>
                          set("amount", parseFloat(e.target.value) || null)
                        }
                        placeholder="0.00"
                        className="w-full pl-7 pr-3 py-2 rounded-lg text-sm font-heading tabular-nums bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary placeholder:text-muted-foreground/60"
                      />
                    </div>
                  </Field>
                  {(form.amount ?? 0) > 0 &&
                    (() => {
                      // Only render a breakdown when we have reliable GST data:
                      // either a GRN item-level breakdown OR explicit GST rates on the booking.
                      const hasGrnBreakdown = !!(
                        grnGstBreakdown &&
                        grnGstBreakdown.totals.totalInclGST > 0
                      );
                      const hasExplicitGst =
                        (form.cgstRate ?? 0) > 0 ||
                        (form.sgstRate ?? 0) > 0 ||
                        (form.igstRate ?? 0) > 0;
                      const hasBaseAmount = !!(
                        form.baseAmount && form.baseAmount > 0
                      );

                      // Don't render if we can't compute a meaningful breakdown
                      if (!hasGrnBreakdown && !hasExplicitGst && !hasBaseAmount)
                        return null;

                      const base = hasBaseAmount
                        ? form.baseAmount!
                        : (form.amount ?? 0);
                      const cgstRate = form.cgstRate ?? 0;
                      const sgstRate = form.sgstRate ?? 0;
                      const igstRate = form.igstRate ?? 0;

                      // TDS is deducted once, at the invoice — GST math above
                      // is untouched by it. Resolved fresh from expenseOptions
                      // (same source the Invoice Balance card above already
                      // uses correctly) rather than trusting form.tdsAmount,
                      // which nothing in this form actually sets.
                      const tdsOpt = expenseOptions.find(
                        (o) => o.id === form.expenseId || o.docNo === form.expenseRef,
                      );
                      const tdsAmt = formKnownTdsAmount ?? tdsOpt?.tdsAmount ?? 0;

                      // Parse billing terms — must be an array of term objects.
                      // EDiscountData is a legacy flat discount object {applicable,type,value}
                      // and must NOT be treated as billing terms; skip it if not an array.
                      let billingTerms: {
                        masterTermName?: string;
                        type: string;
                        value: number;
                        appliedOn: string;
                        deductionType?: string;
                        applicable?: boolean;
                      }[] = [];
                      try {
                        if (form.billingTermsData) {
                          const parsed = JSON.parse(form.billingTermsData);
                          // Only treat as billing terms if it's a proper array
                          // with items that have an `appliedOn` field (billing term shape).
                          if (
                            Array.isArray(parsed) &&
                            parsed.length > 0 &&
                            parsed[0].appliedOn !== undefined
                          ) {
                            billingTerms = parsed.filter(
                              (t: any) => t.applicable !== false,
                            );
                          }
                        }
                      } catch {
                        /* ignore */
                      }

                      const preGst = billingTerms.filter(
                        (t) => t.appliedOn !== "post-gst",
                      );
                      const postGst = billingTerms.filter(
                        (t) => t.appliedOn === "post-gst",
                      );

                      // Apply pre-GST terms sequentially to taxable base, then
                      // recompute GST on adjusted base. Post-GST terms apply on gross.
                      let taxable = base;
                      const preGstRows: {
                        term: (typeof preGst)[0];
                        amt: number;
                      }[] = [];
                      for (const t of preGst) {
                        const amt =
                          t.type === "percentage"
                            ? (taxable * t.value) / 100
                            : t.value;
                        preGstRows.push({ term: t, amt });
                        if (t.deductionType === "Addition") taxable += amt;
                        else taxable = Math.max(0, taxable - amt);
                      }

                      // Derive effective GST rates from GRN breakdown to recompute
                      // GST correctly on the adjusted taxable base.
                      const effectiveCGSTRate =
                        grnGstBreakdown && grnGstBreakdown.totals.totalBase > 0
                          ? (grnGstBreakdown.totals.totalCGST /
                              grnGstBreakdown.totals.totalBase) *
                            100
                          : cgstRate;
                      const effectiveSGSTRate =
                        grnGstBreakdown && grnGstBreakdown.totals.totalBase > 0
                          ? (grnGstBreakdown.totals.totalSGST /
                              grnGstBreakdown.totals.totalBase) *
                            100
                          : sgstRate;

                      // When pre-GST terms exist, recompute GST on adjusted base.
                      // Otherwise use exact per-item sums from GRN breakdown.
                      const hasPreTerms = preGstRows.length > 0;
                      const cgst = hasPreTerms
                        ? (taxable * effectiveCGSTRate) / 100
                        : grnGstBreakdown
                          ? grnGstBreakdown.totals.totalCGST
                          : (taxable * cgstRate) / 100;
                      const sgst = hasPreTerms
                        ? (taxable * effectiveSGSTRate) / 100
                        : grnGstBreakdown
                          ? grnGstBreakdown.totals.totalSGST
                          : (taxable * sgstRate) / 100;
                      const igst = hasPreTerms
                        ? 0
                        : grnGstBreakdown
                          ? 0
                          : (taxable * igstRate) / 100;
                      let gross = hasPreTerms
                        ? taxable + cgst + sgst + igst
                        : grnGstBreakdown
                          ? grnGstBreakdown.totals.totalInclGST
                          : taxable + cgst + sgst + igst;

                      // Apply post-GST terms sequentially on gross
                      const postGstRows: {
                        term: (typeof postGst)[0];
                        amt: number;
                      }[] = [];
                      for (const t of postGst) {
                        const amt =
                          t.type === "percentage"
                            ? (gross * t.value) / 100
                            : t.value;
                        postGstRows.push({ term: t, amt });
                        if (t.deductionType === "Addition") gross += amt;
                        else gross = Math.max(0, gross - amt);
                      }

                      // Net Payable = gross after all term adjustments, rounded to nearest rupee
                      const net = Math.round(gross);
                      const roundOff = net - gross;
                      // What's actually still payable in cash — TDS was
                      // already withheld/remitted at the invoice, it's not
                      // something this payment pays again.
                      const netAfterTds = Math.max(0, net - tdsAmt);

                      const hasGst = cgst + sgst + igst > 0;
                      const hasTerms =
                        preGstRows.length > 0 || postGstRows.length > 0;

                      const Row = ({
                        label,
                        sub,
                        value,
                        color,
                        bold,
                        large,
                      }: {
                        label: string;
                        sub?: string;
                        value: string;
                        color?: string;
                        bold?: boolean;
                        large?: boolean;
                      }) => (
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <span
                              className={`text-xs ${bold ? "font-heading font-semibold text-foreground" : "text-muted-foreground"}`}
                            >
                              {label}
                            </span>
                            {sub && (
                              <p className="text-[0.625rem] text-muted-foreground/60">
                                {sub}
                              </p>
                            )}
                          </div>
                          <span
                            className={`font-heading tabular-nums shrink-0 ${large ? "text-base font-bold text-primary" : bold ? "text-sm font-semibold text-foreground" : `text-xs ${color ?? "text-muted-foreground"}`}`}
                          >
                            {value}
                          </span>
                        </div>
                      );

                      return (
                        <div className="rounded-xl bg-primary/5 border border-primary/20 px-4 py-3 space-y-2">
                          <div className="flex items-center gap-2">
                            <TrendingUp
                              size={13}
                              className="text-primary shrink-0"
                            />
                            <p className="text-[0.625rem] text-muted-foreground uppercase tracking-wider font-heading">
                              Payment Breakdown
                            </p>
                          </div>

                          {/* ── GST Summary Cards (cumulative) ── */}
                          {grnGstBreakdown &&
                            grnGstBreakdown.totals.totalInclGST > 0 && (
                              <>
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-2">
                                  {[
                                    {
                                      label: "Base Amount",
                                      value: grnGstBreakdown.totals.totalBase,
                                      cls: "border-foreground/40 bg-primary/10 text-foreground",
                                    },
                                    {
                                      label: "CGST",
                                      value: grnGstBreakdown.totals.totalCGST,
                                      cls: "border-border bg-muted/60 text-foreground",
                                    },
                                    {
                                      label: "SGST",
                                      value: grnGstBreakdown.totals.totalSGST,
                                      cls: "border-border bg-muted/60 text-foreground",
                                    },
                                    {
                                      label: "Total GST",
                                      value: grnGstBreakdown.totals.totalGST,
                                      cls: "border-foreground/40 bg-primary/10 text-foreground",
                                    },
                                  ].map(({ label, value, cls }) => (
                                    <div
                                      key={label}
                                      className={`rounded-lg border px-3 py-2 ${cls}`}
                                    >
                                      <div className="text-[0.625rem] font-heading uppercase tracking-wider opacity-70">
                                        {label}
                                      </div>
                                      <div className="text-sm font-heading tabular-nums font-bold mt-1">
                                        {formatINR(value)}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                                <div className="px-4 py-2.5 bg-muted/10 border border-foreground/40 rounded-lg flex flex-wrap items-center gap-1.5 text-[0.6875rem] font-heading tabular-nums mb-2">
                                  <span className="text-foreground font-semibold">
                                    {formatINR(
                                      grnGstBreakdown.totals.totalBase,
                                    )}
                                  </span>
                                  <span className="text-muted-foreground">
                                    (base)
                                  </span>
                                  <span className="text-muted-foreground">
                                    +
                                  </span>
                                  <span className="text-foreground font-semibold">
                                    {formatINR(
                                      grnGstBreakdown.totals.totalCGST,
                                    )}
                                  </span>
                                  <span className="text-muted-foreground">
                                    (CGST)
                                  </span>
                                  <span className="text-muted-foreground">
                                    +
                                  </span>
                                  <span className="text-foreground font-semibold">
                                    {formatINR(
                                      grnGstBreakdown.totals.totalSGST,
                                    )}
                                  </span>
                                  <span className="text-muted-foreground">
                                    (SGST)
                                  </span>
                                  <span className="text-muted-foreground">
                                    =
                                  </span>
                                  <span className="text-foreground font-bold">
                                    {formatINR(
                                      grnGstBreakdown.totals.totalInclGST,
                                    )}
                                  </span>
                                </div>
                              </>
                            )}

                          <div className="space-y-1.5">
                            {/* Base — for GRN breakdown always show totalBase (pre-tax),
                                not form.baseAmount which may still hold the incl-GST figure
                                if the setForm override hasn't landed yet */}
                            <Row
                              label="Basic Amount"
                              sub={grnGstBreakdown ? "Excl. GST" : undefined}
                              value={formatINR(
                                grnGstBreakdown
                                  ? grnGstBreakdown.totals.totalBase
                                  : base,
                              )}
                            />

                            {/* Pre-GST billing terms */}
                            {preGstRows.map(({ term, amt }, i) => {
                              const isAdd = term.deductionType === "Addition";
                              return (
                                <Row
                                  key={i}
                                  label={term.masterTermName ?? `Term ${i + 1}`}
                                  sub={`${isAdd ? "Addition" : "Deduction"} · Before GST${term.type === "percentage" ? ` · ${term.value}%` : ""}`}
                                  value={(isAdd ? "+ " : "− ") + formatINR(amt)}
                                  color={
                                    isAdd
                                      ? "text-foreground"
                                      : "text-destructive"
                                  }
                                />
                              );
                            })}

                            {/* Taxable subtotal — only show if pre-GST terms changed it */}
                            {preGstRows.length > 0 && (
                              <>
                                <div className="border-t border-border/40 pt-1" />
                                <Row
                                  label="Taxable Amount"
                                  sub="After pre-GST adjustments"
                                  value={formatINR(taxable)}
                                  bold
                                />
                              </>
                            )}

                            {/* GST */}
                            {hasGst && (
                              <>
                                {preGstRows.length === 0 && (
                                  <div className="border-t border-border/40 pt-1" />
                                )}
                                {grnGstBreakdown ? (
                                  /* Cumulative GST totals */
                                  <>
                                    {grnGstBreakdown.totals.totalCGST > 0 && (
                                      <Row
                                        label="CGST"
                                        value={formatINR(
                                          grnGstBreakdown.totals.totalCGST,
                                        )}
                                        color="text-primary"
                                      />
                                    )}
                                    {grnGstBreakdown.totals.totalSGST > 0 && (
                                      <Row
                                        label="SGST"
                                        value={formatINR(
                                          grnGstBreakdown.totals.totalSGST,
                                        )}
                                        color="text-primary"
                                      />
                                    )}
                                  </>
                                ) : (
                                  /* Non-GRN: single averaged rate is the actual rate */
                                  <>
                                    {cgst > 0 && (
                                      <Row
                                        label={`CGST @ ${cgstRate}%`}
                                        value={formatINR(cgst)}
                                        color="text-primary"
                                      />
                                    )}
                                    {sgst > 0 && (
                                      <Row
                                        label={`SGST @ ${sgstRate}%`}
                                        value={formatINR(sgst)}
                                        color="text-primary"
                                      />
                                    )}
                                    {igst > 0 && (
                                      <Row
                                        label={`IGST @ ${igstRate}%`}
                                        value={formatINR(igst)}
                                        color="text-primary"
                                      />
                                    )}
                                  </>
                                )}
                              </>
                            )}

                            {/* Gross before post-GST — use the pre-computed `gross`
                                variable which equals totalInclGST when a GRN breakdown
                                is available, avoiding the double-count from
                                (inclGST base) + cgst + sgst */}
                            {(hasGst || hasTerms) && (
                              <>
                                <div className="border-t border-border/40 pt-1" />
                                <Row
                                  label="Gross Amount"
                                  sub={
                                    hasGst
                                      ? "Taxable + GST"
                                      : "Before post-GST adjustments"
                                  }
                                  value={formatINR(gross)}
                                  bold
                                />
                              </>
                            )}

                            {/* Post-GST billing terms */}
                            {postGstRows.map(({ term, amt }, i) => {
                              const isAdd = term.deductionType === "Addition";
                              return (
                                <Row
                                  key={i}
                                  label={term.masterTermName ?? `Term ${i + 1}`}
                                  sub={`${isAdd ? "Addition" : "Deduction"} · After GST${term.type === "percentage" ? ` · ${term.value}%` : ""}`}
                                  value={(isAdd ? "+ " : "− ") + formatINR(amt)}
                                  color={
                                    isAdd
                                      ? "text-foreground"
                                      : "text-destructive"
                                  }
                                />
                              );
                            })}

                            {/* Round off */}
                            {Math.abs(roundOff) >= 0.01 && (
                              <Row
                                label="Round Off"
                                value={
                                  (roundOff >= 0 ? "+ " : "− ") +
                                  formatINR(Math.abs(roundOff))
                                }
                              />
                            )}

                            {/* Net payable */}
                            <div className="border-t border-border/60 pt-1.5" />
                            <Row
                              label="Net Payable"
                              value={formatINR(net)}
                              bold={tdsAmt <= 0}
                              large={tdsAmt <= 0}
                            />

                            {/* TDS — withheld at the invoice, informational
                                only here, never something this payment pays
                                again. */}
                            {tdsAmt > 0 && (
                              <>
                                <Row
                                  label="TDS Deducted"
                                  sub="Withheld at invoice — not paid again here"
                                  value={"− " + formatINR(tdsAmt)}
                                  color="text-amber-500"
                                />
                                <div className="border-t border-border/60 pt-1.5" />
                                <Row
                                  label="Amount Payable (After TDS)"
                                  value={formatINR(netAfterTds)}
                                  bold
                                  large
                                />
                              </>
                            )}

                            {/* ── Payment calculation chain ── */}
                            {(() => {
                              const entered = Number(form.amount ?? 0);
                              if (entered <= 0 || Math.abs(entered - netAfterTds) < 0.01) return null;

                              const opt = expenseOptions.find(
                                (o) => o.id === form.expenseId || o.docNo === form.expenseRef,
                              );
                              const prevOutstanding = resolveOutstanding(
                                netAfterTds,
                                formLiveRemaining,
                                formKnownTotalPaid ?? opt?.totalPaid,
                              );
                              const alreadyPaid = Math.max(0, netAfterTds - prevOutstanding);
                              const afterThisPayment = Math.max(0, prevOutstanding - entered);
                              const isExact   = Math.abs(entered - prevOutstanding) < 0.01;
                              const isPartial = !isExact && entered < prevOutstanding;
                              const isOver    = !isExact && entered > prevOutstanding;

                              const chainColor = isOver
                                ? "border-amber-500/30 bg-amber-500/5"
                                : isExact
                                  ? "border-foreground/40 bg-primary/10"
                                  : "border-foreground/40 bg-primary/10";

                              return (
                                <div className={`mt-3 rounded-xl border px-4 py-3.5 space-y-1.5 text-sm ${chainColor}`}>
                                  {/* Step 1: Net − Already Paid = Outstanding (only when there are prior payments) */}
                                  {alreadyPaid > 0.01 && (
                                    <>
                                      <div className="flex justify-between items-center text-muted-foreground">
                                        <span>Net payable (after TDS)</span>
                                        <span className="font-heading tabular-nums">{formatINR(netAfterTds)}</span>
                                      </div>
                                      <div className="flex justify-between items-center text-muted-foreground">
                                        <span>Already paid</span>
                                        <span className="font-heading tabular-nums text-foreground">− {formatINR(alreadyPaid)}</span>
                                      </div>
                                      <div className="flex justify-between items-center font-semibold border-t border-border/30 pt-1.5">
                                        <span>Outstanding</span>
                                        <span className="font-heading tabular-nums">{formatINR(prevOutstanding)}</span>
                                      </div>
                                    </>
                                  )}

                                  {/* Step 2: Outstanding − This payment = Remaining */}
                                  <div className={`flex justify-between items-center text-muted-foreground ${alreadyPaid > 0.01 ? "pt-1" : ""}`}>
                                    <span>Outstanding{alreadyPaid <= 0.01 ? ` (full invoice)` : ""}</span>
                                    <span className="font-heading tabular-nums">{formatINR(prevOutstanding)}</span>
                                  </div>
                                  <div className="flex justify-between items-center text-muted-foreground">
                                    <span>This payment</span>
                                    <span className="font-heading tabular-nums text-primary">− {formatINR(entered)}</span>
                                  </div>
                                  <div className={`flex justify-between items-center font-bold border-t border-border/30 pt-1.5 ${
                                    isExact || isOver
                                      ? "text-foreground"
                                      : "text-amber-600 dark:text-amber-400"
                                  }`}>
                                    <span className="flex items-center gap-1.5">
                                      {isExact
                                        ? <><CheckCircle2 size={12} /> Fully settled</>
                                        : isPartial
                                          ? "Remaining"
                                          : <><Wallet size={12} /> On A/c for {form.paidTo || "Supplier"}</>}
                                    </span>
                                    <span className="font-heading tabular-nums text-base">
                                      {isOver ? `+ ${formatINR(entered - prevOutstanding)}` : formatINR(afterThisPayment)}
                                    </span>
                                  </div>
                                </div>
                              );
                            })()}
                          </div>
                        </div>
                      );
                    })()}
                </div>
              </div>

              {/* ── Payment Chain (form view) ── */}
              {form.expenseRef && (formChainData?.payments?.length ?? 0) > 0 && (
                <div className="rounded-xl border border-border/60 bg-muted/20 overflow-hidden">
                  <div className="flex items-center justify-between px-4 py-2.5 border-b border-border/40 bg-background/60">
                    <p className="text-[0.625rem] font-heading font-semibold uppercase tracking-widest text-muted-foreground flex items-center gap-1.5">
                      <History size={9} /> Payment Chain
                    </p>
                    <div className="flex items-center gap-2.5">
                      {selectedContract && selectedContract.PendingAmount != null && (
                        <span className="text-[0.625rem] font-heading tabular-nums font-semibold text-amber-600 dark:text-amber-400">
                          Pending {formatINR(Math.max(selectedContract.PendingAmount, 0))}
                        </span>
                      )}
                      <span className="text-[0.625rem] font-heading tabular-nums text-muted-foreground">
                        {formChainData!.payments.length} attempt{formChainData!.payments.length !== 1 ? "s" : ""}
                      </span>
                    </div>
                  </div>
                  <div className="px-4 py-3 space-y-2">
                    {loadingFormChain ? (
                      <p className="text-[0.6875rem] text-muted-foreground text-center py-2">Loading…</p>
                    ) : (
                      formChainData!.payments.map((p: PaymentChainItem, idx: number) => {
                        const ds = p.DisplayStatus;
                        const borderCls =
                          ds === "Success" || ds === "Cheque Cleared"
                            ? "border-foreground/40"
                            : ds === "Cheque Bounced" || ds === "Cheque Cancelled"
                            ? "border-destructive/40"
                            : ds === "Reissued"
                            ? "border-foreground"
                            : ds === "Cheque Issued"
                            ? "border-foreground/40"
                            : ds === "Pending"
                            ? "border-amber-500"
                            : "border-border";
                        const badgeCls =
                          ds === "Success" || ds === "Cheque Cleared"
                            ? "bg-primary/10 text-foreground border-foreground/40"
                            : ds === "Cheque Bounced" || ds === "Cheque Cancelled"
                            ? "bg-destructive/10 text-destructive border-destructive/40"
                            : ds === "Reissued"
                            ? "bg-muted/60 text-foreground border-border"
                            : ds === "Cheque Issued"
                            ? "bg-primary/10 text-foreground border-foreground/40"
                            : ds === "Pending"
                            ? "bg-[#ffe2021a] text-amber-700 dark:text-amber-400 border-amber-500/20"
                            : "bg-muted text-muted-foreground border-border";
                        return (
                          <div key={p.PPaymentID} className={`flex gap-2.5 pl-3 border-l-2 ${borderCls}`}>
                            <div className="min-w-0 flex-1 py-0.5 space-y-0.5">
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-heading tabular-nums text-[0.6875rem] font-semibold text-foreground">
                                    {p.DocNo ?? `#${p.PPaymentID}`}
                                  </span>
                                  {idx === formChainData!.payments.length - 1 && (
                                    <span className="text-[0.5625rem] px-1 py-0.5 rounded bg-primary/10 text-primary border border-primary/20 font-semibold">LATEST</span>
                                  )}
                                </div>
                                <span className={`text-[0.5625rem] font-semibold px-1.5 py-0.5 rounded-none border ${badgeCls}`}>{ds}</span>
                              </div>
                              <div className="flex items-center gap-2 flex-wrap text-[0.625rem] text-muted-foreground">
                                <span>{p.PDate ? new Date(p.PDate).toLocaleDateString("en-IN") : "—"}</span>
                                <span>·</span>
                                <span className="font-heading tabular-nums font-semibold text-foreground">{formatINR(p.PAmount ?? 0)}</span>
                                <span>·</span>
                                <span>{p.PMode ?? "—"}</span>
                                {(() => {
                                  const bank = p.PBankName || bankNameFromIfsc(p.PChequeIfsc);
                                  return bank ? <><span>·</span><span className="font-medium text-foreground/70">{bank}</span></> : null;
                                })()}
                                {p.PChequeNo && <><span>·</span><span>Chq {p.PChequeNo}</span></>}
                                {!!p.PIsChequeCancelled && (
                                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-none bg-destructive/10 text-destructive font-semibold">
                                    Cancelled Cheque
                                  </span>
                                )}
                                {(p.BounceCharge ?? 0) > 0 && (
                                  <span className="text-amber-600 dark:text-amber-400 font-medium">
                                    +{formatINR(p.BounceCharge!)} bank charge
                                  </span>
                                )}
                              </div>
                              {p.BounceReason && (
                                <p className="text-[0.625rem] text-destructive italic">
                                  Bounced: {p.BounceReason}
                                  {p.BounceDate && <> on {new Date(p.BounceDate).toLocaleDateString("en-IN")}</>}
                                </p>
                              )}
                              {p.ReplacementDocNo && (
                                <p className="text-[0.625rem] text-foreground">
                                  Reissued as {p.ReplacementDocNo}
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {/* ── Re-issue banner ── */}
              {reissueCtx && (
                <div className="flex items-start gap-3 rounded-xl bg-amber-500/[0.08] border border-amber-500/30 px-4 py-3">
                  <RefreshCw size={15} className="text-amber-500 shrink-0 mt-0.5" />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <p className="text-xs font-semibold text-amber-600 dark:text-amber-400">
                      Re-issuing bounced payment
                    </p>
                    <p className="text-[0.6875rem] text-muted-foreground">
                      Replaces <span className="font-heading tabular-nums font-medium">{reissueCtx.replacesDocNo}</span>
                      {reissueCtx.bounceReason && <> · <span className="italic">{reissueCtx.bounceReason}</span></>}
                    </p>
                    <p className="text-[0.6875rem] text-muted-foreground">
                      Original amount: <span className="font-heading tabular-nums font-semibold">{formatINR(reissueCtx.amount)}</span>
                      {bounceCharge && parseFloat(bounceCharge) > 0 && (
                        <> + bounce charge: <span className="font-heading tabular-nums font-semibold text-destructive">{formatINR(parseFloat(bounceCharge))}</span>
                        {" "}= <span className="font-heading tabular-nums font-semibold text-foreground">{formatINR(reissueCtx.amount + parseFloat(bounceCharge))}</span></>
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setReissueCtx(null); setBounceCharge(""); }}
                    className="shrink-0 p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                    title="Cancel re-issue"
                  >
                    <X size={13} />
                  </button>
                </div>
              )}

              {/* ── Bounce Charge (re-issue only) ── */}
              {reissueCtx && (
                <div className="space-y-3">
                  <SectionHeader icon={AlertTriangle} label="Bounce Charge" />
                  <Field label="Bank Bounce Charge" hint="Optional — added on top of the original payment amount">
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground text-xs font-semibold pointer-events-none">₹</span>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={bounceCharge}
                        onChange={(e) => setBounceCharge(e.target.value)}
                        placeholder="0.00"
                        className="w-full pl-8 pr-3 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary placeholder:text-muted-foreground/60 font-heading tabular-nums"
                      />
                    </div>
                  </Field>
                </div>
              )}

              {/* ── 3. Bank Account ── */}
              <div className="space-y-3">
                <SectionHeader icon={Landmark} label="Bank Account" />
                <Field
                  label="Bank"
                  required={isChequeMode || isDigitalMode}
                  hint={
                    isCashMode
                      ? "Not applicable for cash payments."
                      : isChequeMode
                        ? "Required — used to filter cheque lots."
                        : !form.mode
                          ? "Pick a bank now, or after choosing a Payment Mode below — either order works."
                          : "Bank account from which the transfer was made."
                  }
                >
                  <div className={`relative ${isCashMode ? "opacity-40 pointer-events-none" : ""}`}>
                    <Landmark
                      size={13}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                    />
                    <select
                      value={form.bankId ? String(form.bankId) : ""}
                      onChange={(e) => handleBankSelect(e.target.value)}
                      disabled={isCashMode}
                      className="w-full appearance-none pl-8 pr-9 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary disabled:cursor-not-allowed"
                    >
                      <option value="">— Select bank account —</option>
                      {filteredBanks.map((b) => (
                        <option key={b.id} value={String(b.id)}>
                          {b.label}
                        </option>
                      ))}
                    </select>
                    <ChevronDown
                      size={14}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none"
                    />
                  </div>
                  {!isCashMode &&
                    form.bankId &&
                    (() => {
                      const selected = banks.find((b) => b.id === form.bankId);
                      if (!selected) return null;
                      const details = [
                        selected.ifscCode && `IFSC: ${selected.ifscCode}`,
                        selected.branch && `Branch: ${selected.branch}`,
                        selected.accountType && `Type: ${selected.accountType}`,
                      ].filter(Boolean);
                      if (!details.length) return null;
                      return (
                        <p className="text-[0.6875rem] text-muted-foreground/70 mt-1 pl-1">
                          {details.join(" · ")}
                        </p>
                      );
                    })()}
                </Field>
              </div>

              {/* ── 4. Payment Mode ── */}
              <div className="space-y-3">
                <SectionHeader icon={Wallet} label="Payment Mode" />
                <Field label="Mode" required>
                  <div className="flex flex-wrap gap-0">
                    {PAYMENT_MODES.filter((m) => !reissueCtx || m !== "Cash").map((m) => {
                      const active = form.mode === m;
                      return (
                        <button
                          key={m}
                          type="button"
                          aria-pressed={active}
                          onClick={() => handleModeChange(m)}
                          className={`-ml-px first:ml-0 -mt-px px-3.5 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] border transition-colors ${
                            active
                              ? "relative z-[1] bg-foreground text-card border-foreground"
                              : "bg-card text-muted-foreground border-foreground/40 hover:text-foreground hover:bg-primary/10"
                          }`}
                        >
                          {m}
                        </button>
                      );
                    })}
                  </div>
                </Field>

                {form.mode && <ModeInfoBanner mode={form.mode} />}
              </div>

              {/* ── 5. Mode-specific section ── */}

              {/* Cash — nothing extra, amount above is sufficient */}
              {isCashMode && (
                <div className="rounded-xl border border-foreground/40 bg-primary/10 px-4 py-3 flex items-center gap-2.5">
                  <Banknote size={14} className="text-foreground shrink-0" />
                  <p className="text-xs text-muted-foreground">
                    Cash payment — enter the amount above and save.
                  </p>
                </div>
              )}

              {/* Cheque / Post-Dated Cheque */}
              {isChequeMode && (
                <div className="space-y-3">
                  <SectionHeader
                    icon={BookOpen}
                    label={
                      form.mode === "Post-Dated Cheque"
                        ? "Post-Dated Cheque Details"
                        : "Cheque Details"
                    }
                    badge={
                      form.mode === "Post-Dated Cheque" ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-none text-[0.625rem] font-heading font-semibold bg-muted/60 text-foreground ring-1 ring-border">
                          <CalendarClock size={9} /> Scheduled
                        </span>
                      ) : null
                    }
                  />
                  <ChequePanel
                    bankId={form.bankId}
                    form={form}
                    set={set}
                    isPostDated={form.mode === "Post-Dated Cheque"}
                  />
                </div>
              )}

              {/* NEFT / UPI / RTGS / IMPS / Card */}
              {isDigitalMode && (
                <div className="space-y-3">
                  <SectionHeader icon={Hash} label={`${form.mode} Reference`} />
                  {form.mode === "Card" && (
                    <CardPanel bankId={form.bankId} form={form} set={set} />
                  )}
                  <DigitalRefPanel mode={form.mode} form={form} set={set} />
                </div>
              )}

              {/* ── Save footer ── */}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between pt-4" style={{ borderTop: "1px solid hsl(var(--foreground))" }}>
                <p className="text-[0.6875rem] text-muted-foreground hidden sm:block">
                  {canSave ? (
                    <span className="font-medium text-foreground">Ready to save</span>
                  ) : (
                    "Fill in the required fields to save"
                  )}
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
                    onClick={handleSave}
                    disabled={saving || !canSave}
                    className="flex-1 sm:flex-none px-5 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] bg-foreground text-card border border-foreground hover:bg-foreground/85 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                  >
                    {saving ? (
                      <span className="w-3.5 h-3.5 border-2 border-current/30 border-t-current rounded-full animate-spin" />
                    ) : editingId ? (
                      <Check size={12} />
                    ) : (
                      <Plus size={12} />
                    )}
                    {saving
                      ? "Saving…"
                      : editingId
                        ? "Update Payment"
                        : "Save Payment"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ══════════════════════════════════════════════════════════════════ */}
        {/* LIST VIEW                                                          */}
        {/* ══════════════════════════════════════════════════════════════════ */}
        {view === "list" && (
          <>
            <PaymentList
              records={records}
              isLoading={isLoading}
              isError={isError}
              loadError={loadError}
              refetchPayments={refetchPayments}
              page={page}
              setPage={setPage}
              totalPages={totalPages}
              totalRecords={totalRecords}
              PAGE_SIZE={PAGE_SIZE}
              showFilters={showFilters}
              setShowFilters={setShowFilters}
              companyFilter={companyFilter}
              setCompanyFilter={setCompanyFilter}
              setCompanyNameFilter={setCompanyNameFilter}
              projectFilter={projectFilter}
              setProjectFilter={setProjectFilter}
              supplierFilter={supplierFilter}
              setSupplierFilter={setSupplierFilter}
              finYearFilter={finYearFilter}
              setFinYearFilter={setFinYearFilter}
              docNumberFilter={docNumberFilter}
              setDocNumberFilter={setDocNumberFilter}
              chequeNoFilter={chequeNoFilter}
              setChequeNoFilter={setChequeNoFilter}
              dateFromFilter={dateFromFilter}
              setDateFromFilter={setDateFromFilter}
              dateToFilter={dateToFilter}
              setDateToFilter={setDateToFilter}
              companyOptions={companyOptions}
              projectOptions={projectOptions}
              isProjectVisibleToCompany={isProjectVisibleToCompany}
              supplierOptions={supplierOptions}
              partyGroups={partyGroups}
              finYearOptions={finYearOptions}
              approvalTrails={approvalTrails}
              approvalTrailsLoading={approvalTrailsLoading}
              openViewRec={openViewRec}
              openEdit={openEdit}
              setDeleteId={setDeleteId}
              queryClient={queryClient}
              rights={rights}
              amend={amend}
            />
          </>
        )}
      </SheetShell>

      <PaymentDetailModal
        viewingRec={viewingRec}
        setViewingRec={setViewingRec}
        viewingChain={viewingChain}
        setViewingChain={setViewingChain}
        viewingCompanyDetail={viewingCompanyDetail}
        viewingGrnTotal={viewingGrnTotal}
        viewingOaBalance={viewingOaBalance}
        detailTab={detailTab}
        setDetailTab={setDetailTab}
        paymentChainData={paymentChainData}
        loadingChain={loadingChain}
        pmtPosting={pmtPosting}
        pmtPostingData={pmtPostingData}
        pmtPostingLoading={pmtPostingLoading}
        pmtPostingError={pmtPostingError}
        setPmtPostingError={setPmtPostingError}
        setPmtPostFailed={setPmtPostFailed}
        setReissueCtx={setReissueCtx}
        setBounceCharge={setBounceCharge}
        setView={setView}
        openEdit={openEdit}
        handlePrintPayment={handlePrintPayment}
        handleGeneratePdfPayment={handleGeneratePdfPayment}
        rights={rights}
        amend={amend}
      />

      {/* Delete confirm */}
      {deleteId && (
        <BodyPortal><div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
          <div className="sheet-frame w-full max-w-sm p-6 space-y-4" style={{ margin: 0 }}>
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-destructive/10 shrink-0">
                <Trash2 size={16} className="text-destructive" />
              </div>
              <div>
                <h3 className="font-heading font-semibold text-foreground">
                  Delete Payment
                </h3>
                <p className="text-sm text-muted-foreground mt-1">
                  Are you sure you want to delete this payment? This cannot be
                  undone.
                </p>
              </div>
            </div>
            {/* Doc numbers are never reused after a delete — the sequence
                simply continues from its current max, so removing a
                record permanently leaves a gap. */}
            <div className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-[#ffe2021a] px-3 py-2.5 text-xs text-amber-700 dark:text-amber-400">
              <AlertTriangle size={14} className="flex-shrink-0 mt-0.5" />
              <span>
                {(() => {
                  const rec = records.find((r) => r.id === deleteId);
                  const docNo = rec?.docNo;
                  return docNo
                    ? `${docNo}'s number will not be reused — it leaves a permanent gap in the document sequence.`
                    : "This document's number will not be reused — it leaves a permanent gap in the document sequence.";
                })()}
              </span>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={() => setDeleteId(null)}
                className="px-4 py-2 rounded-lg text-sm font-heading border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => deleteId && handleDelete(deleteId)}
                className="px-4 py-2 rounded-lg text-sm font-heading font-semibold bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors"
              >
                Delete
              </button>
            </div>
          </div>
        </div></BodyPortal>
      )}
    </>
  );
};

export default Payment;