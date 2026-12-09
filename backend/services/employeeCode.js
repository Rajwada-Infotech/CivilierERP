"use strict";
// Employee ID = company prefix + running number, e.g. "Delta Realtech" → DELREA001, DELREA002 …
// Prefix: first 3 letters of the first two words of the company name (legal suffixes like Pvt / Ltd ignored);
// a one-word name gives its first 6 letters. The number is 3 digits and keeps growing past 999 (DELREA1000).
// Without a company the old format stays: EMP-00001.
const SKIP = new Set(["PVT", "PRIVATE", "LTD", "LIMITED", "LLP", "CO", "COMPANY", "AND", "THE", "OF", "INC", "CORP", "OPC"]);

function companyPrefix(name) {
  const words = String(name || "").toUpperCase().replace(/[^A-Z ]+/g, " ").split(/\s+/).filter((w) => w && !SKIP.has(w));
  if (!words.length) return null;
  return words.length === 1 ? words[0].slice(0, 6) : words.slice(0, 2).map((w) => w.slice(0, 3)).join("");
}

/** Next free code for this company. `conn` is a pool or transaction; inside a transaction the read locks the range. */
async function nextEmployeeCode(conn, sql, companyId) {
  let prefix = null;
  if (companyId) {
    const c = await conn.request().input("Id", sql.Int, companyId).query("SELECT name FROM dbo.enterprise WHERE id = @Id");
    prefix = companyPrefix(c.recordset[0]?.name);
  }
  if (!prefix) {
    const r = await conn.request().query(`SELECT ISNULL(MAX(TRY_CAST(SUBSTRING(EmployeeCode, 5, 10) AS INT)), 0) AS MaxSeq
      FROM dbo.EmployeeMaster WITH (UPDLOCK, HOLDLOCK) WHERE EmployeeCode LIKE 'EMP-%'`);
    return `EMP-${String((r.recordset[0].MaxSeq || 0) + 1).padStart(5, "0")}`;
  }
  const r = await conn.request().input("P", sql.NVarChar(20), prefix).input("Len", sql.Int, prefix.length).query(`
    SELECT ISNULL(MAX(TRY_CAST(SUBSTRING(EmployeeCode, @Len + 1, 20) AS INT)), 0) AS MaxSeq
    FROM dbo.EmployeeMaster WITH (UPDLOCK, HOLDLOCK)
    WHERE EmployeeCode LIKE @P + '[0-9]%' AND TRY_CAST(SUBSTRING(EmployeeCode, @Len + 1, 20) AS INT) IS NOT NULL`);
  return `${prefix}${String((r.recordset[0].MaxSeq || 0) + 1).padStart(3, "0")}`;
}

module.exports = { companyPrefix, nextEmployeeCode };
