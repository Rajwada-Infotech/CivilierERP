import { describe, expect, it } from "vitest";
import { deleteBlockerReason, normalizePlans, simulateSchedule, type RawPlanRecord } from "./config";

describe("CRM PaymentPlans helpers", () => {
  it("normalizes plan usage counts, multi-company tags, and delete blockers", () => {
    const projects = [
      { id: 10, name: "Skyline", company_id: 1, company_ids: "1,2" },
    ];
    const raw: RawPlanRecord[] = [
      {
        Id: 11,
        PlanName: "CLP",
        BookingAmount: 100000,
        IsActive: 1,
        ItemCount: 3,
        TotalPercent: 100,
        MilestonesJson: JSON.stringify([
          { name: "Booking", pct: 0 },
          { name: "Plinth", pct: 40 },
          { name: "Possession", pct: 60 },
        ]),
        ProjectsJson: JSON.stringify([{ ProjectId: 10, ProjectName: "Skyline" }]),
        ProjectIds: "10",
        BlockCount: 2,
        UnitCount: 5,
        ActiveBookingCount: 3,
        TotalBookingCount: 4,
        OpenApplicationCount: 1,
      },
      {
        Id: 12,
        PlanName: "Draft Plan",
        BookingAmount: 50000,
        IsActive: 0,
        ItemCount: 2,
        TotalPercent: 80,
      },
    ];

    const rows = normalizePlans(raw, projects);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      isBalanced: true,
      isTagged: true,
      companyIds: ["1", "2"],
      blockCount: 2,
      unitCount: 5,
      activeBookingCount: 3,
    });
    expect(deleteBlockerReason(rows[0])).toBe("3 active bookings");
    expect(rows[1].isBalanced).toBe(false);
    expect(rows[1].isTagged).toBe(false);
    expect(deleteBlockerReason(rows[1])).toBeNull();
  });

  it("simulates buyer payment schedule accurately after fixed booking deduction", () => {
    const schedule = simulateSchedule(1_000_000, 100_000, [
      { name: "Booking", pct: 0 },
      { name: "Plinth", pct: 40 },
      { name: "Possession", pct: 60 },
    ]);
    expect(schedule).toEqual([
      { index: 1, name: "Booking", pct: 0, amount: 100_000, cumulative: 100_000 },
      { index: 2, name: "Plinth", pct: 40, amount: 360_000, cumulative: 460_000 },
      { index: 3, name: "Possession", pct: 60, amount: 540_000, cumulative: 1_000_000 },
    ]);
  });
});
