import { describe, expect, it } from "vitest";
import {
  buildParkingRateFormState,
  gstAmount,
  normalizeParkingRates,
  projectBelongsToCompany,
  totalWithGst,
} from "./config";

describe("parkingMaster config", () => {
  it("computes gstAmount and totalWithGst accurately", () => {
    expect(gstAmount(250000, 18)).toBe(45000);
    expect(totalWithGst(250000, 18)).toBe(295000);
    expect(totalWithGst(100000, 0)).toBe(100000);
  });

  it("checks projectBelongsToCompany for primary and multi-company projects", () => {
    const p1 = { id: 10, name: "Skyline", company_id: 2, company_ids: "2,5" };
    expect(projectBelongsToCompany(p1, "all")).toBe(true);
    expect(projectBelongsToCompany(p1, "2")).toBe(true);
    expect(projectBelongsToCompany(p1, "5")).toBe(true);
    expect(projectBelongsToCompany(p1, "9")).toBe(false);
  });

  it("normalizes raw parking rates with scope labels, GST totals, and counts", () => {
    const companies = [{ id: 1, name: "Civilier Homes" }];
    const projects = [{ id: 10, name: "Skyline", company_id: 1 }];
    const rows = normalizeParkingRates(
      [
        {
          Id: 1,
          ProjectId: 10,
          BlockId: null,
          ParkingType: "Open",
          Charge: 200000,
          GstRate: 18,
          IsActive: 1,
          IsBlockOverride: 0,
          ActiveSlotCount: 12,
          ActiveAllotmentCount: 3,
          TotalAllotmentCount: 4,
          InUse: 1,
        },
        {
          Id: 2,
          ProjectId: 10,
          BlockId: 7,
          BlockName: "Tower A",
          ParkingType: "Covered",
          Charge: 350000,
          GstRate: 12,
          IsActive: 0,
          IsBlockOverride: 1,
          ActiveSlotCount: 8,
          ActiveAllotmentCount: 0,
          TotalAllotmentCount: 0,
          InUse: 0,
        },
      ],
      projects,
      companies,
    );

    expect(rows[0]).toMatchObject({
      id: 1,
      companyId: "1",
      companyName: "Civilier Homes",
      projectName: "Skyline",
      scopeLabel: "Project-Wide",
      isBlockOverride: false,
      totalWithGst: 236000,
      activeSlotCount: 12,
      activeAllotmentCount: 3,
      inUse: true,
      isActive: true,
    });

    expect(rows[1]).toMatchObject({
      id: 2,
      scopeLabel: "Block: Tower A",
      isBlockOverride: true,
      totalWithGst: 392000,
      inUse: false,
      isActive: false,
    });

    const form = buildParkingRateFormState(rows[1]);
    expect(form).toEqual({
      companyId: "1",
      projectId: "10",
      blockId: "7",
      parkingType: "Covered",
      charge: "350000",
      gstRate: "12",
      isActive: false,
    });
  });
});
