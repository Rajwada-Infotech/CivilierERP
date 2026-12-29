/**
 * ApprovalStatusChain
 *
 * Single badge showing approval state. Display logic varies by workflow type:
 *
 *  sequential — show the latest approver's name (who last acted)
 *  any        — show who acted first (they unlocked the record)
 *  parallel   — show who acted most recently across all parallel approvers
 *
 * Badge format:  "{Level label} · {approverName} · Approved / Rejected / Pending"
 */

import { useEffect, useState } from "react";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { cn } from "@/lib/utils";
import { fmtDate as fmtDateWith } from "@/lib/format";

export type ApprovalTable =
  | "GoodsReceiptNotes"
  | "PurchaseOrders"
  | "DocAmendment"
  | "WorkOrderHeader"
  | "ExpenseBooking"
  | "NewPayment"
  | "MaterialIssues"
  | "MaterialIssueReturn"
  | "MaterialRequests"
  | "StockTransfers"
  | "BOQ"
  | "WorkDone"
  | "EngCheck"
  | "SaleOrders"
  | "VehicleInOut"
  | "Contract"
  | "JournalVoucher"
  | "InterCompanyTransfer"
  | "FundTransfer"
  | "DebitNote"
  | "CrmApplication"
  | "CrmBooking"
  | "CrmAgreement"
  | "CrmBrokerageMaster"
  | "CrmCancellation"
  | "CrmPropertyChangeRequest"
  | "CrmRefund"
  | "CrmUnitResale"
  | "CrmOwnershipChange"
  | "CrmGstNote"
  | "CrmTransferDeed"
  | "CrmNoc"
  | "CrmSalesDeed";

interface Approver {
  email: string | null;
  name: string | null;
  role: string | null;
  status: string;
  actionAt: string | null;
}

interface TrailStep {
  level: number;
  label: string;
  status: "Pending" | "Approved" | "Rejected";
  approverEmail: string | null;
  approverName: string | null;
  role: string | null;
  actionAt: string | null;
  note: string | null;
  approvers?: Approver[]; // parallel only
  workflowType?: string;
}

export interface TrailData {
  workflowName: string | null;
  workflowType: string;
  steps: TrailStep[];
  currentLevel: number;
  fullyApproved: boolean;
  hasRejection: boolean;
  totalLevels: number;
}

interface Props {
  table: ApprovalTable;
  recordId: string | number | null | undefined;
  compact?: boolean; // kept for compat, no-op
  className?: string;
  /** Rendered instead of null when there's no workflow/trail yet for this
   *  record (e.g. no active workflow configured, or steps haven't started).
   *  Lets callers show a plain status pill as a graceful fallback rather
   *  than an empty cell. */
  fallback?: React.ReactNode;
  /** Skips this component's own GET /trail fetch and renders straight from
   *  a trail the caller already has — pass `undefined` (the default, just
   *  omit the prop) for the normal one-fetch-per-badge behaviour, used by
   *  single-record detail views. A LIST page with many rows should instead
   *  batch-fetch every visible row's trail in one GET /trail/bulk call (see
   *  useApprovalTrailsBulk) and pass each row's result here — N rows each
   *  firing their own GET /trail was enough on its own to trip the per-user
   *  API rate limit (seen on Material Request's ~36-row list), which this
   *  component's own `fallback` silently masked as a plain status pill
   *  instead of surfacing the error, making it look like the richer badge
   *  was randomly reverting rather than being rate-limited. Pass `null`
   *  while the bulk fetch is still in flight (shows the loading pulse) and
   *  the resolved value (possibly still `null`, meaning no trail) once it
   *  completes.
   */
  preloaded?: TrailData | null;
  /** Shows the loading pulse while the caller's own bulk fetch (see
   *  `preloaded`) is still in flight. Ignored when `preloaded` is omitted. */
  preloadedLoading?: boolean;
}

function fmtDate(iso: string | null) {
  return fmtDateWith(iso, { format: { day: "numeric", month: "short"}, fallback: "" });
}

function badgeText(
  step: TrailStep,
  status: "Approved" | "Rejected" | "Pending",
): string {
  // Keep badge compact — just "L1 · Approved". Full name is in the tooltip.
  return `${step.label} · ${status}`;
}

function tooltipText(step: TrailStep): string {
  if (step.workflowType === "parallel" && step.approvers?.length) {
    return step.approvers
      .map(
        (a) =>
          `${a.name || a.email} — ${a.status}${a.actionAt ? ` (${fmtDate(a.actionAt)})` : ""}`,
      )
      .join("\n");
  }
  const name = step.approverName || step.approverEmail?.split("@")[0] || "";
  const when = step.actionAt ? ` (${fmtDate(step.actionAt)})` : "";
  const label = `${step.label}${name ? ` · ${name}` : ""}`;
  return label ? `${label}${when}` : step.label;
}

/** A record's approval trail (GET /api/approval-workflows/trail); skipped when the caller already has it. */
export function useApprovalTrail(table: ApprovalTable, recordId: string | number | null | undefined, skip = false, refreshKey?: unknown) {
  const [fetchedTrail, setFetchedTrail] = useState<TrailData | null>(null);
  const [fetchLoading, setFetchLoading] = useState(false);

  useEffect(() => {
    if (skip) return; // caller already fetched this via /trail/bulk
    if (!recordId) return;
    let cancelled = false;
    setFetchLoading(true);
    fetchWithAuth(
      `/api/approval-workflows/trail?module=${table}&id=${recordId}`,
    )
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((data: TrailData | null) => {
        // A failed request (e.g. 429 from a burst of concurrent card
        // fetches) or a malformed body must not be treated as a valid
        // trail — only accept it once it actually has a steps array.
        if (!cancelled) setFetchedTrail(data && Array.isArray(data.steps) ? data : null);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setFetchLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [table, recordId, skip, refreshKey]);
  return { trail: fetchedTrail, loading: fetchLoading };
}

export function ApprovalStatusChain({ table, recordId, className, fallback = null, preloaded, preloadedLoading = false }: Props) {
  const isPreloaded = preloaded !== undefined;
  const fetched = useApprovalTrail(table, recordId, isPreloaded);
  const trail = isPreloaded ? preloaded : fetched.trail;
  const loading = isPreloaded ? preloadedLoading : fetched.loading;

  if (loading) {
    return (
      <div className={cn("flex gap-1 items-center", className)}>
        <div className="h-3 w-24 bg-muted animate-pulse" />
      </div>
    );
  }

  if (!trail) return <>{fallback}</>;

  // Filter out Level 0 (submission marker) — resilient even if backend sends it
  const steps = trail.steps.filter((s) => s.level > 0);
  if (steps.length === 0) return <>{fallback}</>;

  const fullyApproved = steps.every((s) => s.status === "Approved");
  const rejectedStep = steps.find((s) => s.status === "Rejected");
  const currentStep =
    steps.find((s) => s.status !== "Approved") ?? steps[steps.length - 1];

  // A square mark and the level in capitals, in the theme's own tones: solid once every level has approved, hatched
  // while one is pending, red when a level has rejected.
  const mark = (tone: "done" | "waiting" | "stopped", title: string, children: React.ReactNode) => {
    const ink = tone === "stopped" ? "hsl(var(--destructive))" : "hsl(var(--foreground))";
    return (
      <span
        title={title}
        className={cn("inline-flex items-center gap-1.5 font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] whitespace-nowrap", className)}
        style={{ color: ink }}
      >
        <i
          className="shrink-0"
          style={{
            width: 8,
            height: 8,
            border: `1px solid ${ink}`,
            background:
              tone === "stopped"
                ? "hsl(var(--destructive))"
                : tone === "waiting"
                  ? "repeating-linear-gradient(135deg, hsl(var(--foreground)) 0, hsl(var(--foreground)) 1px, transparent 1px, transparent 3px)"
                  : "hsl(var(--primary))",
          }}
        />
        {children}
      </span>
    );
  };

  if (fullyApproved) {
    const last = steps[steps.length - 1];
    return mark("done", tooltipText(last), badgeText(last, "Approved"));
  }

  if (rejectedStep) {
    return mark("stopped", tooltipText(rejectedStep), badgeText(rejectedStep, "Rejected"));
  }

  // A page that prints its live DOM (window.print(), e.g. SaleOrder.tsx's
  // preview) has no separate "print HTML" to intercept — whatever's on
  // screen gets printed as-is. "Pending" is a live system state, not
  // something to hand someone as paperwork, so a printed copy reads
  // "Provisional" instead via a print-only swap; the on-screen badge is
  // unaffected (print:hidden / print-only pair, not a prop toggle).
  return mark(
    "waiting",
    tooltipText(currentStep),
    <>
      <span className="print:hidden">{badgeText(currentStep, "Pending")}</span>
      <span className="hidden print:inline">{currentStep.label} · Provisional</span>
    </>,
  );
}

/**
 * The whole approval trail as a vertical timeline: each level, who acted (every approver on a parallel level), when,
 * and their note. For a record page; the one-line ApprovalStatusChain above stays for lists.
 */
export function ApprovalTrailTimeline({ table, recordId, empty, refreshKey }: {
  table: ApprovalTable; recordId: string | number | null | undefined; empty?: React.ReactNode; refreshKey?: unknown;
}) {
  const { trail, loading } = useApprovalTrail(table, recordId, false, refreshKey);
  if (loading) return <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-8 rounded bg-muted animate-pulse" />)}</div>;
  const steps = (trail?.steps ?? []).filter((s) => s.level > 0);
  if (!trail || steps.length === 0) return <>{empty ?? <span className="text-muted-foreground">No approval steps recorded.</span>}</>;
  const tone = (st: string) =>
    st === "Approved" ? "bg-emerald-600 text-white border-emerald-600"
      : st === "Rejected" ? "bg-rose-600 text-white border-rose-600"
        : "bg-card text-amber-600 border-amber-500";
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : null);
  return (
    <div>
      {trail.workflowName && <div className="mb-3 text-xs text-muted-foreground">{trail.workflowName} · {steps.length} level{steps.length === 1 ? "" : "s"}</div>}
      <ol className="relative ml-3 border-l border-border space-y-4">
        {steps.map((st) => {
          const people = st.workflowType === "parallel" && st.approvers?.length
            ? st.approvers
            : [{ name: st.approverName, email: st.approverEmail, role: st.role, status: st.status, actionAt: st.actionAt }];
          return (
            <li key={st.level} className="relative pl-5">
              <span className={cn("absolute -left-[9px] top-0.5 w-[18px] h-[18px] rounded-full border-2 flex items-center justify-center text-[0.5625rem] font-bold", tone(st.status))}>
                {st.status === "Approved" ? "✓" : st.status === "Rejected" ? "✕" : st.level}
              </span>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[0.8125rem] font-semibold">{st.label}</span>
                <span className={cn("text-[0.6875rem] font-semibold", st.status === "Approved" ? "text-emerald-600" : st.status === "Rejected" ? "text-rose-600" : "text-amber-600")}>{st.status}</span>
              </div>
              {people.map((p, i) => (
                <div key={i} className="mt-0.5 text-xs text-muted-foreground">
                  {p.name || p.email || (st.status === "Pending" ? "Waiting for an approver" : "—")}
                  {p.role ? ` · ${p.role}` : ""}
                  {when(p.actionAt) ? ` · ${when(p.actionAt)}` : ""}
                  {people.length > 1 && p.status !== st.status ? ` · ${p.status}` : ""}
                </div>
              ))}
              {st.note && <p className="mt-1 text-xs rounded-md bg-muted/60 px-2 py-1.5 whitespace-pre-line">{st.note}</p>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
