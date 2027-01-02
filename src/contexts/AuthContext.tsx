import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { useQueryClient } from "@tanstack/react-query";

import { loginUser } from "../api/authApi";
import { getUsers } from "../api/userApi";

import type {
  UserRole,
  PageKey,
  PageAction,
  PagePermission,
  AppUser,
} from "./types";

import * as AuthUtils from "./auth.utils";
import { connectSocket, disconnectSocket, getSocket } from "@/lib/socket";

// Re-exports
export { PAGE_DEFINITIONS } from "@/contexts/auth.utils";
export type { PageKey, PageAction, PagePermission, AppUser };

// ── TYPES ─────────────────────────────────────────────────────────────────────
interface AuthContextType {
  currentUser: AppUser | null;
  allUsers: AppUser[];
  allAdmins: AppUser[];
  login: (
    email: string,
    password: string,
    portal?: "staff" | "supplier" | "employee",
  ) => Promise<{
    success: boolean;
    error?: string;
    role?: UserRole;
    userId?: string;
    name?: string;
  }>;
  logout: () => void;
  /** Back into a session kept aside by the Alt S O shortcut (its token is still good): no password, no reload. */
  resumeSession: (token: string, userJson: string) => { success: boolean; role?: UserRole; userId?: string; name?: string };
  addUser: (user: Omit<AppUser, "id"> & { password: string }) => void;
  deleteUser: (id: string) => Promise<void>;
  toggleUserStatus: (id: string) => Promise<void>;
  updateUserPagePermissions: (
    userId: string,
    permissions: PagePermission[],
  ) => Promise<void>;
  canAccessPage: (page: PageKey) => boolean;
  canDoAction: (page: PageKey, action: PageAction) => boolean;
  updateCurrentUserName: (name: string) => void;
  updateCurrentUserAvatar: (avatarUrl: string | null) => void;
  updateCurrentUserShowLoginReminders: (showLoginReminders: boolean) => void;
}

// ── CONTEXT ───────────────────────────────────────────────────────────────────
const AuthContext = createContext<AuthContextType | null>(null);

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
};

// ── PROVIDER ──────────────────────────────────────────────────────────────────
export const AuthProvider = ({
  children,
  onLoginSuccess,
  onLogoutSuccess,
  recordLogin,
  recordLogout,
}: {
  children: React.ReactNode;
  onLoginSuccess?: (user: AppUser) => void;
  onLogoutSuccess?: (user: AppUser) => void;
  recordLogin?: (user: {
    id: string;
    name: string;
    email: string;
    role: string;
  }) => Promise<void>;
  recordLogout?: (user: {
    id: string;
    name: string;
    email: string;
    role: string;
  }) => Promise<void>;
}) => {
  const [currentUser, setCurrentUser] = useState<AppUser | null>(() => {
    try {
      const stored = sessionStorage.getItem("user");
      if (!stored) return null;
      const parsed = JSON.parse(stored);
      // Patch stale sessions missing required fields (pre-fix logins)
      if (!parsed.pagePermissions || !Array.isArray(parsed.pagePermissions)) {
        parsed.pagePermissions = AuthUtils.getPermissionsByRole(
          parsed.role as UserRole,
        );
      }
      if (!parsed.initials)
        parsed.initials = AuthUtils.getInitials(parsed.name ?? "");
      if (typeof parsed.isActive === "undefined") parsed.isActive = true;
      parsed.can_accept_tickets = !!parsed.can_accept_tickets;
      parsed.id = String(parsed.id);
      return parsed;
    } catch {
      sessionStorage.removeItem("user");
      return null;
    }
  });

  const [users, setUsers] = useState<AppUser[]>([]);

  // Fetch users from backend — only for privileged roles that have CanView on Users
  useEffect(() => {
    if (!currentUser) return;
    if (!AuthUtils.isPrivilegedRole(currentUser.role)) return;

    const token = sessionStorage.getItem("token");
    if (!token) return;

    // Use currentUser.id as the dep so a new object reference from an avatar
    // patch doesn't re-fetch the full user list unnecessarily.
    getUsers()
      .then((rawUsers) => {
        const mapped: AppUser[] = rawUsers.map((u: any) => ({
          id: String(u.id),
          name: u.name,
          email: u.email,
          role: u.role as UserRole,
          initials: AuthUtils.getInitials(u.name),
          can_accept_tickets: !!u.can_accept_tickets,
          pagePermissions:
            Array.isArray(u.pagePermissions) && u.pagePermissions.length > 0
              ? u.pagePermissions
              : AuthUtils.getPermissionsByRole(u.role as UserRole),
          isActive: !u.discontinue,
        }));
        setUsers(mapped);
      })
      .catch((err) => {
        console.warn("Couldn't load the users.", err);
      });
  }, [currentUser?.id, currentUser?.role]);

  // ── HYDRATE AVATAR ─────────────────────────────────────────────────────────
  // After login or page reload, fetch avatar_url from the profile API and
  // patch it into currentUser so the navbar shows it immediately.
  //
  // BUG (fixed): this used to skip fetching whenever currentUser.avatarUrl
  // was already !== undefined — but avatarUrl is persisted to localStorage,
  // so once it had been hydrated as `null` (no avatar yet, the very first
  // time this ever ran for a user with none), every later page load loaded
  // that stale `null` straight from localStorage and the guard skipped
  // re-fetching forever. If the user then uploaded an avatar somewhere that
  // didn't also call updateCurrentUserAvatar() in the current tab (a
  // different device/session, or this same tab after a reload wiped its
  // in-memory optimistic update), the navbar's cached `null` was never
  // refreshed even though the server had a real avatar_url — while the
  // Profile page kept showing it correctly because it always fetches fresh
  // via its own react-query call. Track "already ran this mount" with a
  // ref instead of trusting the cached value, so it always re-syncs with
  // the server once per session load; updateCurrentUserAvatar() below still
  // updates it instantly and optimistically after a live upload.
  //
  // Two more ways the picture went missing (initials instead), both fixed:
  //  - logging out and back in without a reload: the ref still held this user's id, so the fresh login (which
  //    carries no avatar) skipped the fetch. The ref is cleared on logout now.
  //  - the one fetch failing (rate limit, slow/401 response while the page loads) was never retried; it now
  //    retries a few times with a growing delay.
  const avatarHydratedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentUser?.id) {
      avatarHydratedRef.current = null; // logged out: the next login fetches again
      return;
    }
    if (sessionStorage.getItem("ep_view_as") != null) return; // view-only portal: the id is HR's, not the employee's
    if (avatarHydratedRef.current === currentUser.id) return;
    avatarHydratedRef.current = currentUser.id;

    const userId = currentUser.id;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (n: number) => {
      const token = sessionStorage.getItem("token");
      if (!token || cancelled) return;
      fetch(`/api/user-profile/${userId}/profile`, {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => {
          if (!r.ok) throw new Error(String(r.status));
          return r.json();
        })
        .then((data) => {
          if (cancelled || !data) return;
          const avatarUrl = data.avatar_url ?? null;
          setCurrentUser((prev) => {
            if (!prev || prev.id !== userId) return prev;
            const updated = { ...prev, avatarUrl };
            sessionStorage.setItem("user", JSON.stringify(updated));
            return updated;
          });
        })
        .catch(() => {
          // Cosmetic, so never an error on screen — just try again: 2 s, 6 s, 15 s.
          const delays = [2000, 6000, 15000];
          if (!cancelled && n < delays.length) timer = setTimeout(() => attempt(n + 1), delays[n]);
        });
    };
    attempt(0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      // Unmounted / user changed before it finished: let the next run fetch again.
      if (avatarHydratedRef.current === userId) avatarHydratedRef.current = null;
    };
  }, [currentUser?.id]);

  // ── KEEP RIGHTS IN SYNC (instant push + periodic fallback) ────────────────
  // When an admin changes a user's rights via MenuRights (or a role's rights
  // via Role Master), the backend permission cache is busted immediately, but
  // the user's active browser session still holds the old pagePermissions in
  // state/localStorage until this refetches them. The backend emits a
  // "permissions:updated" socket event to the affected user's room (and to
  // every user sharing an edited role's room) the instant a save happens —
  // see routes/roles.js, routes/userRights.js, routes/users.js — so this
  // normally fires within a second of the admin clicking Save. The 5-minute
  // poll is kept as a fallback for the rare case the socket connection is
  // down, so rights sync eventually even then, without ever requiring a
  // forced re-login.
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!currentUser?.id) return;
    // A view-only portal tab (HR's eye button) must stay the employee's portal: its token carries HR's own user id.
    if (sessionStorage.getItem("ep_view_as") != null) return;

    const fetchRights = () => {
      const token = sessionStorage.getItem("token");
      if (!token) return;
      fetch("/api/user-rights/my", {
        headers: { Authorization: `Bearer ${token}` },
      })
        .then((r) => (r.ok ? r.json().catch(() => ({})) : null))
        .then((result) => {
          if (!result?.rightsJson || !Array.isArray(result.rightsJson)) return;
          setCurrentUser((prev) => {
            if (!prev) return prev;
            const updated = {
              ...prev,
              pagePermissions: result.rightsJson,
              ...(typeof result.role === "string" && result.role ? { role: result.role } : {}),
              ...(typeof result.roleId === "number" ? { roleId: result.roleId } : {}),
            };
            sessionStorage.setItem("user", JSON.stringify(updated));
            return updated;
          });
        })
        .catch(() => {});
    };

    const socket = connectSocket() ?? getSocket();
    socket?.on("permissions:updated", fetchRights);

    const onProjectAccessUpdated = () => {
      queryClient.invalidateQueries();
    };
    socket?.on("project-access:updated", onProjectAccessUpdated);

    const interval = AuthUtils.isSuperAdminRole(currentUser.role) ? null : setInterval(fetchRights, 5 * 60 * 1000);
    return () => {
      if (interval) clearInterval(interval);
      socket?.off("permissions:updated", fetchRights);
      socket?.off("project-access:updated", onProjectAccessUpdated);
    };
  }, [currentUser?.id, currentUser?.role, queryClient]);

  const login = useCallback(async (email: string, password: string, portal: "staff" | "supplier" | "employee" = "staff") => {
    try {
      const data = await loginUser(email, password, portal);

      // A new identity is signing in — any react-query cache from a
      // previous session (e.g. a different supplier/customer on a shared
      // browser tab) must not leak into this one. Query keys like
      // "supplier-profile" aren't scoped by user id, so without this a
      // second supplier logging in on the same tab would see the first
      // supplier's cached name/data until every query happened to refetch.
      queryClient.clear();

      const userWithInitials = {
        ...data.user,
        id: String(data.user.id),
        initials: AuthUtils.getInitials(data.user.name),
        can_accept_tickets: !!data.user.can_accept_tickets,
        // Use DB-stored permissions for 'user' role; fall back to role-based defaults
        // for privileged roles (super_admin / admin / dba) which always get FULL_ACCESS.
        pagePermissions:
          !AuthUtils.isPrivilegedRole(data.user.role) &&
          Array.isArray(data.user.pagePermissions) &&
          data.user.pagePermissions.length > 0
            ? data.user.pagePermissions
            : AuthUtils.getPermissionsByRole(data.user.role),
        isActive: true,
      };

      sessionStorage.removeItem("__auth_redirecting");
      // One-shot flag consumed by LoginRemindersPopup — marks that this is a
      // fresh login (not a page refresh within an existing session), so the
      // reminders popup shows once per login rather than once per page load.
      sessionStorage.setItem("__just_logged_in", "1");
      // sessionStorage, not localStorage — isolated per tab, so logging in as
      // a different user in another tab never clobbers this tab's session
      // (each tab now needs its own login; closing a tab logs it out). Still
      // XSS-accessible like localStorage was — mitigated by short token TTL,
      // Redis blacklist on logout, and brute-force lockout on auth routes.
      sessionStorage.setItem("token", data.token);
      sessionStorage.setItem("user", JSON.stringify(userWithInitials));

      // Connect the socket with the freshly-issued token so it authenticates
      // immediately rather than waiting for the lazy connectSocket() call inside
      // subscribeToActivityStream (which would use the token from mount time).
      connectSocket();

      // Fetch fresh permissions from DB for everyone but the super admin (admins and DBAs need theirs for
      // the post-approval right, which they do not have by default).
      // Awaited so the user session has correct rights before the redirect.
      if (!AuthUtils.isSuperAdminRole(data.user.role)) {
        try {
          const rightsRes = await fetch("/api/user-rights/my", {
            headers: { Authorization: `Bearer ${data.token}` },
          });
          const rightsData = rightsRes.ok ? await rightsRes.json() : null;
          if (
            rightsData?.rightsJson &&
            Array.isArray(rightsData.rightsJson)
          ) {
            const updated = {
              ...userWithInitials,
              pagePermissions: rightsData.rightsJson,
              ...(typeof rightsData.role === "string" && rightsData.role ? { role: rightsData.role } : {}),
              ...(typeof rightsData.roleId === "number" ? { roleId: rightsData.roleId } : {}),
            };
            sessionStorage.setItem("user", JSON.stringify(updated));
            setCurrentUser(updated);
          } else {
            setCurrentUser(userWithInitials);
          }
        } catch {
          // Network error — fall back to JWT-embedded permissions
          setCurrentUser(userWithInitials);
        }
      } else {
        setCurrentUser(userWithInitials);
      }

      // Fire-and-forget: log the login event to UserActivityLog.
      // Must run after setCurrentUser so the token is in localStorage.
      Promise.resolve(
        recordLogin?.({
          id: String(data.user.id),
          name: data.user.name,
          email: data.user.email,
          role: data.user.role,
        }),
      ).catch(() => {});

      return {
        success: true,
        role: data.user.role,
        userId: String(data.user.id),
        name: data.user.name,
      };
    } catch (err: any) {
      return {
        success: false,
        error:
          err.response?.data?.error ||
          err.response?.data?.message ||
          err.message ||
          "Login failed. Please check your credentials.",
      };
    }
  }, [queryClient]);

  // ── LOGOUT ─────────────────────────────────────────────────────────────────
  const logout = useCallback(async () => {
    if (currentUser) {
      try {
        await recordLogout?.({
          id: currentUser.id,
          name: currentUser.name,
          email: currentUser.email,
          role: currentUser.role,
        });
      } catch (err) {
        console.warn("Logout tracking failed:", err);
      }
      onLogoutSuccess?.(currentUser);
    }

    sessionStorage.removeItem("token");
    sessionStorage.removeItem("user");
    sessionStorage.removeItem("currentSessionId");
    sessionStorage.removeItem("activeModule");
    sessionStorage.removeItem("__auth_redirecting");
    // Tear down the socket *after* clearing the token so no further
    // authenticated requests can be made over the old connection.
    disconnectSocket();
    setCurrentUser(null);
    setUsers([]);
    queryClient.clear();
  }, [currentUser, onLogoutSuccess, recordLogout, queryClient]);

  // ── RESUME (Alt S I) ───────────────────────────────────────────────────────
  const resumeSession = useCallback((token: string, userJson: string) => {
    try {
      const u = JSON.parse(userJson) as AppUser;
      if (!token || !u?.id) return { success: false };
      sessionStorage.setItem("token", token);
      sessionStorage.setItem("user", userJson);
      connectSocket();
      setCurrentUser({ ...u, id: String(u.id) });
      Promise.resolve(recordLogin?.({ id: String(u.id), name: u.name, email: u.email, role: u.role })).catch(() => {});
      return { success: true, role: u.role, userId: String(u.id), name: u.name };
    } catch {
      return { success: false };
    }
  }, [recordLogin]);

  // ── USER MANAGEMENT ────────────────────────────────────────────────────────
  const addUser = useCallback(
    (newUser: Omit<AppUser, "id"> & { password: string }) => {
      const userToAdd: AppUser = {
        ...newUser,
        id: `user_${Date.now()}`,
        initials: AuthUtils.getInitials(newUser.name),
        pagePermissions:
          newUser.pagePermissions ||
          AuthUtils.getPermissionsByRole(newUser.role),
        isActive: true,
      };
      setUsers((prev) => [...prev, userToAdd]);
    },
    [],
  );

  const deleteUser = useCallback(async (id: string) => {
    const token = sessionStorage.getItem("token");
    try {
      const res = await fetch(`/api/users/${id}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token ?? ""}` },
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || "Couldn't delete the user.");
      }
    } catch (err) {
      console.error("deleteUser:", err);
      throw err;
    }
    setUsers((prev) => prev.filter((u) => u.id !== id));
  }, []);

  const toggleUserStatus = useCallback(
    async (id: string) => {
      const token = sessionStorage.getItem("token");
      // Find current state first so we can send the correct value
      const user = users.find((u) => u.id === id);
      if (!user) return;
      const newDiscontinue = user.isActive ? 1 : 0; // isActive true → discontinue=1 (deactivate)
      try {
        const res = await fetch(`/api/users/${id}`, {
          method: "PUT",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token ?? ""}`,
          },
          body: JSON.stringify({ discontinue: newDiscontinue }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || "Couldn't toggle the user status.");
        }
      } catch (err) {
        console.error("toggleUserStatus:", err);
        throw err;
      }
      setUsers((prev) =>
        prev.map((u) => (u.id === id ? { ...u, isActive: !u.isActive } : u)),
      );
    },
    [users],
  );

  // Update user page permissions - persist to DB then local state
  const updateUserPagePermissions = useCallback(
    async (userId: string, permissions: PagePermission[]) => {
      const token = sessionStorage.getItem("token");

      try {
        const res = await fetch(`/api/users/${userId}/permissions`, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token ?? ""}`,
          },
          body: JSON.stringify({ pagePermissions: permissions }),
        });

        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || "Couldn't update the permissions.");
        }
      } catch (err) {
        console.error("updateUserPagePermissions:", err);
        throw err;
      }

      // Update local state
      setUsers((prev) =>
        prev.map((user) =>
          user.id === userId ? { ...user, pagePermissions: permissions } : user,
        ),
      );

      // Update current session if self
      if (currentUser?.id === userId) {
        const updatedUser = { ...currentUser, pagePermissions: permissions };
        setCurrentUser(updatedUser);
        sessionStorage.setItem("user", JSON.stringify(updatedUser));
      }
    },
    [currentUser],
  );

  // ── PERMISSIONS ────────────────────────────────────────────────────────────
  const { canAccessPage: rawAccess, canDoAction: rawAction } =
    AuthUtils.createPermissionCheckers(currentUser);

  const canAccessPage = useCallback(
    (page: PageKey) => rawAccess(page),
    [rawAccess],
  );

  const canDoAction = useCallback(
    (page: PageKey, action: PageAction) => rawAction(page, action),
    [rawAction],
  );

  const updateCurrentUserName = useCallback((name: string) => {
    setCurrentUser((prev) => {
      if (!prev) return prev;
      const updated = {
        ...prev,
        name,
        initials: AuthUtils.getInitials(name),
      };
      sessionStorage.setItem("user", JSON.stringify(updated));
      return updated;
    });
  }, []);

  const updateCurrentUserAvatar = useCallback((avatarUrl: string | null) => {
    setCurrentUser((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, avatarUrl };
      sessionStorage.setItem("user", JSON.stringify(updated));
      return updated;
    });
  }, []);

  const updateCurrentUserShowLoginReminders = useCallback((showLoginReminders: boolean) => {
    setCurrentUser((prev) => {
      if (!prev) return prev;
      const updated = { ...prev, showLoginReminders };
      sessionStorage.setItem("user", JSON.stringify(updated));
      return updated;
    });
  }, []);

  // ── CONTEXT VALUE ──────────────────────────────────────────────────────────
  const value = useMemo(
    () => ({
      currentUser,
      allUsers: users,
      allAdmins: users.filter((u) => AuthUtils.isPrivilegedRole(u.role)),
      login,
      logout,
      resumeSession,
      addUser,
      deleteUser,
      toggleUserStatus,
      updateUserPagePermissions,
      canAccessPage,
      canDoAction,
      updateCurrentUserName,
      updateCurrentUserAvatar,
      updateCurrentUserShowLoginReminders,
    }),
    [
      currentUser,
      users,
      login,
      logout,
      resumeSession,
      addUser,
      deleteUser,
      toggleUserStatus,
      updateUserPagePermissions,
      canAccessPage,
      canDoAction,
      updateCurrentUserName,
      updateCurrentUserAvatar,
      updateCurrentUserShowLoginReminders,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
