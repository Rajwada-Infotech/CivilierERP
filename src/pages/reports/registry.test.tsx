import { readFileSync } from "node:fs";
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

// The three places a report is written: here, the server's list, and the rights an admin ticks.
const serverList = [...readFileSync("backend/middleware/reportRights.js", "utf8").matchAll(/^ {2}"([a-z0-9-]+)": \{ path:/gm)].map((m) => m[1]);
const rights = readFileSync("backend/migrations/801-820/810-reports-rights.sql", "utf8").split("-- The pages that open")[0].matchAll(/\(N'report-([a-z0-9-]+)', N'((?:[^']|'')+)', N'([^']+)'/g);
const salesKeys = [...readFileSync("backend/routes/saReports.js", "utf8").matchAll(/^ {4}key: "([a-z-]+)", label:/gm)].map((m) => `sa-${m[1]}`);

describe("Reports shows each report by its own right", () => {
  it("every report has its right, its name and section there, and its line on the server", () => {
    const given = [...rights].map(([, id, label, section]) => [id, label.replace(/''/g, "'"), section]);
    const sections = (id: string) => MODULE_SECTIONS.filter((s) => s.reportIds.includes(id)).map((s) => s.label);
    const own = given.filter(([id]) => !salesKeys.includes(id));
    expect(own.map(([id, label]) => [id, label]).sort()).toEqual(ALL_REPORTS.map((r) => [r.id, r.label]).sort());
    for (const [id, , section] of own) expect(sections(id), id).toContain(section); // two of them show in two sections
    expect(given.map(([id]) => id).filter((id) => id.startsWith("sa-")).sort()).toEqual([...salesKeys].sort());
    const opensOwnPage = ALL_REPORTS.filter((r) => r.route).map((r) => r.id);
    expect([...serverList, ...opensOwnPage].sort()).toEqual(given.map(([id]) => id).sort());
  });

  it("shows nothing for the Reports right alone, nor for the page a report comes from", () => {
    expect(open("reports", "crm-bookings", "trial-balance")).toEqual([]);
  });

  it("shows only the reports given", () => {
    expect(open("reports", "report-crm-booking-register", "report-ledger-report").map((s) => [s.id, s.reportIds])).toEqual([
      ["finance", ["ledger-report"]], ["crm", ["crm-booking-register"]],
    ]);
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
    may.pages = ["reports", "report-crm-booking-register", "report-crm-noc-report", "report-ledger-report"];
    render(<MemoryRouter><Reports /></MemoryRouter>);
    const rows = screen.getAllByRole("button", { expanded: false }).map((b) => b.textContent);
    expect(rows).toHaveLength(2);
    // The card shows its count before the name, so each is checked on its own.
    expect(rows[0]).toContain("Finance");
    expect(rows[0]).toMatch(/(^|\D)1\s*reports/);
    expect(rows[1]).toContain("CRM");
    expect(rows[1]).toMatch(/(^|\D)2\s*reports/);
  });

  it("says so when no report has been given", () => {
    may.pages = ["reports"];
    render(<MemoryRouter><Reports /></MemoryRouter>);
    expect(screen.getByText(/No reports have been given to you yet/)).toBeTruthy();
  });
});
