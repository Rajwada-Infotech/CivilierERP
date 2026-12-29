"use strict";
/**
 * HR & Payroll and Legal: names are saved and shown in Title Case, however they were typed.
 * Request bodies are changed before the route saves them; JSON answers are changed on the way out, so older rows show right too.
 * Only the keys below are touched (any case: OwnerName / ownerName). Lists the code matches on (statuses, document and
 * transfer types, salary heads, template names) are deliberately not here.
 */
const { personName, titleName } = require("../utils/nameCase");

const keys = (s) => s.toLowerCase().split(/\s+/).filter(Boolean);
const PERSON = new Set(keys(`
  EmployeeName CandidateName EmergencyContactName NomineeName NomineeRelationship ReportingManagerName ManagerName
  OwnerName OwnerGuardian PreviousOwnerName PreviousOwnerGuardian NewOwnerName NewOwnerGuardian PreviousOwner NewOwner
  OfferedOwner RelatedOwner RecordedOwner RsOwner LrOwner FromOwner ToOwner DeceasedOwner GuardianName Guardian FullName PersonName
  HolderName RecordedHolder OriginalHolder HolderClaimant Claimant Executant OpposingParty Plaintiff Defendant PartyName LegalName
  DeceasedName DeceasedGuardian HeirName HeirGuardian BuyerName SellerName SellerNames BrokerName BorrowerName
  OccupantName ApplicantName AdvocateName`));
const TITLE = new Set(keys(`
  BankName LenderName LocationName ShiftName HolidayName DesignationName Designation GraceName
  LandName VillageName MouzaName DistrictName SubDivisionName StationName BlockName BodyName StateName CourtName OfficeName`));
// { to: [{ name, guardian }] } on an ownership change, and the owner / heir lists.
const PEOPLE_LISTS = new Set(["to", "owners", "currentowners", "heirs"]);

const plain = (v) => { const p = Object.getPrototypeOf(v); return p === Object.prototype || p === null; };

/** Same value back when nothing changes; otherwise a copy (answers can be shared cached objects). */
function titleCaseNames(v, inPeople = false) {
  if (!v || typeof v !== "object") return v;
  if (Array.isArray(v)) {
    let out = v;
    for (let i = 0; i < v.length; i++) {
      const n = titleCaseNames(v[i], inPeople);
      if (n !== v[i]) { if (out === v) out = v.slice(); out[i] = n; }
    }
    return out;
  }
  if (!plain(v)) return v; // Date, Buffer…
  let out = v;
  for (const k of Object.keys(v)) {
    const lk = k.toLowerCase(), x = v[k];
    let n = x;
    if (typeof x === "string") {
      if (PERSON.has(lk) || (inPeople && lk === "name")) n = personName(x);
      else if (TITLE.has(lk)) n = titleName(x);
    } else if (x && typeof x === "object") n = titleCaseNames(x, Array.isArray(x) && PEOPLE_LISTS.has(lk));
    if (n !== x) { if (out === v) out = { ...v }; out[k] = n; }
  }
  return out;
}

const PATHS = ["/api/legal", "/api/employee-master", "/api/designation-master", "/api/candidate-master", "/api/shift-master", "/api/grace-time-master",
  "/api/employee-requests", "/api/work-location-master", "/api/holiday-master", "/api/salary-structure", "/api/payroll-run", "/api/attendance-record",
  "/api/employee-attendance", "/api/leave-record", "/api/employee-portal-admin", "/api/employee-notices", "/api/overtime-record", "/api/incentive-record",
  "/api/payroll-reports", "/api/salary-revision", "/api/employee-loan", "/api/salary-payment", "/api/interviews", "/api/offer-letter",
  "/api/appointment-letter", "/api/employee-portal"];

function middleware(req, res, next) {
  if (req.body && typeof req.body === "object") req.body = titleCaseNames(req.body);
  const json = res.json.bind(res);
  res.json = (d) => json(titleCaseNames(d));
  next();
}

module.exports = { titleCaseNames, middleware, PATHS };
