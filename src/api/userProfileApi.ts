import { fetchWithAuth, failure } from "@/lib/fetchWithAuth";
import { makeAvatarThumb } from "@/lib/avatarThumb";

const BASE = "/api/user-profile";

export const getUserProfile = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}/profile`);
  if (!res.ok) throw await failure(res, "Couldn't load the profile.");
  return res.json().catch(() => ({}));
};

export const updateUserProfile = async (id: number, data: { name: string }) => {
  const res = await fetchWithAuth(`${BASE}/${id}/profile`, {
    method: "PATCH",
    body: JSON.stringify(data),
  });
  if (!res.ok) throw await failure(res, "Couldn't update the profile.");
  return res.json().catch(() => ({}));
};

export const updateUserPreferences = async (
  id: number,
  data: { showLoginReminders: boolean },
) => {
  const res = await fetchWithAuth(`${BASE}/${id}/preferences`, {
    method: "PATCH",
    body: JSON.stringify(data),
  });
  if (!res.ok) throw await failure(res, "Couldn't update the preferences.");
  return res.json().catch(() => ({}));
};

export const changePassword = async (
  id: number,
  current_password: string,
  new_password: string,
) => {
  const res = await fetchWithAuth(`${BASE}/${id}/change-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ current_password, new_password }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? "Password change failed");
  }
  return res.json().catch(() => ({}));
};

export const getUserPermissions = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}/permissions`);
  if (!res.ok) throw await failure(res, "Couldn't load the permissions.");
  return res.json().catch(() => ({}));
};

export const getUserActivity = async (id: number, limit = 50) => {
  const res = await fetchWithAuth(`${BASE}/${id}/activity?limit=${limit}`);
  if (!res.ok) throw await failure(res, "Couldn't load the activity.");
  return res.json().catch(() => ({}));
};

export const uploadAvatar = async (id: number, dataUri: string) => {
  // A small thumbnail goes up with it, for lists (migration 575).
  const thumb = await makeAvatarThumb(dataUri);
  const res = await fetchWithAuth(`${BASE}/${id}/upload-avatar`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ avatar: dataUri, thumb }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? "Couldn't upload the avatar.");
  }
  return res.json().catch(() => ({}));
};

export const removeAvatar = async (id: number) => {
  const res = await fetchWithAuth(`${BASE}/${id}/avatar`, { method: "DELETE" });
  if (!res.ok) throw await failure(res, "Couldn't remove the avatar.");
  return res.json().catch(() => ({}));
};
