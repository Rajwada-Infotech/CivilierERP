import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { safeHtml } from "@/utils/escapeHtml";

export const TERM_API = "/api/payment-plan-master";

export type ValueType = "percent" | "fixed";
export type TermStatusTab = "all" | "active" | "inactive" | "percent" | "fixed";

export interface RawPaymentTerm {
  TermID: number;
  TermName: string;
  ValueType: ValueType;
  TermValue: number;
  CreditDays?: number | null;
  IsActive: boolean | number;
  CreatedAt?: string | null;
  UpdatedAt?: string | null;
}

export interface PaymentTermRow {
  id: number;
  termName: string;
  valueType: ValueType;
  termValue: number;
  creditDays: number | null;
  isActive: boolean;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface TermUpsertPayload {
  TermName: string;
  ValueType: ValueType;
  TermValue: number;
  CreditDays: number | null;
}

export function normalizeTerms(raw: RawPaymentTerm[]): PaymentTermRow[] {
  return raw.map((t) => ({
    id: t.TermID,
    termName: t.TermName ?? "",
    valueType: t.ValueType === "fixed" ? "fixed" : "percent",
    termValue: Number(t.TermValue ?? 0) || 0,
    creditDays: t.CreditDays != null ? Number(t.CreditDays) : null,
    isActive: Boolean(t.IsActive),
    createdAt: t.CreatedAt ?? null,
    updatedAt: t.UpdatedAt ?? null,
  }));
}

export function formatTermValue(t: Pick<PaymentTermRow, "valueType" | "termValue">): string {
  if (t.valueType === "percent") return `${t.termValue}%`;
  return `₹${Math.round(t.termValue).toLocaleString("en-IN")}`;
}

export async function fetchPaymentTerms(): Promise<RawPaymentTerm[]> {
  const res = await fetchWithAuth(TERM_API);
  if (!res.ok) throw await failure(res, "Couldn't load the payment terms.");
  const data = await res.json().catch(() => []);
  return Array.isArray(data) ? data : [];
}

export async function createPaymentTerm(payload: TermUpsertPayload): Promise<RawPaymentTerm> {
  const res = await fetchWithAuth(TERM_API, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't add the term.");
  return body;
}

export async function updatePaymentTerm(id: number, payload: TermUpsertPayload): Promise<RawPaymentTerm> {
  const res = await fetchWithAuth(`${TERM_API}/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update the term.");
  return body;
}

export async function togglePaymentTermStatus(id: number, isActive: boolean): Promise<{ message?: string }> {
  const res = await fetchWithAuth(`${TERM_API}/${id}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ IsActive: isActive }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update term status.");
  return body;
}

export async function bulkTogglePaymentTermStatus(
  ids: number[],
  isActive: boolean,
): Promise<{ message?: string; updatedCount?: number }> {
  const res = await fetchWithAuth(`${TERM_API}/bulk-status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ Ids: ids, IsActive: isActive }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't update term statuses.");
  return body;
}

export async function deletePaymentTerm(id: number): Promise<{ message?: string; softDeleted?: boolean }> {
  const res = await fetchWithAuth(`${TERM_API}/${id}`, { method: "DELETE" });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error || "Couldn't delete the term.");
  return body;
}

export function printPaymentTermCard(row: PaymentTermRow) {
  const win = window.open("", "_blank", "width=620,height=420");
  if (!win) return;
  win.document.write(safeHtml`
    <html>
      <head>
        <title>Payment Term — ${row.termName}</title>
        <style>
          body { font-family: "DM Sans", system-ui, sans-serif; padding: 28px; color: #0f172a; }
          .eyebrow { font-size: 11px; letter-spacing: 0.12em; text-transform: uppercase; color: #64748b; }
          h2 { margin: 4px 0 18px; font-size: 20px; }
          table { border-collapse: collapse; width: 100%; }
          td { padding: 8px 12px; border: 1px solid #cbd5e1; font-size: 13px; }
          td:first-child { font-weight: 600; width: 38%; background: #f8fafc; color: #334155; }
        </style>
      </head>
      <body>
        <div class="eyebrow">CivilierERP · Setup · Payment Term Master</div>
        <h2>${row.termName}</h2>
        <table>
          <tr><td>Term Name</td><td>${row.termName}</td></tr>
          <tr><td>Calculation Type</td><td>${row.valueType === "percent" ? "Percentage (%)" : "Fixed Amount (₹)"}</td></tr>
          <tr><td>Value</td><td>${formatTermValue(row)}</td></tr>
          <tr><td>Credit Days</td><td>${row.creditDays != null ? `${row.creditDays} day(s)` : "—"}</td></tr>
          <tr><td>Status</td><td>${row.isActive ? "Active" : "Inactive"}</td></tr>
        </table>
      </body>
    </html>
  `);
  win.document.close();
  win.print();
}
