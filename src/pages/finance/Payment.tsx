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
import type { PaymentChainResponse } from "@/api/newPaymentApi";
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
  ArrowLeft,
  Plus,
  RotateCcw,
  Check,
  Edit,
  Trash2,
  Link2,
  AlertTriangle,
  RefreshCw,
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
  GrnGstBreakdown,
  OaAdjustCtx,
  InvoiceTdsPreview,
} from "./payment/types";
import { EXPORT_COLUMNS } from "./payment/constants";
import {
  fetchBankOptions,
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
import { Field, SectionHeader } from "./payment/components/FormFields";
import { FilterBar } from "./payment/components/FilterBar";
import { ExpenseBookingPicker } from "./payment/components/ExpenseBookingPicker";
import { PaymentDetailModal } from "./payment/components/PaymentDetailModal";
import { PaymentList } from "./payment/components/PaymentList";
import { PaymentPartyFields } from "./payment/components/PaymentPartyFields";
import { PaymentLinkedBookingSummary } from "./payment/components/PaymentLinkedBookingSummary";
import { PaymentOutstandingSection } from "./payment/components/PaymentOutstandingSection";
import { PaymentDetailsSection } from "./payment/components/PaymentDetailsSection";
import { PaymentChainReissueSection } from "./payment/components/PaymentChainReissueSection";
import { PaymentBankModeSection } from "./payment/components/PaymentBankModeSection";
import { getUndisbursedLoans, postLoanToGL, type UndisbursedLoan } from "@/api/loanSanctionApi";
import { computePaymentStatus, resolveOutstanding } from "./payment/partialPayment";
import { previewOAAdjustment } from "@/api/onAccountAdjustment";
import { getPayableJVLines, type PayableJVLine } from "@/api/journalVoucherApi";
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
  const [invoiceTdsPreview, setInvoiceTdsPreview] = useState<InvoiceTdsPreview | null>(null);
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
  const [oaAdjustCtx, setOaAdjustCtx] = useState<OaAdjustCtx | null>(null);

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
  const [grnGstBreakdown, setGrnGstBreakdown] = useState<GrnGstBreakdown | null>(null);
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

                <PaymentPartyFields
                  form={form}
                  set={set}
                  companyOptions={companyOptions}
                  projectOptions={projectOptions}
                  isProjectVisibleToCompany={isProjectVisibleToCompany}
                  supplierOptions={supplierOptions}
                  partyGroups={partyGroups}
                  mergedProjectNames={mergedProjectNames}
                  renderTdsField={renderTdsField}
                />

                <PaymentLinkedBookingSummary
                  form={form}
                  set={set}
                  companyOptions={companyOptions}
                  expenseOptions={expenseOptions}
                  selectedContract={selectedContract}
                  clearContractLink={clearContractLink}
                  clearExpenseLink={clearExpenseLink}
                  invoiceTdsPreview={invoiceTdsPreview}
                  linkedGRNs={linkedGRNs}
                  reissueCtx={reissueCtx}
                  renderTdsField={renderTdsField}
                  showExpenseHeadPayment={showExpenseHeadPayment}
                  setShowExpenseHeadPayment={setShowExpenseHeadPayment}
                />
              </div>

              <PaymentOutstandingSection
                form={form}
                expenseOptions={expenseOptions}
                formKnownTdsAmount={formKnownTdsAmount}
                formLiveRemaining={formLiveRemaining}
                grnGstBreakdown={grnGstBreakdown}
                oaAdjustCtx={oaAdjustCtx}
                setOaAdjustCtx={setOaAdjustCtx}
                oaBalance={oaBalance}
                setOaBalance={setOaBalance}
                oaPreview={oaPreview}
                useOnAccountBalance={useOnAccountBalance}
                setUseOnAccountBalance={setUseOnAccountBalance}
              />

              <PaymentDetailsSection
                form={form}
                set={set}
                editingId={editingId}
                expenseOptions={expenseOptions}
                formKnownTdsAmount={formKnownTdsAmount}
                formKnownTotalPaid={formKnownTotalPaid}
                formLiveRemaining={formLiveRemaining}
                grnGstBreakdown={grnGstBreakdown}
                isCashMode={isCashMode}
                oaAdjustmentsForInvoice={oaAdjustmentsForInvoice}
                paymentReasons={paymentReasons}
                saving={saving}
                selectedContract={selectedContract}
              />

              <PaymentChainReissueSection
                form={form}
                formChainData={formChainData}
                loadingFormChain={loadingFormChain}
                selectedContract={selectedContract}
                reissueCtx={reissueCtx}
                setReissueCtx={setReissueCtx}
                bounceCharge={bounceCharge}
                setBounceCharge={setBounceCharge}
                view={view}
              />

              <PaymentBankModeSection
                form={form}
                set={set}
                banks={banks}
                filteredBanks={filteredBanks}
                handleBankSelect={handleBankSelect}
                handleModeChange={handleModeChange}
                isCashMode={isCashMode}
                isChequeMode={isChequeMode}
                isDigitalMode={isDigitalMode}
                reissueCtx={reissueCtx}
              />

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