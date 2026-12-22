jest.mock("../db", () => ({ sql: {}, getPool: () => null }));
const { isWorkReason } = require("../services/attendanceMovement");

test("a work reason with a note in any form counts as work", () => {
  for (const r of ["Site visit", "Site visit · Magnus", "Site visit magnus", "site  visit - magnus"]) expect(isWorkReason(r)).toBe(true);
  for (const r of ["Site visitor", "Lunch / tea outside", "", null]) expect(isWorkReason(r)).toBe(false);
});
