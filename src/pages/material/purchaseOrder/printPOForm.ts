// Purchase Order form: print the PO (or its draft) in a new window. Moved out of usePurchaseOrder as it was;
// the hook passes in the form, lines, masters and details it reads.
import { DM_SANS_FACE_CSS, printWhenFontsReady } from "@/utils/documentFont";
import { escapeHtml, safeHtml } from "@/utils/escapeHtml";
import { printStatusLabel } from "@/utils/printStatus";
import { toast } from "sonner";
import { fmtDate, type POForm, type POLineItem } from "./config";
import type { SupplierDetails, CompanyDetails } from "@/api/purchaseOrdersApi";
import type { POMasters } from "./usePOMasters";

export interface POFormPrintInput {
  form: POForm;
  lineItems: POLineItem[];
  suppliers: POMasters["suppliers"];
  companies: POMasters["companies"];
  allProjects: POMasters["allProjects"];
  supplierDetails: SupplierDetails | null;
  companyDetails: CompanyDetails | null;
  activeLogo: string | null;
  paymentTerms: POMasters["paymentTerms"];
  totalCgst: number;
  totalSgst: number;
  totalIgst: number;
  subtotal: number;
  grandTotal: number;
}

export function printPOForm({ form, lineItems, suppliers, companies, allProjects, supplierDetails, companyDetails, activeLogo, paymentTerms, totalCgst, totalSgst, totalIgst, subtotal, grandTotal }: POFormPrintInput) {
  // All of these snapshots are interpolated into the print HTML below, so
  // they are HTML-escaped at the source to prevent stored data (supplier
  // names, addresses, remarks, etc.) from injecting markup/script into the
  // print window (which is same-origin and can read the auth token).
  const supplier = escapeHtml(
    suppliers.find((s) => s.id === form.supplierId)?.name ?? "—",
  );
  const company = escapeHtml(
    companies.find((c) => c.id === form.companyId)?.name ?? "—",
  );
  const project = escapeHtml(
    allProjects.find((p) => p.id === form.projectId)?.name ?? "—",
  );

  // Supplier & company detail snapshots for print
  const supAddr = escapeHtml(supplierDetails?.LHeadAddress ?? "");
  const supContact = escapeHtml(supplierDetails?.LHeadContactPerson ?? "");
  const supGST = escapeHtml(supplierDetails?.LGST ?? "");
  const supPhone = escapeHtml(supplierDetails?.LHeadPhone ?? "");
  const supEmail = escapeHtml(supplierDetails?.LHeadEmail ?? "");
  const compAddr = escapeHtml(
    [
      companyDetails?.address,
      companyDetails?.address_line2,
      companyDetails?.city,
      companyDetails?.state,
      companyDetails?.pincode,
    ]
      .filter(Boolean)
      .join(", "),
  );
  const compGST = escapeHtml(companyDetails?.gst_no ?? "");
  const compEmail = escapeHtml(companyDetails?.email ?? "");
  const compPhone = escapeHtml(companyDetails?.phone_number ?? "");

  // Logo: company-specific logo first, then enterprise fallback
  const logoHtml = activeLogo
    ? `<img src="${escapeHtml(activeLogo)}" alt="Logo" style="height:64px;max-width:200px;object-fit:contain;" />`
    : `<span style="font-size:20px;font-weight:800;color:#4f46e5;">${company}</span>`;

  // PO status badge for print
  const poStatus = form.status || "Draft";
  const statusColors: Record<
    string,
    { bg: string; color: string; border: string }
  > = {
    approved: { bg: "#f0fdf4", color: "#166534", border: "#86efac" },
    pending: { bg: "#fffbeb", color: "#92400e", border: "#fcd34d" },
    draft: { bg: "#f3f4f6", color: "#374151", border: "#d1d5db" },
    rejected: { bg: "#fef2f2", color: "#991b1b", border: "#fca5a5" },
  };
  const sc = statusColors[poStatus.toLowerCase()] ?? statusColors.draft;
  const statusHtml = `<span style="display:inline-block;margin-top:6px;padding:3px 10px;border-radius:999px;font-size:11px;font-weight:700;background:${sc.bg};color:${sc.color};border:1px solid ${sc.border};letter-spacing:0.05em;">${escapeHtml(printStatusLabel(poStatus).toUpperCase())}</span>`;

  const itemRows = lineItems
    .map(
      (li, i) => safeHtml`
    <tr style="border-bottom:1px solid #e5e7eb;">
      <td style="padding:8px 10px;text-align:center;color:#6b7280;font-size:12px;">${i + 1}</td>
      <td style="padding:8px 10px;font-weight:500;">${li.itemName || "—"}</td>
      <td style="padding:8px 10px;color:#6b7280;font-size:12px;">${li.itemDescription || "—"}</td>
      <td style="padding:8px 10px;text-align:center;">${li.quantity}</td>
      <td style="padding:8px 10px;text-align:center;color:#6b7280;">${li.unit || "—"}</td>
      <td style="padding:8px 10px;text-align:right;font-family:monospace;">₹${li.rate.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
      <td style="padding:8px 10px;text-align:center;">${li.gstRate > 0 ? li.gstRate + "%" : "—"}</td>
      <td style="padding:8px 10px;text-align:right;font-family:monospace;font-weight:700;">₹${li.amount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
    </tr>`,
    )
    .join("");

  const taxRows = [
    totalCgst > 0
      ? `<tr><td style="color:#6b7280;padding:5px 8px;">CGST</td><td style="text-align:right;padding:5px 8px;font-family:monospace;">₹${totalCgst.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td></tr>`
      : "",
    totalSgst > 0
      ? `<tr><td style="color:#6b7280;padding:5px 8px;">SGST</td><td style="text-align:right;padding:5px 8px;font-family:monospace;">₹${totalSgst.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td></tr>`
      : "",
    totalIgst > 0
      ? `<tr><td style="color:#6b7280;padding:5px 8px;">IGST</td><td style="text-align:right;padding:5px 8px;font-family:monospace;">₹${totalIgst.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td></tr>`
      : "",
  ].join("");

  const tcHtml = form.paymentTerms
    ? `<div style="margin-top:24px;padding:16px;background:#f9fafb;border-radius:8px;border:1px solid #e5e7eb;">
         <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.1em;color:#9ca3af;margin-bottom:8px;">Terms &amp; Conditions</div>
         <div style="font-size:12px;color:#374151;white-space:pre-wrap;line-height:1.7;">${escapeHtml(form.paymentTerms)}</div>
       </div>`
    : "";

  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<title>PO — ${escapeHtml(form.poNumber || "—")}</title>
<style>
  ${DM_SANS_FACE_CSS}
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'DM Sans', 'Segoe UI', Arial, sans-serif; font-size: 13px; color: #111827; background: #fff; padding: 36px; }
  table { width: 100%; border-collapse: collapse; }
  thead th { background: #f3f4f6; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.07em; color: #6b7280; padding: 9px 10px; }
  @media print {
    body { padding: 16px; }
    button { display: none !important; }
  }
</style>
</head>
<body>
<!-- Header -->
<div style="display:flex;justify-content:space-between;align-items:flex-start;padding-bottom:20px;border-bottom:2px solid #4f46e5;margin-bottom:28px;">
  <div>${logoHtml}</div>
  <div style="text-align:right;">
    <div style="font-size:24px;font-weight:800;color:#4f46e5;letter-spacing:-0.5px;">PURCHASE ORDER</div>
    <div style="font-size:15px;font-weight:700;font-family:monospace;color:#111827;margin-top:4px;">${escapeHtml(form.poNumber || "—")}</div>
    <div style="font-size:12px;color:#6b7280;margin-top:6px;">Date: <strong>${fmtDate(form.poDate)}</strong></div>
    ${form.expectedDate ? `<div style="font-size:12px;color:#6b7280;margin-top:2px;">Expected: <strong>${fmtDate(form.expectedDate)}</strong></div>` : ""}
    ${statusHtml}
  </div>
</div>

<!-- Party details -->
<div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:20px;margin-bottom:24px;">
  <div style="padding:12px 14px;background:#f9fafb;border-radius:8px;border:1px solid #e5e7eb;">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#9ca3af;margin-bottom:4px;">Supplier</div>
    <div style="font-weight:700;font-size:13px;margin-bottom:3px;">${supplier}</div>
    ${supAddr ? `<div style="font-size:11px;color:#374151;margin-bottom:2px;">${supAddr}</div>` : ""}
    ${supContact ? `<div style="font-size:11px;color:#6b7280;margin-bottom:2px;">Contact: <strong style="color:#111827;">${supContact}</strong></div>` : ""}
    ${supPhone ? `<div style="font-size:11px;color:#6b7280;margin-bottom:2px;">&#128222; ${supPhone}</div>` : ""}
    ${supEmail ? `<div style="font-size:11px;color:#6b7280;margin-bottom:2px;">&#9993; ${supEmail}</div>` : ""}
    ${supGST ? `<div style="margin-top:5px;"><span style="font-family:monospace;font-size:10px;font-weight:700;color:#4f46e5;background:#eef2ff;padding:2px 7px;border-radius:4px;display:inline-block;">GSTIN: ${supGST}</span></div>` : ""}
  </div>
  <div style="padding:12px 14px;background:#f9fafb;border-radius:8px;border:1px solid #e5e7eb;">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#9ca3af;margin-bottom:4px;">Billing Details</div>
    <div style="font-weight:700;font-size:13px;margin-bottom:3px;">${company}</div>
    ${compAddr ? `<div style="font-size:11px;color:#374151;margin-bottom:2px;">${compAddr}</div>` : ""}
    ${compPhone ? `<div style="font-size:11px;color:#6b7280;margin-bottom:2px;">&#128222; ${compPhone}</div>` : ""}
    ${compEmail ? `<div style="font-size:11px;color:#6b7280;margin-bottom:2px;">&#9993; ${compEmail}</div>` : ""}
    ${compGST ? `<div style="margin-top:5px;"><span style="font-family:monospace;font-size:10px;font-weight:700;color:#4f46e5;background:#eef2ff;padding:2px 7px;border-radius:4px;display:inline-block;">GSTIN: ${compGST}</span></div>` : ""}
  </div>
  <div style="padding:12px 14px;background:#f9fafb;border-radius:8px;border:1px solid #e5e7eb;">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#9ca3af;margin-bottom:4px;">Project / Site</div>
    <div style="font-weight:600;font-size:13px;">${project}</div>
  </div>
</div>

<!-- Items table -->
<table>
  <thead>
    <tr>
      <th style="width:32px;text-align:center;">#</th>
      <th style="text-align:left;">Item</th>
      <th style="text-align:left;">Description</th>
      <th style="text-align:center;">Qty</th>
      <th style="text-align:center;">UOM</th>
      <th style="text-align:right;">Rate (₹)</th>
      <th style="text-align:center;">GST %</th>
      <th style="text-align:right;">Amount (₹)</th>
    </tr>
  </thead>
  <tbody>${itemRows}</tbody>
</table>

<!-- Totals -->
<div style="display:flex;justify-content:flex-end;margin-top:16px;">
  <table style="width:260px;border-collapse:collapse;">
    <tbody>
      <tr><td style="color:#6b7280;padding:5px 8px;">Subtotal (excl. GST)</td><td style="text-align:right;padding:5px 8px;font-family:monospace;">₹${subtotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td></tr>
      ${taxRows}
      <tr style="border-top:2px solid #4f46e5;">
        <td style="padding:8px;font-weight:800;font-size:14px;">Grand Total</td>
        <td style="text-align:right;padding:8px;font-family:monospace;font-weight:800;font-size:15px;color:#4f46e5;">₹${grandTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })}</td>
      </tr>
    </tbody>
  </table>
</div>

${tcHtml}

${form.remarks ? `<div style="margin-top:20px;"><div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#9ca3af;margin-bottom:6px;">Remarks</div><div style="font-size:12px;color:#374151;">${escapeHtml(form.remarks)}</div></div>` : ""}

<!-- Footer -->
<div style="margin-top:40px;padding-top:14px;border-top:1px solid #e5e7eb;display:flex;justify-content:space-between;font-size:11px;color:#9ca3af;">
  <span>Generated by CivilierERP</span>
  <span>Printed: ${new Date().toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</span>
</div>
</body>
</html>`;

  // Use Blob URL — avoids document.write CSP issues with base64 images
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const blobUrl = URL.createObjectURL(blob);
  const win = window.open(blobUrl, "_blank", "width=960,height=720");
  if (!win) {
    URL.revokeObjectURL(blobUrl);
    toast.warning("Your browser blocked the new window. Allow pop-ups for this site and try again.");
    return;
  }
  // Revoke after enough time for the window to load and print
  setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
  printWhenFontsReady(win);
}
