import { describe, expect, it } from "vitest";
import { formatTermValue, normalizeTerms } from "./config";

describe("PaymentPlanMaster helpers", () => {
  it("normalizes payment terms and formats percent vs fixed values", () => {
    const rows = normalizeTerms([
      { TermID: 1, TermName: "Booking 10%", ValueType: "percent", TermValue: 10, CreditDays: 0, IsActive: 1 },
      { TermID: 2, TermName: "Flat Token", ValueType: "fixed", TermValue: 50000, CreditDays: 15, IsActive: 0 },
    ]);

    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: 1, valueType: "percent", termValue: 10, creditDays: 0, isActive: true });
    expect(formatTermValue(rows[0])).toBe("10%");
    expect(rows[1]).toMatchObject({ id: 2, valueType: "fixed", termValue: 50000, creditDays: 15, isActive: false });
    expect(formatTermValue(rows[1])).toBe("₹50,000");
  });
});
