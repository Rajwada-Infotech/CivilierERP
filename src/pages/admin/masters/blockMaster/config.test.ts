import { describe, expect, it } from "vitest";
import {
  computeIndicativeBaseValue,
  deleteLockReason,
  normalizeBlocks,
  reraAreaWarnings,
  type BlockRow,
  type SpecRow,
} from "./config";

describe("BlockMaster helpers", () => {
  it("normalizes blocks resolving multi-company project names and spec readiness", () => {
    const companies = [
      { id: 1, name: "Alpha Infra" },
      { id: 2, name: "Beta Estates" },
    ];
    const projects = [
      { id: 10, name: "Skyline", company_id: 1, company_ids: "1,2" },
    ];
    const rows = normalizeBlocks(
      [
        {
          Id: 5,
          ProjectId: 10,
          ProjectName: "Skyline",
          BlockName: "Tower A",
          IsActive: 1,
          PaymentPlanIds: "11,12",
          PaymentPlanNames: "CLP, Down Payment",
          InheritedPlanNames: "CLP, Flexi Plan",
          ProjectTypeName: "High-Rise",
          TypeName: "Residential",
          HasOwnType: 1,
          UnitCount: 24,
          BookedUnits: 10,
          HeldUnits: 2,
          AvailableUnits: 12,
          ParkingSlotCount: 12,
          AllottedParkingCount: 7,
          FloorCount: 6,
          SpecCount: 1,
          SpecUnitTypeCount: 3,
          LockBookingNo: "BK-101",
        },
      ],
      projects,
      companies,
    );

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 5,
      companyId: "1",
      companyName: "Alpha Infra, Beta Estates",
      paymentPlanIds: ["11", "12"],
      inheritedPlanNames: "CLP, Flexi Plan",
      projectTypeName: "High-Rise",
      hasOwnType: true,
      unitCount: 24,
      bookedUnits: 10,
      heldUnits: 2,
      availableUnits: 12,
      parkingSlotCount: 12,
      allottedParkingCount: 7,
      floorCount: 6,
      specCount: 1,
      specUnitTypeCount: 3,
      specsPending: true,
      isLocked: true,
      lockBookingNo: "BK-101",
    });
  });

  it("computes delete lock priority accurately", () => {
    const base: BlockRow = {
      id: 1,
      companyId: "1",
      companyName: "Co",
      projectId: "10",
      projectName: "Proj",
      blockName: "A",
      projectTypeId: "",
      typeName: "",
      projectTypeName: "",
      hasOwnType: false,
      paymentPlanIds: [],
      paymentPlanNames: "",
      inheritedPlanNames: "",
      isActive: true,
      lockBookingNo: null,
      lockHoldId: null,
      isLocked: false,
      unitCount: 0,
      bookedUnits: 0,
      heldUnits: 0,
      availableUnits: 0,
      parkingSlotCount: 0,
      allottedParkingCount: 0,
      floorCount: 0,
      specCount: 0,
      specUnitTypeCount: 0,
      specsPending: false,
      createdAt: null,
      updatedAt: null,
    };

    expect(deleteLockReason(base)).toBeNull();
    expect(deleteLockReason({ ...base, parkingSlotCount: 3 })).toContain("3 active parking slots");
    expect(deleteLockReason({ ...base, unitCount: 1, parkingSlotCount: 3 })).toContain("1 active unit");
    expect(deleteLockReason({ ...base, lockHoldId: 9, unitCount: 1 })).toContain("on hold");
    expect(deleteLockReason({ ...base, lockBookingNo: "BK-55", lockHoldId: 9 })).toContain("BK-55");
  });

  it("flags RERA area inconsistencies and computes indicative base value", () => {
    const bad: SpecRow = {
      unitType: "2 BHK",
      carpetArea: "1200",
      builtUpArea: "1100",
      superBuiltUpArea: "1000",
      openTerrace: "",
      baseRate: "4500",
    };
    expect(reraAreaWarnings(bad)).toEqual([
      "Carpet exceeds Built-Up area",
      "Built-Up exceeds Super Built-Up area",
    ]);
    expect(computeIndicativeBaseValue(bad)).toBe(4_500_000);

    const good: SpecRow = {
      unitType: "3 BHK",
      carpetArea: "1050",
      builtUpArea: "1250",
      superBuiltUpArea: "1500",
      openTerrace: "80",
      baseRate: "6000",
    };
    expect(reraAreaWarnings(good)).toEqual([]);
    expect(computeIndicativeBaseValue(good)).toBe(9_000_000);
  });
});
