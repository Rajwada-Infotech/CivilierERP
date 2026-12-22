import React from "react";
import { Eye, Trash2, CreditCard, PenSquare, FilePenLine } from "lucide-react";
import { StatusBadge } from "@/components/StatusBadge";
import { ApprovalActions } from "@/components/ApprovalActions";
import { computeBreakdown, computeGrnNetWithTerms, fmt } from "./helpers";
import type { ExpenseRecord } from "./types";
import { ApprovalStatusChain, type TrailData } from "@/components/ApprovalStatusChain";

interface Props {
  rec: ExpenseRecord;
  onEdit: () => void;
  /** Amend an approved invoice (raised with a reason, applied once approved). */
  onAmend?: () => void;
  onPreview: () => void;
  onDelete: () => void;
  onApprovalSuccess: () => void;
  canEdit?: boolean;
  /** May edit it after approval (Post-approval rights). */
  canPostApprove?: boolean;
  canDelete?: boolean;
  /** Bulk-fetched by the parent list — see useApprovalTrailsBulk's comment
   *  on why this card doesn't fetch its own trail per-instance. */
  approvalTrail?: TrailData | null;
  approvalTrailLoading?: boolean;
}

export function RecordCard({
  rec,
  onEdit,
  onAmend,
  onPreview,
  onDelete,
  onApprovalSuccess,
  canEdit = true,
  canPostApprove = true,
  canDelete = true,
  approvalTrail,
  approvalTrailLoading = false,
}: Props) {
  const effectiveNet = (() => {
    if (rec.eSourceType === "GRN" && rec.grnTotalAmount != null) {
      const terms =
        rec.billingTerms && rec.billingTerms.length > 0
          ? rec.billingTerms
          : rec.discount
            ? [rec.discount]
            : [];
      return computeGrnNetWithTerms(rec.grnTotalAmount, terms, rec.basicAmount);
    }
    const rbd = computeBreakdown(
      rec.basicAmount,
      rec.cgstRate,
      rec.sgstRate,
      rec.billingTerms && rec.billingTerms.length > 0
        ? rec.billingTerms
        : rec.discount,
    );
    return rec.netAmount && rec.netAmount > 0 ? rec.netAmount : rbd.netAmount;
  })();

  const adjustedAmount = rec.onAccountAdjusted ?? 0;
  const isFullyAdjusted = adjustedAmount > 0 && adjustedAmount >= effectiveNet;

  return (
    <div className="rounded-xl border border-border bg-card p-4 space-y-3">
      {/* Header row */}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[0.625rem] text-muted-foreground font-medium truncate">
            {rec.docTypeName || rec.materialCategory || "Invoice"}
          </p>
          <p className="font-mono text-xs font-semibold text-foreground truncate max-w-[200px]">
            {rec.bookingReference || "—"}
          </p>
          {rec.supplier && (
            <p className="text-xs text-muted-foreground mt-0.5 truncate">
              {rec.supplier}
            </p>
          )}
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <StatusBadge status={rec.status} />
        </div>
      </div>

      {adjustedAmount > 0 && (
        <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md text-[0.625rem] font-semibold bg-primary/10 text-foreground border border-foreground/40 w-fit">
          Adjusted {isFullyAdjusted ? "(Full)" : "(Partial)"} · ₹{fmt(adjustedAmount)}
        </div>
      )}

      {/* Detail grid */}
      <div className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
        <div>
          <span className="text-muted-foreground">Date: </span>
          <span>{rec.bookingDate || "—"}</span>
        </div>
        <div>
          <span className="text-muted-foreground">Due: </span>
          <span>{rec.dueDate || "—"}</span>
        </div>
        {rec.companyName && (
          <div className="col-span-2 truncate">
            <span className="text-muted-foreground">Company: </span>
            <span>{rec.companyName}</span>
          </div>
        )}
        <div>
          <span className="text-muted-foreground">Basic: </span>
          <span className="font-mono">₹{fmt(rec.basicAmount)}</span>
        </div>
        {rec.emi?.enabled ? (
          <div className="flex items-center gap-1">
            <CreditCard size={10} className="text-foreground shrink-0" />
            <span className="text-foreground font-medium text-[0.6875rem]">
              {rec.emi.installmentCount}x EMI
            </span>
          </div>
        ) : (
          <div>
            <span className="text-muted-foreground">GST: </span>
            <span className="font-mono">
              {(rec.cgstRate || 0) + (rec.sgstRate || 0)}%
            </span>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between pt-2 border-t border-border gap-2">
        <div>
          <p className="text-[0.625rem] text-muted-foreground">Net Payable</p>
          <p className="text-sm font-mono font-semibold text-foreground">
            ₹{fmt(effectiveNet)}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1.5 shrink-0">
          <ApprovalStatusChain
            table="ExpenseBooking"
            recordId={rec.id}
            compact
            fallback={<StatusBadge status={rec.status} className="text-[0.625rem] px-2 py-0.5" />}
            preloaded={approvalTrail ?? null}
            preloadedLoading={approvalTrailLoading}
          />
          <div className="flex items-center gap-1">
            <ApprovalActions
              status={rec.status}
              recordId={rec.id}
              endpoint="/api/expense-booking"
              submitOnly
              onSuccess={onApprovalSuccess}
            />
            <button data-row-view
              type="button"
              onClick={onPreview}
              className="p-1.5 rounded-lg text-foreground hover:bg-primary/10 border border-transparent hover:border-foreground transition-colors"
              title="Preview"
            >
              <Eye size={14} />
            </button>
            {canEdit && (rec.status !== "Approved" || canPostApprove) && (
              <button
                onClick={onEdit}
                title="Edit"
                className="p-1.5 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <PenSquare size={12} />
              </button>
            )}
            {canEdit && onAmend && rec.status === "Approved" && (
              <button
                onClick={onAmend}
                title="Amend — change it with a reason; applies once approved"
                aria-label="Amend"
                className="p-1.5 rounded-md border border-border text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
              >
                <FilePenLine size={12} />
              </button>
            )}
            {canDelete && (
              <button
                type="button"
                onClick={onDelete}
                className="p-1.5 rounded-lg text-destructive hover:bg-destructive/10 border border-transparent hover:border-destructive/20 transition-colors"
                title="Delete"
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
