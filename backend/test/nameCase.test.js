const fs = require("fs"), path = require("path");
const express = require("express"), request = require("supertest");
const { personName, titleName } = require("../utils/nameCase");
const { titleCaseNames, middleware, PATHS } = require("../middleware/titleCaseNames");

const PERSON = [["sumit achar", "Sumit Achar"], ["SUMIT ACHAR", "Sumit Achar"], ["suMIT  aCHAR ", "Sumit Achar"], ["s.k. das", "S.K. Das"], ["o'brien", "O'Brien"],
  ["Ronald McDonald", "Ronald McDonald"], ["RAM DAS (50%), abc pvt ltd", "Ram Das (50%), Abc Pvt Ltd"], ["HDFC BANK", "HDFC Bank"], ["S/O RAM DAS", "S/o Ram Das"], ["রাম দাস", "রাম দাস"], ["Henry VIII", "Henry VIII"], ["", ""]];
const TITLE = [["luxuria phase 2", "Luxuria Phase 2"], ["WEST BENGAL", "West Bengal"], ["adsr alipore", "ADSR Alipore"], ["North 24 PARGANAS", "North 24 Parganas"],
  ["OFFICE OF THE BLRO", "Office of the BLRO"], ["new year's day", "New Year's Day"], ["hr manager", "HR Manager"], ["Site Engineer", "Site Engineer"]];

test.each(PERSON)("person %j → %j", (a, b) => { expect(personName(a)).toBe(b); expect(personName(b)).toBe(b); });
test.each(TITLE)("title %j → %j", (a, b) => { expect(titleName(a)).toBe(b); expect(titleName(b)).toBe(b); });
test("null stays null", () => { expect(personName(null)).toBeNull(); expect(titleName(undefined)).toBeUndefined(); });

test("the web copy has the same rules", () => {
  const strip = (s) => s.slice(s.indexOf("const SHORT")).split("module.exports")[0].replace(/export /g, "").replace(/: string/g, "").replace(/[()\s]/g, "");
  const read = (p) => strip(fs.readFileSync(path.join(__dirname, p), "utf8"));
  expect(read("../../src/lib/nameCase.ts")).toBe(read("../utils/nameCase.js"));
});

test("only name keys change, dates and the original stay", () => {
  const at = new Date();
  const row = { EmployeeName: "SUMIT ACHAR", Email: "A@B.IN", Status: "draft", PAN: "ABCDE1234F", at, OwnerKind: "individual", TemplateName: "abc" };
  const out = titleCaseNames([row]);
  expect(out[0]).toEqual({ ...row, EmployeeName: "Sumit Achar" });
  expect(out[0].at).toBe(at);
  expect(row.EmployeeName).toBe("SUMIT ACHAR");
  const same = [{ EmployeeName: "Sumit Achar" }];
  expect(titleCaseNames(same)).toBe(same);
});

test("ownership change: names inside to[] only", () => {
  expect(titleCaseNames({ to: [{ name: "ram das", guardian: "HARI DAS" }], fields: [{ name: "ownerId" }] }))
    .toEqual({ to: [{ name: "Ram Das", guardian: "Hari Das" }], fields: [{ name: "ownerId" }] });
});

test("body before the route, answer after it; other modules untouched", async () => {
  const app = express(); let got;
  app.use(express.json()); app.use(PATHS, middleware);
  app.post("/api/legal/masters/owner", (req, res) => { got = req.body; res.json({ rows: [{ FullName: "OLD NAME" }] }); });
  app.post("/api/vendors", (req, res) => res.json(req.body));
  const r = await request(app).post("/api/legal/masters/owner").send({ FullName: "ram DAS" });
  expect(got.FullName).toBe("Ram Das");
  expect(r.body.rows[0].FullName).toBe("Old Name");
  expect((await request(app).post("/api/vendors").send({ FullName: "ram DAS" })).body.FullName).toBe("ram DAS");
});
