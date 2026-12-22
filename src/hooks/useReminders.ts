import { useState, useEffect, useCallback, useRef } from "react";
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import { useAuth } from "@/contexts/AuthContext";

import { isPrivilegedRole } from "@/contexts/auth.utils";
import { fmtDate as fmtDateWith } from "@/lib/format";
export type ReminderType =
  | "purchase_order"
  | "work_order"
  | "tds"
  | "grn"
  | "emi_installment"
  | "material_request"
  | "pdc"
  | "followup"
  | "followup_update"
  | "loan_emi"
  | "legal_verify"
  | "legal_approval"
  | "legal_deed"
  | "legal_search"
  | "legal_postreg"
  | "legal_activity";

// Which module owns each reminder type — drives the bell's "only this
// module's reminders" scoping everywhere except the Home dashboard, which
// shows every type unfiltered.
export const REMINDER_TYPE_MODULE: Record<ReminderType, string> = {
  purchase_order: "material",
  work_order: "material",
  grn: "material",
  emi_installment: "material",
  material_request: "material",
  tds: "finance",
  pdc: "finance",
  followup: "followup",
  followup_update: "followup",
  loan_emi: "loan",
  legal_verify: "legal",
  legal_approval: "legal",
  legal_deed: "legal",
  legal_search: "legal",
  legal_postreg: "legal",
  legal_activity: "legal",
};

export interface ReminderItem {
  id: string | number;
  type: ReminderType;
  title: string;
  subtitle: string;
  dueDate: string;
  urgency: "overdue" | "today" | "soon" | "upcoming";
  amount?: number;
  path: string;
}

export function classifyUrgency(dueDateStr: string): ReminderItem["urgency"] {
  const due = new Date(dueDateStr);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  due.setHours(0, 0, 0, 0);
  const diffDays = Math.floor((due.getTime() - today.getTime()) / 86400000);
  if (diffDays < 0) return "overdue";
  if (diffDays === 0) return "today";
  if (diffDays <= 7) return "soon";
  return "upcoming";
}

export function formatRelative(dueDateStr: string): string {
  const due = new Date(dueDateStr);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  due.setHours(0, 0, 0, 0);
  const diffDays = Math.floor((due.getTime() - today.getTime()) / 86400000);
  if (diffDays < 0) return `${Math.abs(diffDays)}d overdue`;
  if (diffDays === 0) return "Due today";
  return `Due in ${diffDays}d`;
}

export function formatDate(dateStr: string): string  {
  return fmtDateWith(dateStr, { format: { day: "numeric", month: "short"} });
}

async function fetchEmiReminders(): Promise<ReminderItem[]> {
  try {
    const res = await fetchWithAuth("/api/expense-booking/emi-reminders");
    if (!res.ok) return [];
    const rows: any[] = await res.json();
    return rows.map((inst) => ({
      id: `emi-${inst.expenseBookingId}-${inst.installmentNo}`,
      type: "emi_installment" as ReminderType,
      title: `${inst.refNumber || `${inst.parentDocNo}-EMI-${String(inst.installmentNo).padStart(2, "0")}`}`,
      subtitle: `${inst.projectName || inst.partyName || "Expense Booking"} · Installment ${inst.installmentNo}/${inst.totalInstallments ?? "?"}`,
      dueDate: String(inst.dueDate).slice(0, 10),
      urgency: classifyUrgency(String(inst.dueDate).slice(0, 10)),
      amount: inst.amount,
      path: `/material/expense-booking?view=${inst.expenseBookingId}`,
    }));
  } catch {
    return [];
  }
}

// Unpaid loan EMIs due within 7 days (or overdue) — the backend already
// filters to that window (see routes/loanSanction.js's /emi-reminders), so
// this is just a reshape into ReminderItems.
async function fetchLoanEmiReminders(): Promise<ReminderItem[]> {
  try {
    const res = await fetchWithAuth("/api/loan-sanction/emi-reminders");
    if (!res.ok) return [];
    const rows: any[] = await res.json();
    return rows.map((inst) => {
      const dueDate = String(inst.DueDate).slice(0, 10);
      return {
        id: `loan-emi-${inst.LoanId}-${inst.InstallmentNo}`,
        type: "loan_emi" as ReminderType,
        title: `${inst.LoanNo} · EMI ${inst.InstallmentNo}`,
        subtitle: `${inst.BorrowerName || "Loan"} · ₹${Number(inst.EMIAmount).toLocaleString("en-IN")}`,
        dueDate,
        urgency: classifyUrgency(dueDate),
        amount: inst.EMIAmount,
        path: `/loan/sanction?view=${inst.LoanId}`,
      };
    });
  } catch {
    return [];
  }
}

async function fetchMaterialRequestReminders(): Promise<ReminderItem[]> {
  try {
    const res = await fetchWithAuth("/api/material-requests?limit=500&page=1");
    if (!res.ok) return [];
    const raw = await res.json();
    const list: any[] = Array.isArray(raw) ? raw : (raw.data ?? []);

    const ACTIONABLE = new Set(["pending", "approved"]);

    return list
      .filter((r) => {
        const status = (r.Status || "").toLowerCase();
        // RequiredByDate is an optional field most requesters never fill
        // in — falling back to RequestDate (always set) is what actually
        // keeps MRs from being dropped out of the bell entirely.
        return ACTIONABLE.has(status) && (r.RequiredByDate || r.RequestDate);
      })
      .map((r) => {
        const dueDate = String(r.RequiredByDate || r.RequestDate).slice(0, 10);
        return {
          id: `mr-${r.MRId}`,
          type: "material_request" as ReminderType,
          title: `MR ${r.DocNo || `#${r.MRId}`}`,
          subtitle: `${r.ProjectName || r.CompanyName || "Material Request"} · ${r.Status} · ${r.Priority || "Normal"} priority`,
          dueDate,
          urgency: classifyUrgency(dueDate),
          path: `/material/material-request?view=${r.MRId}`,
        };
      });
  } catch {
    return [];
  }
}

// Pending PDCs due soon plus overdue-but-unmatched ones — both surface as
// bell reminders (the report itself is the source of truth; this just
// re-shapes its rows into ReminderItems). "Overdue" from the report already
// means Pending + ChequeDate < today, so a single fetch covers both halves
// of the spec's due-soon/overdue split; classifyUrgency below re-derives the
// bucket per row from ChequeDate so ordering (overdue > today > soon) stays
// consistent with every other reminder source.
// Legal pending work for this user (verification / approval queues, deed, deed-search and post-registration due dates).
async function fetchLegalReminders(): Promise<ReminderItem[]> {
  const res = await fetchWithAuth("/api/legal/reminders");
  if (!res.ok) return [];
  const rows = (await res.json()) as Omit<ReminderItem, "urgency">[];
  return rows.map((r) => ({ ...r, urgency: classifyUrgency(r.dueDate) }));
}

async function fetchPdcReminders(): Promise<ReminderItem[]> {
  try {
    const res = await fetchWithAuth(
      "/api/reports/pdc?status=Pending&limit=500",
    );
    const overdueRes = await fetchWithAuth(
      "/api/reports/pdc?status=Overdue&limit=500",
    );
    const rows: any[] = [];
    if (res.ok) rows.push(...((await res.json()).data ?? []));
    if (overdueRes.ok) rows.push(...((await overdueRes.json()).data ?? []));

    return rows
      .filter((r) => r.ChequeDate)
      .map((r) => {
        const dueDate = String(r.ChequeDate).slice(0, 10);
        return {
          id: `pdc-${r.SourceType}-${r.SourceID}`,
          type: "pdc" as ReminderType,
          title: `Cheque ${r.ChequeNo || r.SourceID}`,
          subtitle: `${r.PartyName || "Unknown"} · ${r.Direction} · ${r.BankName || "—"}`,
          dueDate,
          urgency: classifyUrgency(dueDate),
          amount: r.Amount,
          path: "/reports",
        };
      });
  } catch {
    return [];
  }
}

// Follow-Up task reminders — only tasks that actually have a scheduled
// (not-yet-done) follow-up reminder date surface here; a task's own DueDate
// alone doesn't (that's what the Follow-Up board's Overdue/Today buckets are
// for), so the bell reflects "you told yourself to check back on this."
async function fetchFollowUpReminders(): Promise<ReminderItem[]> {
  try {
    const res = await fetchWithAuth("/api/task-master/followup-board");
    if (!res.ok) return [];
    const rows: any[] = await res.json().catch((): never[] => []);
    return rows
      .filter((t) => t.NextFollowUpAt)
      .map((t) => {
        const dueDate = String(t.NextFollowUpAt).slice(0, 10);
        return {
          id: `followup-${t.Id}`,
          type: "followup" as ReminderType,
          title: `${t.TaskNo || `Task #${t.Id}`} · ${t.Subject}`,
          subtitle: t.CaseProjectName || t.CaseCompanyName || t.Department || "Follow-Up",
          dueDate,
          urgency: classifyUrgency(dueDate),
          path: `/followup?view=${t.Id}`,
        };
      });
  } catch {
    return [];
  }
}

// Recurring-task updates due from this person (Follow-up · My Updates): one per open period, gone from the bell
// once posted. The server lists only the signed-in person's own, so no page right is needed.
async function fetchRecurringUpdateReminders(): Promise<ReminderItem[]> {
  try {
    const res = await fetchWithAuth("/api/followup-recurring/my");
    if (!res.ok) return [];
    const { pending = [] }: { pending?: any[] } = await res.json().catch(() => ({}));
    return pending.map((e) => ({
      id: `followup-update-${e.id}`,
      type: "followup_update" as ReminderType,
      title: `${e.title} · ${e.frequency} update`,
      subtitle: `${e.periodLabel} · post it with a live photo`,
      dueDate: e.periodEnd,
      urgency: classifyUrgency(e.periodEnd),
      path: `/followup/my-updates?entry=${e.id}`,
    }));
  } catch {
    return [];
  }
}

export async function fetchCustomerReminders(): Promise<ReminderItem[]> {
  // /api/expense-booking is restricted to internal roles.
  // Return empty until a customer-scoped endpoint exists.
  return [];
}

// Roles that bypass page-level gating entirely (mirrors backend
// SUPERUSER_ROLES in middleware/permissions.js).

// Page keys (as stored in pagePermissions / RoleRights-derived rights) that
// gate each reminder source. Kept in sync with the candidate page keys
// middleware/permissions.js's getCandidatePageKeys() maps each module to.
const REMINDER_PAGE_KEYS: Record<string, string[]> = {
  purchase_order: ["purchase-orders"],
  grn: ["grn-master", "grns"],
  tds: ["tds-master"],
  work_order: ["work-order", "engineering-work-order"],
  // Every other source too: a reminder only shows to someone who may open the page it links to. (The server
  // already limits each list to the user's own projects.)
  expense_emi: ["expense-booking"],
  loan_emi: ["loan-sanction"],
  material_request: ["material-request"],
  pdc: ["reports"],
  followup: ["followup-dashboard"],
  legal: ["legal-approvals", "legal-land-master", "legal-land-enquiry"],
};

function hasReminderAccess(
  role: string | undefined,
  pagePermissions: { page: string; actions: string[] }[] | undefined,
  reminderType: keyof typeof REMINDER_PAGE_KEYS,
): boolean {
  if (role && isPrivilegedRole(role)) return true;
  if (!Array.isArray(pagePermissions)) return false;
  const candidates = REMINDER_PAGE_KEYS[reminderType];
  return pagePermissions.some(
    (p) =>
      candidates.includes(String(p.page).toLowerCase()) &&
      Array.isArray(p.actions) &&
      p.actions.map((a) => String(a).toLowerCase()).includes("view"),
  );
}

export async function fetchAllReminders(
  role?: string,
  pagePermissions?: { page: string; actions: string[] }[],
): Promise<ReminderItem[]> {
  if (role === "customer") return fetchCustomerReminders();

  // Only fetch the sources this user/role actually has view rights to —
  // previously this called all five endpoints unconditionally for every
  // role, which always 403'd (and logged console errors) for anyone whose
  // role lacked, e.g., Work Order or GRN access, even though the bell is
  // just a best-effort notification widget.
  const maybeFetch = (url: string, type: keyof typeof REMINDER_PAGE_KEYS) =>
    hasReminderAccess(role, pagePermissions, type)
      ? fetchWithAuth(url)
      : Promise.resolve(null);

  const [poRes, grnRes, tdsRes, woRes] = await Promise.allSettled([
    maybeFetch("/api/purchase-orders?limit=500", "purchase_order"),
    maybeFetch("/api/grns?limit=500", "grn"),
    maybeFetch("/api/tds-master", "tds"),
    maybeFetch("/api/work-orders?limit=100", "work_order"),
  ]);

  const toList = async (res: PromiseSettledResult<Response | null>) => {
    if (res.status !== "fulfilled" || !res.value || !res.value.ok) return [];
    const raw = await res.value.json().catch(() => ({}));
    return Array.isArray(raw) ? raw : (raw.data ?? []);
  };
  const grnList: any[] = await toList(grnRes);

  // PO/GRN reminders are a "build the next document" nudge — a PO reminder
  // is still relevant until a GRN exists against it, and a GRN reminder is
  // still relevant until an Invoice/Expense Booking exists against it,
  // *regardless* of the PO/GRN's own Approved status. Once that next link
  // in the chain has actually been created, the reminder has done its job
  // and should drop off — it no longer matters whether that next document
  // has itself been paid.
  const poIdsWithGrn = new Set<string>();
  for (const grn of grnList) {
    if (grn.POID) poIdsWithGrn.add(String(grn.POID));
  }

  const invoicedSources = new Set<string>();
  try {
    if (!hasReminderAccess(role, pagePermissions, "expense_emi")) throw new Error("not allowed");
    if (!hasReminderAccess(role, pagePermissions, "purchase_order") && !hasReminderAccess(role, pagePermissions, "grn")) throw new Error("not needed");
    const ebRes = await fetchWithAuth("/api/expense-booking?limit=200");
    if (ebRes.ok) {
      const ebRaw = await ebRes.json();
      const ebList: any[] = Array.isArray(ebRaw) ? ebRaw : (ebRaw.data ?? []);
      for (const eb of ebList) {
        const sourceType = String(eb.ESourceType || eb.eSourceType || "").toUpperCase();
        const sourceId = eb.ESourceId ?? eb.eSourceId;
        if (!sourceId) continue;
        if (sourceType === "PO" || sourceType === "WO_PO") {
          invoicedSources.add(`purchase_order-${sourceId}`);
        } else if (sourceType === "GRN") {
          invoicedSources.add(`grn-${sourceId}`);
        }
      }
    }
  } catch {
    // Best-effort — if this fails, PO/GRN reminders just fall back to the
    // chain-link check below (GRN existence for PO) rather than blocking
    // the whole bell.
  }

  const items: ReminderItem[] = [];
  const process = (
    list: any[],
    type: ReminderType,
    idKey: string,
    titlePre: string,
    route: string,
  ) => {
    list.forEach((obj: any) => {
      const d =
        obj.ExpectedDeliveryDate ||
        obj.PODate ||
        obj.GRNDate ||
        obj.ChequeDate ||
        obj.DueDate;
      const recordId = obj[idKey];
      if (!d || !recordId) return;

      // PO: drop once a GRN has been built against it.
      // GRN: drop once an Invoice/Expense Booking has been built against it.
      if (type === "purchase_order" && poIdsWithGrn.has(String(recordId))) return;
      if (
        (type === "purchase_order" || type === "grn") &&
        invoicedSources.has(`${type}-${recordId}`)
      )
        return;

      const urgency = classifyUrgency(d);

      // PO/GRN pages support `?view=<id>` deep-linking; cheque/TDS/work
      // order pages don't yet, so they keep landing on the plain list.
      const deepLinkable = type === "purchase_order" || type === "grn";

      items.push({
        id: `${type}-${recordId}`,
        type,
        title: `${titlePre} #${obj.PurchaseOrderNo || obj.GRNNo || recordId}`,
        subtitle: obj.SupplierName || obj.PartyName || "Civilier System",
        dueDate: d,
        urgency,
        amount: obj.TotalAmount || obj.TDSAmount || obj.Amount,
        path: deepLinkable ? `${route}?view=${recordId}` : route,
      });
    });
  };

  const [poList, tdsList, woList] = await Promise.all([
    toList(poRes),
    toList(tdsRes),
    toList(woRes),
  ]);
  const ifAllowed = (type: keyof typeof REMINDER_PAGE_KEYS, fetcher: () => Promise<ReminderItem[]>) =>
    hasReminderAccess(role, pagePermissions, type) ? fetcher().catch(() => [] as ReminderItem[]) : Promise.resolve([] as ReminderItem[]);
  const [, emiItems, mrItems, pdcItems, followupItems, loanEmiItems, legalItems, recurringItems] = await Promise.all([
    Promise.resolve().then(() => {
      process(poList, "purchase_order", "PurchaseOrderID", "PO", "/material/purchase-order");
      process(grnList, "grn", "GRNID", "GRN", "/material/grn");
      process(tdsList, "tds", "Id", "TDS", "/masters/tds");
      process(woList, "work_order", "Id", "WO", "/material/work-order");
    }),
    ifAllowed("expense_emi", fetchEmiReminders),
    ifAllowed("material_request", fetchMaterialRequestReminders),
    ifAllowed("pdc", fetchPdcReminders),
    ifAllowed("followup", fetchFollowUpReminders),
    ifAllowed("loan_emi", fetchLoanEmiReminders),
    ifAllowed("legal", fetchLegalReminders),
    // A person's own recurring-task updates: everyone's, no page right needed.
    fetchRecurringUpdateReminders(),
  ]);
  items.push(...legalItems);
  items.push(...recurringItems);

  items.push(...emiItems);
  items.push(...mrItems);
  items.push(...pdcItems);
  items.push(...followupItems);
  items.push(...loanEmiItems);

  return items.sort((a, b) => {
    const order = { overdue: 0, today: 1, soon: 2, upcoming: 3 };
    return order[a.urgency] - order[b.urgency];
  });
}

// useReminders is mounted by several components at once (sidebar, mobile
// nav, bell, login popup), each of which used to run its own full fetch —
// every page load fired the same ~7 requests 4 times. Instances now share
// one in-flight/recent result; a manual refresh always bypasses it.
const SHARED_TTL_MS = 10_000;
let shared: { key: string; at: number; promise: Promise<ReminderItem[]> } | null = null;

function fetchRemindersShared(
  role: string,
  pagePermissions: { page: string; actions: string[] }[] | undefined,
  force: boolean,
): Promise<ReminderItem[]> {
  const key = `${role}|${JSON.stringify(pagePermissions ?? null)}`;
  if (!force && shared && shared.key === key && Date.now() - shared.at < SHARED_TTL_MS) {
    return shared.promise;
  }
  const promise = fetchAllReminders(role, pagePermissions);
  shared = { key, at: Date.now(), promise };
  promise.catch(() => {
    if (shared?.promise === promise) shared = null;
  });
  return promise;
}

/** Runs `fn` when the browser is idle (or after 2.5 s at the latest). Returns a cancel function. */
export function runWhenIdle(fn: () => void): () => void {
  if (typeof window === "undefined") {
    fn();
    return () => {};
  }
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof w.requestIdleCallback === "function") {
    const id = w.requestIdleCallback(fn, { timeout: 2500 });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = window.setTimeout(fn, 1500);
  return () => window.clearTimeout(id);
}

export function useReminders(options: { pollingInterval?: number } = {}) {
  const { pollingInterval = 0 } = options;
  const { currentUser } = useAuth();
  const role = currentUser?.role;
  const [reminders, setReminders] = useState<ReminderItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [isLocked, setIsLocked] = useState(false);

  const isFetching = useRef(false);
  const clickCount = useRef(0);
  const lockTimer = useRef<NodeJS.Timeout | null>(null);
  const failCount = useRef(0);
  const backoffTimer = useRef<NodeJS.Timeout | null>(null);

  const refresh = useCallback(
    async (isManual = false) => {
      if (isFetching.current || isLocked) return;

      if (isManual) {
        clickCount.current += 1;
        if (clickCount.current > 5) {
          setIsLocked(true);
          if (lockTimer.current) clearTimeout(lockTimer.current);
          lockTimer.current = setTimeout(() => {
            setIsLocked(false);
            clickCount.current = 0;
          }, 5000);
          return;
        }
        setTimeout(() => {
          clickCount.current = 0;
        }, 2000);
      }

      if (!role) {
        isFetching.current = false;
        return;
      }
      isFetching.current = true;
      if (isManual) setLoading(true);

      try {
        const items = await fetchRemindersShared(
          role,
          currentUser?.pagePermissions,
          isManual,
        );
        setReminders([...items]);
        failCount.current = 0;
      } catch {
        failCount.current += 1;
      } finally {
        setTimeout(() => {
          setLoading(false);
          isFetching.current = false;
        }, 600);
      }
    },
    [isLocked, role, currentUser?.pagePermissions],
  );

  useEffect(() => {
    if (!role) return;
    let cancelled = false;

    // The reminders badge is a nicety, but it downloads whole lists (POs, GRNs, work orders, expense bookings,
    // material requests, PDCs…). Started at page load those requests competed with the page's own data and
    // the browser's connection limit, so the first screen waited for them. Start once the page has settled.
    const cancelInitial = runWhenIdle(() => {
      if (!cancelled) void refresh();
    });

    if (pollingInterval <= 0) {
      return () => {
        cancelled = true;
        cancelInitial();
        if (backoffTimer.current) clearTimeout(backoffTimer.current);
      };
    }

    const schedule = () => {
      if (cancelled) return;

      const delay =
        failCount.current > 3
          ? Math.min(
              pollingInterval * Math.pow(2, failCount.current - 3),
              5 * 60 * 1000,
            )
          : pollingInterval;

      backoffTimer.current = setTimeout(() => {
        // Do NOT use .finally(schedule) because that can schedule twice
        // when the component unmounts/re-mounts or when refresh exits early.
        // Instead, schedule only after refresh() settles.
        void refresh(false).then(() => {
          if (!cancelled) schedule();
        });
      }, delay);
    };

    schedule();

    return () => {
      cancelled = true;
      if (backoffTimer.current) clearTimeout(backoffTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [role]);

  const badgeCount = reminders.length; // all items with a due date trigger the bell
  return { reminders, loading, badgeCount, refresh, isLocked };
}
