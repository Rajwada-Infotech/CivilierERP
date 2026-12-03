import { describe, expect, it } from "vitest";
import {
  buildParkingSlotFormState,
  computeSlotStatus,
  generateSlotSequence,
  normalizeParkingSlots,
  slotLockReason,
} from "./config";

describe("parkingSlotMaster config", () => {
  it("computes slot inventory status precedence accurately", () => {
    expect(computeSlotStatus({ isActive: false, lockAllotmentId: 1, lockBookingNo: "BK-1", lockHoldId: 2 })).toBe("Blocked");
    expect(computeSlotStatus({ isActive: true, lockAllotmentId: 1, lockBookingNo: "BK-1", lockHoldId: 2 })).toBe("Booked");
    expect(computeSlotStatus({ isActive: true, lockAllotmentId: 1, lockBookingNo: null, lockHoldId: null })).toBe("Allotted");
    expect(computeSlotStatus({ isActive: true, lockAllotmentId: null, lockBookingNo: null, lockHoldId: 3 })).toBe("On Hold");
    expect(computeSlotStatus({ isActive: true, lockAllotmentId: null, lockBookingNo: null, lockHoldId: null })).toBe("Available");
  });

  it("derives lock reason and normalizes rows with applicable rates", () => {
    expect(slotLockReason({ lockAllotmentId: 1, lockBookingNo: "BK-10", lockHoldId: null })).toBe("Booked (BK-10)");
    expect(slotLockReason({ lockAllotmentId: null, lockBookingNo: null, lockHoldId: 4 })).toBe("Currently on hold");
    expect(slotLockReason({ lockAllotmentId: null, lockBookingNo: null, lockHoldId: null })).toBeNull();

    const rows = normalizeParkingSlots(
      [
        {
          Id: 11,
          ProjectId: 10,
          BlockId: 2,
          BlockName: "Tower A",
          SlotNo: "P-101",
          ParkingType: "Covered",
          IsActive: 1,
          ApplicableRateId: 5,
          ApplicableCharge: 250000,
          ApplicableGstRate: 18,
          IsBlockRateOverride: 1,
        },
      ],
      [{ id: 10, name: "Skyline", company_id: 1 }],
      [{ id: 1, name: "Civilier Homes" }],
    );

    expect(rows[0]).toMatchObject({
      id: 11,
      companyName: "Civilier Homes",
      projectName: "Skyline",
      blockName: "Tower A",
      slotNo: "P-101",
      status: "Available",
      applicableTotal: 295000,
      isBlockRateOverride: true,
      isLocked: false,
    });

    expect(buildParkingSlotFormState(rows[0])).toEqual({
      companyId: "1",
      projectId: "10",
      blockId: "2",
      slotNo: "P-101",
      parkingType: "Covered",
      isActive: true,
    });
  });

  it("generates zero-padded slot sequences for bulk creation", () => {
    expect(generateSlotSequence("B1-", 1, 3, 3, "A")).toEqual(["B1-001A", "B1-002A", "B1-003A"]);
    expect(generateSlotSequence("P-", 101, 2, 0)).toEqual(["P-101", "P-102"]);
  });
});
