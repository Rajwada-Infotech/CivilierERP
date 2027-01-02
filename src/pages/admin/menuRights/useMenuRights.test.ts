import { describe, expect, it } from "vitest";
import { applyChanges, buildUserOverridePayload } from "./useMenuRights";
import { createPermissionCheckers, ADMIN_ONLY_PAGES, PAGE_DEFINITIONS } from "@/contexts/auth.utils";
import { ADMIN_PATH_PAGE_KEYS } from "@/contexts/module.utils";
import type { AppUser, PageKey, PagePermission } from "@/contexts/types";

describe("buildUserOverridePayload", () => {
  const pageDefs = [
    { key: "sale-order" },
    { key: "civilworkdpr-room-master" },
    { key: "crm-bookings" },
    { key: "sa-leads" },
  ];

  const roleBaseline: PagePermission[] = [
    { page: "sale-order", actions: ["view", "create"] },
    { page: "civilworkdpr-room-master", actions: ["view"] },
    { page: "sa-leads", actions: ["view", "edit"] },
  ];

  it("emits explicit empty-actions overrides when role-granted pages are unchecked", () => {
    // Admin loaded Rick Barick's effective rights, unchecked sale-order &
    // civilworkdpr-room-master, and left sa-leads inherited from role.
    const editedEffective: PagePermission[] = [
      { page: "sa-leads", actions: ["view", "edit"] },
      { page: "crm-bookings", actions: ["view"] },
    ];

    const payload = buildUserOverridePayload(
      pageDefs,
      editedEffective,
      roleBaseline,
      [],
    );

    expect(payload).toEqual([
      { page: "sale-order", actions: [] },
      { page: "civilworkdpr-room-master", actions: [] },
      { page: "crm-bookings", actions: ["view"] },
    ]);
  });

  it("preserves role actions when toggling post-approval on a role-inherited page", () => {
    const editedEffective: PagePermission[] = [
      { page: "sale-order", actions: ["view", "create", "post-approval"] },
      { page: "civilworkdpr-room-master", actions: ["view"] },
      { page: "sa-leads", actions: ["view", "edit"] },
    ];

    const payload = buildUserOverridePayload(
      pageDefs,
      editedEffective,
      roleBaseline,
      [],
    );

    expect(payload).toEqual([
      { page: "sale-order", actions: ["view", "create", "post-approval"] },
    ]);
  });

  it("preserves untouched existing overrides and uncatalogued legacy keys", () => {
    const rawOverrides: PagePermission[] = [
      { page: "sa-leads", actions: ["view", "edit"] },
      { page: "legacy-page", actions: ["view"] },
    ];
    const editedEffective: PagePermission[] = [
      { page: "sale-order", actions: ["view", "create"] },
      { page: "civilworkdpr-room-master", actions: ["view"] },
      { page: "sa-leads", actions: ["view", "edit"] },
    ];

    const payload = buildUserOverridePayload(
      pageDefs,
      editedEffective,
      roleBaseline,
      rawOverrides,
    );

    expect(payload).toEqual([
      { page: "sa-leads", actions: ["view", "edit"] },
      { page: "legacy-page", actions: ["view"] },
    ]);
  });
});

describe("applyChanges", () => {
  const p = (page: string, ...actions: string[]) => ({ page, actions }) as PagePermission;

  it("changes only the actions ticked here, so two screens can hold the same page", () => {
    const before = [p("sale-order", "view", "edit")];
    expect(applyChanges([p("sale-order", "view", "edit", "create"), p("grn", "view")], before, [p("sale-order", "view", "edit", "post-approval")]))
      .toEqual([p("sale-order", "view", "edit", "create", "post-approval"), p("grn", "view")]);
    expect(applyChanges([], before, [p("sale-order", "view", "edit", "post-approval")])).toEqual([p("sale-order", "view", "post-approval")]);
    expect(applyChanges([p("sale-order", "view", "create")], before, [])).toEqual([p("sale-order")]);
  });

  it("with nothing changed here, keeps the latest as it is", () => {
    expect(applyChanges([p("grn", "view")], [p("sale-order", "view")], [p("sale-order", "view")])).toEqual([p("grn", "view")]);
  });
});

describe("a person's own block", () => {
  it("stays when something else is saved, though the role doesn't have the page now", () => {
    const block = { page: "sale-order", actions: [] } as PagePermission;
    expect(buildUserOverridePayload([{ key: "sale-order" }], [], [], [block])).toEqual([block]);
  });
});

describe("admin page key alignment", () => {
  it("ADMIN_PATH_PAGE_KEYS uses canonical Migration 435 PageDefinitions keys", () => {
    expect(ADMIN_PATH_PAGE_KEYS["/admin/rights/widgets"]).toBe("widgets-rights");
    expect(ADMIN_PATH_PAGE_KEYS["/admin/masters/role-master"]).toBe("roles");
    expect(ADMIN_PATH_PAGE_KEYS["/admin/masters/menu-types"]).toBe("menu-type");
    expect(ADMIN_PATH_PAGE_KEYS["/admin/masters/contractor-categories"]).toBe("contractor-category");
    expect(ADMIN_PATH_PAGE_KEYS["/admin/masters/godowns"]).toBe("godown-master");
    expect(ADMIN_PATH_PAGE_KEYS["/admin/signature"]).toBe("admin-signatures");
  });

  it("ADMIN_ONLY_PAGES blocks both legacy and canonical widget-rights/roles keys for regular users", () => {
    expect(ADMIN_ONLY_PAGES).toContain("widgets-rights");
    expect(ADMIN_ONLY_PAGES).toContain("roles");
    const { canAccessPage } = createPermissionCheckers({
      id: "2",
      name: "User",
      email: "u@example.com",
      role: "engineer",
      initials: "U",
      pagePermissions: [
        { page: "widgets-rights" as PageKey, actions: ["view"] },
        { page: "roles" as PageKey, actions: ["view"] },
      ],
      isActive: true,
    });
    expect(canAccessPage("widgets-rights" as PageKey)).toBe(false);
    expect(canAccessPage("roles" as PageKey)).toBe(false);
  });
});

describe("createPermissionCheckers for marketing_head", () => {
  const makeUser = (pagePermissions: AppUser["pagePermissions"]): AppUser => ({
    id: "1",
    name: "Rick Barick",
    email: "rick@example.com",
    role: "marketing_head",
    initials: "RB",
    pagePermissions,
    isActive: true,
  });

  it("does not grant menu-rights when not present in pagePermissions", () => {
    const { canAccessPage, canDoAction } = createPermissionCheckers(makeUser([]));
    expect(canAccessPage("menu-rights")).toBe(false);
    expect(canDoAction("menu-rights", "view")).toBe(false);
    expect(canDoAction("menu-rights", "edit")).toBe(false);
  });

  it("grants menu-rights view/edit only when granted in pagePermissions", () => {
    const { canAccessPage, canDoAction } = createPermissionCheckers(
      makeUser([{ page: "menu-rights", actions: ["view", "edit", "delete"] }]),
    );
    expect(canAccessPage("menu-rights")).toBe(true);
    expect(canDoAction("menu-rights", "view")).toBe(true);
    expect(canDoAction("menu-rights", "edit")).toBe(true);
    expect(canDoAction("menu-rights", "delete")).toBe(false);
  });

  it("uses canonical widgets-rights and post-approval-rights keys in PAGE_DEFINITIONS", () => {
    const keys = PAGE_DEFINITIONS.map((p) => p.key);
    expect(keys).toContain("widgets-rights");
    expect(keys).toContain("post-approval-rights");
  });
});

describe("createPermissionCheckers for marketing_head", () => {
  const makeUser = (pagePermissions: AppUser["pagePermissions"]): AppUser => ({
    id: "1",
    name: "Rick Barick",
    email: "rick@example.com",
    role: "marketing_head",
    initials: "RB",
    pagePermissions,
    isActive: true,
  });

  it("does not grant menu-rights when not present in pagePermissions", () => {
    const { canAccessPage, canDoAction } = createPermissionCheckers(makeUser([]));
    expect(canAccessPage("menu-rights")).toBe(false);
    expect(canDoAction("menu-rights", "view")).toBe(false);
    expect(canDoAction("menu-rights", "edit")).toBe(false);
  });

  it("grants menu-rights view/edit only when granted in pagePermissions", () => {
    const { canAccessPage, canDoAction } = createPermissionCheckers(
      makeUser([{ page: "menu-rights", actions: ["view", "edit", "delete"] }]),
    );
    expect(canAccessPage("menu-rights")).toBe(true);
    expect(canDoAction("menu-rights", "view")).toBe(true);
    expect(canDoAction("menu-rights", "edit")).toBe(true);
    expect(canDoAction("menu-rights", "delete")).toBe(false);
  });

  it("uses canonical widgets-rights and post-approval-rights keys in PAGE_DEFINITIONS", () => {
    const keys = PAGE_DEFINITIONS.map((p) => p.key);
    expect(keys).toContain("widgets-rights");
    expect(keys).toContain("post-approval-rights");
  });
});

describe("the phone apps follow Menu Rights like the website", () => {
  type Checkers = { createPermissionCheckers: typeof createPermissionCheckers };
  const apps = import.meta.glob<Checkers>("/mobile/*/src/auth/permissions.ts", { eager: true });
  const user = (role: string, pagePermissions: PagePermission[]) =>
    ({ id: "1", name: "Test", email: "t@example.com", role, initials: "T", pagePermissions, isActive: true }) as AppUser;
  const full: PagePermission[] = [
    { page: "approval-inbox", actions: ["view", "edit"] },
    { page: "followup-unit-master", actions: ["view", "create", "edit"] },
    { page: "crm-bookings", actions: ["view", "create", "edit"] },
  ];
  const viewOnly: PagePermission[] = [{ page: "approval-inbox", actions: ["view"] }, { page: "crm-bookings", actions: ["view"] }];
  const pages = ["approval-inbox", "followup-unit-master", "broker-master", "crm-bookings", "crm-refunds", "sa-leads", "sale-order", "dashboard", "users"] as PageKey[];

  it("finds every app's copy", () => expect(Object.keys(apps).length).toBeGreaterThanOrEqual(10));

  it.each(Object.keys(apps))("%s", (file) => {
    for (const role of ["marketing_head", "Accountant", "super_admin"]) {
      for (const rights of [full, viewOnly, []]) {
        const app = apps[file].createPermissionCheckers(user(role, rights));
        const web = createPermissionCheckers(user(role, rights));
        for (const page of pages) {
          expect([role, page, app.canAccessPage(page)]).toEqual([role, page, web.canAccessPage(page)]);
          for (const action of ["view", "create", "edit", "delete"] as const) {
            expect([role, page, action, app.canDoAction(page, action)]).toEqual([role, page, action, web.canDoAction(page, action)]);
          }
        }
      }
    }
  });
});
