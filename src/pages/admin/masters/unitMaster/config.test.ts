import { describe, expect, it } from "vitest";
import { floorLabelOf, normalizeUnits, unitLockReason, type RawUnitRecord } from "./config";

describe("UnitMaster helpers", () => {
  it("normalizes units with spec inheritance, custom rate detection, and status precedence", () => {
    const companies = [
      { id: 1, name: "Alpha Infra" },
      { id: 2, name: "Beta Estates" },
    ];
    const projects = [{ id: 10, name: "Skyline", company_id: 1, company_ids: "1,2" }];
    const raw: RawUnitRecord[] = [
      {
        Id: 101,
        ProjectId: 10,
        ProjectName: "Skyline",
        BlockId: 5,
        BlockName: "Tower A",
        UnitName: "A-101",
        FloorNo: 1,
        UnitType: "2 BHK",
        UnitKind: "FLAT",
        UnitKindName: "Flat",
        CarpetAreaSqFt: 900,
        BuiltUpAreaSqFt: 1100,
        SuperBuiltUpAreaSqFt: 1300,
        RatePerSqFt: 6200,
        SpecCarpetAreaSqFt: 900,
        SpecBuiltUpAreaSqFt: 1100,
        SpecSuperBuiltUpAreaSqFt: 1300,
        SpecBaseRatePerSqFt: 6000,
        IsActive: 1,
        LockApplicationNo: "APP-009",
        InheritedPlanNames: "CLP, Flexi",
        InheritedPlanSource: "block",
        RoomCount: 4,
      },
      {
        Id: 102,
        ProjectId: 10,
        BlockId: 5,
        BlockName: "Tower A",
        UnitName: "A-002",
        FloorNo: 0,
        UnitType: "3 BHK",
        SpecSuperBuiltUpAreaSqFt: 1500,
        SpecBaseRatePerSqFt: 6000,
        IsActive: 1,
      },
      {
        Id: 103,
        ProjectId: 10,
        BlockId: 5,
        BlockName: "Tower A",
        UnitName: "A-003",
        FloorNo: -1,
        IsActive: 0,
        LockBookingNo: "BK-12",
      },
    ];

    const rows = normalizeUnits(raw, projects, companies);
    expect(rows).toHaveLength(3);

    expect(rows[0]).toMatchObject({
      companyName: "Alpha Infra, Beta Estates",
      floorLabel: "F1",
      saleableArea: 1300,
      ratePerSqFt: 6200,
      basePrice: 8_060_000,
      rateIsCustom: true,
      areaIsCustom: false,
      status: "Applied",
      isLocked: true,
      inheritedPlanNames: "CLP, Flexi",
      roomCount: 4,
    });
    expect(unitLockReason(rows[0])).toBe("Applied (APP-009)");

    expect(rows[1]).toMatchObject({
      floorLabel: "G",
      saleableArea: 1500,
      ratePerSqFt: 6000,
      basePrice: 9_000_000,
      rateIsCustom: false,
      status: "Available",
      isLocked: false,
    });
    expect(unitLockReason(rows[1])).toBeNull();

    // Inactive beats booking lock for status badge, though lockBookingNo remains visible
    expect(rows[2].floorLabel).toBe("B1");
    expect(rows[2].status).toBe("Blocked");
    expect(floorLabelOf(null)).toBe("—");
  });
});
