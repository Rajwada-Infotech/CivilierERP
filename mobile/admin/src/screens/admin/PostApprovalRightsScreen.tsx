// RN port of src/pages/admin/PostApprovalRights.tsx (web), on the drawing sheet as the web draws it: the title block;
// the subject box — "Choose a role" / "Choose a person" with ink segments for Role-wise and Custom user-wise (a role's
// baseline, which every holder inherits at once, or one person's own) and the picker; then, for the chosen role or
// person, the documents under their modules in the order of the web's sidebars, each with a square switch for "may edit
// it after approval". The super admin always may; everyone else, admins and DBAs included, needs it turned on here.
import { useEffect, useMemo, useState } from "react";
import { View, Text, Alert } from "react-native";
import { Save } from "lucide-react-native";
import { sheet as S } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { PickerRow, OptionPickerModal, type PickerOption } from "@/components/OptionPicker";
import {
  fetchPageDefinitions, getUsersForRights, getUserPermissions, getUserEffectivePermissions, buildUserOverridePayload, saveUserPermissions,
  getRolesList, getRolePermissions, saveRolePermissions,
  POST_APPROVAL_ACTION, type PageDef, type PagePermission,
} from "@/api/postApprovalRightsApi";
import { Body, Key, Label, Notice, Seg, SheetShell, Skel } from "@/components/sheet/Sheet";
import { SheetPage } from "@/components/sheet/Register";
import { SquareSwitch } from "./ApprovalSetupScreen";

type Subject = "user" | "role";

/** The documents in the order, and with the names, of the web's module sidebars (src/components/layout/sidebars). */
const SIDEBARS: { module: string; docs: [key: string, label: string][] }[] = [
  {
    module: "Finance",
    docs: [["finance-contracts", "Contract"], ["expense-booking", "Invoice"], ["new-payment", "Payment"], ["received-payment", "Received Payment"], ["fund-transfer", "Fund Transfer"], ["journal-voucher", "Journal Voucher"]],
  },
  {
    module: "Material",
    docs: [["material-request", "Material Request"], ["purchase-orders", "Purchase Order"], ["vehicle-in-out", "Vehicle In/Out"], ["grn-master", "GRN"], ["material-issues", "Issues"], ["debit-note", "Debit Note"]],
  },
  { module: "Engineering", docs: [["boq", "BOQ"], ["engineering-work-order", "Work Order"], ["work-done", "Work Done"]] },
];
const roleSlug = (r?: string) => String(r ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");

export default function PostApprovalRightsScreen() {
  const [pageDefs, setPageDefs] = useState<PageDef[]>([]);
  const [loadingDefs, setLoadingDefs] = useState(true);

  const [subject, setSubject] = useState<Subject>("user");
  const [users, setUsers] = useState<{ id: number; name: string; role: string }[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [userPickerOpen, setUserPickerOpen] = useState(false);

  const [roles, setRoles] = useState<{ RId: number; RName: string }[]>([]);
  const [loadingRoles, setLoadingRoles] = useState(true);
  const [selectedRoleId, setSelectedRoleId] = useState<number | null>(null);
  const [rolePickerOpen, setRolePickerOpen] = useState(false);

  const [permissions, setPermissions] = useState<PagePermission[]>([]);
  const [roleBaseline, setRoleBaseline] = useState<PagePermission[]>([]);
  const [rawOverrides, setRawOverrides] = useState<PagePermission[]>([]);
  const [loadingPerms, setLoadingPerms] = useState(false);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    fetchPageDefinitions()
      .then(setPageDefs)
      .catch(() => Alert.alert("Couldn't load", "The page list could not be loaded."))
      .finally(() => setLoadingDefs(false));
  }, []);

  useEffect(() => {
    getUsersForRights(true)
      .then(setUsers)
      .catch(() => Alert.alert("Couldn't load", "The users could not be loaded."))
      .finally(() => setLoadingUsers(false));
  }, []);

  useEffect(() => {
    getRolesList()
      .then(setRoles)
      .catch(() => Alert.alert("Couldn't load", "The roles could not be loaded."))
      .finally(() => setLoadingRoles(false));
  }, []);

  const eligiblePages = useMemo(() => pageDefs.filter((p) => p.actions.includes(POST_APPROVAL_ACTION)), [pageDefs]);
  const modules = useMemo(() => {
    const left = new Map(eligiblePages.map((p) => [p.key, p]));
    const groups = SIDEBARS.map(({ module, docs }) => ({
      module,
      pages: docs.flatMap(([key, label]) => {
        const p = left.get(key);
        left.delete(key);
        return p ? [{ ...p, label }] : [];
      }),
    }));
    for (const p of left.values()) {
      const g = groups.find((x) => x.module === p.module);
      if (g) g.pages.push(p);
      else groups.push({ module: p.module, pages: [p] });
    }
    return groups.filter((g) => g.pages.length > 0);
  }, [eligiblePages]);

  const selectedUser = users.find((u) => u.id === selectedUserId);
  const selectedRole = roles.find((r) => r.RId === selectedRoleId);
  const hasSubjectSelected = subject === "user" ? !!selectedUser : !!selectedRole;

  const switchSubject = (next: Subject) => {
    setSubject(next);
    setSelectedUserId(null);
    setSelectedRoleId(null);
    setPermissions([]);
    setDirty(false);
  };

  useEffect(() => {
    if (subject !== "user" || !selectedUserId) return;
    setLoadingPerms(true);
    setDirty(false);
    let stale = false;
    Promise.all([getUserEffectivePermissions(selectedUserId), getUserPermissions(selectedUserId)])
      .then(([effective, raw]) => {
        if (stale) return;
        setPermissions(effective.rightsJson);
        setRoleBaseline(effective.roleRightsJson);
        setRawOverrides(raw);
      })
      // Nobody stays selected after a failed load: saving then would store "no rights".
      .catch(() => { if (!stale) { Alert.alert("Couldn't load", "This person's rights could not be loaded."); setSelectedUserId(null); } })
      .finally(() => { if (!stale) setLoadingPerms(false); });
    return () => { stale = true; };
  }, [subject, selectedUserId]);

  useEffect(() => {
    if (subject !== "role" || !selectedRoleId) return;
    setLoadingPerms(true);
    setDirty(false);
    let stale = false;
    getRolePermissions(selectedRoleId)
      .then((list) => { if (!stale) setPermissions(list); })
      .catch(() => { if (!stale) { Alert.alert("Couldn't load", "This role's rights could not be loaded."); setSelectedRoleId(null); } })
      .finally(() => { if (!stale) setLoadingPerms(false); });
    return () => { stale = true; };
  }, [subject, selectedRoleId]);

  const isGranted = (pageKey: string) =>
    permissions.find((p) => p.page === pageKey)?.actions.includes(POST_APPROVAL_ACTION) ?? false;

  const toggle = (pageKey: string) => {
    setDirty(true);
    setPermissions((prev) => {
      const idx = prev.findIndex((p) => p.page === pageKey);
      const current = idx >= 0 ? [...prev[idx].actions] : [];
      const next = current.includes(POST_APPROVAL_ACTION)
        ? current.filter((a) => a !== POST_APPROVAL_ACTION)
        : [...current, POST_APPROVAL_ACTION];
      const newPerm: PagePermission = { page: pageKey, actions: next };
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = newPerm;
        return copy;
      }
      return [...prev, newPerm];
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      if (subject === "user") {
        if (!selectedUserId) return;
        const payload = buildUserOverridePayload(pageDefs, permissions, roleBaseline, rawOverrides);
        await saveUserPermissions(selectedUserId, payload);
        setRawOverrides(payload);
        setDirty(false);
      } else {
        if (!selectedRoleId) return;
        await saveRolePermissions(selectedRoleId, permissions);
        setDirty(false);
      }
    } catch (e: any) {
      Alert.alert("Couldn't save", e.message || "Please try again in a moment.");
    } finally {
      setSaving(false);
    }
  };

  const role = roleSlug(subject === "user" ? selectedUser?.role : selectedRole?.RName);
  const alwaysAllowed = role === "super_admin" || role === "superadmin" || role === "sa";
  // Admins and DBAs have Edit on every page without it being given.
  const hasEdit = (pageKey: string) =>
    role === "admin" || role === "dba" || (permissions.find((p) => p.page === pageKey)?.actions.includes("edit") ?? false);
  const grantedCount = eligiblePages.filter((p) => alwaysAllowed || isGranted(p.key)).length;

  const userOptions: PickerOption[] = users.map((u) => ({ key: String(u.id), label: u.name, sublabel: u.role.replace(/_/g, " ") }));
  const roleOptions: PickerOption[] = roles.map((r) => ({ key: String(r.RId), label: r.RName }));

  const subjectName = subject === "user" ? selectedUser?.name : selectedRole?.RName;

  return (
    <View style={{ flex: 1 }}>
      <SheetPage>
        <SheetShell
          eyebrow="CivilierERP · Approvals"
          title="Post-approval rights"
          subtitle="Who may edit a document after it has been approved. An edited document goes back for approval."
        >
          {/* Whose rights: a role's baseline, or one person's additions. */}
          <View style={{ borderWidth: 1, borderColor: S.ink }}>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: S.ink }}>
              <Label color={S.ink}>{subject === "user" ? "Choose a person" : "Choose a role"}</Label>
              <Seg
                options={[
                  { value: "role", label: "By role" },
                  { value: "user", label: "By person" },
                ]}
                value={subject}
                onChange={switchSubject}
              />
            </View>
            <View style={{ padding: 12, gap: 10 }}>
              {subject === "role" && (
                <Body size={12} color={S.graphite}>
                  Everyone with this role gets what is turned on here, unless it has been set differently for them by name.
                </Body>
              )}
              {subject === "user" ? (
                <PickerRow
                  label="Person"
                  value={loadingUsers ? "" : selectedUser?.name ?? ""}
                  placeholder={loadingUsers ? "Loading users…" : "Choose a user…"}
                  sublabel={selectedUser?.role?.replace(/_/g, " ")}
                  onPress={() => setUserPickerOpen(true)}
                />
              ) : (
                <PickerRow
                  label="Role"
                  value={loadingRoles ? "" : selectedRole?.RName ?? ""}
                  placeholder={loadingRoles ? "Loading roles…" : "Choose a role…"}
                  onPress={() => setRolePickerOpen(true)}
                />
              )}
            </View>
          </View>

          {loadingDefs && <Label>Loading documents…</Label>}

          {!hasSubjectSelected ? (
            <View style={{ minHeight: 120, alignItems: "center", justifyContent: "center", padding: 16, borderWidth: 1, borderStyle: "dashed", borderColor: S.line40 }}>
              <Body size={13} color={S.graphite} style={{ textAlign: "center" }}>
                {subject === "user" ? "Choose a person to see which approved documents they can edit." : "Choose a role to see which approved documents it can edit."}
              </Body>
            </View>
          ) : loadingPerms ? (
            <View style={{ gap: 8 }}>
              <Skel h={40} />
              <Skel h={160} />
            </View>
          ) : (
            <View style={{ borderWidth: 1, borderColor: S.ink }}>
              <View style={{ paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: S.ink, gap: 10 }}>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: 10 }}>
                  <Label color={S.ink}>{subjectName ?? ""}</Label>
                  <Text style={{ fontFamily: fonts.body.regular, fontSize: 12, color: S.graphite }}>
                    <Text style={{ fontFamily: fonts.heading.semibold, color: S.ink }}>{grantedCount}</Text>
                    {` of ${eligiblePages.length} documents`}
                  </Text>
                  {dirty && (
                    <View style={{ borderWidth: 1, borderStyle: "dashed", borderColor: S.ink, paddingHorizontal: 6, paddingVertical: 1 }}>
                      <Label color={S.ink}>Unsaved</Label>
                    </View>
                  )}
                </View>
                <Key tone="ink" label={saving ? "Saving…" : "Save"} icon={<Save size={13} color={S.paper} />} onPress={handleSave} disabled={saving || !dirty || alwaysAllowed} style={{ alignSelf: "flex-start" }} />
              </View>

              {alwaysAllowed && (
                <Body size={12} color={S.graphite} style={{ padding: 12 }}>The super admin can always edit approved documents, so there is nothing to turn on.</Body>
              )}
              {modules.map(({ module, pages }) => (
                <View key={module}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 9, borderTopWidth: 1, borderBottomWidth: 1, borderColor: S.line15 }}>
                    <Label color={S.ink}>{module}</Label>
                    <Label>{`${pages.filter((p) => alwaysAllowed || isGranted(p.key)).length} of ${pages.length}`}</Label>
                  </View>
                  {pages.map((page, i) => {
                    const checked = alwaysAllowed || isGranted(page.key);
                    const noEdit = !alwaysAllowed && !hasEdit(page.key);
                    return (
                      <View key={page.key} style={{ flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 12, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: S.ruleSoft }}>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <Text numberOfLines={2} style={{ fontFamily: checked ? fonts.body.semibold : fonts.body.medium, fontSize: 13, color: S.ink }}>{page.label}</Text>
                          {noEdit && <Body size={11} color={S.graphite}>No Edit right on this page. Give it in Menu Rights first.</Body>}
                        </View>
                        <SquareSwitch on={checked} onChange={() => toggle(page.key)} disabled={alwaysAllowed || (noEdit && !checked)} />
                      </View>
                    );
                  })}
                </View>
              ))}
            </View>
          )}
          {!loadingDefs && pageDefs.length === 0 && <Notice>The page list came back empty. Reopen this page to try again.</Notice>}
        </SheetShell>
      </SheetPage>

      <OptionPickerModal
        visible={userPickerOpen}
        title="Choose a person"
        options={userOptions}
        selectedKey={selectedUserId != null ? String(selectedUserId) : null}
        searchable
        onSelect={(k) => { setSelectedUserId(k ? Number(k) : null); setUserPickerOpen(false); }}
        onClose={() => setUserPickerOpen(false)}
      />
      <OptionPickerModal
        visible={rolePickerOpen}
        title="Choose a role"
        options={roleOptions}
        selectedKey={selectedRoleId != null ? String(selectedRoleId) : null}
        searchable
        onSelect={(k) => { setSelectedRoleId(k ? Number(k) : null); setRolePickerOpen(false); }}
        onClose={() => setRolePickerOpen(false)}
      />
    </View>
  );
}
