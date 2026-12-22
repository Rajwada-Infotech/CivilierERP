import React, { useState, useMemo, useCallback, useEffect, useRef } from "react";
import {
  Search,
  Save,
  ChevronDown,
  Check,
  Loader2,
} from "lucide-react";
import { Breadcrumbs } from "@/components/Breadcrumbs";
import { usePageRights } from "@/hooks/usePageRights";
import { SheetShell } from "@/components/sheet/Sheet";
import { KEY_LINE } from "@/components/sheet/sheetParts";
import { isPrivilegedRole, isSuperAdminRole } from "@/contexts/auth.utils";
import type { NavItem } from "@/components/layout/sidebars/SidebarPrimitives";
import { buildFinanceNavItems } from "@/components/layout/sidebars/FinanceSidebar";
import { materialNavItems } from "@/components/layout/sidebars/MaterialSidebar";
import { engineeringNavItems } from "@/components/layout/sidebars/EngineeringSidebar";
import { toast } from "sonner";
import {
  getUsersForRights,
  getUserPermissions,
  getUserEffectivePermissions,
  saveUserPermissions,
  PagePermission,
} from "@/api/userApi";
import { buildUserOverridePayload } from "./menuRights/useMenuRights";
import type { PageAction } from "@/contexts/types";
import {
  getRolesList,
  getRolePermissions,
  saveRolePermissions,
} from "@/api/roleApi";
import { fetchWithAuth} from "@/lib/fetchWithAuth";
import { getSocket } from "@/lib/socket";

// ─── TYPES ───────────────────────────────────────────────────────────────────
interface PageDef {
  key: string;
  label: string;
  group: string;
  module: string;
  actions: string[];
}

/**
 * "post-approval" on a document's page lets a role or person edit that document after it has been approved; the edit
 * sends it back for approval and reverses its ledger entry. It is the same right as Menu Rights' Post-Approval column
 * (same page keys, same store), and every document listed here checks it on save (permissions.js postApprovalRefusal /
 * resolveAllowPostApproval). The super admin always has it; everyone else, admins and DBAs included, needs it turned on
 * here. It adds to the page's Edit right and does nothing without it.
 */
const POST_APPROVAL_ACTION: PageAction = "post-approval";

const sidebarPages = (items: NavItem[]): { key: string; label: string }[] =>
  items.flatMap((i) => [...(i.pageKey ? [{ key: i.pageKey, label: i.label }] : []), ...sidebarPages((i.children ?? []) as NavItem[])]);
const SIDEBARS = [
  { module: "Finance", keys: sidebarPages(buildFinanceNavItems(0)) },
  { module: "Material", keys: sidebarPages(materialNavItems) },
  { module: "Engineering", keys: sidebarPages(engineeringNavItems) },
];

const LBL = "font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.12em] text-muted-foreground";
const HEAD = "font-heading text-[0.6875rem] font-bold uppercase tracking-[0.14em] text-foreground";
const RULE = "1px solid hsl(var(--foreground))";
const TAG = "inline-flex items-center font-heading text-[0.5625rem] font-semibold uppercase tracking-[0.1em] px-1.5 py-0.5 border whitespace-nowrap";

// ─── COMPONENT ────────────────────────────────────────────────────────────────
export default function PostApprovalRights() {
  const rights = usePageRights("post-approval-rights");
  const [pageDefs, setPageDefs] = useState<PageDef[]>([]);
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
          if (!cancelled) setPageDefs(json.data ?? []);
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

  const eligiblePages = useMemo(() => pageDefs.filter((p) => p.actions.includes(POST_APPROVAL_ACTION)), [pageDefs]);
  // Under their modules, in the order and with the names each module's own sidebar gives them.
  const modules = useMemo(() => {
    const listed = new Map(
      eligiblePages.map((p) => [p.key, p]),
    );
    const groups = SIDEBARS.map(({ module, keys }) => ({
      module,
      pages: keys.flatMap(({ key, label }) => {
        const p = listed.get(key);
        listed.delete(key);
        return p ? [{ ...p, label }] : [];
      }),
    }));
    // A page given the action in Page Definitions but not on these sidebars still shows, under its own module.
    for (const p of listed.values()) {
      const g = groups.find((x) => x.module === p.module);
      if (g) g.pages.push(p);
      else groups.push({ module: p.module, pages: [p] });
    }
    return groups.filter((g) => g.pages.length > 0);
  }, [eligiblePages]);

  // ── Subject mode: edit a Role's baseline, or a specific user's overrides ────
  type Subject = "user" | "role";
  const [subject, setSubject] = useState<Subject>("user");

  const [users, setUsers] = useState<{ id: number; name: string; role: string }[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [userSearch, setUserSearch] = useState("");

  const [roles, setRoles] = useState<{ RId: number; RName: string }[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<number | null>(null);
  const [roleDropdownOpen, setRoleDropdownOpen] = useState(false);
  const [roleSearch, setRoleSearch] = useState("");
  const [loadingRoles, setLoadingRoles] = useState(true);

  // Full effective permission set for the selected subject — every page/action,
  // not just the post-approval-eligible ones. In user mode we also track the
  // role baseline and raw overrides so toggling post-approval preserves all
  // existing role/user actions on that page and saves sparse overrides cleanly.
  const [permissions, setPermissions] = useState<PagePermission[]>([]);
  const [roleBaseline, setRoleBaseline] = useState<PagePermission[]>([]);
  const [rawUserOverrides, setRawUserOverrides] = useState<PagePermission[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [loadingPerms, setLoadingPerms] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    getUsersForRights(true)
      .then(setUsers)
      .catch(() => toast.error("Couldn't load the users."))
      .finally(() => setLoadingUsers(false));
  }, []);

  useEffect(() => {
    getRolesList()
      .then(setRoles)
      .catch(() => toast.error("Couldn't load the roles."))
      .finally(() => setLoadingRoles(false));
  }, []);

  const selectedUser = users.find((u) => u.id === selectedUserId);
  const selectedRole = roles.find((r) => r.RId === selectedRoleId);
  const hasSubjectSelected = subject === "user" ? !!selectedUser : !!selectedRole;

  const switchSubject = useCallback((next: Subject) => {
    setSubject(next);
    setSelectedUserId(null);
    setSelectedRoleId(null);
    setPermissions([]);
    setRoleBaseline([]);
    setRawUserOverrides([]);
    setDirty(false);
  }, []);

  useEffect(() => {
    if (subject !== "user" || !selectedUserId) return;
    let cancelled = false;
    setLoadingPerms(true);
    setDirty(false);
    Promise.all([
      getUserEffectivePermissions(selectedUserId),
      getUserPermissions(selectedUserId),
    ])
      .then(([effective, overrides]) => {
        if (cancelled) return;
        setPermissions(effective.rightsJson);
        setRoleBaseline(effective.roleRightsJson);
        setRawUserOverrides(overrides);
      })
      .catch(() => {
        if (cancelled) return;
        toast.error("Couldn't load the permissions.");
        setPermissions([]);
        setRoleBaseline([]);
        setRawUserOverrides([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingPerms(false);
      });
    return () => {
      cancelled = true;
    };
  }, [subject, selectedUserId]);

  useEffect(() => {
    if (subject !== "role" || !selectedRoleId) return;
    let cancelled = false;
    setLoadingPerms(true);
    setDirty(false);
    getRolePermissions(selectedRoleId)
      .then((data) => {
        if (!cancelled) setPermissions(data);
      })
      .catch(() => {
        if (!cancelled) {
          toast.error("Couldn't load the role permissions.");
          setPermissions([]);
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
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
        setUserSearch("");
      }
      if (roleDropdownRef.current && !roleDropdownRef.current.contains(e.target as Node)) {
        setRoleDropdownOpen(false);
        setRoleSearch("");
      }
    };
    if (dropdownOpen || roleDropdownOpen) document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [dropdownOpen, roleDropdownOpen]);

  const filteredUsers = useMemo(
    () => users.filter((u) => u.name.toLowerCase().includes(userSearch.toLowerCase())),
    [users, userSearch],
  );
  const filteredRoles = useMemo(
    () => roles.filter((r) => r.RName.toLowerCase().includes(roleSearch.toLowerCase())),
    [roles, roleSearch],
  );

  const roleBaselineMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const p of roleBaseline) {
      map.set(String(p.page).toLowerCase(), p.actions ?? []);
    }
    return map;
  }, [roleBaseline]);

  const isGranted = (pageKey: string) => {
    const target = pageKey.toLowerCase();
    return (
      permissions
        .find((p) => String(p.page).toLowerCase() === target)
        ?.actions.includes(POST_APPROVAL_ACTION) ?? false
    );
  };

  const subjectRole = subject === "user" ? selectedUser?.role : selectedRole?.RName;
  // Admins and DBAs have Edit on every page without it being given.
  const hasEdit = (pageKey: string) =>
    isPrivilegedRole(subjectRole) ||
    permissions.find((p) => String(p.page).toLowerCase() === pageKey.toLowerCase())?.actions.includes("edit") === true;

  // The super admin holds every right; there is nothing to switch.
  const alwaysAllowed = isSuperAdminRole(subjectRole);

  const getOrigin = (pageKey: string): "role" | "custom" | "revoked" | null => {
    if (subject !== "user") return null;
    const target = pageKey.toLowerCase();
    const roleHas = (roleBaselineMap.get(target) ?? []).includes(POST_APPROVAL_ACTION);
    const userHas = isGranted(pageKey);
    if (roleHas && !userHas) return "revoked";
    if (!roleHas && userHas) return "custom";
    if (roleHas && userHas) return "role";
    return null;
  };

  const setGranted = useCallback((pageKeys: string[], on: boolean) => {
    if (!rights.canEdit) return;
    setDirty(true);
    setPermissions((prev) => {
      const next = [...prev];
      for (const key of pageKeys) {
        const idx = next.findIndex((p) => String(p.page).toLowerCase() === key.toLowerCase());
        const others = (idx >= 0 ? next[idx].actions : []).filter((a) => a !== POST_APPROVAL_ACTION);
        const perm: PagePermission = { page: key as PagePermission["page"], actions: on ? [...others, POST_APPROVAL_ACTION] : others };
        if (idx >= 0) next[idx] = perm;
        else next.push(perm);
      }
      return next;
    });
  }, [rights.canEdit]);

  const leaveUnsaved = () => !dirty || window.confirm("The changes here aren't saved. Leave without saving?");

  const handleSave = useCallback(async () => {
    if (!rights.canEdit) return;
    if (subject === "user") {
      if (!selectedUserId) return;
      setSaving(true);
      try {
        const payload = buildUserOverridePayload(
          pageDefs,
          permissions,
          roleBaseline,
          rawUserOverrides,
        );
        await saveUserPermissions(selectedUserId, payload);
        setRawUserOverrides(payload);
        toast.success("Post-approval rights saved");
        setDirty(false);
      } catch {
        toast.error("Couldn't save the post-approval rights.");
      } finally {
        setSaving(false);
      }
      return;
    }
    if (!selectedRoleId) return;
    setSaving(true);
    try {
      await saveRolePermissions(selectedRoleId, permissions);
      toast.success("Post-approval rights saved — every user with this role gets this immediately");
      setDirty(false);
    } catch {
      toast.error("Couldn't save the post-approval rights.");
    } finally {
      setSaving(false);
    }
  }, [rights.canEdit, subject, selectedUserId, selectedRoleId, permissions, pageDefs, roleBaseline, rawUserOverrides]);

  const grantedCount = eligiblePages.filter((p) => alwaysAllowed || isGranted(p.key)).length;

  // One searchable picker, used for both users and roles.
  const picker = (opts: {
    ref: React.RefObject<HTMLDivElement>;
    open: boolean;
    setOpen: (o: boolean) => void;
    label: string;
    placeholder: string;
    search: string;
    setSearch: (s: string) => void;
    tag?: string;
    items: { id: number; name: string; sub?: string }[];
    selectedId: number | null;
    onPick: (id: number) => void;
    empty: string;
  }) => (
    <div className="relative w-full max-w-sm" ref={opts.ref}>
      <button
        onClick={() => opts.setOpen(!opts.open)}
        className="w-full h-10 flex items-center justify-between gap-2 px-3 border border-foreground/40 hover:border-foreground bg-card text-sm transition-colors"
        aria-expanded={opts.open}
      >
        <span className={opts.label ? "text-foreground font-medium truncate" : "text-muted-foreground"}>{opts.label || opts.placeholder}</span>
        <span className="flex items-center gap-2 shrink-0">
          {opts.tag && <span className={`${TAG} text-foreground border-foreground/40 capitalize`}>{opts.tag}</span>}
          <ChevronDown size={14} className={`text-muted-foreground transition-transform duration-200 ${opts.open ? "rotate-180" : ""}`} />
        </span>
      </button>
      {opts.open && (
        <div className="absolute z-50 mt-1 w-full border border-foreground bg-card overflow-hidden" style={{ boxShadow: "5px 5px 0 hsl(var(--foreground) / 0.12)" }}>
          <div className="p-2" style={{ borderBottom: RULE }}>
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <input
                autoFocus
                placeholder="Search…"
                value={opts.search}
                onChange={(e) => opts.setSearch(e.target.value)}
                className="w-full h-8 pl-8 pr-3 text-sm bg-card border border-foreground/40 focus:border-foreground text-foreground placeholder:text-muted-foreground/60 focus:outline-none"
              />
            </div>
          </div>
          <ul className="max-h-60 overflow-auto">
            {opts.items.length === 0 ? (
              <li className="px-4 py-3 text-sm text-muted-foreground text-center">{opts.empty}</li>
            ) : (
              opts.items.map((it) => (
                <li key={it.id}>
                  <button
                    onClick={() => opts.onPick(it.id)}
                    className={`w-full px-3 py-2 text-left flex justify-between items-center border-b border-foreground/10 last:border-0 transition-colors ${
                      opts.selectedId === it.id ? "bg-primary/10" : "hover:bg-primary/5"
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-medium text-foreground truncate">{it.name}</span>
                      {it.sub && <span className="block text-xs text-muted-foreground capitalize">{it.sub}</span>}
                    </span>
                    {opts.selectedId === it.id && <Check size={14} className="text-foreground shrink-0" />}
                  </button>
                </li>
              ))
            )}
          </ul>
        </div>
      )}
    </div>
  );

  return (
    <>
      <Breadcrumbs items={[{ label: "Admin" }, { label: "Post Approval Rights" }]} />

      <SheetShell
        eyebrow="CivilierERP · Approvals"
        title="Post-approval rights"
        subtitle="Who may edit a document after it has been approved. An edited document goes back for approval."
      >
        <div className="bg-card relative" style={{ border: RULE, zIndex: 40 }}>
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" style={{ borderBottom: RULE }}>
            <span className={HEAD}>{subject === "user" ? "Choose a person" : "Choose a role"}</span>
            <div className="inline-flex items-stretch border border-foreground">
              {([["role", "By role"], ["user", "By person"]] as const).map(([key, label], i) => (
                <button
                  key={key}
                  onClick={() => { if (leaveUnsaved()) switchSubject(key); }}
                  aria-pressed={subject === key}
                  className={`h-8 px-3 font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] transition-colors ${i ? "border-l border-foreground" : ""} ${
                    subject === key ? "bg-foreground text-card" : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          <div className="px-4 py-4 space-y-3">
            {subject === "role" ? (
              <p className="text-xs text-muted-foreground max-w-prose">
                Everyone with this role gets what is turned on here, unless it has been set differently for them by name.
              </p>
            ) : (
              <p className="text-xs text-muted-foreground max-w-prose">
                What this person has from their role, plus anything set for them by name. Changes here apply to this person only.
              </p>
            )}
            {subject === "user"
              ? picker({
                  ref: dropdownRef,
                  open: dropdownOpen,
                  setOpen: (o) => { setDropdownOpen(o); if (!o) setUserSearch(""); },
                  label: loadingUsers ? "" : selectedUser?.name ?? "",
                  placeholder: loadingUsers ? "Loading users…" : "Choose a user…",
                  search: userSearch,
                  setSearch: setUserSearch,
                  tag: selectedUser?.role.replace(/_/g, " "),
                  items: filteredUsers.map((u) => ({ id: u.id, name: u.name, sub: u.role.replace(/_/g, " ") })),
                  selectedId: selectedUserId,
                  onPick: (id) => { if (id !== selectedUserId && leaveUnsaved()) setSelectedUserId(id); setDropdownOpen(false); setUserSearch(""); },
                  empty: "No users found",
                })
              : picker({
                  ref: roleDropdownRef,
                  open: roleDropdownOpen,
                  setOpen: (o) => { setRoleDropdownOpen(o); if (!o) setRoleSearch(""); },
                  label: loadingRoles ? "" : selectedRole?.RName ?? "",
                  placeholder: loadingRoles ? "Loading roles…" : "Choose a role…",
                  search: roleSearch,
                  setSearch: setRoleSearch,
                  items: filteredRoles.map((r) => ({ id: r.RId, name: r.RName })),
                  selectedId: selectedRoleId,
                  onPick: (id) => { if (id !== selectedRoleId && leaveUnsaved()) setSelectedRoleId(id); setRoleDropdownOpen(false); setRoleSearch(""); },
                  empty: "No roles found",
                })}
          </div>
        </div>

        {loadingDefs && (
          <div className={`flex items-center gap-2 ${LBL}`}>
            <Loader2 size={12} className="animate-spin" /> Loading documents
          </div>
        )}

        {!hasSubjectSelected ? (
          <div className="flex items-center justify-center h-40 border border-dashed border-foreground/40 text-sm text-muted-foreground">
            {subject === "user" ? "Choose a person to see which approved documents they can edit." : "Choose a role to see which approved documents it can edit."}
          </div>
        ) : loadingPerms ? (
          <div className="flex justify-center items-center h-40 bg-card" style={{ border: RULE }}>
            <Loader2 className="w-6 h-6 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="bg-card overflow-hidden" style={{ border: RULE }}>
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3" style={{ borderBottom: RULE }}>
              <div className="flex items-baseline gap-3 flex-wrap">
                <span className={HEAD}>{subject === "user" ? selectedUser?.name : selectedRole?.RName}</span>
                <span className="text-xs text-muted-foreground">
                  <span className="font-heading font-semibold tabular-nums text-foreground">{grantedCount}</span> of {eligiblePages.length} documents
                </span>
                {dirty && <span className={`${TAG} text-foreground border-dashed border-foreground`}>Unsaved</span>}
              </div>
              {rights.canEdit && !alwaysAllowed && (
                <button
                  onClick={handleSave}
                  disabled={saving || !dirty}
                  className="h-9 px-5 inline-flex items-center gap-1.5 bg-foreground text-card border border-foreground font-heading text-[0.625rem] font-semibold uppercase tracking-[0.1em] disabled:opacity-40 transition-opacity"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  {saving ? "Saving…" : "Save"}
                </button>
              )}
            </div>

            {alwaysAllowed && (
              <p className="px-4 py-3 text-xs text-muted-foreground border-b border-foreground/15">
                The super admin can always edit approved documents, so there is nothing to turn on.
              </p>
            )}
            {modules.map(({ module, pages }) => {
              const switchable = pages.filter((p) => hasEdit(p.key));
              const on = pages.filter((p) => alwaysAllowed || isGranted(p.key)).length;
              const allOn = switchable.length > 0 && switchable.every((p) => isGranted(p.key));
              return (
                <section key={module} aria-label={module} className="border-b border-foreground last:border-b-0">
                  <div className="flex items-center justify-between gap-3 px-4 min-h-11 py-1.5 bg-foreground/5 border-b border-foreground/20">
                    <span className="flex items-baseline gap-3">
                      <span className={HEAD}>{module}</span>
                      <span className="font-heading tabular-nums text-xs text-muted-foreground">{on} of {pages.length}</span>
                    </span>
                    {rights.canEdit && !alwaysAllowed && switchable.length > 0 && (
                      <button type="button" onClick={() => setGranted(switchable.map((p) => p.key), !allOn)} className={`${KEY_LINE} h-8 px-3`}>
                        {allOn ? "Turn all off" : "Turn all on"}
                      </button>
                    )}
                  </div>
                  <ul>
                    {pages.map((page) => {
                      const checked = alwaysAllowed || isGranted(page.key);
                      const noEdit = !alwaysAllowed && !hasEdit(page.key);
                      const origin = alwaysAllowed ? null : getOrigin(page.key);
                      return (
                        <li key={page.key} className="flex items-center justify-between gap-4 px-4 py-2.5 border-b border-foreground/10 last:border-b-0">
                          <span className="min-w-0">
                            <span className="flex items-center gap-2 flex-wrap text-sm text-foreground">
                              {page.label}
                              {origin === "role" && <span className={`${TAG} text-muted-foreground border-foreground/25`}>From role</span>}
                              {origin === "custom" && <span className={`${TAG} text-foreground border-foreground/60`}>Set by name</span>}
                              {origin === "revoked" && (
                                <span className={`${TAG} border-dashed text-destructive border-destructive/60`}>Taken away by name</span>
                              )}
                            </span>
                            {noEdit && (
                              <span className="block text-xs text-muted-foreground mt-0.5">
                                No Edit right on this page. Give it in Menu Rights first.
                              </span>
                            )}
                          </span>
                            <button
                              type="button"
                              onClick={() => setGranted([page.key], !checked)}
                              disabled={!rights.canEdit || alwaysAllowed || (noEdit && !checked)}
                              role="switch"
                              aria-checked={checked}
                              aria-label={`Edit ${page.label} after approval`}
                              className={`relative inline-flex shrink-0 h-5 w-9 items-center border border-foreground transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${checked ? "bg-foreground" : "bg-card"}`}
                            >
                              <span className={`inline-block h-3 w-3 transform transition-transform ${checked ? "translate-x-[1.125rem] bg-card" : "translate-x-1 bg-foreground"}`} />
                            </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        )}
      </SheetShell>
    </>
  );
}
