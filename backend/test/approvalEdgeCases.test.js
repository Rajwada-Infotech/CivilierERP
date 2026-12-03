process.env.NODE_ENV = "test";

/**
 * Edge-case regression tests for 05 Approval:
 *   1. civilworkdpr-approval handles malformed ApprovalLevelsJson (missing / non-array userIds) safely.
 *   2. sanitizeWorkflowInput cleans name, deduplicates modules, and normalizes levels.
 *   3. approvalService.canUserAct / readWorkflow matches ApprovalWorkflows.modules strictly by parsed JSON array
 *      (not SQL LIKE wildcards such as "_" matching arbitrary characters).
 */

const mockState = {
  workflowRows: [],
  dprAssignment: null,
  dprApprovals: [],
};

jest.mock("../middleware/apiRateLimit", () => (_req, _res, next) => next());
jest.mock("../middleware/auth", () => (req, _res, next) => {
  req.user = { id: 1, userId: 1, role: "admin", email: "admin@test.com" };
  next();
});
jest.mock("../middleware/requirePageRight", () => ({
  requirePageRight: () => (_req, _res, next) => next(),
}));
jest.mock("../middleware/permissions", () => ({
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
        if (/FROM dbo\.ApprovalWorkflows/i.test(text)) {
          return { recordset: mockState.workflowRows };
        }
        if (/FROM dbo\.DependencyActivityAssignment/i.test(text)) {
          return { recordset: mockState.dprAssignment ? [mockState.dprAssignment] : [] };
        }
        if (/FROM dbo\.DependencyActivityApproval/i.test(text)) {
          return { recordset: mockState.dprApprovals };
        }
        if (/SELECT .*status.* FROM/i.test(text)) {
          return { recordset: [{ status: "Pending" }] };
        }
        if (/SELECT Level, UserId, Role FROM dbo\.ApprovalAuditLog/i.test(text)) {
          return { recordset: [] };
        }
        if (/SELECT DISTINCT UserId/i.test(text)) {
          return { recordset: [] };
        }
        return { recordset: [], rowsAffected: [0] };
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

const { isVisibleToViewer } = require("../routes/approvalInbox");
const { sanitizeWorkflowInput } = require("../routes/approvalWorkflows");
const { canUserAct, invalidateWorkflowCache } = require("../services/approvalService");

describe("05 Approval edge cases", () => {
  beforeEach(() => {
    invalidateWorkflowCache();
    mockState.workflowRows = [];
    mockState.dprAssignment = null;
    mockState.dprApprovals = [];
  });

  test("civilworkdpr-approval safely handles levels missing userIds or non-array userIds", async () => {
    mockState.dprAssignment = {
      Id: 50,
      ApprovalLevelsJson: JSON.stringify([
        { id: 1, mode: "any", userIds: null },
        { id: 2, mode: "all", userIds: [42] },
      ]),
    };
    mockState.dprApprovals = [];

    // Level 1 has missing/null userIds so it is treated as unsatisfied (0 eligible approvers);
    // calling isVisibleToViewer must not throw TypeError and must evaluate viewer 42 cleanly.
    const res = await isVisibleToViewer(
      { Module: "civilworkdpr-approval", RecordId: 99 },
      "engineer",
      42,
      new Map()
    );
    expect(res).toEqual({ visible: true, canAct: false });
  });

  test("sanitizeWorkflowInput trims names, deduplicates modules, and normalizes levels", () => {
    const out = sanitizeWorkflowInput({
      name: "  Indent Rule  ",
      type: "sequential",
      modules: [" Indent ", "PO", "Indent", "", null],
      levels: [
        {
          id: "2",
          label: "  ",
          mode: "invalid",
          roles: [" Accounts Head ", "accounts_head", "Accounts Head", ""],
          userIds: ["15", 15, "abc", -3, 22],
        },
        {
          label: "Director",
          mode: "all",
        },
      ],
    });

    expect(out.name).toBe("Indent Rule");
    expect(out.type).toBe("sequential");
    expect(out.modules).toEqual(["Indent", "PO"]);
    expect(out.levels).toEqual([
      {
        id: 2,
        level: 1,
        label: "Level 1",
        mode: "any",
        roles: ["Accounts Head", "accounts_head"],
        userIds: [15, 22],
      },
      {
        id: 2,
        level: 2,
        label: "Director",
        mode: "all",
        roles: [],
        userIds: [],
      },
    ]);
  });

  test("approvalService matches Workflow modules by exact JSON array entry rather than SQL LIKE wildcard", async () => {
    // Previously `modules LIKE '%"' + @WorkflowId + '"%'` allowed `PO_Extra` to match `POXExtra`.
    // Now readWorkflow parses each active row's JSON modules array and checks strict inclusion.
    mockState.workflowRows = [
      {
        Id: 1,
        modules: JSON.stringify(["POXExtra"]),
        LevelsJson: JSON.stringify([{ level: 1, mode: "any", roles: ["accounts_head"], userIds: [99] }]),
      },
      {
        Id: 2,
        modules: null,
        LevelsJson: JSON.stringify([{ level: 1, mode: "any", roles: ["accounts_head"], userIds: [99] }]),
      },
    ];

    const matchedWildcardCollision = await canUserAct("PO_Extra", 10, "accounts_head", 99);
    expect(matchedWildcardCollision).toBe(false);

    const matchedExact = await canUserAct("POXExtra", 10, "accounts_head", 99);
    expect(matchedExact).toBe(true);
  });
});
