import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { safeHtml } from "@/utils/escapeHtml";
import { fmtINR, projectBelongsToCompany, totalWithGst, type BlockOption, type CompanyOption, type ProjectOption } from "../parkingMaster/config";

export { fmtINR, projectBelongsToCompany, totalWithGst, type BlockOption, type CompanyOption, type ProjectOption };

export const SLOT_API = "/api/parking-slot-master";
export const DROPDOWN_API = "/api/business/dropdown";
export const BLOCKS_API = "/api/block-master";
export const ALL = "all";

export type SlotStatusTab =
  | "all"
  | "available"
  | "locked"
  | "blocked"
  | "no_block"
  | "unrated";

export type SlotInventoryStatus = "Available" | "Booked" | "Allotted" | "On Hold" | "Blocked";

export interface RawParkingSlot {
  Id: number;
  ProjectId: number;
  ProjectName?: string | null;
  CompanyId?: number | null;
  BlockId?: number | null;
  BlockName?: string | null;
  SlotNo: string;
  ParkingType: string;
  IsActive?: boolean | number | null;
  CreatedAt?: string | null;
  UpdatedAt?: string | null;
  LockAllotmentId?: number | null;
  LockBookingId?: number | null;
  LockBookingNo?: string | null;
  LockApplicantName?: string | null;
  LockHoldId?: number | null;
  LockHoldUntil?: string | null;
  AllottedCharge?: number | null;
  AllottedGstRate?: number | null;
  AllottedTotalAmount?: number | null;
  AllottedParkingMasterId?: number | null;
  ApplicableRateId?: number | null;
  ApplicableCharge?: number | null;
  ApplicableGstRate?: number | null;
  IsBlockRateOverride?: boolean | number | null;
}

export interface ParkingSlotRow {
  id: number;
  companyId: string;
  companyName: string;
  projectId: string;
  projectName: string;
  blockId: string;
  blockName: string;
  slotNo: string;
  parkingType: string;
  isActive: boolean;
  status: SlotInventoryStatus;
  statusTone: "done" | "waiting" | "stopped" | "draft";
  isLocked: boolean;
  lockReason: string | null;
  lockAllotmentId: number | null;
  lockBookingId: number | null;
  lockBookingNo: string | null;
  lockApplicantName: string | null;
  lockHoldId: number | null;
  lockHoldUntil: string | null;
  allottedCharge: number | null;
  allottedGstRate: number | null;
  allottedTotalAmount: number | null;
  allottedParkingMasterId: number | null;
  applicableRateId: number | null;
  applicableCharge: number | null;
  applicableGstRate: number | null;
  applicableTotal: number | null;
  effectiveTotal: number | null;
  isBlockRateOverride: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ParkingSlotInspectorResponse {
  slot: RawParkingSlot;
  applicableRate: {
    Id: number;
    BlockId: number | null;
    Charge: number;
    GstRate: number;
    IsActive: boolean | number;
    IsBlockOverride: boolean | number;
  } | null;
  allotments: Array<{
    Id: number;
    BookingId: number | null;
    ApplicationId: number | null;
    IsActive: boolean | number;
    RateSnapshot?: number | null;
    GstRateSnapshot?: number | null;
    TotalAmount: number | null;
    BookingNo: string | null;
    BookingStatus: string | null;
    ApplicantName: string | null;
  }>;
}

export interface ParkingSlotFormState {
  companyId: string;
  projectId: string;
  blockId: string;
  slotNo: string;
  parkingType: string;
  isActive: boolean;
}

const STATUS_TONE_MAP: Record<SlotInventoryStatus, "done" | "waiting" | "stopped" | "draft"> = {
  Available: "done",
  "On Hold": "waiting",
  Booked: "stopped",
  Allotted: "stopped",
  Blocked: "draft",
};

export function computeSlotStatus(item: {
  isActive: boolean;
  lockAllotmentId: number | null;
  lockBookingNo: string | null;
  lockHoldId: number | null;
}): SlotInventoryStatus {
  if (!item.isActive) return "Blocked";
  if (item.lockAllotmentId != null) return item.lockBookingNo ? "Booked" : "Allotted";
  if (item.lockHoldId != null) return "On Hold";
  return "Available";
}

export function slotLockReason(item: {
  lockAllotmentId: number | null;
  lockBookingNo: string | null;
  lockHoldId: number | null;
}): string | null {
  if (item.lockAllotmentId != null) {
    return item.lockBookingNo ? `Booked (${item.lockBookingNo})` : "Currently allotted";
  }
  if (item.lockHoldId != null) return "Currently on hold";
  return null;
}

export function normalizeParkingSlots(
  rawSlots: RawParkingSlot[],
  projects: ProjectOption[],
  companies: CompanyOption[],
): ParkingSlotRow[] {
  const projectMap = new Map<string, ProjectOption>();
  for (const p of projects) projectMap.set(String(p.id), p);

  const companyMap = new Map<string, string>();
  for (const c of companies) companyMap.set(String(c.id), c.name);

  return rawSlots.map((item) => {
    const project = projectMap.get(String(item.ProjectId));
    const resolvedCompanyId = item.CompanyId ?? project?.company_id ?? "";
    const companyIdStr = resolvedCompanyId !== "" && resolvedCompanyId !== null ? String(resolvedCompanyId) : "";
    const isActive = Boolean(item.IsActive);
    const lockAllotmentId = item.LockAllotmentId ?? null;
    const lockBookingNo = item.LockBookingNo ?? null;
    const lockHoldId = item.LockHoldId ?? null;
    const status = computeSlotStatus({ isActive, lockAllotmentId, lockBookingNo, lockHoldId });
    const lockReason = slotLockReason({ lockAllotmentId, lockBookingNo, lockHoldId });
    const hasRate = item.ApplicableRateId != null && item.ApplicableCharge != null;
    const charge = hasRate ? Number(item.ApplicableCharge) : null;
    const gst = hasRate ? Number(item.ApplicableGstRate ?? 18) : null;
    const applicableTotal = charge != null && gst != null ? totalWithGst(charge, gst) : null;
    const allottedTotalAmount = item.AllottedTotalAmount != null ? Number(item.AllottedTotalAmount) : null;

    return {
      id: item.Id,
      companyId: companyIdStr,
      companyName: companyMap.get(companyIdStr) || (companyIdStr ? `Company #${companyIdStr}` : "Unassigned"),
      projectId: String(item.ProjectId),
      projectName: item.ProjectName?.trim() || project?.name || `Project #${item.ProjectId}`,
      blockId: item.BlockId != null ? String(item.BlockId) : "",
      blockName: item.BlockName?.trim() || "",
      slotNo: item.SlotNo || "",
      parkingType: item.ParkingType || "Open",
      isActive,
      status,
      statusTone: STATUS_TONE_MAP[status],
      isLocked: lockReason !== null,
      lockReason,
      lockAllotmentId,
      lockBookingId: item.LockBookingId ?? null,
      lockBookingNo,
      lockApplicantName: item.LockApplicantName ?? null,
      lockHoldId,
      lockHoldUntil: item.LockHoldUntil ?? null,
      allottedCharge: item.AllottedCharge != null ? Number(item.AllottedCharge) : null,
      allottedGstRate: item.AllottedGstRate != null ? Number(item.AllottedGstRate) : null,
      allottedTotalAmount,
      allottedParkingMasterId: item.AllottedParkingMasterId ?? null,
      applicableRateId: item.ApplicableRateId ?? null,
      applicableCharge: charge,
      applicableGstRate: gst,
      applicableTotal,
      effectiveTotal: applicableTotal ?? allottedTotalAmount,
      isBlockRateOverride: Boolean(item.IsBlockRateOverride),
      createdAt: item.CreatedAt || null,
      updatedAt: item.UpdatedAt || null,
    };
  });
}

export function buildParkingSlotFormState(
  row?: ParkingSlotRow | null,
  defaultType = "Open",
  defaults?: { companyId?: string; projectId?: string; blockId?: string },
): ParkingSlotFormState {
  if (row) {
    return {
      companyId: row.companyId || "",
      projectId: row.projectId || "",
      blockId: row.blockId || "",
      slotNo: row.slotNo || "",
      parkingType: row.parkingType || defaultType,
      isActive: row.isActive,
    };
  }
  return {
    companyId: defaults?.companyId && defaults.companyId !== ALL ? defaults.companyId : "",
    projectId: defaults?.projectId && defaults.projectId !== ALL ? defaults.projectId : "",
    blockId: defaults?.blockId && defaults.blockId !== ALL ? defaults.blockId : "",
    slotNo: "",
    parkingType: defaultType,
    isActive: true,
  };
}

export async function saveParkingSlot(
  id: number | null,
  payload: {
    ProjectId: number;
    BlockId: number | null;
    SlotNo: string;
    ParkingType: string;
    IsActive: boolean;
  },
) {
  const url = id ? `${SLOT_API}/${id}` : SLOT_API;
  const res = await fetchWithAuth(url, {
    method: id ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Failed to save parking slot");
  return data as { id?: number; reactivated?: boolean; message: string };
}

export async function toggleParkingSlotStatus(id: number, isActive: boolean) {
  const res = await fetchWithAuth(`${SLOT_API}/${id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ isActive }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Failed to update parking slot status");
  return data as { message: string };
}

export async function bulkUpdateParkingSlotStatus(ids: number[], isActive: boolean) {
  const res = await fetchWithAuth(`${SLOT_API}/bulk-status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, isActive }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Bulk status update failed");
  return data as { updated: number; skippedLocked: number; message: string };
}

export async function deleteParkingSlot(id: number) {
  const res = await fetchWithAuth(`${SLOT_API}/${id}`, { method: "DELETE" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Failed to delete parking slot");
  return data as { message: string };
}

export async function fetchParkingSlotInspector(id: number): Promise<ParkingSlotInspectorResponse> {
  const res = await fetchWithAuth(`${SLOT_API}/${id}/inspector`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Failed to load slot inspector");
  return data as ParkingSlotInspectorResponse;
}

export function generateSlotSequence(
  prefix: string,
  startNum: number,
  count: number,
  padWidth = 0,
  suffix = "",
): string[] {
  const safeCount = Math.max(0, Math.min(500, Math.floor(count)));
  const safeStart = Math.max(0, Math.floor(startNum));
  const p = prefix.trim();
  const s = suffix.trim();
  const list: string[] = [];
  for (let i = 0; i < safeCount; i++) {
    const numStr = String(safeStart + i).padStart(Math.max(0, Math.floor(padWidth)), "0");
    list.push(`${p}${numStr}${s}`);
  }
  return list;
}

export async function bulkGenerateParkingSlots(payload: {
  ProjectId: number;
  BlockId: number | null;
  ParkingType: string;
  SlotNumbers: string[];
  IsActive: boolean;
}) {
  const res = await fetchWithAuth(`${SLOT_API}/bulk`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Failed to generate parking slots");
  return data as {
    createdCount: number;
    reactivatedCount: number;
    skippedExisting: number;
    message: string;
  };
}

export async function bulkAssignParkingSlots(payload: {
  ids: number[];
  BlockId?: number | null;
  ParkingType?: string;
}) {
  const res = await fetchWithAuth(`${SLOT_API}/bulk-assign`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Failed to reassign parking slots");
  return data as {
    updated: number;
    skipped: number;
    message: string;
  };
}

export function printParkingSlotCard(row: ParkingSlotRow) {
  const win = window.open("", "_blank", "width=720,height=520");
  if (!win) return;
  const html = safeHtml`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Parking Slot - ${row.slotNo}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 28px; }
    h1 { font-size: 20px; margin: 0 0 4px; }
    .sub { color: #64748b; font-size: 13px; margin-bottom: 18px; }
    table { width: 100%; border-collapse: collapse; }
    th, td { border: 1px solid #cbd5e1; padding: 9px 12px; text-align: left; font-size: 13px; }
    th { background: #f8fafc; font-weight: 600; width: 35%; }
  </style>
</head>
<body>
  <h1>Parking Slot ${row.slotNo}</h1>
  <div class="sub">${row.companyName} · ${row.projectName}</div>
  <table>
    <tr><th>Slot No.</th><td>${row.slotNo}</td></tr>
    <tr><th>Block</th><td>${row.blockName || "No block assigned"}</td></tr>
    <tr><th>Parking Type</th><td>${row.parkingType}</td></tr>
    <tr><th>Inventory Status</th><td>${row.status}</td></tr>
    <tr><th>Price</th><td>${row.allottedTotalAmount != null ? `${fmtINR(row.allottedTotalAmount)} (Booked price)` : row.applicableTotal != null ? `${fmtINR(row.applicableTotal)} (incl. ${row.applicableGstRate ?? 18}% GST)` : "Price not set"}</td></tr>
    <tr><th>Availability</th><td>${row.lockReason || (row.isActive ? "Available for booking" : "Inactive")}</td></tr>
  </table>
</body>
</html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  win.print();
}
