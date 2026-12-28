process.env.NODE_ENV = "test";
// Loans and salary payments: rights, refusals and the "due has changed" guard. DB and rights are faked.
const mockState = {};
jest.mock("../middleware/permissions", () => ({ getEffectivePagePermissions: async () => mockState.rights }));
jest.mock("../middleware/apiRateLimit", () => (q, s, n) => n());
jest.mock("../db", () => {
  class Request {
    input() { return this; }
    query(t) {
      if (/OBJECT_ID/.test(t)) return Promise.resolve({ recordset: [{ t: 1 }] });
      if (/^\s*(INSERT|UPDATE|DELETE)/.test(t)) { mockState.writes.push(t); return Promise.resolve({ recordset: [{ LoanId: 3 }], rowsAffected: [mockState.reversed ? 0 : 1] }); }
      if (/FROM dbo\.EmployeeLoan l WITH/.test(t)) return Promise.resolve({ recordset: [mockState.loan] });
      if (/r\.Status, c\.name/.test(t)) return Promise.resolve({ recordset: [{ PayrollRunId: 9, Status: mockState.runStatus, PeriodMonth: 11, PeriodYear: 2026 }] });
      if (/pre\.NetSalary AS Net/.test(t)) return Promise.resolve({ recordset: [{ EmployeeId: 5, EmployeeName: "A", Net: 1000, Paid: 400, Due: 600, BankAccountNumber: "123456789", BankIFSC: "ABCD0123456" }] });
      return Promise.resolve({ recordset: [{ x: 1 }] });
    }
  }
  const tx = { begin: async () => {}, commit: async () => {}, rollback: async () => {}, request: () => new Request() };
  return { sql: { ...jest.requireActual("mssql"), Request }, getPool: () => ({ request: () => new Request(), transaction: () => tx }) };
});
const express = require("express"), http = require("http");
let server;
beforeAll((done) => {
  const app = express();
  app.use(express.json());
  app.use((q, s, n) => { q.user = { userId: 7, role: "staff", roleId: 3 }; n(); });
  app.use("/loan", require("../routes/employeeLoan"));
  app.use("/pay", require("../routes/salaryPayment"));
  server = http.createServer(app).listen(0, done);
});
afterAll((done) => { server.closeAllConnections(); server.close(() => done()); });
const all = ["view", "create", "edit", "delete", "export"];
beforeEach(() => Object.assign(mockState, { rights: [{ page: "employee-loan", actions: all }, { page: "salary-payment", actions: all }, { page: "payroll-approval", actions: all }], writes: [], runStatus: "Locked", reversed: false, loan: { LoanId: 3, Status: "Pending", Amount: 1000, Installment: 300, IsPaused: false, Taken: 700 } }));
const call = async (method, path, body) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
  return { code: r.status, body: await r.json() };
};
const loan = { employeeId: 5, loanType: "Advance", amount: 1000, installment: 300, givenOn: "2026-11-10", recoverFrom: "2026-12", remarks: "" };
const payment = { paidOn: "2026-12-01", method: "NEFT", reference: "UTR1", items: [{ employeeId: 5, amount: 600, due: 600 }] };

describe("loans", () => {
  test("saved with its history", async () => { expect((await call("POST", "/loan", loan)).code).toBe(200); expect(mockState.writes).toHaveLength(2); });
  test.each([[{ installment: 1001 }], [{ installment: 0 }], [{ amount: -5 }], [{ recoverFrom: "2026-10" }], [{ givenOn: "2026-02-31" }], [{ loanType: "Gift" }], [{ employeeId: "x" }]])("refuses %j", async (o) => {
    expect((await call("POST", "/loan", { ...loan, ...o })).code).toBe(400);
    expect(mockState.writes).toHaveLength(0);
  });
  test("approving needs Payroll Approval", async () => {
    mockState.rights = [{ page: "employee-loan", actions: all }];
    expect((await call("POST", "/loan/3/decide", { action: "approve" })).code).toBe(403);
  });
  test("approved: can't be deleted; can't be paid back beyond what is left", async () => {
    mockState.loan.Status = "Approved";
    expect((await call("DELETE", "/loan/3")).code).toBe(400);
    expect((await call("POST", "/loan/3/repay", { amount: 301, onDate: "2026-12-01", note: "cash" })).code).toBe(400);
    expect(mockState.writes).toHaveLength(0);
    expect((await call("POST", "/loan/3/repay", { amount: 300, onDate: "2026-12-01", note: "cash" })).code).toBe(200);
  });
});

describe("salary payments", () => {
  test("recorded", async () => { expect(await call("POST", "/pay/runs/9/pay", payment)).toEqual({ code: 200, body: { employees: 1, amount: 600 } }); });
  test("due changed since the screen loaded (or pressed twice): nothing recorded", async () => {
    expect((await call("POST", "/pay/runs/9/pay", { ...payment, items: [{ employeeId: 5, amount: 600, due: 1000 }] })).code).toBe(409);
    expect(mockState.writes).toHaveLength(0);
  });
  test.each([[{ items: [] }], [{ items: [{ employeeId: 5, amount: 601, due: 600 }] }], [{ items: [{ employeeId: 6, amount: 1, due: 1 }] }], [{ items: [payment.items[0], payment.items[0]] }], [{ method: "Gold" }], [{ reference: "" }], [{ paidOn: "2999-01-01" }]])("refuses %j", async (o) => {
    expect((await call("POST", "/pay/runs/9/pay", { ...payment, ...o })).code).toBe(400);
    expect(mockState.writes).toHaveLength(0);
  });
  test("only a locked run is paid", async () => { mockState.runStatus = "Approved"; expect((await call("POST", "/pay/runs/9/pay", payment)).code).toBe(400); });
  test("reverse needs a reason and happens once", async () => {
    expect((await call("POST", "/pay/payments/4/reverse", {})).code).toBe(400);
    expect((await call("POST", "/pay/payments/4/reverse", { reason: "returned" })).code).toBe(200);
    mockState.reversed = true;
    expect((await call("POST", "/pay/payments/4/reverse", { reason: "returned" })).code).toBe(409);
  });
  test("account numbers are masked; the bank sheet needs Export", async () => {
    const d = await call("GET", "/pay/runs/9");
    expect(d.body.employees[0].Account).toBe("••••6789");
    expect(JSON.stringify(d.body)).not.toContain("123456789");
    expect((await call("GET", "/pay/runs/9/bank-sheet")).body.rows[0]).toMatchObject({ account: "123456789", amount: 600 });
    mockState.rights = [{ page: "salary-payment", actions: ["view", "create", "edit"] }];
    expect((await call("GET", "/pay/runs/9/bank-sheet")).code).toBe(403);
  });
});
