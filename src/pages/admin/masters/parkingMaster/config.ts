import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { safeHtml } from "@/utils/escapeHtml";

export const PARKING_API = "/api/parking-master";
export const DROPDOWN_API = "/api/business/dropdown";
export const BLOCKS_API = "/api/block-master";
export const ALL = "all";

export type ParkingStatusTab =
  | "all"
  | "active"
  | "inactive"
  | "block_override"
  | "project_wide"
  | "allotted";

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
  ProjectId: number;
  BlockName: string;
  IsActive?: boolean | number;
}

export interface RawParkingRate {
  Id: number;
  ProjectId: number;
  ProjectName?: string | null;
  CompanyId?: number | null;
  BlockId?: number | null;
  BlockName?: string | null;
  ParkingType: string;
  Charge: number;
  GstRate?: number | null;
  IsActive?: boolean | number | null;
  CreatedAt?: string | null;
  UpdatedAt?: string | null;
  IsBlockOverride?: boolean | number | null;
  ActiveSlotCount?: number | null;
  ActiveAllotmentCount?: number | null;
  TotalAllotmentCount?: number | null;
  InUse?: boolean | number | null;
}

export interface ParkingRateRow {
  id: number;
  companyId: string;
  companyName: string;
  projectId: string;
  projectName: string;
  blockId: string;
  blockName: string;
  scopeLabel: string;
  isBlockOverride: boolean;
  parkingType: string;
  charge: number;
  gstRate: number;
  gstValue: number;
  totalWithGst: number;
  isActive: boolean;
  inUse: boolean;
  activeSlotCount: number;
  activeAllotmentCount: number;
  totalAllotmentCount: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ParkingInspectorResponse {
  rate: RawParkingRate;
  projectFallback: {
    Id: number;
    Charge: number;
    GstRate: number;
    IsActive: boolean | number;
  } | null;
  blockOverrides: Array<{
    Id: number;
    BlockId: number;
    BlockName: string | null;
    Charge: number;
    GstRate: number;
    IsActive: boolean | number;
  }>;
  slots: Array<{
    Id: number;
    SlotNo: string;
    BlockId: number | null;
    BlockName: string | null;
    IsActive: boolean | number;
    IsAllotted: boolean | number;
  }>;
  allotments: Array<{
    Id: number;
    BookingId: number | null;
    ApplicationId: number | null;
    IsActive: boolean | number;
    TotalAmount: number | null;
    SlotNo: string | null;
    BookingNo: string | null;
    BookingStatus: string | null;
    ApplicantName: string | null;
  }>;
}

export interface ParkingRateFormState {
  companyId: string;
  projectId: string;
  blockId: string;
  parkingType: string;
  charge: string;
  gstRate: string;
  isActive: boolean;
}

export function gstAmount(charge: number, gstRate: number): number {
  const c = Number.isFinite(charge) ? charge : 0;
  const g = Number.isFinite(gstRate) ? gstRate : 0;
  return Math.round(((c * g) / 100) * 100) / 100;
}

export function totalWithGst(charge: number, gstRate: number): number {
  const c = Number.isFinite(charge) ? charge : 0;
  return Math.round((c + gstAmount(c, gstRate)) * 100) / 100;
}

export function fmtINR(n: number | null | undefined): string {
  const val = Number(n || 0);
  return `₹${val.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export function projectBelongsToCompany(project: ProjectOption, companyId: string): boolean {
  if (!companyId || companyId === ALL) return true;
  if (String(project.company_id) === String(companyId)) return true;
  if (project.company_ids) {
    return project.company_ids.split(",").map((s) => s.trim()).includes(String(companyId));
  }
  return false;
}

export function normalizeParkingRates(
  rawRates: RawParkingRate[],
  projects: ProjectOption[],
  companies: CompanyOption[],
): ParkingRateRow[] {
  const projectMap = new Map<string, ProjectOption>();
  for (const p of projects) projectMap.set(String(p.id), p);

  const companyMap = new Map<string, string>();
  for (const c of companies) companyMap.set(String(c.id), c.name);

  return rawRates.map((r) => {
    const project = projectMap.get(String(r.ProjectId));
    const resolvedCompanyId = r.CompanyId ?? project?.company_id ?? "";
    const companyIdStr = resolvedCompanyId !== "" && resolvedCompanyId !== null ? String(resolvedCompanyId) : "";
    const charge = Number(r.Charge || 0);
    const gstRate = r.GstRate != null ? Number(r.GstRate) : 18;
    const isBlockOverride = Boolean(r.IsBlockOverride ?? (r.BlockId != null));
    const blockName = r.BlockName?.trim() || "";

    return {
      id: r.Id,
      companyId: companyIdStr,
      companyName: companyMap.get(companyIdStr) || (companyIdStr ? `Company #${companyIdStr}` : "Unassigned"),
      projectId: String(r.ProjectId),
      projectName: r.ProjectName?.trim() || project?.name || `Project #${r.ProjectId}`,
      blockId: r.BlockId != null ? String(r.BlockId) : "",
      blockName: blockName || "All Blocks",
      scopeLabel: isBlockOverride ? `Block: ${blockName || `#${r.BlockId}`}` : "Project-Wide",
      isBlockOverride,
      parkingType: r.ParkingType || "Open",
      charge,
      gstRate,
      gstValue: gstAmount(charge, gstRate),
      totalWithGst: totalWithGst(charge, gstRate),
      isActive: Boolean(r.IsActive),
      inUse: Boolean(r.InUse),
      activeSlotCount: Number(r.ActiveSlotCount || 0),
      activeAllotmentCount: Number(r.ActiveAllotmentCount || 0),
      totalAllotmentCount: Number(r.TotalAllotmentCount || 0),
      createdAt: r.CreatedAt || null,
      updatedAt: r.UpdatedAt || null,
    };
  });
}

export function buildParkingRateFormState(
  row?: ParkingRateRow | null,
  defaultType = "Open",
  defaults?: { companyId?: string; projectId?: string; blockId?: string; parkingType?: string },
): ParkingRateFormState {
  if (row) {
    return {
      companyId: row.companyId || "",
      projectId: row.projectId || "",
      blockId: row.blockId || "",
      parkingType: row.parkingType || defaultType,
      charge: String(row.charge),
      gstRate: String(row.gstRate),
      isActive: row.isActive,
    };
  }
  return {
    companyId: defaults?.companyId && defaults.companyId !== ALL ? defaults.companyId : "",
    projectId: defaults?.projectId && defaults.projectId !== ALL ? defaults.projectId : "",
    blockId: defaults?.blockId && defaults.blockId !== ALL ? defaults.blockId : "",
    parkingType: defaults?.parkingType && defaults.parkingType !== ALL ? defaults.parkingType : defaultType,
    charge: "",
    gstRate: "18",
    isActive: true,
  };
}

export async function saveParkingRate(
  id: number | null,
  payload: {
    ProjectId: number;
    BlockId: number | null;
    ParkingType: string;
    Charge: number;
    GstRate: number;
    IsActive: boolean;
  },
) {
  const url = id ? `${PARKING_API}/${id}` : PARKING_API;
  const res = await fetchWithAuth(url, {
    method: id ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Failed to save parking rate");
  return data as { id?: number; reactivated?: boolean; message: string };
}

export async function toggleParkingRateStatus(id: number, isActive: boolean) {
  const res = await fetchWithAuth(`${PARKING_API}/${id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ isActive }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Failed to update status");
  return data as { message: string };
}

export async function bulkUpdateParkingRateStatus(ids: number[], isActive: boolean) {
  const res = await fetchWithAuth(`${PARKING_API}/bulk-status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, isActive }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Bulk status update failed");
  return data as { updated: number; message: string };
}

export async function deleteParkingRate(id: number) {
  const res = await fetchWithAuth(`${PARKING_API}/${id}`, { method: "DELETE" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Failed to deactivate parking rate");
  return data as { message: string };
}

export async function fetchParkingInspector(id: number): Promise<ParkingInspectorResponse> {
  const res = await fetchWithAuth(`${PARKING_API}/${id}/inspector`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw await failure(res, data.error || "Failed to load parking rate inspector");
  return data as ParkingInspectorResponse;
}

export function printParkingRateCard(row: ParkingRateRow) {
  const win = window.open("", "_blank", "width=820,height=640");
  if (!win) return;
  const html = safeHtml`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Parking Rate Card - ${row.projectName} (${row.parkingType})</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 32px; }
    h1 { font-size: 20px; margin: 0 0 4px; }
    .sub { color: #64748b; font-size: 13px; margin-bottom: 20px; }
    table { width: 100%; border-collapse: collapse; margin-top: 12px; }
    th, td { border: 1px solid #cbd5e1; padding: 10px 12px; text-align: left; font-size: 13px; }
    th { background: #f8fafc; font-weight: 600; width: 34%; }
    .num { font-variant-numeric: tabular-nums; font-weight: 600; }
  </style>
</head>
<body>
  <h1>Parking Rate Card</h1>
  <div class="sub">${row.companyName} · ${row.projectName}</div>
  <table>
    <tr><th>Parking Type</th><td>${row.parkingType}</td></tr>
    <tr><th>Scope</th><td>${row.scopeLabel}</td></tr>
    <tr><th>Status</th><td>${row.isActive ? "Active" : "Inactive"}</td></tr>
    <tr><th>Base Charge</th><td class="num">${fmtINR(row.charge)}</td></tr>
    <tr><th>GST (${row.gstRate}%)</th><td class="num">${fmtINR(row.gstValue)}</td></tr>
    <tr><th>Total Inclusive of GST</th><td class="num">${fmtINR(row.totalWithGst)}</td></tr>
    <tr><th>Matching Active Slots</th><td class="num">${row.activeSlotCount}</td></tr>
    <tr><th>Active Allotments</th><td class="num">${row.activeAllotmentCount} (${row.totalAllotmentCount} total)</td></tr>
  </table>
</body>
</html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  win.print();
}

export function printParkingMasterSchedule(
  rates: ParkingRateRow[],
  slots: Array<{
    projectName: string;
    blockName: string;
    slotNo: string;
    parkingType: string;
    status: string;
    applicableTotal: number | null;
  }>,
) {
  const win = window.open("", "_blank", "width=960,height=720");
  if (!win) return;
  const rateRowsHtml = rates
    .map(
      (r) => safeHtml`<tr>
        <td>${r.projectName}</td>
        <td>${r.scopeLabel}</td>
        <td>${r.parkingType}</td>
        <td class="num">${fmtINR(r.charge)}</td>
        <td class="num">${r.gstRate}%</td>
        <td class="num">${fmtINR(r.totalWithGst)}</td>
        <td class="num">${r.activeSlotCount}</td>
        <td>${r.isActive ? "Active" : "Inactive"}</td>
      </tr>`,
    )
    .join("");
  const slotRowsHtml = slots
    .slice(0, 250)
    .map(
      (s) => safeHtml`<tr>
        <td>${s.slotNo}</td>
        <td>${s.projectName}</td>
        <td>${s.blockName || "—"}</td>
        <td>${s.parkingType}</td>
        <td class="num">${s.applicableTotal != null ? fmtINR(s.applicableTotal) : "Unrated"}</td>
        <td>${s.status}</td>
      </tr>`,
    )
    .join("");

  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Parking Master Schedule</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; color: #0f172a; margin: 28px; }
    h1 { font-size: 20px; margin: 0 0 4px; }
    h2 { font-size: 15px; margin: 22px 0 8px; }
    .sub { color: #64748b; font-size: 12px; margin-bottom: 16px; }
    table { width: 100%; border-collapse: collapse; margin-top: 6px; }
    th, td { border: 1px solid #cbd5e1; padding: 7px 10px; text-align: left; font-size: 12px; }
    th { background: #f8fafc; font-weight: 600; }
    .num { font-variant-numeric: tabular-nums; text-align: right; }
  </style>
</head>
<body>
  <h1>Parking Master Schedule</h1>
  <div class="sub">${rates.length} rate(s) · ${slots.length} slot(s) · Generated ${new Date().toLocaleString("en-IN")}</div>
  <h2>Parking Rates</h2>
  <table>
    <thead><tr><th>Project</th><th>Scope</th><th>Type</th><th class="num">Base</th><th class="num">GST</th><th class="num">Total</th><th class="num">Slots</th><th>Status</th></tr></thead>
    <tbody>${rateRowsHtml || `<tr><td colspan="8">No parking rates in current filter.</td></tr>`}</tbody>
  </table>
  <h2>Parking Slots${slots.length > 250 ? " (First 250)" : ""}</h2>
  <table>
    <thead><tr><th>Slot No.</th><th>Project</th><th>Block</th><th>Type</th><th class="num">Applicable Rate</th><th>Status</th></tr></thead>
    <tbody>${slotRowsHtml || `<tr><td colspan="6">No parking slots in current filter.</td></tr>`}</tbody>
  </table>
</body>
</html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
  win.focus();
  win.print();
}
