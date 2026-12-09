import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

const BASE_URL = "/api/work-orders";

// ── Shared safe-array helper ──────────────────────────────────────────────────
function safeArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.data)) return obj.data as T[];
    if (Array.isArray(obj.recordset)) return obj.recordset as T[];
  }
  return [];
}

// ── Header CRUD ───────────────────────────────────────────────────────────────

export const getWorkOrders = async (params?: { page?: number; limit?: number; search?: string; status?: string; projectId?: number | null }) => {
  const qs = new URLSearchParams();
  if (params?.page) qs.set("page", String(params.page));
  if (params?.limit) qs.set("limit", String(params.limit));
  if (params?.search?.trim()) qs.set("search", params.search.trim());
  if (params?.status && params.status !== "all") qs.set("status", params.status);
  if (params?.projectId) qs.set("projectId", String(params.projectId));
  const s = qs.toString();
  const res = await fetchWithAuth(s ? `${BASE_URL}?${s}` : BASE_URL);
  if (!res.ok) throw await failure(res, `GET failed: ${res.status}`);
  return res.json().catch((): never[] => []);
};

export const getWorkOrder = async (id: number) => {
  const res = await fetchWithAuth(`${BASE_URL}/${id}`);
  if (!res.ok) throw await failure(res, `GET failed: ${res.status}`);
  return res.json().catch(() => ({}));
};

export const createWorkOrder = async (data: Record<string, unknown>) => {
  const res = await fetchWithAuth(BASE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    let err: Record<string, string> = {};
    try {
      err = await res.json();
    } catch {
      /* ignore */
    }
    throw new Error(err.error || `POST failed: ${res.status}`);
  }
  return res.json().catch(() => ({}));
};

export const updateWorkOrder = async (
  id: number,
  data: Record<string, unknown>,
) => {
  const res = await fetchWithAuth(`${BASE_URL}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    let err: Record<string, string> = {};
    try {
      err = await res.json();
    } catch {
      /* ignore */
    }
    throw new Error(err.error || `PUT failed: ${res.status}`);
  }
  return res.json().catch(() => ({}));
};

export const deleteWorkOrder = async (id: number) => {
  const res = await fetchWithAuth(`${BASE_URL}/${id}`, { method: "DELETE" });
  if (!res.ok) {
    let err: Record<string, string> = {};
    try {
      err = await res.json();
    } catch {
      /* ignore */
    }
    throw new Error(err.error || `DELETE failed: ${res.status}`);
  }
  return res.json().catch(() => ({}));
};

// ── Dropdown data fetchers ────────────────────────────────────────────────────
// Companies: enterprise WHERE business_type = 'C'
export const fetchCompanies = async (): Promise<
  { id: number; name: string }[]
> => {
  try {
    const res = await fetchWithAuth("/api/enterprises/options?business_type=C");
    if (!res.ok) throw await failure(res, `HTTP ${res.status}`);
    const data = safeArray<{ id: number; label: string }>(await res.json());
    return data.map((r) => ({ id: r.id, name: r.label ?? "" }));
  } catch (err) {
    console.error("[workOrderApi] fetchCompanies failed:", err);
    return [];
  }
};

// Projects: enterprise WHERE business_type = 'P'
export const fetchProjects = async (): Promise<
  {
    id: number;
    name: string;
    belongs_to?: string | number | null;
    company_id?: number | null;
    company_ids?: string | null;
    tagged_company_ids?: string | null;
  }[]

> => {
  try {
    const res = await fetchWithAuth("/api/enterprises/options?business_type=P");
    if (!res.ok) throw await failure(res, `HTTP ${res.status}`);
    const data = safeArray<{
      id: number;
      label: string;
      belongs_to?: string | number | null;
      company_id?: number | null;
      company_ids?: string | null;
      tagged_company_ids?: string | null;
    }>(await res.json());
    return data.map((r) => ({
      id: r.id,
      name: r.label ?? "",
      belongs_to: r.belongs_to ?? null,
      company_id: r.company_id ?? null,
      company_ids: r.company_ids ?? null,
      tagged_company_ids: r.tagged_company_ids ?? null,
    }));
  } catch (err) {
    console.error("[workOrderApi] fetchProjects failed:", err);
    return [];
  }
};

// Contractors: AccountHeadMaster WHERE LHeadType = 'C'
export const fetchContractors = async (): Promise<
  { id: number; name: string }[]
> => {
  try {
    const res = await fetchWithAuth("/api/account-head/options?type=C");
    if (!res.ok) throw await failure(res, `HTTP ${res.status}`);
    const data = safeArray<{ id: number; label: string }>(await res.json());
    return data.map((r) => ({ id: r.id, name: r.label ?? "" }));
  } catch (err) {
    console.error("[workOrderApi] fetchContractors failed:", err);
    return [];
  }
};

// Suppliers: AccountHeadMaster WHERE LHeadType = 'S'
export const fetchSuppliers = async (): Promise<
  { id: number; name: string }[]
> => {
  try {
    const res = await fetchWithAuth("/api/account-head/options?type=S,V&excludeCategory=Landlord");
    if (!res.ok) throw await failure(res, `HTTP ${res.status}`);
    const data = safeArray<{ id: number; label: string }>(await res.json());
    return data.map((r) => ({ id: r.id, name: r.label ?? "" }));
  } catch (err) {
    console.error("[workOrderApi] fetchSuppliers failed:", err);
    return [];
  }
};

// Uses /api/engineering-activity-master directly (same source as the
// Engineering Activity Master page — split from the shared Activity Master
// in migration 463, Civil Work DPR keeps the original).
// Filters client-side to avoid stale/duplicate meta routes.
const _fetchAllActivities = async () => {
  const res = await fetchWithAuth("/api/engineering-activity-master");
  if (!res.ok) throw await failure(res, `HTTP ${res.status}`);
  return safeArray<{
    id: number;
    activity_name: string;
    activity_type: number | null;
    group_id: number | null;
    is_active: boolean | null;
    hsn_code: string | null;
  }>(await res.json().catch(() => ({})));
};

export const fetchActivityGroups = async (): Promise<
  { id: number; name: string }[]
> => {
  try {
    const all = await _fetchAllActivities();
    return all
      .filter((r) => r.activity_type === 0 && r.is_active !== false)
      .map((r) => ({ id: r.id, name: r.activity_name }));
  } catch (err) {
    console.error("[workOrderApi] fetchActivityGroups failed:", err);
    return [];
  }
};

export const fetchActivities = async (
  groupId?: number,
): Promise<
  { id: number; name: string; groupId: number | null; hsnCode: string | null }[]
> => {
  try {
    const all = await _fetchAllActivities();
    return all
      .filter(
        (r) =>
          r.activity_type === 1 &&
          r.is_active !== false &&
          (groupId == null || r.group_id === groupId),
      )
      .map((r) => ({
        id: r.id,
        name: r.activity_name,
        groupId: r.group_id,
        hsnCode: r.hsn_code ?? null,
      }));
  } catch (err) {
    console.error("[workOrderApi] fetchActivities failed:", err);
    return [];
  }
};

/**
 * Items from Item_Master_Group — used for the Material Name dropdown.
 * id is a UUID string (uniqueidentifier), name is M_Name.
 * gstRate is resolved from HSN Master server-side.
 */
export interface WOItemOption {
  id: string;
  name: string;
  gstRate: number;
  hsnCode: string | null;
  uomName: string | null;
  isActive?: boolean; // false = disabled in Item Master: only kept where a material already uses it
}

export const fetchItems = async (): Promise<WOItemOption[]> => {
  try {
    // Use /api/item-master directly (same source as ItemMaster page)
    const res = await fetchWithAuth("/api/item-master");
    if (!res.ok) throw await failure(res, `HTTP ${res.status}`);
    const rows = safeArray<{
      M_Id: string;
      M_Name: string;
      M_HSN: string | null;
      M_CGST: number | null;
      M_IGST: number | null;
      M_SGST: number | null;
      M_UOM: string | null;
      Parent_Id: string | null;
      M_IdentityCode: number | null;
      M_IsActive?: boolean;
    }>(await res.json());
    return rows
      .filter((r) => r.Parent_Id != null || r.M_IdentityCode === 1)
      .map((r) => ({
        id: String(r.M_Id),
        name: r.M_Name,
        hsnCode: r.M_HSN || null,
        // GST: prefer IGST if set, else CGST+SGST
        gstRate:
          (r.M_IGST ?? 0) > 0
            ? Number(r.M_IGST)
            : Number(r.M_CGST ?? 0) + Number(r.M_SGST ?? 0),
        // UOM: M_UOM stores UOMCode — resolved to id/name at point-of-use via uomOptions
        uomId: null as number | null,
        uomName: r.M_UOM || null,
        isActive: r.M_IsActive !== false,
      }));
  } catch (err) {
    console.error("[workOrderApi] fetchItems failed:", err);
    return [];
  }
};

// ── Bulk save ─────────────────────────────────────────────────────────────────

export interface MaterialPayload {
  Id?: number;
  /** UUID string — uniqueidentifier FK to Item_Master_Group.M_Id */
  ItemId?: string;
  UOMId?: number | null;
  Quantity?: number;
  Rate?: number;
  /** GST rate % auto-filled from HSN Master via the item */
  GSTRate?: number;
  /** Supplier FK (AccountHeadMaster.LHeadId) for this material line */
  SupplierIdPerLine?: number | null;
  SupplierNamePerLine?: string | null;
  Remarks?: string;
  CreatedBy?: number;
  UpdatedBy?: number;
}

export interface ActivityPayload {
  Id?: number;
  ActivityGroupId?: number | null;
  ActivityId?: number | null;
  UOMId?: number | null;
  Rate?: number;
  Area?: number;
  LabourAmount?: number;
  MaterialAmount?: number;
  GrandTotal?: number;
  Remarks?: string;
  HsnCode?: string | null;
  HsnGstRate?: number | null;
  HsnGstType?: string | null;
  materials: MaterialPayload[];
}

export interface WorkOrderFullPayload {
  header: {
    BoqID?: number | null;
    CompanyId?: number;
    ProjectId?: number;
    DocumentNumber?: string;
    DocumentDate?: string;
    ContractorId?: number;
    SupplierId?: number;
    TotalAmount?: number;
    Remarks?: string;
    TermsAndConditions?: string;
    DocTypeId?: number | string | null;
    DocNo?: string | null;
    UpdatedBy?: number;
    // GST is now per-material (GSTRate on each material line), not at header level
  };
  activities: ActivityPayload[];
}

export interface WOPOSummary {
  PurchaseOrderID: number;
  PurchaseOrderNo: string;
  SupplierName: string | null;
  subtotal: number;
  totalGst: number;
  totalAmount: number;
  lineCount: number;
}

export interface SaveFullWOResult {
  message: string;
  activityCount: number;
}

export const saveFullWorkOrder = async (
  id: number,
  payload: WorkOrderFullPayload,
): Promise<SaveFullWOResult> => {
  const res = await fetchWithAuth(`${BASE_URL}/${id}/save-full`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    let err: Record<string, string> = {};
    try {
      err = await res.json();
    } catch {
      /* ignore */
    }
    throw new Error(err.error || "Couldn't save the work order. Please try again.");
  }
  return res.json().catch(() => ({}));
};

// ── Confirm WO ────────────────────────────────────────────────────────────────

export interface ConfirmWOResult {
  message: string;
}

export interface WOPOPrefillItem {
  itemId: string | null;
  itemDescription: string;
  unit: string;
  quantity: number;
  rate: number;
  amount: number;
  tax: number;
  supplierName: string | null;
}

export interface WOPOPrefill {
  WOId: number;
  DocumentNumber: string;
  DocNo: string | null;
  CompanyId: number | null;
  CompanyName: string;
  ProjectId: number | null;
  ProjectName: string;
  items: WOPOPrefillItem[];
  totalMaterialCost: number;
}

/** Everything the Material Request form needs to be pre-filled from an approved Work Order. */
export interface WorkOrderMRPrefill {
  WOId: number;
  WODocNo: string;
  CompanyId: number | null;
  ProjectId: number | null;
  Reason: string;
  Remarks: string;
  items: { ItemId: string; ItemName: string | null; UOMCode: string | null; Quantity: number }[];
}

/** Raised when the Work Order already has a live Material Request (HTTP 409). */
export class MaterialRequestExistsError extends Error {
  mrId: number;
  docNo: string | null;
  constructor(message: string, mrId: number, docNo: string | null) {
    super(message);
    this.name = "MaterialRequestExistsError";
    this.mrId = mrId;
    this.docNo = docNo;
  }
}

/** The Work Order's materials (summed per item + unit) shaped for the Material Request form. Creates nothing. */
export const getMaterialRequestPrefillFromWO = async (id: number): Promise<WorkOrderMRPrefill> => {
  const res = await fetchWithAuth(`/api/material-requests/from-work-order/${id}/prefill`);
  const body = await res.json().catch(() => ({}));
  if (res.status === 409 && body.mrId) {
    throw new MaterialRequestExistsError(body.error || "A Material Request already exists", body.mrId, body.docNo ?? null);
  }
  if (!res.ok) throw new Error(body.error || `Failed to load the work order materials: ${res.status}`);
  return body as WorkOrderMRPrefill;
};

/** Everything the Material Request form needs to be pre-filled from an approved BOQ. */
export interface BoqMRPrefill {
  BoqId: number;
  BoqDocNo: string;
  CompanyId: number | null;
  ProjectId: number | null;
  Reason: string;
  Remarks: string;
  items: { ItemId: string; ItemName: string | null; UOMCode: string | null; Quantity: number }[];
}

/** The BOQ's items (quantity incl. wastage, summed per item + unit) shaped for the Material Request form. Creates nothing. */
export const getMaterialRequestPrefillFromBoq = async (id: number): Promise<BoqMRPrefill> => {
  const res = await fetchWithAuth(`/api/material-requests/from-boq/${id}/prefill`);
  const body = await res.json().catch(() => ({}));
  if (res.status === 409 && body.mrId) {
    throw new MaterialRequestExistsError(body.error || "A Material Request already exists", body.mrId, body.docNo ?? null);
  }
  if (!res.ok) throw new Error(body.error || `Failed to load the BOQ materials: ${res.status}`);
  return body as BoqMRPrefill;
};

/** Whether a Work Order / BOQ can still raise a Material Request (a BOQ and its Work Orders share one). */
export interface MRSourceStatus {
  own: { mrId: number; docNo: string | null } | null;
  blockedBy: { mrId: number; docNo: string | null; viaLabel: string; viaDocNo: string | null } | null;
  reason: string | null;
}
export const getMRSourceStatus = async (kind: "wo" | "boq", id: number): Promise<MRSourceStatus> => {
  const res = await fetchWithAuth(`/api/material-requests/source-status/${kind}/${id}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Failed to check material requests: ${res.status}`);
  return body as MRSourceStatus;
};

/** Approved Work Orders / BOQs for the Material Request form's "Raise from" picker. */
export interface MRSourceOption {
  id: number;
  docNo: string | null;
  projectId: number | null;
  projectName: string | null;
  companyId: number | null;
  available: boolean;
  reason: string | null;
}
export const getMRSourceOptions = async (kind: "wo" | "boq"): Promise<MRSourceOption[]> => {
  const res = await fetchWithAuth(`/api/material-requests/source-options/${kind}`);
  const body = await res.json().catch((): never[] => []);
  if (!res.ok) throw new Error((body as { error?: string }).error || `Failed to load sources: ${res.status}`);
  return Array.isArray(body) ? body : [];
};

export const confirmWorkOrder = async (
  id: number,
  finYear?: string | null,
): Promise<ConfirmWOResult> => {
  const res = await fetchWithAuth(`${BASE_URL}/${id}/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ finYear: finYear ?? null }),
  });
  if (!res.ok) {
    let err: Record<string, string> = {};
    try {
      err = await res.json();
    } catch {
      /* ignore */
    }
    throw new Error(err.error || `Confirm failed: ${res.status}`);
  }
  return res.json().catch(() => ({}));
};