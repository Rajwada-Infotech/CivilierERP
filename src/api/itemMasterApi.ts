import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";

// Through fetchWithAuth like the rest of the app: API base, session-expiry redirect and the
// Activity Browser's record of item creates / edits / deletes.
const BASE_URL = "/api/item-master";

export interface ItemSuppliedBy {
  LHeadId: number;
  LHeadName: string;
  LHeadCategory?: string | null;
}

export interface DbItem {
  M_Id: string;
  M_Name: string;
  M_Description: string | null;
  M_Type: string | null;
  M_BelongsTo: string | null; // ← stores item group M_Id (UUID)
  M_Group: string | null; // ← stores item group Name (string)
  M_code: string | null; // ← stores short code
  M_IdentityCode: boolean;
  M_HSN: string | null;
  M_CGST: number | null;
  M_IGST: number | null;
  M_SGST: number | null;
  /** GST % from the HSN Master (else the item's own columns); null when neither has one. List endpoint only. */
  HsnGstRate?: number | null;
  M_UOM: string | null;
  M_CreatedBy: string | null;
  M_CreatedDate: string;
  M_ApprovedBy: string | null;
  Parent_Id: string; // ← stores item group M_Id (UUID)
  ParentGroupName: string | null;
  default_supplier_id: number | null;
  DefaultSupplierName: string | null;
  SuppliedBy?: ItemSuppliedBy[];
  SuppliedByIds?: number[];
  M_GLHeadId: number | null;
  GLHeadName: string | null;
  M_CostCenterId: number | null;
  CostCenterName: string | null;
  M_DaysOfSupply: number | null;
  M_IsActive?: boolean; // false = disabled: kept on existing documents, left out of new-entry item pickers
}

export const getItems = async (): Promise<DbItem[]> => {
  const res = await fetchWithAuth(BASE_URL);
  if (!res.ok) throw await failure(res, `GET failed: ${res.status}`);
  return res.json().catch((): never[] => []);
};

export const addItem = async (data: Record<string, unknown>) => {
  const res = await fetchWithAuth(BASE_URL, {
    method: "POST",
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "POST failed");
  }
  return res.json().catch(() => ({}));
};

export const updateItem = async (id: string, data: Record<string, unknown>) => {
  const res = await fetchWithAuth(`${BASE_URL}/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "PUT failed");
  }
  return res.json().catch(() => ({}));
};

export const deleteItem = async (id: string) => {
  const res = await fetchWithAuth(`${BASE_URL}/${id}`, {
    method: "DELETE",
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "DELETE failed");
  }
  return res.json().catch(() => ({}));
};
