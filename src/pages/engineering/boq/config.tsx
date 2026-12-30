// Types, number / date helpers, line and form conversions, the field and detail-row wrappers shared by the BOQ page and its parts.
import { fetchWithAuth } from "@/lib/fetchWithAuth";
import React from "react";
import { fmtAmount as fmtAmountWith, fmtDate } from "@/lib/format";
export { fmtDate };

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface BoqItem {
  Id?: number;
  _key: string;
  /** The BOQ Activity (Activity Master id) this item is required for; "" = none. */
  activityId: string;
  activityName: string;
  itemId: string;
  itemName: string;
  itemCode: string;
  description: string;
  quantity: string;
  /** Wastage on top of the quantity, in % — Amount = Qty × (1 + Wastage %) × Rate. */
  wastage: string;
  uomName: string;
  rate: string;
  tax: string;
  amount: number;
}

/** A BOQ equipment line (dbo.BoqEquipment): equipment from the Equipment Master, the activity it serves, qty × rate. */
export interface BoqEquipmentLine {
  Id?: number;
  _key?: string;
  equipmentId: string;
  equipmentName: string;
  equipmentCode: string;
  activityId: string;
  activityName: string;
  description: string;
  quantity: string;
  uomName: string;
  rate: string;
  tax: string;
  amount: number;
}
/** An Equipment Master record as the BOQ picker needs it. */
export interface EquipmentOption {
  id: string;
  name: string;
  code: string;
  uom: string;
  rate: number | null;
  isActive: boolean;
}

/** One row of an activity line's breakdown: a Work Type and how many of it. */
export interface BreakdownRow {
  type: string;
  count: string;
}

export interface BoqActivity {
  Id?: number;
  /** What the line is made of, by Work Type ("Pile 600 mm dia" × 17). Checking makes one unit per number. */
  breakdown: BreakdownRow[];
  _key: string;
  /** Total area of the activity (optional) — with Qty it is the basis for per-unit figures. */
  area: string;
  /** Activity Group picked first; the activity can only come from this group. */
  groupId: string;
  groupName: string;
  activityId: string;
  activityName: string;
  activityCode: string;
  description: string;
  quantity: string;
  uomName: string;
  rate: string;
  tax: string;
  amount: number;
}

export interface BoqRecord {
  BoqID: number;
  BoqNo: string;
  BoqDate: string;
  CompanyId: number | null;
  CompanyName?: string;
  ProjectId: number | null;
  ProjectName?: string;
  /** The project's logo (data URL or address) from the Project master; shown in the print header. */
  ProjectLogo?: string | null;
  Description: string;
  TotalAmount: number;
  Status: "Draft" | "Pending" | "Approved" | "Rejected";
  Remarks: string;
  DocTypeId: number | null;
  DocNo: string;
  DocTypePrefix?: string;
  DocTypeDescription?: string;
  CreatedBy?: string;
  CreatedAt?: string;
  UpdatedBy?: string;
  UpdatedAt?: string;
  ApprovedBy?: string;
  RejectedBy?: string;
  RejectionNote?: string;
  /** Where this estimation is for (migration 637). */
  BlockId?: number | null;
  BlockName?: string | null;
  FloorNo?: string | null;
  RoomId?: number | null;
  RoomName?: string | null;
  BoqItems: BoqItem[];
  BoqActivities: BoqActivity[];
  /** Saved equipment rows (migration 724); absent on a BOQ from before the Equipment tab. */
  BoqEquipment?: any[];
}

export interface Company {
  id: number;
  label?: string;
  name?: string;
}
export interface Project {
  id: number;
  label?: string;
  name?: string;
  companyId?: number | null;
  companyIds?: string[];
}
export interface DocType {
  id: number;
  code: string;
  name: string;
  description: string;
}
export interface UomOption {
  Id: number;
  UOMName: string;
  UOMCode: string;
}
export interface ItemOption {
  id: string;
  name: string;
  code: string;
  uomCode: string;
  /** GST % from the item's HSN; null when it has none (the line keeps its Tax %). */
  taxPct?: number | null;
  /** false = disabled in Item Master: kept on lines that already use it, left out of the picker otherwise. */
  isActive?: boolean;
}
export interface ActivityOption {
  id: string;
  name: string;
  code: string;
  /** Activity Group (Activity Master, type 0) this activity belongs to. */
  groupId: string;
}
export interface ActivityGroupOption {
  id: string;
  name: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Utilities
// ─────────────────────────────────────────────────────────────────────────────

export let _uidSeed = 1;
export const uid = () => `k${_uidSeed++}`;

export const apiFetch = async (path: string, opts?: RequestInit) => {
  const url = `/api${path}`;
  const headers = new Headers(opts?.headers || {});
  if (!headers.has("Content-Type") && !(opts?.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetchWithAuth(url, { ...opts, headers });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json().catch(() => ({}));
};

export const fmt = (n: number) => fmtAmountWith(n, { currency: true, decimals: 2, emptyAsZero: true });


export const calcAmount = (qty: string, rate: string, wastagePct: string = "") =>
  (parseFloat(qty) || 0) * (1 + (parseFloat(wastagePct) || 0) / 100) * (parseFloat(rate) || 0);

/**
 * What an activity's per-unit figures are divided by: its Total Area when one is
 * entered, otherwise its Total Quantity.
 */
export const activityBasis = (a?: Pick<BoqActivity, "area" | "quantity">) => {
  return { value: parseFloat(a?.area ?? "") || 0, kind: "area" as const };
};

export const fmtQty = (n: number) =>
  n.toLocaleString("en-IN", { maximumFractionDigits: 4 });

export const blankItem = (): BoqItem => ({
  _key: uid(),
  activityId: "",
  activityName: "",
  itemId: "",
  itemName: "",
  itemCode: "",
  description: "",
  quantity: "",
  wastage: "",
  uomName: "",
  rate: "",
  tax: "18",
  amount: 0,
});

export const blankActivity = (): BoqActivity => ({
  _key: uid(),
  breakdown: [],
  area: "",
  groupId: "",
  groupName: "",
  activityId: "",
  activityName: "",
  activityCode: "",
  description: "",
  quantity: "1",
  uomName: "",
  rate: "",
  tax: "18",
  amount: 0,
});

export const rowToItem = (r: any): BoqItem => ({
  Id: r.Id,
  _key: uid(),
  activityId: r.ActivityId ?? "",
  activityName: r.ActivityName ?? "",
  itemId: r.ItemId ?? "",
  itemName: r.ItemName ?? "",
  itemCode: r.ItemCode ?? "",
  description: r.Description ?? "",
  quantity: String(r.Quantity ?? ""),
  wastage: Number(r.WastagePct ?? r.wastage) ? String(Number(r.WastagePct ?? r.wastage)) : "",
  uomName: r.UomName ?? "",
  rate: String(r.Rate ?? ""),
  tax: String(r.TaxPct ?? "18"),
  amount: parseFloat(r.LineAmount) || 0,
});

export const blankEquipment = (): BoqEquipmentLine => ({
  _key: uid(),
  equipmentId: "",
  equipmentName: "",
  equipmentCode: "",
  activityId: "",
  activityName: "",
  description: "",
  quantity: "",
  uomName: "",
  rate: "",
  tax: "18",
  amount: 0,
});

export const rowToEquipment = (r: any): BoqEquipmentLine => ({
  Id: r.Id,
  _key: uid(),
  equipmentId: r.EquipmentId != null ? String(r.EquipmentId) : "",
  equipmentName: r.EquipmentName ?? "",
  equipmentCode: r.EquipmentCode ?? "",
  activityId: r.ActivityId ?? "",
  activityName: r.ActivityName ?? "",
  description: r.Description ?? "",
  quantity: r.Quantity != null ? String(Number(r.Quantity)) : "",
  uomName: r.UomName ?? "",
  rate: r.Rate != null ? String(Number(r.Rate)) : "",
  tax: String(r.TaxPct ?? "18"),
  amount: parseFloat(r.LineAmount) || 0,
});

const parseBreakdown = (raw: unknown): BreakdownRow[] => {
  try {
    const v = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(v) ? v.map((b: any) => ({ type: String(b?.type ?? ""), count: b?.count != null ? String(b.count) : "" })) : [];
  } catch {
    return [];
  }
};

export const rowToActivity = (r: any): BoqActivity => ({
  Id: r.Id,
  _key: uid(),
  breakdown: parseBreakdown(r.Breakdown),
  // Total Qty is gone from activities — the area is the quantity. Older rows that
  // only had a Qty keep their amount by showing that Qty as the area.
  area: r.Area != null ? String(r.Area) : r.Quantity ? String(r.Quantity) : "",
  groupId: r.GroupId ?? "",
  groupName: r.GroupName ?? "",
  activityId: r.ActivityId ?? "",
  activityName: r.ActivityName ?? "",
  activityCode: r.ActivityCode ?? "",
  description: r.Description ?? "",
  quantity: "1",
  uomName: r.UomName ?? "",
  // Total Rate is the whole activity's price (not per unit). Rows saved as
  // area x unit-rate keep their amount by showing that amount as the Total Rate.
  rate: String(r.Quantity && Number(r.Quantity) !== 1 ? (r.LineAmount ?? r.Rate ?? "") : (r.Rate ?? "")),
  tax: String(r.TaxPct ?? "18"),
  amount: parseFloat(r.LineAmount) || 0,
});

export const buildPayload = (
  form: FormState,
  items: BoqItem[],
  activities: BoqActivity[],
  activityOptions: ActivityOption[] = [],
  activityGroups: ActivityGroupOption[] = [],
  equipment: BoqEquipmentLine[] = [],
) => ({
  BoqEquipment: equipment
    .filter((eq) => eq.equipmentName)
    .map((eq) => {
      const act = eq.activityId ? activities.find((a) => a.activityId === eq.activityId) : undefined;
      return {
        equipmentId: eq.equipmentId || null,
        equipmentName: eq.equipmentName,
        equipmentCode: eq.equipmentCode || null,
        activityId: act ? act.activityId : null,
        activityName: act ? act.activityName : null,
        description: eq.description,
        quantity: eq.quantity,
        uomName: eq.uomName,
        rate: eq.rate,
        tax: eq.tax,
        amount: eq.amount,
      };
    }),
  BoqNo: form.BoqNo || undefined,
  BoqDate: form.BoqDate,
  CompanyId: form.CompanyId ? Number(form.CompanyId) : null,
  ProjectId: form.ProjectId ? Number(form.ProjectId) : null,
  Description: form.Description,
  Remarks: form.Remarks,
  DocTypeId: form.DocTypeId ? Number(form.DocTypeId) : null,
  BlockId: form.BlockId ? Number(form.BlockId) : null,
  FloorNo: form.FloorNo || null,
  RoomId: null, // the form no longer asks for a room — a BOQ is for a block + floor
  finYear: form.FinYear || undefined,
  Status: form.Status,
  BoqItems: items.map((it) => {
    const act = it.activityId
      ? activities.find((a) => a.activityId === it.activityId)
      : undefined;
    return {
    activityId: act ? act.activityId : null,
    activityName: act ? act.activityName : null,
    itemId: it.itemId,
    itemName: it.itemName,
    itemCode: it.itemCode,
    description: it.description,
    quantity: it.quantity,
    wastage: it.wastage,
    uomName: it.uomName,
    unit: it.uomName,
    rate: it.rate,
    tax: it.tax,
    amount: it.amount,
    };
  }),
  BoqActivities: activities.map((ac) => ({
    groupId: ac.groupId || activityOptions.find((o) => o.id === ac.activityId)?.groupId || null,
    groupName:
      ac.groupName ||
      activityGroups.find(
        (g) => g.id === (ac.groupId || activityOptions.find((o) => o.id === ac.activityId)?.groupId),
      )?.name ||
      null,
    area: ac.area,
    breakdown: (ac.breakdown ?? [])
      .filter((b) => b.type.trim() && parseInt(b.count, 10) > 0)
      .map((b) => ({ type: b.type.trim(), count: parseInt(b.count, 10) })),
    activityId: ac.activityId,
    activityName: ac.activityName,
    activityCode: ac.activityCode,
    description: ac.description,
    quantity: "1",
    uomName: ac.uomName,
    unit: ac.uomName,
    rate: ac.rate,
    tax: ac.tax,
    amount: ac.amount,
  })),
});

// ─────────────────────────────────────────────────────────────────────────────
// Field wrapper
// ─────────────────────────────────────────────────────────────────────────────

export const Field = ({
  label,
  required,
  error,
  children,
}: {
  label: string;
  required?: boolean;
  error?: string;
  children: React.ReactNode;
}) => (
  <div className="space-y-1.5">
    <label className="block text-[0.625rem] uppercase tracking-[0.12em] font-semibold text-muted-foreground">
      {label} {required && <span className="text-destructive">*</span>}
    </label>
    {children}
    {error && <p className="text-[0.6875rem] text-destructive">{error}</p>}
  </div>
);

export const DetailRow = ({
  label,
  value,
}: {
  label: string;
  value?: React.ReactNode;
}) => (
  <div>
    <p className="text-[0.625rem] uppercase tracking-[0.12em] text-muted-foreground mb-1">
      {label}
    </p>
    <p className="font-medium text-foreground">{value || "—"}</p>
  </div>
);

// ─────────────────────────────────────────────────────────────────────────────
// Line Items Editor — redesigned
// ─────────────────────────────────────────────────────────────────────────────



// ─────────────────────────────────────────────────────────────────────────────
// Form state
// ─────────────────────────────────────────────────────────────────────────────

export interface FormState {
  BoqNo: string;
  BoqDate: string;
  CompanyId: string;
  ProjectId: string;
  FinYear: string;
  Description: string;
  Remarks: string;
  DocTypeId: string;
  Status: "Draft" | "Pending" | "Approved" | "Rejected";
  BlockId: string;
  FloorNo: string;
  RoomId: string;
}

export const canEditBoq = (status?: string | null) =>
  !status || status === "Draft" || status === "Rejected";

// Statuses the Edit button opens the form for. Pending stays Pending; Approved goes back for approval and needs
// the post-approval right (the server refuses otherwise, and the form shows its message).
export const canOpenBoqEdit = (status?: string | null) =>
  canEditBoq(status) || status === "Pending" || status === "Approved";

export const defaultForm = (finYear?: string): FormState => ({
  BoqNo: "",
  BoqDate: new Date().toISOString().slice(0, 10),
  CompanyId: "",
  ProjectId: "",
  FinYear: finYear ?? "",
  Description: "",
  Remarks: "",
  DocTypeId: "",
  Status: "Draft",
  BlockId: "",
  FloorNo: "",
  RoomId: "",
});

export const recordToForm = (r: BoqRecord): FormState => ({
  BoqNo: r.BoqNo ?? "",
  BoqDate: r.BoqDate?.slice(0, 10) ?? "",
  CompanyId: String(r.CompanyId ?? ""),
  ProjectId: String(r.ProjectId ?? ""),
  FinYear: (r as any).FinYear ?? "",
  Description: r.Description ?? "",
  Remarks: r.Remarks ?? "",
  DocTypeId: String(r.DocTypeId ?? ""),
  Status: r.Status ?? "Draft",
  BlockId: r.BlockId != null ? String(r.BlockId) : "",
  FloorNo: r.FloorNo != null ? String(r.FloorNo) : "",
  RoomId: r.RoomId != null ? String(r.RoomId) : "",
});

// ─────────────────────────────────────────────────────────────────────────────

/** GST on a set of lines: each line's amount (before tax) × its Tax %. */
export const linesTax = (rows: { amount: number | string; tax: string }[]) =>
  rows.reduce((s, r) => s + ((parseFloat(String(r.amount)) || 0) * (parseFloat(r.tax) || 0)) / 100, 0);
