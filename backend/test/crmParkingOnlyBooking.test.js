process.env.NODE_ENV = "test";

jest.mock("../db", () => {
  const sql = {
    Int: "Int",
    Bit: "Bit",
    TinyInt: "TinyInt",
    Date: "Date",
    DateTime2: () => "DateTime2",
    Decimal: () => "Decimal",
    NVarChar: () => "NVarChar",
    VarChar: () => "VarChar",
    MAX: "MAX",
  };
  return { sql, getPool: () => ({}) };
});

jest.mock("../redis", () => ({ bumpCacheVersion: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../services/docNumber", () => ({
  getNextDocNumber: jest.fn().mockImplementation(async (_pool, prefix) => `${prefix}-2026-00001`),
}));
jest.mock("../services/sourceChain", () => ({ validateSourceChain: jest.fn().mockResolvedValue(null) }));
jest.mock("../services/crmApplicationWorkflow", () => ({ logStatusChange: jest.fn().mockResolvedValue(undefined) }));
jest.mock("../socket", () => ({ getIo: () => null }));
jest.mock("../services/crmHoldService", () => ({
  guardAndConvertHold: jest.fn().mockResolvedValue(undefined),
  assertEntityNotTaken: jest.fn().mockResolvedValue(undefined),
  findActiveHold: jest.fn().mockResolvedValue(null),
  placeHoldIfNeeded: jest.fn().mockResolvedValue({ id: 1 }),
}));
jest.mock("../routes/crmParking", () => ({
  rollupBookingTotals: jest.fn().mockResolvedValue({ parkingTotal: 546000, extraTotal: 0, grandTotal: 546000 }),
  applyAddParking: jest.fn().mockResolvedValue({ id: 77 }),
}));
jest.mock("../services/crmWorkflowGuards", () => ({
  recalculateRemainingMilestones: jest.fn().mockResolvedValue(undefined),
  syncParkingPaymentStatus: jest.fn().mockResolvedValue(undefined),
}));
jest.mock("../services/crmApplicationChecklist", () => ({
  ensureChecklistRows: jest.fn().mockResolvedValue([
    { ItemKey: "ApplicantKyc", CheckStatus: "Checked" },
    { ItemKey: "ParkingExtraCharges", CheckStatus: "Checked" },
  ]),
}));

const {
  createCrmApplicationRecord,
  createCrmBookingRecord,
  CrmCreationError,
} = require("../services/crmEntityCreation");
const { submitForApproval, STAGE_MARKETING } = require("../services/crmBookingStageService");
const { rollupBookingTotals, applyAddParking } = require("../routes/crmParking");

describe("Parking-only CRM Application -> Booking workflow", () => {
  beforeEach(() => jest.clearAllMocks());

  it("rejects IsParkingOnly application without ProjectId or mixed with unit/plot selection", async () => {
    const pool = {
      request: () => ({
        input() { return this; },
        query: async (q) => {
          if (q.includes("FROM dbo.CrmCustomer")) return { recordset: [{ CustomerNo: "CUST-1", CustomerName: "Meera", Mobile: "9999999999" }] };
          if (q.includes("FROM dbo.enterprise")) return { recordset: [{ name: "Royal Garden", company_id: 2 }] };
          return { recordset: [] };
        },
      }),
    };
    await expect(createCrmApplicationRecord(pool, {
      CustomerId: 1,
      IsParkingOnly: true,
    }, 99)).rejects.toThrow(/Project is required/i);

    await expect(createCrmApplicationRecord(pool, {
      CustomerId: 1,
      ProjectId: 5,
      IsParkingOnly: true,
      PreferredUnitIds: [12],
    }, 99)).rejects.toThrow(/cannot also select a unit or plot/i);
  });

  it("creates an IsParkingOnly application with PropertyType='Parking' and no UnitId", async () => {
    const insertedInputs = {};
    const pool = {
      request: () => {
        const inputs = {};
        return {
          input(name, _type, val) { inputs[name] = val; return this; },
          async query(q) {
            if (q.includes("FROM dbo.CrmCustomer")) return { recordset: [{ CustomerNo: "CUST-1", CustomerName: "Meera", Mobile: "9999999999" }] };
            if (q.includes("FROM dbo.enterprise")) return { recordset: [{ name: "Royal Garden", company_id: 2 }] };
            if (q.includes("INSERT INTO dbo.CrmApplication")) {
              Object.assign(insertedInputs, inputs);
              return { recordset: [{ Id: 501 }] };
            }
            return { recordset: [] };
          },
        };
      },
    };

    const res = await createCrmApplicationRecord(pool, {
      CustomerId: 1,
      ProjectId: 5,
      IsParkingOnly: true,
    }, 42);

    expect(res.id).toBe(501);
    expect(insertedInputs.ispark).toBe(1);
    expect(insertedInputs.uid).toBeNull();
    expect(insertedInputs.pt).toBe("Parking");
  });

  it("creates a parking-only booking without a UnitId, converts holds, and creates payment milestones from GrandTotal", async () => {
    const insertedBookingInputs = {};
    const insertedMilestones = [];

    const makeReq = () => {
      const inputs = {};
      return {
        input(name, _type, val) { inputs[name] = val; return this; },
        async query(q) {
          if (q.includes("SELECT Id, BookingNo FROM dbo.CrmBooking WHERE ApplicationId")) return { recordset: [] };
          if (q.includes("SELECT Status, IsActive, IsParkingOnly")) {
            return { recordset: [{ Status: "Pending", IsActive: true, IsParkingOnly: true, ProjectId: 5, CompanyId: 2, PaymentPlanId: null, CustomerId: 1 }] };
          }
          if (q.includes("SELECT id, name, company_id FROM dbo.enterprise")) return { recordset: [{ id: 5, name: "Royal Garden", company_id: 2 }] };
          if (q.includes("JOIN dbo.ParkingSlot s")) {
            return { recordset: [{ SlotId: 33, SlotNo: "B1-12", BlockId: 9, BlockName: "A1" }] };
          }
          if (q.includes("SELECT a.Id, (SELECT TOP 1 x.BookingNo")) return { recordset: [{ Id: 501, BookingNo: null }] };
          if (q.includes("INSERT INTO dbo.CrmBooking")) {
            Object.assign(insertedBookingInputs, inputs);
            return { recordset: [{ Id: 801 }] };
          }
          if (q.includes("FROM dbo.CrmInventoryHold h")) {
            return { recordset: [{ Id: 11, ParkingSlotId: 33, RateOverride: null }] };
          }
          if (q.includes("FROM dbo.ParkingSlot WHERE Id = @sid")) {
            return { recordset: [{ Id: 33, SlotNo: "B1-12", ProjectId: 5, BlockId: 9, ParkingType: "Covered" }] };
          }
          if (q.includes("FROM dbo.ParkingMaster")) {
            return { recordset: [{ Id: 4, Charge: 520000, GstRate: 5 }] };
          }
          if (q.includes("STRING_AGG(pa.ParkingSlotNo")) {
            return { recordset: [{ Cnt: 1, Slots: "B1-12" }] };
          }
          if (q.includes("FROM dbo.CrmBookingPlot")) return { recordset: [] };
          if (q.includes("INSERT INTO dbo.CrmPaymentMilestone")) {
            insertedMilestones.push({ name: inputs.mname, amount: inputs.amt, pct: inputs.pct });
            return { recordset: [{ Id: insertedMilestones.length }] };
          }
          return { recordset: [] };
        },
      };
    };

    const tx = {
      begin: jest.fn().mockResolvedValue(undefined),
      commit: jest.fn().mockResolvedValue(undefined),
      rollback: jest.fn().mockResolvedValue(undefined),
      request: makeReq,
    };
    const pool = { transaction: () => tx, request: makeReq };

    const created = await createCrmBookingRecord(pool, {
      ApplicationId: 501,
      IsParkingOnly: true,
      ProjectId: 5,
      BookingAmount: 50000,
    }, 42);

    expect(created.id).toBe(801);
    expect(insertedBookingInputs.uid).toBeNull();
    expect(insertedBookingInputs.ispark).toBe(1);
    expect(insertedBookingInputs.unit).toBe("Parking · B1-12");
    expect(applyAddParking).toHaveBeenCalledTimes(1);
    expect(rollupBookingTotals).toHaveBeenCalledWith(pool, 801);
    expect(insertedMilestones).toEqual([
      expect.objectContaining({ name: "Booking", amount: 50000 }),
      expect.objectContaining({ name: "Parking Balance", amount: 496000 }),
    ]);
  });

  it("reads the application's channel partner, so a partner's booking still gets its broker", async () => {
    const queries = [];
    const req = () => ({ input() { return this; }, async query(q) { queries.push(q); return { recordset: [] }; } });
    await expect(createCrmBookingRecord({ request: req }, { ApplicationId: 1, UnitIds: [2] }, 42)).rejects.toThrow(/Application not found/);
    expect(queries.find((q) => /SELECT Status, IsActive, IsParkingOnly/.test(q))).toContain("ChannelPartnerId");
  });

  it("allows submitForApproval on IsParkingOnly booking with TotalValue=0 and GrandTotal>0", async () => {
    const tx = {
      begin: jest.fn().mockResolvedValue(undefined),
      commit: jest.fn().mockResolvedValue(undefined),
      rollback: jest.fn().mockResolvedValue(undefined),
      request: () => ({
        input() { return this; },
        async query(q) {
          if (q.includes("WITH (UPDLOCK, HOLDLOCK) WHERE Id = @bid")) return { recordset: [{ WorkflowStage: "Review", Status: "Pending", IsActive: true }] };
          if (q.includes("CrmApplicationVerificationChecklist")) return { recordset: [{ N: 0 }] };
          return { recordset: [] };
        },
      }),
    };
    const pool = {
      transaction: () => tx,
      request: () => ({
        input() { return this; },
        async query(q) {
          if (q.includes("SELECT Id, BookingNo, Status, IsActive, WorkflowStage")) {
            return { recordset: [{ Id: 801, BookingNo: "BKG-2026-00001", Status: "Pending", IsActive: true, WorkflowStage: "Review", ApplicationId: 501 }] };
          }
          if (q.includes("SELECT b.Status, b.TotalValue")) {
            return { recordset: [{ Status: "Pending", TotalValue: 0, GrandTotal: 546000, ParkingTotal: 546000, IsParkingOnly: 1 }] };
          }
          return { recordset: [] };
        },
      }),
    };

    const res = await submitForApproval(pool, 801, "staff@example.com", "staff", 42);
    expect(res.ok).toBe(true);
    expect(res.stage).toBe(STAGE_MARKETING);
  });
});
