import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

type Perm = { page: string; actions: string[] };
const h = vi.hoisted(() => ({
  saveRole: vi.fn(async (_id: number, _p: Perm[]) => ({})), saveUser: vi.fn(async (_id: number, _p: Perm[]) => ({})),
  role: [] as Perm[], roles: {} as Record<number, Perm[]>, own: [] as Perm[], defs: [] as unknown[], fail: false,
}));
vi.mock("@/lib/fetchWithAuth", () => ({ fetchWithAuth: async () => ({ ok: true, json: async () => ({ data: h.defs }) }) }));
vi.mock("@/api/userApi", () => ({
  getUsersForRights: async () => [{ id: 5, name: "Asha", role: "desk" }], getUserPermissions: async () => h.own, saveUserPermissions: h.saveUser,
  getUserEffectivePermissions: async () => ({ roleRightsJson: h.role, rightsJson: [...h.own, ...h.role.filter((r) => !h.own.some((o) => o.page === r.page))] }),
}));
vi.mock("@/api/roleApi", () => ({ getRolesList: async () => [{ RId: 7, RName: "Desk" }, { RId: 9, RName: "Lead" }, { RId: 1, RName: "super_admin" }], getRolePermissions: async (id: number) => { if (h.fail) throw new Error("no"); return h.roles[id] ?? h.role; }, saveRolePermissions: h.saveRole }));
vi.mock("@/hooks/usePageRights", () => ({ usePageRights: () => ({ canEdit: true }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ currentUser: { role: "super_admin" } }) }));
vi.mock("@/lib/socket", () => ({ getSocket: () => null }));
vi.mock("@/components/Breadcrumbs", () => ({ Breadcrumbs: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { BrowserRouter, Link, Route, Routes } from "react-router-dom";
import MenuRights from "../MenuRights";
import { ROLE_PRESETS } from "./config";

const page = (key: string, label: string) => ({ key, label, group: "Finance", module: "Finance", actions: ["view", "create"] });
const report = (key: string, label: string, group: string) => ({ key, label, group, module: "Reports", actions: ["view", "export"] });
const defs = [page("reports", "Reports"), page("new-payment", "Payments"), report("report-pdc", "PDC Report", "Finance"), report("report-noc", "NOC Report", "CRM")];

const openRole = async (reports: boolean, role = "Desk") => {
  render(<BrowserRouter><Link to="/elsewhere">Another page</Link><Routes><Route path="/elsewhere" element="Somewhere else" /><Route path="*" element={<MenuRights reports={reports} />} /></Routes></BrowserRouter>);
  fireEvent.click(await screen.findByText("Role-wise"));
  fireEvent.click(await screen.findByText("Choose a role…"));
  fireEvent.click(await screen.findByText(role));
};
const openPerson = async (reports: boolean) => {
  render(<BrowserRouter><Link to="/elsewhere">Another page</Link><Routes><Route path="/elsewhere" element="Somewhere else" /><Route path="*" element={<MenuRights reports={reports} />} /></Routes></BrowserRouter>);
  fireEvent.click(await screen.findByText(/Choose a (user|person)…/));
  fireEvent.click(await screen.findByText("Asha"));
};
const section = (name: string) => within(screen.getByRole("region", { name }));
const head = (name: string) => section(name).getByRole("button", { name: new RegExp(`^${name}`) });
const expandAll = async () => fireEvent.click(await screen.findByText("Expand all"));
const give = (level: string, what: string) => fireEvent.click(screen.getByLabelText(`${level} — ${what}`));
const has = (level: string, what: string) => screen.getByLabelText(`${level} — ${what}`).getAttribute("aria-pressed") === "true";
const pageSwitch = () => screen.getByText("Reports page").closest("[role=switch]")!;
const save = () => fireEvent.click(screen.getByRole("button", { name: /Save permissions/ }));

describe("Reports Rights", () => {
  beforeEach(() => { cleanup(); window.history.replaceState(null, "", "/"); h.saveRole.mockClear(); h.saveUser.mockClear(); h.defs = defs; h.fail = false; h.own = []; h.role = [{ page: "reports", actions: ["view"] }, { page: "new-payment", actions: ["view"] }]; });

  it("starts closed, and a closed section says what is given in it", async () => {
    h.role = [{ page: "reports", actions: ["view"] }, { page: "report-pdc", actions: ["view", "export"] }, { page: "report-noc", actions: ["view"] }];
    h.own = [{ page: "report-noc", actions: [] }, { page: "report-tds", actions: ["view"] }];
    h.defs = [...defs, report("report-tds", "TDS Report", "Finance"), report("report-land", "Land Register", "Legal")];
    await openPerson(true);
    await screen.findByRole("region", { name: "Finance" });
    for (const name of ["Finance", "CRM", "Legal"]) expect(head(name).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("PDC Report")).toBeNull();
    expect(screen.getByRole("region", { name: "Finance" }).textContent).toContain("2 of 2");
    expect(section("Finance").getByText("1 custom")).toBeTruthy();
    expect(section("Finance").getByTitle("PDC Report: View and Export")).toBeTruthy();
    expect(section("Finance").getByTitle("TDS Report: View")).toBeTruthy();
    expect(section("CRM").getByText("None given")).toBeTruthy();
    expect(section("CRM").getByText("1 revoked")).toBeTruthy();
    expect(section("CRM").getByTitle("NOC Report: Revoked")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Given/ }));
    expect(screen.getAllByRole("region").map((x) => x.getAttribute("aria-label"))).toEqual(["Finance"]);
    fireEvent.click(head("Finance"));
    expect(screen.getByText("PDC Report")).toBeTruthy();
  });

  it("a module's choice is for all its reports, and the closed module shows it is unsaved", async () => {
    h.defs = [...defs, report("report-tds", "TDS Report", "Finance")];
    await openRole(true);
    await screen.findByRole("region", { name: "Finance" });
    fireEvent.click(head("Finance"));
    give("View and Export", "every report in Finance");
    fireEvent.click(head("Finance"));
    expect(section("Finance").getByText("Unsaved")).toBeTruthy();
    expect(section("CRM").queryByText("Unsaved")).toBeNull();
    fireEvent.click(head("Finance"));
    give("View", "TDS Report");
    expect(["Not given", "View", "View and Export"].some((l) => has(l, "every report in Finance"))).toBe(false);
    save();
    await waitFor(() => expect(section("Finance").queryAllByText("Unsaved")).toEqual([]));
    expect(h.saveRole.mock.calls[0][1]).toEqual([...h.role, { page: "report-pdc", actions: ["view", "export"] }, { page: "report-tds", actions: ["view"] }]);
    give("Not given", "every report in Finance");
    expect(section("Finance").getByText("None given")).toBeTruthy();
  });

  it("All gives everything in a closed module, then takes it all away", async () => {
    h.defs = [...defs, report("report-tds", "TDS Report", "Finance")];
    h.role = [{ page: "report-pdc", actions: ["view"] }];
    await openRole(true);
    const all = () => screen.getByRole("checkbox", { name: "All — every report in Finance" });
    await screen.findByRole("region", { name: "Finance" });
    expect(all().getAttribute("aria-checked")).toBe("mixed");
    fireEvent.click(all());
    expect(all().getAttribute("aria-checked")).toBe("true");
    for (const name of ["PDC", "TDS"]) expect(screen.getByTitle(`${name} Report: View and Export`)).toBeTruthy();
    expect(screen.getByTitle("NOC Report: Not given")).toBeTruthy();
    fireEvent.click(all());
    expect(section("Finance").getByText("None given")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "All — every report in sight" }));
    expect(screen.getByTitle("NOC Report: View and Export")).toBeTruthy();
  });

  it("Export lights View too, for one report and for a module", async () => {
    h.defs = [...defs, report("report-tds", "TDS Report", "Finance")];
    await openRole(true);
    await expandAll();
    const lit = (what: string) => ["Not given", "View", "View and Export"].filter((l) => screen.getByLabelText(`${l} — ${what}`).classList.contains("lit"));
    expect(lit("PDC Report")).toEqual([]);
    give("View", "PDC Report");
    expect(lit("PDC Report")).toEqual(["View"]);
    expect(lit("every report in Finance")).toEqual([]);
    give("View and Export", "TDS Report");
    expect(lit("TDS Report")).toEqual(["View", "View and Export"]);
    // All of them can be seen, not all exported.
    expect(lit("every report in Finance")).toEqual(["View"]);
    give("View and Export", "every report in Finance");
    expect(lit("every report in Finance")).toEqual(["View", "View and Export"]);
  });

  it("a leaf goes from not given to View, to Export, and back", async () => {
    await openRole(true);
    for (const now of ["Not given", "View", "View and Export"]) fireEvent.click(await screen.findByTitle(`PDC Report: ${now}`));
    expect(screen.getByTitle("PDC Report: Not given")).toBeTruthy();
    expect(screen.getByText("Everything is saved")).toBeTruthy();
  });

  it("undo, redo and discard", async () => {
    h.role = [{ page: "reports", actions: ["view"] }, { page: "report-pdc", actions: ["view"] }];
    await openRole(true);
    await expandAll();
    give("Not given", "PDC Report");
    give("View", "NOC Report");
    expect(screen.getByText("2 unsaved")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    expect(has("Not given", "NOC Report")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText("Everything is saved")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Redo" }));
    expect(has("Not given", "PDC Report")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(has("View", "PDC Report")).toBe(true);
    expect(h.saveRole).not.toHaveBeenCalled();
  });

  it("the review lists each change, and puts one back", async () => {
    h.role = [{ page: "reports", actions: ["view"] }, { page: "report-pdc", actions: ["view"] }];
    await openRole(true);
    await expandAll();
    give("View and Export", "PDC Report");
    give("View", "NOC Report");
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    const review = within(screen.getByRole("region", { name: "Changes to save" }));
    expect(review.getAllByRole("listitem").map((x) => x.textContent)).toEqual(["PDC ReportFinanceViewView and ExportPut back", "NOC ReportCRMNot givenViewPut back"]);
    fireEvent.click(review.getByRole("button", { name: "Put back PDC Report" }));
    save();
    await waitFor(() => expect(h.saveRole).toHaveBeenCalled());
    expect(h.saveRole.mock.calls[0][1]).toContainEqual({ page: "report-pdc", actions: ["view"] });
    expect(h.saveRole.mock.calls[0][1]).toContainEqual({ page: "report-noc", actions: ["view"] });
  });

  it.each([["Make the same", false], ["Only add", true]])("copies another's reports, not their pages (%s)", async (button, keeps) => {
    h.roles = { 9: [{ page: "new-payment", actions: ["view", "create"] }, { page: "report-noc", actions: ["view", "export"] }] };
    h.role = [{ page: "reports", actions: ["view"] }, { page: "report-pdc", actions: ["view"] }];
    await openRole(true);
    fireEvent.click(await screen.findByRole("button", { name: "Copy from" }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "role:9" } });
    fireEvent.click(await screen.findByRole("button", { name: button as string }));
    expect(h.saveRole).not.toHaveBeenCalled();
    save();
    await waitFor(() => expect(h.saveRole).toHaveBeenCalledWith(7, [
      { page: "reports", actions: ["view"] }, { page: "report-pdc", actions: keeps ? ["view"] : [] }, { page: "report-noc", actions: ["view", "export"] },
    ]));
  });

  it("a search opens what it finds, and the module's choice is then for those only", async () => {
    h.defs = [...defs, report("report-tds", "TDS Report", "Finance"), report("report-tds2", "TDS Summary", "Finance")];
    await openRole(true);
    fireEvent.change(await screen.findByPlaceholderText("Search report…"), { target: { value: "tds" } });
    expect(screen.getByText("TDS Report")).toBeTruthy();
    expect(screen.queryByText("PDC Report")).toBeNull();
    give("View", "every report in Finance");
    save();
    await waitFor(() => expect(h.saveRole).toHaveBeenCalledWith(7, [...h.role, { page: "report-tds", actions: ["view"] }, { page: "report-tds2", actions: ["view"] }]));
  });

  it("lists the reports only, and saving keeps the role's pages", async () => {
    await openRole(true);
    await expandAll();
    give("View and Export", "NOC Report");
    expect(screen.queryByText("Payments")).toBeNull();
    save();
    await waitFor(() => expect(h.saveRole).toHaveBeenCalledWith(7, [...h.role, { page: "report-noc", actions: ["view", "export"] }]));
  });

  it.each([["super_admin", true], ["Desk", false]])("says that a full-access role has every report (%s)", async (role, full) => {
    h.role = [{ page: "report-pdc", actions: ["view"] }];
    await openRole(true, role);
    await screen.findByRole("region", { name: "Finance" });
    expect(!!screen.queryByText(/always has every report/)).toBe(full);
    expect(pageSwitch().getAttribute("aria-checked")).toBe(String(full));
    expect(section("CRM").getByText(full ? "1 of 1" : "None given")).toBeTruthy();
    expect(!!screen.queryByRole("button", { name: "Save permissions" })).toBe(!full);
    fireEvent.click(screen.getByTitle(/^NOC Report/));
    expect(!!screen.queryByText("2 unsaved")).toBe(!full); // the report, and the page it is on
  });

  it("a report the Reports page lists under two modules is under both, with one right", async () => {
    h.defs = [...defs, report("report-worker-attendance", "Worker Attendance", "Civil Work DPR")];
    await openRole(true);
    await screen.findByRole("region", { name: "Material" });
    fireEvent.click(section("Material").getByTitle("Worker Attendance: Not given"));
    expect(section("Civil Work DPR").getByTitle("Worker Attendance: View")).toBeTruthy();
    expect(screen.getByText("1 unsaved")).toBeTruthy();
    save();
    await waitFor(() => expect(h.saveRole).toHaveBeenCalledWith(7, [...h.role, { page: "report-worker-attendance", actions: ["view"] }]));
  });

  it("giving a report opens the Reports page with it, and taking it away again closes it", async () => {
    h.role = [];
    await openRole(true);
    await expandAll();
    const page = () => pageSwitch().getAttribute("aria-checked");
    expect(page()).toBe("false");
    give("View", "PDC Report");
    expect(page()).toBe("true");
    give("Not given", "PDC Report");
    expect(page()).toBe("false");
    give("View", "PDC Report");
    save();
    await waitFor(() => expect(h.saveRole).toHaveBeenCalled());
    expect(h.saveRole.mock.calls[0][1]).toContainEqual({ page: "report-pdc", actions: ["view"] });
    expect(h.saveRole.mock.calls[0][1]).toContainEqual({ page: "reports", actions: ["view"] });
  });

  it("saving puts only this screen's changes on what another screen saved meanwhile", async () => {
    await openRole(true);
    await expandAll();
    give("View", "PDC Report");
    h.role = [{ page: "new-payment", actions: ["view", "create"] }, { page: "report-noc", actions: ["view"] }]; // saved elsewhere, and the Reports page closed
    save();
    await waitFor(() => expect(h.saveRole).toHaveBeenCalled());
    expect(h.saveRole.mock.calls[0][1]).toEqual([...h.role, { page: "report-pdc", actions: ["view"] }, { page: "reports", actions: ["view"] }]);
    await waitFor(() => expect(has("View", "NOC Report")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    save();
    await waitFor(() => expect(h.saveRole).toHaveBeenCalledTimes(2));
    expect(h.saveRole.mock.calls[1][1][0]).toEqual({ page: "new-payment", actions: ["view", "create"] });
  });

  it("a person's own report brings the Reports page with it, even when the role has the page", async () => {
    await openPerson(true);
    await expandAll();
    give("View", "PDC Report");
    save();
    await waitFor(() => expect(h.saveUser).toHaveBeenCalledWith(5, [{ page: "report-pdc", actions: ["view"] }, { page: "reports", actions: ["view"] }]));
  });

  it.each([
    // the role gives, the person has of their own, set here to, and what the person keeps of their own
    ["taken away, it stays blocked", ["view"], null, "Not given", [{ page: "report-pdc", actions: [] }]],
    ["given more than the role", ["view"], null, "View and Export", [{ page: "report-pdc", actions: ["view", "export"] }, { page: "reports", actions: ["view"] }]],
    ["set back to the role, it follows the role again", ["view"], ["view", "export"], "View", []],
    ["a block lifted follows the role again", ["view"], [], "View", []],
    ["their own report taken back leaves nothing behind", null, ["view"], "Not given", []],
  ])("a person's report: %s", async (_, role, own, to, kept) => {
    h.role = [{ page: "reports", actions: ["view"] }, ...(role ? [{ page: "report-pdc", actions: role }] : [])];
    h.own = own ? [{ page: "report-pdc", actions: own }, ...(own.length ? [{ page: "reports", actions: ["view"] }] : [])] : [];
    await openPerson(true);
    await expandAll();
    give(to, "PDC Report");
    save();
    await waitFor(() => expect(h.saveUser).toHaveBeenCalledWith(5, kept));
  });

  it("back on the tab, shows what was saved elsewhere, but never over unsaved ticks", async () => {
    await openRole(true);
    await expandAll();
    h.role = [{ page: "reports", actions: ["view"] }, { page: "report-noc", actions: ["view"] }];
    fireEvent.focus(window);
    await waitFor(() => expect(has("View", "NOC Report")).toBe(true));
    give("View", "PDC Report");
    h.role = [];
    fireEvent.focus(window);
    await new Promise((r) => setTimeout(r, 30));
    expect(has("View", "PDC Report") && has("View", "NOC Report")).toBe(true);
  });

  it("asks before unsaved ticks are left for another role", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    await openRole(true);
    await expandAll();
    give("View", "PDC Report");
    fireEvent.click(screen.getByText("Custom user-wise"));
    expect(ask).toHaveBeenCalledTimes(1);
    expect(has("View", "PDC Report")).toBe(true);
    fireEvent.click(screen.getByText("Another page"));
    expect(ask).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Somewhere else")).toBeNull();
    ask.mockReturnValue(true);
    fireEvent.click(screen.getByText("Another page"));
    expect(await screen.findByText("Somewhere else")).toBeTruthy();
    ask.mockRestore();
  });

  it("the browser's Back asks too: no stays with the ticks, yes goes back", async () => {
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    window.history.replaceState({ idx: 0 }, "", "/elsewhere");
    window.history.pushState({ idx: 1 }, "", "/rights");
    await openRole(true);
    await expandAll();
    give("View", "PDC Report");
    for (const times of [1, 2]) {
      window.history.back();
      await waitFor(() => expect(ask).toHaveBeenCalledTimes(times));
      await waitFor(() => expect(window.location.pathname).toBe("/rights"));
      expect(has("View", "PDC Report")).toBe(true);
    }
    ask.mockReturnValue(true);
    window.history.back();
    expect(await screen.findByText("Somewhere else")).toBeTruthy();
    expect(ask).toHaveBeenCalledTimes(3);
    ask.mockRestore();
  });

  it("rights that couldn't be loaded are not shown as an empty list", async () => {
    h.fail = true;
    await openRole(true);
    await screen.findByText("Choose a role…");
    expect(screen.queryByText("Expand all")).toBeNull();
  });

  it("the Reports page can be closed from here too, and the last report taken away leaves it as it was saved", async () => {
    h.role = [{ page: "reports", actions: ["view"] }, { page: "report-pdc", actions: ["view"] }];
    await openRole(true);
    await expandAll();
    const page = pageSwitch();
    give("Not given", "PDC Report");
    expect(page.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(page);
    save();
    await waitFor(() => expect(h.saveRole).toHaveBeenCalledWith(7, [{ page: "reports", actions: [] }, { page: "report-pdc", actions: [] }]));
  });

  it.each([[true, []], [false, ["reports", "report-pdc"]]])("following the role (reports: %s) keeps the Reports page while own reports stay", async (reports, kept) => {
    h.role = [];
    h.own = [{ page: "reports", actions: ["view"] }, { page: "report-pdc", actions: ["view"] }];
    await openPerson(reports);
    fireEvent.click(await screen.findByRole("button", { name: /follow role/i }));
    await waitFor(() => expect(h.saveUser).toHaveBeenCalled());
    expect(h.saveUser.mock.calls[0][1].map((p) => p.page)).toEqual(kept);
  });

  it("Menu Rights doesn't list reports, and a preset leaves them as they are", async () => {
    h.role = [{ page: "report-pdc", actions: ["view", "export"] }, { page: "new-payment", actions: ["view"] }];
    await openRole(false);
    await screen.findByText("Payments");
    expect(screen.queryByText("PDC Report")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: ROLE_PRESETS.viewer.label }));
    save();
    await waitFor(() => expect(h.saveRole).toHaveBeenCalled());
    expect(h.saveRole.mock.calls[0][1]).toContainEqual({ page: "report-pdc", actions: ["view", "export"] });
  });

  it("a person's own ticks are saved next to their own pages", async () => {
    h.own = [{ page: "new-payment", actions: [] }];
    await openPerson(true);
    await expandAll();
    give("View", "PDC Report");
    save();
    await waitFor(() => expect(h.saveUser).toHaveBeenCalled());
    const sent = h.saveUser.mock.calls[0][1];
    expect(sent).toContainEqual({ page: "report-pdc", actions: ["view"] });
    expect(sent).toContainEqual({ page: "new-payment", actions: [] });
  });

  it.each([[true, "new-payment"], [false, "report-pdc"]])("following the role (reports: %s) keeps the other screen's ticks", async (reports, kept) => {
    h.own = [{ page: "new-payment", actions: [] }, { page: "report-pdc", actions: ["view"] }];
    await openPerson(reports);
    fireEvent.click(await screen.findByRole("button", { name: /follow role/i }));
    await waitFor(() => expect(h.saveUser).toHaveBeenCalled());
    expect(h.saveUser.mock.calls[0][1].map((p) => p.page)).toEqual([kept]);
  });
});
