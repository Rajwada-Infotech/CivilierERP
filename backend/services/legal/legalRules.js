"use strict";
/**
 * Legal business rules as pure functions — no database, no HTTP — so they can be unit-tested and read in one place.
 * The routes load the facts from the database and ask these functions for the decision. The wording and the logic
 * are exactly what the routes used before; change a rule here, and its test, together.
 *
 *   preRegParcelBlockers / preRegVerdict   pre-registration classification & conversion gate (per parcel)
 *   searchFigures / searchObservations / searchOverall / searchGateMessage
 *                                          Land Records Search summary and the Land Conversion gate built on it
 *   nextWorkspaceStatus                    verification workspace status (rejected activities stay open)
 *   recordDifferences                      differences between two linked CS / RS / LR records (alerts only)
 *   reconcileParcelAreas                   a parcel's areas side by side, with the mismatch flags
 */

// ── Pre-registration classification & conversion ─────────────────────────────────────────────────
/** What stops one parcel from registration (empty = clear). `p` carries the parcel's classification, assessment and latest pre-registration conversion. */
function preRegParcelBlockers(p) {
  const dag = `Dag ${p.Dag ?? p.ParcelCode}`;
  const b = [];
  if (!p.LandTypeId) b.push(`${dag}: land classification not recorded`);
  else if (!p.ConversionRequired || ["Under Assessment", "Legal Review Required"].includes(p.ConversionRequired)) b.push(`${dag}: conversion applicability ${p.ConversionRequired === "Legal Review Required" ? "needs legal review" : "not assessed"}`);
  else if (p.AssessmentStatus !== "Approved") b.push(`${dag}: Legal Officer approval of the conversion assessment is ${p.AssessmentStatus.toLowerCase()}`);
  else if (p.ConversionRequired === "Yes" && p.ConversionStage === "Pre-registration" && !(p.ConversionStatus === "Verified" && p.VerificationStatus === "Verified"))
    b.push(`${dag}: pre-registration land conversion is pending${p.ConversionStatus ? ` (${p.ConversionStatus})` : ""} — complete conversion and obtain legal verification`);
  return b;
}
/** The land's gate from its parcels: marks each parcel (blockers, gate) and returns { ok, parcels, blockers }. */
function preRegVerdict(parcels) {
  const all = [];
  for (const p of parcels) {
    const b = preRegParcelBlockers(p);
    p.blockers = b;
    p.gate = b.length ? "Blocked" : "Clear";
    all.push(...b);
  }
  if (!parcels.length) all.push("No land parcel recorded — add the parcels with their classification");
  return { ok: !all.length, parcels, blockers: all };
}

// ── Land Records Search summary & conversion gate ────────────────────────────────────────────────
const OPEN_DISCREPANCY = ["Open", "Under Investigation", "Unresolved", "Referred to Legal Team"];
const PROCEED = ["Recommended to Proceed", "Proceed with Conditions"];
const STOP = ["Hold for Further Investigation", "Not Recommended"];

function searchFigures({ sources, discrepancies, maps }) {
  const mandatory = sources.filter((s) => s.Mandatory !== false && s.Mandatory !== 0);
  return {
    totalSources: sources.length, completed: sources.filter((s) => s.Status === "Completed").length,
    pending: sources.filter((s) => s.Status === "Pending").length, overdue: sources.filter((s) => s.Overdue).length,
    mandatoryOpen: mandatory.filter((s) => s.Status === "Pending").length,
    found: sources.reduce((a, s) => a + s.Found, 0), notFound: sources.reduce((a, s) => a + s.NotFound, 0),
    notApplicable: sources.reduce((a, s) => a + s.NotApplicable, 0), waiting: sources.reduce((a, s) => a + s.Waiting, 0),
    exceptions: sources.filter((s) => s.ExceptionNote).length,
    openDiscrepancies: discrepancies.filter((d) => OPEN_DISCREPANCY.includes(d.InvestigationStatus)).length,
    seriousOpen: discrepancies.filter((d) => OPEN_DISCREPANCY.includes(d.InvestigationStatus) && ["High", "Critical"].includes(d.Severity)).length,
    mappingPending: maps.filter((m) => m.MatchStatus === "Requires Legal Review").length,
  };
}
/** Plain facts the legal team should look at (never conclusions). */
function searchObservations({ records, alternative, possession, figures }) {
  const observations = [];
  const areas = ["CS", "RS", "LR"].flatMap((t) => records[t].filter((r) => r.Area != null).map((r) => `${t} ${Number(r.Area)} ${r.Unit ?? ""}`.trim()));
  if (new Set(areas.map((a) => a.slice(3))).size > 1) observations.push(`Land area differs between records: ${areas.join(" · ")}`);
  const holders = ["CS", "RS", "LR"].flatMap((t) => records[t].filter((r) => r.RecordedHolder).map((r) => `${t} ${r.RecordedHolder}`));
  if (new Set(holders.map((h) => h.slice(3).toLowerCase())).size > 1) observations.push(`Recorded holder changes: ${holders.join(" → ")}`);
  ["CS", "RS", "LR"].forEach((t) => { if (!records[t].length) observations.push(`No ${t} record entered`); });
  if (alternative.length) observations.push(`${alternative.length} alternative history entr${alternative.length === 1 ? "y" : "ies"} (${[...new Set(alternative.map((a) => a.Subcategory ?? a.Category))].join(", ")})`);
  const unauthorised = possession.filter((p) => ["Unauthorized Occupation", "Disputed Possession"].includes(p.PossessionType) && !p.EndDate);
  if (unauthorised.length) observations.push(`Current possession concern: ${unauthorised.map((p) => `${p.OccupantName} (${p.PossessionType})`).join(", ")}`);
  if (figures.exceptions) observations.push(`${figures.exceptions} source${figures.exceptions > 1 ? "s" : ""} completed with an exception`);
  return observations;
}
function searchOverall(figures, review) {
  return figures.mandatoryOpen ? "Search in progress"
    : review && STOP.includes(review.Recommendation) ? review.Recommendation
    : figures.seriousOpen || figures.exceptions || figures.openDiscrepancies ? (review && PROCEED.includes(review.Recommendation) ? review.Recommendation : "Further verification required")
    : review && PROCEED.includes(review.Recommendation) ? review.Recommendation : "Search complete — legal review pending";
}
/** Land Conversion gate from the search: a message when it is blocked, else null. */
function searchGateMessage(figures, review) {
  if (review && STOP.includes(review.Recommendation)) return `The latest legal review says "${review.Recommendation}" — record a new review before converting.`;
  const needs = [];
  if (figures.openDiscrepancies) needs.push(`${figures.openDiscrepancies} open discrepanc${figures.openDiscrepancies === 1 ? "y" : "ies"}`);
  if (figures.exceptions) needs.push(`${figures.exceptions} search exception${figures.exceptions === 1 ? "" : "s"}`);
  if (needs.length && !(review && PROCEED.includes(review.Recommendation)))
    return `${needs.join(" and ")} — a legal review recommending to proceed (Land Records Search → Legal review) is needed before conversion.`;
  return null;
}

// ── Verification workspace ──────────────────────────────────────────────────────────────────────
/**
 * The workspace status after a change: Ready for Review only when no mandatory activity is open (a Rejected one counts
 * as open). Closed / On Hold / Verified / Rejected workspaces keep their status (null = unchanged).
 */
function nextWorkspaceStatus(current, openMandatory) {
  if (!current || ["Closed", "On Hold", "Verified", "Rejected"].includes(current)) return null;
  return openMandatory === 0 ? "Ready for Review" : current === "Returned" ? "Returned" : "In Progress";
}

// ── Record mapping ──────────────────────────────────────────────────────────────────────────────
/** Differences between two linked records (holder, area, classification) — alerts to investigate, never conclusions. */
function recordDifferences(a, b) {
  const norm = (v) => String(v ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const d = [];
  if (!a || !b) return d;
  if (a.RecordedHolder && b.RecordedHolder && norm(a.RecordedHolder) !== norm(b.RecordedHolder)) d.push({ kind: "Holder", from: a.RecordedHolder, to: b.RecordedHolder });
  if (a.Area != null && b.Area != null && (Number(a.Area) !== Number(b.Area) || norm(a.Unit) !== norm(b.Unit))) d.push({ kind: "Area", from: `${a.Area} ${a.Unit ?? ""}`.trim(), to: `${b.Area} ${b.Unit ?? ""}`.trim() });
  if (a.LandClass && b.LandClass && norm(a.LandClass) !== norm(b.LandClass)) d.push({ kind: "Classification", from: a.LandClass, to: b.LandClass });
  return d;
}

// ── Parcel area reconciliation ──────────────────────────────────────────────────────────────────
/**
 * A parcel's areas in its own unit and the checks. `p` has the parcel areas and F (its unit's sq-ft factor);
 * `sqft` = { CS, RS, LR } record area totals in sq ft (null when none).
 */
function reconcileParcelAreas(p, sqft) {
  const toUnit = (x) => (x == null ? null : Math.round((x / Number(p.F)) * 10000) / 10000);
  const areas = {
    "Record (parcel)": p.Area, "CS record": toUnit(sqft.CS), "RS record": toUnit(sqft.RS), "LR record": toUnit(sqft.LR),
    Offered: p.OfferedArea, Deed: p.DeedArea, Surveyed: p.SurveyedArea, "Current ownership": p.OwnershipArea,
  };
  const vals = Object.values(areas).filter((v) => v != null).map(Number);
  const min = vals.length ? Math.min(...vals) : null, max = vals.length ? Math.max(...vals) : null;
  const diffPct = min ? Math.round(((max - min) / min) * 10000) / 100 : 0;
  const flags = [];
  if (diffPct > 1) flags.push(`Areas differ by up to ${diffPct}% (${min} → ${max} ${p.UnitName ?? ""}) — investigate`);
  if (p.SurveyedArea != null && p.OfferedArea != null && Number(p.SurveyedArea) < Number(p.OfferedArea)) flags.push("Surveyed area is less than the offered area");
  if (p.OwnershipArea != null && p.OfferedArea != null && Number(p.OwnershipArea) < Number(p.OfferedArea)) flags.push("Offered area is more than the current ownership area");
  return { areas, diffPct, flags };
}

module.exports = {
  preRegParcelBlockers, preRegVerdict,
  OPEN_DISCREPANCY, PROCEED, STOP, searchFigures, searchObservations, searchOverall, searchGateMessage,
  nextWorkspaceStatus, recordDifferences, reconcileParcelAreas,
};
