import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { safeHtml } from "@/utils/escapeHtml";
import { fmtAmount as fmtAmountWith } from "@/lib/format";

export const BLOCK_API = "/api/block-master";
export const DROPDOWN_API = "/api/business/dropdown";
export const PAYMENT_PLANS_API = "/api/crm/payment-plans";
export const ALL = "all";

export type BlockStatusTab = "all" | "active" | "inactive" | "locked" | "specs_pending";

export interface CompanyOption {
  id: number;
  name: string;
}

export interface ProjectOption {
  id: number;
  name: string;
  company_id: number;
  company_ids?: string;
}

export interface PaymentPlanOption {
  Id: number;
  PlanName: string;
  IsActive: boolean | number;
  ProjectIds?: string | null;
}

export interface RawBlockRecord {
  Id: number;
  ProjectId: number;
  ProjectName?: string | null;
  BlockName?: string | null;
  IsActive?: boolean | number | null;
  CreatedAt?: string | null;
  UpdatedAt?: string | null;
  LockBookingNo?: string | null;
  LockHoldId?: number | null;
  PaymentPlanIds?: string | null;
  PaymentPlanNames?: string | null;
  InheritedPlanNames?: string | null;
  ProjectTypeId?: number | null;
  ProjectTypeName?: string | null;
  TypeName?: string | null;
  HasOwnType?: boolean | number | null;
  UnitCount?: number | null;
  BookedUnits?: number | null;
  HeldUnits?: number | null;
  AvailableUnits?: number | null;
  ParkingSlotCount?: number | null;
  AllottedParkingCount?: number | null;
  FloorCount?: number | null;
  SpecCount?: number | null;
  SpecUnitTypeCount?: number | null;
}

export interface ProjectTypeOption {
  Id: number;
  Name: string;
  HasFloors?: boolean | number;
  SellsLand?: boolean | number;
  SellsConstruction?: boolean | number;
  SellsResidential?: boolean | number;
  SellsCommercial?: boolean | number;
}

export interface BlockRow {
  id: number;
  companyId: string;
  companyName: string;
  projectId: string;
  projectName: string;
  blockName: string;
  projectTypeId: string;
  typeName: string;
  projectTypeName: string;
  hasOwnType: boolean;
  paymentPlanIds: string[];
  paymentPlanNames: string;
  inheritedPlanNames: string;
  isActive: boolean;
  lockBookingNo: string | null;
  lockHoldId: number | null;
  isLocked: boolean;
  unitCount: number;
  bookedUnits: number;
  heldUnits: number;
  availableUnits: number;
  parkingSlotCount: number;
  allottedParkingCount: number;
  floorCount: number;
  specCount: number;
  specUnitTypeCount: number;
  specsPending: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface SpecRow {
  unitType: string;
  carpetArea: string;
  builtUpArea: string;
  superBuiltUpArea: string;
  openTerrace: string;
  baseRate: string;
}

export interface BlockSpecSyncSummaryEntry {
  total: number;
  locked: number;
  syncable: number;
}

export interface BlockSpecsResponse {
  unitTypes: string[];
  specs: Array<{
    Id?: number;
    BlockId?: number;
    UnitType: string;
    CarpetAreaSqFt?: number | null;
    BuiltUpAreaSqFt?: number | null;
    SuperBuiltUpAreaSqFt?: number | null;
    OpenTerraceAreaSqFt?: number | null;
    BaseRatePerSqFt?: number | null;
  }>;
  syncSummary?: Record<string, BlockSpecSyncSummaryEntry>;
}

export interface BlockInspectorUnitItem {
  id: number;
  unitName: string;
  floorNo: number | null;
  unitType: string | null;
  unitKind: string | null;
  status: "Available" | "Booked" | "On Hold" | "Applied" | "Inactive";
  sbuArea: number | null;
  carpetArea: number | null;
  ratePerSqFt: number | null;
  bookingNo: string | null;
  holdId: number | null;
  applicationNo: string | null;
}

export interface BlockInspectorResponse {
  block: {
    id: number;
    projectId: number;
    projectName: string | null;
    blockName: string;
    isActive: boolean;
    typeName: string | null;
    projectTypeName: string | null;
    hasOwnType: boolean;
  };
  effectivePlans: {
    source: "block" | "project" | "global";
    plans: PaymentPlanOption[];
  };
  units: {
    summary: {
      totalActive: number;
      available: number;
      booked: number;
      held: number;
      applied: number;
      inactive: number;
    };
    items: BlockInspectorUnitItem[];
  };
  parking: {
    total: number;
    allotted: number;
    available: number;
  };
  floors: number[];
  dependencies: {
    lockReason: string | null;
    /** A sentence such as "still has 24 Unit(s) referencing it …", or null when nothing does. */
    hardBlockers: string | null;
    floorSetupCount: number;
    unitTemplateCount: number;
    parkingTemplateCount: number;
    activeRoomCount: number;
  };
}

export interface BlockUpsertPayload {
  ProjectId: number;
  BlockName: string;
  ProjectTypeId?: number | null;
  PaymentPlanIds: number[];
  IsActive: boolean;
}

export const companiesOf = (p: { company_id?: number; company_ids?: string }): string[] =>
  String(p.company_ids ?? p.company_id ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

export function normalizeBlocks(
  raw: RawBlockRecord[],
  projects: ProjectOption[],
  companies: CompanyOption[],
): BlockRow[] {
  const projectById = new Map<number, ProjectOption>();
  for (const p of projects) projectById.set(p.id, p);

  const companyNameById = new Map<string, string>();
  for (const c of companies) companyNameById.set(String(c.id), c.name);

  return raw.map((item) => {
    const project = projectById.get(item.ProjectId);
    const primaryCompanyId = project ? String(project.company_id) : "";
    const companyIds = project ? companiesOf(project) : [];
    const companyName =
      companyIds
        .map((cid) => companyNameById.get(cid))
        .filter(Boolean)
        .join(", ") || "";
    const unitCount = Number(item.UnitCount ?? 0) || 0;
    const bookedUnits = Number(item.BookedUnits ?? 0) || 0;
    const heldUnits = Number(item.HeldUnits ?? 0) || 0;
    const availableUnits =
      item.AvailableUnits != null
        ? Number(item.AvailableUnits) || 0
        : Math.max(0, unitCount - bookedUnits - heldUnits);
    const parkingSlotCount = Number(item.ParkingSlotCount ?? 0) || 0;
    const allottedParkingCount = Number(item.AllottedParkingCount ?? 0) || 0;
    const floorCount = Number(item.FloorCount ?? 0) || 0;
    const specCount = Number(item.SpecCount ?? 0) || 0;
    const specUnitTypeCount = Number(item.SpecUnitTypeCount ?? 0) || 0;
    const isActive = Boolean(item.IsActive);
    const lockBookingNo = item.LockBookingNo ?? null;
    const lockHoldId = item.LockHoldId ?? null;
    return {
      id: item.Id,
      companyId: primaryCompanyId,
      companyName,
      projectId: String(item.ProjectId),
      projectName: item.ProjectName ?? project?.name ?? "",
      blockName: item.BlockName ?? "",
      projectTypeId: item.ProjectTypeId != null ? String(item.ProjectTypeId) : "",
      typeName: item.TypeName ? String(item.TypeName) : "",
      projectTypeName: item.ProjectTypeName ? String(item.ProjectTypeName) : "",
      hasOwnType: Boolean(item.HasOwnType),
      paymentPlanIds: item.PaymentPlanIds
        ? String(item.PaymentPlanIds).split(",").map((x) => x.trim()).filter(Boolean)
        : [],
      paymentPlanNames: item.PaymentPlanNames ?? "",
      inheritedPlanNames: item.InheritedPlanNames ?? "",
      isActive,
      lockBookingNo,
      lockHoldId,
      isLocked: Boolean(lockBookingNo || lockHoldId != null || unitCount > 0 || parkingSlotCount > 0),
      unitCount,
      bookedUnits,
      heldUnits,
      availableUnits,
      parkingSlotCount,
      allottedParkingCount,
      floorCount,
      specCount,
      specUnitTypeCount,
      specsPending: isActive && specUnitTypeCount > 0 && specCount < specUnitTypeCount,
      createdAt: item.CreatedAt ?? null,
      updatedAt: item.UpdatedAt ?? null,
    };
  });
}

export function deleteLockReason(row: BlockRow): string | null {
  if (row.lockBookingNo) return `Unit booked (${row.lockBookingNo})`;
  if (row.lockHoldId != null) return "Unit or parking slot on hold";
  if (row.unitCount > 0) return `${row.unitCount.toLocaleString("en-IN")} active unit${row.unitCount === 1 ? "" : "s"}`;
  if (row.parkingSlotCount > 0) return `${row.parkingSlotCount.toLocaleString("en-IN")} active parking slot${row.parkingSlotCount === 1 ? "" : "s"}`;
  return null;
}

export function reraAreaWarnings(row: SpecRow): string[] {
  const warnings: string[] = [];
  const carpet = row.carpetArea !== "" ? parseFloat(row.carpetArea) : null;
  const builtUp = row.builtUpArea !== "" ? parseFloat(row.builtUpArea) : null;
  const sbu = row.superBuiltUpArea !== "" ? parseFloat(row.superBuiltUpArea) : null;
  const rate = row.baseRate !== "" ? parseFloat(row.baseRate) : null;

  if ([carpet, builtUp, sbu, rate].some((n) => n != null && n < 0)) {
    warnings.push("Negative values are invalid");
  }
  if (carpet != null && builtUp != null && carpet > builtUp) {
    warnings.push("Carpet exceeds Built-Up area");
  }
  if (builtUp != null && sbu != null && builtUp > sbu) {
    warnings.push("Built-Up exceeds Super Built-Up area");
  } else if (carpet != null && sbu != null && carpet > sbu) {
    warnings.push("Carpet exceeds Super Built-Up area");
  }
  return warnings;
}

export function computeIndicativeBaseValue(row: SpecRow): number | null {
  const sbu = row.superBuiltUpArea !== "" ? parseFloat(row.superBuiltUpArea) : NaN;
  const rate = row.baseRate !== "" ? parseFloat(row.baseRate) : NaN;
  if (!Number.isFinite(sbu) || !Number.isFinite(rate) || sbu <= 0 || rate <= 0) return null;
  return Math.round(sbu * rate);
}

export const inr = (value: number) => fmtAmountWith(value, { maxDecimals: 0, emptyAsZero: true });

export async function fetchBlocks(): Promise<RawBlockRecord[]> {
  const res = await fetchWithAuth(BLOCK_API);
  if (!res.ok) throw await failure(res, "Couldn't load the blocks.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function fetchPaymentPlans(): Promise<PaymentPlanOption[]> {
  const res = await fetchWithAuth(PAYMENT_PLANS_API);
  if (!res.ok) throw await failure(res, "Couldn't load the payment plans.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function fetchBusinessDropdown(): Promise<{
  companies: CompanyOption[];
  projects: ProjectOption[];
}> {
  const res = await fetchWithAuth(DROPDOWN_API);
  if (!res.ok) throw await failure(res, "Couldn't load companies & projects.");
  const data = await res.json().catch(() => ({ companies: [], projects: [] }));
  return {
    companies: Array.isArray(data?.companies) ? data.companies : [],
    projects: Array.isArray(data?.projects) ? data.projects : [],
  };
}

export async function fetchBlockSpecs(blockId: number): Promise<BlockSpecsResponse> {
  const res = await fetchWithAuth(`${BLOCK_API}/${blockId}/unit-type-specs`);
  if (!res.ok) throw await failure(res, "Couldn't load the RERA specs.");
  return res.json().catch(() => ({ unitTypes: [], specs: [], syncSummary: {} }));
}

export async function fetchBlockInspector(blockId: number): Promise<BlockInspectorResponse> {
  const res = await fetchWithAuth(`${BLOCK_API}/${blockId}/inspector`);
  if (!res.ok) throw await failure(res, "Couldn't load block sync & inventory health.");
  return res.json();
}

export async function saveBlockSpecs(
  blockId: number,
  rows: SpecRow[],
): Promise<{ message: string; skippedUnits?: Array<{ unitType: string; count: number }> }> {
  const payload = rows.map((r) => ({
    UnitType: r.unitType,
    CarpetAreaSqFt: r.carpetArea !== "" ? parseFloat(r.carpetArea) : null,
    BuiltUpAreaSqFt: r.builtUpArea !== "" ? parseFloat(r.builtUpArea) : null,
    SuperBuiltUpAreaSqFt: r.superBuiltUpArea !== "" ? parseFloat(r.superBuiltUpArea) : null,
    OpenTerraceAreaSqFt: r.openTerrace !== "" ? parseFloat(r.openTerrace) : null,
    BaseRatePerSqFt: r.baseRate !== "" ? parseFloat(r.baseRate) : null,
  }));
  const res = await fetchWithAuth(`${BLOCK_API}/${blockId}/unit-type-specs`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't save RERA specs.");
  return body;
}

export async function createBlock(payload: BlockUpsertPayload): Promise<{ message?: string }> {
  const res = await fetchWithAuth(BLOCK_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't add the block.");
  return body;
}

export async function updateBlock(id: number, payload: BlockUpsertPayload): Promise<{ message?: string }> {
  const res = await fetchWithAuth(`${BLOCK_API}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update the block.");
  return body;
}

export async function toggleBlockStatus(id: number, isActive: boolean): Promise<{ message?: string }> {
  const res = await fetchWithAuth(`${BLOCK_API}/${id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ IsActive: isActive }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update block status.");
  return body;
}

export async function bulkToggleBlockStatus(
  ids: number[],
  isActive: boolean,
): Promise<{ message?: string; updatedCount?: number }> {
  const res = await fetchWithAuth(`${BLOCK_API}/bulk-status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Ids: ids, IsActive: isActive }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update block statuses.");
  return body;
}

export async function fetchProjectTypes(): Promise<ProjectTypeOption[]> {
  const res = await fetchWithAuth(`${BLOCK_API}/project-types`);
  if (!res.ok) throw await failure(res, "Couldn't load project types.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function deleteBlock(id: number): Promise<{ message?: string }> {
  const res = await fetchWithAuth(`${BLOCK_API}/${id}`, {
    method: "DELETE",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't delete the block.");
  return body;
}

export function printBlockCard(row: BlockRow) {
  const win = window.open("", "_blank", "width=720,height=520");
  if (!win) return;
  const specLabel =
    row.specUnitTypeCount === 0
      ? "No unit types configured"
      : `${row.specCount} of ${row.specUnitTypeCount} types configured`;
  win.document.write(safeHtml`
    <html>
      <head>
        <title>Block — ${row.blockName}</title>
        <style>
          body { font-family: "DM Sans", system-ui, sans-serif; padding: 28px; color: #0f172a; }
          .eyebrow { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: #64748b; }
          h2 { margin: 4px 0 18px; font-size: 22px; }
          table { border-collapse: collapse; width: 100%; margin-top: 8px; }
          td { padding: 9px 12px; border: 1px solid #cbd5e1; font-size: 13px; }
          td:first-child { font-weight: 600; width: 34%; background: #f8fafc; color: #334155; }
        </style>
      </head>
      <body>
        <div class="eyebrow">CivilierERP · CRM · Block Master</div>
        <h2>${row.blockName || "Block"}</h2>
        <table>
          <tr><td>Company</td><td>${row.companyName || "—"}</td></tr>
          <tr><td>Project</td><td>${row.projectName || "—"}</td></tr>
          <tr><td>Block Name</td><td>${row.blockName || "—"}</td></tr>
          <tr><td>Project / Block Type</td><td>${row.typeName ? `${row.typeName}${row.hasOwnType ? " (block's own)" : ""}` : "Not set"}</td></tr>
          <tr><td>Payment Plans</td><td>${row.paymentPlanNames || (row.inheritedPlanNames ? `Inherited (${row.inheritedPlanNames})` : "Global active plans")}</td></tr>
          <tr><td>Units Breakdown</td><td>${row.unitCount} total · ${row.availableUnits} available · ${row.bookedUnits} booked · ${row.heldUnits} held</td></tr>
          <tr><td>Floors & Parking</td><td>${row.floorCount} floor(s) · ${row.parkingSlotCount} parking (${row.allottedParkingCount} allotted)</td></tr>
          <tr><td>RERA Unit Specs</td><td>${specLabel}</td></tr>
          <tr><td>Status</td><td>${row.isActive ? "Active" : "Inactive"}</td></tr>
        </table>
      </body>
    </html>
  `);
  win.document.close();
  win.print();
}
