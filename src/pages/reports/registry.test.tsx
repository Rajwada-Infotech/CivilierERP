import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import Reports from "@/pages/Reports";
import { ALL_REPORTS, MODULE_SECTIONS, REPORT_MAP, sectionsFor } from "./registry";

const may = vi.hoisted(() => ({ pages: [] as string[] }));
vi.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({ currentUser: { role: "marketing_head", pagePermissions: [] }, canAccessPage: (p: string) => may.pages.includes(p), canDoAction: () => true }),
}));
vi.mock("@/lib/fetchWithAuth", () => ({ fetchWithAuth: async () => new Response("[]") }));
vi.mock("@/components/Breadcrumbs", () => ({ Breadcrumbs: () => null }));
vi.mock("@/api/grnApi", () => ({ getProjects: async () => [] }));
vi.mock("@/pages/reports/defs/salesCrm", async (orig) => ({ ...(await orig<object>()), useSalesReports: () => ({ data: undefined }) }));
afterEach(cleanup);

const open = (...pages: string[]) => sectionsFor((p) => pages.includes(p), []);

describe("Reports shows each report by the right to its own page", () => {
  it("every report names the page it needs", () => {
    expect(ALL_REPORTS.filter((r) => r.pageKeys.length === 0).map((r) => r.id)).toEqual([]);
  });

  it("shows nothing for the Reports right alone", () => {
    expect(open("reports")).toEqual([]);
  });

  it("shows only the reports whose page the person can view", () => {
    expect(open("reports", "crm-bookings").map((s) => [s.id, s.reportIds])).toEqual([
      ["crm", ["crm-booking-register", "crm-booking-status-summary", "crm-inventory-status"]],
    ]);
    expect(open("trial-balance").map((s) => [s.id, s.reportIds])).toEqual([["finance", ["ledger-report"]]]);
  });

  it("shows every report to someone with full access", () => {
    const all = sectionsFor(() => true, ["sa-x"]);
    expect(all.map((s) => s.id)).toEqual(MODULE_SECTIONS.map((s) => s.id));
    expect(new Set(all.flatMap((s) => s.reportIds)).size).toBe(ALL_REPORTS.length + 1);
  });

  it("takes the sales reports from the server's list", () => {
    expect(sectionsFor(() => false, ["sa-leads"]).map((s) => s.reportIds)).toEqual([["sa-leads"]]);
    expect(REPORT_MAP.has("sa-leads")).toBe(false);
  });

  it("the page lists those sections and counts only those reports, whatever the role is called", () => {
    may.pages = ["reports", "crm-bookings", "trial-balance"];
    render(<MemoryRouter><Reports /></MemoryRouter>);
    const rows = screen.getAllByRole("button", { expanded: false }).map((b) => b.textContent);
    expect(rows).toHaveLength(2);
    // The card shows its count before the name, so each is checked on its own.
    expect(rows[0]).toContain("Finance");
    expect(rows[0]).toMatch(/(^|\D)1\s*reports/);
    expect(rows[1]).toContain("CRM");
    expect(rows[1]).toMatch(/(^|\D)3\s*reports/);
  });
});
