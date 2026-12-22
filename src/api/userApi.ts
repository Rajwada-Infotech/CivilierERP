import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import type { PagePermission } from "@/contexts/types";

export type { PagePermission };

const BASE_URL = "/api/users";
const RIGHTS_BASE_URL = "/api/user-rights";

export interface User {
  id: number;
  name: string;
  email: string;
  role: string;
  roleName?: string;
  RoleId?: number;
  created_datetime: string;
  discontinue: boolean;
  can_accept_tickets?: boolean;
  avatar_url?: string | null;
  last_login?: string | null;
  tenant_id?: string | null;
  tenantId?: string | null;
}

// Login lives in authApi.ts (used by AuthContext); keep that as the canonical
// implementation so backend error messages are preserved consistently.

export const getUsers = async (): Promise<User[]> => {
  const res = await fetchWithAuth(BASE_URL, {
  });
  if (!res.ok) throw await failure(res, "Couldn't load the users.");
  return res.json().catch((): never[] => []);
};

export const addUser = async (user: {
  name: string;
  email: string;
  role: string;
  password: string;
}) => {
  const res = await fetchWithAuth(BASE_URL, {
    method: "POST",
    body: JSON.stringify(user),
  });
  if (!res.ok) throw await failure(res, "Couldn't add the user.");
  return res.json().catch(() => ({}));
};

// Making a user active or inactive needs a `reason` (the server refuses the change without one).
export const updateUser = async (id: number, user: Partial<User> & { reason?: string }) => {
  const res = await fetchWithAuth(`${BASE_URL}/${id}`, {
    method: "PUT",
    body: JSON.stringify(user),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error || "Couldn't update the user.");
  }
  return res.json().catch(() => ({}));
};

export const deleteUser = async (id: number) => {
  const res = await fetchWithAuth(`${BASE_URL}/${id}`, {
    method: "DELETE",
  });
  if (!res.ok) throw await failure(res, "Couldn't delete the user.");
  return res.json().catch(() => ({}));
};

/** withAdmins: include admins and DBAs (Post-approval rights), who otherwise need no rights given. */
export const getUsersForRights = async (withAdmins = false): Promise<
  { id: number; name: string; role: string }[]
> => {
  const res = await fetchWithAuth(`${RIGHTS_BASE_URL}/users${withAdmins ? "?admins=1" : ""}`, {
  });
  if (!res.ok) throw await failure(res, "Couldn't load the users for the rights screen.");
  return res.json().catch(() => ({}));
};

export const getUserPermissions = async (
  userId: number,
): Promise<PagePermission[]> => {
  const res = await fetchWithAuth(`${RIGHTS_BASE_URL}/${userId}`, {
  });
  if (!res.ok) throw await failure(res, "Couldn't load the user permissions.");
  const data = await res.json().catch(() => ({}));
  return data.rightsJson || [];
};

export const getUserEffectivePermissions = async (
  userId: number,
): Promise<{
  rightsJson: PagePermission[];
  roleRightsJson: PagePermission[];
}> => {
  const res = await fetchWithAuth(`${RIGHTS_BASE_URL}/${userId}/effective`);
  if (!res.ok) throw await failure(res, "Couldn't load the user's effective permissions.");
  const data = await res.json().catch(() => ({}));
  return {
    rightsJson: Array.isArray(data.rightsJson) ? data.rightsJson : [],
    roleRightsJson: Array.isArray(data.roleRightsJson) ? data.roleRightsJson : [],
  };
};

export const saveUserPermissions = async (
  userId: number,
  permissions: PagePermission[],
): Promise<{ success: boolean; message: string }> => {
  const res = await fetchWithAuth(`${RIGHTS_BASE_URL}/${userId}`, {
    method: "PUT",
    body: JSON.stringify({ rightsJson: permissions }),
  });

  if (!res.ok) {
    const errorData = await res.json().catch(() => ({}));
    throw new Error(errorData.error || "Couldn't save the permissions.");
  }

  return res.json().catch(() => ({}));
};

export const resetUserPassword = async (
  id: number,
  new_password: string,
): Promise<{ message: string }> => {
  const res = await fetchWithAuth(`${BASE_URL}/${id}/reset-password`, {
    method: "PATCH",
    body: JSON.stringify({ new_password }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Couldn't reset the password.");
  }
  return res.json().catch(() => ({}));
};

export default {
  getUsers,
  addUser,
  updateUser,
  deleteUser,
  getUsersForRights,
  getUserPermissions,
  saveUserPermissions,
  resetUserPassword,
};
