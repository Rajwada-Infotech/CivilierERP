import { describe, expect, it } from "vitest";
import { normalizeMilestones } from "./config";

describe("CrmMilestoneMaster helpers", () => {
  it("normalizes milestone sort order, active flag, and plan usage count", () => {
    const rows = normalizeMilestones([
      { Id: 1, Name: "Plinth", SortOrder: 10, IsActive: 1, PlanCount: 3 },
      { Id: 2, Name: "Unused Stage", SortOrder: 90, IsActive: 0, PlanCount: 0 },
    ]);

    expect(rows).toEqual([
      {
        id: 1,
        name: "Plinth",
        sortOrder: 10,
        isActive: true,
        planCount: 3,
        inUse: true,
        createdAt: null,
        updatedAt: null,
      },
      {
        id: 2,
        name: "Unused Stage",
        sortOrder: 90,
        isActive: false,
        planCount: 0,
        inUse: false,
        createdAt: null,
        updatedAt: null,
      },
    ]);
  });
});
