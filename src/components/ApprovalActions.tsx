import { useRef, useState } from "react";
import { useInSheet } from "@/components/sheet/useInSheet";
import { useCanApprove } from "@/hooks/useCanApprove";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "./ui/dialog";
import { Textarea } from "./ui/textarea";
import { toast } from "sonner";
import { activityHeaders } from "@/lib/fetchWithAuth";
import { refreshAfterWrite } from "@/lib/queryClient";
import { CheckCircle2, SendHorizonal, XCircle, Loader2, ClipboardCheck } from "lucide-react";

// ─── fetchWithAuth helper (inline — avoids import path assumptions) ───────────
async function authFetch(url: string, method: string, body?: object) {
  const token = sessionStorage.getItem("token");
  const res = await fetch(url, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...activityHeaders(),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  let data: any = {};
  try {
    data = await res.json();
  } catch {
    /* non-JSON body (e.g. 429 plain text) */
  }
  if (!res.ok) {
    if (res.status === 429)
      throw new Error("Server is busy — please try again in a moment.");
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  // Approve / reject / submit changes statuses shown in lists elsewhere: read them again (lib/queryClient.ts).
  refreshAfterWrite();
  return data;
}

// ─── Component ────────────────────────────────────────────────────────────────
interface ApprovalActionsProps {
  status: string | null | undefined;
  recordId: number | string;
  endpoint: string; // e.g. "/api/purchase-orders"
  onSuccess?: (action: "submit" | "approve" | "reject", data?: any) => void;
  className?: string;
  /** When true, only the Submit button is shown. Approve/Reject are reserved
   *  for the Admin Approval Inbox and will not render on this component. */
  submitOnly?: boolean;
  /** The approval module this record belongs to (e.g. "purchase-orders",
   *  "crm-agreements"). Approve / Reject show only when Approval Setup lets
   *  the signed-in user act on this record now — asked from the server
   *  (/api/approval-workflows/can-act), never decided from role lists here. */
  module?: string;
  /** Already known by the caller (the Approval Inbox computes it per row) —
   *  skips the server check. */
  canAct?: boolean;
  /** Inserted between recordId and the action verb — e.g. "date" turns the
   *  call into `${endpoint}/${recordId}/date/${action}`. Used when a record
   *  has more than one independent approval gate (e.g. CRM Agreement's
   *  Senior Approval vs. its separate Date Approval) and each needs its own
   *  route. Omit for the default `${endpoint}/${recordId}/${action}`. */
  actionPathSuffix?: string;
  /** When set, replaces the normal one-click Approve button with this
   *  instead — for a record whose /approve route is gated behind a review
   *  step a single inbox click can never satisfy on its own (e.g. CRM
   *  Application's Level-1 verification checklist: the backend rejects
   *  /approve with a 400 until every checklist item is ticked, so offering
   *  a plain Approve button here just produces a guaranteed-failing click).
   *  Reject is unaffected by this — it stays a normal, direct action since
   *  it has no such gate. Only ever affects rendering here; the backend is
   *  still the real authority on whether /approve succeeds. */
  reviewInstead?: { label: string; onClick: () => void };
  /** Extra source statuses (beyond Rejected/Issued/Partially Received) that
   *  should show the Submit button. Every module using this component
   *  auto-submits a Draft record the moment it's created, so a lingering
   *  Draft normally never happens — except CRM Refund's cancellation-
   *  triggered auto-create, which deliberately leaves a real Draft the
   *  backend's own /:id/submit route accepts but this component's default
   *  showSubmit logic didn't know about, leaving that row with no action at
   *  all. Additive and opt-in so every other caller is unaffected. */
  extraSubmitStatuses?: string[];
  /** Draw in the drawing-sheet style even where it can't be detected: inside a dialog, which renders outside the
   *  page's sheet. */
  sheet?: boolean;
  /** Where a rejection may send the record back to (default first) — shown
   *  as a choice when there is more than one; the chosen one goes as `toStage`. */
  sendBackChoices?: SendBackChoice[];
}

export type SendBackChoice = {
  value: string;
  label: string;
  note?: string;
  /** A reason must be typed before this send-back can be confirmed (the box stops saying "optional"). */
  needsReason?: boolean;
  /** Wording for this send-back: the confirm button, the reason box, and the toast once it's done. */
  confirmLabel?: string;
  reasonLabel?: string;
  doneMessage?: string;
};

/** Pick where a send-back goes — the inbox's Reject and the booking's Send Back share it. */
export function SendBackChoices({ choices, value, onChange }: { choices: SendBackChoice[]; value: string | null; onChange: (v: string) => void }) {
  if (choices.length < 2) return null;
  const current = value ?? choices[0].value;
  return (
    <div className="space-y-1.5 text-sm" role="radiogroup" aria-label="Send back to">
      {choices.map((o) => (
        <label key={o.value} className="flex items-start gap-2 cursor-pointer">
          <input type="radio" name="send-back-to" className="mt-1" checked={current === o.value} onChange={() => onChange(o.value)} />
          <span><span className="font-medium">{o.label}</span>{o.note && <span className="text-muted-foreground text-xs"> — {o.note}</span>}</span>
        </label>
      ))}
    </div>
  );
}

export function ApprovalActions({
  status,
  recordId,
  endpoint,
  onSuccess,
  className,
  submitOnly = false,
  module,
  canAct,
  actionPathSuffix,
  reviewInstead,
  extraSubmitStatuses = [],
  sheet: sheetProp = false,
  sendBackChoices,
}: ApprovalActionsProps) {
  const [loading, setLoading] = useState<string | null>(null);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectNote, setRejectNote] = useState("");
  const [rejectTo, setRejectTo] = useState<string | null>(null);
  // The send-back picked in the Reject dialog (the first one until another is chosen).
  const choice = sendBackChoices?.length ? sendBackChoices.find((c) => c.value === rejectTo) ?? sendBackChoices[0] : undefined;
  const reasonMissing = !!choice?.needsReason && !rejectNote.trim();
  // Drawn in ink, squared, on a drawing-sheet page (the Approval Inbox); unchanged elsewhere.
  const rootRef = useRef<HTMLDivElement>(null);
  const sheet = useInSheet(rootRef) || sheetProp;
  const SK = "rounded-none h-8 px-3 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] gap-1.5 [&_svg]:size-3.5";

  // Approval Setup decides who may act; ask the server unless the caller
  // already knows. No module and no answer -> no Approve / Reject.
  const serverCanAct = useCanApprove(module, recordId, !submitOnly && canAct === undefined);
  const approver = canAct ?? serverCanAct;

  // ── Action handler ──────────────────────────────────────────────────────────
  async function handleAction(action: "submit" | "approve" | "reject") {
    setLoading(action);
    try {
      // Send both field spellings the various backend reject routes read —
      // most (crmSalesDeed, crmAgreements, crmNoc, etc.) read `Remarks`,
      // some older ones read `note`. This component is shared across every
      // module's approval inbox, so a single field name here silently
      // breaks rejection wherever the backend expects the other one: typing
      // a reason and confirming would 400 with "remarks are required" no
      // matter what was entered. Sending both is harmless — every route
      // destructures only the one key it actually reads.
      const body =
        action === "reject"
          ? { note: rejectNote, Remarks: rejectNote, ...(sendBackChoices?.length ? { toStage: rejectTo ?? sendBackChoices[0].value } : {}) }
          : undefined;
      const path = actionPathSuffix
        ? `${endpoint}/${recordId}/${actionPathSuffix}/${action}`
        : `${endpoint}/${recordId}/${action}`;
      const data = await authFetch(path, "PUT", body);
      if (action === "approve" && data?.partialFailure) {
        toast.warning(data.message || "Approval completed with a follow-up issue", data.crmLedgerRetryId ? {
          action: {
            label: "Retry CRM ledger",
            onClick: async () => {
              try {
                const result = await authFetch(`/api/crm/refunds/rebooking-transfer/${data.crmLedgerRetryId}/retry-ledger`, "PUT");
                if (result.partialFailure) toast.warning(result.message || "CRM ledger follow-up is still incomplete");
                else toast.success(result.message || "CRM ledger entries updated");
              } catch (err: unknown) {
                toast.error(err instanceof Error ? err.message : "CRM ledger retry failed");
              }
            },
          },
        } : undefined);
      } else if (
        action === "approve" &&
        data?.newStatus &&
        data.newStatus !== "Approved"
      ) {
        // Multi-level workflow: this was only one level of several — the record
        // is still Pending overall, so don't tell the user it's fully approved.
        toast.success(
          data.message ||
            `Level ${data.level} of ${data.totalLevels} approved — awaiting further approval`,
        );
      } else {
        toast.success(
          action === "submit"
            ? "Submitted for approval"
            : action === "approve"
              ? "Record approved"
              : choice?.doneMessage || "Record rejected",
        );
      }
      // Some modules' /approve route auto-triggers a follow-on step (e.g. CRM
      // Applications auto-creating a Booking) that can fail independently of
      // the approval itself — the approval still succeeds and stays committed,
      // but the caller needs to know the follow-on didn't happen instead of it
      // being silently dropped here. Surfaced as a warning, not an error, since
      // nothing about the approve action itself failed.
      if (action === "approve" && data?.bookingError) {
        toast.warning(data.bookingError);
      }
      if (action === "approve" && data?.crmWarning) {
        toast.warning(data.crmWarning);
      }
      if (action === "approve" && data?.brokerWarning) {
        toast.warning(data.brokerWarning);
      }
      if (action === "reject") {
        setRejectOpen(false);
        setRejectNote("");
        setRejectTo(null);
      }
      onSuccess?.(action, data);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Action failed";
      // If the record was already approved/rejected by another session, treat it
      // as success so the stale inbox entry is removed and the cache refreshes.
      const alreadyDone =
        /Cannot (approve|reject|submit) from status/i.test(msg) ||
        /already (approved|rejected)/i.test(msg);
      if (alreadyDone && (action === "approve" || action === "reject")) {
        toast.info("Already processed — refreshing inbox.");
        if (action === "reject") {
          setRejectOpen(false);
          setRejectNote("");
        }
        onSuccess?.(action);
      } else {
        toast.error(msg);
      }
    } finally {
      setLoading(null);
    }
  }

  // ── Render logic ────────────────────────────────────────────────────────────
  // No actions on terminal states
  if (status === "Approved" || status === "Fully Received") return null;

  // Draft is now auto-submitted on creation — no manual submit needed for new records.
  // Re-submit is still available if a record was Rejected.
  const showSubmit =
    status === "Rejected" ||
    status === "Issued" ||
    status === "Partially Received" ||
    (!!status && extraSubmitStatuses.includes(status));
  const showApproveReject = !submitOnly && status === "Pending" && approver;

  if (!showSubmit && !showApproveReject) return null;

  return (
    <div ref={rootRef} className={`flex items-center gap-2 ${className ?? ""}`}>
      {/* Submit button — visible to all users on Draft/Issued */}
      {showSubmit && (
        <button
          disabled={loading !== null}
          onClick={() => handleAction("submit")}
          title="Submit for Approval"
          className={sheet ? `${SK} inline-flex items-center border border-foreground text-foreground hover:bg-primary/10 disabled:opacity-50` : "relative inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[0.6875rem] font-semibold tracking-wide transition-all disabled:opacity-50 bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow-sm shadow-violet-500/30 hover:from-violet-500 hover:to-indigo-500 hover:shadow-md hover:shadow-violet-500/40 hover:-translate-y-px active:translate-y-0 active:shadow-sm"}
        >
          {loading === "submit" ? (
            <Loader2 className="w-3 h-3 animate-spin" />
          ) : (
            <SendHorizonal className="w-3 h-3" />
          )}
          Submit
        </button>
      )}

      {/* Approve/Reject — visible only to approver roles when Pending */}
      {showApproveReject && (
        <>
          {reviewInstead ? (
            <Button
              size="sm"
              className={sheet ? `${SK} border border-foreground bg-card text-foreground hover:bg-primary/10` : "gap-1.5 h-auto px-3 py-1.5 text-xs font-heading font-semibold bg-cyan-600 hover:bg-cyan-700 text-white [&_svg]:size-3.5"}
              onClick={reviewInstead.onClick}
            >
              <ClipboardCheck className="w-3.5 h-3.5" />
              {reviewInstead.label}
            </Button>
          ) : (
            <Button
              size="sm"
              className={sheet ? `${SK} bg-foreground text-card border border-foreground hover:bg-foreground/85` : "gap-1.5 h-auto px-3 py-1.5 text-xs font-heading font-semibold bg-emerald-600 hover:bg-emerald-700 text-white [&_svg]:size-3.5"}
              disabled={loading !== null}
              onClick={() => handleAction("approve")}
            >
              {loading === "approve" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3.5 h-3.5" />
              )}
              Approve
            </Button>
          )}

          <Button
            size="sm"
            className={sheet ? `${SK} bg-destructive text-white border border-destructive hover:bg-destructive/85` : "gap-1.5 h-auto px-3 py-1.5 text-xs font-heading font-semibold bg-red-600 hover:bg-red-700 text-white border-0 [&_svg]:size-3.5"}
            disabled={loading !== null}
            onClick={() => setRejectOpen(true)}
          >
            {loading === "reject" ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <XCircle className="w-3.5 h-3.5" />
            )}
            Reject
          </Button>
        </>
      )}

      {/* Rejection note dialog */}
      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent className={sheet ? "sheet-frame sm:max-w-md" : "sm:max-w-md"} style={sheet ? { margin: 0 } : undefined}>
          <DialogHeader>
            <DialogTitle className={sheet ? "font-heading text-lg font-bold tracking-tight pb-3 border-b border-foreground" : undefined}>{sheet ? "Reject record" : "Reject Record"}</DialogTitle>
          </DialogHeader>
          {sendBackChoices && <SendBackChoices choices={sendBackChoices} value={rejectTo} onChange={setRejectTo} />}
          <Textarea
            placeholder={choice?.reasonLabel || (choice?.needsReason ? "Reason (required)" : "Reason for rejection (optional but recommended)")}
            aria-required={choice?.needsReason || undefined}
            value={rejectNote}
            onChange={(e) => setRejectNote(e.target.value)}
            className="min-h-[100px]"
          />
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRejectOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={loading === "reject" || reasonMissing}
              title={reasonMissing ? "Give the reason first" : undefined}
              onClick={() => handleAction("reject")}
            >
              {loading === "reject" && (
                <Loader2 className="w-3.5 h-3.5 animate-spin mr-1" />
              )}
              {choice?.confirmLabel || "Confirm Rejection"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
