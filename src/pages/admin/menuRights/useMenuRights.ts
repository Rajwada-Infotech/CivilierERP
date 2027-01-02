// Everything Menu Rights holds: the page definitions, who is being edited (a role or one user),
// their permissions, and the handlers that change and save them.
import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { useLeaveGuard } from "@/hooks/useOverlayBackClose";
import { usePageRights } from "@/hooks/usePageRights";
import { useAuth } from "@/contexts/AuthContext";
import { isPrivilegedRole } from "@/contexts/auth.utils";
import { getSocket } from "@/lib/socket";
import { toast } from "sonner";
import {
  getUsersForRights,
  getUserPermissions,
  getUserEffectivePermissions,
  saveUserPermissions,
  PagePermission,
} from "@/api/userApi";
import { getRolesList, getRolePermissions, saveRolePermissions } from "@/api/roleApi";
import { fetchWithAuth} from "@/lib/fetchWithAuth";
import { ALL_ACTIONS, PageAction, PageDef, ROLE_PRESETS } from "./config";
import { applyHrSet, HR_MODULE, HR_SETS, hrPage, hrToggle, withHrPages } from "./hrRights";
import { naturalCompare } from "@/lib/utils";

function sameActionSet(a: string[], b: string[]): boolean {
  const sa = new Set(a.map((x) => x.toLowerCase()));
  const sb = new Set(b.map((x) => x.toLowerCase()));
  if (sa.size !== sb.size) return false;
  for (const item of sa) {
    if (!sb.has(item)) return false;
  }
  return true;
}

/**
 * Computes the sparse per-user override payload to persist in
 * dbo.UserPageRightsJson from the user's edited effective permissions, their
 * role baseline, and any previously saved raw overrides.
 */
export function buildUserOverridePayload(
  pageDefs: Pick<PageDef, "key">[],
  effectivePermissions: PagePermission[],
  roleBaseline: PagePermission[],
  rawOverrides: PagePermission[],
): PagePermission[] {
  const effectiveMap = new Map<string, PageAction[]>();
  for (const p of effectivePermissions) {
    effectiveMap.set(String(p.page).toLowerCase(), p.actions ?? []);
  }
  const roleMap = new Map<string, PageAction[]>();
  for (const p of roleBaseline) {
    roleMap.set(String(p.page).toLowerCase(), p.actions ?? []);
  }
  const rawMap = new Map<string, PagePermission>();
  for (const p of rawOverrides) {
    rawMap.set(String(p.page).toLowerCase(), p);
  }

  const pageKeySet = new Set(pageDefs.map((p) => p.key.toLowerCase()));
  const payload: PagePermission[] = [];

  for (const def of pageDefs) {
    const key = def.key.toLowerCase();
    const currentActions = effectiveMap.get(key) ?? [];
    const roleActions = roleMap.get(key) ?? [];
    const wasOverridden = rawMap.has(key);

    if (!sameActionSet(currentActions, roleActions)) {
      // Differs from role baseline (including explicit revoke with actions: []).
      payload.push({ page: def.key as any, actions: [...currentActions] });
    } else if (wasOverridden && (currentActions.length > 0 || rawMap.get(key)?.actions?.length === 0)) {
      // Preserve an existing explicit override when untouched, a block too: the role may be given the page again later.
      payload.push({ page: def.key as any, actions: [...currentActions] });
    }
  }

  for (const entry of rawOverrides) {
    if (!pageKeySet.has(String(entry.page).toLowerCase())) {
      payload.push(entry);
    }
  }

  // Reports of the person's own bring the Reports page with them, so they don't vanish if the role is closed out of it later.
  const page = effectiveMap.get("reports") ?? [];
  const ownReports = payload.some((p) => isReportKey(p.page) && p.actions?.includes("view"));
  if (ownReports && page.includes("view") && !payload.some((p) => isReportsPage(p.page))) {
    payload.push({ page: "reports" as any, actions: [...page] });
  }

  return payload;
}

/** The reports' own rights (dbo.PageDefinitions, Module "Reports"): set on Reports Rights, not on Menu Rights. */
export const REPORTS_MODULE = "Reports";
const isReportKey = (key: unknown) => String(key).toLowerCase().startsWith("report-");
/** The Reports page itself: an ordinary page right, changed on Menu Rights and on Reports Rights alike. */
const isReportsPage = (key: unknown) => String(key).toLowerCase() === "reports";
const givesReports = (list: PagePermission[]) => list.some((p) => isReportKey(p.page) && p.actions?.includes("view"));

const byKey = (list: PagePermission[]) => new Map(list.map((p) => [String(p.page).toLowerCase(), p]));

/** The pages whose ticks were changed here. */
function changedPages(before: PagePermission[], now: PagePermission[]): Set<string> {
  const [was, is] = [byKey(before), byKey(now)];
  return new Set([...was.keys(), ...is.keys()].filter((key) => !sameActionSet(was.get(key)?.actions ?? [], is.get(key)?.actions ?? [])));
}

/** What was ticked and unticked here (before → now), put on the rights as they are at this moment. Everything else stays. */
export function applyChanges(latest: PagePermission[], before: PagePermission[], now: PagePermission[]): PagePermission[] {
  const [was, is, next] = [byKey(before), byKey(now), byKey(latest)];
  let gaveReport = false;
  for (const key of changedPages(before, now)) {
    const old = was.get(key)?.actions ?? [];
    const actions = is.get(key)?.actions ?? [];
    const added = actions.filter((a) => !old.includes(a));
    const current = next.get(key)?.actions ?? [];
    let result = actions.length === 0 ? [] : [...current.filter((a) => !old.includes(a) || actions.includes(a)), ...added.filter((a) => !current.includes(a))];
    if (added.length && actions.includes("view") && !result.includes("view")) result = ["view", ...result];
    next.set(key, { page: (is.get(key) ?? was.get(key))!.page, actions: result });
    gaveReport ||= isReportKey(key) && actions.includes("view");
  }
  const page = next.get("reports")?.actions ?? [];
  if (gaveReport && is.get("reports")?.actions.includes("view") && !page.includes("view")) next.set("reports", { page: "reports" as any, actions: ["view", ...page] });
  return [...next.values()];
}

/** The rights of a role or a person as they are at this moment. */
export async function readRights(subject: "user" | "role", id: number) {
  if (subject === "role") return { permissions: await getRolePermissions(id), roleBaseline: [] as PagePermission[], overrides: [] as PagePermission[] };
  const [effective, overrides] = await Promise.all([getUserEffectivePermissions(id), getUserPermissions(id)]);
  return { permissions: effective.rightsJson, roleBaseline: effective.roleRightsJson, overrides };
}

/** The one save of Menu Rights, Reports Rights and Post-Approval Rights. They keep one list between them, so each puts
 *  only its own changes on the latest list and can't undo what another screen or admin saved meanwhile. */
export async function saveRights(subject: "user" | "role", id: number, pageDefs: Pick<PageDef, "key">[], before: PagePermission[], now: PagePermission[]) {
  const latest = await readRights(subject, id);
  const permissions = applyChanges(latest.permissions, before, now);
  if (subject === "role") {
    await saveRolePermissions(id, permissions);
    return { ...latest, permissions };
  }
  // A page set back to what the role gives follows the role again: no copy of it is kept on the person, or later changes
  // to the role would pass them by. The Reports page goes with their reports.
  const changed = changedPages(before, now);
  if ([...changed].some(isReportKey)) changed.add("reports");
  const overrides = buildUserOverridePayload(pageDefs, permissions, latest.roleBaseline, latest.overrides.filter((p) => !changed.has(String(p.page).toLowerCase())));
  await saveUserPermissions(id, overrides);
  return { ...latest, permissions, overrides };
}

/** Menu Rights and, with "reports", Reports Rights. Both read and save the same rights; each shows and changes its own rows. */
export function useMenuRights(kind: "menu" | "reports" = "menu") {
  const onReports = kind === "reports";
  const rights = usePageRights("menu-rights");
  // ── Page definitions — now fetched from DB ──────────────────────────────────
  const [allDefs, setPageDefs] = useState<PageDef[]>([]);
  // Reports are listed by the section they have on the Reports page.
  const pageDefs = useMemo(
    () => (onReports ? allDefs.filter((d) => d.module === REPORTS_MODULE).map((d) => ({ ...d, module: d.group })) : allDefs.filter((d) => d.module !== REPORTS_MODULE)),
    [allDefs, onReports],
  );
  const [loadingDefs, setLoadingDefs] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const loadDefs = () => {
      fetchWithAuth("/api/page-definitions")
        .then((res) => {
          if (!res.ok) throw new Error("fetch failed");
          return res.json().catch(() => ({}));
        })
        .then((json) => {
          if (!cancelled) setPageDefs(withHrPages(json.data ?? []));
        })
        .catch(() => {
          if (!cancelled) toast.error("Couldn't load the page definitions.");
        })
        .finally(() => {
          if (!cancelled) setLoadingDefs(false);
        });
    };
    loadDefs();
    const socket = getSocket();
    socket?.on("page-definitions:updated", loadDefs);
    return () => {
      cancelled = true;
      socket?.off("page-definitions:updated", loadDefs);
    };
  }, []);

  // ── Subject mode: edit a Role's baseline, or a specific user's overrides ────
  // The per-user override endpoints (backend/routes/userRights.js) are hard-restricted to admin/super_admin/dba, with
  // no page-scoping, so a non-admin-tier menu-rights grant (marketing_head's, which replaced the retired SA Role
  // Master) covers only the Role-wise baseline — that one is page-scoped (backend/routes/roles.js checkPermission).
  type Subject = "user" | "role";
  const { currentUser } = useAuth();
  const isAdminTier = isPrivilegedRole(currentUser?.role);
  const [subject, setSubject] = useState<Subject>(isAdminTier ? "user" : "role");

  const [users, setUsers] = useState<
    { id: number; name: string; role: string }[]
  >([]);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [userSearch, setUserSearch] = useState("");

  const [roles, setRoles] = useState<{ RId: number; RName: string }[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<number | null>(null);
  const [roleDropdownOpen, setRoleDropdownOpen] = useState(false);
  const [roleSearch, setRoleSearch] = useState("");
  const [loadingRoles, setLoadingRoles] = useState(true);

  const [pageSearch, setPageSearch] = useState("");
  const [moduleFilter, setModuleFilter] = useState<string>("All");
  const [permissions, setPermissions] = useState<PagePermission[]>([]);
  const [roleBaseline, setRoleBaseline] = useState<PagePermission[]>([]);
  const [rawUserOverrides, setRawUserOverrides] = useState<PagePermission[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingPerms, setLoadingPerms] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  // Load users — not for a non-admin-tier user: GET /api/user-rights/users refuses them whatever their page rights.
  useEffect(() => {
    if (!isAdminTier) { setLoadingUsers(false); return; }
    getUsersForRights()
      .then(setUsers)
      .catch(() => toast.error("Couldn't load the users."))
      .finally(() => setLoadingUsers(false));
  }, [isAdminTier]);

  // Load roles
  useEffect(() => {
    getRolesList()
      .then(setRoles)
      .catch(() => toast.error("Couldn't load the roles."))
      .finally(() => setLoadingRoles(false));
  }, []);

  const selectedUser = users.find((u) => u.id === selectedUserId);
  const selectedRole = roles.find((r) => r.RId === selectedRoleId);

  const show = useCallback((data: Awaited<ReturnType<typeof readRights>>) => {
    setPermissions(data.permissions);
    setRoleBaseline(data.roleBaseline);
    setRawUserOverrides(data.overrides);
  }, []);

  const leaveUnsaved = useLeaveGuard(dirty);

  // Back on this tab with nothing unsaved: show what another tab or admin saved meanwhile.
  const shown = useRef(permissions);
  shown.current = permissions;
  useEffect(() => {
    const id = subject === "user" ? selectedUserId : selectedRoleId;
    if (!id || dirty || loadingPerms) return;
    let gone = false;
    const refresh = () => {
      const asOf = shown.current;
      readRights(subject, id).then((data) => { if (!gone && shown.current === asOf) show(data); }, () => {});
    };
    window.addEventListener("focus", refresh);
    return () => {
      gone = true;
      window.removeEventListener("focus", refresh);
    };
  }, [subject, selectedUserId, selectedRoleId, dirty, loadingPerms, show]);

  // Switching subject mode clears the other mode's selection so state can't
  // leak between "editing Sourav" and "editing Account's Head".
  const switchSubject = useCallback((next: Subject) => {
    setSubject(next);
    setSelectedUserId(null);
    setSelectedRoleId(null);
    setPermissions([]);
    setRoleBaseline([]);
    setRawUserOverrides([]);
    setDirty(false);
  }, []);

  // Load permissions when a user is selected (user mode).
  // Loads effective permissions (role baseline + personal overrides) so the grid
  // reflects everything the user can actually access, alongside the raw role
  // baseline & personal overrides so unchecking a role-granted page saves an
  // explicit empty-actions revoke rather than silently falling back to the role.
  useEffect(() => {
    if (subject !== "user" || !selectedUserId) return;
    let cancelled = false;
    setLoadingPerms(true);
    setDirty(false);
    readRights("user", selectedUserId)
      .then((data) => {
        if (!cancelled) show(data);
      })
      .catch(() => {
        if (cancelled) return;
        toast.error("Couldn't load the permissions.");
        setPermissions([]);
        setRoleBaseline([]);
        setRawUserOverrides([]);
        setSelectedUserId(null); // not an empty list to tick on: nothing is known about them
      })
      .finally(() => {
        if (!cancelled) setLoadingPerms(false);
      });
    return () => {
      cancelled = true;
    };
  }, [subject, selectedUserId]);

  // Load permissions when a role is selected (role mode)
  useEffect(() => {
    if (subject !== "role" || !selectedRoleId) return;
    let cancelled = false;
    setLoadingPerms(true);
    setDirty(false);
    readRights("role", selectedRoleId)
      .then((data) => {
        if (!cancelled) show(data);
      })
      .catch(() => {
        if (!cancelled) {
          toast.error("Couldn't load the role permissions.");
          setPermissions([]);
          setSelectedRoleId(null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingPerms(false);
      });
    return () => {
      cancelled = true;
    };
  }, [subject, selectedRoleId]);

  const dropdownRef = useRef<HTMLDivElement>(null);
  const roleDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
        setUserSearch("");
      }
      if (
        roleDropdownRef.current &&
        !roleDropdownRef.current.contains(e.target as Node)
      ) {
        setRoleDropdownOpen(false);
        setRoleSearch("");
      }
    };
    if (dropdownOpen || roleDropdownOpen)
      document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [dropdownOpen, roleDropdownOpen]);

  // ── Filtering ──────────────────────────────────────────────────────────────
  const modules = useMemo(
    () => ["All", ...Array.from(new Set(pageDefs.map((p) => p.module)))],
    [pageDefs],
  );

  const filteredPages = useMemo(
    () =>
      pageDefs.filter((p) => {
        const matchModule = moduleFilter === "All" || p.module === moduleFilter;
        const matchSearch =
          !pageSearch ||
          p.label.toLowerCase().includes(pageSearch.toLowerCase()) ||
          p.storedLabel?.toLowerCase().includes(pageSearch.toLowerCase()) ||
          (p.section ?? p.group).toLowerCase().includes(pageSearch.toLowerCase());
        return matchModule && matchSearch;
      }),
    [pageDefs, moduleFilter, pageSearch],
  );

  // Three tiers, in this fixed order: Dashboards (every module's dashboard,
  // together), Setup (every module's setup/master pages, together — "Setup"
  // matches the exact label TopNavbar's own Setup dropdown uses), then every
  // other page grouped by its own module as before. Putting the two
  // cross-module tiers first means granting "every dashboard" or "every
  // setup page" is one scroll, not a hunt through each module in turn.
  const TIER_ORDER = ["Dashboards", "Setup"];
  const groupedPages = useMemo(() => {
    const groups: Record<string, PageDef[]> = {};
    filteredPages.forEach((p) => {
      if (!groups[p.group]) groups[p.group] = [];
      groups[p.group].push(p);
    });
    const entries = Object.entries(groups);
    if (moduleFilter === HR_MODULE) return entries; // already in the order of the HR menu
    entries.sort(([a], [b]) => {
      const ai = TIER_ORDER.indexOf(a);
      const bi = TIER_ORDER.indexOf(b);
      if (ai !== -1 || bi !== -1) return (ai === -1 ? TIER_ORDER.length : ai) - (bi === -1 ? TIER_ORDER.length : bi);
      return naturalCompare(a, b);
    });
    return entries;
  }, [filteredPages, moduleFilter]);

  // Only the columns that some page on the list offers.
  const shownActions = useMemo(
    () => ALL_ACTIONS.filter((a) => filteredPages.some((p) => p.actions.includes(a.key))),
    [filteredPages],
  );

  const filteredUsers = useMemo(
    () =>
      users.filter((u) =>
        u.name.toLowerCase().includes(userSearch.toLowerCase()),
      ),
    [users, userSearch],
  );

  const filteredRoles = useMemo(
    () =>
      roles.filter((r) =>
        r.RName.toLowerCase().includes(roleSearch.toLowerCase()),
      ),
    [roles, roleSearch],
  );

  // ── Permission helpers ─────────────────────────────────────────────────────
  const roleBaselineMap = useMemo(() => {
    const map = new Map<string, PageAction[]>();
    for (const p of roleBaseline) {
      map.set(String(p.page).toLowerCase(), p.actions ?? []);
    }
    return map;
  }, [roleBaseline]);

  const getPermForPage = useCallback(
    (pageKey: string) => {
      const target = pageKey.toLowerCase();
      return permissions.find((p) => String(p.page).toLowerCase() === target);
    },
    [permissions],
  );
  const isChecked = useCallback(
    (pageKey: string, action: PageAction) =>
      getPermForPage(pageKey)?.actions.includes(action) ?? false,
    [getPermForPage],
  );

  // Everything a page offers, keeping what the role holds beyond that, so a full page still counts as "from role".
  const everyAction = useCallback(
    (pageKey: string, offered: PageAction[]): PageAction[] =>
      hrPage(pageKey) ? [...new Set([...offered, ...(roleBaselineMap.get(pageKey.toLowerCase()) ?? [])])] : [...offered],
    [roleBaselineMap],
  );

  const getPageOrigin = useCallback(
    (pageKey: string): "role" | "custom" | "revoked" | null => {
      if (subject !== "user") return null;
      const current = getPermForPage(pageKey)?.actions ?? [];
      const role = roleBaselineMap.get(pageKey.toLowerCase()) ?? [];
      if (role.length > 0 && current.length === 0) return "revoked";
      if (!sameActionSet(current, role)) return "custom";
      if (role.length > 0) return "role";
      return null;
    },
    [subject, getPermForPage, roleBaselineMap],
  );

  const togglePermission = useCallback(
    (pageKey: string, action: PageAction) => {
      if (!rights.canEdit) return;
      setDirty(true);
      setPermissions((prev) => {
        const target = pageKey.toLowerCase();
        const idx = prev.findIndex((p) => String(p.page).toLowerCase() === target);
        const current = idx >= 0 ? [...prev[idx].actions] : [];
        const newActions = hrPage(pageKey) ? hrToggle(pageKey, current, action) : current.includes(action)
          ? current.filter((a) => a !== action)
          : [...current, action];
        const newPerm: PagePermission = {
          page: pageKey as any,
          actions: newActions,
        };
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = newPerm;
          return copy;
        }
        return [...prev, newPerm];
      });
    },
    [rights.canEdit],
  );

  const toggleAllForPage = useCallback(
    (pageKey: string, availableActions: PageAction[]) => {
      if (!rights.canEdit) return;
      setDirty(true);
      setPermissions((prev) => {
        const target = pageKey.toLowerCase();
        const idx = prev.findIndex((p) => String(p.page).toLowerCase() === target);
        const current = idx >= 0 ? prev[idx].actions : [];
        const allChecked = availableActions.every((a) => current.includes(a));
        const newActions = allChecked ? [] : everyAction(pageKey, availableActions);
        const newPerm: PagePermission = {
          page: pageKey as any,
          actions: newActions,
        };
        if (idx >= 0) {
          const copy = [...prev];
          copy[idx] = newPerm;
          return copy;
        }
        return [...prev, newPerm];
      });
    },
    [rights.canEdit, everyAction],
  );

  // What was last loaded or saved, so the tree can say which sections have unsaved changes.
  const [saved, setSaved] = useState<PagePermission[]>([]);
  useEffect(() => {
    if (!dirty && !loadingPerms) setSaved(permissions);
  }, [dirty, loadingPerms, permissions]);
  const isSaved = useCallback(
    (pageKey: string, action: PageAction) => saved.some((p) => String(p.page).toLowerCase() === pageKey.toLowerCase() && p.actions.includes(action)),
    [saved],
  );

  /** Gives each of these reports exactly these actions, in one change. Giving a report opens the Reports page with it;
   *  taking the last one away again leaves the page as it was saved. */
  const setReports = useCallback(
    (rows: { page: string; actions: PageAction[] }[]) => {
      if (!rights.canEdit || rows.length === 0) return;
      setDirty(true);
      setPermissions((prev) => {
        const next = new Map(prev.map((p) => [String(p.page).toLowerCase(), p]));
        for (const row of rows) {
          const key = row.page.toLowerCase();
          if (!sameActionSet(next.get(key)?.actions ?? [], row.actions)) next.set(key, { page: row.page as any, actions: row.actions });
        }
        const page = next.get("reports")?.actions ?? [];
        if (rows.some((row) => row.actions.includes("view"))) {
          if (!page.includes("view")) next.set("reports", { page: "reports" as any, actions: ["view", ...page] });
        } else if (!givesReports([...next.values()]) && !isSaved("reports", "view") && page.includes("view")) {
          next.set("reports", { page: "reports" as any, actions: page.filter((a) => a !== "view") });
        }
        return [...next.values()];
      });
    },
    [rights.canEdit, isSaved],
  );

  /** Puts back an earlier state of this screen's ticks: undo, redo and discard. The other pages stay as they are now. */
  const restore = useCallback((earlier: PagePermission[]) => {
    const mine = (p: PagePermission) => isReportKey(p.page) || isReportsPage(p.page);
    const next = earlier === saved ? saved : [...permissions.filter((p) => !mine(p)), ...earlier.filter(mine)];
    setPermissions(next);
    setDirty(next !== saved);
  }, [saved, permissions]);

  /** Whether the person's role gives this. */
  const inRole = useCallback(
    (pageKey: string, action: PageAction) => roleBaselineMap.get(pageKey.toLowerCase())?.includes(action) ?? false,
    [roleBaselineMap],
  );

  // ── Apply preset ───────────────────────────────────────────────────────────
  const applyPreset = useCallback(
    (presetKey: string) => {
      if (!rights.canEdit) return;
      const preset = ROLE_PRESETS[presetKey];
      if (!preset) return;
      setDirty(true);
      // "viewer" preset uses all currently-loaded page defs
      const targetPages =
        preset.pages.length > 0 ? preset.pages : pageDefs.map((p) => p.key);
      const newPerms: PagePermission[] = targetPages
        .map((pageKey) => {
          const pageDef = pageDefs.find((p) => p.key === pageKey);
          if (!pageDef) return null;
          const allowedActions = preset.actions.filter((a) =>
            pageDef.actions.includes(a),
          );
          return { page: pageKey as any, actions: allowedActions };
        })
        .filter(Boolean) as PagePermission[];
      // A preset is about the pages: the reports already given stay, and so does the page they are on.
      setPermissions((prev) => {
        const keepPage = givesReports(prev) && !newPerms.some((p) => isReportsPage(p.page));
        return [...prev.filter((p) => isReportKey(p.page) || (keepPage && isReportsPage(p.page))), ...newPerms];
      });
      toast.success(`Applied ${preset.label} preset`);
    },
    [pageDefs, rights.canEdit],
  );

  /** A ready-made HR & Payroll set: changes the HR & Payroll pages only. */
  const applyHrPreset = useCallback(
    (set: (typeof HR_SETS)[number]) => {
      if (!rights.canEdit) return;
      setDirty(true);
      setPermissions((prev) => applyHrSet(prev, set, pageDefs));
      toast.success(`${set.label} applied to HR & Payroll. Check the ticks, then save.`);
    },
    [pageDefs, rights.canEdit],
  );

  // ── Toggle entire group ─────────────────────────────────────────────────────
  const toggleGroup = useCallback(
    (groupPages: PageDef[]) => {
      if (!rights.canEdit) return;
      setDirty(true);
      const allFullyChecked = groupPages.every((p) =>
        p.actions.every((a) => isChecked(p.key, a)),
      );
      setPermissions((prev) => {
        const keys = new Set(groupPages.map((p) => p.key.toLowerCase()));
        const filtered = prev.filter((p) => !keys.has(String(p.page).toLowerCase()));
        if (allFullyChecked) return filtered;
        const newPerms: PagePermission[] = groupPages.map((p) => ({
          page: p.key as any,
          actions: everyAction(p.key, p.actions),
        }));
        return [...filtered, ...newPerms];
      });
    },
    [isChecked, rights.canEdit, everyAction],
  );

  // ── Save ───────────────────────────────────────────────────────────────────
  const handleSave = useCallback(async () => {
    const id = subject === "user" ? selectedUserId : selectedRoleId;
    if (!rights.canEdit || !id) return;
    setSaving(true);
    try {
      show(await saveRights(subject, id, allDefs, saved, permissions));
      toast.success(subject === "user" ? "Permissions saved" : "Role permissions saved — every user with this role gets these rights immediately");
      setDirty(false);
    } catch {
      toast.error(subject === "user" ? "Couldn't save the permissions." : "Couldn't save the role permissions.");
    } finally {
      setSaving(false);
    }
  }, [rights.canEdit, subject, selectedUserId, selectedRoleId, permissions, saved, allDefs, show]);

  const handleFollowRole = useCallback(async () => {
    if (!rights.canEdit || subject !== "user" || !selectedUserId) return;
    setSaving(true);
    try {
      const { roleBaseline, overrides } = await readRights("user", selectedUserId);
      // Only this screen's rows go back to the role; the other screen's stay as they were saved. The Reports page is on
      // both, and stays while the person keeps reports of their own.
      const keepPage = !onReports && givesReports(overrides);
      const kept = overrides.filter((p) => (isReportsPage(p.page) ? keepPage : isReportKey(p.page) !== onReports));
      const keptKeys = new Set(kept.map((p) => String(p.page).toLowerCase()));
      await saveUserPermissions(selectedUserId, kept);
      show({ permissions: [...kept, ...roleBaseline.filter((p) => !keptKeys.has(String(p.page).toLowerCase())).map((p) => ({ ...p, actions: [...(p.actions ?? [])] }))], roleBaseline, overrides: kept });
      toast.success("Reverted user to role baseline");
      setDirty(false);
    } catch {
      toast.error("Couldn't reset user permissions to role baseline.");
    } finally {
      setSaving(false);
    }
  }, [rights.canEdit, subject, selectedUserId, onReports, show]);

  const hasUserOverrides = subject === "user" && (rawUserOverrides.some((p) => isReportKey(p.page) === onReports || isReportsPage(p.page)) || dirty);
  const hasSubjectSelected = subject === "user" ? !!selectedUser : !!selectedRole;

  // ── Stats ──────────────────────────────────────────────────────────────────
  const stats = useMemo(() => {
    const defMap = new Map(
      pageDefs.map((p) => [p.key.toLowerCase(), new Set(p.actions)]),
    );
    let pagesGranted = 0;
    let actionsGranted = 0;
    for (const perm of permissions) {
      const allowedActions = defMap.get(String(perm.page).toLowerCase());
      if (!allowedActions) continue;
      const valid = (perm.actions ?? []).filter((a) => allowedActions.has(a));
      if (valid.length > 0) {
        pagesGranted += 1;
        actionsGranted += valid.length;
      }
    }
    return {
      pagesGranted,
      total: pageDefs.length,
      actionsGranted,
    };
  }, [permissions, pageDefs]);

  return {
    onReports,
    isSaved,
    saved,
    setReports,
    restore,
    inRole,
    noun: onReports ? "report" : "page",
    rights,
    isAdminTier,
    pageDefs,
    setPageDefs,
    loadingDefs,
    setLoadingDefs,
    subject,
    setSubject,
    users,
    setUsers,
    selectedUserId,
    setSelectedUserId,
    dropdownOpen,
    setDropdownOpen,
    userSearch,
    setUserSearch,
    roles,
    setRoles,
    selectedRoleId,
    setSelectedRoleId,
    roleDropdownOpen,
    setRoleDropdownOpen,
    roleSearch,
    setRoleSearch,
    loadingRoles,
    setLoadingRoles,
    pageSearch,
    setPageSearch,
    moduleFilter,
    setModuleFilter,
    permissions,
    setPermissions,
    loadingUsers,
    setLoadingUsers,
    loadingPerms,
    setLoadingPerms,
    saving,
    setSaving,
    dirty,
    setDirty,
    selectedUser,
    selectedRole,
    switchSubject,
    leaveUnsaved,
    dropdownRef,
    roleDropdownRef,
    modules,
    filteredPages,
    TIER_ORDER,
    groupedPages,
    filteredUsers,
    filteredRoles,
    getPermForPage,
    isChecked,
    getPageOrigin,
    togglePermission,
    toggleAllForPage,
    applyPreset,
    applyHrPreset,
    shownActions,
    toggleGroup,
    handleSave,
    handleFollowRole,
    hasUserOverrides,
    hasSubjectSelected,
    stats,
  };
}

export type MenuRightsState = ReturnType<typeof useMenuRights>;
