"use strict";
/**
 * Tell an employee something on their phone (Employee Portal App push) and in the notification bell.
 * The employee is matched to their login by email (EmployeeMaster.Email = users.email). Best effort: never throws.
 */
const { sql } = require("../db");
const { emitNotification } = require("./notify");

async function userIdOf(pool, employeeId) {
  const r = await pool.request().input("E", sql.Int, employeeId).query(`
    SELECT TOP 1 u.id FROM dbo.EmployeeMaster e
    JOIN dbo.users u ON LOWER(LTRIM(RTRIM(u.email))) = LOWER(LTRIM(RTRIM(e.Email)))
    WHERE e.EmployeeId = @E`);
  return r.recordset[0]?.id ?? null;
}

async function notifyEmployee(pool, employeeId, type, title, body, refId = null, refType = null) {
  try {
    const uid = await userIdOf(pool, employeeId);
    if (uid) await emitNotification(pool, uid, type, title, body, refId, refType, { push: true, apps: ["employee"] });
  } catch (e) { console.warn("[employee-notify]", type, e.message); }
}

/** Tell the employee's reporting manager (Employee Master → Reporting To) about a request waiting for them. */
async function notifyManager(pool, employeeId, type, title, body, refId = null, refType = null) {
  try {
    const m = (await pool.request().input("E", sql.Int, employeeId).query(`
      SELECT mgr.EmployeeId FROM dbo.EmployeeMaster e JOIN dbo.EmployeeMaster mgr ON mgr.EmployeeId = e.ReportingManagerId AND mgr.IsActive = 1
      WHERE e.EmployeeId = @E`)).recordset[0];
    if (m) await notifyEmployee(pool, m.EmployeeId, type, title, `${body} — open My team to decide.`, refId, refType);
  } catch (e) { console.warn("[employee-notify] manager", type, e.message); }
}

module.exports = { notifyEmployee, notifyManager, userIdOf };
