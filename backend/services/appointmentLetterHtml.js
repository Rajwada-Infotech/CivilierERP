"use strict";
/**
 * Appointment letter HTML on the server — the same page as the HR screen builds (src/pages/hrpayroll/appointmentLetterHtml.ts),
 * so an employee can download their own letter from the Employee Portal / app. Keep the two in step.
 */
const escapeHtml = (value) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const DEFAULT_DESIGN = {
  style: "band", accent: "#1f4e5f", font: "serif", showLogo: true, showDetails: true, title: "Appointment Letter",
  signatoryName: "", signatoryTitle: "Authorised Signatory", showAcceptance: true, footer: "", watermark: false,
};
const NL = String.fromCharCode(10);
const fmtD = (v) => {
  if (!v) return "";
  const [y, m, day] = v.slice(0, 10).split("-");
  return `${day}/${m}/${y}`;
};
const PLACEHOLDERS = ["EmployeeName", "EmployeeCode", "Address", "Designation", "Department", "CompanyName", "JoiningDate",
  "ConfirmationDate", "WorkLocation", "ReportingManager", "EmploymentType", "CTC", "CTCFrequency", "LetterNo", "LetterDate"];

function fillLetter(template, e, letter) {
  const v = {
    LetterNo: letter.LetterNo, LetterDate: fmtD(letter.LetterDate), EmployeeName: e.EmployeeName, EmployeeCode: e.EmployeeCode,
    Address: e.Address || "", Designation: e.Designation || "", Department: e.Department || "", CompanyName: e.CompanyName || "",
    JoiningDate: fmtD(e.JoiningDate), ConfirmationDate: fmtD(e.ConfirmationDate) || fmtD(letter.LetterDate), WorkLocation: e.WorkLocation || "",
    ReportingManager: e.ReportingManager || "", EmploymentType: e.EmploymentType || "",
    CTC: e.CTCAmount != null ? Number(e.CTCAmount).toLocaleString("en-IN") : "", CTCFrequency: e.CTCFrequency || "",
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_m, k) => v[k] ?? "");
}

// "# Heading", "**bold**", blank line = paragraph, newline = line break. Text is escaped first.
function renderBody(text) {
  return text.split(NL + NL).map((p) => p.trim()).filter(Boolean).map((p) => {
    const h = p.startsWith("# ");
    const html = escapeHtml(h ? p.slice(2) : p).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    return h ? `<h2>${html}</h2>` : `<p>${html.split(NL).join("<br/>")}</p>`;
  }).join(NL);
}

const safeColor = (c) => (/^#[0-9a-fA-F]{6}$/.test(c) ? c : "#1f4e5f");

/** The complete, print-ready letter page (A4). */
function letterHtml(d, head, e, letter, template) {
  const a = safeColor(d.accent);
  const esc = (s) => escapeHtml(s ?? "");
  const company = head?.name || e.CompanyName || "";
  const logo = d.showLogo && head?.logo ? `<img class="logo" src="${esc(head.logo)}" alt=""/>` : "";
  const contact = d.showDetails && head ? [head.address, [head.phone && `Ph: ${head.phone}`, head.email, head.website].filter(Boolean).join("  ·  "),
    [head.cin && `CIN: ${head.cin}`, head.gst && `GSTIN: ${head.gst}`].filter(Boolean).join("  ·  ")].filter(Boolean).map((l) => `<div>${esc(l)}</div>`).join("") : "";
  const header =
    d.style === "band" ? `<header class="band"><div class="row">${logo}<div class="co"><div class="name">${esc(company)}</div><div class="details">${contact}</div></div></div></header>`
    : d.style === "classic" ? `<header class="classic">${logo}<div class="name">${esc(company)}</div><div class="details">${contact}</div><div class="rule"></div></header>`
    : `<header class="minimal"><div class="row">${logo}<div class="name">${esc(company)}</div></div><div class="details">${contact}</div></header>`;
  const sign = `<div class="sign"><div class="for">For <strong>${esc(company)}</strong></div><div class="line"></div>
    ${d.signatoryName ? `<div class="who">${esc(d.signatoryName)}</div>` : ""}<div class="role">${esc(d.signatoryTitle || "Authorised Signatory")}</div></div>`;
  const accept = d.showAcceptance ? `<div class="accept"><div class="t">Acceptance</div>
    <p>I have read and understood the terms of this appointment and accept them.</p>
    <div class="fields"><div><span></span>Signature of ${esc(e.EmployeeName)}</div><div><span></span>Date</div></div></div>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"/><title>Appointment Letter — ${esc(e.EmployeeName)}</title><style>
    @page { size: A4; margin: 14mm 16mm 16mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { margin: 0; color: #1d2327; font-family: ${d.font === "sans" ? "'Inter', 'Segoe UI', Arial, sans-serif" : "Georgia, 'Times New Roman', serif"}; font-size: 13.5px; line-height: 1.7; }
    .page { position: relative; max-width: 780px; margin: 0 auto; padding: 0 0 10px; }
    .logo { height: 58px; max-width: 150px; object-fit: contain; }
    .name { font-size: 22px; font-weight: 700; letter-spacing: .4px; }
    .details { font-size: 11px; line-height: 1.55; opacity: .9; }
    .band { background: ${a}; color: #fff; padding: 18px 24px; border-radius: 10px; }
    .band .row, .minimal .row { display: flex; align-items: center; gap: 18px; }
    .band .logo { background: #fff; padding: 6px; border-radius: 8px; }
    .classic { text-align: center; } .classic .logo { display: block; margin: 0 auto 8px; } .classic .name { color: ${a}; font-size: 24px; }
    .classic .rule { height: 3px; margin-top: 12px; background: linear-gradient(90deg, transparent, ${a}, transparent); }
    .minimal { border-bottom: 2px solid ${a}; padding-bottom: 10px; } .minimal .name { color: ${a}; } .minimal .details { margin-top: 4px; color: #555; }
    .meta { display: flex; justify-content: space-between; margin: 22px 0 6px; font-size: 12.5px; color: #444; }
    .meta b { color: #1d2327; }
    .title { text-align: center; margin: 14px 0 20px; }
    .title span { display: inline-block; padding: 6px 22px; border: 1.5px solid ${a}; color: ${a}; border-radius: 999px; font-weight: 700; letter-spacing: 3px; text-transform: uppercase; font-size: 13px; }
    p { margin: 0 0 12px; text-align: justify; } strong { font-weight: 700; } h2 { font-size: 16px; color: ${a}; margin: 18px 0 8px; }
    .sign { margin-top: 34px; width: 260px; } .sign .line { border-bottom: 1px solid #333; height: 52px; margin: 6px 0 6px; }
    .sign .who { font-weight: 700; } .sign .role { font-size: 12px; color: #555; }
    .accept { margin-top: 30px; padding: 14px 18px; border: 1px dashed ${a}; border-radius: 10px; background: ${a}0d; }
    .accept .t { font-weight: 700; color: ${a}; text-transform: uppercase; letter-spacing: 2px; font-size: 11.5px; margin-bottom: 6px; }
    .accept .fields { display: flex; gap: 40px; margin-top: 22px; font-size: 11.5px; color: #555; }
    .accept .fields div { flex: 1; } .accept .fields span { display: block; border-bottom: 1px solid #333; height: 26px; margin-bottom: 4px; }
    footer { margin-top: 26px; padding-top: 8px; border-top: 1px solid ${a}55; font-size: 10.5px; color: #666; text-align: center; }
    .wm { position: fixed; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; z-index: 0; }
    .wm span { transform: rotate(-30deg); font-size: 90px; font-weight: 800; color: ${a}; opacity: .05; white-space: nowrap; }
    .page > * { position: relative; z-index: 1; }
  </style></head><body><div class="page">
    ${d.watermark ? `<div class="wm"><span>${esc(company)}</span></div>` : ""}
    ${header}
    <div class="meta"><div>Ref: <b>${esc(letter.LetterNo)}</b></div><div>Date: <b>${esc(fmtD(letter.LetterDate))}</b></div></div>
    <div class="title"><span>${esc(d.title || "Appointment Letter")}</span></div>
    ${renderBody(fillLetter(template, e, letter))}
    ${sign}
    ${accept}
    ${d.footer ? `<footer>${esc(d.footer)}</footer>` : ""}
  </div></body></html>`;
}

module.exports = { letterHtml, fillLetter, fmtD, PLACEHOLDERS, DEFAULT_DESIGN };
