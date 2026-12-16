import { CrmStatus, bookingWorkflowStageLabel, isBookingClosed, bookingSendBack, bookingSendBackChain, bookingSendBackChoices, CERTIFICATE_TERMS } from "@/constants/crmStatuses";
import { useSheetAsk } from "@/components/sheet/SheetAsk";
import { BookingReminders } from "./CrmReminderSetup";
import { round2, sumMoney } from "@/lib/crmPriceQuote";
import { SendBackChoices } from "@/components/ApprovalActions";
import { useCanApprove } from "@/hooks/useCanApprove";
import { fmtIstDateTime } from "@/lib/istTime";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { translateError } from "@/lib/translateError";
import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { downloadAuthFile } from "@/components/crm/AuthFilePreview";
import { useAuth } from "@/contexts/AuthContext";
import { MoreHorizontal, Building2, IndianRupee, Paperclip, FileText, Upload, Download, Eye, Trash2, Wallet, Car, ShieldAlert, Check, CreditCard, ClipboardCheck, ArrowLeft, ArrowRight, KeyRound, ShieldCheck, AlertTriangle, RefreshCw, Lock, Clock, Hourglass, X, Repeat } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { financialFigures, fmtRupees } from "@/components/crm/FinancialStatusBar";
import { GridStatusPill } from "@/components/crm/CrmDataTable";
import { BAND_DOT, MoneyBand, asName } from "./payments/parts";
import { daysLate, fmtShort } from "./payments/config";
import { cn } from "@/lib/utils";
import { BookingLifecycleBar } from "@/components/crm/BookingLifecycleBar";
import { BookingStatement, fetchStatement } from "@/components/crm/BookingStatement";
import { PropertyCard } from "@/components/crm/PropertyCard";
import { CrmInvoiceList } from "@/components/crm/CrmInvoiceList";
import { usePageRights } from "@/hooks/usePageRights";
import { AutoInput, DateInput } from "@/components/ui/date-input";
import { ApplicantNames, coApplicantsOf, useCoApplicantNames } from "@/components/crm/ApplicantNames";
import { ExtraWorkGstPreview, PdfPreviewDialog } from "./bookings/DetailParts";
import { bookingTone } from "./bookings/config";
import { GRID_KEY, GRID_KEY_BRAND } from "@/components/crm/CrmDataTable";
// The dialog in the CRM grid style: rounded keys, soft rules, sentence-case labels.
const KEY_INK = GRID_KEY_BRAND;
const KEY_LINE = GRID_KEY;
const LBL = "text-xs font-medium text-muted-foreground";
const RULE = "1px solid hsl(var(--border))";
const RULE_SOFT = "1px solid hsl(var(--border) / 0.7)";
import { SheetMark } from "@/components/sheet/Sheet";
import { Link, useNavigate } from "react-router-dom";
import { StatusBadge } from "@/components/StatusBadge";
import { ChangeUnitDialog } from "./bookings/ChangeUnitDialog";
import { checklistStep } from "./applications/config";
import { useSentBack, sinceLabel } from "@/components/crm/CrmListToolbar";

import { useUrlParam } from "@/hooks/useUrlParam";
import { fmtAmount as fmtAmountWith } from "@/lib/format";
const API = "/api/crm/bookings";
const PAY_API = "/api/crm/payments";
const AMEND_API = "/api/crm/booking-amendments";
const BANK_DETAIL_API = "/api/crm/customer-bank-details";

const EMPTY_BANK = {
  BankName: "", BranchName: "", AccountNo: "", IfscCode: "", AccountHolderName: "",
  PanNo: "", AadhaarNo: "", Occupation: "", AnnualIncome: "",
};


const TABS = ["Booking", "Parking & Extra Charges", "Payment Plan", "Bank Details", "Civilier Home", "Attachments", "Payment & Invoice"] as const;
type Tab = typeof TABS[number];

// Where each Data Review checklist item is verified — the tab holding the data
// it checks. Drives the tick boxes on each tab, the tab marks, and "what's left".
const CHECKLIST_TAB: Record<string, Tab> = {
  ProjectUnitRate: "Booking",
  BrokerDetails: "Booking",
  SourceAssignment: "Booking",
  ParkingExtraCharges: "Parking & Extra Charges",
  PaymentPlanAmounts: "Payment Plan",
  ApplicantKyc: "Bank Details",
  Documents: "Attachments",
  BankDepositMode: "Payment & Invoice",
};
// Plain words for a checklist item's state.
const CHECK_STATE_LABEL: Record<string, string> = { Pending: "To verify", Checked: "Verified", NeedsRecheck: "Flagged — fix needed" };

const fmt = (n: number | null | undefined) => fmtAmountWith(n);

/** A value that is read here, not typed: label over the value on a hairline, "—" when nothing is on file. */
function ReadField({ label, value, strong }: { label: string; value: React.ReactNode; strong?: boolean }) {
  const empty = value == null || value === "";
  return (
    <div className="min-w-0 border-b border-border/70 pb-1.5">
      <dt className="text-[0.6875rem] font-medium text-muted-foreground">{label}</dt>
      <dd className={cn("mt-0.5 text-sm truncate", empty ? "text-muted-foreground" : strong ? "font-semibold text-foreground" : "font-medium text-foreground")}
        title={typeof value === "string" ? value : undefined}>{empty ? "—" : value}</dd>
    </div>
  );
}

async function fetchDetail(id: number): Promise<any> {
  const r = await fetchWithAuth(`${API}/${id}`);
  const data = await r.json().catch(() => ({}));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(data?.error || "Couldn't load this booking.");
  return data;
}
// The merged Data Review checklist — the former Application-level Level-1
// checklist (KYC, Project/Unit/Rate, Payment Plan, Bank/Deposit, Broker,
// Source, Documents), now the actual content of this booking's own "Review"
// workflow stage. See crmBookings.js GET/PUT /:id/checklist/*.
async function fetchChecklist(id: number): Promise<any> {
  const r = await fetchWithAuth(`${API}/${id}/checklist`);
  const data = await r.json().catch(() => ({}));
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(data?.error || "Couldn't load the booking review checklist.");
  return data;
}
async function fetchInvoices(id: number): Promise<any[]> {
  const r = await fetchWithAuth(`${API}/${id}/invoices`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't load booking invoices.");
  return Array.isArray(data) ? data : [];
}
async function fetchUnitChangeLog(id: number): Promise<any[]> {
  const r = await fetchWithAuth(`${API}/${id}/unit-change-log`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't load unit change history.");
  return Array.isArray(data) ? data : [];
}
async function fetchUnitChange(id: number): Promise<any | null> {
  const r = await fetchWithAuth(`${API}/${id}/unit-change`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't load the unit change.");
  return data;
}
async function fetchMoneyReceipts(bookingId: number): Promise<any[]> {
  const r = await fetchWithAuth(`/api/crm/money-receipts?bookingId=${bookingId}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't load money receipts.");
  return Array.isArray(data) ? data : [];
}
async function fetchAttachments(id: number): Promise<any[]> {
  const r = await fetchWithAuth(`${API}/${id}/attachments`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't load booking attachments.");
  return Array.isArray(data) ? data : [];
}
async function fetchOnAccount(id: number): Promise<any | null> {
  const r = await fetchWithAuth(`${PAY_API}/booking/${id}/on-account`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't check the on-account balance.");
  return data;
}
// Same Company/Project/Block/Unit scope filter every other payment-plan
// picker in the app uses (Unit Master, Application) — a plan with no
// scope set applies everywhere, otherwise it must match this booking's own.
async function fetchScopedPaymentPlans(b: any): Promise<any[]> {
  if (!b) return [];
  const params = new URLSearchParams();
  if (b.CompanyId) params.set("companyId", String(b.CompanyId));
  if (b.ProjectId) params.set("projectId", String(b.ProjectId));
  if (b.BlockId) params.set("blockId", String(b.BlockId));
  if (b.UnitId) params.set("unitId", String(b.UnitId));
  const r = await fetchWithAuth(`/api/crm/payment-plans?${params}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't load payment plans for this booking.");
  return Array.isArray(data) ? data : [];
}
async function fetchParkingAllotments(bookingId: number): Promise<any[]> {
  const r = await fetchWithAuth(`/api/crm/parking/${bookingId}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't load parking allotments.");
  return Array.isArray(data) ? data : [];
}
async function fetchExtraCharges(bookingId: number): Promise<any[]> {
  const r = await fetchWithAuth(`/api/crm/extra-charges/${bookingId}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't load extra charges.");
  return Array.isArray(data) ? data : [];
}
async function fetchExtraChargeTypes(): Promise<any[]> {
  const r = await fetchWithAuth("/api/extra-charge-master");
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't load extra charge types.");
  return Array.isArray(data) ? data : [];
}
async function fetchPendingAmendments(bookingId: number): Promise<any[]> {
  const r = await fetchWithAuth(`${AMEND_API}/booking/${bookingId}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data?.error || "Couldn't load pending amendments.");
  return Array.isArray(data) ? data : [];
}

export function CrmBookingDetail({ bookingId, onClose }: { bookingId: number; onClose: () => void }) {
  const qc = useQueryClient();
  const ask = useSheetAsk();
  usePageRights("crm-bookings");
  const { canDoAction, currentUser } = useAuth();
  // Co-applicants, so the band names every buyer: "Abir Manna & Satyaki Chakrabarti".
  const { data: coNames } = useCoApplicantNames();
  // Who approves amendments is set in Approval Setup (crm-booking-amendment).
  const isAmendmentApprover = useCanApprove("crm-booking-amendment");
  const canEdit = canDoAction("crm-bookings", "edit");
  // Data Review (tick / flag the checklist, Verify & Send for Approval) is done by whoever
  // Approval Setup names for "CRM Booking — Data Verification" (a super admin always can).
  const canVerify = useCanApprove("crm-booking-verification") && canEdit;
  const navigate = useNavigate();
  const canRaiseDemand = canDoAction("crm-payments", "edit");
  // In the address (?bookingTab=, beside the page's ?view=), so a refresh or a shared link reopens the same tab;
  // dropped again when the popup closes.
  const [tab, setTab] = useUrlParam<Tab>("bookingTab", "Booking", TABS);
  const detailScrollRef = useRef<HTMLDivElement>(null);
  const previousTab = useRef(tab);
  useEffect(() => {
    if (previousTab.current !== tab) detailScrollRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    previousTab.current = tab;
  }, [tab]);
  useEffect(() => () => setTab(""), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [previewInvoice, setPreviewInvoice] = useState<any | null>(null);
  const [previewReceipt, setPreviewReceipt] = useState<any | null>(null);
  const [previewApplicationForm, setPreviewApplicationForm] = useState<{ id: number; no: string } | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<any | null>(null);
  const [previewAttachmentBlobUrl, setPreviewAttachmentBlobUrl] = useState<string | null>(null);
  const [previewAttachmentLoading, setPreviewAttachmentLoading] = useState(false);
  const [previewAttachmentError, setPreviewAttachmentError] = useState<string | null>(null);
  const [parkingForm, setParkingForm] = useState({ Quantity: "1", RateOverride: "" });
  const [discountForm, setDiscountForm] = useState({ Amount: "", Note: "" });

  useEffect(() => {
    if (!previewAttachment?.fileUrl) {
      setPreviewAttachmentBlobUrl(null);
      setPreviewAttachmentError(null);
      return;
    }

    let alive = true;
    let objectUrl: string | null = null;
    setPreviewAttachmentLoading(true);
    setPreviewAttachmentError(null);
    setPreviewAttachmentBlobUrl(null);

    fetchWithAuth(previewAttachment.fileUrl)
      .then(async (res) => {
        if (!res.ok) throw await failure(res, "Preview unavailable");
        return res.blob();
      })
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setPreviewAttachmentBlobUrl(objectUrl);
      })
      .catch((e: any) => {
        if (alive) setPreviewAttachmentError(e.message || "Preview unavailable");
      })
      .finally(() => {
        if (alive) setPreviewAttachmentLoading(false);
      });

    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [previewAttachment]);

  const downloadPdf = async (apiUrl: string, filename: string) => {
    const toastId = toast.loading("Generating PDF…");
    try {
      const res = await fetchWithAuth(apiUrl);
      if (!res.ok) throw await failure(res, "Couldn't load PDF");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      toast.dismiss(toastId);
    }
  };

  // No GstRate field here anymore — Extra Charges are always taxed at the
  // fixed 18% HSN Master rate (backend ignores any client-supplied rate),
  // so there's nothing left to pick.
  const [extraForm, setExtraForm] = useState({ ExtraChargeMasterId: "", Description: "", Amount: "" });
  const [chargesSaving, setChargesSaving] = useState(false);
  const [editingExtraId, setEditingExtraId] = useState<number | null>(null);
  const [editingParkingId, setEditingParkingId] = useState<number | null>(null);
  const [addingParking, setAddingParking] = useState(false);
  const [addParkingForm, setAddParkingForm] = useState({ ParkingType: "", ParkingMasterId: "", ParkingSlotId: "", Quantity: "1", Reason: "", RateOverride: "" });
  const [extraReason, setExtraReason] = useState("");
  const [parkingReason, setParkingReason] = useState("");
  // Kept only if the discount feature ships later:
  // const [discountForm, setDiscountForm] = useState({ Amount: "", Note: "" });
  const [invoiceSort, setInvoiceSort] = useState<{ key: string; dir: "asc" | "desc" } | null>(null);
  const [payForm, setPayForm] = useState({ Amount: "", PaymentMode: "Cash", ReceivedDate: "", TransactionRef: "", ChequeDate: "" });
  const [paySaving, setPaySaving] = useState(false);
  const [planEditOpen, setPlanEditOpen] = useState(false);
  const [unitChangeOpen, setUnitChangeOpen] = useState(false);
  const [planEditValue, setPlanEditValue] = useState("");
  const [planSaving, setPlanSaving] = useState(false);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ["crm-booking-detail", bookingId],
    queryFn: () => fetchDetail(bookingId),
  });
  const booking = data?.booking;
  // A plot (land) sale: no parking, no flat areas, no GST, no payment plan.
  const isPlotSale = !!booking?.IsPlotSale;
  const isParkingOnly = !!booking?.IsParkingOnly;
  const plotLines: any[] = (data?.plots ?? []).filter((p: any) => p.Status === "Active");
  const stageState = data?.stageState;
  const { data: checklistData, isError: checklistError, error: checklistLoadError, refetch: refetchChecklist } = useQuery({
    queryKey: ["crm-booking-checklist", bookingId],
    queryFn: () => fetchChecklist(bookingId),
  });
  const { data: unitChangeLog = [], isError: unitChangeLogError, error: unitChangeLogLoadError, refetch: refetchUnitChangeLog } = useQuery({
    queryKey: ["crm-booking-unit-change-log", bookingId],
    queryFn: () => fetchUnitChangeLog(bookingId),
    enabled: tab === "Booking",
  });
  const { data: unitChange, isError: unitChangeError, error: unitChangeLoadError, refetch: refetchUnitChange } = useQuery({
    queryKey: ["crm-booking-unit-change", bookingId],
    queryFn: () => fetchUnitChange(bookingId),
    enabled: tab === "Booking",
  });
  const checklistItems: any[] = checklistData?.items || [];
  // One refresh after any step of the chain (send, tick / flag, approve, send
  // back) — and after a refused one, since a refusal means someone else moved
  // it: this booking, its checklist, the lists, the inbox and the sent-back
  // markers all show where it is now. "approval-action" refreshes the menu
  // badge and sent-back markers everywhere, and brings this page along when
  // the action happened elsewhere (application wizard, Approval Inbox).
  const refreshChain = () => {
    ["crm-booking-detail", "crm-booking-checklist", "crm-booking-money-receipts"].forEach((k) => qc.invalidateQueries({ queryKey: [k, bookingId] }));
    ["crm-bookings", "approval-inbox"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    window.dispatchEvent(new CustomEvent("approval-action"));
  };
  useEffect(() => {
    const onAction = () => ["crm-booking-detail", "crm-booking-checklist"].forEach((k) => qc.invalidateQueries({ queryKey: [k, bookingId] }));
    window.addEventListener("approval-action", onAction);
    return () => window.removeEventListener("approval-action", onAction);
  }, [qc, bookingId]);
  const checklistAllChecked = !!checklistData?.allChecked;
  const [checklistBusyKey, setChecklistBusyKey] = useState<string | null>(null);
  const [checklistFlaggingKey, setChecklistFlaggingKey] = useState<string | null>(null);
  const [checklistFlagRemark, setChecklistFlagRemark] = useState("");
  // customer is available via data?.customer if needed in future tabs
  const agreement = data?.agreement;
  // Amendment reason is required only after the Agreement is Executed or
  // Registered (physically signed by all parties). Before that — even with
  // draft documents being prepared — parking and extra-charge values are
  // still in flux and should be freely editable without an amendment queue.
  // Mirrors isLegalWorkStarted() in backend/services/crmWorkflowGuards.js.
  const legalWorkStarted = !!(agreement && ["Executed", "Registered"].includes(agreement.Status));
  // paymentSummary available via data?.paymentSummary if reinstated

  const { data: scopedPlans = [], isLoading: scopedPlansLoading, isError: scopedPlansError, error: scopedPlansLoadError, refetch: refetchScopedPlans } = useQuery({
    queryKey: ["crm-payment-plans-for-booking", bookingId],
    queryFn: () => fetchScopedPaymentPlans(booking),
    enabled: tab === "Payment Plan" && planEditOpen && !!booking,
  });
  // (No deposit-bank auto-pick here — Accounts assigns the bank on the
  // Received Payment before approval.)
  // The Payment Mode was already captured on the Application's own Payment
  // Details step (booking.PaymentMode is copied from it at Booking
  // creation) — pre-fill this form with it instead of always defaulting to
  // "Cash" and making staff re-pick something they already told the system
  // once. Only applies while the form is still untouched (still "Cash",
  // its own initial value) so it never clobbers a deliberate change.
  useEffect(() => {
    if (tab === "Payment & Invoice" && booking?.PaymentMode && payForm.PaymentMode === "Cash" && booking.PaymentMode !== "Cash") {
      setPayForm((f) => ({ ...f, PaymentMode: booking.PaymentMode }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, booking?.PaymentMode]);
  const { data: invoices = [], isError: invoicesError, error: invoicesLoadError, refetch: refetchInvoices } = useQuery({
    queryKey: ["crm-booking-invoices", bookingId],
    queryFn: () => fetchInvoices(bookingId),
    // Also needed on the Payment Plan tab now — the milestone list there
    // shows an "Invoice Pending" badge for any demanded milestone with no
    // matching invoice, which requires this data to be loaded.
    enabled: tab === "Payment & Invoice" || tab === "Payment Plan",
  });
  // The statement totals: what has been refunded, for the record card's excess figure.
  const { data: statementTotals } = useQuery({
    queryKey: ["crm-booking-statement", bookingId, "totals"],
    queryFn: async () => (await fetchStatement(bookingId)).totals,
    enabled: bookingId != null,
    staleTime: 30_000,
  });
  const { data: moneyReceipts = [], isLoading: moneyReceiptsLoading, isError: moneyReceiptsError, error: moneyReceiptsLoadError, refetch: refetchMoneyReceipts } = useQuery({
    queryKey: ["crm-booking-money-receipts", bookingId],
    queryFn: () => fetchMoneyReceipts(bookingId),
    enabled: bookingId != null,
  });
  const { data: onAccountData, isLoading: onAccountLoading, isError: onAccountError, error: onAccountLoadError, refetch: refetchOnAccount } = useQuery({
    queryKey: ["crm-booking-on-account", bookingId],
    queryFn: () => fetchOnAccount(bookingId),
    enabled: bookingId != null,
  });
  const { data: attachments = [], isLoading: attachmentsLoading, isError: attachmentsError, error: attachmentsLoadError, refetch: refetchAttachments } = useQuery({
    queryKey: ["crm-booking-attachments", bookingId],
    queryFn: () => fetchAttachments(bookingId),
    enabled: tab === "Attachments",
  });
  const { data: portalStatus, isFetching: portalFetching, isError: portalStatusError, error: portalStatusLoadError, refetch: refetchPortal } = useQuery({
    queryKey: ["crm-booking-portal-status", bookingId],
    queryFn: async () => {
      const r = await fetchWithAuth(`${API}/${bookingId}/portal-status`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data?.error || "Couldn't check Civilier Home access.");
      return data;
    },
    enabled: tab === "Civilier Home",
  });
  const [provisioning, setProvisioning] = useState(false);
  const [togglingPortal, setTogglingPortal] = useState(false);
  async function handleTogglePortalAccess(deactivate: boolean) {
    setTogglingPortal(true);
    try {
      const r = await fetchWithAuth(`${API}/${bookingId}/portal/${deactivate ? "deactivate" : "reactivate"}`, { method: "PUT" });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { toast.error(body.error || "Couldn't update portal access"); return; }
      toast.success(deactivate ? "Portal access deactivated" : "Portal access reactivated");
      refetchPortal();
    } finally {
      setTogglingPortal(false);
    }
  }
  // Back to the first password (name + mobile rule) — the way a customer who forgot theirs gets in again.
  const [confirmReset, setConfirmReset] = useState(false);
  const [resettingPortal, setResettingPortal] = useState(false);
  async function handleResetPortalPassword() {
    setResettingPortal(true);
    try {
      const r = await fetchWithAuth("/api/crm-portal/admin/reset-password", { method: "POST", body: JSON.stringify({ customerId: portalStatus?.customerId }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { toast.error(body.error || "Couldn't reset the password"); return; }
      toast.success(body.message || "Password reset");
      setConfirmReset(false);
      refetchPortal();
    } finally {
      setResettingPortal(false);
    }
  }
  async function handleProvisionPortal() {
    setProvisioning(true);
    try {
      const r = await fetchWithAuth(`${API}/${bookingId}/provision-portal`, { method: "POST" });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) { toast.error(body.error || "Provisioning failed"); return; }
      toast.success("Civilier Home access created");
      refetchPortal();
    } finally {
      setProvisioning(false);
    }
  }
  const { data: parking = [], isLoading: parkingLoading, isError: parkingError, error: parkingLoadError, refetch: refetchParking } = useQuery({
    queryKey: ["crm-parking", bookingId],
    queryFn: () => fetchParkingAllotments(bookingId),
    enabled: tab === "Parking & Extra Charges",
  });
  const { data: extras = [], isLoading: extrasLoading, isError: extrasError, error: extrasLoadError, refetch: refetchExtras } = useQuery({
    queryKey: ["crm-extra-charges", bookingId],
    queryFn: () => fetchExtraCharges(bookingId),
    enabled: tab === "Parking & Extra Charges",
  });
  const { data: chargeTypes = [], isError: chargeTypesError, error: chargeTypesLoadError, refetch: refetchChargeTypes } = useQuery({
    queryKey: ["extra-charge-master-all"],
    queryFn: fetchExtraChargeTypes,
    enabled: tab === "Parking & Extra Charges",
    staleTime: 5 * 60_000,
  });
  const { data: pendingAmendments = [], isError: pendingAmendmentsError, error: pendingAmendmentsLoadError, refetch: refetchPendingAmendments } = useQuery({
    queryKey: ["crm-booking-amendments", bookingId],
    queryFn: () => fetchPendingAmendments(bookingId),
    enabled: tab === "Parking & Extra Charges",
    staleTime: 15_000,
  });
  // The Parking & Extra Charges tick box exists only while there is parking or
  // an extra charge to verify, so adding/removing one refreshes the checklist.
  const parkingExtrasCount = (parking as any[]).length + (extras as any[]).length;
  useEffect(() => { if (tab === "Parking & Extra Charges") refetchChecklist(); }, [parkingExtrasCount]); // eslint-disable-line react-hooks/exhaustive-deps

  // Verification checklist belongs on Welcome Call ([Open Welcome Call →]); keep parking state consistent.
  const { data: availableParking = { rates: [], unratedTypesWithInventory: [] }, isLoading: availableParkingLoading, isError: availableParkingError, error: availableParkingLoadError, refetch: refetchAvailableParking } = useQuery({
    queryKey: ["crm-parking-available", booking?.ProjectId, booking?.BlockId],
    queryFn: async () => {
      if (!booking?.ProjectId) return { rates: [], unratedTypesWithInventory: [] };
      const params = new URLSearchParams({ projectId: String(booking.ProjectId) });
      if (booking.BlockId) params.set("blockId", String(booking.BlockId));
      const r = await fetchWithAuth(`/api/crm/parking/available?${params}`);
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data?.error || "Couldn't load available parking.");
      return data;
    },
    enabled: tab === "Parking & Extra Charges" && addingParking && !!booking?.ProjectId,
    staleTime: 30_000,
  });

  const [reasonDialog, setReasonDialog] = useState<{
    title: string; label: string; required: boolean;
    onConfirm: (reason: string) => Promise<void>;
  } | null>(null);
  const [reasonText, setReasonText] = useState("");

  // Bank/KYC/Nominee — same shape and API as CrmApplication.tsx's own bank
  // form (both read/write the one CrmCustomerBankDetail row keyed by
  // ApplicationId), so edits made from either place stay in sync.
  const [bank, setBank] = useState({ ...EMPTY_BANK });
  const [bankLoaded, setBankLoaded] = useState(false);
  const [bankLoadError, setBankLoadError] = useState<string | null>(null);
  const [bankReloadToken, setBankReloadToken] = useState(0);
  const [bankSaving, setBankSaving] = useState(false);
  // Locked = read-only "Saved" state, distinct from booking.Status ===
  // "Approved" (which is a permanent, backend-enforced lock). This one is
  // purely a local UX guard: once Save succeeds the fields lock and show
  // "Saved" so nobody edits KYC/nominee data by accident, but Edit is
  // always available to reopen them right up until the Booking itself is
  // Approved. Defaults to locked if a row was already saved before this
  // tab was opened, so returning to an already-filled-in booking doesn't
  // present open, editable fields as if nothing had been saved yet.
  const [bankLocked, setBankLocked] = useState(false);
  // Persisted proof that a staff member explicitly reviewed/confirmed this
  // data at the Booking stage (BookingStageVerifiedAt/By on
  // CrmCustomerBankDetail) — distinct from bankLocked above, which is just
  // "does the row have data". Cleared server-side the instant the row is
  // edited from any other save path, so this can never point at stale data.
  const [bankVerifiedAt, setBankVerifiedAt] = useState<string | null>(null);
  const [bankVerifiedByName, setBankVerifiedByName] = useState<string | null>(null);
  useEffect(() => {
    if (tab !== "Bank Details" || !booking?.ApplicationId) return;
    let cancelled = false;
    setBankLoaded(false);
    setBankLoadError(null);
    fetchWithAuth(`${BANK_DETAIL_API}/application/${booking.ApplicationId}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data?.error || "Couldn't load bank and KYC details.");
        return data;
      })
      .then((d) => {
        if (cancelled) return;
        setBank({
          BankName: d?.BankName || "", BranchName: d?.BranchName || "", AccountNo: d?.AccountNo || "",
          IfscCode: d?.IfscCode || "", AccountHolderName: d?.AccountHolderName || "",
          PanNo: d?.PanNo || "", AadhaarNo: d?.AadhaarNo || "",
          Occupation: d?.Occupation || "", AnnualIncome: d?.AnnualIncome != null ? String(d.AnnualIncome) : "",
        });
        setBankLocked(!!(d && (d.BankName || d.AccountNo || d.PanNo)));
        setBankVerifiedAt(d?.BookingStageVerifiedAt || null);
        setBankVerifiedByName(d?.BookingStageVerifiedByName || null);
      })
      .catch((e: any) => { if (!cancelled) setBankLoadError(translateError(e?.message || "Couldn't load bank and KYC details.")); })
      .finally(() => { if (!cancelled) setBankLoaded(true); });
    return () => { cancelled = true; };
  }, [tab, booking?.ApplicationId, bankReloadToken]);

  const handleSaveBank = async () => {
    if (!booking?.ApplicationId) return;
    if (bank.PanNo && !/^[A-Z]{5}\d{4}[A-Z]$/i.test(bank.PanNo.trim())) { toast.warning("PAN must be in the format ABCDE1234F"); return; }
    if (bank.AadhaarNo && !/^\d{12}$/.test(bank.AadhaarNo.trim())) { toast.warning("Aadhaar must be exactly 12 digits"); return; }
    if (bank.IfscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(bank.IfscCode.trim())) { toast.warning("IFSC must be in the format ABCD0123456"); return; }
    setBankSaving(true);
    try {
      const res = await fetchWithAuth(`${BANK_DETAIL_API}/application/${booking.ApplicationId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...bank, VerifyBookingStage: true }),
      });
      if (!res.ok) throw new Error((await res.json()).error || "Save failed");
      toast.success("Bank/KYC details verified and saved");
      setBankLocked(true);
      setBankVerifiedAt(new Date().toISOString());
      setBankVerifiedByName(currentUser?.name || null);
      qc.invalidateQueries({ queryKey: ["crm-booking-detail", bookingId] });
      qc.invalidateQueries({ queryKey: ["crm-booking-checklist", bookingId] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setBankSaving(false);
    }
  };

  const invalidateCharges = () => {
    qc.invalidateQueries({ queryKey: ["crm-parking", bookingId] });
    qc.invalidateQueries({ queryKey: ["crm-extra-charges", bookingId] });
    qc.invalidateQueries({ queryKey: ["crm-booking-detail", bookingId] });
    qc.invalidateQueries({ queryKey: ["crm-booking-checklist", bookingId] });
    qc.invalidateQueries({ queryKey: ["crm-bookings"] });
    qc.invalidateQueries({ queryKey: ["crm-booking-amendments", bookingId] });
  };

  const handleAddParkingFromDetail = async () => {
    if (!addParkingForm.ParkingType) { toast.warning("Select a parking type"); return; }
    if (legalWorkStarted && !addParkingForm.Reason.trim()) { toast.warning("A reason is required — legal documents are already under verification"); return; }
    const selectedRate = (availableParking.rates as any[]).find((r: any) => r.ParkingType === addParkingForm.ParkingType);
    const isUnrated = selectedRate?.NeedsRate;
    if (isUnrated && (!addParkingForm.RateOverride || Number(addParkingForm.RateOverride) <= 0)) {
      toast.warning("Enter a price for this parking type"); return;
    }
    setChargesSaving(true);
    try {
      const payload: any = { Quantity: parseInt(addParkingForm.Quantity) || 1 };
      if (isUnrated) {
        payload.ParkingType = addParkingForm.ParkingType;
        payload.Charge = addParkingForm.RateOverride;
      } else {
        payload.ParkingMasterId = parseInt(addParkingForm.ParkingMasterId);
        if (addParkingForm.RateOverride) payload.RateOverride = addParkingForm.RateOverride;
      }
      if (addParkingForm.ParkingSlotId) payload.ParkingSlotId = parseInt(addParkingForm.ParkingSlotId);
      if (addParkingForm.Reason.trim()) payload.Reason = addParkingForm.Reason.trim();
      if (addParkingForm.RateOverride) payload.RateOverride = addParkingForm.RateOverride;
      const res = await fetchWithAuth(`/api/crm/parking/${bookingId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error);
      toast.success(resData.pending ? "Amendment request submitted — pending approval" : "Parking allotment added");
      setAddingParking(false);
      setAddParkingForm({ ParkingType: "", ParkingMasterId: "", ParkingSlotId: "", Quantity: "1", Reason: "", RateOverride: "" });
      invalidateCharges();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setChargesSaving(false);
    }
  };

  const handleAddParking = async () => {
    if (!editingParkingId) return;
    if (legalWorkStarted && !parkingReason.trim()) { toast.warning("A reason is required — legal documents are already under verification for this booking"); return; }
    setChargesSaving(true);
    try {
      const res = await fetchWithAuth(`/api/crm/parking/${editingParkingId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ Quantity: parseInt(parkingForm.Quantity) || 1, ...(parkingForm.RateOverride ? { RateOverride: parkingForm.RateOverride } : {}), Reason: legalWorkStarted ? parkingReason.trim() : undefined }),
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error);
      toast.success(resData.pending ? "Amendment request submitted — pending approval" : `Parking updated — ₹${Number(resData.TotalAmount).toLocaleString("en-IN")}`);
      setEditingParkingId(null);
      setParkingForm({ Quantity: "1", RateOverride: "" });
      setParkingReason("");
      invalidateCharges();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setChargesSaving(false);
    }
  };

  const startEditParking = (p: any) => {
    setEditingParkingId(p.Id);
    setParkingForm({ Quantity: String(p.Quantity), RateOverride: String(p.RateSnapshot ?? "") });
  };
  const cancelEditParking = () => {
    setEditingParkingId(null);
    setParkingForm({ Quantity: "1", RateOverride: "" });
    setParkingReason("");
  };

  const handleRemoveParking = (id: number) => {
    if (!legalWorkStarted) {
      // Direct release — no reason dialog needed before agreement is Executed.
      (async () => {
        try {
          const res = await fetchWithAuth(`/api/crm/parking/${id}`, { method: "DELETE" });
          const resData = await res.json();
          if (!res.ok) throw new Error(resData.error);
          toast.success("Parking allotment released");
          invalidateCharges();
        } catch (e: any) { toast.error(translateError(e.message)); }
      })();
      return;
    }
    // Agreement is Executed/Registered — change needs amendment queue + reason.
    setReasonText("");
    setReasonDialog({
      title: "Release Parking Allotment",
      label: "Agreement is already executed — this will queue an amendment for approval. State the reason:",
      required: true,
      onConfirm: async (reason) => {
        try {
          const res = await fetchWithAuth(`/api/crm/parking/${id}?reason=${encodeURIComponent(reason.trim())}`, { method: "DELETE" });
          const resData = await res.json();
          if (!res.ok) throw new Error(resData.error);
          toast.success(resData.pending ? "Amendment queued — needs sign-off before the slot is released" : "Parking allotment released");
          invalidateCharges();
        } catch (e: any) { toast.error(translateError(e.message)); }
      },
    });
  };

  const handleAddExtra = async () => {
    if (!extraForm.Description.trim() || !extraForm.Amount) { toast.warning("Description and Amount are required"); return; }
    if (legalWorkStarted && !extraReason.trim()) { toast.warning("A reason is required — legal documents are already under verification for this booking"); return; }
    setChargesSaving(true);
    try {
      const isEdit = editingExtraId != null;
      const res = await fetchWithAuth(isEdit ? `/api/crm/extra-charges/${editingExtraId}` : `/api/crm/extra-charges/${bookingId}`, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ExtraChargeMasterId: extraForm.ExtraChargeMasterId || null,
          Description: extraForm.Description.trim(),
          Amount: parseFloat(extraForm.Amount),
          Reason: legalWorkStarted ? extraReason.trim() : undefined,
        }),
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error);
      toast.success(resData.pending ? "Amendment request submitted — pending approval" : (isEdit ? `Charge updated — ₹${Number(resData.TotalAmount).toLocaleString("en-IN")}` : `Charge added — ₹${Number(resData.TotalAmount).toLocaleString("en-IN")}`));
      setEditingExtraId(null);
      setExtraForm({ ExtraChargeMasterId: "", Description: "", Amount: "" });
      setExtraReason("");
      invalidateCharges();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setChargesSaving(false);
    }
  };

  const startEditExtra = (c: any) => {
    setEditingExtraId(c.Id);
    setExtraForm({
      ExtraChargeMasterId: c.ExtraChargeMasterId ? String(c.ExtraChargeMasterId) : "",
      Description: c.Description || "",
      Amount: c.Amount != null ? String(c.Amount) : "",
    });
  };
  const cancelEditExtra = () => {
    setEditingExtraId(null);
    setExtraForm({ ExtraChargeMasterId: "", Description: "", Amount: "" });
    setExtraReason("");
  };

  const handleRemoveExtra = (id: number) => {
    if (!legalWorkStarted) {
      (async () => {
        try {
          const res = await fetchWithAuth(`/api/crm/extra-charges/${id}`, { method: "DELETE" });
          const resData = await res.json();
          if (!res.ok) throw new Error(resData.error);
          toast.success("Charge removed");
          invalidateCharges();
        } catch (e: any) { toast.error(translateError(e.message)); }
      })();
      return;
    }
    setReasonText("");
    setReasonDialog({
      title: "Remove Extra Charge",
      label: "Legal documents are already under verification. Enter a reason for removing this charge:",
      required: true,
      onConfirm: async (reason) => {
        try {
          const res = await fetchWithAuth(`/api/crm/extra-charges/${id}?reason=${encodeURIComponent(reason.trim())}`, { method: "DELETE" });
          const resData = await res.json();
          if (!res.ok) throw new Error(resData.error);
          toast.success(resData.pending ? "Amendment request submitted — pending approval" : "Charge removed");
          invalidateCharges();
        } catch (e: any) { toast.error(translateError(e.message)); }
      },
    });
  };

  const INVOICE_SORT_COLS: { key: string; label: string }[] = [
    { key: "InvoiceNo", label: "Invoice No" },
    { key: "InvoiceType", label: "Type" },
    { key: "Amount", label: "Amount" },
    { key: "InvoiceDate", label: "Date" },
    { key: "Status", label: "Status" },
    { key: "CreatedByName", label: "By" },
  ];

  const toggleInvoiceSort = (key: string) => {
    setInvoiceSort((prev) => {
      if (!prev || prev.key !== key) return { key, dir: "asc" };
      if (prev.dir === "asc") return { key, dir: "desc" };
      return null;
    });
  };

  const sortedInvoices = useMemo(() => {
    const rows = (invoices as any[]).slice();
    if (!invoiceSort) return rows;
    const { key, dir } = invoiceSort;
    rows.sort((a, b) => {
      let av = a?.[key];
      let bv = b?.[key];
      if (key === "Amount") {
        av = Number(av) || 0;
        bv = Number(bv) || 0;
      } else if (key === "InvoiceDate") {
        av = av ? new Date(av).getTime() : 0;
        bv = bv ? new Date(bv).getTime() : 0;
      } else {
        av = (av ?? "").toString().toLowerCase();
        bv = (bv ?? "").toString().toLowerCase();
      }
      if (av < bv) return dir === "asc" ? -1 : 1;
      if (av > bv) return dir === "asc" ? 1 : -1;
      return 0;
    });
    return rows;
  }, [invoices, invoiceSort]);

  // Locked/read-only by default (auto-fetched from the Application, itself
  // auto-fetched from the Unit's own default) — this is the deliberate
  // escape hatch for when the deal genuinely needs a different plan than
  // what was decided upstream. The backend (crmBookings.js PUT /:id) blocks
  // the change outright once any real payment has been recorded against the
  // existing schedule, and regenerates the milestone schedule from scratch
  // for the new plan otherwise — same rule as every other plan-scope check.
  const handleSavePaymentPlan = async () => {
    setPlanSaving(true);
    try {
      const res = await fetchWithAuth(`${API}/${bookingId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ PaymentPlanId: planEditValue || null }),
      });
      const resData = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(resData.error || "Couldn't update payment plan");
      toast.success(resData.milestonesRegenerated
        ? "Payment Plan updated — milestone schedule regenerated"
        : "Payment Plan updated");
      setPlanEditOpen(false);
      qc.invalidateQueries({ queryKey: ["crm-booking-detail", bookingId] });
      qc.invalidateQueries({ queryKey: ["crm-milestones", String(bookingId)] });
      qc.invalidateQueries({ queryKey: ["crm-bookings"] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setPlanSaving(false);
    }
  };

  const activeTabIndex = Math.max(0, TABS.indexOf(tab));
  // MilestoneNo alone isn't a safe key — a parking/extra-charge line item
  // added while a booking briefly had zero milestones yet could have been
  // numbered 1 too (a real, now-fixed backend bug; see
  // crmEntityCreation.js), leaving old data with two rows both claiming
  // MilestoneNo=1. Excluding anything tagged as a parking/extra-charge line
  // item guarantees this always resolves to the real Booking Amount
  // milestone, not whichever row a plain `.find` happens to hit first.
  const milestoneList = (data?.milestones || []) as any[];
  const firstMilestone = milestoneList.find((m: any) => Number(m.MilestoneNo) === 1 && !m.ParkingAllotmentId && !m.ExtraChargeId);
  // Parking and extra charges change only until the booking closes or the sale deed is registered (the server refuses after that).
  const canChangeCharges = canEdit && !isBookingClosed(booking?.Status) && booking?.DeedStatus !== "Registered";
  const bookingAmountDue = Number(firstMilestone?.AmountDue || booking?.BookingAmount || 0);
  const bookingAmountPaid = Number(firstMilestone?.AmountPaid || booking?.BookingAmountPaid || 0);
  // The On Account balance is real money received but not yet swept onto a
  // milestone. Count it as virtual coverage for this first milestone so the
  // page doesn't invite a duplicate Booking Amount payment.
  const bookingOnAccountBalance = Number(onAccountData?.availableBalance || 0);
  const bookingAmountOnAccountCover = firstMilestone && firstMilestone.Status !== "Waived"
    ? Math.min(bookingOnAccountBalance, Math.max(0, round2(bookingAmountDue - bookingAmountPaid)))
    : 0;
  const bookingAmountBalance = firstMilestone?.Status === "Waived"
    ? 0
    : Math.max(0, round2(bookingAmountDue - bookingAmountPaid - bookingAmountOnAccountCover));
  const totalCleared = sumMoney(milestoneList, (m: any) => m.AmountPaid);
  const grandTotal = Number(booking?.GrandTotal ?? 0) > 0
    ? Number(booking?.GrandTotal)
    : sumMoney([booking?.TotalValue, booking?.UnitGstAmount, booking?.ParkingTotal, booking?.ExtraChargesTotal]);
  // A waived Booking Amount is settled without cash; otherwise virtual
  // coverage reflects milestone-paid plus valid available on-account funds.
  const bookingAmountCoveredInFull = !!firstMilestone && (firstMilestone.Status === "Waived"
    || (bookingAmountDue > 0 && bookingAmountBalance < 1));
  // "Unit confirmed" / "Plan confirmed" are no longer separate booking
  // columns — they ARE the Data Review checklist's own ProjectUnitRate /
  // PaymentPlanAmounts items being Checked. One source of truth for both
  // the top progress strip below and the booking-approval gate.
  const mandatoryReady = checklistAllChecked;
  // Per tab: how many Data Review items it holds, how many are verified/flagged.
  const tabChecks = (t: Tab) => {
    const items = checklistItems.filter((it: any) => CHECKLIST_TAB[it.ItemKey] === t);
    return {
      total: items.length,
      checked: items.filter((it: any) => it.CheckStatus === "Checked").length,
      flagged: items.filter((it: any) => it.CheckStatus === "NeedsRecheck").length,
    };
  };
  const tabName = (t: Tab) => isPlotSale && t === "Parking & Extra Charges" ? "Extra Charges" : (isPlotSale || isParkingOnly) && t === "Payment Plan" ? "Payment Schedule" : t;
  const checkedCount = checklistItems.filter((it: any) => it.CheckStatus === "Checked").length;
  // Tabs still holding unverified items, in tab order; flagged ones first.
  const tabsLeft = TABS.filter((t) => { const c = tabChecks(t); return c.total > c.checked; })
    .sort((a, b) => (tabChecks(b).flagged > 0 ? 1 : 0) - (tabChecks(a).flagged > 0 ? 1 : 0));
  // Which specific gating step to point staff at, in the order they must be
  // completed — replaces the old generic "complete the checklist" message
  // with the actual step name and where to go do it, since the gates live
  // on 3 different tabs (Booking, Payment Plan, Payment & Invoice).
  const itemsLeft = checklistItems.length - checkedCount;
  const pendingStepMessage = itemsLeft > 0 && tabsLeft.length
    ? { tab: tabsLeft[0], text: `${itemsLeft} item${itemsLeft === 1 ? "" : "s"} left to verify — ${tabsLeft.map(tabName).join(", ")}. Go to ${tabName(tabsLeft[0])} →` }
    : null;

  const goStep = (dir: 1 | -1) => {
    const next = TABS[activeTabIndex + dir];
    if (next) setTab(next);
  };
  const isLastTab = activeTabIndex === TABS.length - 1;

  const [bookingRequesting, setBookingRequesting] = useState(false);
  const [stageActioning, setStageActioning] = useState<"approve" | "reject" | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  // Where the send-back goes, when the stage allows more than one (stageState.SendBackTo).
  const [rejectTo, setRejectTo] = useState<string | null>(null);
  const [rejectRemark, setRejectRemark] = useState("");
  const currentStage = booking?.WorkflowStage || stageState?.WorkflowStage || "Review";
  // Sent back by an approval: who sent it, whose turn it is now (crmStatuses.bookingSendBack).
  const sendBack = bookingSendBack(currentStage, booking?.RejectedFromStage);
  const sendBackChain = bookingSendBackChain(stageState?.history);
  const editApplicationHref = (stepNum: number) => {
    if (!booking?.ApplicationId) return "";
    if (isParkingOnly) {
      const parkedStep = stepNum === 7 ? 5 : stepNum === 6 ? 4 : stepNum === 5 ? 3 : stepNum === 4 ? 2 : 1;
      return `/crm/parking-booking?resume=${booking.ApplicationId}&step=${parkedStep}`;
    }
    return `/crm/applications?edit=${booking.ApplicationId}&step=${stepNum}`;
  };
  // "Correct in application" opens the step of the first flagged item (else the first step).
  const correctionStep = (() => {
    const flagged = checklistItems.find((it: any) => it.CheckStatus === "NeedsRecheck");
    return flagged ? checklistStep(flagged.ItemKey) : 1;
  })();
  const { data: sentBackData } = useSentBack();
  const sendBackRow = ((sentBackData?.rows || []) as any[]).find((r) => r.Kind === "booking" && r.BookingId === booking?.Id && r.State === "SentBack");
  // A cancelled / rejected / expired / transferred booking has no stage left to work on:
  // nothing to verify, submit or approve, and nothing is overdue on it.
  const closed = isBookingClosed(booking?.Status);
  const isBookingFullyPaid = grandTotal > 0 && round2(grandTotal - totalCleared) < 1;
  const hasParkingRowActions = canChangeCharges && (parking as any[]).some((p: any) => !(p.PaymentStatus === CrmStatus.PAID || (isParkingOnly && isBookingFullyPaid)));
  // Who may act at this stage is decided on the server from Approval Setup
  // (the booking workflow's levels: roles and named people).
  const canActOnStage = booking?.Status === CrmStatus.PENDING && !!stageState?.CanActOnStage;

  const handleStageApprove = async () => {
    setStageActioning("approve");
    try {
      const res = await fetchWithAuth(`${API}/${bookingId}/approve`, { method: "PUT" });
      const resData = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(resData.error || "Approval failed");
      toast.success(resData.confirmed ? "Booking confirmed" : `Approved - moved to ${resData.label || "next stage"}`);
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      refreshChain();
      setStageActioning(null);
    }
  };

  const handleStageReject = async () => {
    if (!rejectRemark.trim()) {
      toast.warning("Remarks are required when sending a booking back for correction");
      return;
    }
    setStageActioning("reject");
    try {
      const res = await fetchWithAuth(`${API}/${bookingId}/reject`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: rejectRemark.trim(), toStage: rejectTo }),
      });
      const resData = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(resData.error || "Reject failed");
      toast.success(`Sent back to ${resData.label || "previous stage"}`);
      setRejectOpen(false);
      setRejectRemark("");
      setRejectTo(null);
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      refreshChain();
      setStageActioning(null);
    }
  };

  // Data Review checklist actions — check/uncheck/flag/resubmit, one item at
  // a time, same shape as the Welcome Call and old Application-verify
  // checklists elsewhere in this app.
  const fireChecklistAction = async (itemKey: string, action: "check" | "uncheck" | "flag" | "resubmit", remarks?: string) => {
    setChecklistBusyKey(itemKey);
    try {
      const res = await fetchWithAuth(`${API}/${bookingId}/checklist/${itemKey}/${action}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: action === "check" || action === "flag" ? JSON.stringify({ remarks }) : undefined,
      });
      const resData = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(resData.error || "Action failed");
      if (action === "flag") { setChecklistFlaggingKey(null); setChecklistFlagRemark(""); }
      await refetchChecklist();
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      refreshChain();
      setChecklistBusyKey(null);
    }
  };

  const handleFinalBook = async () => {
    if (!checklistAllChecked) {
      toast.warning("Complete the data review checklist before booking approval.");
      return;
    }
    if (booking.Status === CrmStatus.APPROVED) {
      toast.success("Booking is already approved");
      return;
    }
    setBookingRequesting(true);
    try {
      const res = await fetchWithAuth(`${API}/${bookingId}/ready-for-approval`, { method: "PUT" });
      const resData = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(resData.error || "Couldn't mark ready for approval");
      toast.success(`Data review complete — sent to ${resData.label || "Marketing Head Approval"}`);
      if (resData.mrWarning) {
        toast.warning(`Money Receipt could not be auto-created — use the payment form to submit it manually. (${resData.mrWarning})`, { duration: 8000 });
      }
      qc.invalidateQueries({ queryKey: ["crm-booking-invoices", bookingId] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      refreshChain();
      setBookingRequesting(false);
    }
  };

  // Booking Amount is set here, at the Booking stage — never at Application
  // time. Changing it (first time or a correction) re-aligns Milestone #1
  // via the same resync-schedule the server already exposes for exactly
  // this purpose, instead of duplicating that math client-side.

  const handleRecordPayment = async () => {
    if (!payForm.Amount || parseFloat(payForm.Amount) <= 0) { toast.warning("Enter a valid amount"); return; }
    setPaySaving(true);
    try {
      const res = await fetchWithAuth(`/api/crm/money-receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          BookingId: bookingId,
          Amount: payForm.Amount,
          PaymentMode: payForm.PaymentMode,
          ReceivedDate: payForm.ReceivedDate,
          TransactionRef: payForm.TransactionRef,
          ChequeDate: payForm.ChequeDate,
          // no deposit bank from CRM — Accounts assigns it before approval
        }),
      });
      const resData = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(resData.error || "Submission failed");
      toast.success(`Money Receipt ${resData.ReceiptNo || ""} created.`);
      setPayForm({ Amount: "", PaymentMode: "Cash", ReceivedDate: "", TransactionRef: "", ChequeDate: "" });
      qc.invalidateQueries({ queryKey: ["crm-booking-detail", bookingId] });
      qc.invalidateQueries({ queryKey: ["crm-booking-money-receipts", bookingId] });
      qc.invalidateQueries({ queryKey: ["crm-booking-checklist", bookingId] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setPaySaving(false);
    }
  };

  const handleUpload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      const fd = new FormData();
      Array.from(files).forEach((f) => fd.append("files", f));
      const res = await fetchWithAuth(`${API}/${bookingId}/attachments`, { method: "POST", body: fd });
      if (!res.ok) throw new Error((await res.json()).error);
      toast.success("File(s) uploaded");
      qc.invalidateQueries({ queryKey: ["crm-booking-attachments", bookingId] });
      qc.invalidateQueries({ queryKey: ["crm-booking-checklist", bookingId] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteAttachment = async (attId: number, fileName: string) => {
    if (!(await ask.confirm(`Delete ${fileName}? It cannot be recovered.`, { okLabel: "Delete", danger: true }))) return;
    try {
      const res = await fetchWithAuth(`${API}/${bookingId}/attachments/${attId}`, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.json()).error);
      toast.success("Attachment removed");
      qc.invalidateQueries({ queryKey: ["crm-booking-attachments", bookingId] });
      qc.invalidateQueries({ queryKey: ["crm-booking-checklist", bookingId] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    }
  };

  // Invoices are NOT generated on this page. The Booking page only raises
  // Demands; every invoice (Booking Amount and every later milestone) is
  // generated from the dedicated CRM Invoices page once its Demand exists —
  // Flow: Booking → Raise Demand → Demands page → Invoices page (On Account
  // Adjustment + generate). This keeps a single, unambiguous path and ends
  // the old split where this page and the Invoices page each thought the
  // other owned the Booking-amount invoice.
  const [demandBusyId, setDemandBusyId] = useState<number | null>(null);

  const raiseDemand = async (milestoneId: number) => {
    setDemandBusyId(milestoneId);
    try {
      const res = await fetchWithAuth(`${PAY_API}/${milestoneId}/demand`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast.success(`Demand ${data.DemandNo} raised — generate its invoice from the CRM Invoices page`);
      qc.invalidateQueries({ queryKey: ["crm-booking-detail", bookingId] });
      qc.invalidateQueries({ queryKey: ["crm-booking-invoices", bookingId] });
      qc.invalidateQueries({ queryKey: ["crm-demands"] });
      qc.invalidateQueries({ queryKey: ["crm-payments"] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setDemandBusyId(null);
    }
  };

  const undoDemand = async (milestoneId: number) => {
    setDemandBusyId(milestoneId);
    try {
      const res = await fetchWithAuth(`${PAY_API}/${milestoneId}/demand/undo`, { method: "PATCH" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      toast.success("Demand reverted to Not Raised");
      qc.invalidateQueries({ queryKey: ["crm-booking-detail", bookingId] });
      qc.invalidateQueries({ queryKey: ["crm-booking-invoices", bookingId] });
      qc.invalidateQueries({ queryKey: ["crm-demands"] });
      qc.invalidateQueries({ queryKey: ["crm-payments"] });
    } catch (e: any) {
      toast.error(translateError(e.message));
    } finally {
      setDemandBusyId(null);
    }
  };

  // Renders ONE Data Review checklist item — tick box, status, remarks, Flag
  // for Recheck / resend-for-recheck controls — placed directly inside the
  // tab/card whose data it actually verifies, instead of one disconnected
  // "Data Review Checklist" block dumped above the tabs. Same tick/flag/
  // remarks logic as before (fireChecklistAction et al.), just rendered per
  // item, in place, card by card. Only interactive while the booking is at
  // the Review stage; still visible read-only afterward so the verified
  // state/remarks stay visible in context.
  //
  // ProjectUnitRate and PaymentPlanAmounts used to ALSO drive a separate
  // booking.UnitReviewConfirmed/PlanReviewConfirmed field via a second pair
  // of confirm-unit/confirm-plan API calls fired alongside this one — two
  // backend facts for what's really one fact, glued together only by this
  // component calling both endpoints on the same click. That second system
  // (columns + routes) is gone; this checkbox is now the single, real
  // action for both what it visibly checks and what the readiness gate
  // (checkBookingApprovalReadiness / submitForApproval) actually reads.
  const renderTabChecklist = (t: Tab) => {
    const keys = Object.keys(CHECKLIST_TAB).filter((k) => CHECKLIST_TAB[k] === t);
    const rows = keys.map((k) => renderChecklistItem(k, keys.length === 1)).filter(Boolean);
    if (!rows.length) return null;
    if (rows.length === 1 && keys.length === 1) return rows[0];
    // Several checks on one tab: the Data Review heading once, over them all.
    return (
      <div className="space-y-2">
        <p className="text-xs font-medium text-muted-foreground flex items-center gap-1">
          <ClipboardCheck size={11} /> Data Review — {canVerify ? "tick when correct, flag if something is wrong" : "a data verifier ticks this"}
        </p>
        {rows}
      </div>
    );
  };
  const renderChecklistItem = (itemKey: string, withHeading = true) => {
    const it = checklistItems.find((c: any) => c.ItemKey === itemKey);
    // One verify box per tab at a time: Data Review boxes only while the
    // booking is in Data Review; after that the tab shows the Welcome Call
    // checks instead (see welcomeCallChecks).
    if (!it || currentStage !== "Review" || closed) return null;
    const interactive = true;

    return (
      <div key={it.ItemKey} className={`rounded-lg border px-3.5 py-3 ${
        it.CheckStatus === "Checked" ? "border-emerald-500/30 bg-emerald-500/5"
        : it.CheckStatus === "NeedsRecheck" ? "border-destructive/50 bg-destructive/5" : "border-primary/40 bg-primary/5"
      }`}>
        {withHeading && <p className="text-xs font-medium text-muted-foreground mb-1.5 flex items-center gap-1">
          <ClipboardCheck size={11} /> Data Review — {canVerify ? "tick when correct, flag if something is wrong" : "a data verifier ticks this"}
        </p>}
        <div className="flex items-start gap-2">
          <button
            type="button"
            disabled={!interactive || !canVerify || checklistBusyKey === it.ItemKey}
            onClick={() => fireChecklistAction(it.ItemKey, it.CheckStatus === "Checked" ? "uncheck" : "check")}
            className={`mt-0.5 w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${
              it.CheckStatus === "Checked" ? "bg-emerald-600 border-emerald-600"
              : it.CheckStatus === "NeedsRecheck" ? "border-destructive/40 bg-destructive/5" : "border-border"
            }`}
          >
            {it.CheckStatus === "Checked" && <Check size={10} className="text-white" />}
          </button>
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-2">
              <button type="button" disabled={!canVerify || checklistBusyKey === it.ItemKey}
                onClick={() => fireChecklistAction(it.ItemKey, it.CheckStatus === "Checked" ? "uncheck" : "check")}
                className="text-xs font-medium text-left enabled:cursor-pointer disabled:cursor-default">{it.ItemLabel}</button>
              <span className={`text-[0.625rem] px-1.5 py-0.5 border font-medium shrink-0 rounded-full ${
                it.CheckStatus === "Checked" ? "text-foreground bg-card border-foreground/30"
                : it.CheckStatus === "NeedsRecheck" ? "text-destructive bg-destructive/5 border-destructive/40"
                : "text-muted-foreground bg-muted/50 border-border"
              }`}>
                {CHECK_STATE_LABEL[it.CheckStatus] || it.CheckStatus}
              </span>
            </div>
            {it.Remarks && (
              <p className="text-[0.6875rem] text-muted-foreground mt-0.5">
                {it.CheckStatus === "NeedsRecheck" ? "Flagged: " : "Remark: "}{it.Remarks}
              </p>
            )}
            {interactive && canVerify && it.CheckStatus !== "NeedsRecheck" && (
              checklistFlaggingKey === it.ItemKey ? (
                <div className="mt-1.5 space-y-1">
                  <textarea value={checklistFlagRemark} onChange={(e) => setChecklistFlagRemark(e.target.value)}
                    placeholder="What needs to be fixed? (required)" rows={2}
                    className="w-full text-[0.6875rem] border border-border px-2 py-1 bg-background rounded-md" />
                  <div className="flex gap-1.5">
                    <button disabled={checklistBusyKey === it.ItemKey || !checklistFlagRemark.trim()}
                      onClick={() => fireChecklistAction(it.ItemKey, "flag", checklistFlagRemark)}
                      className="text-[0.6875rem] px-2 py-0.5 bg-destructive text-white disabled:opacity-40">
                      Send for Recheck
                    </button>
                    <button onClick={() => setChecklistFlaggingKey(null)} className="text-[0.6875rem] px-2 py-0.5 border border-border rounded-md">
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <button onClick={() => setChecklistFlaggingKey(it.ItemKey)} className="mt-1 text-[0.625rem] text-destructive hover:underline">
                  Flag for Recheck
                </button>
              )
            )}
            {interactive && it.CheckStatus === "NeedsRecheck" && (
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                {/* Where the flagged data is edited: the application, at the step that holds it. */}
                {booking?.ApplicationId && (
                  <Link to={editApplicationHref(checklistStep(it.ItemKey))}
                    className={cn(GRID_KEY_BRAND, "h-6 px-2 text-[0.6875rem]")}>
                    Correct in application ›
                  </Link>
                )}
                <button onClick={() => fireChecklistAction(it.ItemKey, "resubmit")} disabled={checklistBusyKey === it.ItemKey}
                  className="text-[0.625rem] px-1.5 py-0.5 bg-primary/10 text-primary border border-primary/20 disabled:opacity-40 rounded-full">
                  I've revised this — resend for recheck
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (<>
    {ask.node}
    {unitChangeOpen && booking && <ChangeUnitDialog booking={booking} onClose={() => setUnitChangeOpen(false)} />}
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      {/* A steady height, so switching tabs doesn't move the dialog up and down. */}
      <DialogContent ref={detailScrollRef} className="w-[96vw] max-w-[1440px] h-[92vh] overflow-y-auto thin-scroll rounded-xl p-4 sm:p-6 gap-4 flex flex-col">
        {/* The band below carries the visible title; the dialog keeps one for screen readers. */}
        <DialogHeader className="sr-only">
          <DialogTitle>{booking ? `Booking ${booking.BookingNo}` : "Booking"}</DialogTitle>
        </DialogHeader>

        {isLoading ? (
          <div className="py-16 text-center text-muted-foreground text-sm">Loading…</div>
        ) : isError ? (
          <div role="alert" className="py-16 text-center text-sm text-destructive">
            <p>{translateError((error as Error)?.message || "Couldn't load this booking.")}</p>
            <button type="button" onClick={() => refetch()} className="mt-2 underline underline-offset-2">Try again</button>
          </div>
        ) : !booking ? (
          // fetchDetail returns null for a missing / deleted booking or one outside the user's projects.
          <div className="py-16 text-center text-sm text-muted-foreground">This booking could not be found — it may have been deleted, or it belongs to a project you can't open.</div>
        ) : (
          <div className="min-w-0 flex-1 flex flex-col gap-3">
            {/* ── The booking and its money, always in view across the tabs (the Payment Milestones band). ── */}
            {(() => {
              const mrReceived = (moneyReceipts as any[]).filter((r: any) => r.Status !== "Bounced").reduce((s: number, r: any) => s + Number(r.Amount || 0), 0);
              const approvedOnAcc = Number(onAccountData?.availableBalance || 0);
              const pendingReceipts = Math.max(0, mrReceived - totalCleared - approvedOnAcc);
              const { onAccount, outstanding, clearedPct, onAccPct, excess: paidOver, pendingSettle } = financialFigures({ grandTotal, cleared: totalCleared, pendingReceipts, approvedOnAccount: approvedOnAcc });
              // What was paid over the price, less what has already been given back.
              const refunded = Number(statementTotals?.refunded || 0);
              const refundInProgress = Number(statementTotals?.refundInProgress || 0);
              const excess = Math.max(0, Math.round((paidOver - refunded) * 100) / 100);
              const paymentTotalsLoading = onAccountLoading || moneyReceiptsLoading;
              const paymentTotalsError = onAccountError || moneyReceiptsError;
              const paymentTotalsState = paymentTotalsError ? "Unavailable" : paymentTotalsLoading ? "Checking…" : null;
              const overdueCount = closed ? 0 : milestoneList.filter((m: any) => !!m.IsOverdue).length;
              const canRequestCancel = !isBookingClosed(booking.Status) && booking.DeedStatus !== 'Registered' && canDoAction("crm-cancellations", "create");
              const canChangeUnit = !isBookingClosed(booking.Status) && booking.DeedStatus !== 'Registered' && canEdit && !isPlotSale && !isParkingOnly;
              return (
                <MoneyBand eyebrow={`Booking · ${booking.BookingNo}`}
                  title={<span className="capitalize"><ApplicantNames name={asName(booking.ApplicantName)}
                    coApplicants={coApplicantsOf(coNames, { bookingId: booking.Id, applicationId: booking.ApplicationId }, booking.ApplicantName).map(asName)} /></span>}
                  status={<>
                    <GridStatusPill status={booking.Status} />
                    {overdueCount > 0 && (
                      <span className="inline-flex items-center gap-1 h-5 px-2 rounded-full border border-destructive/30 bg-destructive/10 text-[0.6875rem] font-semibold text-destructive">
                        <AlertTriangle size={11} /> {overdueCount} milestone{overdueCount > 1 ? "s" : ""} overdue
                      </span>
                    )}
                    {booking.Status !== "Cancelled" && booking.DeedStatus === "Registered" && (
                      <span className="inline-flex items-center gap-1 h-5 px-2 rounded-full border border-border bg-muted/60 text-[0.6875rem] font-medium text-muted-foreground"
                        title="Sale deed is Registered — title has legally transferred; standard cancellation is not applicable">
                        <Lock size={10} /> Deed Registered — cancellation not applicable
                      </span>
                    )}
                  </>}
                  sub={[booking.ProjectName, [booking.UnitNo, booking.BlockName].filter(Boolean).join(" / ")].filter(Boolean).join(" · ") || undefined}
                  actions={<>
                    {/* The application form is a document of the whole booking: here, on every tab. Offered once Data Review is
                        done (before that the form has not been verified). */}
                    {booking.ApplicationId && currentStage !== "Review" && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button className={cn(GRID_KEY, "h-9 px-3 text-foreground")}><FileText size={14} /> Application Form</button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                          <DropdownMenuItem onClick={() => setPreviewApplicationForm({ id: booking.ApplicationId, no: booking.ApplicationNo })} className="gap-2"><Eye size={14} /> View</DropdownMenuItem>
                          <DropdownMenuItem onClick={() => downloadPdf(`/api/crm/applications/${booking.ApplicationId}/pdf`, `${booking.ApplicationNo}-ApplicationForm.pdf`)} className="gap-2"><Download size={14} /> Download</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                    {/* Offered only to those who may raise a cancellation (the server checks the same right).
                        Kept in a menu: a red button beside the title read as the page's main action. */}
                    {(canRequestCancel || canChangeUnit) && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button className={cn(GRID_KEY, "h-9 w-9 text-foreground")} title="More actions" aria-label="More actions"><MoreHorizontal size={15} /></button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-56">
                          {canRequestCancel && (
                            <DropdownMenuItem onClick={() => { onClose(); navigate(`/crm/cancellations?bookingId=${bookingId}`); }} className="gap-2 text-destructive focus:text-destructive">
                              <AlertTriangle size={14} /> Request cancellation
                            </DropdownMenuItem>
                          )}
                          {canChangeUnit && (
                            <DropdownMenuItem onClick={() => setUnitChangeOpen(true)} className="gap-2 text-destructive focus:text-destructive">
                              <Repeat size={14} /> Change unit
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </>}
                  compact lead={fmtRupees(grandTotal)} leadNote="Grand total"
                  bar={paymentTotalsState ? (
                    <span role="status" className="block h-1.5 text-[0.6875rem] leading-3 text-muted-foreground">Payment totals {paymentTotalsState.toLowerCase()}</span>
                  ) : (
                    <span className="flex h-1.5 w-full overflow-hidden rounded-full bg-muted" role="img"
                      aria-label={`${fmtRupees(totalCleared)} cleared, ${fmtRupees(onAccount)} on account, ${fmtRupees(outstanding)} still due`}>
                      <span className={cn("h-full", BAND_DOT.collected)} style={{ width: `${clearedPct}%` }} title={`${fmtRupees(totalCleared)} cleared`} />
                      <span className={cn("h-full", BAND_DOT.finance)} style={{ width: `${onAccPct}%` }} title={`${fmtRupees(onAccount)} on account`} />
                    </span>
                  )}
                  figures={[
                    { label: "Cleared", dot: BAND_DOT.collected, value: fmtShort(totalCleared), exact: fmtRupees(totalCleared), note: "Applied to milestones" },
                    { label: "On account", dot: BAND_DOT.finance, value: paymentTotalsState || (onAccount > 0 ? fmtShort(onAccount) : "—"), exact: paymentTotalsState || fmtRupees(onAccount),
                      note: paymentTotalsState || (onAccount > 0
                        ? [pendingSettle > 0 ? `${fmtRupees(pendingSettle)} received, not yet settled` : null, approvedOnAcc > 0 ? `${fmtRupees(approvedOnAcc)} deposit, unapplied` : null].filter(Boolean).join(" · ")
                        : "Nothing held") },
                    { label: "Outstanding", dot: BAND_DOT.notDue, value: paymentTotalsState || (outstanding > 0 ? fmtShort(outstanding) : "Fully collected"), exact: paymentTotalsState || fmtRupees(outstanding),
                      note: paymentTotalsState || (outstanding > 0 ? "Not yet received" : "Nothing due"), alert: overdueCount > 0 },
                    ...(!paymentTotalsState && excess > 0 ? [{ label: "Excess paid", dot: BAND_DOT.overdue, value: fmtShort(excess), exact: fmtRupees(excess),
                      note: refundInProgress > 0 ? `${fmtRupees(refundInProgress)} refund in progress` : "Paid over the price — refund or adjust", alert: true }] : []),
                  ]}
                  footer={<>
                    <BookingLifecycleBar embedded bookingId={booking.Id} stage={`${currentStage}:${booking.Status}`} />
                    {currentStage === "Review" && !closed && checklistItems.length > 0 && (
                      <div className="px-4 sm:px-5 py-3 text-xs space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium flex items-center gap-1.5"><ClipboardCheck size={13} className="text-foreground" /> Data Review — {checkedCount} of {checklistItems.length} verified</span>
                          {pendingStepMessage ? (
                            <button onClick={() => setTab(pendingStepMessage.tab)} className="text-primary hover:underline text-left">{pendingStepMessage.text}</button>
                          ) : (
                            <span className="font-medium flex items-center gap-1"><Check size={12} /> All verified — ready for Verify &amp; Send for Approval</span>
                          )}
                        </div>
                        <div className="h-1.5 rounded-full bg-muted overflow-hidden" role="progressbar" aria-valuenow={checkedCount} aria-valuemax={checklistItems.length}>
                          <div className="h-full rounded-full bg-primary transition-all" style={{ width: `${checklistItems.length ? (checkedCount / checklistItems.length) * 100 : 0}%` }} />
                        </div>
                      </div>
                    )}
                  </>} />
              );
            })()}
            {/* The current stage is on the Journey bar's "Now" line below; only
                what needs reading first is called out here. */}
            {closed && (
              <div className="px-4 py-2.5 rounded-lg text-sm font-semibold text-destructive bg-destructive/5 border border-destructive/30">
                {booking.Status} — no further steps
              </div>
            )}
            {booking.StageRemarks && (
              <div className="flex items-start gap-2.5 px-4 py-3 rounded-lg text-xs text-foreground bg-destructive/5 border border-destructive/30">
                <AlertTriangle size={13} className="text-destructive shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0 space-y-1">
                  {sendBackChain.length > 1 ? (
                    // Sent back more than once this round — every reason, oldest first.
                    sendBackChain.map((c, i) => (
                      <div key={i} className={i === sendBackChain.length - 1 ? "" : "text-muted-foreground"}>
                        <span className="font-semibold">{c.from} → {c.to}{c.byName ? ` (${c.byName}${c.at ? `, ${sinceLabel(c.at)}` : ""})` : ""}: </span>
                        “{c.remark}”
                      </div>
                    ))
                  ) : (
                    <div>
                      <span className="font-semibold">Sent back by {sendBack.from}{sendBackRow?.ByName ? ` (${sendBackRow.ByName}${sendBackRow.At ? `, ${sinceLabel(sendBackRow.At)}` : ""})` : ""}: </span>
                      “{booking.StageRemarks}”
                    </div>
                  )}
                  <div className="text-muted-foreground">{sendBack.next}</div>
                </div>
                {/* The action for whoever's turn it is. */}
                {sendBack.preparerCorrects ? (
                  booking.ApplicationId && (
                    <Link to={editApplicationHref(correctionStep)}
                      className={cn(GRID_KEY_BRAND, "shrink-0 self-center h-7 px-2.5")}>
                      Correct in application ›
                    </Link>
                  )
                ) : canActOnStage ? (
                  <span className="shrink-0 self-center text-xs font-semibold text-foreground">Your turn — approve or reject below</span>
                ) : null}
              </div>
            )}

            {booking.IsFrozen && (
              <div className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-xs">
                <Lock size={13} className="text-destructive shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold text-destructive">Frozen</span>
                  {booking.FreezeReason && <span className="text-destructive"> — {booking.FreezeReason}.</span>}
                  {booking.FreezeExpiresAt && (
                    <span className="text-destructive block mt-0.5">
                      Freeze expires {new Date(booking.FreezeExpiresAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
                    </span>
                  )}
                  <span className="text-destructive/80 block mt-0.5">Only an admin can unfreeze.</span>
                </div>
              </div>
            )}


            {/* ── Plot + villa on it: one property, one schedule ── */}
            <PropertyCard bookingId={booking.Id} />

            {/* ── Booking Lifecycle Stepper ── */}



            {currentStage === "Review" && checklistError && (
              <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-xs text-destructive">
                <span>{translateError((checklistLoadError as Error)?.message || "Couldn't load the booking review checklist.")}</span>
                <button type="button" onClick={() => refetchChecklist()} className="ml-2 font-semibold underline underline-offset-2">Try again</button>
              </div>
            )}

            {/* Overall Data Review progress — a small at-a-glance readout;
                each item's actual tick/flag/remarks controls now live in
                the specific tab/card whose data they verify (see
                renderChecklistItem calls below), not dumped here as one
                block. */}

            {/* Wraps onto a second line instead of scrolling — simpler and
                more robust than a custom horizontal scroller (which kept
                clipping against the dialog's own bounds), and there's
                always room to wrap inside the dialog's max width. */}
            {/* Pinned while the tab scrolls, so another section is always one click away. */}
            <div className="sticky -top-4 sm:-top-6 z-20 -mx-4 sm:-mx-6 px-4 sm:px-6 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 flex flex-nowrap sm:flex-wrap overflow-x-auto sm:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden items-end gap-x-1 border-b border-border" role="tablist" aria-label="Booking sections">
              {TABS.map((t) => (
                <button key={t} id={`crm-booking-tab-${TABS.indexOf(t)}`} type="button" role="tab" aria-selected={tab === t}
                  aria-controls="crm-booking-tabpanel" tabIndex={tab === t ? 0 : -1} onClick={() => setTab(t)}
                  onKeyDown={(e) => {
                    const current = TABS.indexOf(t);
                    const next = e.key === "ArrowRight" ? (current + 1) % TABS.length
                      : e.key === "ArrowLeft" ? (current - 1 + TABS.length) % TABS.length
                      : e.key === "Home" ? 0
                      : e.key === "End" ? TABS.length - 1
                      : -1;
                    if (next < 0) return;
                    e.preventDefault();
                    setTab(TABS[next]);
                    requestAnimationFrame(() => document.getElementById(`crm-booking-tab-${next}`)?.focus());
                  }}
                  className={cn("h-10 px-3 -mb-px border-b-2 text-[0.8125rem] whitespace-nowrap transition-colors",
                    tab === t ? "border-primary text-foreground font-semibold" : "border-transparent text-muted-foreground hover:text-foreground hover:border-border")}>
                  <span className="flex items-center gap-1.5">
                    {tabName(t)}
                    {currentStage === "Review" && !closed && (() => {
                      const c = tabChecks(t);
                      if (!c.total) return null;
                      if (c.flagged) return <span role="img" aria-label={`${c.flagged} flagged`} title={`${c.flagged} flagged`} className="px-1.5 min-w-[1.25rem] text-center rounded-full text-[0.6875rem] font-semibold bg-destructive/15 text-destructive">!</span>;
                      if (c.checked === c.total) return <span role="img" aria-label="All verified" title="All verified" className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600"><Check size={10} aria-hidden="true" /></span>;
                      return <span role="img" aria-label={`${c.total - c.checked} to verify`} title={`${c.total - c.checked} to verify`} className={cn("px-1.5 min-w-[1.25rem] text-center rounded-full text-[0.6875rem] tabular-nums", tab === t ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>{c.total - c.checked}</span>;
                    })()}
                  </span>
                </button>
              ))}
            </div>

            <div id="crm-booking-tabpanel" role="tabpanel" aria-labelledby={`crm-booking-tab-${TABS.indexOf(tab)}`} tabIndex={0}>
            {tab === "Booking" && (
              <div className="space-y-4 pt-2">
                {/* Two cards: what was sold (left) and what it costs (right). */}
                <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)] gap-4 items-stretch">
                <section className="rounded-xl border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.06)]">
                  <h3 className="px-4 sm:px-5 py-3 border-b border-border text-sm font-semibold text-foreground flex items-center gap-1.5"><Building2 size={15} /> Booking</h3>
                  <div className="p-4 sm:p-5 space-y-5">
                <div>
                <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted-foreground mb-2.5">Details</p>
                {/* A property sheet: label left, value right, one hairline per row. */}
                <dl className="divide-y divide-border/70 border-y border-border/70">
                  {([
                    ["Application", booking.ApplicationNo],
                    ["Company", booking.CompanyName],
                    // Project and unit are on the record card above; here only while Data Review checks them on this tab.
                    ...(currentStage === "Review" ? [["Project", booking.ProjectName], [isPlotSale ? "Plots / Block" : isParkingOnly ? "Parking / Block" : "Unit / Block", [booking.UnitNo, booking.BlockName].filter(Boolean).join(" / ")]] : []),
                    // A plot sale has no area strip, so its rate is listed here.
                    ...(isPlotSale ? [["Rate / sqft", booking.RatePerSqFt != null ? fmt(booking.RatePerSqFt) : null]] : []),
                  ] as [string, React.ReactNode][]).map(([label, value]) => (
                    <div key={label} className="flex items-baseline justify-between gap-4 py-2">
                      <dt className="text-xs text-muted-foreground shrink-0">{label}</dt>
                      <dd className={cn("text-sm text-right truncate", value ? "font-medium text-foreground" : "text-muted-foreground")} title={typeof value === "string" ? value : undefined}>{value || "—"}</dd>
                    </div>
                  ))}
                </dl>
                </div>
                <div>
                <p className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-muted-foreground mb-2.5">{isPlotSale ? "Plots" : isParkingOnly ? "Parking allocation" : "Area & rate"}</p>
                {isParkingOnly ? (
                  <div className="rounded-lg border border-border bg-muted/25 px-4 py-3 text-xs space-y-1">
                    <div className="font-semibold text-foreground">{booking.UnitNo || "Parking-only booking"}</div>
                    <p className="text-muted-foreground">
                      This booking sells standalone parking slot(s) directly through the standard Booking approval and payment schedule workflow. Inspect slot pricing in Price Breakdown below or open the Parking &amp; Extra Charges tab.
                    </p>
                  </div>
                ) : isPlotSale ? (
                  <div className="border border-border/60 overflow-x-auto rounded-lg">
                    <table className="w-full text-xs">
                      <thead className="bg-muted/30 text-muted-foreground">
                        <tr>
                          <th className="px-2.5 py-1.5 text-left font-medium">Plot</th>
                          <th className="px-2.5 py-1.5 text-left font-medium">Facing</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">Size (ft)</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">Area</th>
                          <th className="px-2.5 py-1.5 text-right font-medium">Value</th>
                        </tr>
                      </thead>
                      <tbody className="tabular-nums">
                        {plotLines.map((p: any) => (
                          <tr key={p.PlotId} className="border-t border-border/60">
                            <td className="px-2.5 py-1.5 font-medium">{p.PlotName}{p.IsCornerPlot ? <span className="ml-1.5 text-[0.625rem] text-muted-foreground">Corner</span> : null}</td>
                            <td className="px-2.5 py-1.5">{p.FacingName || p.Facing || "—"}</td>
                            <td className="px-2.5 py-1.5 text-right">{p.PlotWidthFt && p.PlotDepthFt ? `${Number(p.PlotWidthFt)} × ${Number(p.PlotDepthFt)}` : "—"}</td>
                            <td className="px-2.5 py-1.5 text-right">{p.AreaSqFt != null ? `${Number(p.AreaSqFt).toLocaleString("en-IN")} sqft` : "—"}</td>
                            <td className="px-2.5 py-1.5 text-right">{fmt(p.AllocatedValue)}</td>
                          </tr>
                        ))}
                        {plotLines.length > 1 && (
                          <tr className="border-t border-border bg-muted/20 font-semibold">
                            <td className="px-2.5 py-1.5" colSpan={3}>{plotLines.length} plots, sold together</td>
                            <td className="px-2.5 py-1.5 text-right">{plotLines.reduce((s: number, p: any) => s + Number(p.AreaSqFt || 0), 0).toLocaleString("en-IN")} sqft</td>
                            <td className="px-2.5 py-1.5 text-right">{fmt(plotLines.reduce((s: number, p: any) => s + Number(p.AllocatedValue || 0), 0))}</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                ) : (
                <>
                {/* The areas as one set; those not recorded are dimmed. */}
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-px rounded-lg border border-border bg-border overflow-hidden">
                  {([["Carpet", booking.CarpetAreaSqFt], ["Built-up", booking.BuiltUpAreaSqFt], ["Saleable", booking.AreaSqFt],
                    ["Super Built-up", booking.SuperBuiltUpAreaSqFt], ["Open Terrace", booking.OpenTerraceAreaSqFt]] as [string, any][]).map(([label, v]) => (
                    <div key={label} className={cn("min-w-0 px-3 py-2.5", v != null ? "bg-card" : "bg-muted/40")}>
                      <div className="text-[0.6875rem] text-muted-foreground truncate">{label}</div>
                      <div className={cn("mt-0.5 tabular-nums", v != null ? "text-sm font-semibold text-foreground" : "text-sm text-muted-foreground")}>
                        {v != null ? <>{Number(v).toLocaleString("en-IN")} <span className="text-[0.6875rem] font-normal text-muted-foreground">sqft</span></> : "—"}
                      </div>
                    </div>
                  ))}
                </div>
                {/* The rate, and how it makes the unit value the price breakdown starts from. */}
                <div className="mt-3 rounded-lg bg-muted/40 px-4 py-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
                  <div>
                    <div className="text-[0.6875rem] text-muted-foreground">Inclusive Rate</div>
                    <div className="text-xl font-semibold tabular-nums tracking-tight text-foreground">
                      {booking.RatePerSqFt != null ? <>₹{Number(booking.RatePerSqFt).toLocaleString("en-IN")}<span className="text-sm font-normal text-muted-foreground">/sqft</span></> : "—"}
                    </div>
                    {/* What an approver needs to judge the price: the unit's list rate and how far below it this offer is. */}
                    {booking.ListRatePerSqFt != null && (
                      <div className="mt-1 text-xs text-muted-foreground tabular-nums">
                        List Rate ₹{Number(booking.ListRatePerSqFt).toLocaleString("en-IN")}/sqft
                        {booking.DiscountPercent != null && Number(booking.DiscountPercent) !== 0 && (
                          <span className="ml-1.5 inline-flex h-5 items-center rounded-full border border-border bg-card px-2 text-[0.6875rem] font-semibold text-foreground">
                            {Number(booking.DiscountPercent) > 0 ? `${Number(booking.DiscountPercent)}% below list` : `${Math.abs(Number(booking.DiscountPercent))}% above list`}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                  {booking.RatePerSqFt != null && booking.AreaSqFt != null && (
                    <div className="text-sm text-muted-foreground tabular-nums text-right">
                      × {Number(booking.AreaSqFt).toLocaleString("en-IN")} sqft = <span className="text-base font-semibold text-foreground">{fmt(booking.TotalValue ?? Math.round(Number(booking.AreaSqFt) * Number(booking.RatePerSqFt)))}</span>
                    </div>
                  )}
                </div>
                </>
                )}
                {!isPlotSale && !isParkingOnly && booking.TotalValue != null && booking.TotalDiffersFromRate && (
                  <p className="text-[0.6875rem] text-foreground">
                    The total value (₹{Number(booking.TotalValue).toLocaleString("en-IN")}) was typed in and doesn't match rate × area
                    {booking.AreaSqFt && booking.RatePerSqFt ? ` (₹${Math.round(Number(booking.AreaSqFt) * Number(booking.RatePerSqFt)).toLocaleString("en-IN")})` : ""}.
                  </p>
                )}
                </div>
                  </div>
                </section>

                {/* GST is fixed, HSN-Master-driven — never a per-booking
                    input anywhere in this app. Unit+Parking picks 1% or 5%
                    off the Rs. 45L bracket automatically; Extra Charges is
                    always 18%. The only way to change a rate is editing the
                    HSN Master row itself (9954AFH/9954OTH/9954EXW). */}
                {(() => {
                  // One row per part of the price: its base, its GST and the two together.
                  const n = (v: unknown) => Number(v || 0);
                  const extraGst = n(booking.ExtraWorkGstAmount);
                  const rows: { label: string; base: number; gst: number | null; rate: string | null }[] = isPlotSale ? [
                    { label: "Land value", base: n(booking.TotalValue), gst: null, rate: null },
                    ...(n(booking.ExtraChargesTotal) > 0 ? [{ label: "Extra Charges", base: n(booking.ExtraChargesTotal) - extraGst, gst: extraGst, rate: extraGst > 0 ? "18%" : null }] : []),
                  ] : isParkingOnly ? [
                    { label: "Parking", base: n(booking.ParkingTotal) - n(booking.ParkingGstAmount), gst: n(booking.ParkingGstAmount), rate: booking.UnitParkingGstRate != null ? `${booking.UnitParkingGstRate}%` : null },
                    ...(n(booking.ExtraChargesTotal) > 0 ? [{ label: "Extra Charges", base: n(booking.ExtraChargesTotal) - extraGst, gst: extraGst, rate: extraGst > 0 ? "18%" : null }] : []),
                  ] : [
                    { label: "Unit", base: n(booking.TotalValue), gst: n(booking.UnitGstAmount), rate: booking.UnitParkingGstRate != null ? `${booking.UnitParkingGstRate}%` : null },
                    ...(n(booking.ParkingTotal) > 0 ? [{ label: "Parking", base: n(booking.ParkingTotal) - n(booking.ParkingGstAmount), gst: n(booking.ParkingGstAmount), rate: booking.UnitParkingGstRate != null ? `${booking.UnitParkingGstRate}%` : null }] : []),
                    ...(n(booking.ExtraChargesTotal) > 0 ? [{ label: "Extra Charges", base: n(booking.ExtraChargesTotal) - extraGst, gst: extraGst, rate: extraGst > 0 ? "18%" : null }] : []),
                  ];
                  const baseTotal = rows.reduce((t, r) => t + r.base, 0);
                  const gstTotal = isPlotSale ? extraGst : n(booking.TotalGstAmount);
                  return (
                    <section className="rounded-xl border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.06)] flex flex-col overflow-hidden">
                      <div className="px-4 sm:px-5 py-3 border-b border-border flex items-center justify-between gap-3">
                        <h3 className="text-sm font-semibold flex items-center gap-1.5"><IndianRupee size={15} /> Price Breakdown</h3>
                        {!isPlotSale && booking.HsnCode && <span className="text-[0.6875rem] font-medium tabular-nums text-muted-foreground">HSN {booking.HsnCode} · {booking.UnitParkingGstRate != null ? `${booking.UnitParkingGstRate}%` : "—"}</span>}
                      </div>
                      {/* GST is fixed, HSN-Master-driven — never a per-booking input. Unit + Parking take the HSN rate (the Rs. 45L
                          bracket); Extra Charges carry their own. Change a rate only in the HSN Master. */}
                      {(isPlotSale || (!booking.HsnCode && (n(booking.TotalValue) > 0 || (isParkingOnly && n(booking.ParkingTotal) > 0)))) && (
                        <p className="px-4 sm:px-5 py-2 text-xs text-muted-foreground bg-muted/40 border-b border-border flex items-start gap-1.5">
                          <Check size={12} className="shrink-0 mt-0.5 text-emerald-600" />
                          {isPlotSale ? "Land sale — GST is not applicable to the plot value" : <>GST exempt under Schedule III: entire consideration received after the {CERTIFICATE_TERMS.ONE}</>}
                        </p>
                      )}
                      <table className="w-full text-[0.8125rem] tabular-nums">
                        <thead>
                          <tr className="text-[0.6875rem] uppercase tracking-[0.06em] text-muted-foreground">
                            <th className="px-4 sm:px-5 pt-3 pb-1.5 text-left font-medium">Item</th>
                            <th className="px-2 pt-3 pb-1.5 text-right font-medium">Base</th>
                            <th className="px-2 pt-3 pb-1.5 text-right font-medium">GST</th>
                            <th className="px-4 sm:px-5 pt-3 pb-1.5 text-right font-medium">Total</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((r) => (
                            <tr key={r.label} className="border-t border-border/60">
                              <td className="px-4 sm:px-5 py-2 font-medium text-foreground">{r.label}</td>
                              <td className="px-2 py-2 text-right text-foreground">{fmt(r.base)}</td>
                              <td className="px-2 py-2 text-right text-muted-foreground">{r.gst == null ? "—" : <>{fmt(r.gst)}{r.rate && <span className="ml-1 text-[0.6875rem]">({r.rate})</span>}</>}</td>
                              <td className="px-4 sm:px-5 py-2 text-right font-medium text-foreground">{fmt(r.base + (r.gst || 0))}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <div className="mt-auto">
                        <dl className="px-4 sm:px-5 py-2.5 border-t border-border space-y-1 text-[0.8125rem] tabular-nums">
                          <div className="flex justify-between"><dt className="text-muted-foreground">Amount</dt><dd className="text-foreground">{fmt(baseTotal)}</dd></div>
                          <div className="flex justify-between"><dt className="text-muted-foreground">GST</dt><dd className="text-foreground">{fmt(gstTotal)}</dd></div>
                        </dl>
                        <div className="px-4 sm:px-5 py-3 bg-muted/60 border-t border-border flex items-baseline justify-between">
                          <span className="text-sm font-semibold text-foreground">Total Amount</span>
                          <span className="text-lg font-semibold tabular-nums tracking-tight text-foreground">{fmt(booking.GrandTotal)}</span>
                        </div>
                      </div>
                    </section>
                  );
                })()}
                </div>

                {/* Project, Unit and Rate/SqFt — a single checklist item,
                    a single action. See renderChecklistItem's own comment
                    for why there's no longer a separate Confirm button
                    here. */}
                {renderTabChecklist("Booking")}
                {unitChangeError && <p role="alert" className="text-xs text-destructive">{translateError((unitChangeLoadError as Error)?.message || "Couldn't load the unit change.")} <button type="button" onClick={() => refetchUnitChange()} className="font-semibold underline underline-offset-2">Try again</button></p>}
                {unitChange && <section className="border border-border p-4 space-y-2 rounded-lg">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground">Unit change {unitChange.RequestNo}</h3>
                    <GridStatusPill status={unitChange.Status} />
                  </div>
                  <p className="text-xs">{[unitChange.SourceProjectName, unitChange.SourceUnitName].filter(Boolean).join(" · ") || "Old unit"} → {[unitChange.TargetProjectName, unitChange.TargetUnitName].filter(Boolean).join(" · ") || "New unit"}</p>
                  <p className="text-xs text-muted-foreground">{Number(unitChange.SourceBookingId) === Number(booking.Id)
                    ? (unitChange.TargetBookingNo ? `The sale moved to booking ${unitChange.TargetBookingNo}.`
                      : unitChange.Status === "Draft" ? "Its application for the new unit is being filled in; submitting it sends the unit change for approval."
                      : "A new booking opens on the new unit once this is approved.")
                    : `Opened from booking ${unitChange.SourceBookingNo || ""} by this unit change.`}</p>
                  {Number(unitChange.TargetBookingId) === Number(booking.Id) && currentStage !== "Confirmed" && <p className="text-xs font-medium text-foreground">
                    This booking is at {bookingWorkflowStageLabel[currentStage] || currentStage}. Complete its normal booking review and Marketing Head and Director approvals; the unit-change approval did not approve this booking.
                  </p>}
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    <Link to={`/crm/unit-changes?id=${unitChange.Id}`} className="inline-flex text-xs underline underline-offset-2">Open Unit Change</Link>
                    {unitChange.Status === "Draft" && unitChange.TargetApplicationId && <Link to={`/crm/applications?edit=${unitChange.TargetApplicationId}&step=1`} className="inline-flex text-xs underline underline-offset-2">Continue in application</Link>}
                  </div>
                </section>}
                {unitChangeLogError && <p role="alert" className="text-xs text-destructive">{translateError((unitChangeLogLoadError as Error)?.message || "Couldn't load unit change history.")} <button type="button" onClick={() => refetchUnitChangeLog()} className="font-semibold underline underline-offset-2">Try again</button></p>}
                {unitChangeLog.length > 0 && <section className="border border-border p-4 space-y-3 rounded-lg">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground">Unit change history</h3>
                    <span className="text-[0.65rem] text-muted-foreground">{unitChangeLog.length} change{unitChangeLog.length === 1 ? "" : "s"}</span>
                  </div>
                  {unitChangeLog.map((entry: any) => (
                    <div key={entry.Id} className="border-t border-border pt-3 space-y-2 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <strong>{entry.OldUnitName || "Previous unit"} → {entry.NewUnitName || "New unit"}</strong>
                        <span className="text-muted-foreground">{fmtIstDateTime(entry.ChangedAt)} · {entry.ChangedByName || "User"}</span>
                      </div>
                      <p className="text-muted-foreground">{entry.Reason}</p>
                      {entry.OldTotalValue != null && <div className="grid grid-cols-2 gap-x-5 gap-y-1 text-muted-foreground">
                        <span>Booking value: {fmt(entry.OldTotalValue)} → {fmt(entry.NewTotalValue)}</span>
                        <span>Grand total: {fmt(entry.OldGrandTotal)} → {fmt(entry.NewGrandTotal)}</span>
                        <span>Area (sq ft): {entry.OldAreaSqFt != null ? Number(entry.OldAreaSqFt).toLocaleString("en-IN") : "—"} → {entry.NewAreaSqFt != null ? Number(entry.NewAreaSqFt).toLocaleString("en-IN") : "—"}</span>
                        <span>Rate/sq ft: {fmt(entry.OldRatePerSqFt)} → {fmt(entry.NewRatePerSqFt)}</span>
                        <span>Booking amount: {fmt(entry.OldBookingAmount)} → {fmt(entry.NewBookingAmount)}</span>
                        <span>Milestone-cleared at change: {fmt(entry.ClearedAtChange)}</span>
                        <span>Available credit: {fmt(entry.AvailableCreditAtChange)}</span>
                        <span>Held credit: {fmt(entry.HeldCreditAtChange)}</span>
                        <span>Pending Finance: {fmt(entry.PendingFinanceAtChange)}</span>
                        <span>Pending CRM receipts: {fmt(entry.PendingCrmReceiptAtChange)}</span>
                        <span>Contractual due: {fmt(entry.ContractualDueAtChange)}</span>
                      </div>}
                    </div>
                  ))}
                </section>}
              </div>
            )}

            {tab === "Payment Plan" && (
              <div className="space-y-4 pt-2">
                {invoicesError && (
                  <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-xs text-destructive">
                    <span>{translateError((invoicesLoadError as Error)?.message || "Couldn't load booking invoices.")}</span>
                    <button type="button" onClick={() => refetchInvoices()} className="ml-2 font-semibold underline underline-offset-2">Try again</button>
                  </div>
                )}
                {/* One card: the plan, its progress, and its schedule across every milestone category — base,
                    Parking and Extra Charges (all three live in CrmPaymentMilestone). */}
                {(() => {
                  const scheduleRows = milestoneList.filter((m: any) => !m.ParkingAllotmentId && !m.ExtraChargeId);
                  const parkingRows = milestoneList.filter((m: any) => !!m.ParkingAllotmentId);
                  const extraRows = milestoneList.filter((m: any) => !!m.ExtraChargeId);
                  const liveMilestones = milestoneList.filter((m: any) => m.Status !== "Waived");
                  const waivedMilestones = milestoneList.filter((m: any) => m.Status === "Waived");
                  const totalDue = liveMilestones.reduce((s: number, m: any) => s + Number(m.AmountDue || 0), 0);
                  const totalPaid = milestoneList.reduce((s: number, m: any) => s + Number(m.AmountPaid || 0), 0);
                  const totalWaived = waivedMilestones.reduce((s: number, m: any) => s + Number(m.AmountDue || 0), 0);
                  // Use the real on-account pool balance (not MR-total minus paid, which double-counts deposits)
                  const mrOnAccount = Number(onAccountData?.availableBalance || 0);
                  const firstUnpaidId = milestoneList.find((m: any) => m.Status !== CrmStatus.PAID && m.Status !== "Waived")?.Id;

                  const paidCount = liveMilestones.filter((m: any) => m.Status === CrmStatus.PAID).length;

                  const renderGroupRows = (label: string, rows: any[]) => rows.length > 0 && (
                    <React.Fragment key={label}>
                      <tr className="bg-muted/20">
                        <td colSpan={8} className="px-4 sm:px-5 py-1.5 text-[0.6875rem] font-semibold uppercase tracking-[0.06em] text-muted-foreground bg-muted/40">{label}</td>
                      </tr>
                      {rows.map((m: any) => {
                        const paid = Number(m.AmountPaid || 0);
                        const due = Number(m.AmountDue || 0);
                        const isFirstUnpaid = m.Id === firstUnpaidId;
                        const mrForThis = isFirstUnpaid ? mrOnAccount : 0;
                        const effectivePaid = paid + mrForThis;
                        const bal = m.Status === "Waived" ? 0 : Math.max(0, due - effectivePaid);
                        const isOverdue = !!m.IsOverdue;
                        const covered = m.Status === CrmStatus.PENDING && Number(m.Missing) <= 0; // its money is already in
                        return (
                        <tr key={m.Id} className={`border-t border-border/60 align-top ${isOverdue ? "bg-destructive/5" : ""}`}>
                          <td className="pl-4 sm:pl-5 pr-2 py-2.5 text-xs text-muted-foreground tabular-nums">{m.MilestoneNo}</td>
                          <td className="px-3 py-2.5">
                            <div>{m.MilestoneName}</div>
                          </td>
                          <td className="px-3 py-2.5 text-right text-xs text-muted-foreground">{m.Percent != null ? `${m.Percent}%` : "—"}</td>
                          <td className="px-3 py-2.5 text-right font-medium">
                            {fmt(due)}{m.Status === "Waived" && <span className="ml-1 text-[0.625rem] text-muted-foreground">(waived)</span>}
                            {(() => {
                              // The GST this row carries: extra work at its rate only when the booking charges GST on it
                              // (an exempt booking has none), the unit and parking at the booking's own rate.
                              const rate = m.ExtraChargeId ? (Number(booking?.ExtraWorkGstAmount) > 0 ? 18 : 0) : Number(booking?.UnitParkingGstRate || 0);
                              if (!(due > 0) || !(rate > 0)) return null;
                              const prin = due / (1 + rate / 100);
                              return (
                                <div className="text-[0.625rem] text-muted-foreground font-normal leading-tight mt-0.5">
                                  Prin {fmt(prin)}<br/>
                                  GST {fmt(due - prin)}
                                </div>
                              );
                            })()}
                          </td>
                          <td className="px-3 py-2.5 text-right text-foreground">
                            {fmt(paid)}
                            {mrForThis > 0 && (
                              <div className="text-[0.625rem] text-foreground font-normal">+{fmt(mrForThis)} on account</div>
                            )}
                            {Number(m.PendingVerificationAmount) > 0 && (
                              <div className="text-[0.625rem] text-foreground font-normal">+{fmt(m.PendingVerificationAmount)} pending verification</div>
                            )}
                          </td>
                          <td className={`px-3 py-2.5 text-right font-semibold ${bal > 0 ? (isOverdue ? "text-destructive" : "text-foreground") : "text-muted-foreground"}`}>
                            {bal > 0 ? fmt(bal) : "—"}
                          </td>
                          <td className="px-3 py-2.5 whitespace-nowrap text-xs text-muted-foreground">
                            {m.DueDate
                              ? <span className={isOverdue ? "text-destructive font-medium" : ""}>{new Date(m.DueDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}{isOverdue && <span className="ml-1 text-[0.625rem]">⚠</span>}</span>
                              : "—"}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className={`text-[0.625rem] px-1.5 py-0.5 border font-medium rounded-full ${
                              m.Status === CrmStatus.PAID ? "text-foreground bg-card border-foreground/30"
                                : m.Status === "Waived" ? "text-muted-foreground bg-muted/40 border-border"
                                : isOverdue ? "text-destructive bg-destructive/5 border-destructive/40"
                                : "text-foreground bg-card border-foreground/30"
                            }`}>{isOverdue ? "Overdue" : m.Status}</span>
                            {/* Demand → Invoice flow, driven from here. A
                                Pending milestone with a balance gets a
                                "Raise Demand" button (this page is the only
                                place demands are raised for a booking now);
                                once Demanded, the invoice itself is generated
                                on the dedicated CRM Invoices page — the
                                "Invoice Pending" pointer says so. Applies to
                                every milestone including #1 (Booking Amount). */}
                            {m.Status !== CrmStatus.PAID && m.Status !== "Waived" && m.DemandStatus === CrmStatus.PENDING && due > paid && canRaiseDemand && (
                              <button onClick={() => raiseDemand(m.Id)} disabled={demandBusyId === m.Id}
                                className="ml-1 text-[0.625rem] px-1.5 py-0.5 border font-medium text-primary border-primary/40 hover:bg-primary/10 disabled:opacity-40 rounded-full">
                                {demandBusyId === m.Id ? "Raising…" : "Raise Demand"}
                              </button>
                            )}
                            {m.Status === CrmStatus.PAID && (
                              <span className="ml-1 inline-flex items-center gap-1 align-middle text-[0.6875rem] text-muted-foreground" title="Paid, so it can't be changed"><Lock size={11} /> {m.DemandNo || "Locked"}</span>
                            )}
                            {m.DemandStatus === "Demanded" && m.Status !== CrmStatus.PAID && (
                              <>
                                {m.DemandNo && (
                                  <span className="ml-1 text-[0.625rem] px-1.5 py-0.5 border font-medium text-foreground bg-card border-foreground/30 rounded-full">
                                    {m.DemandNo}
                                  </span>
                                )}
                                {!invoicesError && !(invoices as any[]).some((inv: any) => (inv.MilestoneId === m.Id || inv.InvoiceType === "Final") && inv.Status !== "Void") && (
                                  <span className="ml-1 text-[0.625rem] px-1.5 py-0.5 border font-medium text-foreground bg-card border-foreground/30 rounded-full">
                                    {data?.customer?.InvoiceMode === "NonInvoice" ? "Final invoice only" : "Invoice Pending"}
                                  </span>
                                )}
                                {covered ? (
                                  <span className="ml-1 inline-flex items-center gap-1 align-middle text-[0.6875rem] text-muted-foreground" title="The money for it is already in, so it can't be changed"><Lock size={11} /> Locked</span>
                                ) : canRaiseDemand && (
                                  <button onClick={() => undoDemand(m.Id)} disabled={demandBusyId === m.Id}
                                    className="ml-1 text-[0.625rem] px-1.5 py-0.5 border font-medium text-muted-foreground border-border hover:bg-muted disabled:opacity-40 rounded-full">
                                    Undo
                                  </button>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                        );
                      })}
                    </React.Fragment>
                  );

                  return (
                    <section className="rounded-xl border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.06)] overflow-hidden">
                      <div className="px-4 sm:px-5 py-3 border-b border-border flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 min-w-0">
                          <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5 shrink-0"><ClipboardCheck size={15} /> {isPlotSale || isParkingOnly ? "Payment Schedule" : "Payment Plan"}</h3>
                          {!planEditOpen && <span className="text-sm text-foreground min-w-0">{isPlotSale
                            ? "No payment plan — a plot sale is paid as the Booking Amount, then the balance"
                            : isParkingOnly
                              ? (booking.PaymentPlanName || "Parking allotment schedule — Booking Amount, then balance")
                              : (booking.PaymentPlanName || "No plan set — 7-stage default schedule")}</span>}
                          {!isPlotSale && !planEditOpen && canEdit && booking.Status !== CrmStatus.APPROVED && (
                            <button onClick={() => { setPlanEditOpen(true); setPlanEditValue(booking.PaymentPlanId != null ? String(booking.PaymentPlanId) : ""); }}
                              className="text-xs font-medium text-primary hover:underline shrink-0">Edit</button>
                          )}
                        </div>
                        {liveMilestones.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground tabular-nums">
                            {/* Collected and due are the record card's Cleared and Grand total. */}
                            {[waivedMilestones.length > 0 ? `${fmt(totalWaived)} waived` : null, mrOnAccount > 0 ? `${fmt(mrOnAccount)} on account` : null].filter(Boolean).join(" · ")}
                            <span className="flex items-center gap-2">
                              <span className="font-medium text-foreground">{paidCount} of {liveMilestones.length} paid</span>
                              <span className="w-24 h-1.5 rounded-full bg-muted overflow-hidden"><span className="block h-full bg-emerald-500" style={{ width: `${(paidCount / liveMilestones.length) * 100}%` }} /></span>
                            </span>
                          </div>
                        )}
                      </div>
                      {planEditOpen && <div className="px-4 sm:px-5 py-3 border-b border-border bg-muted/30">
                    <div className="space-y-2">
                      <select value={planEditValue} onChange={(e) => setPlanEditValue(e.target.value)} disabled={scopedPlansLoading || scopedPlansError}
                        className="w-full text-sm border border-border px-2.5 py-2 bg-background rounded-md">
                        <option value="">{scopedPlansLoading ? "Loading payment plans…" : "— Use default milestone schedule —"}</option>
                        {(scopedPlans as any[]).filter((p: any) => p.IsActive).map((p: any) => (
                          <option key={p.Id} value={String(p.Id)}>{p.PlanName}</option>
                        ))}
                      </select>
                      {scopedPlansError && <p role="alert" className="text-[0.6875rem] text-destructive">{translateError((scopedPlansLoadError as Error)?.message || "Couldn't load payment plans for this booking.")} <button type="button" onClick={() => refetchScopedPlans()} className="font-semibold underline underline-offset-2">Try again</button></p>}
                      <div className="flex justify-end gap-2">
                        <button onClick={() => setPlanEditOpen(false)}
                          className="px-2.5 py-1 text-xs border border-border text-muted-foreground hover:bg-muted rounded-md">
                          Cancel
                        </button>
                        <button onClick={handleSavePaymentPlan} disabled={planSaving || scopedPlansLoading || scopedPlansError}
                          className={`${KEY_INK} h-8 px-3`}>
                          {planSaving ? "Saving…" : "Save"}
                        </button>
                      </div>
                    </div>
                      </div>}
                      {milestoneList.length > 0 && (
                        <div className="overflow-x-auto thin-scroll">
                          <table className="w-full min-w-[720px] text-[0.8125rem] tabular-nums">
                            <thead>
                              <tr className="bg-muted">
                                <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground pl-4 sm:pl-5 text-left">#</th>
                                <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-left">Milestone</th>
                                <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">%</th>
                                <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">Amount Due</th>
                                <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">Paid</th>
                                <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">Balance</th>
                                <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-left whitespace-nowrap">Due Date</th>
                                <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground pr-4 sm:pr-5 text-left">Status</th>
                              </tr>
                            </thead>
                            <tbody>
                              {renderGroupRows("Base Value Schedule", scheduleRows)}
                              {renderGroupRows("Parking", parkingRows)}
                              {renderGroupRows("Extra Charges", extraRows)}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </section>
                  );
                })()}

                {/* Payment Plan and Token/Booking Amount — a single
                    checklist item, a single action. See
                    renderChecklistItem's own comment for why there's no
                    longer a separate Confirm button here. */}
                {renderTabChecklist("Payment Plan")}
              </div>
            )}

            {tab === "Payment & Invoice" && (
              <div className="space-y-3 pt-2">
                {invoicesError && (
                  <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-xs text-destructive">
                    <span>{translateError((invoicesLoadError as Error)?.message || "Couldn't load booking invoices.")}</span>
                    <button type="button" onClick={() => refetchInvoices()} className="ml-2 font-semibold underline underline-offset-2">Try again</button>
                  </div>
                )}
                {moneyReceiptsError && (
                  <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-3 text-xs text-destructive">
                    <span>{translateError((moneyReceiptsLoadError as Error)?.message || "Couldn't load money receipts.")}</span>
                    <button type="button" onClick={() => refetchMoneyReceipts()} className="ml-2 font-semibold underline underline-offset-2">Try again</button>
                  </div>
                )}
                {/* Once milestone 1 is paid the card has nothing left to act on: one line. */}
                {firstMilestone?.Status === CrmStatus.PAID && bookingAmountBalance <= 0 ? (
                <div className="border border-border px-4 py-3 rounded-lg flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className="font-semibold text-foreground flex items-center gap-1.5"><CreditCard size={15} /> Booking Amount</span>
                  <span className="font-semibold tabular-nums">{fmt(bookingAmountDue)}</span>
                  <GridStatusPill status={CrmStatus.PAID} />
                  {firstMilestone?.DueDate && <span className="text-xs text-muted-foreground tabular-nums">Due {new Date(firstMilestone.DueDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</span>}
                </div>
                ) : (
                <div className="border border-border p-4 space-y-2 rounded-lg">
                  <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5"><CreditCard size={15} className="text-foreground" /> Booking Amount</h3>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                    <div className="border border-border px-3 py-2 rounded-md"><span className="text-xs font-medium text-muted-foreground block">Total Due</span><span className="font-semibold">{bookingAmountDue > 0 ? fmt(bookingAmountDue) : "Not set"}</span></div>
                    <div className="border border-border px-3 py-2 rounded-md"><span className="text-xs font-medium text-muted-foreground block">Paid on milestone</span><span className="font-semibold text-foreground">{fmt(bookingAmountPaid)}</span></div>
                    <div className="border border-border px-3 py-2 rounded-md"><span className="text-xs font-medium text-muted-foreground block">On-account cover</span><span className="font-semibold text-foreground">{fmt(bookingAmountOnAccountCover)}</span></div>
                    <div className="border border-border px-3 py-2 rounded-md"><span className="text-xs font-medium text-muted-foreground block">Due Remaining</span><span className="font-semibold text-foreground">{bookingAmountDue > 0 ? fmt(bookingAmountBalance) : "—"}</span></div>
                    {firstMilestone?.DueDate && (() => {
                      const isM1Overdue = !closed && bookingAmountBalance > 0 && firstMilestone.Status !== CrmStatus.PAID
                        && firstMilestone.Status !== "Waived" && daysLate(firstMilestone) > 0;
                      return (
                        <div className={` border px-3 py-2 rounded-md ${isM1Overdue ? "border-destructive/40 bg-destructive/5" : "border-border"}`}>
                          <span className="text-xs font-medium text-muted-foreground block">Due Date</span>
                          <span className={`font-semibold ${isM1Overdue ? "text-destructive" : ""}`}>
                            {new Date(firstMilestone.DueDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}
                            {isM1Overdue && " ⚠"}
                          </span>
                        </div>
                      );
                    })()}
                    {/* The customer's real, tracked on-account credit
                        (CrmOnAccountPayment, its own OACC-xxxx deposits) —
                        independent of whether Milestone 1 itself is exactly
                        paid. Shown only when non-zero so a booking with no
                        on-account deposits doesn't display a redundant ₹0
                        card. */}
                    {bookingOnAccountBalance > 0 && (
                      <div className="border border-border bg-card px-3 py-2 rounded-md"><span className="text-foreground block">Balance (On Account)</span><span className="font-semibold text-foreground">{fmt(bookingOnAccountBalance)}</span></div>
                    )}
                  </div>
                  {/* Token payment transparency — shows whenever the customer
                      has paid a token amount and it hasn't yet been fully
                      approved by Finance. Covers four states:
                      A) Token exists, no Money Receipt yet (still at Review)
                      B) Money Receipt created but not yet submitted to Finance
                      C) Submitted to Finance, awaiting approval
                      D) Bounced — needs resubmission */}
                  {Number(booking?.TokenValue) > 0 && (() => {
                    const receipt = (moneyReceipts as any[])[0];
                    const tokenAmt = Number(booking.TokenValue);
                    const pmode = booking.PaymentMode || "—";

                    // State D — bounced
                    if (receipt?.Status === "Bounced") {
                      return (
                        <div className="flex items-start gap-2.5 border border-destructive/40 bg-destructive/5 px-3 py-2.5 text-xs mt-1 rounded-md">
                          <AlertTriangle size={13} className="shrink-0 mt-0.5 text-destructive" />
                          <div>
                            <p className="font-semibold text-destructive">Token Payment Bounced — {fmt(tokenAmt)}</p>
                            <p className="text-destructive mt-0.5">
                              {receipt.BouncedReason ? `Reason: ${receipt.BouncedReason}. ` : ""}
                              A new Money Receipt must be submitted.
                            </p>
                          </div>
                        </div>
                      );
                    }

                    // State C — submitted to Finance (RPStatus = Pending)
                    if (receipt?.Status === CrmStatus.PENDING && receipt?.RPStatus === CrmStatus.PENDING) {
                      return (
                        <div className="flex items-start gap-2.5 border border-border bg-card px-3 py-2.5 text-xs mt-1 rounded-md">
                          <Hourglass size={13} className="shrink-0 mt-0.5 text-foreground" />
                          <div className="space-y-0.5">
                            <p className="font-semibold text-foreground">
                              {fmt(receipt.Amount || tokenAmt)} held — awaiting Finance approval
                            </p>
                            <p className="text-foreground">
                              Receipt {receipt.ReceiptNo} · {pmode} · submitted to Finance (Account's Head / Admin).
                              This amount will count as paid once approved.
                            </p>
                          </div>
                        </div>
                      );
                    }

                    // State B — Money Receipt created, not yet submitted to Finance
                    if (receipt?.Status === CrmStatus.PENDING && !receipt?.RPStatus) {
                      return (
                        <div className="flex items-start gap-2.5 border border-border bg-card px-3 py-2.5 text-xs mt-1 rounded-md">
                          <Clock size={13} className="shrink-0 mt-0.5 text-foreground" />
                          <div className="space-y-0.5">
                            <p className="font-semibold text-foreground">
                              {fmt(receipt.Amount || tokenAmt)} on hold — Money Receipt pending Finance submission
                            </p>
                            <p className="text-foreground">
                              Receipt {receipt.ReceiptNo} · {pmode} · created but not yet sent to Finance for approval.
                            </p>
                          </div>
                        </div>
                      );
                    }

                    // State A — no receipt yet (booking still at Review / before submission)
                    if (!receipt && !moneyReceiptsError) {
                      return (
                        <div className="flex items-start gap-2.5 border border-border bg-card px-3 py-2.5 text-xs mt-1 rounded-md">
                          <Clock size={13} className="shrink-0 mt-0.5 text-foreground" />
                          <div className="space-y-0.5">
                            <p className="font-semibold text-foreground">
                              Token Received &amp; On Hold — {fmt(tokenAmt)} via {pmode}
                            </p>
                            <p className="text-foreground">
                              Payment recorded but not yet processed. A Money Receipt is auto-generated when this booking is submitted for approval
                              ("Verify &amp; Send for Approval"). Finance approves it — only then does it count as paid.
                            </p>
                          </div>
                        </div>
                      );
                    }

                    return null; // Approved — reflected in AmountPaid already
                  })()}
                  {/* Token and Booking Amount are different numbers: the token is what was paid, the
                      Booking Amount is milestone 1. Once Finance approves, the whole token goes On
                      Account and settles the Booking Amount first; the rest waits for the next milestones. */}
                  {!closed && Number(booking?.TokenValue) > 0 && bookingAmountDue > 0 && Number(booking.TokenValue) !== bookingAmountDue && (
                    <p className="text-[0.6875rem] text-muted-foreground">
                      {Number(booking.TokenValue) > bookingAmountDue
                        ? `Token ${fmt(Number(booking.TokenValue))} is more than the Booking Amount ${fmt(bookingAmountDue)}: once Finance approves, ${fmt(bookingAmountDue)} settles the Booking Amount and ${fmt(Number(booking.TokenValue) - bookingAmountDue)} stays on account for the next payments.`
                        : `Token ${fmt(Number(booking.TokenValue))} is less than the Booking Amount ${fmt(bookingAmountDue)}: ${fmt(bookingAmountDue - Number(booking.TokenValue))} will still be due on it after Finance approves the token.`}
                    </p>
                  )}
                  {bookingAmountDue <= 0 && (
                    <p className="text-[0.6875rem] text-muted-foreground">
                      {isParkingOnly && booking?.PaymentPlanId == null
                        ? "Booking Amount not set — edit it in the Parking Application (Step 5) or pick a Payment Plan."
                        : "Booking Amount not set on the payment plan — open the Payment Plan Master and set a fixed Booking Amount."}
                    </p>
                  )}
                  {!firstMilestone && bookingAmountDue > 0 && (
                    <p role="alert" className="text-[0.6875rem] text-destructive">The Booking Amount milestone is missing. Open Payment Milestones and resync the schedule before submitting a payment.</p>
                  )}
                  {bookingAmountCoveredInFull && (
                    <p className="text-[0.6875rem] text-foreground">Booking Amount covered{bookingAmountOnAccountCover > 0 ? " by on-account money" : ""}.</p>
                  )}
                  {onAccountLoading && (
                    <p className="text-[0.6875rem] text-muted-foreground">Checking the current on-account balance…</p>
                  )}
                  {onAccountError && (
                    <p role="alert" className="text-[0.6875rem] text-destructive">
                      {translateError((onAccountLoadError as Error)?.message || "Couldn't check the on-account balance.")} Refresh the balance before submitting another Booking Amount payment.
                      <button type="button" onClick={() => refetchOnAccount()} className="ml-1 font-semibold underline underline-offset-2">Try again</button>
                    </p>
                  )}
                </div>
                )}

                {/* On-account deposits — money received in excess of what's
                    currently due (CrmOnAccountPayment), auto-parked and later
                    auto-applied to future milestones as they come due. Real
                    cash received, so each one needs an invoice just like a
                    paid milestone — this card is where that gets raised.
                    Only rendered when the booking actually has any deposits,
                    so a booking with none doesn't show an empty card. */}
                {/* Each payment once: the deposit, its money receipt and its invoice on one row. */}
                {(onAccountData?.payments || []).length > 0 && (
                  <section className="rounded-xl border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.06)] overflow-hidden">
                    <div className="px-4 sm:px-5 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-foreground flex items-center gap-2"><Wallet size={15} /> On-Account Payments
                        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-[0.6875rem] font-semibold tabular-nums text-muted-foreground">{(onAccountData.payments as any[]).length}</span></h3>
                      <span className="text-sm font-semibold tabular-nums text-foreground">{fmt((onAccountData.payments as any[]).reduce((s: number, p: any) => s + Number(p.Amount || 0), 0))}</span>
                    </div>
                    <div className="overflow-x-auto thin-scroll">
                      <table className="w-full min-w-[820px] text-[0.8125rem] tabular-nums">
                        <thead>
                          <tr className="bg-muted">
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground pl-4 sm:pl-5 text-left">Receipt</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-left">Received</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">Amount</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-left">Status</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-left">Money Receipt</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground pr-4 sm:pr-5 text-left">Invoice</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(onAccountData.payments as any[]).map((p: any) => {
                            const inv = (invoices as any[]).find((i: any) => i.OnAccountPaymentId === p.Id)
                              || (p.InvoiceId ? { Id: p.InvoiceId, InvoiceNo: p.InvoiceNo, InvoiceType: "OnAccount", Amount: p.Amount, InvoiceDate: p.InvoiceDate, Status: p.InvoiceStatus, OnAccountPaymentId: p.Id } : null);
                            // The money receipt for the same payment (one Finance-approved payment: its receipt and this deposit).
                            const mr = p.SourceReceivedPaymentId != null ? (moneyReceipts as any[]).find((m: any) => m.ReceivedPaymentId === p.SourceReceivedPaymentId) : null;
                            const unapplied = Number(p.Amount || 0) - Number(p.AppliedAmount || 0);
                            return (
                              <tr key={p.Id} className="border-t border-border/60 align-top">
                                <td className="pl-4 sm:pl-5 pr-3 py-2.5 font-medium text-foreground whitespace-nowrap">{p.ReceiptNo}</td>
                                <td className="px-3 py-2.5 whitespace-nowrap">
                                  <div className="text-foreground">{p.ReceivedDate ? new Date(p.ReceivedDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—"}</div>
                                  <div className="text-xs text-muted-foreground">{p.PaymentMode || "—"}</div>
                                </td>
                                <td className="px-3 py-2.5 text-right font-semibold text-foreground whitespace-nowrap">{fmt(p.Amount)}</td>
                                <td className="px-3 py-2.5">
                                  <GridStatusPill status={p.Status || "Unapplied"} />
                                  {unapplied > 0 && <div className="mt-1 text-xs text-foreground">{fmt(unapplied)} unapplied</div>}
                                </td>
                                <td className="px-3 py-2.5">
                                  {mr ? (
                                    <>
                                      <div className="font-medium text-foreground">{mr.ReceiptNo}</div>
                                      {(mr.ChequeNo || mr.TransactionRef) && <div className="text-xs text-muted-foreground">{mr.PaymentMode === "Cheque" ? "Cheque No" : "Ref / UTR"} {mr.ChequeNo || mr.TransactionRef}</div>}
                                      <div className="mt-1 flex gap-3">
                                        <button data-row-view onClick={() => setPreviewReceipt(mr)} className="inline-flex items-center gap-1 text-xs text-foreground hover:underline"><Eye size={11} /> View</button>
                                        <button onClick={() => downloadPdf(`/api/crm/money-receipts/${mr.Id}/pdf`, `${mr.ReceiptNo}.pdf`)} className="inline-flex items-center gap-1 text-xs text-foreground hover:underline"><Download size={11} /> Download</button>
                                      </div>
                                    </>
                                  ) : <span className="text-muted-foreground">—</span>}
                                </td>
                                <td className="px-3 pr-4 sm:pr-5 py-2.5">
                                  {inv ? (
                                    <>
                                      <div className="flex items-center gap-1 font-medium text-foreground"><Check size={13} /> Invoiced</div>
                                      <div className="mt-1 flex gap-3">
                                        <button onClick={() => setPreviewInvoice(inv)} className="inline-flex items-center gap-1 text-xs text-foreground hover:underline"><Eye size={11} /> View</button>
                                        <button onClick={() => downloadPdf(`${API}/${bookingId}/invoices/${inv.Id}/pdf`, `${inv.InvoiceNo}.pdf`)} className="inline-flex items-center gap-1 text-xs text-foreground hover:underline"><Download size={11} /> Download</button>
                                      </div>
                                    </>
                                  ) : invoicesError ? (
                                    <span role="status" className="text-xs text-muted-foreground">Invoice status unavailable</span>
                                  ) : p.Status === "Applied" || p.Status === "PartiallyApplied" ? (
                                    <span className="text-xs text-muted-foreground">Applied to milestone (invoiced there)</span>
                                  ) : (
                                    <div className="space-y-1">
                                      <span className="inline-flex items-center text-xs font-medium px-2 py-0.5 border text-foreground bg-card border-foreground/30 rounded-md">Invoice Generation Pending</span>
                                      {canEdit && <a href={`/crm/invoices?bookingId=${bookingId}`} className="block text-xs font-medium text-primary hover:underline">Generate from Invoices page</a>}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}

                {/* Legacy fallback ONLY — Money Receipt (create -> approve) is
                    the real path for the Booking Amount now, auto-created
                    the moment the booking is actually submitted for approval
                    (Confirm & Book), not merely once the checklist is
                    complete — see PUT /:id/ready-for-approval. This must
                    never show before that submission (the server-side gate
                    would reject it anyway), or a booking still sitting at
                    Review could get a payment submitted with no
                    CrmMoneyReceipt attached, and the auto-create trigger
                    would then create a second, duplicate receipt for the
                    same money once it's actually submitted. It only exists
                    for bookings that had already moved past Review before
                    this feature shipped, so the auto-create trigger never
                    fired for them. */}
                {canEdit && !!firstMilestone && booking.Status !== CrmStatus.APPROVED && !onAccountLoading && !onAccountError
                  && !bookingAmountCoveredInFull && bookingAmountDue > 0
                  && !(Number(firstMilestone?.PendingVerificationAmount) > 0)
                  && currentStage !== "Review" && !moneyReceiptsError && moneyReceipts.length === 0 && (
                  <div className="border border-border p-4 space-y-2 rounded-lg">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5"><IndianRupee size={15} className="text-foreground" /> Submit Payment for Approval</h3>
                    <p className="text-[0.6875rem] text-muted-foreground">Creates the Money Receipt for this booking — it goes Pending until Finance/Account's Head approves it.</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input type="number" placeholder={`Amount — Balance Due ${fmt(bookingAmountBalance)}`} value={payForm.Amount}
                        onChange={(e) => setPayForm((f) => ({ ...f, Amount: e.target.value }))}
                        className="text-sm border border-border px-2.5 py-2 bg-background rounded-md" />
                      <select value={payForm.PaymentMode} onChange={(e) => setPayForm((f) => ({ ...f, PaymentMode: e.target.value }))}
                        className="text-sm border border-border px-2.5 py-2 bg-background rounded-md">
                        {["Cash", "Cheque", "NEFT", "RTGS", "UPI", "Card"].map((m) => <option key={m}>{m}</option>)}
                      </select>
                      <DateInput value={payForm.ReceivedDate} onChange={(e) => setPayForm((f) => ({ ...f, ReceivedDate: e.target.value }))}
                        className="text-sm border border-border px-2.5 py-2 bg-background rounded-md" />
                      {payForm.PaymentMode === "Cheque" ? (
                        <input placeholder="Cheque No" value={payForm.TransactionRef} onChange={(e) => setPayForm((f) => ({ ...f, TransactionRef: e.target.value }))}
                          className="text-sm border border-border px-2.5 py-2 bg-background rounded-md" />
                      ) : payForm.PaymentMode !== "Cash" ? (
                        <input placeholder="Transaction Ref / UTR" value={payForm.TransactionRef} onChange={(e) => setPayForm((f) => ({ ...f, TransactionRef: e.target.value }))}
                          className="text-sm border border-border px-2.5 py-2 bg-background rounded-md" />
                      ) : null}
                      {payForm.PaymentMode === "Cheque" && (
                        <DateInput value={payForm.ChequeDate} onChange={(e) => setPayForm((f) => ({ ...f, ChequeDate: e.target.value }))}
                          className="text-sm border border-border px-2.5 py-2 bg-background rounded-md" />
                      )}
                    </div>
                    <p className="text-[0.6875rem] text-muted-foreground">Deposit bank: assigned by Accounts on the Received Payment before approval.</p>
                    <button onClick={handleRecordPayment} disabled={paySaving}
                      className={`${KEY_INK} h-8 px-3`}>
                      {paySaving ? "Submitting…" : `Submit for Approval`}
                    </button>
                  </div>
                )}


                {renderTabChecklist("Payment & Invoice")}
              </div>
            )}

            {tab === "Parking & Extra Charges" && (
              <div className="space-y-4 pt-2">
                {/* Pending amendments banner */}
                {pendingAmendmentsError && <p role="alert" className="text-xs text-destructive">{translateError((pendingAmendmentsLoadError as Error)?.message || "Couldn't load pending amendments.")} <button type="button" onClick={() => refetchPendingAmendments()} className="font-semibold underline underline-offset-2">Try again</button></p>}
                {(pendingAmendments as any[]).length > 0 && (
                  <div className="border border-border bg-card p-3 space-y-2 rounded-lg">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5"><ShieldAlert size={14} /> Pending Amendments ({pendingAmendments.length})</h3>
                      <button type="button" onClick={() => { onClose(); navigate("/crm/booking-amendments"); }} className="text-[0.6875rem] font-medium text-primary underline underline-offset-2 hover:text-primary/80">
                        {isAmendmentApprover ? "Review in Amendments →" : "View Amendments →"}
                      </button>
                    </div>
                    {(pendingAmendments as any[]).map((a: any) => (
                      <div key={a.Id} className="text-xs bg-card p-2 border border-border rounded-md">
                        <span className="font-medium">{a.ChangeType === "ParkingAllotment" ? "Parking" : a.ChangeType === "ExtraCharge" ? "Extra Charge" : a.ChangeType === "CoApplicant" ? "Co-Applicant" : a.ChangeType}</span>
                        {" — "}{a.Action}
                        <span className="text-muted-foreground"> by {a.RequestedByName || "—"}</span>
                        {a.RequestedAt && <span className="text-muted-foreground"> · {fmtIstDateTime(a.RequestedAt, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>}
                        {a.Reason && <div className="text-muted-foreground mt-0.5 italic">"{a.Reason}"</div>}
                      </div>
                    ))}
                  </div>
                )}

                {/* Parking — a table like the price breakdown: one row per allotment, its add form in the card. */}
                {!isPlotSale && (
                <section className="rounded-xl border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.06)] overflow-hidden">
                  <div className="px-4 sm:px-5 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2"><Car size={15} /> Parking Allotments <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-[0.6875rem] font-semibold tabular-nums text-muted-foreground">{(parking as any[]).length}</span></h3>
                    <div className="flex items-center gap-3">
                      {(parking as any[]).length > 0 && (
                        <span className="text-sm font-semibold tabular-nums text-foreground">{fmt((parking as any[]).reduce((s: number, p: any) => s + Number(p.TotalAmount || 0), 0))}</span>
                      )}
                      {canChangeCharges && !parkingLoading && !parkingError && !addingParking && (
                        <button onClick={() => setAddingParking(true)} className={`${KEY_LINE} h-8 px-3 text-xs`}>+ Add Parking</button>
                      )}
                    </div>
                  </div>
                  {parkingError && <p role="alert" className="px-4 sm:px-5 pt-3 text-xs text-destructive">{translateError((parkingLoadError as Error)?.message || "Couldn't load parking allotments.")} <button type="button" onClick={() => refetchParking()} className="font-semibold underline underline-offset-2">Try again</button></p>}
                  {addingParking && <div className="px-4 sm:px-5 pt-3">
                  {addingParking && (
                    <div className="border border-border p-3 space-y-2 bg-muted/20 rounded-lg">
                      <div className="text-xs font-medium text-foreground mb-1">Add Parking Allotment</div>
                      {availableParkingError ? (
                        <p role="alert" className="text-xs text-destructive">{translateError((availableParkingLoadError as Error)?.message || "Couldn't load available parking.")} <button type="button" onClick={() => refetchAvailableParking()} className="font-semibold underline underline-offset-2">Try again</button></p>
                      ) : availableParkingLoading ? (
                        <p className="text-xs text-muted-foreground">Loading available parking…</p>
                      ) : (availableParking.rates as any[])?.length === 0 ? (
                        <p className="text-xs text-muted-foreground mb-3">No parking configured for this project.</p>
                      ) : (
                        <>
                          <select value={addParkingForm.ParkingType}
                            onChange={(e) => {
                              const rate = (availableParking.rates as any[]).find((r: any) => r.ParkingType === e.target.value);
                              setAddParkingForm((f) => ({
                                ...f, ParkingType: e.target.value,
                                ParkingMasterId: rate?.ParkingMasterId != null ? String(rate.ParkingMasterId) : "",
                                ParkingSlotId: "", RateOverride: "",
                              }));
                            }}
                            className="w-full text-xs border border-border px-2 py-1.5 bg-background rounded-md">
                            <option value="">— Select parking type —</option>
                            {(availableParking.rates as any[]).map((r: any) => (
                              <option key={r.ParkingType} value={r.ParkingType} disabled={r.SoldOutProjectWide}>
                                {r.ParkingType} — {r.NeedsRate ? "price required" : `${fmt(r.Charge)} + ${r.GstRate}% GST`}
                                {r.SoldOutProjectWide ? " (sold out)" : r.FreeCountProjectWide > 0 ? ` (${r.FreeCountProjectWide} free)` : ""}
                              </option>
                            ))}
                          </select>
                          {addParkingForm.ParkingType && (() => {
                            const rate = (availableParking.rates as any[]).find((r: any) => r.ParkingType === addParkingForm.ParkingType);
                            return rate?.AvailableSlots?.length > 0 ? (
                              <select value={addParkingForm.ParkingSlotId}
                                onChange={(e) => setAddParkingForm((f) => ({ ...f, ParkingSlotId: e.target.value }))}
                                className="w-full text-xs border border-border px-2 py-1.5 bg-background rounded-md">
                                <option value="">— Any available slot —</option>
                                {rate.AvailableSlots.map((s: any) => (
                                  <option key={s.Id} value={String(s.Id)}>{s.SlotNo}</option>
                                ))}
                              </select>
                            ) : null;
                          })()}
                          {addParkingForm.ParkingType && (() => {
                            const rate = (availableParking.rates as any[]).find((r: any) => r.ParkingType === addParkingForm.ParkingType);
                            const isUnrated = rate?.NeedsRate;
                            const effectiveRate = addParkingForm.RateOverride ? Number(addParkingForm.RateOverride) : (rate?.Charge != null ? Number(rate.Charge) : 0);
                            const gst = rate ? Math.round(effectiveRate * Number(rate.GstRate) / 100 * 100) / 100 : 0;
                            return (
                              <>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                  <div>
                                    <label className="text-xs font-medium text-foreground block mb-1">
                                      Rate (₹){isUnrated && <span className="text-destructive ml-0.5">*</span>}
                                    </label>
                                    <input type="number" min={0} value={addParkingForm.RateOverride}
                                      onChange={(e) => setAddParkingForm((f) => ({ ...f, RateOverride: e.target.value }))}
                                      placeholder={isUnrated ? "Enter price…" : (rate ? String(rate.Charge) : undefined)}
                                      autoFocus={isUnrated}
                                      className="w-full text-xs border border-border px-2.5 py-1.5 bg-background focus:outline-none focus:ring-1 focus:ring-primary rounded-md" />
                                    {!isUnrated && rate && <p className="text-[0.625rem] text-muted-foreground mt-0.5">Master: {fmt(rate.Charge)}</p>}
                                    {isUnrated && <p className="text-[0.625rem] text-muted-foreground mt-0.5">No master rate — enter agreed price.</p>}
                                  </div>
                                  <div>
                                    <label className="text-xs font-medium text-foreground block mb-1">Qty</label>
                                    <input type="number" min="1" value={addParkingForm.Quantity}
                                      onChange={(e) => setAddParkingForm((f) => ({ ...f, Quantity: e.target.value }))}
                                      className="w-full text-xs border border-border px-2.5 py-1.5 bg-background focus:outline-none focus:ring-1 focus:ring-primary rounded-md" />
                                  </div>
                                </div>
                                {effectiveRate > 0 && Number(addParkingForm.Quantity) > 0 && (
                                  <div className="bg-background border border-border px-3 py-2 text-xs space-y-0.5 rounded-lg">
                                    <div className="flex justify-between text-muted-foreground">
                                      <span>Base ({addParkingForm.Quantity} × {fmt(effectiveRate)})</span>
                                      <span>{fmt(effectiveRate * Number(addParkingForm.Quantity))}</span>
                                    </div>
                                    {!isUnrated && gst > 0 && (
                                      <div className="flex justify-between text-muted-foreground">
                                        <span>GST ({rate?.GstRate}%)</span>
                                        <span>{fmt(gst * Number(addParkingForm.Quantity))}</span>
                                      </div>
                                    )}
                                    <div className="flex justify-between font-semibold border-t border-border pt-1 mt-1">
                                      <span>Total payable</span>
                                      <span>{fmt((effectiveRate + gst) * Number(addParkingForm.Quantity))}</span>
                                    </div>
                                  </div>
                                )}
                              </>
                            );
                          })()}
                          {legalWorkStarted && (
                            <input placeholder="Reason for amendment (required)" value={addParkingForm.Reason}
                              onChange={(e) => setAddParkingForm((f) => ({ ...f, Reason: e.target.value }))}
                              className="w-full text-xs border border-border px-2 py-1.5 bg-background rounded-md" />
                          )}
                        </>
                      )}
                      <div className="flex gap-1.5">
                        {(availableParking.rates as any[])?.length > 0 && (
                          <button onClick={handleAddParkingFromDetail} disabled={chargesSaving}
                            className={`${KEY_INK} h-8 px-3`}>
                            Save
                          </button>
                        )}
                        <button onClick={() => { setAddingParking(false); setAddParkingForm({ ParkingType: "", ParkingMasterId: "", ParkingSlotId: "", Quantity: "1", Reason: "", RateOverride: "" }); }}
                          className="px-2.5 py-1 text-xs border border-border text-muted-foreground hover:bg-muted rounded-md">
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                  </div>}
                  {parkingLoading && (parking as any[]).length === 0 ? (
                    <p className="px-4 sm:px-5 py-6 text-center text-xs text-muted-foreground">Loading parking allotments…</p>
                  ) : (parking as any[]).length === 0 && !parkingError ? (
                    <p className="px-4 sm:px-5 py-6 text-center text-xs text-muted-foreground">No parking allotments linked to this booking.</p>
                  ) : (parking as any[]).length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[640px] text-[0.8125rem] tabular-nums">
                        <thead className="bg-muted/50">
                          <tr>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground pl-4 sm:pl-5 text-left">Slot</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">Qty</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">Rate</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">GST</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">Total</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-left">Receipt</th>
                            {hasParkingRowActions && <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground pr-4 sm:pr-5"><span className="sr-only">Actions</span></th>}
                          </tr>
                        </thead>
                        <tbody>
                          {(parking as any[]).map((p: any) => (
                            <React.Fragment key={p.Id}>
                              <tr className="border-t border-border/60 align-middle">
                                <td className="px-3 pl-4 sm:pl-5 py-2.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-medium text-foreground">{p.SlotNo || p.ParkingSlotNo || `Slot #${p.ParkingSlotId ?? "—"}`}</span>
                                    {p.CurrentParkingType && <span className="text-[0.625rem] px-1.5 py-0.5 border font-medium text-muted-foreground bg-muted/40 rounded-full">{p.CurrentParkingType}</span>}
                                    {/* Unit-linked parking has no payment status of its own: its value is in the booking's milestones. */}
                                    <span className="text-[0.625rem] px-1.5 py-0.5 border font-medium text-foreground bg-card border-foreground/30 rounded-full"
                                      title="Parking cost is included in this booking's grand total and collected via the booking's payment milestones">With Booking</span>
                                  </div>
                                </td>
                                <td className="px-3 py-2.5 text-right">{p.Quantity}</td>
                                <td className="px-3 py-2.5 text-right">{fmt(p.RateSnapshot)}</td>
                                <td className="px-3 py-2.5 text-right text-muted-foreground">{p.GstRateSnapshot != null ? <>{fmt(p.GstAmount)} <span className="text-[0.6875rem]">({p.GstRateSnapshot}%)</span></> : "—"}</td>
                                <td className="px-3 py-2.5 text-right font-semibold text-foreground">{fmt(p.TotalAmount)}</td>
                                <td className="px-3 py-2.5 text-muted-foreground">{p.ReceiptNo || (p.BookingId ? "Via booking" : "—")}</td>
                                {hasParkingRowActions && <td className="px-3 pr-4 sm:pr-5 py-2.5">
                                  {editingParkingId !== p.Id ? (() => {
                                    const rowPaid = p.PaymentStatus === CrmStatus.PAID || (isParkingOnly && isBookingFullyPaid);
                                    const isLastParkingOnlySlot = isParkingOnly && (parking as any[]).length <= 1;
                                    return (
                                      <div className="flex justify-end gap-1">
                                        {!rowPaid && (
                                          <button onClick={() => startEditParking(p)} className="px-2 py-1 text-xs border border-border text-muted-foreground hover:bg-muted rounded-md">Edit</button>
                                        )}
                                        {!rowPaid && (
                                          <button
                                            onClick={() => handleRemoveParking(p.Id)}
                                            disabled={isLastParkingOnlySlot}
                                            title={isLastParkingOnlySlot ? "A parking-only booking must keep at least one slot" : "Release parking slot"}
                                            className="px-2 py-1 text-xs text-destructive border border-destructive/40 hover:bg-destructive/5 rounded-md disabled:opacity-40 disabled:cursor-not-allowed"
                                          >
                                            Release
                                          </button>
                                        )}
                                      </div>
                                    );
                                  })() : null}
                                </td>}
                              </tr>
                              {editingParkingId === p.Id && (
                                <tr className="bg-muted/20"><td colSpan={hasParkingRowActions ? 7 : 6} className="px-4 sm:px-5 py-3">
                            <div className="border border-border bg-card/40 p-3 space-y-3 mt-1 rounded-lg">
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                  <label className="text-xs font-medium text-foreground block mb-1">Rate (₹)</label>
                                  <input
                                    type="number" min={0}
                                    value={parkingForm.RateOverride}
                                    onChange={(e) => setParkingForm((f) => ({ ...f, RateOverride: e.target.value }))}
                                    placeholder={String(p.RateSnapshot ?? "")}
                                    className="w-full text-sm border border-border px-2.5 py-1.5 bg-background focus:outline-none focus:ring-1 focus:border-foreground rounded-md"
                                  />
                                  <p className="text-[0.625rem] text-muted-foreground mt-0.5">Master rate: {fmt(p.RateSnapshot)}</p>
                                </div>
                                <div>
                                  <label className="text-xs font-medium text-foreground block mb-1">Qty</label>
                                  <input
                                    type="number" min="1"
                                    value={parkingForm.Quantity}
                                    onChange={(e) => setParkingForm((f) => ({ ...f, Quantity: e.target.value }))}
                                    className="w-full text-sm border border-border px-2.5 py-1.5 bg-background focus:outline-none focus:ring-1 focus:border-foreground rounded-md"
                                  />
                                </div>
                              </div>
                              {/* Live total preview */}
                              {parkingForm.RateOverride && Number(parkingForm.Quantity) > 0 && (
                                (() => {
                                  const rate = parkingForm.RateOverride ? Number(parkingForm.RateOverride) : Number(p.RateSnapshot);
                                  const gstRate = p.GstRateSnapshot != null ? Number(p.GstRateSnapshot) : (booking.UnitParkingGstRate != null ? Number(booking.UnitParkingGstRate) : 0);
                                  const base = rate * Number(parkingForm.Quantity);
                                  const gst = Math.round(base * gstRate / 100 * 100) / 100;
                                  return (
                                    <div className="bg-background border border-border px-3 py-2 text-xs space-y-0.5 rounded-lg">
                                      <div className="flex justify-between text-muted-foreground">
                                        <span>Base ({parkingForm.Quantity} × {fmt(rate)})</span>
                                        <span>{fmt(base)}</span>
                                      </div>
                                      <div className="flex justify-between text-muted-foreground">
                                        <span>GST ({gstRate}%)</span>
                                        <span>{fmt(gst)}</span>
                                      </div>
                                      <div className="flex justify-between font-semibold border-t border-border pt-1 mt-1">
                                        <span>Total</span>
                                        <span className="text-foreground">{fmt(base + gst)}</span>
                                      </div>
                                    </div>
                                  );
                                })()
                              )}
                              {legalWorkStarted && (
                                <input
                                  placeholder="Reason for amendment (required)"
                                  value={parkingReason}
                                  onChange={(e) => setParkingReason(e.target.value)}
                                  className="w-full text-xs border border-border px-2 py-1.5 bg-background focus:outline-none focus:ring-1 focus:ring-primary rounded-md"
                                />
                              )}
                              <div className="flex gap-2">
                                <button onClick={handleAddParking} disabled={chargesSaving}
                                  className={`${KEY_INK} h-8 px-3`}>
                                  Save changes
                                </button>
                                <button onClick={cancelEditParking}
                                  className="px-3 py-1.5 text-xs border border-border text-muted-foreground hover:bg-muted transition-colors rounded-md">
                                  Cancel
                                </button>
                              </div>
                            </div>
                                </td></tr>
                              )}
                            </React.Fragment>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                </section>
                )}

                {/* Extra Charges — the same table; adding one is the card's last row. */}
                <section className="rounded-xl border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.06)] overflow-hidden">
                  <div className="px-4 sm:px-5 py-3 border-b border-border flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-2"><Wallet size={15} /> Extra Charges <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-[0.6875rem] font-semibold tabular-nums text-muted-foreground">{(extras as any[]).length}</span></h3>
                    {(extras as any[]).length > 0 && (
                      <span className="text-sm font-semibold tabular-nums text-foreground">{fmt((extras as any[]).reduce((s: number, c: any) => s + Number(c.TotalAmount || 0), 0))}</span>
                    )}
                  </div>
                  {extrasError && <p role="alert" className="px-4 sm:px-5 pt-3 text-xs text-destructive">{translateError((extrasLoadError as Error)?.message || "Couldn't load extra charges.")} <button type="button" onClick={() => refetchExtras()} className="font-semibold underline underline-offset-2">Try again</button></p>}
                  {extrasLoading && (extras as any[]).length === 0 ? (
                    <p className="px-4 sm:px-5 py-6 text-center text-xs text-muted-foreground">Loading extra charges…</p>
                  ) : (extras as any[]).length === 0 && !extrasError ? (
                    <p className="px-4 sm:px-5 py-6 text-center text-xs text-muted-foreground">No extra charges added yet.</p>
                  ) : (extras as any[]).length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[560px] text-[0.8125rem] tabular-nums">
                        <thead className="bg-muted/50">
                          <tr>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground pl-4 sm:pl-5 text-left">Item</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">Base</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">GST</th>
                            <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground text-right">Total</th>
                            {canChangeCharges && <th className="px-3 py-2 text-[0.6875rem] font-medium uppercase tracking-[0.06em] text-muted-foreground pr-4 sm:pr-5"><span className="sr-only">Actions</span></th>}
                          </tr>
                        </thead>
                        <tbody>
                          {(extras as any[]).map((c: any) => (
                            <tr key={c.Id} className="border-t border-border/60 align-middle">
                              <td className="px-3 pl-4 sm:pl-5 py-2.5 font-medium text-foreground">{c.Description}</td>
                              <td className="px-3 py-2.5 text-right">{fmt(c.Amount)}</td>
                              <td className="px-3 py-2.5 text-right text-muted-foreground">{fmt(Number(c.TotalAmount || 0) - Number(c.Amount || 0))} <span className="text-[0.6875rem]">({c.GstRate}%)</span></td>
                              <td className="px-3 py-2.5 text-right font-semibold text-foreground">{fmt(c.TotalAmount)}</td>
                              {canChangeCharges && <td className="px-3 pr-4 sm:pr-5 py-2.5">
                                <div className="flex justify-end items-center gap-1">
                                  {editingExtraId === c.Id ? (
                                    <>
                                  <input placeholder="Description" value={extraForm.Description}
                                    onChange={(e) => setExtraForm((f) => ({ ...f, Description: e.target.value }))}
                                    className="w-28 text-xs border border-border px-1.5 py-1 bg-background rounded-md" />
                                  <input type="number" placeholder="Amount" value={extraForm.Amount}
                                    onChange={(e) => setExtraForm((f) => ({ ...f, Amount: e.target.value }))}
                                    className="w-20 text-xs border border-border px-1.5 py-1 bg-background rounded-md" />
                                  {legalWorkStarted && (
                                    <input placeholder="Reason (required)" value={extraReason}
                                      onChange={(e) => setExtraReason(e.target.value)}
                                      className="w-36 text-xs border border-border px-1.5 py-1 bg-background rounded-md" />
                                  )}
                                  <button onClick={handleAddExtra} disabled={chargesSaving}
                                    className={`${KEY_INK} h-8 px-3`}>
                                    Save
                                  </button>
                                  <button onClick={cancelEditExtra}
                                    className="px-2 py-1 text-xs border border-border text-muted-foreground hover:bg-muted rounded-md">
                                    Cancel
                                  </button>
                                    </>
                                  ) : canChangeCharges ? (
                                    <>
                                      <button onClick={() => startEditExtra(c)} className="px-2 py-1 text-xs border border-border text-muted-foreground hover:bg-muted rounded-md">Edit</button>
                                      <button onClick={() => handleRemoveExtra(c.Id)} className="px-2 py-1 text-xs text-destructive border border-destructive/40 hover:bg-destructive/5 rounded-md">Remove</button>
                                    </>
                                  ) : null}
                                </div>
                              </td>}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                  {canChangeCharges && !editingExtraId && !extrasLoading && !extrasError && (
                    <div className="px-4 sm:px-5 py-3 border-t border-border bg-muted/30 space-y-2">
                      {legalWorkStarted && (
                        <input placeholder="Reason for amendment (required)" value={extraReason}
                          onChange={(e) => setExtraReason(e.target.value)}
                          className="w-full text-sm border border-border px-2.5 py-2 bg-background rounded-md" />
                      )}
                      <div className="flex items-center gap-2">
                        {chargeTypesError && <p role="alert" className="text-[0.6875rem] text-destructive">Couldn’t load charge types. <button type="button" onClick={() => refetchChargeTypes()} className="font-semibold underline underline-offset-2">Retry</button></p>}
                      </div>
                      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)_8rem_auto] gap-2 items-center">
                        <select value={extraForm.ExtraChargeMasterId} onChange={(e) => {
                          const selected = (chargeTypes as any[]).find((ct: any) => String(ct.Id) === e.target.value);
                          setExtraForm((f) => ({
                            ...f,
                            ExtraChargeMasterId: e.target.value,
                            Description: selected?.Name || f.Description,
                            Amount: selected?.DefaultAmount ? String(selected.DefaultAmount) : f.Amount,
                          }));
                        }}
                          className="w-full text-sm border border-border px-2.5 py-2 bg-background rounded-md">
                          <option value="">— Select charge type —</option>
                          {(chargeTypes as any[]).map((ct: any) => (
                            <option key={ct.Id} value={String(ct.Id)}>{ct.Name} {ct.DefaultAmount ? `(${fmt(ct.DefaultAmount)})` : ""}</option>
                          ))}
                        </select>
                        <input placeholder="Description" value={extraForm.Description}
                          onChange={(e) => setExtraForm((f) => ({ ...f, Description: e.target.value }))}
                          className="flex-1 text-sm border border-border px-2.5 py-2 bg-background rounded-md" />
                        <input type="number" placeholder="Amount" value={extraForm.Amount}
                          onChange={(e) => setExtraForm((f) => ({ ...f, Amount: e.target.value }))}
                          className="w-full text-sm border border-border px-2.5 py-2 bg-background rounded-md" />
                        <button onClick={handleAddExtra} disabled={chargesSaving}
                          className={`${KEY_INK} h-9 px-4`}>
                          {chargesSaving ? "Adding…" : "Add"}
                        </button>
                      </div>
                      {/* GST preview at the rate the server gives this booking. */}
                      {extraForm.Amount && Number(extraForm.Amount) > 0 && (
                        <ExtraWorkGstPreview amount={Number(extraForm.Amount)} bookingId={bookingId} />
                      )}
                    </div>
                  )}
                </section>
                {renderTabChecklist("Parking & Extra Charges")}
              </div>
            )}

            {tab === "Bank Details" && (
              <div className="space-y-4 pt-2">
                {!bankLoaded ? (
                  <div className="py-8 text-center text-xs text-muted-foreground">Loading bank details…</div>
                ) : bankLoadError ? (
                  <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-5 text-center text-xs text-destructive">
                    <p>{bankLoadError}</p>
                    <button type="button" onClick={() => setBankReloadToken((n) => n + 1)} className="mt-2 font-semibold underline underline-offset-2">Try again</button>
                  </div>
                ) : (
                  <>
                    {(booking.Status === CrmStatus.APPROVED || bankLocked) ? (
                      <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3">
                        {[
                          ["BankName", "Bank Name"], ["BranchName", "Branch Name"], ["AccountNo", "Account Number"], ["IfscCode", "IFSC Code"],
                          ["AccountHolderName", "Account Holder Name"], ["PanNo", "PAN (Permanent Account Number)"], ["AadhaarNo", "Aadhaar Number"],
                          ["Occupation", "Occupation"], ["AnnualIncome", "Annual Income"],
                        ].map(([k, label]) => <ReadField key={k} label={label} value={(bank as any)[k]} />)}
                      </dl>
                    ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {[
                        { key: "BankName", label: "Bank Name", type: "text" },
                        { key: "BranchName", label: "Branch Name", type: "text" },
                        { key: "AccountNo", label: "Account Number", type: "text" },
                        { key: "IfscCode", label: "IFSC Code", type: "text" },
                        { key: "AccountHolderName", label: "Account Holder Name", type: "text" },
                        { key: "PanNo", label: "PAN (Permanent Account Number)", type: "text" },
                        { key: "AadhaarNo", label: "Aadhaar Number", type: "text" },
                        { key: "Occupation", label: "Occupation", type: "text" },
                        { key: "AnnualIncome", label: "Annual Income", type: "number" },
                      ].map((f) => (
                        <div key={f.key}>
                          <label className="text-xs font-medium text-muted-foreground block mb-1">{f.label}</label>
                          <AutoInput type={f.type} value={(bank as any)[f.key] || ""}
                            disabled={booking.Status === CrmStatus.APPROVED || bankLocked}
                            onChange={(e) => setBank((b) => ({ ...b, [f.key]: e.target.value }))}
                            className="w-full text-sm border border-border px-2.5 py-2 bg-background disabled:opacity-60 disabled:cursor-not-allowed rounded-md" />
                        </div>
                      ))}
                    </div>
                    )}
                    {booking.Status === CrmStatus.APPROVED && (
                      <p className="text-xs text-muted-foreground">Locked — this Booking is Approved. Bank/KYC details can no longer be edited here.</p>
                    )}
                    {booking.Status !== CrmStatus.APPROVED && (
                      <div className="flex items-center justify-between gap-2 border border-border px-3 py-2 rounded-md">
                        <div>
                          <p className="text-sm font-medium">Bank/KYC Details</p>
                          {bankLocked && bankVerifiedAt && (
                            <p className="text-[0.6875rem] text-muted-foreground mt-0.5">
                              Verified by {bankVerifiedByName || "—"} on {new Date(bankVerifiedAt).toLocaleString()}
                            </p>
                          )}
                        </div>
                        {bankLocked ? (
                          <div className="flex items-center gap-2">
                            <span className="flex items-center gap-1 text-xs font-medium text-foreground">
                              <Check size={13} /> {bankVerifiedAt ? "Verified" : "Saved"}
                            </span>
                            {canEdit && (
                              <button onClick={() => setBankLocked(false)}
                                className="px-2 py-0.5 text-xs text-foreground border border-border bg-card font-medium hover:bg-primary/10 rounded-md">
                                Edit
                              </button>
                            )}
                          </div>
                        ) : canEdit ? (
                          <button onClick={handleSaveBank} disabled={bankSaving}
                            className="px-2.5 py-1 text-xs border border-border font-medium hover:bg-muted disabled:opacity-40 rounded-md">
                            {bankSaving ? "Saving…" : "Verify & Save Bank/KYC Details"}
                          </button>
                        ) : (
                          <span className="text-xs text-muted-foreground">Not saved</span>
                        )}
                      </div>
                    )}
                  </>
                )}

                {renderTabChecklist("Bank Details")}
              </div>
            )}

            {tab === "Civilier Home" && (
              <div className="space-y-4 pt-2">
                {portalFetching ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground py-8 justify-center">
                    <RefreshCw size={15} className="animate-spin" />
                    Checking portal status…
                  </div>
                ) : portalStatusError ? (
                  <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/5 px-4 py-6 text-center text-xs text-destructive">
                    <p>{translateError((portalStatusLoadError as Error)?.message || "Couldn't check Civilier Home access.")}</p>
                    <button type="button" onClick={() => refetchPortal()} className="mt-2 font-semibold underline underline-offset-2">Try again</button>
                  </div>
                ) : portalStatus?.hasPortal ? (
                  <div className="border border-border bg-card overflow-hidden rounded-md">
                    {/* Header stripe */}
                    <div className={`px-5 py-4 flex items-center justify-between gap-4 border-b border-border ${portalStatus.isActive ? "bg-foreground/5" : "bg-destructive/5"}`}>
                      <div className="flex items-center gap-3">
                        <div className={`h-10 w-10 flex items-center justify-center shrink-0 ${portalStatus.isActive ? "bg-card" : "bg-destructive/5"}`}>
                          <ShieldCheck size={20} className={portalStatus.isActive ? "text-foreground" : "text-destructive"} />
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-foreground">Civilier Home</p>
                          <p className={`text-sm font-bold mt-0.5 ${portalStatus.isActive ? "text-foreground" : "text-destructive"}`}>
                            {portalStatus.isActive ? "Access Active" : "Access Deactivated"}
                          </p>
                        </div>
                      </div>
                      <button
                        onClick={() => handleTogglePortalAccess(portalStatus.isActive)}
                        disabled={togglingPortal}
                        className={`shrink-0 px-4 py-1.5 text-xs font-semibold border transition-colors disabled:opacity-50 rounded-md ${
                          portalStatus.isActive
                            ? "border-destructive/40 text-destructive hover:bg-destructive/10"
                            : "border-foreground/30 text-foreground hover:bg-primary/10"
                        }`}
                      >
                        {togglingPortal ? "Updating…" : portalStatus.isActive ? "Deactivate Access" : "Reactivate Access"}
                      </button>
                    </div>

                    {/* Detail rows */}
                    <dl className="grid grid-cols-2 md:grid-cols-3 gap-x-6 gap-y-3 px-5 py-4">
                      <ReadField label="Login Mobile" value={portalStatus.loginMobile || "No 10-digit mobile on file"} />
                      {portalStatus.email && <ReadField label="Email" value={portalStatus.email} />}
                      <ReadField label="Password Status" value={portalStatus.mustChangePassword ? "First password" : "Own password"} />
                      <ReadField label="Last Signed In" value={portalStatus.lastLoginAt ? new Date(portalStatus.lastLoginAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "Never"} />
                      {portalStatus.customerName && <ReadField label="Account Holder" value={portalStatus.customerName} />}
                      {portalStatus.portalCreatedAt && <ReadField label="Provisioned" value={new Date(portalStatus.portalCreatedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} />}
                    </dl>

                    {/* The first password, and a reset back to it */}
                    <div className="px-5 py-3 bg-muted/30 border-t border-border flex items-start gap-2.5 text-xs text-muted-foreground">
                      <Hourglass size={13} className="shrink-0 mt-0.5 text-foreground" />
                      <p className="flex-1">
                        {portalStatus.firstPassword ? (
                          <>Signs in with <span className="font-heading tabular-nums font-medium text-foreground">{portalStatus.loginMobile}</span> and
                            password <span className="font-heading tabular-nums font-medium text-foreground">{portalStatus.firstPassword}</span> ({portalStatus.passwordRule}).</>
                        ) : (
                          <>Signs in with <span className="font-heading tabular-nums font-medium text-foreground">{portalStatus.loginMobile || "their mobile number"}</span> and
                            the password they set. Reset password sends it back to the first one ({portalStatus.passwordRule}).</>
                        )}
                      </p>
                      {confirmReset ? (
                        <span className="flex items-center gap-2 shrink-0">
                          <button onClick={handleResetPortalPassword} disabled={resettingPortal}
                            className="px-3 py-1 text-xs font-semibold border border-destructive/40 text-destructive hover:bg-destructive/10 rounded-md disabled:opacity-50">
                            {resettingPortal ? "Resetting…" : "Confirm reset"}
                          </button>
                          <button onClick={() => setConfirmReset(false)} className="px-3 py-1 text-xs border border-border rounded-md hover:bg-muted">Cancel</button>
                        </span>
                      ) : (
                        <button onClick={() => setConfirmReset(true)} disabled={!portalStatus.isActive}
                          className="shrink-0 px-3 py-1 text-xs font-semibold border border-foreground/30 text-foreground hover:bg-primary/10 rounded-md disabled:opacity-50">
                          Reset password
                        </button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="border border-dashed border-border bg-muted/20 p-8 flex flex-col items-center text-center gap-3 rounded-lg">
                    <div className="h-14 w-14 bg-muted/60 border border-border flex items-center justify-center rounded-md">
                      <Lock size={24} className="text-muted-foreground" />
                    </div>
                    <div>
                      <h4 className="text-sm font-semibold text-foreground">No Civilier Home Account Yet</h4>
                      <p className="text-xs text-muted-foreground mt-1 max-w-xs leading-relaxed">
                        {portalStatus?.workflowStage !== "Confirmed"
                          ? "Civilier Home access is set up automatically once this booking reaches Confirmed status."
                          : "This booking is Confirmed but has no Civilier Home account yet. Set it up below."}
                      </p>
                    </div>
                    {portalStatus?.workflowStage === "Confirmed" && (
                      <button
                        onClick={handleProvisionPortal}
                        disabled={provisioning}
                        className={`${KEY_INK} h-8 px-3`}
                      >
                        <KeyRound size={15} />
                        {provisioning ? "Setting up…" : "Set up Civilier Home"}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {tab === "Attachments" && (
              <div className="space-y-4 pt-2">
                {canEdit && booking.Status !== CrmStatus.APPROVED && (
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-2 px-3 py-2 text-sm border border-border cursor-pointer hover:bg-muted rounded-md">
                      <Upload size={14} />
                      {uploading ? "Uploading…" : "Upload Files"}
                      <input type="file" multiple className="hidden" onChange={(e) => handleUpload(e.target.files)} disabled={uploading} />
                    </label>
                  </div>
                )}
                {booking.Status === CrmStatus.APPROVED && (
                  <p className="text-xs text-muted-foreground">Locked — this Booking is Approved. Attachments can no longer be added or removed here.</p>
                )}
                {attachmentsError && <p role="alert" className="text-xs text-destructive">{translateError((attachmentsLoadError as Error)?.message || "Couldn't load booking attachments.")} <button type="button" onClick={() => refetchAttachments()} className="font-semibold underline underline-offset-2">Try again</button></p>}
                {attachmentsLoading && (attachments as any[]).length === 0 ? (
                  <p className="text-xs text-muted-foreground py-4">Loading attachments…</p>
                ) : (attachments as any[]).length === 0 && !attachmentsError ? (
                  <p className="text-xs text-muted-foreground py-4">No attachments yet.</p>
                ) : (attachments as any[]).length > 0 ? (
                  <div className="overflow-x-auto thin-scroll rounded-xl border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.06)]">
                    <div className="min-w-[600px]">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-border bg-muted">
                            <th className="text-left px-2.5 py-2 text-xs text-muted-foreground font-medium">File</th>
                            <th className="text-left px-2.5 py-2 text-xs text-muted-foreground font-medium">Date</th>
                            <th className="text-right px-2.5 py-2 text-xs text-muted-foreground font-medium">Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(attachments as any[]).map((a: any) => {
                            // Booking-level attachments use the booking's own file endpoint;
                            // Application-level KYC docs use the booking-documents file endpoint.
                            const fileUrl = a.Source === "application"
                              ? `/api/crm/booking-documents/file/${a.Id}`
                              : `${API}/${bookingId}/attachments/file/${a.Id}`;
                            const previewable = /\.(jpe?g|png|gif|webp|bmp|svg|pdf)$/i.test(a.FileName || "");
                            return (
                            <tr key={`${a.Source}-${a.Id}`} className="border-b border-border hover:bg-muted/30">
                              <td className="px-2.5 py-2">
                                <div className="flex items-center gap-1.5">
                                  <Paperclip size={12} className="text-muted-foreground shrink-0" />
                                  <span className="truncate max-w-[200px] sm:max-w-[420px]" title={a.FileName}>{a.FileName}</span>
                                  {a.Source === "application" && (
                                    <span className="shrink-0 text-[0.625rem] px-1.5 py-0.5 bg-primary/10 text-primary border border-primary/20 rounded-full">From Application</span>
                                  )}
                                </div>
                                {a.DocumentType && a.DocumentType !== a.Label && (
                                  <p className="text-[0.6875rem] text-muted-foreground pl-5">{a.DocumentType}</p>
                                )}
                              </td>
                              <td className="px-2.5 py-2 text-xs text-muted-foreground">{a.CreatedAt ? new Date(a.CreatedAt).toLocaleDateString("en-IN") : "—"}</td>
                              <td className="px-2.5 py-2 text-right">
                                <div className="flex items-center justify-end gap-1 flex-wrap">
                                  {previewable && (
                                    <button data-row-view onClick={() => setPreviewAttachment({ ...a, fileUrl })}
                                      className="inline-flex items-center gap-1 px-2 py-1 text-xs border border-border hover:bg-muted rounded-md">
                                      <Eye size={11} /> Preview
                                    </button>
                                  )}
                                  <button type="button"
                                    onClick={async () => { if (!(await downloadAuthFile(fileUrl, a.FileName))) toast.error("Couldn't download the file — try again."); }}
                                    className="inline-flex items-center gap-1 px-2 py-1 text-xs border border-border hover:bg-muted rounded-md">
                                    <Download size={11} /> Download
                                  </button>
                                  {canEdit && booking.Status !== CrmStatus.APPROVED && a.Source !== "application" && (
                                    <button onClick={() => handleDeleteAttachment(a.Id, a.FileName)}
                                      className="inline-flex items-center gap-1 px-2 py-1 text-xs text-destructive hover:bg-destructive/5 ml-1">
                                      <Trash2 size={11} /> Delete
                                    </button>
                                  )}
                                </div>
                              </td>
                            </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : null}

                {renderTabChecklist("Attachments")}
              </div>
            )}

            {tab === "Payment & Invoice" && (
              <div className="space-y-4 pt-4 mt-1 border-t border-border">
                {/* Money Receipt — receipts not yet with a payment above (pending, bounced), or none yet. */}
                {(() => {
                  const shownAbove = new Set(((onAccountData?.payments || []) as any[]).map((p: any) => p.SourceReceivedPaymentId).filter((x: any) => x != null));
                  if ((moneyReceipts as any[]).length > 0 && (moneyReceipts as any[]).every((m: any) => m.ReceivedPaymentId != null && shownAbove.has(m.ReceivedPaymentId))) return null;
                  return (
                <div className="rounded-xl border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.06)] p-4 sm:p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                      <FileText size={15} className="text-foreground" /> Money Receipt
                    </h3>
                  </div>

                  {(() => {
                    const shownWithDeposit = new Set(((onAccountData?.payments || []) as any[]).map((p: any) => p.SourceReceivedPaymentId).filter((x: any) => x != null));
                    const receiptsHere = (moneyReceipts as any[]).filter((m: any) => m.ReceivedPaymentId == null || !shownWithDeposit.has(m.ReceivedPaymentId));
                    return (moneyReceipts as any[]).length === 0 ? (
                    <div className="space-y-2">
                      <p className="text-xs text-muted-foreground">
                        {currentStage === "Review"
                          ? "Auto-generated when this booking is submitted for approval (Verify & Send for Approval)."
                          : "No money receipt yet — it is auto-created on submission. If it's missing, use the payment form above or click Retry."}
                      </p>
                      {currentStage !== "Review" && canEdit && (
                        <button
                          onClick={async () => {
                            try {
                              const r = await fetchWithAuth(`${API}/${bookingId}/trigger-money-receipt`, { method: "POST" });
                              const d = await r.json().catch(() => ({}));
                              if (!r.ok) throw new Error(d.error || "Failed");
                              if (d.existing) toast.success("Money receipt already exists — refreshed.");
                              else toast.success(`Money Receipt ${d.ReceiptNo || ""} created.`);
                              qc.invalidateQueries({ queryKey: ["crm-booking-money-receipts", bookingId] });
                            } catch (e: any) { toast.error(e.message); }
                          }}
                          className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border hover:bg-muted font-medium rounded-md"
                        >
                          <RefreshCw size={11} /> Retry Auto-Create
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {receiptsHere.map((mr: any) => {
                        const statusColor =
                          mr.Status === CrmStatus.APPROVED ? "text-foreground bg-card border-foreground/30"
                          : mr.Status === "Bounced" ? "text-destructive bg-destructive/5 border-destructive/40"
                          : "text-foreground bg-card border-foreground/30";
                        const pdfUrl = `/api/crm/money-receipts/${mr.Id}/pdf`;
                        return (
                          <div key={mr.Id} className="border border-border bg-muted/10 px-3 py-2.5 space-y-2 rounded-lg">
                            {/* top row: receipt no + status + actions */}
                            <div className="flex items-center justify-between gap-2 flex-wrap">
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="text-xs font-semibold">{mr.ReceiptNo}</span>
                                <span className={`text-[0.625rem] font-medium px-1.5 py-0.5 border rounded-full ${statusColor}`}>
                                  {mr.Status}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button data-row-view onClick={() => setPreviewReceipt(mr)}
                                  className="flex items-center gap-1 px-2.5 py-1 text-xs border border-border hover:bg-muted font-medium rounded-md">
                                  <Eye size={11} /> View
                                </button>
                                <button onClick={() => downloadPdf(`/api/crm/money-receipts/${mr.Id}/pdf`, `${mr.ReceiptNo}.pdf`)}
                                  className="flex items-center gap-1 px-2.5 py-1 text-xs border border-border hover:bg-muted font-medium rounded-md">
                                  <Download size={11} /> Download PDF
                                </button>
                              </div>
                            </div>
                            {/* detail grid */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-x-4 gap-y-1 text-[0.6875rem] text-muted-foreground">
                              <div><span className="font-medium text-foreground">{fmt(mr.Amount)}</span><span className="block">Amount</span></div>
                              <div><span className="font-medium text-foreground">{mr.PaymentMode || "—"}</span><span className="block">Mode</span></div>
                              <div>
                                <span className="font-medium text-foreground">
                                  {mr.ChequeNo || mr.TransactionRef || "—"}
                                </span>
                                <span className="block">{mr.PaymentMode === "Cheque" ? "Cheque No" : "Ref / UTR"}</span>
                              </div>
                              <div>
                                <span className="font-medium text-foreground">
                                  {mr.ReceivedDate ? new Date(mr.ReceivedDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "—"}
                                </span>
                                <span className="block">Received Date</span>
                              </div>
                            </div>
                            {mr.BouncedReason && (
                              <p className="text-[0.6875rem] text-destructive flex items-center gap-1">
                                <AlertTriangle size={11} /> {mr.BouncedReason}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                  })()}
                </div>
                  );
                })()}

                <section className="rounded-xl border border-border bg-card shadow-[0_1px_2px_hsl(var(--foreground)/0.06)] p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-foreground flex items-center gap-1.5"><FileText size={15} className="text-foreground" /> Invoices</h3>
                  <a href={`/crm/invoices?bookingId=${bookingId}`}
                    className="px-3 py-1.5 text-xs border border-border font-medium hover:bg-muted rounded-md">
                    Open Invoices page →
                  </a>
                </div>
                {/* Invoices are generated exclusively on the CRM Invoices
                    page, once a milestone's Demand has been raised (from the
                    Payment Plan tab). This page only shows them. */}
                <p className="text-xs text-muted-foreground">
                  Raise a milestone's Demand on the Payment Plan tab, then generate its invoice on the
                  {" "}<a href={`/crm/invoices?bookingId=${bookingId}`} className="text-primary hover:underline">CRM Invoices page</a>
                  {" "}(apply any On Account balance there first).
                </p>
                <CrmInvoiceList invoices={invoices as any[]} />
                </section>
                <BookingReminders bookingId={Number(booking.Id)} canEdit={canEdit} />
                {/* The full ledger last: what to act on (booking amount, payments, receipts, invoices) comes first. */}
                <BookingStatement bookingId={booking.Id}
                  refreshKey={`${milestoneList.map((m: any) => m.AmountPaid).join(",")}|${(moneyReceipts as any[]).map((r: any) => r.Status).join(",")}|${bookingOnAccountBalance}`} />

              </div>
            )}
            </div>

            {/* Footer navigation — Previous + one dynamic primary action on
                the last tab only, all in a single bottom-right cluster. This
                is the ONLY place any stage action lives now — Approve/Reject
                used to also have their own duplicate buttons up in the
                header; consolidated here so there's one button per action,
                its label telling you exactly what stage it's for:
                Review -> "Verify & Send for Approval", Marketing Head (L1)
                -> "Approve", Director (L2, final) -> "Final Approve", then
                "Approved & Booked" once Confirmed. No separate Close button
                here either — the dialog's own "X" (top-right) covers that. */}
            {/* Pinned to the dialog's foot, so Previous / Next and the stage action are always in reach. */}
            <div className="sticky -bottom-4 sm:-bottom-6 z-20 -mx-4 sm:-mx-6 px-4 sm:px-6 py-3 mt-auto bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80 border-t border-border flex items-center justify-end gap-3">
              {isLastTab && !closed && !mandatoryReady && booking.Status !== CrmStatus.APPROVED && pendingStepMessage && (
                <button onClick={() => setTab(pendingStepMessage.tab)}
                  className="flex-1 text-left text-xs text-foreground bg-card border border-border px-3 py-2 hover:bg-primary/10 rounded-md">
                  {pendingStepMessage.text}
                </button>
              )}
              <div className="flex items-center gap-2 shrink-0">
                <button onClick={() => goStep(-1)} disabled={activeTabIndex === 0}
                  className="px-3 py-1.5 text-sm border border-border text-muted-foreground hover:bg-muted disabled:opacity-30 flex items-center gap-1 rounded-md">
                  <ArrowLeft size={14} /> Previous
                </button>
                {!isLastTab ? (
                  <button onClick={() => goStep(1)}
                    className="px-4 py-1.5 text-sm border border-border font-medium hover:bg-muted flex items-center gap-1 rounded-md">
                    Next <ArrowRight size={14} />
                  </button>
                ) : booking.Status === CrmStatus.APPROVED ? (
                  <button disabled
                    className={cn(GRID_KEY_BRAND, "h-9 px-4 text-sm cursor-default")}>
                    <Check size={14} /> Approved &amp; Booked
                  </button>
                ) : closed ? (
                  <button disabled
                    className="px-4 py-1.5 text-sm bg-card text-destructive font-medium cursor-default flex items-center gap-1">
                    Booking {booking.Status.toLowerCase()}
                  </button>
                ) : canEdit && currentStage === "Review" && !canVerify ? (
                  <button disabled
                    className="px-4 py-1.5 text-sm bg-card text-foreground font-medium cursor-default flex items-center gap-1">
                    Waiting for data verification
                  </button>
                ) : canVerify && currentStage === "Review" ? (
                  <button onClick={handleFinalBook} disabled={bookingRequesting || !mandatoryReady || !checklistAllChecked}
                    title={!mandatoryReady || !checklistAllChecked ? pendingStepMessage?.text : undefined}
                    className={cn(GRID_KEY_BRAND, "h-9 px-4 text-sm disabled:opacity-40 disabled:cursor-not-allowed")}>
                    {bookingRequesting ? "Submitting…" : "Verify & Send for Approval"}
                    {!bookingRequesting && <Check size={14} />}
                  </button>
                ) : canActOnStage ? (
                  <>
                    <button onClick={() => setRejectOpen(true)} disabled={stageActioning !== null}
                      className="px-3 py-1.5 text-sm bg-destructive text-white font-medium hover:bg-destructive/80 disabled:opacity-40">
                      Reject
                    </button>
                    <button onClick={handleStageApprove} disabled={stageActioning !== null}
                      className={cn(GRID_KEY_BRAND, "h-9 px-4 text-sm disabled:opacity-40")}>
                      {stageActioning === "approve"
                        ? "Approving…"
                        : <>{currentStage === "DirectorApproval" ? "Final Approve" : "Approve"} <Check size={14} /></>}
                    </button>
                  </>
                ) : canEdit ? (
                  <button disabled
                    className="px-4 py-1.5 text-sm bg-card text-foreground font-medium cursor-default flex items-center gap-1">
                    <Check size={14} /> Sent for {currentStage === "DirectorApproval" ? "Final (L2) Approval" : "L1 Approval"}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
    {previewInvoice && (
      <PdfPreviewDialog
        pdfUrl={`${API}/${bookingId}/invoices/${previewInvoice.Id}/pdf`}
        title={previewInvoice.InvoiceNo}
        subtitle={`${previewInvoice.InvoiceType} · ${fmt(previewInvoice.Amount)}`}
        filename={`${previewInvoice.InvoiceNo}.pdf`}
        onClose={() => setPreviewInvoice(null)}
      />
    )}
    {previewReceipt && (
      <PdfPreviewDialog
        pdfUrl={`/api/crm/money-receipts/${previewReceipt.Id}/pdf`}
        title={previewReceipt.ReceiptNo}
        subtitle={[previewReceipt.BookingNo, previewReceipt.Amount != null ? `₹${Number(previewReceipt.Amount).toLocaleString("en-IN")}` : null, previewReceipt.Status].filter(Boolean).join(" · ")}
        filename={`${previewReceipt.ReceiptNo}.pdf`}
        onClose={() => setPreviewReceipt(null)}
      />
    )}
    {previewApplicationForm && (
      <PdfPreviewDialog
        pdfUrl={`/api/crm/applications/${previewApplicationForm.id}/pdf`}
        title={`Application Form — ${previewApplicationForm.no}`}
        subtitle={booking?.BookingNo}
        filename={`${previewApplicationForm.no}-ApplicationForm.pdf`}
        onClose={() => setPreviewApplicationForm(null)}
      />
    )}
    {previewAttachment && createPortal(
      <div data-overlay-portal className="fixed inset-0 z-[200] flex items-center justify-center bg-black/70 p-4"
        style={{ pointerEvents: "auto" }}
        onClick={() => setPreviewAttachment(null)} onPointerDown={(e) => e.stopPropagation()}>
        <div className="bg-background border border-border shadow-2xl w-full max-w-6xl max-h-[90vh] overflow-hidden flex flex-col rounded-md"
          onClick={(e) => e.stopPropagation()}>
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-border shrink-0">
            <span className="flex min-w-0 items-center gap-2 text-sm font-medium">
              <Paperclip size={14} className="text-foreground shrink-0" />
              <span className="truncate">{previewAttachment.FileName}</span>
            </span>
            <div className="flex items-center gap-2 shrink-0">
              <button type="button"
                onClick={async () => { if (!(await downloadAuthFile(previewAttachment.fileUrl, previewAttachment.FileName))) toast.error("Couldn't download the file — try again."); }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border hover:bg-muted font-medium rounded-md">
                <Download size={13} /> Download
              </button>
              <button onClick={() => setPreviewAttachment(null)} className="text-muted-foreground hover:text-foreground p-1"><X size={16} /></button>
            </div>
          </div>
          <div className="flex-1 bg-neutral-950 flex items-center justify-center min-h-0">
            {previewAttachmentLoading ? (
              <div className="text-xs text-neutral-300">Loading preview…</div>
            ) : previewAttachmentError ? (
              <div className="text-center space-y-2 px-4">
                <p className="text-sm text-neutral-100">{previewAttachmentError}</p>
                <button type="button"
                  onClick={async () => { if (!(await downloadAuthFile(previewAttachment.fileUrl, previewAttachment.FileName))) toast.error("Couldn't download the file — try again."); }}
                  className="inline-flex items-center gap-1.5 text-xs text-primary hover:underline">
                  <Download size={13} /> Download file
                </button>
              </div>
            ) : !previewAttachmentBlobUrl ? null : /\.pdf$/i.test(previewAttachment.FileName || "") ? (
              <iframe src={previewAttachmentBlobUrl} title={previewAttachment.FileName} className="w-full h-full border-0 bg-white" style={{ minHeight: "70vh" }} />
            ) : (
              <img src={previewAttachmentBlobUrl} alt={previewAttachment.FileName} className="max-w-full max-h-full object-contain" />
            )}
          </div>
          {previewAttachment.CreatedAt && (
            <p className="px-4 py-2 text-[0.6875rem] text-muted-foreground border-t border-border shrink-0">
              Uploaded {new Date(previewAttachment.CreatedAt).toLocaleDateString("en-IN")}
              {previewAttachment.UploaderName ? ` by ${previewAttachment.UploaderName}` : ""}
            </p>
          )}
        </div>
      </div>,
      document.body,
    )}
    {/* Send back: a real dialog on top of the booking dialog (a body-level
        overlay sat outside it, where the booking dialog blocks typing and clicks). */}
    <Dialog open={rejectOpen} onOpenChange={(o) => { if (!o && !stageActioning) setRejectOpen(false); }}>
      <DialogContent hideCloseButton elevated className="max-w-md rounded-xl">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold text-foreground">Send Back for Correction</DialogTitle>
        </DialogHeader>
        <SendBackChoices choices={bookingSendBackChoices(stageState?.SendBackTo)} value={rejectTo} onChange={setRejectTo} />
        <textarea value={rejectRemark} onChange={(e) => setRejectRemark(e.target.value)} autoFocus
          placeholder="What needs to be corrected? (required)"
          className="w-full min-h-[110px] text-sm border border-border px-3 py-2 bg-background focus:outline-none focus:ring-1 focus:ring-primary rounded-md" />
        <div className="flex justify-end gap-2">
          <button onClick={() => setRejectOpen(false)} disabled={stageActioning !== null}
            className="px-3 py-1.5 text-sm border border-border text-muted-foreground hover:bg-muted disabled:opacity-40 rounded-md">
            Cancel
          </button>
          <button onClick={handleStageReject} disabled={stageActioning !== null || !rejectRemark.trim()}
            className="px-3 py-1.5 text-sm bg-destructive text-white font-medium hover:bg-destructive/80 disabled:opacity-40">
            {stageActioning === "reject" ? "Sending…" : "Send Back"}
          </button>
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={!!reasonDialog} onOpenChange={(o) => { if (!o) { setReasonDialog(null); setReasonText(""); } }}>
      <DialogContent hideCloseButton className="max-w-md rounded-xl">
        <DialogHeader>
          <DialogTitle className="text-sm font-semibold">{reasonDialog?.title}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground -mt-2">{reasonDialog?.label}</p>
        <form onSubmit={async (e) => {
          e.preventDefault();
          if (!reasonDialog) return;
          if (reasonDialog.required && !reasonText.trim()) { toast.warning("Reason is required"); return; }
          await reasonDialog.onConfirm(reasonText);
          setReasonDialog(null);
          setReasonText("");
        }} className="space-y-4">
          <textarea
            rows={4}
            value={reasonText}
            onChange={(e) => setReasonText(e.target.value)}
            className="w-full border border-border p-2 text-sm bg-background focus:outline-none focus:ring-1 focus:ring-primary resize-none rounded-md"
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => { setReasonDialog(null); setReasonText(""); }} className="px-4 py-1.5 text-sm border border-border text-muted-foreground hover:bg-muted rounded-md">Cancel</button>
            <button type="submit" className={`${KEY_INK} h-8 px-3`}>Confirm</button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  </>);
}
