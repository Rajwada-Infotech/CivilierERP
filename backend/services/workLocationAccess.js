"use strict";
/**
 * EmployeeWorkLocation.AccessType (migration 745): Punch = own office, Visit = other office the employee may visit.
 * Until 745 runs, every tag is treated as Punch and Visit offices are simply empty, so nothing breaks.
 */
let known = false;
async function hasAccessType(pool) {
  if (known) return true;
  known = !!(await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeWorkLocation', 'AccessType') AS c")).recordset[0].c;
  return known;
}
/** SQL condition on alias x for one kind. */
const kindSql = (has, kind, x = "x") => (has ? `${x}.AccessType = N'${kind}'` : kind === "Punch" ? "1 = 1" : "1 = 0");
/** EmployeeMaster.PunchOutAtVisit (migration 757): HR lets the employee Punch Out at a Visit Office too. */
let povKnown = false;
async function hasPunchOutAtVisit(pool) {
  if (povKnown) return true;
  povKnown = !!(await pool.request().query("SELECT COL_LENGTH('dbo.EmployeeMaster', 'PunchOutAtVisit') AS c")).recordset[0].c;
  return povKnown;
}
module.exports = { hasAccessType, kindSql, hasPunchOutAtVisit };
