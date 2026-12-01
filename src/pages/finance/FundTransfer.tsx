import React from "react";
import { useState, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { SheetShell, SheetMark, statusTone } from "@/components/sheet/Sheet";
import { preventEnterSubmit, wasPageReloaded } from "@/hooks/useDraftForm";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  Plus, ArrowLeftRight, Landmark, Loader2, RefreshCw,
  CheckCircle2, Clock, FileText, AlertCircle, Search, X, ExternalLink,
  Calendar, ShieldCheck, Wallet, BookOpen, Hash, CalendarDays, ChevronDown,
  AlertTriangle, Info, CalendarClock, Pencil, FilePenLine,
} from "lucide-react";
import { useAmendMode } from "@/components/amendment/useAmendMode";
import {
  getFundTransfers,
  getFundTransfer,
  createFundTransfer,
  updateFundTransfer,
  getFundTransferPosting,
  updateFundTransferRemarks,
  type FundTransferSummary,
  type FundTransferDetail,
  type FundTransferType,
  type FundTransferMode,
  type FundTransferPosting,
} from "@/api/fundTransferApi";
import { getEnterpriseOptions } from "@/api/enterpriseApi";
import { getBanks, type BankRecord } from "@/api/bankMasterApi";
import { fetchChequeLots, fetchChequeNumbers } from "@/pages/finance/payment/api";
import type { ChequeLot } from "@/pages/finance/payment/types";
import { formatINR } from "@/utils/formatCurrency";
import { usePageRights } from "@/hooks/usePageRights";
import { ExportMenu } from "@/components/ExportMenu";
import type { ExportColumn } from "@/lib/export";
import { useAuth } from "@/contexts/AuthContext";
import { DateInput } from "@/components/ui/date-input";
import { chequeLotRange } from "./payment/chequeLotRange";

import { isPrivilegedRole } from "@/contexts/auth.utils";
const PAYMENT_MODES: FundTransferMode[] = ["Cash", "Cheque", "Post-Dated Cheque", "NEFT", "UPI", "RTGS", "IMPS", "Card"];
const CHEQUE_MODES: FundTransferMode[] = ["Cheque", "Post-Dated Cheque"];
const DIGITAL_MODES: FundTransferMode[] = ["NEFT", "UPI", "RTGS", "IMPS", "Card"];
const DIGITAL_REF_LABEL: Record<string, string> = {
  NEFT: "NEFT UTR Number",
  UPI: "UPI Transaction ID",
  RTGS: "RTGS UTR Number",
  IMPS: "IMPS Reference No.",
  Card: "Card Reference / Auth Code",
};

function StatusBadge({ status }: { status: string }) {
  return <SheetMark text={status || "—"} tone={statusTone(status || "")} />;
}

function TypeBadge({ type }: { type: FundTransferType }) {
  return (
    <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
      {type === "Inter" ? "Inter-company · loan" : "Intra-company"}
    </span>
  );
}

// The money's path, drawn the way the page draws everything else: the account it leaves and the account it enters,
// each in an inked box, joined by an arrow that carries the amount. The arrow is dashed for an inter-company
// transfer (a loan). Side by side on a wide screen, stacked on a narrow one. `compact` is the one-line form used
// on the phone cards.
function MoneyPath({
  sourceLabel,
  destLabel,
  sourceSub,
  destSub,
  amount,
  type,
  compact = false,
}: {
  sourceLabel: string;
  destLabel: string;
  sourceSub?: string | null;
  destSub?: string | null;
  amount?: string;
  type: FundTransferType;
  compact?: boolean;
}) {
  const dashed = type === "Inter";
  const ink = "hsl(var(--foreground))";

  if (compact) {
    return (
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-2">
        <div className="min-w-0">
          <p className="text-[0.8125rem] font-semibold text-foreground truncate">{sourceLabel}</p>
          {sourceSub && <p className="text-[0.6875rem] text-muted-foreground truncate">{sourceSub}</p>}
        </div>
        <svg width="34" height="14" viewBox="0 0 34 14" aria-hidden="true" className="mt-1 shrink-0">
          <line x1="0" y1="7" x2="26" y2="7" stroke={ink} strokeWidth="1.2" strokeDasharray={dashed ? "4 3" : undefined} />
          <path d="M25 2.5 L33 7 L25 11.5 Z" fill={ink} />
        </svg>
        <div className="min-w-0">
          <p className="text-[0.8125rem] font-semibold text-foreground truncate">{destLabel}</p>
          {destSub && <p className="text-[0.6875rem] text-muted-foreground truncate">{destSub}</p>}
        </div>
      </div>
    );
  }

  const Account = ({ tag, name, sub }: { tag: string; name: string; sub?: string | null }) => (
    <div className="min-w-0 px-3.5 py-3" style={{ border: `1px solid ${ink}`, background: "hsl(var(--card))" }}>
      <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{tag}</p>
      <p className="text-sm font-semibold text-foreground mt-1.5 break-words">{name}</p>
      {sub && <p className="text-[0.6875rem] text-muted-foreground mt-0.5 break-words">{sub}</p>}
    </div>
  );

  return (
    <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(110px,0.9fr)_minmax(0,1fr)] items-stretch gap-0">
      <Account tag="From" name={sourceLabel} sub={sourceSub} />

      {/* wide: a horizontal arrow with the amount written above it */}
      <div className="hidden md:flex flex-col justify-center px-2">
        <p className="font-heading text-[0.75rem] font-semibold tabular-nums text-foreground text-center whitespace-nowrap mb-1 min-h-[1.1em]">{amount ?? ""}</p>
        <div className="flex items-center">
          <span className="flex-1" style={{ borderTop: `1.2px ${dashed ? "dashed" : "solid"} ${ink}` }} />
          <svg width="9" height="10" viewBox="0 0 9 10" aria-hidden="true" className="shrink-0"><path d="M0 0 L9 5 L0 10 Z" fill={ink} /></svg>
        </div>
        <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground text-center mt-1.5">{dashed ? "as a loan" : "transfer"}</p>
      </div>

      {/* narrow: the same arrow, pointing down */}
      <div className="md:hidden flex items-center gap-3 pl-5 py-1">
        <div className="flex flex-col items-center">
          <span style={{ height: 18, borderLeft: `1.2px ${dashed ? "dashed" : "solid"} ${ink}` }} />
          <svg width="10" height="9" viewBox="0 0 10 9" aria-hidden="true"><path d="M0 0 L10 0 L5 9 Z" fill={ink} /></svg>
        </div>
        {amount && <span className="font-heading text-[0.75rem] font-semibold tabular-nums text-foreground">{amount}</span>}
      </div>

      <Account tag="To" name={destLabel} sub={destSub} />
    </div>
  );
}

// An Inter-Company transfer creates a real dbo.LoanSanction record on
// approval (see postFundTransferApproval in generalLedger.js) — this links
// straight into the Loan Sanction module's own deep-link support
// ("/loan/sanction?view=<id>"), the same pattern the Reminder Bell uses,
// rather than duplicating any loan-balance/ledger UI here.
function LoanLink({ loanId, loanNo, status }: { loanId: number; loanNo: string | null; status: string | null }) {
  const navigate = useNavigate();
  return (
    <button
      onClick={(e) => { e.stopPropagation(); navigate(`/loan/sanction?view=${loanId}`); }}
      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-border bg-muted/60 text-[0.625rem] font-heading tabular-nums text-foreground hover:bg-primary/10 transition-colors"
      title="Open in Loan Sanction"
    >
      <Landmark size={9} /> {loanNo || `LN-${loanId}`}{status ? ` · ${status}` : ""} <ExternalLink size={9} />
    </button>
  );
}

// Read-only detail view — approval now happens exclusively through the
// Approval Inbox (see MODULE_CONFIG in src/pages/admin/ApprovalInbox.tsx),
// so this is purely informational: full party/bank breakdown, GL posting
// confirmation, and a link out to the linked loan if there is one.
const fmtExportDate = (v: unknown) => (v ? new Date(String(v)).toLocaleDateString("en-IN") : "");

const FT_EXPORT_COLUMNS: ExportColumn[] = [
  { header: "Doc No", accessor: "DocNo" },
  { header: "Transfer Date", accessor: (r) => fmtExportDate(r.TransferDate) },
  { header: "Type", accessor: (r) => (r.TransferType === "Inter" ? "Inter-Company" : "Intra-Company") },
  { header: "Source Company", accessor: "SourceCompanyName" },
  { header: "Source Bank", accessor: "SourceBankName" },
  { header: "Destination Company", accessor: "DestinationCompanyName" },
  { header: "Destination Bank", accessor: "DestinationBankName" },
  { header: "Amount", accessor: "Amount" },
  { header: "Mode", accessor: "Mode" },
  { header: "Cheque No", accessor: "ChequeNo" },
  { header: "Reference No", accessor: "DigitalRefNumber" },
  { header: "Linked Loan", accessor: "LinkedLoanNo" },
  { header: "Status", accessor: "Status" },
  { header: "Narration", accessor: "Narration" },
  { header: "Created By", accessor: (r) => r.CreatedByName || r.CreatedBy || "" },
  { header: "Created At", accessor: (r) => fmtExportDate(r.CreatedAt) },
];

function DetailRow({ label, value, mono = false }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="py-2.5 min-w-0" style={{ borderBottom: "1px solid hsl(var(--border) / 0.6)" }}>
      <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">{label}</p>
      <div className={cn("text-sm text-foreground mt-1 break-words", mono && "font-heading tabular-nums font-semibold")}>{value}</div>
    </div>
  );
}

// What saving an edit does to the transfer, by its current status.
const editTitle = (status: string) =>
  status === "Approved"
    ? "Edit (reverses its posting and reopens for approval)"
    : status === "Pending"
      ? "Edit (stays pending; approval restarts)"
      : "Edit";

function TransferDetailDialog({
  ftId,
  onClose,
  onUpdated,
  onEdit,
}: {
  ftId: number;
  onClose: () => void;
  onUpdated?: () => void;
  /** Open the full edit form for this transfer. */
  onEdit?: (detail: FundTransferDetail) => void;
}) {
  const [detail, setDetail] = useState<FundTransferDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const rights = usePageRights("fund-transfer");
  const [detailTab, setDetailTab] = useState<"details" | "posting">("details");
  const [posting, setPosting] = useState<FundTransferPosting | null>(null);
  const [postingLoading, setPostingLoading] = useState(false);

  // Remarks edit — allowed until Approved; after approval it's logged in Amendment.
  const [editingRemarks, setEditingRemarks] = useState(false);
  const [remarksDraft, setRemarksDraft] = useState("");
  const [savingRemarks, setSavingRemarks] = useState(false);
  // Approved transfers additionally need the post-approval right (same rule the
  // server enforces); admin-tier roles always have it.
  const { canDoAction, currentUser } = useAuth();
  const hasPostApproval =
    isPrivilegedRole(currentUser?.role) || canDoAction("fund-transfer", "post-approval");
  // Full edit: any field, any stage (an Approved one needs the post-approval right). A legacy
  // Inter-company transfer isn't editable here — that kind now lives in Loan Sanction.
  const canEditAll = (d: { Status: string; TransferType: string }) =>
    rights.canEdit && d.TransferType === "Intra" && (d.Status !== "Approved" || hasPostApproval);
  const canEditRemarks =
    rights.canEdit &&
    !!detail &&
    (["Draft", "Pending", "Rejected"].includes(detail.Status) || (detail.Status === "Approved" && hasPostApproval));

  const startEditRemarks = () => {
    setRemarksDraft(detail?.Narration || "");
    setEditingRemarks(true);
  };

  const saveRemarks = async () => {
    if (!detail) return;
    if (remarksDraft.trim() === (detail.Narration || "").trim()) {
      setEditingRemarks(false);
      return;
    }
    setSavingRemarks(true);
    try {
      const res = await updateFundTransferRemarks(ftId, remarksDraft);
      setDetail({ ...detail, Narration: remarksDraft.trim() || null });
      setEditingRemarks(false);
      toast.success(res.message);
      onUpdated?.();
    } catch (err: any) {
      toast.error(err?.message || "Couldn't update the remarks.");
    } finally {
      setSavingRemarks(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    getFundTransfer(ftId)
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch((err: any) => { if (!cancelled) toast.error(err?.message || "Couldn't load the transfer."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [ftId]);

  useEffect(() => {
    if (detailTab !== "posting" || posting) return;
    setPostingLoading(true);
    getFundTransferPosting(ftId)
      .then(setPosting)
      .catch((err: any) => toast.error(err?.message || "Couldn't load posting details."))
      .finally(() => setPostingLoading(false));
  }, [detailTab, ftId, posting]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sheet-frame max-w-xl p-0 gap-0 overflow-hidden" style={{ margin: 0 }}>
        <DialogHeader className="px-6 py-4" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
          <div className="flex items-end justify-between gap-3">
            <div className="min-w-0">
              <DialogDescription className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                Fund transfer{detail ? ` · ${detail.TransferType === "Inter" ? "inter-company, as a loan" : "intra-company"}` : ""}
              </DialogDescription>
              <DialogTitle className="font-heading text-lg font-bold tabular-nums tracking-tight mt-1">{detail?.DocNo || `FT-${ftId}`}</DialogTitle>
            </div>
            {detail && <StatusBadge status={detail.Status} />}
          </div>
        </DialogHeader>

        {!loading && detail && (
          <div className="flex items-center px-6" style={{ borderBottom: "1px solid hsl(var(--border))" }}>
            {(["details", "posting"] as const).map((tab) => (
              <button
                key={tab}
                onClick={() => setDetailTab(tab)}
                className={cn(
                  "px-4 py-2.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] border-b-2 -mb-px transition-colors",
                  detailTab === tab ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {tab === "posting" ? "Posting" : "Details"}
              </button>
            ))}
          </div>
        )}

        {loading || !detail ? (
          <div className="py-16 text-center">
            <Loader2 className="h-6 w-6 animate-spin inline text-muted-foreground" />
            <p className="text-sm text-muted-foreground mt-2">Loading…</p>
          </div>
        ) : detailTab === "posting" ? (
          <div className="px-6 py-5 space-y-4 max-h-[70vh] overflow-y-auto">
            <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-foreground">Journal entry</p>

            {postingLoading || !posting ? (
              <div className="border border-dashed border-foreground/40 py-10 text-center text-xs text-muted-foreground">
                Loading posting details…
              </div>
            ) : (
              <>
                {posting.vouchers.map((v, vi) => {
                  const totalDebit = v.rows.filter((r) => r.side === "debit").reduce((s, r) => s + r.amount, 0);
                  const totalCredit = v.rows.filter((r) => r.side === "credit").reduce((s, r) => s + r.amount, 0);
                  return (
                    <div key={vi} className="overflow-hidden bg-card" style={{ border: "1px solid hsl(var(--foreground))" }}>
                      <div className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-4 py-2.5 font-heading text-[0.5625rem] uppercase tracking-[0.12em] text-muted-foreground font-semibold gap-2" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
                        <span>
                          {v.companyName ? `${v.companyName} — ` : ""}Account
                          {v.jvNo ? ` · ${v.jvNo}` : ""}
                        </span>
                        <span className="text-right">Debit (₹)</span>
                        <span className="text-right">Credit (₹)</span>
                      </div>
                      {v.rows.map((row, ri) => (
                        <div key={ri} className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-4 py-3 border-b border-border/50 last:border-0 items-center gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className={cn("inline-block w-1.5 h-1.5 rounded-full flex-shrink-0", row.side === "debit" ? "bg-foreground" : "bg-destructive")} />
                            <span className="text-xs text-foreground truncate">{row.label}</span>
                          </div>
                          <span className="text-xs text-right font-heading tabular-nums text-foreground">
                            {row.side === "debit" ? formatINR(row.amount) : ""}
                          </span>
                          <span className="text-xs text-right font-heading tabular-nums text-destructive">
                            {row.side === "credit" ? formatINR(row.amount) : ""}
                          </span>
                        </div>
                      ))}
                      <div className="grid grid-cols-[minmax(0,2.5fr)_minmax(0,0.9fr)_minmax(0,0.9fr)] px-4 py-3 text-xs font-bold gap-2" style={{ borderTop: "2px solid hsl(var(--foreground))" }}>
                        <span className="font-heading uppercase tracking-[0.12em] text-muted-foreground text-[0.5625rem]">Total</span>
                        <span className="text-right text-foreground font-heading tabular-nums">{formatINR(totalDebit)}</span>
                        <span className="text-right text-destructive font-heading tabular-nums">{formatINR(totalCredit)}</span>
                      </div>
                    </div>
                  );
                })}

                {posting.isPosted ? (
                  <p className="flex items-center gap-2 text-xs text-foreground">
                    <SheetMark text="Posted" tone="done" /> Posted to the General Ledger. The entries show in the Trial Balance.
                  </p>
                ) : (
                  <div className="flex items-start gap-2 text-xs text-muted-foreground">
                    <span className="mt-0.5"><SheetMark text="Preview" tone="waiting" /></span>
                    <p>
                      Not yet posted — this is a preview of what will post once the transfer is Approved.
                      {posting.transferType === "Inter" && " Inter-company transfers post two vouchers, one per company."}
                    </p>
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="px-6 py-5 space-y-5 max-h-[70vh] overflow-y-auto">
            <div>
              <MoneyPath
                sourceLabel={detail.SourceBankName || "—"}
                sourceSub={detail.SourceCompanyName}
                destLabel={detail.DestinationBankName || "—"}
                destSub={detail.DestinationCompanyName}
                amount={formatINR(detail.Amount || 0)}
                type={detail.TransferType}
              />
            </div>

            {detail.TransferType === "Inter" && detail.LinkedLoanId && (
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5" style={{ border: "1px dashed hsl(var(--foreground))" }}>
                <span className="text-xs text-muted-foreground">Booked as an inter-company loan</span>
                <LoanLink loanId={detail.LinkedLoanId} loanNo={detail.LinkedLoanNo} status={detail.LinkedLoanStatus} />
              </div>
            )}

            <div className="grid grid-cols-2 gap-x-6">
              <DetailRow label="Amount" value={formatINR(detail.Amount || 0)} mono />
              <DetailRow label="Transfer date" value={fmtDate(detail.TransferDate)} />
              <DetailRow label="Paid by" value={detail.Mode || "—"} />
              {(detail.Mode === "Cheque" || detail.Mode === "Post-Dated Cheque") ? (
                <>
                  <DetailRow label="Cheque no." value={detail.ChequeNo || "—"} mono />
                  <DetailRow label="Cheque lot" value={detail.ChequeLotNumber || "—"} mono />
                  <DetailRow label="Cheque date" value={fmtDate(detail.ChequeDate)} />
                </>
              ) : detail.Mode && detail.Mode !== "Cash" && detail.DigitalRefNumber ? (
                <DetailRow label="Reference no." value={detail.DigitalRefNumber} mono />
              ) : null}
              <DetailRow label="Created by" value={detail.CreatedByName || detail.CreatedBy || "—"} />
              <DetailRow label="Created on" value={fmtDate(detail.CreatedAt)} />
              <DetailRow
                label="Ledger"
                value={
                  detail.Status === "Approved"
                    ? <SheetMark text={detail.PostedToGL ? "Posted" : "Not posted"} tone={detail.PostedToGL ? "done" : "stopped"} />
                    : <span className="text-muted-foreground">Posts once approved</span>
                }
              />
            </div>

            <div>
              <div className="py-1">
                <div className="flex items-center justify-between gap-4">
                  <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground shrink-0">Narration / remarks</span>
                  {canEditRemarks && !editingRemarks && (
                    <button
                      onClick={startEditRemarks}
                      className="inline-flex items-center gap-1 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-foreground underline underline-offset-2"
                    >
                      <Pencil size={11} /> {detail.Narration ? "Edit" : "Add"}
                    </button>
                  )}
                </div>
                {editingRemarks ? (
                  <div className="mt-2 space-y-2">
                    <textarea
                      autoFocus
                      rows={3}
                      maxLength={500}
                      value={remarksDraft}
                      onChange={(e) => setRemarksDraft(e.target.value)}
                      placeholder="Add remarks or notes for this transfer"
                      className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-primary/30"
                    />
                    {detail.Status === "Approved" && (
                      <p className="flex items-start gap-1.5 text-[0.6875rem] text-amber-700 dark:text-amber-400">
                        <Info size={12} className="mt-px shrink-0" />
                        This transfer is approved — the change will be recorded in Finance → Amendment.
                      </p>
                    )}
                    <div className="flex items-center justify-between">
                      <span className="text-[0.625rem] text-muted-foreground">{remarksDraft.length}/500</span>
                      <div className="flex items-center gap-2">
                        <Button variant="ghost" size="sm" onClick={() => setEditingRemarks(false)} disabled={savingRemarks}>Cancel</Button>
                        <Button size="sm" onClick={saveRemarks} disabled={savingRemarks}>
                          {savingRemarks && <Loader2 size={13} className="animate-spin mr-1.5" />}
                          Save
                        </Button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="mt-1 text-sm text-foreground whitespace-pre-wrap break-words">
                    {detail.Narration || <span className="text-muted-foreground">—</span>}
                  </p>
                )}
              </div>
            </div>
          </div>
        )}

        <DialogFooter className="px-6 py-3.5 flex items-center justify-between sm:justify-between" style={{ borderTop: "1px solid hsl(var(--foreground))" }}>
          {detail && onEdit && canEditAll(detail) && (
            <button
              onClick={() => onEdit(detail)}
              title={editTitle(detail.Status)}
              className="flex items-center gap-1.5 px-4 py-2 border border-foreground font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-foreground hover:bg-primary/10 transition-colors"
            >
              <Pencil size={13} /> Edit
            </button>
          )}
          <button
            onClick={onClose}
            className="px-4 py-2 bg-foreground text-card border border-foreground font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] hover:bg-foreground/85 transition-colors ml-auto"
          >
            Close
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// Compact Mode chip for the register/detail views — shows the mode plus
// whichever settlement detail is most useful at a glance (cheque no. for
// Cheque/PDC, the reference number for digital modes).
function ModeChip({
  mode,
  chequeNo,
  digitalRefNumber,
}: {
  mode: string | null;
  chequeNo?: string | null;
  digitalRefNumber?: string | null;
}) {
  if (!mode) return <span className="text-muted-foreground text-xs">—</span>;
  const isCheque = mode === "Cheque" || mode === "Post-Dated Cheque";
  const ref = isCheque ? (chequeNo ? `Chq #${chequeNo}` : "") : digitalRefNumber || "";
  return (
    <span className="inline-flex items-baseline gap-2">
      <span className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{mode}</span>
      {ref && <span className="font-heading text-[0.6875rem] font-semibold tabular-nums text-foreground truncate max-w-[130px]" title={ref}>{ref}</span>}
    </span>
  );
}

function fmtDate(d?: string | null) {
  if (!d) return "—";
  return new Date(d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

function bankLabel(b: BankRecord) {
  const acct = b.BAccountNumber ? ` — ${b.BAccountNumber}` : "";
  const company = b.BCompanyName ? ` (${b.BCompanyName})` : "";
  return `${b.BName || `Bank #${b.BId}`}${acct}${company}`;
}

export default function FundTransfer() {
  const rights = usePageRights("fund-transfer");
  const [transfers, setTransfers] = useState<FundTransferSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<FundTransferType | null>(null);

  const [companies, setCompanies] = useState<{ id: number; label: string }[]>([]);
  const [banks, setBanks] = useState<BankRecord[]>([]);

  const [dialogOpen, setDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [transferType, setTransferType] = useState<FundTransferType>("Intra");
  const [transferDate, setTransferDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [sourceCompanyId, setSourceCompanyId] = useState("");
  const [destCompanyId, setDestCompanyId] = useState("");
  const [sourceBankId, setSourceBankId] = useState("");
  const [destBankId, setDestBankId] = useState("");
  const [amount, setAmount] = useState("");
  const [narration, setNarration] = useState("");

  // Payment Mode — mirrors the Payment page's own Mode workflow (Cash /
  // Cheque / PDC / NEFT / UPI / RTGS / IMPS / Card), because the source
  // bank leaving the money is a real bank account and the mode of
  // settlement (which cheque leaf, which UTR) is exactly as relevant here
  // as it is on a Payment.
  const [mode, setMode] = useState<FundTransferMode | "">("");
  const [chequeLots, setChequeLots] = useState<ChequeLot[]>([]);
  const [loadingLots, setLoadingLots] = useState(false);
  const [chequeLotId, setChequeLotId] = useState<number | null>(null);
  const [chequeLotNumber, setChequeLotNumber] = useState("");
  const [chequeNumbers, setChequeNumbers] = useState<{ number: string; used: boolean; bounced: boolean }[]>([]);
  const [loadingCheques, setLoadingCheques] = useState(false);
  const [chequeNo, setChequeNo] = useState("");
  const [chequeDate, setChequeDate] = useState("");
  const [validatingCheque, setValidatingCheque] = useState(false);
  const [digitalRefNumber, setDigitalRefNumber] = useState("");

  const [selectedFTId, setSelectedFTId] = useState<number | null>(null);
  // Editing an existing transfer reuses the New dialog; editingId set means submit() updates it.
  const [editingId, setEditingId] = useState<number | null>(null);
  // The cheque this transfer already holds — its own leaf must stay selectable while editing.
  const [heldCheque, setHeldCheque] = useState<{ lotId: number | null; no: string } | null>(null);
  const { canDoAction: pageCanDoAction, currentUser: pageUser } = useAuth();
  const pageHasPostApproval =
    isPrivilegedRole(pageUser?.role) || pageCanDoAction("fund-transfer", "post-approval");
  const canEditRow = (t: { Status: string; TransferType: string }) =>
    rights.canEdit && t.TransferType === "Intra" && (t.Status !== "Approved" || pageHasPostApproval);
  const startEditById = async (id: number) => {
    try {
      startEdit(await getFundTransfer(id));
    } catch (err: any) {
      toast.error(err?.message || "Couldn't load the transfer.");
    }
  };

  const isChequeMode = CHEQUE_MODES.includes(mode as FundTransferMode);
  const isDigitalMode = DIGITAL_MODES.includes(mode as FundTransferMode);
  const isPostDated = mode === "Post-Dated Cheque";

  // The cheque book being drawn from belongs to the SOURCE bank — that's
  // the account the money (and the physical cheque) actually leaves from.
  useEffect(() => {
    if (!isChequeMode || !sourceBankId) { setChequeLots([]); return; }
    setLoadingLots(true);
    fetchChequeLots(parseInt(sourceBankId, 10))
      .then((lots) => {
        setChequeLots(lots);
        if (lots.length > 0 && !chequeLotId) {
          setChequeLotId(lots[0].CId);
          setChequeLotNumber(lots[0].ChequeLotNumber);
          setChequeNo("");
        }
      })
      .catch(() => setChequeLots([]))
      .finally(() => setLoadingLots(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isChequeMode, sourceBankId]);

  useEffect(() => {
    if (!chequeLotId) { setChequeNumbers([]); return; }
    setLoadingCheques(true);
    fetchChequeNumbers(chequeLotId)
      .then(setChequeNumbers)
      .catch(() => setChequeNumbers([]))
      .finally(() => setLoadingCheques(false));
  }, [chequeLotId]);

  // Banks are tagged to a company by name (BankRecord.BCompanyName), not a
  // numeric FK — resolve the selected company's label and match against
  // that, same as Payment.tsx would need to but doesn't do today. Only
  // show banks actually belonging to whichever company is picked on that
  // side, instead of every active bank regardless of company.
  const sourceCompanyLabel = companies.find((c) => String(c.id) === sourceCompanyId)?.label;
  const destCompanyLabel = companies.find((c) => String(c.id) === destCompanyId)?.label;
  const sourceBanksForCompany = sourceCompanyId
    ? banks.filter((b) => b.BCompanyName === sourceCompanyLabel)
    : banks;
  const destBanksForCompany = (destCompanyId ? banks.filter((b) => b.BCompanyName === destCompanyLabel) : banks)
    .filter((b) => String(b.BId) !== sourceBankId);

  // Drop a bank selection that no longer belongs to its (now-changed) company.
  useEffect(() => {
    if (sourceBankId && !sourceBanksForCompany.some((b) => String(b.BId) === sourceBankId)) {
      setSourceBankId("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceCompanyId]);
  useEffect(() => {
    if (destBankId && !destBanksForCompany.some((b) => String(b.BId) === destBankId)) {
      setDestBankId("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destCompanyId]);

  const activeLot = chequeLots.find((l) => l.CId === chequeLotId) ?? null;
  const availableCheques = chequeNumbers.filter(
    (c) =>
      (!c.used && !c.bounced) ||
      (heldCheque && c.number === heldCheque.no && chequeLotId === heldCheque.lotId),
  );

  const handleLotSelect = (lotIdStr: string) => {
    const lotId = Number(lotIdStr);
    const lot = chequeLots.find((l) => l.CId === lotId);
    if (!lot) return;
    setChequeLotId(lot.CId);
    setChequeLotNumber(lot.ChequeLotNumber);
    setChequeNo("");
  };

  const handleChequeSelect = (num: string) => {
    setChequeNo(num);
    if (!num || !chequeLotId) return;
    setValidatingCheque(true);
    // Cheque leaf is deducted by the server on form submit, not on selection.
    // Calling deductChequeFromLot here would permanently mark the leaf as used
    // even if the user cancels or changes payment mode.
    setValidatingCheque(false);
  };

  const load = async () => {
    setLoading(true);
    try {
      const data = await getFundTransfers();
      setTransfers(data);
    } catch (err: any) {
      toast.error(err?.message || "Couldn't load the fund transfers.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
    getEnterpriseOptions(undefined, "C")
      .then((rows) => setCompanies(rows.map((r) => ({ id: r.id, label: r.label }))))
      .catch(() => setCompanies([]));
    getBanks()
      .then((rows) => setBanks(rows.filter((b) => b.BStatus)))
      .catch(() => setBanks([]));
  }, []);

  // Intra-company: destination company is always the same as source — the
  // whole point is moving cash between two of the SAME company's banks.
  // Switching type resets whichever destination fields no longer apply,
  // rather than leaving a stale selection from a previous mode behind.
  useEffect(() => {
    if (transferType === "Intra") {
      setDestCompanyId(sourceCompanyId);
      setDestBankId("");
    } else {
      setDestCompanyId("");
      setDestBankId("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transferType]);

  useEffect(() => {
    if (transferType === "Intra") setDestCompanyId(sourceCompanyId);
  }, [sourceCompanyId, transferType]);

  const resetForm = () => {
    amend.stop();
    setEditingId(null);
    setHeldCheque(null);
    setTransferType("Intra");
    setTransferDate(new Date().toISOString().slice(0, 10));
    setSourceCompanyId("");
    setDestCompanyId("");
    setSourceBankId("");
    setDestBankId("");
    setAmount("");
    setNarration("");
    setMode("");
    setChequeLots([]);
    setChequeLotId(null);
    setChequeLotNumber("");
    setChequeNumbers([]);
    setChequeNo("");
    setChequeDate("");
    setDigitalRefNumber("");
  };

  // A refresh used to silently drop an in-progress transfer — state here
  // is spread across many individual useStates rather than one form
  // object, so it gets the same hand-rolled persistence JournalVoucher.tsx
  // uses instead of the shared useDraftForm hook. transferDate always has
  // today's date, so it's excluded from the "is anything actually filled
  // in" check the same way jvDate is there.
  const ftDraftKey = "draft-form:fund-transfer";
  const [ftDraftHydrated, setFtDraftHydrated] = useState(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(ftDraftKey);
      if (saved) {
        const d = JSON.parse(saved);
        // Never restore "Inter" from a stale pre-existing draft — the type
        // picker for it no longer exists, so there'd be no way to change it.
        if (d.transferType === "Intra") setTransferType(d.transferType);
        if (d.transferDate) setTransferDate(d.transferDate);
        if (d.sourceCompanyId) setSourceCompanyId(d.sourceCompanyId);
        if (d.destCompanyId) setDestCompanyId(d.destCompanyId);
        if (d.sourceBankId) setSourceBankId(d.sourceBankId);
        if (d.destBankId) setDestBankId(d.destBankId);
        if (d.amount) setAmount(d.amount);
        if (d.narration) setNarration(d.narration);
        if (d.mode) setMode(d.mode);
        if (d.chequeLotNumber) setChequeLotNumber(d.chequeLotNumber);
        if (d.chequeNo) setChequeNo(d.chequeNo);
        if (d.chequeDate) setChequeDate(d.chequeDate);
        if (d.digitalRefNumber) setDigitalRefNumber(d.digitalRefNumber);
        const hasContent =
          !!d.sourceCompanyId || !!d.destCompanyId || !!d.amount || !!d.narration?.trim() || !!d.mode;
        // Only reopen the dialog on an actual browser reload — not a plain
        // in-app navigation, which would otherwise let an old leftover
        // draft hijack the sidebar link into always opening the dialog.
        if (hasContent && wasPageReloaded()) setDialogOpen(true);
      }
    } catch {
      // Corrupt/unparseable draft — proceed with a clean form.
    }
    setFtDraftHydrated(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ftDraftHydrated) return;
    // An edit is not a draft of a new transfer — never save it as one.
    if (editingId !== null) return;
    const isDirty =
      !!sourceCompanyId || !!destCompanyId || !!amount || !!narration.trim() || !!mode;
    try {
      if (isDirty) {
        localStorage.setItem(
          ftDraftKey,
          JSON.stringify({
            transferType, transferDate, sourceCompanyId, destCompanyId, sourceBankId, destBankId,
            amount, narration, mode, chequeLotNumber, chequeNo, chequeDate, digitalRefNumber,
          }),
        );
      } else {
        localStorage.removeItem(ftDraftKey);
      }
    } catch {
      // localStorage unavailable — the draft simply won't persist.
    }
  }, [
    ftDraftHydrated, editingId, transferType, transferDate, sourceCompanyId, destCompanyId, sourceBankId,
    destBankId, amount, narration, mode, chequeLotNumber, chequeNo, chequeDate, digitalRefNumber,
  ]);

  const startEdit = (d: FundTransferDetail) => {
    setEditingId(d.FTId);
    setHeldCheque(d.ChequeNo ? { lotId: d.ChequeLotId ?? null, no: d.ChequeNo } : null);
    setTransferType(d.TransferType);
    setTransferDate((d.TransferDate || "").slice(0, 10) || new Date().toISOString().slice(0, 10));
    setSourceCompanyId(String(d.SourceCompanyId));
    setDestCompanyId(String(d.DestinationCompanyId));
    setSourceBankId(String(d.SourceBankId));
    setDestBankId(String(d.DestinationBankId));
    setAmount(String(d.Amount ?? ""));
    setNarration(d.Narration || "");
    setMode((d.Mode || "") as FundTransferMode | "");
    setChequeLotId(d.ChequeLotId ?? null);
    setChequeLotNumber(d.ChequeLotNumber || "");
    setChequeNo(d.ChequeNo || "");
    setChequeDate((d.ChequeDate || "").slice(0, 10));
    setDigitalRefNumber(d.DigitalRefNumber || "");
    setSelectedFTId(null);
    setDialogOpen(true);
  };

  const handleModeChange = (m: FundTransferMode) => {
    setMode(m);
    if (!CHEQUE_MODES.includes(m)) {
      setChequeLotId(null);
      setChequeLotNumber("");
      setChequeNo("");
      setChequeDate("");
    }
    if (!DIGITAL_MODES.includes(m)) setDigitalRefNumber("");
  };

  // Amend (an approved Intra transfer): the form opens as for an edit; saving raises an amendment for approval.
  const amend = useAmendMode("fund-transfer", "Fund Transfer", {
    onRaised: () => {
      setDialogOpen(false);
      resetForm();
      load();
    },
  });

  const submit = async () => {
    if (!sourceCompanyId) { toast.warning("Select the source company."); return; }
    if (!destCompanyId) { toast.warning("Select the destination company."); return; }
    if (!sourceBankId || !destBankId) { toast.warning("Select both the source and destination bank accounts."); return; }
    if (sourceBankId === destBankId) { toast.warning("Pick a different bank account to transfer to — money can't move into the same account."); return; }
    if (transferType === "Intra" && sourceCompanyId !== destCompanyId) {
      toast.warning("An intra-company transfer stays within one company — pick the same company on both sides.");
      return;
    }
    if (transferType === "Inter" && sourceCompanyId === destCompanyId) {
      toast.warning("An inter-company transfer needs two different companies — pick the destination company.");
      return;
    }
    if (!mode) { toast.warning("Select how the money is being transferred."); return; }
    if (isChequeMode && (!chequeLotId || !chequeNo)) {
      toast.warning("Select a cheque book and a cheque number.");
      return;
    }
    if (isChequeMode && !chequeDate) { toast.warning("Enter the cheque date."); return; }
    const amt = Number(amount);
    if (!(amt > 0)) { toast.warning("Enter an amount greater than 0."); return; }

    setSaving(true);
    try {
      const payload = {
        TransferDate: transferDate,
        TransferType: transferType,
        SourceCompanyId: parseInt(sourceCompanyId, 10),
        DestinationCompanyId: parseInt(destCompanyId, 10),
        SourceBankId: parseInt(sourceBankId, 10),
        DestinationBankId: parseInt(destBankId, 10),
        Amount: amt,
        Narration: narration || undefined,
        Mode: mode as FundTransferMode,
        ...(isChequeMode ? {
          ChequeLotId: chequeLotId!,
          ChequeLotNumber: chequeLotNumber,
          ChequeNo: chequeNo,
          ChequeDate: chequeDate,
        } : {}),
        ...(isDigitalMode && digitalRefNumber ? { DigitalRefNumber: digitalRefNumber } : {}),
      };
      if (editingId) {
        if (await amend.intercept(editingId, payload)) return;
        const result = await updateFundTransfer(editingId, payload);
        toast.success(result.message || "Fund Transfer updated");
      } else {
        await createFundTransfer(payload);
        toast.success("Fund Transfer created and submitted for approval");
      }
      setDialogOpen(false);
      resetForm();
      load();
    } catch (err: any) {
      toast.error(err?.message || `Failed to ${editingId ? "update" : "create"} Fund Transfer`);
    } finally {
      setSaving(false);
    }
  };

  const stats = useMemo(() => ({
    total:    transfers.length,
    approved: transfers.filter((t) => t.Status === "Approved").length,
    pending:  transfers.filter((t) => t.Status === "Pending").length,
    inter:    transfers.filter((t) => t.TransferType === "Inter").length,
  }), [transfers]);

  const filtered = useMemo(() => {
    let rows = transfers;
    if (statusFilter) rows = rows.filter((t) => t.Status === statusFilter);
    if (typeFilter) rows = rows.filter((t) => t.TransferType === typeFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      rows = rows.filter(
        (t) =>
          (t.DocNo || "").toLowerCase().includes(q) ||
          (t.Narration || "").toLowerCase().includes(q) ||
          (t.SourceCompanyName || "").toLowerCase().includes(q) ||
          (t.DestinationCompanyName || "").toLowerCase().includes(q) ||
          (t.Status || "").toLowerCase().includes(q),
      );
    }
    return rows;
  }, [transfers, search, statusFilter, typeFilter]);

  const toggleStatusFilter = (status: string) =>
    setStatusFilter((prev) => (prev === status ? null : status));
  const toggleTypeFilter = (type: FundTransferType) =>
    setTypeFilter((prev) => (prev === type ? null : type));

  return (
    <>
      <Breadcrumbs items={["Dashboard", "Finance", "Fund Transfer"]} />
      <SheetShell
        eyebrow="CivilierERP · Finance"
        title="Fund transfers"
        subtitle="Move money from one bank account to another within the same company."
        action={
          <div className="flex items-center gap-2">
            {rights.canCreate && (
              <Button
                onClick={() => setDialogOpen(true)}
                className="gap-1.5 shrink-0 bg-foreground text-card hover:bg-foreground/85 font-heading font-semibold uppercase tracking-[0.1em] text-[0.625rem] px-3 sm:px-4 py-2 h-auto"
              >
                <Plus size={13} />
                <span className="hidden sm:inline">New transfer</span>
              </Button>
            )}
            <button
              onClick={load}
              disabled={loading}
              title="Refresh"
              className="w-8 h-8 flex items-center justify-center border border-foreground text-foreground hover:bg-primary/10 transition-colors disabled:opacity-50"
            >
              <RefreshCw size={13} className={loading ? "animate-spin" : ""} />
            </button>
          </div>
        }
      >
        {/* Counts double as filters: the one in force is underlined */}
        {!loading && (
          <div className="statrow four">
            {[
              { label: "Transfers", value: stats.total, note: "show all", onClick: () => { setStatusFilter(null); setTypeFilter(null); }, active: !statusFilter && !typeFilter },
              { label: "Approved", value: stats.approved, note: "settled", onClick: () => toggleStatusFilter("Approved"), active: statusFilter === "Approved" },
              { label: "Pending", value: stats.pending, note: "awaiting approval", onClick: () => toggleStatusFilter("Pending"), active: statusFilter === "Pending" },
              { label: "Inter-company", value: stats.inter, note: "booked as loans", onClick: () => toggleTypeFilter("Inter"), active: typeFilter === "Inter" },
            ].map((x) => (
              <div key={x.label}>
                <button onClick={x.onClick} className="block w-full text-left" aria-pressed={x.active}>
                  <span className="label" style={x.active ? { color: "var(--ink)", borderBottom: "2px solid var(--blue)", paddingBottom: 2 } : undefined}>{x.label}</span>
                  <span className="figure" style={{ display: "block", fontSize: "clamp(22px, 2.4vw, 32px)", marginTop: 9 }}>{Number(x.value || 0).toLocaleString("en-IN")}</span>
                  <span style={{ display: "block", fontSize: 11.5, color: "var(--graphite)", marginTop: 6 }}>{x.note}</span>
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by doc no, company, narration, or status…"
            className="w-full pl-8 pr-8 py-2.5 border border-foreground/40 bg-card text-sm text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:border-foreground transition-colors"
          />
          {search && (
            <button onClick={() => setSearch("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
              <X size={12} />
            </button>
          )}
        </div>
        <ExportMenu
          data={filtered as unknown as Record<string, unknown>[]}
          columns={FT_EXPORT_COLUMNS}
          title="Fund Transfers"
          filename="fund-transfers"
          disabled={filtered.length === 0 || !rights.canExport}
        />
        </div>

        {(statusFilter || typeFilter) && (
          <div className="flex items-center gap-1.5">
            <span className="label">Filtered by</span>
            {statusFilter && (
              <button onClick={() => setStatusFilter(null)} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-none border border-border bg-muted text-[0.6875rem] font-medium text-foreground hover:bg-muted/60">
                {statusFilter} <X size={10} />
              </button>
            )}
            {typeFilter && (
              <button onClick={() => setTypeFilter(null)} className="inline-flex items-center gap-1 px-2 py-1 border border-foreground font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] text-foreground hover:bg-primary/10">
                {typeFilter === "Inter" ? "Inter-Company" : "Intra-Company"} <X size={10} />
              </button>
            )}
          </div>
        )}

        <div className="bg-card overflow-hidden" style={{ border: "1px solid hsl(var(--foreground))" }}>
          <div className="md:hidden divide-y divide-border">
            {loading ? (
              <div className="py-16 text-center">
                <Loader2 className="h-6 w-6 animate-spin inline text-muted-foreground" />
                <p className="text-sm text-muted-foreground mt-2">Loading transfers…</p>
              </div>
            ) : filtered.length === 0 ? (
              <div className="py-20 text-center">
                <div className="flex flex-col items-center gap-3 text-muted-foreground">
                  <ArrowLeftRight size={36} className="opacity-20" />
                  <p className="text-sm font-medium">
                    {search ? "No transfers match your search" : "No fund transfers yet"}
                  </p>
                </div>
              </div>
            ) : (
              filtered.map((t) => (
                <div
                  key={t.FTId}
                  onClick={() => setSelectedFTId(t.FTId)}
                  className="px-4 py-3.5 hover:bg-primary/[0.06] transition-colors cursor-pointer"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-heading text-[0.6875rem] font-semibold tabular-nums text-foreground">{t.DocNo || `FT-${t.FTId}`}</p>
                      <p className="text-[0.6875rem] text-muted-foreground mt-1 tabular-nums">{fmtDate(t.TransferDate)}</p>
                    </div>
                    <StatusBadge status={t.Status} />
                  </div>
                  <p className="font-heading text-xl font-semibold tabular-nums tracking-tight text-foreground mt-2.5">{formatINR(t.Amount || 0)}</p>
                  <div className="mt-3 pt-3" style={{ borderTop: "1px solid hsl(var(--border) / 0.6)" }}>
                    <MoneyPath
                      sourceLabel={t.SourceBankName || "—"}
                      sourceSub={t.SourceCompanyName}
                      destLabel={t.DestinationBankName || "—"}
                      destSub={t.DestinationCompanyName}
                      type={t.TransferType}
                      compact
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 flex-wrap mt-3">
                    <TypeBadge type={t.TransferType} />
                    <ModeChip mode={t.Mode} chequeNo={t.ChequeNo} digitalRefNumber={t.DigitalRefNumber} />
                  </div>
                  {t.TransferType === "Inter" && t.LinkedLoanId && (
                    <div className="mt-2">
                      <LoanLink loanId={t.LinkedLoanId} loanNo={t.LinkedLoanNo} status={t.LinkedLoanStatus} />
                    </div>
                  )}
                </div>
              ))
            )}
          </div>

          <table className="w-full text-sm hidden md:table" style={{ borderCollapse: "collapse" }}>
            <thead>
              <tr style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
                {[
                  { h: "No.", right: false },
                  { h: "Transfer", right: false },
                  { h: "Date", right: false },
                  { h: "From", right: false },
                  { h: "", right: false },
                  { h: "To", right: false },
                  { h: "By", right: false },
                  { h: "Amount", right: true },
                  { h: "Status", right: false },
                  { h: "", right: true },
                ].map((c, i) => (
                  <th key={i} className={`px-3 py-3 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground ${c.right ? "text-right" : "text-left"}`}>
                    {c.h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={10} className="py-16 text-center">
                    <Loader2 className="h-6 w-6 animate-spin inline text-muted-foreground" />
                    <p className="text-sm text-muted-foreground mt-2">Loading transfers…</p>
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-20 text-center">
                    <div className="flex flex-col items-center gap-3 text-muted-foreground">
                      <ArrowLeftRight size={36} className="opacity-20" />
                      <p className="text-sm font-medium">{search ? "No transfers match your search" : "No fund transfers yet"}</p>
                      {!search && rights.canCreate && (
                        <button
                          onClick={() => setDialogOpen(true)}
                          className="flex items-center gap-1.5 mt-1 px-4 py-2 bg-foreground text-card font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em]"
                        >
                          <Plus size={12} /> Create first transfer
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                filtered.map((t, i) => {
                  const inter = t.TransferType === "Inter";
                  const ref = t.ChequeNo ? `Chq #${t.ChequeNo}` : t.DigitalRefNumber;
                  return (
                    <tr
                      key={t.FTId}
                      onClick={() => setSelectedFTId(t.FTId)}
                      className="hover:bg-primary/[0.06] transition-colors cursor-pointer align-top"
                      style={{ borderBottom: "1px solid hsl(var(--border) / 0.6)" }}
                    >
                      <td className="px-3 py-3 font-heading text-[0.625rem] font-semibold tabular-nums text-muted-foreground">{String(i + 1).padStart(2, "0")}</td>
                      <td className="px-3 py-3">
                        <p className="font-heading text-[0.6875rem] font-semibold tabular-nums text-foreground whitespace-nowrap">{t.DocNo || `FT-${t.FTId}`}</p>
                        <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground mt-1.5">{inter ? "Inter-company" : "Intra-company"}</p>
                      </td>
                      <td className="px-3 py-3 text-[0.75rem] text-foreground tabular-nums whitespace-nowrap">{fmtDate(t.TransferDate)}</td>
                      {/* The money's path: out of one account, along the arrow, into the other */}
                      <td className="px-3 py-3">
                        <p className="text-[0.8125rem] font-semibold text-foreground truncate max-w-[190px]">{t.SourceBankName || "—"}</p>
                        {t.SourceCompanyName && <p className="text-[0.6875rem] text-muted-foreground mt-1 truncate max-w-[190px]">{t.SourceCompanyName}</p>}
                      </td>
                      <td className="px-1 py-3" style={{ width: 54 }}>
                        <svg width="46" height="16" viewBox="0 0 46 16" aria-hidden="true" style={{ display: "block", marginTop: 2 }}>
                          <line x1="0" y1="8" x2="38" y2="8" stroke="hsl(var(--foreground))" strokeWidth="1.2" strokeDasharray={inter ? "4 3" : undefined} />
                          <path d="M37 3.5 L45 8 L37 12.5 Z" fill="hsl(var(--foreground))" />
                        </svg>
                      </td>
                      <td className="px-3 py-3">
                        <p className="text-[0.8125rem] font-semibold text-foreground truncate max-w-[190px]">{t.DestinationBankName || "—"}</p>
                        {t.DestinationCompanyName && <p className="text-[0.6875rem] text-muted-foreground mt-1 truncate max-w-[190px]">{t.DestinationCompanyName}</p>}
                        {inter && t.LinkedLoanId && (
                          <div className="mt-1.5">
                            <LoanLink loanId={t.LinkedLoanId} loanNo={t.LinkedLoanNo} status={t.LinkedLoanStatus} />
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <p className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{t.Mode || "—"}</p>
                        {ref && <p className="font-heading text-[0.6875rem] font-semibold tabular-nums text-foreground mt-1.5 truncate max-w-[130px]">{ref}</p>}
                      </td>
                      <td className="px-3 py-3 text-right whitespace-nowrap font-heading text-[0.8125rem] font-semibold tabular-nums text-foreground">{formatINR(t.Amount || 0)}</td>
                      <td className="px-3 py-3"><SheetMark text={t.Status || "—"} tone={statusTone(t.Status || "")} /></td>
                      <td className="px-2 py-3 text-right">
                        {canEditRow(t) && (
                          <button
                            onClick={(e) => { e.stopPropagation(); startEditById(t.FTId); }}
                            title={editTitle(t.Status)}
                            className="p-1.5 border border-border text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"
                          >
                            <Pencil size={12} />
                          </button>
                        )}
                        {rights.canEdit && t.TransferType === "Intra" && t.Status === "Approved" && (
                          <button
                            onClick={(e) => { e.stopPropagation(); amend.start(t.FTId); void startEditById(t.FTId); }}
                            title="Amend — change it with a reason; applies once approved"
                            aria-label="Amend"
                            className="ml-1 p-1.5 border border-border text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"
                          >
                            <FilePenLine size={12} />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>

          {!loading && filtered.length > 0 && (search || statusFilter || typeFilter) && (
            <div className="px-3 py-2.5" style={{ borderTop: "1px solid hsl(var(--foreground))" }}>
              <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                Showing {filtered.length} of {transfers.length} transfers
              </p>
            </div>
          )}
        </div>
      </SheetShell>

      {selectedFTId != null && (
        <TransferDetailDialog ftId={selectedFTId} onClose={() => setSelectedFTId(null)} onUpdated={load} onEdit={startEdit} />
      )}

      {/* ── New Fund Transfer Dialog ── */}
      {amend.dialog}
      <Dialog open={dialogOpen} onOpenChange={(o) => { setDialogOpen(o); if (!o) resetForm(); }}>
        <DialogContent className="sheet-frame max-w-4xl p-0 gap-0 flex flex-col max-h-[96dvh] overflow-hidden" style={{ margin: 0 }} onKeyDown={preventEnterSubmit}>
          <DialogHeader className="shrink-0 px-4 sm:px-7 py-3 sm:py-4" style={{ borderBottom: "1px solid hsl(var(--foreground))" }}>
            <div className="flex items-center gap-3">
              <div className="min-w-0">
                <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Fund transfer</p>
                <DialogTitle className="font-heading text-lg font-bold tracking-tight mt-1">{editingId ? "Edit transfer" : "New transfer"}</DialogTitle>
                <DialogDescription className="text-xs mt-0.5">
                  {editingId
                    ? "Every field can be changed. An approved transfer has its GL posting reversed and goes back for approval; a pending one stays pending and its approval restarts."
                    : "Move cash between two banks of the same company. Moving money between two different companies is a loan — use the Loan Sanction module for that instead."}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="px-4 sm:px-7 py-3.5 sm:py-4 space-y-3.5 sm:space-y-4 flex-1 min-h-0 overflow-y-auto">
            {/* Inter-company transfers were removed from this form — moving
                money between two different companies is a loan (one now
                owes the other), so it belongs in the Loan Sanction module,
                which already has the interest/installment machinery this
                form never did. Fund Transfer is Intra-company only now;
                transferType stays "Intra" unconditionally (see useState
                above) — kept as a field rather than deleted outright since
                historical Inter transfers still need TransferType to
                display correctly in the list/detail views below. The
                "Intra-Company" card that used to sit here was the only
                choice, so it is gone; the dialog description already says
                the transfer is between two banks of the same company. */}

            {/* Source / Destination panels */}
            <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-3 sm:gap-4 items-stretch">
              <div className="p-3 sm:p-3.5 space-y-2.5 bg-card" style={{ border: "1px solid hsl(var(--foreground))" }}>
                <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-foreground">From</p>
                <div className="space-y-1.5">
                  <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Company *</label>
                  <Select value={sourceCompanyId || undefined} onValueChange={setSourceCompanyId}>
                    <SelectTrigger className="h-9 text-sm bg-background">
                      <SelectValue placeholder="Select company…" />
                    </SelectTrigger>
                    <SelectContent>
                      {companies.map((c) => (
                        <SelectItem key={c.id} value={String(c.id)} className="text-sm">{c.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Bank Account *</label>
                  <Select value={sourceBankId || undefined} onValueChange={setSourceBankId} disabled={!sourceCompanyId}>
                    <SelectTrigger className="h-9 text-sm bg-background">
                      <SelectValue placeholder={sourceCompanyId ? "Select bank…" : "Select a company first"} />
                    </SelectTrigger>
                    <SelectContent>
                      {sourceBanksForCompany.length === 0 ? (
                        <div className="px-2 py-3 text-xs text-muted-foreground text-center">No banks linked to this company.</div>
                      ) : (
                        sourceBanksForCompany.map((b) => (
                          <SelectItem key={b.BId} value={String(b.BId)} className="text-sm">{bankLabel(b)}</SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {/* Swap connector — a rotated chevron stack on mobile (stacked
                  panels read top-to-bottom), the full icon on desktop where
                  panels sit side by side. */}
              <div className="flex md:flex-col items-center justify-center" aria-hidden="true">
                <svg width="30" height="12" viewBox="0 0 30 12" className="hidden md:block">
                  <line x1="0" y1="6" x2="22" y2="6" stroke="hsl(var(--foreground))" strokeWidth="1.2" />
                  <path d="M21 1.5 L29 6 L21 10.5 Z" fill="hsl(var(--foreground))" />
                </svg>
                <svg width="12" height="22" viewBox="0 0 12 22" className="md:hidden">
                  <line x1="6" y1="0" x2="6" y2="14" stroke="hsl(var(--foreground))" strokeWidth="1.2" />
                  <path d="M1.5 13 L10.5 13 L6 21 Z" fill="hsl(var(--foreground))" />
                </svg>
              </div>

              <div className="p-3 sm:p-3.5 space-y-2.5 bg-card" style={{ border: "1px solid hsl(var(--foreground))" }}>
                <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-foreground">To</p>
                <div className="space-y-1.5">
                  <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Company *</label>
                  <Select
                    value={destCompanyId || undefined}
                    onValueChange={setDestCompanyId}
                    disabled={transferType === "Intra"}
                  >
                    <SelectTrigger className="h-9 text-sm bg-background">
                      <SelectValue placeholder={transferType === "Intra" ? "Same as source" : "Select company…"} />
                    </SelectTrigger>
                    <SelectContent>
                      {companies
                        .filter((c) => transferType === "Inter" ? String(c.id) !== sourceCompanyId : true)
                        .map((c) => (
                          <SelectItem key={c.id} value={String(c.id)} className="text-sm">{c.label}</SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Bank Account *</label>
                  <Select value={destBankId || undefined} onValueChange={setDestBankId} disabled={!destCompanyId}>
                    <SelectTrigger className="h-9 text-sm bg-background">
                      <SelectValue placeholder={destCompanyId ? "Select bank…" : "Select a company first"} />
                    </SelectTrigger>
                    <SelectContent>
                      {destBanksForCompany.length === 0 ? (
                        <div className="px-2 py-3 text-xs text-muted-foreground text-center">No other banks linked to this company.</div>
                      ) : (
                        destBanksForCompany.map((b) => (
                          <SelectItem key={b.BId} value={String(b.BId)} className="text-sm">{bankLabel(b)}</SelectItem>
                        ))
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>

            {(sourceBankId || destBankId) && (
              <div>
                <p className="font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-foreground mb-2">What will move</p>
                <MoneyPath
                  sourceLabel={banks.find((b) => String(b.BId) === sourceBankId)?.BName || "Not chosen yet"}
                  sourceSub={companies.find((c) => String(c.id) === sourceCompanyId)?.label}
                  destLabel={banks.find((b) => String(b.BId) === destBankId)?.BName || "Not chosen yet"}
                  destSub={companies.find((c) => String(c.id) === destCompanyId)?.label}
                  amount={amount && Number(amount) > 0 ? formatINR(Number(amount)) : undefined}
                  type={transferType}
                />
              </div>
            )}

            {/* Payment Mode — same workflow as the Payment page's own Mode
                selector: choosing Cheque/PDC pulls a leaf from the SOURCE
                bank's cheque book (shared with Payment — a leaf claimed
                here can't be claimed there and vice versa); choosing a
                digital mode just asks for the settlement reference. */}
            <div className="space-y-2">
              <p className="flex items-center gap-1.5 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.14em] text-foreground">
                <Wallet size={11} /> Payment Mode *
              </p>
              <div className="flex flex-wrap gap-0">
                {PAYMENT_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={mode === m}
                    onClick={() => handleModeChange(m)}
                    className={cn(
                      "-ml-px first:ml-0 -mt-px px-3.5 py-2 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] border transition-colors",
                      mode === m
                        ? "relative z-[1] bg-foreground text-card border-foreground"
                        : "bg-card text-muted-foreground border-foreground/40 hover:text-foreground hover:bg-primary/10",
                    )}
                  >
                    {m}
                  </button>
                ))}
              </div>

              {isChequeMode && (
                <div className="rounded-xl border border-border bg-muted/10 p-3 sm:p-3.5 space-y-3 mt-1">
                  {!sourceBankId ? (
                    <p className="text-xs text-muted-foreground">Select the source bank account first.</p>
                  ) : loadingLots ? (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <Loader2 size={13} className="animate-spin" /> Loading cheque lots…
                    </div>
                  ) : chequeLots.length === 0 ? (
                    <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#ffe2021a] border border-amber-500/20 text-xs text-amber-600">
                      <AlertTriangle size={12} /> No active cheque lots found for this bank.
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Cheque Lot</label>
                      <div className="relative">
                        <BookOpen size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                        <select
                          value={chequeLotId ? String(chequeLotId) : ""}
                          onChange={(e) => handleLotSelect(e.target.value)}
                          className="w-full appearance-none pl-8 pr-9 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary font-heading tabular-nums"
                        >
                          <option value="">— Select lot —</option>
                          {chequeLots.map((lot) => (
                            <option key={lot.CId} value={String(lot.CId)}>
                              {lot.ChequeLotNumber}
                              {chequeLotRange(lot) ? `  · Cheques ${chequeLotRange(lot)}` : ""}
                              {lot.RemainingCheques != null ? `  (${lot.RemainingCheques} remaining)` : ""}
                            </option>
                          ))}
                        </select>
                        <ChevronDown size={14} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                      </div>
                      {chequeLotRange(chequeLots.find((l) => String(l.CId) === String(chequeLotId))) && (
                        <p className="text-[0.6875rem] text-muted-foreground">
                          Cheques {chequeLotRange(chequeLots.find((l) => String(l.CId) === String(chequeLotId)))}
                        </p>
                      )}
                    </div>
                  )}

                  {chequeLotId && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div className="space-y-1.5">
                        <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Cheque Number *</label>
                        <div className="relative">
                          <Hash size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                          <select
                            value={chequeNo}
                            onChange={(e) => handleChequeSelect(e.target.value)}
                            disabled={loadingCheques || validatingCheque}
                            className="w-full appearance-none pl-8 pr-9 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary disabled:opacity-60 font-heading tabular-nums"
                          >
                            <option value="">— Select cheque number —</option>
                            {availableCheques.map((c) => (
                              <option key={c.number} value={c.number}># {c.number}</option>
                            ))}
                          </select>
                          <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-muted-foreground">
                            {loadingCheques || validatingCheque ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : (
                              <ChevronDown size={14} />
                            )}
                          </div>
                        </div>
                        {availableCheques.length === 0 && !loadingCheques && (
                          <p className="text-[0.6875rem] text-amber-600 flex items-center gap-1 mt-1">
                            <AlertTriangle size={10} /> No available cheques left in this lot.
                          </p>
                        )}
                      </div>
                      <div className="space-y-1.5">
                        <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                          {isPostDated ? "Post-Dated Cheque Date *" : "Cheque Date *"}
                        </label>
                        <div className="relative">
                          <CalendarDays size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                          <DateInput
                            value={chequeDate}
                            min={isPostDated ? new Date().toISOString().slice(0, 10) : undefined}
                            max={isPostDated ? undefined : new Date().toISOString().slice(0, 10)}
                            onChange={(e) => setChequeDate(e.target.value)}
                            className="w-full pl-8 pr-3 py-2 rounded-lg text-sm bg-background border border-border text-foreground focus:outline-none focus:ring-2 focus:ring-primary/30 transition"
                          />
                        </div>
                      </div>
                    </div>
                  )}

                  {isPostDated && chequeDate && (() => {
                    const fmt = (d: Date) => d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
                    const chequeD = new Date(chequeDate);
                    const validUntil = new Date(chequeD);
                    validUntil.setMonth(validUntil.getMonth() + 3);
                    const isExpired = validUntil < new Date();
                    return isExpired ? (
                      <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-destructive/10 border border-destructive/40 text-xs text-destructive">
                        <AlertTriangle size={13} className="shrink-0 mt-0.5" />
                        <span>Cheque dated {fmt(chequeD)} expired on <strong>{fmt(validUntil)}</strong>. Please obtain a new cheque.</span>
                      </div>
                    ) : (
                      <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-muted/60 border border-border text-xs text-foreground">
                        <CalendarClock size={13} className="shrink-0 mt-0.5" />
                        <span>PDC scheduled for {fmt(chequeD)} — valid until <strong>{fmt(validUntil)}</strong>.</span>
                      </div>
                    );
                  })()}
                  {isPostDated && !chequeDate && (
                    <div className="flex items-start gap-2 px-3 py-2.5 rounded-lg bg-muted/60 border border-border text-xs text-foreground">
                      <Info size={13} className="shrink-0 mt-0.5" />
                      <span>Post-dated cheques are generally valid for <strong>3 months</strong> from the cheque date.</span>
                    </div>
                  )}
                </div>
              )}

              {isDigitalMode && (
                <div className="mt-1 space-y-1.5">
                  <label className="font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground">{DIGITAL_REF_LABEL[mode] ?? "Reference Number"}</label>
                  <Input
                    className="h-9"
                    value={digitalRefNumber}
                    onChange={(e) => setDigitalRefNumber(e.target.value)}
                    placeholder={`Enter ${DIGITAL_REF_LABEL[mode]?.toLowerCase() ?? "reference number"}…`}
                  />
                </div>
              )}
            </div>

            {/* Amount, date, narration */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 h-4 leading-none text-[0.6875rem] font-semibold uppercase tracking-widest text-muted-foreground font-heading">
                  <Calendar size={11} /> Date *
                </label>
                <DateInput className="h-9" value={transferDate} onChange={(e) => setTransferDate(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <label className="flex items-center gap-1.5 h-4 leading-none text-[0.6875rem] font-semibold uppercase tracking-widest text-muted-foreground font-heading">Amount *</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground font-heading tabular-nums pointer-events-none">₹</span>
                  <Input type="number" min={0} step="0.01" className="h-9 font-heading tabular-nums pl-7" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-[0.6875rem] font-semibold uppercase tracking-widest text-muted-foreground font-heading">Narration</label>
              <Input className="h-9" value={narration} onChange={(e) => setNarration(e.target.value)} placeholder="Reason for this transfer" />
            </div>

            {transferType === "Inter" && (
              <div className="flex items-start gap-2.5 pl-3.5 sm:pl-4 pr-3.5 sm:pr-4 py-2.5 rounded-lg border border-border bg-muted/20 text-xs text-muted-foreground border-l-[3px] border-l-foreground/40">
                <Landmark size={14} className="shrink-0 mt-0.5 text-foreground" />
                <span>
                  <span className="font-semibold text-foreground">Creates a Loan Sanction record on approval.</span> The
                  source company becomes the lender, the destination company the borrower — no interest, single
                  bullet repayment. Find and manage it afterward in the Loan Sanction module.
                </span>
              </div>
            )}
          </div>

          <DialogFooter className="shrink-0 px-4 sm:px-7 py-3" style={{ borderTop: "1px solid hsl(var(--foreground))" }}>
            <button
              onClick={() => { setDialogOpen(false); if (editingId) resetForm(); }}
              className="w-full sm:w-auto px-4 py-2.5 border border-foreground/40 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] text-muted-foreground hover:text-foreground hover:border-foreground transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={submit}
              disabled={saving}
              className="w-full sm:w-auto flex items-center justify-center gap-1.5 px-5 py-2.5 bg-foreground text-card font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] hover:bg-foreground/85 transition-all disabled:opacity-50"
            >
              {saving && <Loader2 size={13} className="animate-spin" />}
              {editingId ? "Save Changes" : "Submit for Approval"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
