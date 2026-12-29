// src/api/quotationApi.ts
import { fetchWithAuth } from "@/lib/fetchWithAuth";

// ── Types ──────────────────────────────────────────────────────────────────────

export interface QuotationLineItem {
  QuotationItemId?: number;
  MRItemId?: number | null;
  ItemId: string;
  ItemName?: string;
  UOMCode?: string;
  UOMName?: string;
  Quantity: number;
  Remarks?: string;
}

export interface QuotationSupplier {
  Id: number;
  SupplierLHeadId: number;
  SupplierName: string;
  Status: "Pending" | "Submitted";
  InvitedAt: string;
  PaymentTermId?: number | null;
  PaymentTermName?: string | null;
  PaymentTermDays?: number | null;
}

export interface Quotation {
  QuotationId: number;
  DocNo?: string;
  Status: string;
  DocDate: string;
  DueDate?: string;
  CompanyId?: number;
  ProjectId?: number;
  FinYearId?: number;
  SourceMRId?: number;
  SourceMRDocNo?: string;
  Remarks?: string;
  TermsConditionIds?: string;
  CompanyName?: string;
  ProjectName?: string;
  FinYearName?: string;
  ItemCount?: number;
  SupplierCount?: number;
  SubmittedCount?: number;
  CreatedBy?: string;
  CreatedAt?: string;
  items?: QuotationLineItem[];
  suppliers?: QuotationSupplier[];
  prices?: QuotationPrice[];
  /** Photos of an item as a supplier sent them, attached in Enter prices (migration 797). */
  photos?: QuotationPricePhoto[];
}

export interface QuotationPricePhoto {
  Id: number;
  SupplierLHeadId: number;
  QuotationItemId: number;
  FileName: string;
  MimeType: string;
  SizeBytes: number;
  UploadedBy: string | null;
  UploadedAt: string;
}

/** One supplier's price for one item. EnteredBy: who typed it in for the supplier (null = the supplier, via the portal). */
export interface QuotationPrice {
  QuotationItemId: number;
  SupplierLHeadId: number;
  Rate: number;
  SupplyDate: string | null;
  Quality: string | null;
  SubmittedAt?: string;
  EnteredBy?: string | null;
}

export interface CreateQuotationPayload {
  CompanyId?: number | string | null;
  ProjectId?: number | string | null;
  FinYearId?: number | string | null;
  SourceMRId?: number | string | null;
  SourceMRDocNo?: string | null;
  DocDate?: string;
  DueDate?: string | null;
  Remarks?: string | null;
  TermsConditionIds?: (number | string)[];
  items: QuotationLineItem[];
  supplierLHeadIds: (number | string)[];
}

export interface L1ChartData {
  items: {
    QuotationItemId: number;
    ItemId: string;
    ItemName: string;
    UOMCode: string;
    UOMName: string;
    Quantity: number;
  }[];
  suppliers: {
    SupplierLHeadId: number;
    SupplierName: string;
    Status: "Pending" | "Submitted";
  }[];
  prices: QuotationPrice[];
}

export interface QTPOPrefillItem {
  QuotationItemId: number;
  ItemId: string;
  ItemName: string;
  UOMCode: string;
  UOMName: string;
  Quantity: number;
  Remarks?: string;
  M_CGST: number | null;
  M_SGST: number | null;
  M_IGST: number | null;
  Rate: number | null;
  SupplyDate: string | null;
  Quality: string | null;
}

export interface QTPOPrefill {
  QuotationId: number;
  DocNo: string;
  CompanyId: number | null;
  CompanyName: string;
  ProjectId: number | null;
  ProjectName: string;
  FinYearId: number | null;
  Remarks: string;
  SupplierId: number;
  SupplierName: string | null;
  PaymentTermId?: number | null;
  SourceMRId?: number | null;
  SourceMRDocNo?: string | null;
  items: QTPOPrefillItem[];
}

// ── Helpers ────────────────────────────────────────────────────────────────────

async function handleResponse<T = any>(res: Response): Promise<T> {
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const body = await res.json();
      message = body.error ?? body.message ?? message;
    } catch {
      /* ignore */
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

const BASE = "/api/quotations";

// ── API ────────────────────────────────────────────────────────────────────────

export const getQuotations = (
  query: {
    companyId?: string;
    projectId?: string;
    finYearId?: string;
    status?: string;
  } = {},
) => {
  const qs = new URLSearchParams();
  if (query.companyId) qs.set("companyId", query.companyId);
  if (query.projectId) qs.set("projectId", query.projectId);
  if (query.finYearId) qs.set("finYearId", query.finYearId);
  if (query.status) qs.set("status", query.status);
  const q = qs.toString() ? `?${qs.toString()}` : "";
  return fetchWithAuth(`${BASE}${q}`).then((r) => handleResponse<Quotation[]>(r));
};

export const getQuotationById = (id: number | string) =>
  fetchWithAuth(`${BASE}/${id}`).then((r) => handleResponse<Quotation>(r));

export const createQuotation = (payload: CreateQuotationPayload) =>
  fetchWithAuth(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).then((r) => handleResponse(r));

export const updateQuotation = (
  id: number | string,
  payload: CreateQuotationPayload,
) =>
  fetchWithAuth(`${BASE}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).then((r) => handleResponse(r));

export const deleteQuotation = (id: number | string) =>
  fetchWithAuth(`${BASE}/${id}`, { method: "DELETE" }).then((r) => handleResponse(r));

export const sendQuotation = (id: number | string) =>
  fetchWithAuth(`${BASE}/${id}/send`, { method: "POST" }).then((r) => handleResponse(r));

export const addQuotationSuppliers = (
  id: number | string,
  supplierLHeadIds: (number | string)[],
) =>
  fetchWithAuth(`${BASE}/${id}/suppliers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ supplierLHeadIds }),
  }).then((r) => handleResponse(r));

export const removeQuotationSupplier = (id: number | string, supplierId: number | string) =>
  fetchWithAuth(`${BASE}/${id}/suppliers/${supplierId}`, { method: "DELETE" }).then((r) =>
    handleResponse(r),
  );

export const setSupplierPaymentTerm = (id: number | string, supplierId: number | string, PaymentTermId: number | null) =>
  fetchWithAuth(`${BASE}/${id}/suppliers/${supplierId}/payment-term`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ PaymentTermId }),
  }).then((r) => handleResponse(r));

export const getL1ChartData = (id: number | string) =>
  fetchWithAuth(`${BASE}/${id}/l1-chart`).then((r) => handleResponse<L1ChartData>(r));

export const getQTPOPrefill = (id: number | string, supplierId: number | string) =>
  fetchWithAuth(`${BASE}/${id}/po-prefill?supplierId=${supplierId}`).then((r) =>
    handleResponse<QTPOPrefill>(r),
  );

/** Enter a supplier's prices for them (quoted outside the portal). An item without a rate is left unquoted. */
export const saveSupplierPrices = (
  id: number | string,
  supplierId: number | string,
  items: { QuotationItemId: number; Rate: string; SupplyDate: string | null; Quality: string | null }[],
) =>
  fetchWithAuth(`${BASE}/${id}/suppliers/${supplierId}/prices`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  }).then((r) => handleResponse(r));

// ── Item photos a supplier sent (attached in Enter prices) ──────────────────────────────────────────────────────────
export const uploadPricePhoto = (id: number | string, supplierId: number | string, itemId: number | string, file: File) => {
  const form = new FormData();
  form.append("file", file);
  return fetchWithAuth(`${BASE}/${id}/suppliers/${supplierId}/items/${itemId}/photos`, { method: "POST", body: form })
    .then((r) => handleResponse<QuotationPricePhoto>(r));
};
/** The photo itself, as a blob (the endpoint needs the sign-in, so it can't be an <img src> straight away). */
export const getPricePhotoBlob = async (id: number | string, photoId: number) => {
  const r = await fetchWithAuth(`${BASE}/${id}/photos/${photoId}`);
  if (!r.ok) throw new Error("Couldn't load the photo.");
  return r.blob();
};
export const deletePricePhoto = (id: number | string, photoId: number) =>
  fetchWithAuth(`${BASE}/${id}/photos/${photoId}`, { method: "DELETE" }).then((r) => handleResponse(r));
