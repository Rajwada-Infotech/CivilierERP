import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { safeHtml } from "@/utils/escapeHtml";
import { fmtAmount as fmtAmountWith } from "@/lib/format";

export const UNIT_API = "/api/unit-master";
export const BLOCK_API = "/api/block-master";
export const DROPDOWN_API = "/api/business/dropdown";
export const PAYMENT_PLANS_API = "/api/crm/payment-plans";
export const ALL = "all";

export type UnitStatus = "Available" | "Booked" | "On Hold" | "Applied" | "Blocked";
export type UnitStatusTab = "all" | "available" | "booked" | "on_hold" | "applied" | "blocked";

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

export interface BlockOption {
  Id: number;
  Name: string;
  ProjectId: number;
}

export interface UnitKindOption {
  Code: string;
  Name: string;
  IsCommercial?: boolean;
}

export interface PaymentPlanOption {
  Id: number;
  PlanName: string;
  IsActive: boolean | number;
  ProjectIds?: string | null;
}

export interface BlockPlanTagRow {
  Id: number;
  ProjectId: number;
  PaymentPlanIds?: string | null;
  PaymentPlanNames?: string | null;
  InheritedPlanNames?: string | null;
}

export interface RawUnitRecord {
  Id: number;
  ProjectId: number;
  ProjectName?: string | null;
  BlockId: number;
  BlockName?: string | null;
  BlockTypeName?: string | null;
  UnitName?: string | null;
  FloorNo?: number | null;
  UnitType?: string | null;
  UnitKind?: string | null;
  UnitKindName?: string | null;
  IsCommercial?: boolean | number | null;
  LayoutTypeId?: number | null;
  AreaSqFt?: number | null;
  CarpetAreaSqFt?: number | null;
  BuiltUpAreaSqFt?: number | null;
  SuperBuiltUpAreaSqFt?: number | null;
  OpenTerraceAreaSqFt?: number | null;
  RatePerSqFt?: number | null;
  SpecCarpetAreaSqFt?: number | null;
  SpecBuiltUpAreaSqFt?: number | null;
  SpecSuperBuiltUpAreaSqFt?: number | null;
  SpecOpenTerraceAreaSqFt?: number | null;
  SpecBaseRatePerSqFt?: number | null;
  IsActive?: boolean | number | null;
  PaymentPlanIds?: string | null;
  PaymentPlanNames?: string | null;
  InheritedPlanNames?: string | null;
  InheritedPlanSource?: "block" | "project" | "global" | null;
  LockBookingNo?: string | null;
  BookingStatus?: string | null;
  LockHoldId?: number | null;
  LockApplicationNo?: string | null;
  RoomCount?: number | null;
  IsLand?: boolean | number | null;
  IsVilla?: boolean | number | null;
  VillaTypeCode?: string | null;
  CreatedAt?: string | null;
  UpdatedAt?: string | null;
}

export interface UnitRow {
  id: number;
  companyId: string;
  companyName: string;
  projectId: string;
  projectName: string;
  blockId: string;
  blockName: string;
  blockTypeName: string;
  unitName: string;
  floorNo: number | null;
  floorLabel: string;
  unitType: string;
  unitKind: string;
  unitKindName: string;
  isCommercial: boolean;
  layoutTypeId: number | null;
  ownCarpet: number | null;
  ownBuiltUp: number | null;
  ownSbu: number | null;
  ownTerrace: number | null;
  ownRate: number | null;
  specCarpet: number | null;
  specBuiltUp: number | null;
  specSbu: number | null;
  specTerrace: number | null;
  specRate: number | null;
  carpetArea: number | null;
  builtUpArea: number | null;
  saleableArea: number | null;
  openTerraceArea: number | null;
  ratePerSqFt: number | null;
  basePrice: number | null;
  rateIsCustom: boolean;
  areaIsCustom: boolean;
  paymentPlanIds: string[];
  paymentPlanNames: string;
  inheritedPlanNames: string;
  inheritedPlanSource: "block" | "project" | "global";
  isActive: boolean;
  status: UnitStatus;
  lockBookingNo: string | null;
  bookingStatus: string | null;
  lockHoldId: number | null;
  lockApplicationNo: string | null;
  isLocked: boolean;
  roomCount: number;
  isLand: boolean;
  isVilla: boolean;
  villaTypeCode: string;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface UnitInspectorResponse {
  unit: {
    id: number;
    projectId: number;
    projectName: string | null;
    blockId: number;
    blockName: string | null;
    unitName: string;
    floorNo: number | null;
    unitType: string | null;
    unitKind: string | null;
    unitKindName: string | null;
    isCommercial: boolean;
    isActive: boolean;
  };
  areasAndPricing: {
    carpet: { own: number | null; spec: number | null };
    builtUp: { own: number | null; spec: number | null };
    sbu: { own: number | null; spec: number | null };
    openTerrace: { own: number | null; spec: number | null };
    ratePerSqFt: { own: number | null; spec: number | null };
    indicativeBaseValue: number | null;
  };
  effectivePlans: {
    source: "unit" | "block" | "project" | "global";
    plans: PaymentPlanOption[];
  };
  rooms: {
    totalActive: number;
    withWork: number;
    items: Array<{
      id: number;
      roomName: string;
      floor: string | null;
      isActive: boolean;
      hasWork: boolean;
    }>;
  };
  dprChainCount: number;
  locks: {
    lockReason: string | null;
    hardBlockers: string | null;
    booking: { Id: number; BookingNo: string; Status: string } | null;
    hold: { Id: number; HoldUntil: string } | null;
    application: { Id: number; ApplicationNo: string; Status: string } | null;
  };
}

export interface UnitUpsertPayload {
  ProjectId: number;
  BlockId: number;
  UnitName: string;
  FloorNo: number;
  UnitType: string | null;
  UnitKind?: string;
  CarpetAreaSqFt: number | null;
  BuiltUpAreaSqFt: number | null;
  SuperBuiltUpAreaSqFt: number | null;
  OpenTerraceAreaSqFt: number | null;
  RatePerSqFt: number | null;
  PaymentPlanIds: number[];
  IsActive: boolean;
}

export const companiesOf = (p: { company_id?: number; company_ids?: string }): string[] =>
  String(p.company_ids ?? p.company_id ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

export const floorLabelOf = (floorNo: number | null | undefined): string => {
  if (floorNo == null || !Number.isFinite(floorNo)) return "—";
  if (floorNo === 0) return "G";
  if (floorNo < 0) return `B${Math.abs(floorNo)}`;
  return `F${floorNo}`;
};

export const inr = (value: number) => fmtAmountWith(value, { maxDecimals: 0, emptyAsZero: true });

const toNum = (v: number | string | null | undefined): number | null => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function normalizeUnits(
  raw: RawUnitRecord[],
  projects: ProjectOption[],
  companies: CompanyOption[],
): UnitRow[] {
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

    const ownCarpet = toNum(item.CarpetAreaSqFt);
    const ownBuiltUp = toNum(item.BuiltUpAreaSqFt);
    const ownSbu = toNum(item.SuperBuiltUpAreaSqFt);
    const ownTerrace = toNum(item.OpenTerraceAreaSqFt);
    const ownRate = toNum(item.RatePerSqFt);
    const legacyArea = toNum(item.AreaSqFt);

    const specCarpet = toNum(item.SpecCarpetAreaSqFt);
    const specBuiltUp = toNum(item.SpecBuiltUpAreaSqFt);
    const specSbu = toNum(item.SpecSuperBuiltUpAreaSqFt);
    const specTerrace = toNum(item.SpecOpenTerraceAreaSqFt);
    const specRate = toNum(item.SpecBaseRatePerSqFt);

    const carpetArea = ownCarpet ?? specCarpet;
    const builtUpArea = ownBuiltUp ?? specBuiltUp;
    const saleableArea = ownSbu ?? specSbu ?? legacyArea;
    const openTerraceArea = ownTerrace ?? specTerrace;
    const ratePerSqFt = ownRate ?? specRate;
    const basePrice =
      saleableArea != null && ratePerSqFt != null && saleableArea > 0 && ratePerSqFt > 0
        ? Math.round(saleableArea * ratePerSqFt)
        : null;

    const rateIsCustom = ownRate != null && specRate != null && Math.abs(ownRate - specRate) > 0.01;
    const areaIsCustom =
      (ownSbu != null && specSbu != null && Math.abs(ownSbu - specSbu) > 0.01) ||
      (ownCarpet != null && specCarpet != null && Math.abs(ownCarpet - specCarpet) > 0.01) ||
      (ownBuiltUp != null && specBuiltUp != null && Math.abs(ownBuiltUp - specBuiltUp) > 0.01);

    const isActive = Boolean(item.IsActive);
    const lockBookingNo = item.LockBookingNo ?? null;
    const lockHoldId = item.LockHoldId ?? null;
    const lockApplicationNo = item.LockApplicationNo ?? null;

    const status: UnitStatus = !isActive
      ? "Blocked"
      : lockBookingNo
        ? "Booked"
        : lockHoldId != null
          ? "On Hold"
          : lockApplicationNo
            ? "Applied"
            : "Available";

    const floorNo = item.FloorNo != null && Number.isFinite(Number(item.FloorNo)) ? Number(item.FloorNo) : null;

    return {
      id: item.Id,
      companyId: primaryCompanyId,
      companyName,
      projectId: String(item.ProjectId),
      projectName: item.ProjectName ?? project?.name ?? "",
      blockId: String(item.BlockId),
      blockName: item.BlockName ?? "",
      blockTypeName: item.BlockTypeName ?? "",
      unitName: item.UnitName ?? "",
      floorNo,
      floorLabel: floorLabelOf(floorNo),
      unitType: item.UnitType ?? "",
      unitKind: item.UnitKind ?? "",
      unitKindName: item.UnitKindName ?? item.UnitKind ?? "",
      isCommercial: Boolean(item.IsCommercial),
      layoutTypeId: item.LayoutTypeId ?? null,
      ownCarpet,
      ownBuiltUp,
      ownSbu,
      ownTerrace,
      ownRate,
      specCarpet,
      specBuiltUp,
      specSbu,
      specTerrace,
      specRate,
      carpetArea,
      builtUpArea,
      saleableArea,
      openTerraceArea,
      ratePerSqFt,
      basePrice,
      rateIsCustom,
      areaIsCustom,
      paymentPlanIds: item.PaymentPlanIds
        ? String(item.PaymentPlanIds).split(",").map((x) => x.trim()).filter(Boolean)
        : [],
      paymentPlanNames: item.PaymentPlanNames ?? "",
      inheritedPlanNames: item.InheritedPlanNames ?? "",
      inheritedPlanSource: item.InheritedPlanSource ?? "global",
      isActive,
      status,
      lockBookingNo,
      bookingStatus: item.BookingStatus ?? null,
      lockHoldId,
      lockApplicationNo,
      isLocked: Boolean(lockBookingNo || lockHoldId != null || lockApplicationNo),
      roomCount: Number(item.RoomCount ?? 0) || 0,
      isLand: Boolean(item.IsLand),
      isVilla: Boolean(item.IsVilla),
      villaTypeCode: item.VillaTypeCode ?? "",
      createdAt: item.CreatedAt ?? null,
      updatedAt: item.UpdatedAt ?? null,
    };
  });
}

export function unitLockReason(row: UnitRow): string | null {
  if (row.lockBookingNo) return `Booked (${row.lockBookingNo})`;
  if (row.lockHoldId != null) return "On Hold";
  if (row.lockApplicationNo) return `Applied (${row.lockApplicationNo})`;
  return null;
}

export async function fetchUnits(): Promise<RawUnitRecord[]> {
  const res = await fetchWithAuth(UNIT_API);
  if (!res.ok) throw await failure(res, "Couldn't load the units.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function fetchUnitBlocks(): Promise<BlockOption[]> {
  const res = await fetchWithAuth(`${UNIT_API}/blocks`);
  if (!res.ok) throw await failure(res, "Couldn't load the blocks.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function fetchUnitKinds(opts?: {
  projectId?: string;
  blockId?: string;
}): Promise<UnitKindOption[]> {
  const qs = new URLSearchParams();
  if (opts?.projectId) qs.set("projectId", opts.projectId);
  if (opts?.blockId) qs.set("blockId", opts.blockId);
  const url = qs.toString() ? `${UNIT_API}/kinds?${qs.toString()}` : `${UNIT_API}/kinds`;
  const res = await fetchWithAuth(url);
  if (!res.ok) throw await failure(res, "Couldn't load the unit kinds.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function fetchPaymentPlans(): Promise<PaymentPlanOption[]> {
  const res = await fetchWithAuth(PAYMENT_PLANS_API);
  if (!res.ok) throw await failure(res, "Couldn't load the payment plans.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function fetchBlockPlanTags(): Promise<BlockPlanTagRow[]> {
  const res = await fetchWithAuth(BLOCK_API);
  if (!res.ok) throw await failure(res, "Couldn't load block plan tags.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export interface BlockUnitSpecRow {
  UnitType: string;
  CarpetAreaSqFt?: number | null;
  BuiltUpAreaSqFt?: number | null;
  SuperBuiltUpAreaSqFt?: number | null;
  OpenTerraceAreaSqFt?: number | null;
  BaseRatePerSqFt?: number | null;
}

export async function fetchBlockUnitTypeSpecs(blockId: number): Promise<BlockUnitSpecRow[]> {
  const res = await fetchWithAuth(`${BLOCK_API}/${blockId}/unit-type-specs`);
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({ specs: [] }));
  return Array.isArray(data?.specs) ? data.specs : [];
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

export async function fetchUnitInspector(unitId: number): Promise<UnitInspectorResponse> {
  const res = await fetchWithAuth(`${UNIT_API}/${unitId}/inspector`);
  if (!res.ok) throw await failure(res, "Couldn't load unit inspector telemetry.");
  return res.json();
}

export type RoomSyncResult = {
  layout: string | null;
  added: number;
  renamed: number;
  deactivated: number;
  keptWithWork: string[];
} | null;

export async function createUnit(
  payload: UnitUpsertPayload,
): Promise<{ message?: string; roomSync?: RoomSyncResult }> {
  const res = await fetchWithAuth(UNIT_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't add the unit.");
  return body;
}

export async function updateUnit(
  id: number,
  payload: UnitUpsertPayload,
): Promise<{ message?: string; roomSync?: RoomSyncResult }> {
  const res = await fetchWithAuth(`${UNIT_API}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update the unit.");
  return body;
}

export async function toggleUnitStatus(id: number, isActive: boolean): Promise<{ message?: string }> {
  const res = await fetchWithAuth(`${UNIT_API}/${id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ IsActive: isActive }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update unit status.");
  return body;
}

export async function bulkToggleUnitStatus(
  ids: number[],
  isActive: boolean,
): Promise<{ message?: string; updatedCount?: number }> {
  const res = await fetchWithAuth(`${UNIT_API}/bulk-status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Ids: ids, IsActive: isActive }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update unit statuses.");
  return body;
}

export async function deleteUnit(id: number): Promise<{ message?: string }> {
  const res = await fetchWithAuth(`${UNIT_API}/${id}`, { method: "DELETE" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't delete the unit.");
  return body;
}

export function printUnitCard(row: UnitRow) {
  const win = window.open("", "_blank", "width=720,height=540");
  if (!win) return;
  const fmtArea = (v: number | null) => (v != null ? `${v.toLocaleString("en-IN")} sq ft` : "—");
  const planText =
    row.paymentPlanNames ||
    (row.inheritedPlanNames ? `Inherited (${row.inheritedPlanNames})` : "Global active plans");
  win.document.write(safeHtml`
    <html>
      <head>
        <title>Unit — ${row.unitName}</title>
        <style>
          body { font-family: "DM Sans", system-ui, sans-serif; padding: 28px; color: #0f172a; }
          .eyebrow { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: #64748b; }
          h2 { margin: 4px 0 18px; font-size: 22px; }
          table { border-collapse: collapse; width: 100%; margin-top: 8px; }
          td { padding: 8px 12px; border: 1px solid #cbd5e1; font-size: 13px; }
          td:first-child { font-weight: 600; width: 38%; background: #f8fafc; color: #334155; }
        </style>
      </head>
      <body>
        <div class="eyebrow">CivilierERP · CRM · Unit Master</div>
        <h2>${row.unitName || "Unit"}</h2>
        <table>
          <tr><td>Company</td><td>${row.companyName || "—"}</td></tr>
          <tr><td>Project</td><td>${row.projectName || "—"}</td></tr>
          <tr><td>Block</td><td>${row.blockName || "—"}</td></tr>
          <tr><td>Floor</td><td>${row.floorLabel}</td></tr>
          <tr><td>Unit Type</td><td>${row.unitType || "—"}</td></tr>
          <tr><td>Unit Kind</td><td>${row.unitKindName || "—"}${row.isCommercial ? " (Commercial)" : ""}</td></tr>
          <tr><td>Carpet Area</td><td>${fmtArea(row.carpetArea)}</td></tr>
          <tr><td>Built-Up Area</td><td>${fmtArea(row.builtUpArea)}</td></tr>
          <tr><td>Super Built-Up / Saleable Area</td><td>${fmtArea(row.saleableArea)}</td></tr>
          <tr><td>Open Terrace Area</td><td>${fmtArea(row.openTerraceArea)}</td></tr>
          <tr><td>Rate per sq ft</td><td>${row.ratePerSqFt != null ? inr(row.ratePerSqFt) : "—"}</td></tr>
          <tr><td>Base Price</td><td>${row.basePrice != null ? inr(row.basePrice) : "—"}</td></tr>
          <tr><td>Payment Plans</td><td>${planText}</td></tr>
          <tr><td>Rooms (Layout)</td><td>${row.roomCount}</td></tr>
          <tr><td>Status</td><td>${row.status}${unitLockReason(row) ? ` (${unitLockReason(row)})` : ""}</td></tr>
        </table>
      </body>
    </html>
  `);
  win.document.close();
  win.print();
}
