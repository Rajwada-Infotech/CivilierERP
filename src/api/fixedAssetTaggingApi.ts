import { fetchWithAuth } from "@/lib/fetchWithAuth";

const BASE = "/api/fixed-asset-tagging";

export interface EligibleAssetItem {
  ItemId: string;
  ItemName: string | null;
  AssetCategory: string | null;
  AvailableQty: number;
  TaggedQty: number;
  UntaggedQty: number;
}

export interface TaggingListItem {
  TagId: number;
  /** The received batch's tax: 'VAT' (before 1 July 2017) or 'GST', and its rate. */
  TaxType?: "VAT" | "GST" | null;
  TaxPct?: number | null;
  DocNo: string | null;
  DocDate: string | null;
  FinYear: string | null;
  TaggedQty: number;
  FAItemCode: string | null;
  Remarks: string | null;
  /** "Transferred" = retired by an Inter-Company Transfer (Not Available). */
  Status: "Tagged" | "Cancelled" | "Transferred";
  /** Sending side: when the code was retired and the new code it became. */
  TransferredAt?: string | null;
  TransferredToCode?: string | null;
  /** Receiving side: the old code this fresh one replaced. */
  TransferredFromCode?: string | null;
  SourceICTId?: number | null;
  /** Where the tagged stock came from: GRN, IMPORT (added without a GRN) or ICT. */
  StockSource?: string | null;
  CreatedBy: string | null;
  CreatedAt: string;
  CompanyId: number | null;
  CompanyName: string | null;
  ProjectId: number | null;
  ProjectName: string | null;
  GodownId: number | null;
  GodownName: string | null;
  AssetId: number;
  AssetName: string | null;
  AssetCategory: string | null;
  AssetCode: string | null;
  RecordStatus: "Pending" | "Done" | null;
}

export interface TaggingDetail extends TaggingListItem {
  ItemId: string | null;
  BatchQuantity: number;
  UpdatedBy: string | null;
  UpdatedAt: string | null;
}

export interface UnassignedFAItemCode {
  TagId: number;
  FAItemCode: string;
  DocNo: string | null;
  ItemId: string | null;
  ItemName: string | null;
  CompanyId: number | null;
  CompanyName: string | null;
  ProjectId: number | null;
  ProjectName: string | null;
  GodownId: number | null;
  GodownName: string | null;
  /** Asset Category captured at FA Inventory import — the Depreciation Tag reuses it. */
  AssetCategory?: string | null;
  /** The received batch's purchase date, tax and one unit's cost before tax — the asset form pre-fills them. */
  BatchPurchaseDate?: string | null;
  BatchTaxType?: "VAT" | "GST" | null;
  BatchTaxPct?: number | null;
  BatchUnitCost?: number | null;
}

export interface TaggingPayload {
  docDate?: string;
  companyId?: number | null;
  projectId: number;
  finYear?: string;
  godownId: number;
  itemId: string;
  numberOfItems: number;
  remarks?: string;
}

async function handleError(res: Response, fallback: string) {
  const err = await res.json().catch(() => ({}));
  throw new Error((err as { error?: string }).error || fallback);
}

export interface PendingBatch {
  AssetId: number;
  TaxType?: "VAT" | "GST" | null;
  TaxPct?: number | null;
  AssetName: string;
  Quantity: number;
  SourceType: "GRN" | "IMPORT";
  SourceDocNo: string | null;
  DocDate: string | null;
  CompanyId: number | null;
  CompanyName: string | null;
  ProjectId: number | null;
  ProjectName: string | null;
  GodownId: number | null;
  GodownName: string | null;
  /** The Item Master item received, for tagging this batch from its row. */
  SourceItemId: string | null;
  Reason: "NO_TEMPLATE" | "READY";
}

export const getPendingBatches = async (): Promise<PendingBatch[]> => {
  const res = await fetchWithAuth(`${BASE}/pending-batches`);
  if (!res.ok) await handleError(res, "Couldn't load the received stock awaiting tagging.");
  return res.json();
};

export const deletePendingBatch = async (assetId: number): Promise<void> => {
  const res = await fetchWithAuth(`${BASE}/pending-batches/${assetId}`, { method: "DELETE" });
  if (!res.ok) await handleError(res, "Couldn't delete.");
};

export const getEligibleAssetItems = async (params?: {
  godownId?: number;
  companyId?: number;
  projectId?: number;
  finYear?: string;
}): Promise<EligibleAssetItem[]> => {
  const qs = new URLSearchParams();
  if (params?.godownId)  qs.set("godownId",  String(params.godownId));
  if (params?.companyId) qs.set("companyId", String(params.companyId));
  if (params?.projectId) qs.set("projectId", String(params.projectId));
  if (params?.finYear)   qs.set("finYear",   params.finYear);
  const res = await fetchWithAuth(`${BASE}/eligible-items${qs.toString() ? `?${qs}` : ""}`);
  if (!res.ok) await handleError(res, "Couldn't load the eligible fixed asset items.");
  return res.json();
};

export const getUnassignedFAItemCodes = async (): Promise<UnassignedFAItemCode[]> => {
  const res = await fetchWithAuth(`${BASE}/unassigned-codes`);
  if (!res.ok) await handleError(res, "Couldn't load the unassigned FA Item Codes.");
  return res.json();
};

export const getFixedAssetTaggings = async (params?: {
  companyId?: number;
  projectId?: number;
  finYear?: string;
  assetId?: number;
  godownId?: number;
  fromDate?: string;
  toDate?: string;
}): Promise<TaggingListItem[]> => {
  const qs = new URLSearchParams();
  if (params?.companyId) qs.set("companyId", String(params.companyId));
  if (params?.projectId) qs.set("projectId", String(params.projectId));
  if (params?.finYear)   qs.set("finYear",   params.finYear);
  if (params?.assetId)   qs.set("assetId",   String(params.assetId));
  if (params?.godownId)  qs.set("godownId",  String(params.godownId));
  if (params?.fromDate)  qs.set("fromDate",  params.fromDate);
  if (params?.toDate)    qs.set("toDate",    params.toDate);
  const res = await fetchWithAuth(`${BASE}${qs.toString() ? `?${qs}` : ""}`);
  if (!res.ok) await handleError(res, "Couldn't load the fixed asset tagging entries.");
  return res.json();
};

// ── Depreciation Tag sticker page ───────────────────────────────────────────
export interface TaggedFAItemCode {
  TagId: number;
  FAItemCode: string;
  ItemName: string | null;
  AssetId: number;
  AssetCode: string | null;
  DocNo: string | null;
  DocDate: string | null;
  FinYear: string | null;
  Status: "Tagged";
  CompanyId: number | null;
  CompanyName: string | null;
  ProjectId: number | null;
  ProjectName: string | null;
  HasRecord: 1;
}

export const getTaggedFAItemCodes = async (params?: {
  companyId?: number;
  finYear?: string;
  fromDate?: string;
  toDate?: string;
  faCode?: string;
  itemName?: string;
}): Promise<TaggedFAItemCode[]> => {
  const qs = new URLSearchParams();
  if (params?.companyId) qs.set("companyId", String(params.companyId));
  if (params?.finYear)   qs.set("finYear",   params.finYear);
  if (params?.fromDate)  qs.set("fromDate",  params.fromDate);
  if (params?.toDate)    qs.set("toDate",    params.toDate);
  if (params?.faCode)    qs.set("faCode",    params.faCode);
  if (params?.itemName)  qs.set("itemName",  params.itemName);
  const res = await fetchWithAuth(`${BASE}/tagged-codes${qs.toString() ? `?${qs}` : ""}`);
  if (!res.ok) await handleError(res, "Couldn't load the tagged FA Item Codes.");
  return res.json();
};

export const getFixedAssetTagging = async (id: number): Promise<TaggingDetail> => {
  const res = await fetchWithAuth(`${BASE}/${id}`);
  if (!res.ok) await handleError(res, "Couldn't load the fixed asset tagging entry.");
  return res.json();
};

export const createFixedAssetTagging = async (data: TaggingPayload): Promise<{ tagId: number; docNo: string; codes: string[] }> => {
  const res = await fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) await handleError(res, "Couldn't create the fixed asset tagging entry.");
  return res.json();
};

export const updateFixedAssetTagging = async (id: number, data: { docDate?: string; remarks?: string }): Promise<void> => {
  const res = await fetchWithAuth(`${BASE}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  if (!res.ok) await handleError(res, "Couldn't update the fixed asset tagging entry.");
};

export const deleteFixedAssetTagging = async (id: number): Promise<void> => {
  const res = await fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" });
  if (!res.ok) await handleError(res, "Couldn't delete the fixed asset tagging entry.");
};
