// RN port of the fetch logic in src/pages/admin/PostApprovalRights.tsx and
// its dependencies (src/api/userApi.ts's rights slice, src/api/roleApi.ts's
// rights slice) — same endpoints, same contracts, trimmed to just what this
// screen needs.
import { fetchWithAuth } from "@/services/fetchWithAuth";

export interface PageDef {
  key: string;
  label: string;
  group: string;
  module: string;
  actions: string[];
}

export interface PagePermission {
  page: string;
  actions: string[];
}

export const POST_APPROVAL_ACTION = "post-approval";

export const fetchPageDefinitions = async (): Promise<PageDef[]> => {
  const res = await fetchWithAuth("/api/page-definitions");
  if (!res.ok) throw new Error("Couldn't load the page definitions.");
  const json = await res.json().catch(() => ({}));
  return json.data ?? [];
};

/** withAdmins: include admins and DBAs, who need the post-approval right given too but no menu rights. */
export const getUsersForRights = async (withAdmins = false): Promise<{ id: number; name: string; role: string }[]> => {
  const res = await fetchWithAuth(`/api/user-rights/users${withAdmins ? "?admins=1" : ""}`);
  if (!res.ok) throw new Error("Couldn't load the users for the rights screen.");
  return res.json().catch(() => []);
};

export const getUserPermissions = async (userId: number): Promise<PagePermission[]> => {
  const res = await fetchWithAuth(`/api/user-rights/${userId}`);
  if (!res.ok) throw new Error("Couldn't load the user permissions.");
  const data = await res.json().catch(() => ({}));
  return data.rightsJson || [];
};

/** What the person ends up with (role plus their own), and the role's part of it. */
export const getUserEffectivePermissions = async (userId: number): Promise<{ rightsJson: PagePermission[]; roleRightsJson: PagePermission[] }> => {
  const res = await fetchWithAuth(`/api/user-rights/${userId}/effective`);
  if (!res.ok) throw new Error("Couldn't load the person's rights.");
  const data = await res.json().catch(() => ({}));
  return {
    rightsJson: Array.isArray(data.rightsJson) ? data.rightsJson : [],
    roleRightsJson: Array.isArray(data.roleRightsJson) ? data.roleRightsJson : [],
  };
};

/**
 * Port of the web's buildUserOverridePayload (src/pages/admin/menuRights/useMenuRights.ts). An entry saved for a person
 * replaces everything their role gives on that page, so it must carry the page's full list of actions.
 */
export function buildUserOverridePayload(pageDefs: PageDef[], effective: PagePermission[], role: PagePermission[], raw: PagePermission[]): PagePermission[] {
  const toMap = (list: PagePermission[]) => new Map(list.map((p) => [p.page.toLowerCase(), p.actions ?? []]));
  const effectiveMap = toMap(effective);
  const roleMap = toMap(role);
  const rawMap = toMap(raw);
  const same = (a: string[], b: string[]) => new Set(a).size === new Set(b).size && a.every((x) => b.includes(x));
  const payload: PagePermission[] = [];
  for (const def of pageDefs) {
    const key = def.key.toLowerCase();
    const actions = effectiveMap.get(key) ?? [];
    if (!same(actions, roleMap.get(key) ?? []) || (rawMap.has(key) && actions.length > 0)) payload.push({ page: def.key, actions: [...actions] });
  }
  const known = new Set(pageDefs.map((p) => p.key.toLowerCase()));
  return [...payload, ...raw.filter((p) => !known.has(p.page.toLowerCase()))];
}

export const saveUserPermissions = async (userId: number, permissions: PagePermission[]) => {
  const res = await fetchWithAuth(`/api/user-rights/${userId}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ rightsJson: permissions }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Couldn't save the permissions.");
  }
  return res.json().catch(() => ({}));
};

export const getRolesList = async (): Promise<{ RId: number; RName: string }[]> => {
  const res = await fetchWithAuth("/api/roles/list");
  if (!res.ok) throw new Error("Couldn't load the roles list.");
  return res.json().catch(() => []);
};

export const getRolePermissions = async (roleId: number): Promise<PagePermission[]> => {
  const res = await fetchWithAuth(`/api/roles/${roleId}/rights`);
  if (!res.ok) throw new Error("Couldn't load the role permissions.");
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data) ? data : [];
};

export const saveRolePermissions = async (roleId: number, permissions: PagePermission[]) => {
  const res = await fetchWithAuth(`/api/roles/${roleId}/rights`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pagePermissions: permissions }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Couldn't save the role permissions.");
  }
  return res.json().catch(() => ({}));
};
