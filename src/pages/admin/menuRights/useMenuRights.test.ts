import { describe, expect, it } from "vitest";
import { buildUserOverridePayload } from "./useMenuRights";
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
