process.env.NODE_ENV = "test";

/**
 * Verifies the O(T) set-based batching algorithm in routes/approvalInbox.js and
 * services/inboxEnrichment.js: 900+ pending inbox items must trigger O(tables)
 * SQL queries (~<= 10) instead of O(N) per-row queries (~2,000+).
 */

const queryCalls = [];

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/requirePageRight", () => ({
  requirePageRight: () => (_req, _res, next) => next(),
  hasAnyPageAction: async () => true,
}));
jest.mock("../redis", () => ({
  bumpCacheVersion: async () => {},
  getCached: async () => null,
  setCached: async () => {},
}));

jest.mock("../db", () => {
  const sql = require("mssql");
  const makeRequest = () => {
    const req = {
      input: () => req,
      query: async (text) => {
        queryCalls.push(text);
        if (/FROM dbo\.ApprovalWorkflows/i.test(text)) {
          return {
            recordset: [
              {
                Id: 1,
                modules: JSON.stringify(["PurchaseOrders", "NewPayment", "CrmBooking", "received-payment"]),
                LevelsJson: JSON.stringify([
                  { level: 1, label: "Accounts", mode: "any", roles: ["accounts_head"], userIds: [10] },
                  { level: 2, label: "Director", mode: "any", roles: ["director"], userIds: [20] },
                ]),
              },
            ],
          };
        }
        if (/FROM dbo\.ApprovalAuditLog/i.test(text)) {
          if (/TableName = N'PurchaseOrders'/i.test(text) && /RecordId IN \([^)]*\b1\b/.test(text)) {
            return {
              recordset: [
                { RecordId: 1, Level: 1, UserId: 10, Role: "accounts_head", ActionStatus: "Approved", ActionAt: "2026-12-01T10:00:00Z", ByName: "Acct One" },
              ],
            };
          }
          if (/TableName = N'NewPayment'/i.test(text) && /RecordId IN \([^)]*\b2\b/.test(text)) {
            return {
              recordset: [
                { RecordId: 2, Level: 1, UserId: 10, Role: "accounts_head", ActionStatus: "Approved", ActionAt: "2026-12-01T10:00:00Z", ByName: "Acct One" },
              ],
            };
          }
          return { recordset: [] };
        }
        if (/FROM dbo\.DependencyActivityAssignment/i.test(text)) {
          return {
            recordset: [
              { Id: 700, RungId: 500, ApprovalLevelsJson: JSON.stringify([{ id: 1, mode: "any", userIds: [10] }, { id: 2, mode: "any", userIds: [20] }]) },
            ],
          };
        }
        if (/FROM dbo\.DependencyActivityApproval/i.test(text)) {
          return {
            recordset: [{ AssignmentId: 700, levelId: 1, approverUserId: 10, ApprovedAt: "2026-12-01T10:05:00Z", ByName: "Acct One" }],
          };
        }
        if (/FROM dbo\.ReceivedPayment/i.test(text)) {
          return {
            recordset: [{ RPPaymentID: 300, RPStatus: "Pending", CrmBookingId: null }],
          };
        }
        return { recordset: [] };
      },
    };
    return req;
  };
  return {
    sql,
    getPool: () => ({ request: makeRequest }),
    connectDB: async () => ({ request: makeRequest }),
  };
});

const { filterVisibleToViewer } = require("../routes/approvalInbox");
const { enrichInboxRows } = require("../services/inboxEnrichment");
const { invalidateWorkflowCache } = require("../services/approvalService");
const { getPool } = require("../db");

describe("Approval Inbox O(T) batching performance & correctness (900+ rows)", () => {
  beforeEach(() => {
    queryCalls.length = 0;
    invalidateWorkflowCache();
  });

  function buildSyntheticRows(count = 900) {
    const rows = [];
    for (let i = 1; i <= count; i++) {
      if (i === 500) {
        rows.push({ Module: "civilworkdpr-approval", RecordId: "500", Status: "Pending" });
      } else if (i === 300) {
        rows.push({ Module: "received-payment", RecordId: "300", Status: "Pending" });
      } else if (i % 2 === 0) {
        rows.push({ Module: "payments", RecordId: String(i), Status: "Pending" });
      } else {
        rows.push({ Module: "purchase-orders", RecordId: String(i), Status: "Pending" });
      }
    }
    return rows;
  }

  it("executes O(tables) batch SQL queries instead of O(N) per-row queries for 900 rows", async () => {
    const rows = buildSyntheticRows(900);
    const nonAdminReq = { user: { userId: 20, id: 20, role: "director" } };

    const visible = await filterVisibleToViewer(rows, nonAdminReq, { includeProgress: true });

    expect(visible.length).toBe(899); // director is on Level 2 of PO & payments, Level 2 of DPR 500, excluded on non-CRM rp 300
    // Bounded query count regardless of 900 rows: workflows (<=4) + 2 DPR batch + 2 audit tables chunked + 1 RP batch <= 15 queries total
    expect(queryCalls.length).toBeLessThanOrEqual(15);

    const po1 = visible.find((r) => r.Module === "purchase-orders" && r.RecordId === "1");
    expect(po1._canAct).toBeUndefined(); // Level 1 approved -> currently at Level 2 -> Director can act
    expect(po1._stage).toEqual({ level: 2, total: 2, label: "Director" });
    expect(po1._steps).toHaveLength(1);

    const po3 = visible.find((r) => r.Module === "purchase-orders" && r.RecordId === "3");
    expect(po3._canAct).toBe(false); // Still at Level 1 -> Director sees read-only
    expect(po3._stage).toEqual({ level: 1, total: 2, label: "Accounts" });

    const dpr500 = visible.find((r) => r.Module === "civilworkdpr-approval");
    expect(dpr500._canAct).toBeUndefined(); // Level 1 done -> Director acts at Step 2
    expect(dpr500._stage).toEqual({ level: 2, total: 2, label: "Final" });
  });

  it("admin /count fast-path skips workflow, audit, DPR, and RP SQL lookups completely (0 queries)", async () => {
    const rows = buildSyntheticRows(900);
    const adminReq = { user: { userId: 1, id: 1, role: "super_admin" } };

    const visible = await filterVisibleToViewer(rows, adminReq, { includeProgress: false });

    expect(visible.length).toBe(900);
    expect(queryCalls.length).toBe(0);
  });

  it("enrichInboxRows skips rows whose fields are already populated", async () => {
    const prefilled = Array.from({ length: 100 }, (_, idx) => ({
      Module: "purchase-orders",
      RecordId: String(idx + 1),
      CompanyName: "Acme Corp",
      ProjectName: "Tower A",
      SupplierName: "Vendor X",
    }));

    await enrichInboxRows(getPool(), prefilled);
    expect(queryCalls.length).toBe(0);
  });
});
