import React, { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { ApplicantNames } from "@/components/crm/ApplicantNames";
import { CrmCompanyProjectBlockFilter, type CrmCompanyProjectBlockValue } from "@/components/crm/CrmCompanyProjectBlockFilter";
import {
  CrmGrid,
  CrmRowMenu,
  GridColumnChooser,
  GridSearch,
  GridStatusPill,
  GridTabs,
  exportGrid,
  useGridPrefs,
  GRID_BTN,
  GRID_BTN_BRAND,
  GRID_CARD,
  GRID_INPUT,
  GRID_LABEL,
  type GridCol,
} from "@/components/crm/CrmDataTable";
import { BAND_DOT, MoneyBand, StepBar, personName } from "./payments/parts";
import { useAuth } from "@/contexts/AuthContext";
import { useCanApprove } from "@/hooks/useCanApprove";
import type { CrmSort } from "@/hooks/useCrmListState";
import { usePageRights } from "@/hooks/usePageRights";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { cn } from "@/lib/utils";
import {
  AlertTriangle,
  Building2,
  CreditCard,
  Download,
  ExternalLink,
  FileText,
  Landmark,
  Loader2,
  Lock,
  Pencil,
  PhoneCall,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";

const BASE = "/api/crm/customer-bank-details";

type StatusFilter = "All" | "Pending" | "Complete";

interface BankDetailRow {
  BookingId: number;
  BookingNo: string;
  ApplicationId?: number | null;
  ProjectId?: number | null;
  ProjectName?: string | null;
  UnitNo?: string | null;
  BookingStatus?: string | null;
  AssignedTo?: number | null;
  FinancingType?: string | null;
  ApplicantName?: string | null;
  Mobile?: string | null;
  LastCallOutcome?: string | null;
  BankDetailId?: number | null;
  BankName?: string | null;
  BranchName?: string | null;
  AccountNo?: string | null;
  IfscCode?: string | null;
  AccountHolderName?: string | null;
  PanNo?: string | null;
  AadhaarNo?: string | null;
  Occupation?: string | null;
  AnnualIncome?: number | null;
  ChequeNo?: string | null;
  ChequeDate?: string | null;
  TransactionRef?: string | null;
  Notes?: string | null;
  UpdatedAt?: string | null;
  IsComplete?: boolean | number;
}

interface FormState {
  BankName: string;
  BranchName: string;
  AccountNo: string;
  IfscCode: string;
  AccountHolderName: string;
  PanNo: string;
  AadhaarNo: string;
  Occupation: string;
  AnnualIncome: string;
  ChequeNo: string;
  ChequeDate: string;
  TransactionRef: string;
  Notes: string;
}

const EMPTY_FORM: FormState = {
  BankName: "",
  BranchName: "",
  AccountNo: "",
  IfscCode: "",
  AccountHolderName: "",
  PanNo: "",
  AadhaarNo: "",
  Occupation: "",
  AnnualIncome: "",
  ChequeNo: "",
  ChequeDate: "",
  TransactionRef: "",
  Notes: "",
};

const REQUIRED_KEYS: (keyof FormState)[] = [
  "AccountHolderName",
  "BankName",
  "BranchName",
  "AccountNo",
  "IfscCode",
  "PanNo",
  "AadhaarNo",
  "Occupation",
  "AnnualIncome",
];

const UPPERCASE_FIELDS = new Set<keyof FormState>(["PanNo", "IfscCode"]);

function validate(form: FormState): Partial<Record<keyof FormState, string>> {
  const errs: Partial<Record<keyof FormState, string>> = {};
  if (form.PanNo && !/^[A-Z]{5}\d{4}[A-Z]$/.test(form.PanNo.toUpperCase())) {
    errs.PanNo = "Format: ABCDE1234F";
  }
  if (form.AadhaarNo && !/^\d{12}$/.test(form.AadhaarNo)) {
    errs.AadhaarNo = "Must be 12 digits";
  }
  if (form.IfscCode && !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(form.IfscCode)) {
    errs.IfscCode = "Format: ABCD0123456";
  }
  if (form.AccountNo && !/^\d{6,20}$/.test(form.AccountNo)) {
    errs.AccountNo = "6–20 digits";
  }
  if (form.AnnualIncome && (Number.isNaN(Number(form.AnnualIncome)) || Number(form.AnnualIncome) < 0)) {
    errs.AnnualIncome = "Enter a non-negative amount";
  }
  return errs;
}

function toForm(saved: Partial<FormState> | null | undefined, cust: Partial<FormState> | null | undefined, holderName: string): FormState {
  const s = saved || {};
  const c = cust || {};
  return {
    BankName: s.BankName || "",
    BranchName: s.BranchName || "",
    AccountNo: s.AccountNo || "",
    IfscCode: s.IfscCode || "",
    AccountHolderName: s.AccountHolderName || holderName || "",
    PanNo: s.PanNo || c.PanNo || "",
    AadhaarNo: s.AadhaarNo || c.AadhaarNo || "",
    Occupation: s.Occupation || c.Occupation || "",
    AnnualIncome: s.AnnualIncome != null && s.AnnualIncome !== "" ? String(s.AnnualIncome) : c.AnnualIncome != null && c.AnnualIncome !== "" ? String(c.AnnualIncome) : "",
    ChequeNo: s.ChequeNo || "",
    ChequeDate: s.ChequeDate ? String(s.ChequeDate).slice(0, 10) : "",
    TransactionRef: s.TransactionRef || "",
    Notes: s.Notes || "",
  };
}

async function fetchList(cpb: CrmCompanyProjectBlockValue): Promise<BankDetailRow[]> {
  const p = new URLSearchParams();
  if (cpb.companyId) p.set("companyId", String(cpb.companyId));
  if (cpb.projectId) p.set("projectId", String(cpb.projectId));
  if (cpb.blockId) p.set("blockId", String(cpb.blockId));
  const q = p.toString();
  const r = await fetchWithAuth(`${BASE}${q ? `?${q}` : ""}`);
  if (!r.ok) {
    const err = await r.json().catch(() => ({}));
    throw new Error(err.error || "Couldn't load customer bank details");
  }
  const data = await r.json();
  return Array.isArray(data) ? data : [];
}

async function getOrNull<T>(url: string): Promise<T | null> {
  try {
    const r = await fetchWithAuth(url);
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  }
}

function FieldLabel({ label, required, hint }: { label: string; required?: boolean; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 mb-1">
      <label className="text-xs font-medium text-foreground">
        {label}
        {required && <span className="text-destructive ml-0.5">*</span>}
      </label>
      {hint && <span className="text-[0.6875rem] text-muted-foreground">{hint}</span>}
    </div>
  );
}

function BankDetailDialog({
  row,
  onClose,
  onSaved,
}: {
  row: BankDetailRow;
  onClose: () => void;
  onSaved: () => void;
}) {
  const navigate = useNavigate();
  const { currentUser } = useAuth();
  const rights = usePageRights("crm-customer-bank-details");
  const isApprover = useCanApprove("crm-bank-details-edit");
  const isAssigned = Number(row.AssignedTo) === Number(currentUser?.id);
  const canEdit = isApprover || isAssigned || Boolean(rights.canEdit || rights.canApprove);

  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [financingType, setFinancingType] = useState<"SelfFunded" | "LoanFinanced">(
    row.FinancingType === "LoanFinanced" ? "LoanFinanced" : "SelfFunded",
  );
  const [errs, setErrs] = useState<Partial<Record<keyof FormState, string>>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [saved, setSaved] = useState<Record<string, any> | null>(null);
  const [checklist, setChecklist] = useState<Record<string, any> | null>(null);
  const [loanDetail, setLoanDetail] = useState<Record<string, any> | null>(null);

  useEffect(() => {
    let cancel = false;
    setLoading(true);
    setErrs({});
    Promise.all([
      getOrNull<any>(`/api/crm/customer-bank-details/booking/${row.BookingId}`),
      getOrNull<any>(`/api/crm/welcome-calls/${row.BookingId}/checklist`),
      getOrNull<any>(`/api/crm/bookings/${row.BookingId}/loan`),
    ])
      .then(([bd, wc, loan]) => {
        if (cancel) return;
        // The booking's latest agreement (cancelled ones don't count) and whether a loan application is on file.
        const agr = wc?.agreement && wc.agreement.Status !== "Cancelled" ? wc.agreement : null;
        const executed = !!agr && ["Executed", "Registered"].includes(agr.Status);
        const cl = wc ? { hasDraftAgreement: !!agr && !executed, hasExecutedAgreement: executed } : null;
        // A rejected loan doesn't lock Bank & KYC: the buyer may apply to another bank.
        const ld = loan?.HasLoanRecord && loan.SanctionStatus && !["NotApplied", "Rejected"].includes(loan.SanctionStatus) ? loan : null;
        const hasSavedRow = Boolean(bd?.Id);
        setSaved(hasSavedRow ? bd : null);
        setChecklist(cl || null);
        setLoanDetail(ld || null);
        setFinancingType(bd?.FinancingType === "LoanFinanced" ? "LoanFinanced" : "SelfFunded");
        setForm(toForm(bd, null, row.ApplicantName ? personName(row.ApplicantName) : ""));
        setIsUnlocked(!hasSavedRow && canEdit);
      })
      .finally(() => {
        if (!cancel) setLoading(false);
      });
    return () => {
      cancel = true;
    };
  }, [row.BookingId, row.ApplicantName, canEdit]);

  const isLegalWorkStarted = Boolean(
    checklist?.hasDraftAgreement || checklist?.hasExecutedAgreement || loanDetail,
  );
  const uiLocked = !isUnlocked;

  const setField = (k: keyof FormState, val: string) => {
    const clean = UPPERCASE_FIELDS.has(k) ? val.toUpperCase() : val;
    setForm((p) => ({ ...p, [k]: clean }));
    setErrs((p) => ({ ...p, [k]: undefined }));
  };

  const completedCount = useMemo(
    () => REQUIRED_KEYS.filter((k) => Boolean(form[k]?.trim())).length,
    [form],
  );
  const allRequiredFilled = completedCount === REQUIRED_KEYS.length;

  const handleSave = async () => {
    const e = validate(form);
    if (Object.keys(e).length) {
      setErrs(e);
      toast.error(Object.values(e).filter(Boolean).join(" · "));
      return;
    }
    setSaving(true);
    try {
      const r = await fetchWithAuth(`${BASE}/booking/${row.BookingId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...form,
          AnnualIncome: form.AnnualIncome ? Number(form.AnnualIncome) : null,
          ChequeDate: form.ChequeDate || null,
          FinancingType: financingType,
        }),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => ({}));
        throw new Error(err.error || "Couldn't save bank details");
      }
      toast.success(`Bank & KYC saved for ${row.BookingNo} (${completedCount}/${REQUIRED_KEYS.length} fields filled).`);
      onSaved();
      onClose();
    } catch (err: any) {
      toast.error(err?.message || "Couldn't save bank details");
    } finally {
      setSaving(false);
    }
  };

  const inputClass = (k?: keyof FormState) =>
    cn(
      GRID_INPUT,
      "h-9",
      k && errs[k] && "border-destructive focus-visible:border-destructive",
      uiLocked && "bg-muted/50 text-muted-foreground cursor-default",
    );

  const bankFilled = Boolean(
    form.AccountHolderName && form.BankName && form.BranchName && form.AccountNo && form.IfscCode,
  );
  const kycFilled = Boolean(form.PanNo && form.AadhaarNo && form.Occupation && form.AnnualIncome);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto rounded-2xl border border-border bg-card p-0 shadow-2xl">
        <DialogHeader className="px-6 py-4 border-b border-border bg-card sticky top-0 z-10">
          <div className="flex flex-wrap items-start justify-between gap-3 pr-6">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold text-primary bg-primary/10 px-2 py-0.5 rounded-md">
                  {row.BookingNo}
                </span>
                <GridStatusPill
                  status={row.IsComplete || allRequiredFilled ? "Approved" : "Pending"}
                  label={row.IsComplete || allRequiredFilled ? "KYC Complete" : "KYC Pending"}
                />
                {row.LastCallOutcome === "Welcomed" && <GridStatusPill status="Completed" label="Welcomed" />}
              </div>
              <DialogTitle className="mt-1.5 text-lg font-bold tracking-tight text-foreground">
                {row.ApplicantName ? personName(row.ApplicantName) : "Customer"}
              </DialogTitle>
              <p className="text-xs text-muted-foreground mt-0.5">
                {row.ProjectName || "—"}
                {row.UnitNo ? ` · ${row.UnitNo}` : ""}
                {row.Mobile ? ` · ${row.Mobile}` : ""}
              </p>
            </div>

            <div className="flex items-center gap-2">
              {checklist && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    navigate(`/crm/agreements?bookingId=${row.BookingId}`);
                  }}
                  className={cn(GRID_BTN, "h-8 text-xs")}
                >
                  <FileText size={13} />
                  {checklist.hasExecutedAgreement ? "Agreement Executed" : checklist.hasDraftAgreement ? "Draft Agreement" : "Agreements"}
                  <ExternalLink size={11} className="opacity-60" />
                </button>
              )}
            </div>
          </div>
        </DialogHeader>

        <div className="p-6 space-y-5">
          {loading ? (
            <div className="py-12 flex items-center justify-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading bank &amp; KYC profile…
            </div>
          ) : (
            <>
              {!canEdit && (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
                  <Lock size={15} className="shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">View-only access.</span> Only the assigned CRM executive or an authorized approver can edit this booking&apos;s bank &amp; KYC details.
                  </div>
                </div>
              )}

              {isLegalWorkStarted && (
                <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-800 dark:text-amber-200">
                  <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                  <div>
                    <span className="font-semibold">Agreement / Loan workflow started.</span> Bank &amp; KYC fields are locked to protect legal documentation. You can still switch Financing Mode below if needed.
                  </div>
                </div>
              )}

              {/* Completion Progress Strip */}
              <div className="rounded-xl border border-border bg-muted/25 px-4 py-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <ShieldCheck size={16} className={allRequiredFilled ? "text-emerald-600" : "text-amber-500"} />
                    <div className="text-xs">
                      <span className="font-semibold text-foreground">{completedCount} of {REQUIRED_KEYS.length}</span>{" "}
                      <span className="text-muted-foreground">mandatory KYC &amp; bank fields filled</span>
                    </div>
                  </div>
                </div>
                <StepBar
                  steps={[
                    { label: "Bank account", state: bankFilled ? "done" : "active" },
                    { label: "PAN & Aadhaar", state: kycFilled ? "done" : bankFilled ? "active" : "off" },
                    { label: "Agreement ready", state: allRequiredFilled ? "done" : "off" },
                  ]}
                />
              </div>

              {/* Financing Mode */}
              <div className="rounded-xl border border-border bg-card p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className={GRID_LABEL}>Financing Mode</div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Determines whether Home Loan sanction tracking applies before Agreement.
                    </p>
                  </div>
                  <div className="inline-flex rounded-lg border border-border bg-muted/40 p-1">
                    {(["SelfFunded", "LoanFinanced"] as const).map((mode) => {
                      const active = financingType === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          disabled={uiLocked}
                          onClick={() => setFinancingType(mode)}
                          className={cn(
                            "px-3 py-1.5 rounded-md text-xs font-medium transition-colors",
                            active
                              ? "bg-primary text-primary-foreground shadow-sm"
                              : "text-muted-foreground hover:text-foreground",
                            uiLocked && "opacity-70 cursor-default",
                          )}
                        >
                          {mode === "LoanFinanced" ? "Home Loan" : "Self-Funded"}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Section 1: Bank Account */}
              <section className="rounded-xl border border-border bg-card p-4 space-y-3.5">
                <div className="flex items-center gap-2 border-b border-border pb-2.5">
                  <Landmark size={15} className="text-primary" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">Bank Account</h3>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div className="sm:col-span-2">
                    <FieldLabel label="Account Holder Name" required />
                    <input
                      value={form.AccountHolderName}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("AccountHolderName", e.target.value)}
                      placeholder="Full name as on bank passbook"
                      className={inputClass("AccountHolderName")}
                    />
                  </div>
                  <div>
                    <FieldLabel label="Bank Name" required />
                    <input
                      value={form.BankName}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("BankName", e.target.value)}
                      placeholder="e.g. HDFC Bank"
                      className={inputClass("BankName")}
                    />
                  </div>
                  <div>
                    <FieldLabel label="Branch Name" required />
                    <input
                      value={form.BranchName}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("BranchName", e.target.value)}
                      placeholder="e.g. Salt Lake Sector V"
                      className={inputClass("BranchName")}
                    />
                  </div>
                  <div>
                    <FieldLabel label="Account Number" required hint="6–20 digits" />
                    <input
                      value={form.AccountNo}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("AccountNo", e.target.value.replace(/\D/g, ""))}
                      placeholder="Numeric account number"
                      className={cn(inputClass("AccountNo"), "font-mono tabular-nums")}
                    />
                    {errs.AccountNo && <p className="text-[0.6875rem] text-destructive mt-1">{errs.AccountNo}</p>}
                  </div>
                  <div>
                    <FieldLabel label="IFSC Code" required hint="11 characters" />
                    <input
                      value={form.IfscCode}
                      maxLength={11}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("IfscCode", e.target.value)}
                      placeholder="e.g. HDFC0001234"
                      className={cn(inputClass("IfscCode"), "font-mono uppercase")}
                    />
                    {errs.IfscCode && <p className="text-[0.6875rem] text-destructive mt-1">{errs.IfscCode}</p>}
                  </div>
                </div>
              </section>

              {/* Section 2: Identity & Income */}
              <section className="rounded-xl border border-border bg-card p-4 space-y-3.5">
                <div className="flex items-center gap-2 border-b border-border pb-2.5">
                  <CreditCard size={15} className="text-primary" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">Identity &amp; Income KYC</h3>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <FieldLabel label="PAN Number" required hint="ABCDE1234F" />
                    <input
                      value={form.PanNo}
                      maxLength={10}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("PanNo", e.target.value)}
                      placeholder="ABCDE1234F"
                      className={cn(inputClass("PanNo"), "font-mono uppercase")}
                    />
                    {errs.PanNo && <p className="text-[0.6875rem] text-destructive mt-1">{errs.PanNo}</p>}
                  </div>
                  <div>
                    <FieldLabel label="Aadhaar Number" required hint="12 digits" />
                    <input
                      value={form.AadhaarNo}
                      maxLength={12}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("AadhaarNo", e.target.value.replace(/\D/g, ""))}
                      placeholder="12-digit Aadhaar"
                      className={cn(inputClass("AadhaarNo"), "font-mono tabular-nums")}
                    />
                    {errs.AadhaarNo && <p className="text-[0.6875rem] text-destructive mt-1">{errs.AadhaarNo}</p>}
                  </div>
                  <div>
                    <FieldLabel label="Occupation" required />
                    <input
                      value={form.Occupation}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("Occupation", e.target.value)}
                      placeholder="e.g. Salaried / Business / Self-Employed"
                      className={inputClass("Occupation")}
                    />
                  </div>
                  <div>
                    <FieldLabel label="Annual Income (₹)" required />
                    <input
                      type="number"
                      min={0}
                      value={form.AnnualIncome}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("AnnualIncome", e.target.value)}
                      placeholder="e.g. 1800000"
                      className={cn(inputClass("AnnualIncome"), "tabular-nums")}
                    />
                    {errs.AnnualIncome && <p className="text-[0.6875rem] text-destructive mt-1">{errs.AnnualIncome}</p>}
                  </div>
                </div>
              </section>

              {/* Section 3: Initial Instrument & Notes */}
              <section className="rounded-xl border border-border bg-card p-4 space-y-3.5">
                <div className="flex items-center gap-2 border-b border-border pb-2.5">
                  <Building2 size={15} className="text-primary" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-foreground">Initial Instrument &amp; Notes</h3>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <FieldLabel label="Cheque / DD No." />
                    <input
                      value={form.ChequeNo}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("ChequeNo", e.target.value)}
                      placeholder="Optional"
                      className={inputClass("ChequeNo")}
                    />
                  </div>
                  <div>
                    <FieldLabel label="Cheque Date" />
                    <input
                      type="date"
                      value={form.ChequeDate}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("ChequeDate", e.target.value)}
                      className={inputClass("ChequeDate")}
                    />
                  </div>
                  <div>
                    <FieldLabel label="UTR / Transaction Ref" />
                    <input
                      value={form.TransactionRef}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("TransactionRef", e.target.value)}
                      placeholder="NEFT / RTGS / UPI ref"
                      className={inputClass("TransactionRef")}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <FieldLabel label="Internal Notes" />
                    <textarea
                      rows={2}
                      value={form.Notes}
                      disabled={uiLocked || isLegalWorkStarted}
                      onChange={(e) => setField("Notes", e.target.value)}
                      placeholder="Any bank verification notes or co-applicant KYC remarks…"
                      className={cn(
                        "w-full rounded-lg border border-border bg-card px-3 py-2 text-xs text-foreground outline-none focus:border-primary",
                        (uiLocked || isLegalWorkStarted) && "bg-muted/50 text-muted-foreground cursor-default",
                      )}
                    />
                  </div>
                </div>
              </section>
            </>
          )}
        </div>

        <div className="px-6 py-4 border-t border-border bg-card sticky bottom-0 flex flex-wrap items-center justify-between gap-3">
          <span className="text-[0.6875rem] text-muted-foreground">
            {saved?.Id ? "Partial saves are allowed anytime — all 9 starred fields mark KYC complete." : "No bank record saved yet for this booking."}
          </span>
          <div className="flex items-center gap-2 ml-auto">
            <button type="button" onClick={onClose} className={GRID_BTN}>
              {uiLocked ? "Close" : "Cancel"}
            </button>
            {uiLocked && canEdit && (
              <button type="button" onClick={() => setIsUnlocked(true)} className={GRID_BTN_BRAND}>
                <Pencil size={13} />
                Edit details
              </button>
            )}
            {!uiLocked && (
              <button type="button" disabled={saving || loading} onClick={handleSave} className={GRID_BTN_BRAND}>
                {saving && <Loader2 size={13} className="animate-spin" />}
                Save details
              </button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const CrmCustomerBankDetails: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const bkgFilter = searchParams.get("bookingId");
  const qc = useQueryClient();

  const [cpb, setCpb] = useState<CrmCompanyProjectBlockValue>({ companyId: "", projectId: "", blockId: "" });
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("All");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<CrmSort>({ key: "BookingNo", dir: "desc" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [activeRow, setActiveRow] = useState<BankDetailRow | null>(null);

  const { data: rows = [], isLoading, isFetching, isError, error, refetch } = useQuery({
    queryKey: ["crm-bank-details-list", cpb],
    queryFn: () => fetchList(cpb),
    staleTime: 20_000,
  });

  useEffect(() => {
    if (!bkgFilter || !rows.length) return;
    const hit = rows.find((r) => String(r.BookingId) === bkgFilter);
    if (hit) setActiveRow(hit);
  }, [bkgFilter, rows]);

  useEffect(() => {
    setPage(1);
  }, [cpb, statusFilter, search, sort]);

  const counts = useMemo(() => {
    let pending = 0;
    let complete = 0;
    let welcomedPending = 0;
    let selfFunded = 0;
    let loan = 0;
    for (const r of rows) {
      if (r.IsComplete) complete++;
      else {
        pending++;
        if (r.LastCallOutcome === "Welcomed") welcomedPending++;
      }
      if (r.FinancingType === "LoanFinanced") loan++;
      else if (r.FinancingType === "SelfFunded") selfFunded++;
    }
    return { all: rows.length, pending, complete, welcomedPending, selfFunded, loan };
  }, [rows]);

  const pct = counts.all ? Math.round((counts.complete / counts.all) * 100) : 0;

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (statusFilter === "Pending" && r.IsComplete) return false;
      if (statusFilter === "Complete" && !r.IsComplete) return false;
      if (!q) return true;
      return [r.BookingNo, r.ApplicantName, r.Mobile, r.ProjectName, r.UnitNo, r.BankName, r.PanNo]
        .some((v) => String(v || "").toLowerCase().includes(q));
    });
    const dir = sort.dir === "asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (sort.key) {
        case "ApplicantName":
          return String(a.ApplicantName || "").localeCompare(String(b.ApplicantName || "")) * dir;
        case "ProjectName":
          return String(a.ProjectName || "").localeCompare(String(b.ProjectName || "")) * dir;
        case "FinancingType":
          return String(a.FinancingType || "").localeCompare(String(b.FinancingType || "")) * dir;
        case "LastCallOutcome":
          return String(a.LastCallOutcome || "").localeCompare(String(b.LastCallOutcome || "")) * dir;
        case "IsComplete":
          return ((a.IsComplete ? 1 : 0) - (b.IsComplete ? 1 : 0)) * dir;
        case "BookingNo":
        default:
          return String(a.BookingNo || "").localeCompare(String(b.BookingNo || "")) * dir;
      }
    });
  }, [rows, statusFilter, search, sort]);

  const pagedRows = useMemo(() => {
    const start = (page - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, page, pageSize]);

  const toggleSort = (key: string) => {
    setSort((prev) => (prev.key === key ? { key, dir: prev.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  };

  const columns: GridCol<BankDetailRow>[] = useMemo(
    () => [
      {
        id: "booking",
        label: "Booking",
        sortKey: "BookingNo",
        csv: (r) => r.BookingNo || "",
        cell: (r) => (
          <div>
            <div className="font-mono text-xs font-semibold text-foreground">{r.BookingNo}</div>
            <div className="text-[0.6875rem] text-muted-foreground mt-0.5">{r.BookingStatus || "Approved"}</div>
          </div>
        ),
      },
      {
        id: "customer",
        label: "Customer",
        sortKey: "ApplicantName",
        csv: (r) => `${r.ApplicantName || ""}${r.Mobile ? ` (${r.Mobile})` : ""}`,
        cell: (r) => (
          <div>
            <div className="font-medium text-foreground">
              <ApplicantNames
                applicationId={r.ApplicationId ?? undefined}
                name={r.ApplicantName ? personName(r.ApplicantName) : "—"}
              />
            </div>
            {r.Mobile && <div className="text-[0.6875rem] text-muted-foreground tabular-nums mt-0.5">{r.Mobile}</div>}
          </div>
        ),
      },
      {
        id: "projectUnit",
        label: "Project / Unit",
        sortKey: "ProjectName",
        csv: (r) => [r.ProjectName, r.UnitNo].filter(Boolean).join(" · "),
        cell: (r) => (
          <div className="text-xs">
            <span className="font-medium text-foreground">{r.ProjectName || "—"}</span>
            {r.UnitNo && <span className="text-muted-foreground"> · {r.UnitNo}</span>}
          </div>
        ),
      },
      {
        id: "financing",
        label: "Financing",
        sortKey: "FinancingType",
        csv: (r) => (r.FinancingType === "LoanFinanced" ? "Home Loan" : r.FinancingType === "SelfFunded" ? "Self-Funded" : "Not Set"),
        cell: (r) =>
          r.FinancingType === "LoanFinanced" ? (
            <GridStatusPill status="Sent" label="Home Loan" />
          ) : r.FinancingType === "SelfFunded" ? (
            <GridStatusPill status="Draft" label="Self-Funded" />
          ) : (
            <span className="text-xs text-muted-foreground">—</span>
          ),
      },
      {
        id: "welcomeCall",
        label: "Welcome call",
        sortKey: "LastCallOutcome",
        csv: (r) => (r.LastCallOutcome === "Welcomed" ? "Welcomed" : "Not yet"),
        cell: (r) =>
          r.LastCallOutcome === "Welcomed" ? (
            <GridStatusPill status="Approved" label="Welcomed" />
          ) : (
            <GridStatusPill status="Pending" label="Not yet" />
          ),
      },
      {
        id: "kyc",
        label: "Bank & KYC",
        sortKey: "IsComplete",
        csv: (r) => (r.IsComplete ? "Complete" : "Pending"),
        cell: (r) => (
          <GridStatusPill
            status={r.IsComplete ? "Approved" : "Pending"}
            label={r.IsComplete ? "Complete" : "Pending"}
          />
        ),
      },
      {
        id: "actions",
        label: "",
        locked: true,
        align: "right",
        cell: (r) => (
          <div onClick={(e) => e.stopPropagation()}>
            <CrmRowMenu
              items={[
                {
                  label: r.BankDetailId ? "Edit Bank & KYC" : "Capture Bank & KYC",
                  icon: Landmark,
                  onClick: () => setActiveRow(r),
                },
                {
                  label: "Open Welcome Call",
                  icon: PhoneCall,
                  onClick: () => navigate(`/crm/welcome-calls?bookingId=${r.BookingId}`),
                },
                {
                  label: "View Booking",
                  icon: ExternalLink,
                  onClick: () => navigate(`/crm/bookings?bookingId=${r.BookingId}`),
                },
              ]}
            />
          </div>
        ),
      },
    ],
    [navigate],
  );

  const [prefs, setPrefs] = useGridPrefs("crm-customer-bank-details", columns);

  return (
    <div className="p-4 sm:p-6 max-w-[1400px] mx-auto space-y-5">
      <Breadcrumbs items={[{ label: "CRM" }, { label: "Customer Bank Details" }]} />

      <MoneyBand
        eyebrow="CRM · Buyers & Bookings"
        title="Customer Bank Details"
        sub="Bank, identity, income and financing for each approved booking, captured before the agreement is prepared."
        actions={
          <button
            type="button"
            onClick={() => refetch()}
            disabled={isFetching}
            className={GRID_BTN}
            aria-label="Refresh bank details"
          >
            <RefreshCw size={13} className={isFetching ? "animate-spin" : ""} />
            Refresh
          </button>
        }
        lead={counts.all ? `${pct}%` : "—"}
        leadNote={
          counts.all === 0
            ? "No approved bookings in the current filter."
            : counts.pending > 0
              ? `${counts.pending} booking${counts.pending === 1 ? "" : "s"} pending KYC · ${counts.welcomedPending} already welcomed`
              : "Every approved booking has complete Bank & KYC on file."
        }
        bar={
          <StepBar
            onDark
            steps={[
              { label: "Approved", state: counts.all > 0 ? "done" : "off" },
              { label: "Welcomed", state: counts.welcomedPending > 0 || counts.complete > 0 ? "done" : counts.all > 0 ? "active" : "off" },
              { label: "KYC Complete", state: counts.all > 0 && counts.pending === 0 ? "done" : counts.complete > 0 ? "active" : "off" },
            ]}
          />
        }
        figures={[
          {
            label: "Approved bookings",
            value: counts.all.toLocaleString("en-IN"),
            note: "Under active filters",
            dot: BAND_DOT.notDue,
          },
          {
            label: "KYC pending",
            value: counts.pending.toLocaleString("en-IN"),
            note: `${counts.welcomedPending} already welcomed`,
            dot: BAND_DOT.overdue,
            alert: counts.pending > 0,
          },
          {
            label: "KYC complete",
            value: counts.complete.toLocaleString("en-IN"),
            note: "Ready for agreement",
            dot: BAND_DOT.collected,
          },
          {
            label: "Self / Loan",
            value: `${counts.selfFunded} / ${counts.loan}`,
            note: "Financing mix",
            dot: BAND_DOT.finance,
          },
        ]}
      />

      <div className={GRID_CARD}>
        <GridTabs
          label="Bank & KYC status"
          active={statusFilter}
          onChange={(k) => setStatusFilter(k as StatusFilter)}
          tabs={[
            { key: "All", label: "All", count: counts.all },
            { key: "Pending", label: "Pending", count: counts.pending },
            { key: "Complete", label: "Complete", count: counts.complete },
          ]}
        />

        <div className="px-4 py-3 border-b border-border flex flex-wrap items-center gap-2.5">
          <GridSearch
            value={search}
            onChange={setSearch}
            placeholder="Search customer, mobile, booking or project…"
          />
          <CrmCompanyProjectBlockFilter value={cpb} onChange={setCpb} />
          <div className="ml-auto flex items-center gap-2">
            <GridColumnChooser cols={columns} prefs={prefs} onChange={setPrefs} />
            <button
              type="button"
              onClick={() => exportGrid(filtered, columns, "customer-bank-details.csv")}
              disabled={!filtered.length}
              className={GRID_BTN}
            >
              <Download size={13} />
              Export
            </button>
          </div>
        </div>

        <CrmGrid
          cols={columns}
          prefs={prefs}
          onPrefs={setPrefs}
          rows={pagedRows}
          rowKey={(r) => r.BookingId}
          loading={isLoading}
          fetching={isFetching}
          error={isError ? (error as Error)?.message || "Couldn't load bank details" : null}
          onRetry={() => refetch()}
          sort={sort}
          onSort={toggleSort}
          onRowClick={(r) => setActiveRow(r)}
          activeKey={activeRow?.BookingId ?? null}
          page={page}
          pageSize={pageSize}
          total={filtered.length}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
          empty={
            search || statusFilter !== "All" || cpb.companyId || cpb.projectId || cpb.blockId
              ? "No approved bookings match the active filters."
              : "No approved bookings yet."
          }
          mobileCardRenderer={(r) => (
            <button
              type="button"
              onClick={() => setActiveRow(r)}
              className="w-full text-left rounded-xl border border-border bg-card p-4 space-y-2.5 hover:border-primary/40 transition-colors"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="font-mono text-xs font-semibold text-primary">{r.BookingNo}</div>
                  <div className="font-medium text-sm text-foreground mt-0.5">
                    {r.ApplicantName ? personName(r.ApplicantName) : "—"}
                  </div>
                </div>
                <GridStatusPill status={r.IsComplete ? "Approved" : "Pending"} label={r.IsComplete ? "Complete" : "Pending"} />
              </div>
              <div className="text-xs text-muted-foreground">
                {r.ProjectName || "—"}
                {r.UnitNo ? ` · ${r.UnitNo}` : ""}
                {r.Mobile ? ` · ${r.Mobile}` : ""}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {r.FinancingType === "LoanFinanced" ? (
                  <GridStatusPill status="Sent" label="Home Loan" />
                ) : r.FinancingType === "SelfFunded" ? (
                  <GridStatusPill status="Draft" label="Self-Funded" />
                ) : null}
                <GridStatusPill
                  status={r.LastCallOutcome === "Welcomed" ? "Approved" : "Pending"}
                  label={r.LastCallOutcome === "Welcomed" ? "Welcomed" : "Welcome Pending"}
                />
              </div>
            </button>
          )}
        />
      </div>

      {activeRow && (
        <BankDetailDialog
          row={activeRow}
          onClose={() => {
            setActiveRow(null);
            if (bkgFilter) navigate("/crm/customer-bank-details", { replace: true });
          }}
          onSaved={() => qc.invalidateQueries({ queryKey: ["crm-bank-details-list"] })}
        />
      )}
    </div>
  );
};

export default CrmCustomerBankDetails;
