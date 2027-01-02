import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const h = vi.hoisted(() => ({ save: vi.fn(async (_id: number, _p: { page: string; actions: string[] }[]) => ({})), rights: [] as { page: string; actions: string[] }[], defs: [] as unknown[] }));
vi.mock("@/lib/fetchWithAuth", () => ({ fetchWithAuth: async () => ({ ok: true, json: async () => ({ data: h.defs }) }) }));
vi.mock("@/api/userApi", () => ({ getUsersForRights: async () => [], getUserPermissions: async () => [], getUserEffectivePermissions: async () => ({}), saveUserPermissions: vi.fn() }));
vi.mock("@/api/roleApi", () => ({ getRolesList: async () => [{ RId: 7, RName: "HR Desk" }], getRolePermissions: async () => h.rights, saveRolePermissions: h.save }));
vi.mock("@/hooks/usePageRights", () => ({ usePageRights: () => ({ canEdit: true }) }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ currentUser: { role: "super_admin" } }) }));
vi.mock("@/lib/socket", () => ({ getSocket: () => null }));
vi.mock("@/components/Breadcrumbs", () => ({ Breadcrumbs: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import MenuRights from "../MenuRights";
import { hrPayrollNavItems } from "@/components/layout/sidebars/HrPayrollSidebar";
import { hrPayrollSetupItems } from "@/components/layout/setupMenus";
import type { PageDef } from "./config";
import { applyHrSet, HR_PAGES, HR_SETS, hrMissing, hrPage, hrToggle, withHrPages } from "./hrRights";

const ALL = ["view", "create", "edit", "delete", "print", "export"] as PageDef["actions"];
const defs: PageDef[] = [
  { key: "dashboard", label: "Dashboard", group: "Main", module: "General", actions: ["view", "print"] },
  ...[...HR_PAGES].reverse().map((p) => ({ key: p.key, label: `Old ${p.label}`, group: "HR and Payroll", module: "HR and Payroll", actions: ALL })),
  { key: "boq", label: "BOQ", group: "Engineering", module: "Engineering", actions: ALL },
];

describe("HR & Payroll rights", () => {
  it("has every page of the HR menu, under the menu's name and section", () => {
    for (const s of hrPayrollNavItems) for (const c of s.children ?? []) {
      const item = c as { label: string; pageKey: string };
      expect(hrPage(item.pageKey), item.pageKey).toMatchObject({ label: item.label, section: s.label });
    }
    for (const i of hrPayrollSetupItems) expect(hrPage(i.pageKey!), i.pageKey).toMatchObject({ label: i.label, section: "Setup" });
  });

  it("names and orders the HR pages and leaves the others alone", () => {
    const out = withHrPages(defs);
    expect(out).toHaveLength(defs.length);
    expect(out[0]).toEqual(defs[0]);
    expect(out.at(-1)).toEqual(defs.at(-1));
    expect(out.slice(1, -1).map((d) => d.key)).toEqual(HR_PAGES.map((p) => p.key));
    expect(out.find((d) => d.key === "payroll-run")!.actions).toEqual(["view", "create", "edit", "delete"]);
  });

  it("View comes with any other tick, and taking it away takes the rest", () => {
    expect(hrToggle("payroll-run", [], "edit")).toEqual(["view", "edit"]);
    expect(hrToggle("payroll-run", ["view", "edit", "print"], "view")).toEqual([]);
    expect(hrToggle("payroll-run", ["view", "edit"], "edit")).toEqual(["view"]);
    expect(hrToggle("payroll-approval", [], "edit")).toEqual(["edit"]);
    expect(hrToggle("payroll-approval", ["view", "edit"], "edit")).toEqual([]);
  });

  it("every set works on its own and changes HR pages only", () => {
    const out = withHrPages(defs);
    const before = [{ page: "boq", actions: ["view"] }, { page: "salary-structure", actions: ["view", "delete"] }] as Parameters<typeof applyHrSet>[0];
    for (const set of HR_SETS) {
      for (const k of Object.keys(set.pages)) expect(hrPage(k), k).toBeTruthy();
      const after = applyHrSet(before, set, out);
      expect(after[0]).toEqual(before[0]);
      expect(after).toHaveLength(1 + Object.keys(set.pages).length);
      const has = (p: string, a: string) => after.some((x) => x.page === p && (x.actions as string[]).includes(a));
      for (const p of HR_PAGES) expect(hrMissing(p.key, has), `${set.label}: ${p.key}`).toBeNull();
    }
    const staff = HR_SETS.find((s) => s.label === "Payroll staff")!;
    expect(staff.pages["payroll-approval"]).toBeUndefined();
  });
});

describe("Menu Rights screen, HR & Payroll", () => {
  beforeEach(() => { cleanup(); h.save.mockClear(); h.defs = defs; h.rights = [{ page: "boq", actions: ["view"] }]; });
  const open = async () => {
    render(<MenuRights />);
    fireEvent.click(await screen.findByText("Role-wise"));
    fireEvent.click(await screen.findByText("Choose a role…"));
    fireEvent.click(await screen.findByText("HR Desk"));
    fireEvent.click(await screen.findByRole("button", { name: "HR and Payroll" }));
  };

  it("shows only the columns HR uses, warns about a missing page, and saves", async () => {
    await open();
    const heads = screen.getAllByRole("columnheader").map((x) => x.textContent);
    expect(heads).toEqual(["Menu / Page", "View", "Add", "Edit", "Delete", "Export", "All"]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Edit — Punch Details" }));
    const note = screen.getByRole("alert");
    expect(note.textContent).toContain("View on Attendance Records");
    fireEvent.click(within(note).getByRole("button", { name: "Add it" }));
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Save permissions/ }));
    await waitFor(() => expect(h.save).toHaveBeenCalledWith(7, [
      { page: "boq", actions: ["view"] },
      { page: "hr-attendance-management", actions: ["view", "edit"] },
      { page: "attendance-leave-overtime", actions: ["view"] },
    ]));
  });

  it("a ready-made set keeps the other modules' rights", async () => {
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Payroll approver" }));
    expect(screen.getByRole("checkbox", { name: "Edit — Payroll Approval" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Save permissions/ }));
    await waitFor(() => expect(h.save).toHaveBeenCalled());
    expect(h.save.mock.calls[0][1]).toContainEqual({ page: "boq", actions: ["view"] });
  });
});
