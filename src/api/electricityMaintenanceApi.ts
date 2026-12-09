import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/electricity-maintenance";

export interface ElectricityProvider {
  Id: number;
  Name: string;
  Code: string | null;
  State: string | null;
  BillingMethod: string | null;
  Status: "Active" | "Inactive";
  Remarks: string | null;
}

export interface ElectricityTariffSlab {
  Id?: number;
  SlabFrom: number;
  SlabTo: number | null;
  RatePerUnit: number;
}

export interface ElectricityTariff {
  Id: number;
  ProviderId: number;
  ProviderName: string;
  TariffName: string;
  EffectiveFrom: string;
  EffectiveTo: string | null;
  BillingCycle: "Monthly" | "3 Monthly";
  FixedCharge: number;
  MinimumCharge: number;
  AdditionalCharge: number;
  Status: "Active" | "Inactive";
  SlabCount?: number;
  slabs?: ElectricityTariffSlab[];
}

export interface MeterRow {
  Id: number;
  BookingId: number;
  BookingNo: string;
  CustomerName: string;
  UnitNo: string | null;
  BlockName: string | null;
  ProjectName: string | null;
  MeterBoxNumber: string | null;
  MeterNumber: string;
  ProviderId: number;
  ProviderName: string;
  ConnectionType: string | null;
  MeterType: string | null;
  BillingCycle: "Monthly" | "3 Monthly";
  OpeningReading: number;
  OpeningReadingDate: string | null;
  MeterInstallationDate: string | null;
  Status: "Active" | "Inactive" | "Transferred" | "Disconnected";
  Remarks: string | null;
  // Latest Regular reading + bill status, joined in by GET /meters so the
  // main table can show them without a per-row round-trip (spec §8).
  LatestPreviousReading: number | null;
  LatestCurrentReading: number | null;
  LatestUnitsConsumed: number | null;
  LatestReadingDate: string | null;
  LatestPeriodTo: string | null;
  LatestBillStatus: BillStatus | null;
  HandoverStatus: "Not Handed Over" | "Handover Scheduled" | "Handover Completed";
  HandoverDate: string | null;
}

export interface NextReadingInfo {
  meterId: number;
  previousReading: number;
  periodFrom: string;
  periodTo: string;
  handoverStatus: "Not Handed Over" | "Handover Scheduled" | "Handover Completed";
  handoverDate: string | null;
}

export interface MeterReadingRow {
  Id: number;
  MeterId: number;
  BillingPeriodFrom: string;
  BillingPeriodTo: string;
  ReadingDate: string;
  PreviousReading: number;
  CurrentReading: number;
  UnitsConsumed: number;
  ReadingType: "Regular" | "Handover" | "Correction";
  IsHandoverReading: boolean;
  IsSuperseded: boolean;
  EnteredBy: string | null;
  CorrectionReason: string | null;
  CorrectionApprovedBy: string | null;
}

export interface BillPreview {
  meterId: number;
  periodFrom: string;
  periodTo: string;
  customerName: string;
  unitNo: string | null;
  blockName: string | null;
  projectName: string | null;
  meterNumber: string;
  providerName: string;
  previousReading: number;
  currentReading: number;
  totalUnits: number;
  handoverStatus: string;
  handoverDate: string | null;
  handoverReading: number | null;
  rajwadaUnits: number;
  postHandoverUnits: number;
  tariffName: string;
  energyCharge: number;
  fixedCharge: number;
  otherCharge: number;
  totalAmount: number;
}

export type BillStatus = "PendingVerification" | "Verified" | "AddedToCustomerBill" | "Cancelled" | "Revised";

export interface ElectricityBillRow {
  Id: number;
  MeterId: number;
  BookingId: number;
  BookingNo: string;
  CustomerName: string;
  UnitNo: string | null;
  BlockName: string | null;
  ProjectName: string | null;
  MeterNumber: string;
  ProviderName: string;
  BillingPeriodFrom: string;
  BillingPeriodTo: string;
  TotalUnits: number;
  HandoverDate: string | null;
  HandoverReading: number | null;
  RajwadaUnits: number;
  PostHandoverUnits: number;
  EnergyCharge: number;
  FixedCharge: number;
  OtherCharge: number;
  TotalAmount: number;
  BillStatus: BillStatus;
  VerifiedBy: string | null;
  VerifiedAt: string | null;
  MaintenanceBillId: number | null;
  CancelReason: string | null;
  CreatedAt: string;
}

export interface DashboardSummary {
  totalMeters: number;
  readingPending: number;
  billsGenerated: number;
  currentAmount: number;
}

export interface MonthlyReport {
  totalMeters: number;
  readingsCompleted: number;
  totalUnitsConsumed: number;
  rajwadaSupplyUnits: number;
  postHandoverUnits: number;
  totalElectricityAmount: number;
}

export interface ProviderWiseReportRow {
  ProviderName: string;
  MeterCount: number;
  TotalUnits: number;
  TotalAmount: number;
}

export interface AuditLogRow {
  Id: number;
  Action: string;
  MeterId: number | null;
  ReadingId: number | null;
  BillId: number | null;
  BookingId: number | null;
  OldValue: string | null;
  NewValue: string | null;
  PerformedBy: string | null;
  PerformedAt: string;
  Remarks: string | null;
}

async function readError(res: Response, fallback: string): Promise<Error> {
  const body = await res.json().catch((): null => null);
  return new Error(body?.error || body?.message || fallback);
}
async function getJson<T>(path: string, fallback: string): Promise<T> {
  const res = await fetchWithAuth(`${BASE}${path}`);
  if (!res.ok) throw await readError(res, fallback);
  return res.json();
}
async function postJson<T>(path: string, body: unknown, fallback: string): Promise<T> {
  const res = await fetchWithAuth(`${BASE}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw await readError(res, fallback);
  return res.json();
}
async function putJson<T>(path: string, body: unknown, fallback: string): Promise<T> {
  const res = await fetchWithAuth(`${BASE}${path}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw await readError(res, fallback);
  return res.json();
}
function qs(params: object): string {
  const p = new URLSearchParams();
  Object.entries(params as Record<string, unknown>).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== "") p.set(k, String(v)); });
  const s = p.toString();
  return s ? `?${s}` : "";
}

// ── Providers ────────────────────────────────────────────────────────────
export const getElectricityProviders = () => getJson<ElectricityProvider[]>("/providers", "Couldn't load the providers.");
export const createElectricityProvider = (payload: { name: string; code?: string; state?: string; billingMethod?: string; remarks?: string }) =>
  postJson<{ id: number; message: string }>("/providers", payload, "Couldn't create the provider.");
export const updateElectricityProvider = (id: number, payload: { name: string; code?: string; state?: string; billingMethod?: string; status?: string; remarks?: string }) =>
  putJson<{ message: string }>(`/providers/${id}`, payload, "Couldn't update the provider.");

// ── Tariffs ──────────────────────────────────────────────────────────────
export const getElectricityTariffs = () => getJson<ElectricityTariff[]>("/tariffs", "Couldn't load the tariffs.");
export const getElectricityTariff = (id: number) => getJson<ElectricityTariff>(`/tariffs/${id}`, "Couldn't load the tariff.");
export interface TariffPayload {
  providerId: number; tariffName: string; effectiveFrom: string; effectiveTo?: string | null;
  billingCycle: string; fixedCharge?: number; minimumCharge?: number; additionalCharge?: number; status?: string;
  slabs: { slabFrom: number; slabTo: number | null; ratePerUnit: number }[];
}
export const createElectricityTariff = (payload: TariffPayload) => postJson<{ id: number; message: string }>("/tariffs", payload, "Couldn't create the tariff.");
export const updateElectricityTariff = (id: number, payload: TariffPayload) => putJson<{ message: string }>(`/tariffs/${id}`, payload, "Couldn't update the tariff.");

// ── Meters ───────────────────────────────────────────────────────────────
export interface MeterFilters {
  search?: string; providerId?: number | string; billingCycle?: string; status?: string;
  project?: string; tower?: string; handoverStatus?: string; billStatus?: string;
}
export const getMeters = (filters: MeterFilters = {}) => getJson<MeterRow[]>(`/meters${qs(filters)}`, "Couldn't load the meters.");
export const getMeter = (id: number) => getJson<MeterRow>(`/meters/${id}`, "Couldn't load the meter.");
export interface MeterPayload {
  bookingId: number; meterBoxNumber?: string; meterNumber: string; providerId: number;
  connectionType?: string; meterType?: string; billingCycle?: string;
  openingReading?: number; openingReadingDate?: string; meterInstallationDate?: string; remarks?: string;
}
export const createMeter = (payload: MeterPayload) => postJson<{ id: number; message: string }>("/meters", payload, "Couldn't create the meter.");
export const updateMeter = (id: number, payload: { meterBoxNumber?: string; providerId: number; connectionType?: string; meterType?: string; billingCycle?: string; status?: string; remarks?: string }) =>
  putJson<{ message: string }>(`/meters/${id}`, payload, "Couldn't update the meter.");
export const getNextReadingInfo = (meterId: number) => getJson<NextReadingInfo>(`/meters/${meterId}/next-reading-info`, "Couldn't load reading info.");

// ── Readings ─────────────────────────────────────────────────────────────
export const getMeterReadings = (meterId: number) => getJson<MeterReadingRow[]>(`/meters/${meterId}/readings`, "Couldn't load reading history.");
export const recordReading = (meterId: number, payload: { currentReading: number; readingDate: string; readingType?: "Regular" | "Handover" }) =>
  postJson<{ id: number; unitsConsumed: number; periodFrom: string; periodTo: string; message: string }>(`/meters/${meterId}/readings`, payload, "Couldn't record reading.");
export const correctReading = (readingId: number, payload: { correctedCurrentReading: number; reason: string; approvedBy: string }) =>
  putJson<{ id: number; message: string }>(`/readings/${readingId}/correct`, payload, "Couldn't correct reading.");

// ── Bills ────────────────────────────────────────────────────────────────
export const previewBill = (meterId: number, periodFrom: string, periodTo: string) =>
  getJson<BillPreview>(`/bills/preview${qs({ meterId, periodFrom, periodTo })}`, "Couldn't preview the bill.");
export const generateBill = (payload: { meterId: number; periodFrom: string; periodTo: string }) =>
  postJson<{ id: number; message: string; totalAmount: number }>("/bills", payload, "Couldn't generate the bill.");
export interface BillFilters { meterId?: number; bookingId?: number; providerId?: number; billStatus?: string; dateFrom?: string; dateTo?: string }
export const getElectricityBills = (filters: BillFilters = {}) => getJson<ElectricityBillRow[]>(`/bills${qs(filters)}`, "Couldn't load the bills.");
export const getElectricityBill = (id: number) => getJson<ElectricityBillRow>(`/bills/${id}`, "Couldn't load the bill.");
export const verifyBill = (id: number) => postJson<{ message: string }>(`/bills/${id}/verify`, {}, "Couldn't verify the bill.");
export const addBillToCustomerBill = (id: number, maintenanceBillId: number) =>
  postJson<{ message: string }>(`/bills/${id}/add-to-customer-bill`, { maintenanceBillId }, "Couldn't add to customer bill.");
export const cancelBill = (id: number, reason: string) => postJson<{ message: string }>(`/bills/${id}/cancel`, { reason }, "Couldn't cancel the bill.");

// ── Dashboard & Reports ──────────────────────────────────────────────────
export const getElectricityDashboard = () => getJson<DashboardSummary>("/dashboard", "Couldn't load the dashboard.");
export const getMonthlyReport = (dateFrom?: string, dateTo?: string) => getJson<MonthlyReport>(`/reports/monthly${qs({ dateFrom, dateTo })}`, "Couldn't load the report.");
export const getProviderWiseReport = (dateFrom?: string, dateTo?: string) => getJson<ProviderWiseReportRow[]>(`/reports/provider-wise${qs({ dateFrom, dateTo })}`, "Couldn't load the report.");
export const getCustomerWiseReport = (dateFrom?: string, dateTo?: string) => getJson<ElectricityBillRow[]>(`/reports/customer-wise${qs({ dateFrom, dateTo })}`, "Couldn't load the report.");

// ── Audit ────────────────────────────────────────────────────────────────
export const getElectricityAuditLog = (filters: { meterId?: number; billId?: number; readingId?: number }) =>
  getJson<AuditLogRow[]>(`/audit-log${qs(filters)}`, "Couldn't load the audit log.");
