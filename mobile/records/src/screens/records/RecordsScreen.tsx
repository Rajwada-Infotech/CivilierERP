// RN port of src/pages/records/Records.tsx (web), on the same drawing sheet and in the same order: the title block
// with New folder and Refresh, the four figures, load errors, then "All attachments" with its source chips, the search
// and the folder browser (sources → document folders → files), the Personal Vault's lock, unlock, password and
// delete actions, and the New folder dialog. The web's hover menus become taps; preview opens the phone's viewer and
// download goes through the share sheet.
import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import {
  ArrowLeft, Car, ChevronRight, Download, Eye, EyeOff, File as FileIcon, FileImage, FileSignature, FileSpreadsheet,
  FileText, Folder, FolderLock, FolderPlus, KeyRound, Landmark, Lock, MoreVertical, PackageCheck, RefreshCw,
  Square, SquareCheck, Ticket, Trash2, Upload,
} from "lucide-react-native";
import { sheet as S } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { usePageRights } from "@/hooks/usePageRights";
import { Body, IconKey, Input, Key, Label, Notice, Press, SearchBox, SheetShell } from "@/components/sheet/Sheet";
import { NoAccess } from "@/components/sheet/Register";
import { colors } from "@/theme/colors";
import { ImagePreviewModal } from "@/components/ImagePreviewModal";
import {
  useRecords,
  getPersonalVaultFolders,
  uploadToPersonalVault,
  uploadMoreToPersonalVault,
  unlockPersonalVaultFolder,
  setPersonalVaultFolderPassword,
  resetPersonalVaultFolderPassword,
  deletePersonalVaultFile,
  deletePersonalVaultFilesBulk,
  deletePersonalVaultFolder,
  previewRecord,
  downloadRecord,
  downloadAndShareRecord,
  pickFiles,
  type PersonalVaultFolder,
  type PickedFile,
  type UnifiedRecord,
} from "@/api/recordsApi";

type IconT = React.ComponentType<{ size?: number; color?: string }>;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function FileTypeIcon({ type }: { type?: string }) {
  if (!type) return <FileIcon size={14} color={S.graphite} />;
  if (type.startsWith("image/")) return <FileImage size={14} color={S.ink} />;
  if (type.includes("pdf")) return <FileText size={14} color={S.ink} />;
  if (type.includes("sheet") || type.includes("excel") || type.includes("csv")) return <FileSpreadsheet size={14} color={S.ink} />;
  return <FileText size={14} color={S.graphite} />;
}

function formatFileSize(bytes?: number) {
  if (!bytes || bytes <= 0) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let i = 0;
  while (size >= 1024 && i < units.length - 1) {
    size /= 1024;
    i++;
  }
  return `${size.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

const pad2 = (n: number) => String(n).padStart(2, "0");
function fmtStamp(iso?: string) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

// Every source the server sends (backend/routes/recordsRoutes.js).
const MODULE_META: Record<string, { label: string; icon: IconT }> = {
  ticket: { label: "Ticket", icon: Ticket },
  vehicle: { label: "Vehicle In/Out", icon: Car },
  grn: { label: "GRN", icon: PackageCheck },
  "loan-noc": { label: "Loan NOC", icon: Landmark },
  "loan-document": { label: "Loan documents", icon: Landmark },
  contract: { label: "Contract", icon: FileSignature },
  personal: { label: "Personal Vault", icon: FolderLock },
};

const NUM = { fontFamily: fonts.heading.semibold, fontVariant: ["tabular-nums" as const] };

const confirm = (title: string, message: string, action: string, onYes: () => void) =>
  Alert.alert(title, message, [
    { text: "Cancel", style: "cancel" },
    { text: action, style: "destructive", onPress: onYes },
  ]);

const fail = (title: string, e: unknown, fallback: string) => Alert.alert(title, (e as Error)?.message || fallback);

/** A filter chip: square, hairline, the chosen one filled ink. */
function Chip({ on, label, count, onPress }: { on: boolean; label: string; count?: number; onPress: () => void }) {
  return (
    <Press
      onPress={onPress}
      style={(pressed) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        height: 30,
        paddingHorizontal: 10,
        borderWidth: 1,
        borderColor: on ? S.ink : S.line40,
        backgroundColor: on ? S.ink : pressed ? S.blueWash : "transparent",
      })}
    >
      <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 10, letterSpacing: 1, textTransform: "uppercase", color: on ? S.paper : S.graphite }}>{label}</Text>
      {count != null && <Text style={[NUM, { fontSize: 10, color: on ? S.paper : S.graphite }]}>{count}</Text>}
    </Press>
  );
}

/** A small square action key (web: ACT). */
function Act({ onPress, disabled, busy, red, label, children }: { onPress: () => void; disabled?: boolean; busy?: boolean; red?: boolean; label: string; children: React.ReactNode }) {
  return (
    <Press
      onPress={onPress}
      disabled={disabled}
      hitSlop={4}
      accessibilityLabel={label}
      style={(pressed) => ({
        width: 32,
        height: 32,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: pressed ? (red ? S.red : S.ink) : "transparent",
        opacity: disabled && !busy ? 0.4 : 1,
      })}
    >
      {busy ? <ActivityIndicator size="small" color={S.ink} /> : children}
    </Press>
  );
}

function PasswordInput({ value, onChange, placeholder, autoFocus, onSubmit, onFocus }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; onSubmit?: () => void; onFocus?: () => void }) {
  const [visible, setVisible] = useState(false);
  return (
    <Input
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      autoFocus={autoFocus}
      secureTextEntry={!visible}
      autoCapitalize="none"
      autoCorrect={false}
      onSubmitEditing={onSubmit}
      onFocus={onFocus}
      right={
        <Pressable onPress={() => setVisible((v) => !v)} hitSlop={8} style={{ paddingHorizontal: 12, height: 44, justifyContent: "center" }} accessibilityLabel={visible ? "Hide password" : "Show password"}>
          {visible ? <EyeOff size={15} color={S.graphite} /> : <Eye size={15} color={S.graphite} />}
        </Pressable>
      }
    />
  );
}

/** A dialog on the sheet (web: Dialog with an ink border): eyebrow, title, description, body, then Cancel / action. */
function SheetDialog({ visible, onClose, eyebrow, title, description, children, footer }: { visible: boolean; onClose: () => void; eyebrow: string; title: string; description?: string; children: React.ReactNode; footer: React.ReactNode }) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      {/* A tap outside a field puts the keyboard away. On the backdrop, the first tap only does that (so a half-filled
          form isn't thrown away); with the keyboard already down, it closes the dialog. */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      <Pressable
        style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "center", padding: 18 }}
        onPress={() => (Keyboard.isVisible() ? Keyboard.dismiss() : onClose())}
      >
        <Pressable onPress={Keyboard.dismiss} style={{ backgroundColor: S.paper, borderWidth: 1.5, borderColor: S.ink, padding: 18, gap: 14 }}>
          <View style={{ gap: 6 }}>
            <Label>{eyebrow}</Label>
            <Text style={{ fontFamily: fonts.heading.bold, fontSize: 18, letterSpacing: -0.4, color: S.ink }}>{title}</Text>
            {!!description && <Body size={12} color={S.graphite}>{description}</Body>}
          </View>
          {children}
          <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 14, borderTopWidth: 1, borderTopColor: S.ruleSoft }}>{footer}</View>
        </Pressable>
      </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ─── Folder tree ─────────────────────────────────────────────────────────────

type DocRefGroup = { key: string; docRef: string; docLabel: string; files: UnifiedRecord[]; totalSize: number; latestUploadedAt: string };
type ModuleGroup = { key: string; source: string; module: string; docRefGroups: DocRefGroup[]; fileCount: number; totalSize: number; latestUploadedAt: string };

const ts = (iso: string) => new Date(iso).getTime();

function buildFolderTree(records: UnifiedRecord[]): ModuleGroup[] {
  const moduleMap = new Map<string, Map<string, DocRefGroup>>();
  for (const r of records) {
    if (!moduleMap.has(r.source)) moduleMap.set(r.source, new Map());
    const docMap = moduleMap.get(r.source)!;
    const key = `${r.source}::${r.docRef}`;
    if (!docMap.has(key)) docMap.set(key, { key, docRef: r.docRef, docLabel: r.docLabel, files: [], totalSize: 0, latestUploadedAt: r.uploadedAt });
    const group = docMap.get(key)!;
    group.files.push(r);
    group.totalSize += r.size || 0;
    if (ts(r.uploadedAt) > ts(group.latestUploadedAt)) group.latestUploadedAt = r.uploadedAt;
  }
  const moduleGroups: ModuleGroup[] = [];
  for (const [source, docMap] of moduleMap.entries()) {
    const docRefGroups = Array.from(docMap.values())
      .map((g) => ({ ...g, files: [...g.files].sort((a, b) => ts(b.uploadedAt) - ts(a.uploadedAt)) }))
      .sort((a, b) => ts(b.latestUploadedAt) - ts(a.latestUploadedAt));
    const fileCount = docRefGroups.reduce((s, g) => s + g.files.length, 0);
    const totalSize = docRefGroups.reduce((s, g) => s + g.totalSize, 0);
    const moduleLabel = MODULE_META[source]?.label ?? docRefGroups[0]?.files[0]?.module ?? source;
    moduleGroups.push({ key: source, source, module: moduleLabel, docRefGroups, fileCount, totalSize, latestUploadedAt: docRefGroups[0]?.latestUploadedAt ?? "" });
  }
  return moduleGroups.sort((a, b) => ts(b.latestUploadedAt) - ts(a.latestUploadedAt));
}

function FolderCard({ icon: Icon, label, sublabel, count, size, onPress, locked, menuItems }: {
  icon: IconT; label: string; sublabel?: string; count: number; size: number; onPress: () => void; locked?: boolean;
  menuItems?: { label: string; danger?: boolean; onPress: () => void }[];
}) {
  const openMenu = () =>
    Alert.alert(label, undefined, [
      ...(menuItems ?? []).map((m) => ({ text: m.label, style: (m.danger ? "destructive" : "default") as "destructive" | "default", onPress: m.onPress })),
      { text: "Cancel", style: "cancel" as const },
    ]);
  return (
    <Press
      onPress={onPress}
      onLongPress={menuItems?.length ? openMenu : undefined}
      style={(pressed) => ({ width: "48.5%", gap: 8, paddingHorizontal: 10, paddingVertical: 10, backgroundColor: S.paper, borderWidth: 1, borderColor: pressed ? S.ink : S.line40 })}
    >
      {/* Icon and the ⋮ key share the top line; the name gets the card's whole width under them, so it wraps between
          words ("Prithwi's / Vault"), not inside one, and the lock mark stays beside it. */}
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", height: 30 }}>
        <View style={{ width: 30, height: 30, borderWidth: 1, borderColor: S.ink, alignItems: "center", justifyContent: "center" }}>
          <Icon size={15} color={S.ink} />
        </View>
        {!!menuItems?.length && (
          <Act onPress={openMenu} label="More options">
            <MoreVertical size={14} color={S.graphite} />
          </Act>
        )}
      </View>
      <View style={{ minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 5 }}>
          <Text numberOfLines={2} style={{ flexShrink: 1, fontFamily: fonts.heading.semibold, fontSize: 12.5, lineHeight: 16, color: S.ink }}>{label}</Text>
          {locked && <View style={{ paddingTop: 3 }}><Lock size={10} color={S.graphite} /></View>}
        </View>
        {!!sublabel && <Text numberOfLines={1} style={{ fontFamily: fonts.body.regular, fontSize: 10.5, color: S.graphite }}>{sublabel}</Text>}
      </View>
      <View style={{ flexDirection: "row", justifyContent: "space-between", paddingTop: 6, borderTopWidth: 1, borderTopColor: S.ruleSoft }}>
        <Text style={[NUM, { fontSize: 10.5, color: S.graphite }]}>{count} file{count !== 1 ? "s" : ""}</Text>
        <Text style={[NUM, { fontSize: 10.5, color: S.graphite }]}>{formatFileSize(size)}</Text>
      </View>
    </Press>
  );
}

function daysUntil(iso: string) {
  return Math.max(0, Math.ceil((ts(iso) - Date.now()) / (24 * 60 * 60 * 1000)));
}

function FileRow({ record, onChanged, vaultToken, selectMode, selected, onToggleSelect, canDelete, last }: {
  record: UnifiedRecord; onChanged?: () => void; vaultToken?: string | null; selectMode?: boolean; selected?: boolean;
  onToggleSelect?: () => void; canDelete: boolean; last?: boolean;
}) {
  const [loading, setLoading] = useState<"preview" | "download" | "delete" | null>(null);
  const [imageUri, setImageUri] = useState<string | null>(null);
  const personal = record.source === "personal";

  const run = async (action: "preview" | "download") => {
    setLoading(action);
    try {
      // Pictures open in the app's own full-screen viewer, which has a close key (and Android's back): the system's
      // Quick Look sheet came up with no way back on iPhone. Other types still go to the phone's viewer.
      if (action === "preview" && record.mimeType?.startsWith("image/")) setImageUri(await downloadRecord(record, vaultToken));
      else if (action === "preview") await previewRecord(record, vaultToken);
      else await downloadAndShareRecord(record, vaultToken);
    } catch (e) {
      fail(`Couldn't ${action} the file`, e, "Something went wrong.");
    } finally {
      setLoading(null);
    }
  };

  const del = () =>
    confirm("Delete file", `Delete "${record.filename}"? This can't be undone.`, "Delete", async () => {
      setLoading("delete");
      try {
        await deletePersonalVaultFile(record.sourceId, vaultToken);
        Alert.alert("File deleted");
        onChanged?.();
      } catch (e) {
        fail("Couldn't delete the file", e, "Couldn't delete the file.");
      } finally {
        setLoading(null);
      }
    });

  // Tapping the row previews the file; the right holds only Download and (Personal Vault) Delete, so the name keeps
  // most of the width. In select mode the type box becomes the checkbox.
  const selectable = !!selectMode && personal;
  return (
    <Press
      onPress={() => run("preview")}
      disabled={loading !== null}
      accessibilityLabel={`Preview ${record.filename}`}
      style={(pressed) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 10,
        paddingLeft: 10,
        paddingRight: 4,
        paddingVertical: 9,
        backgroundColor: selected ? S.blueWash : pressed ? S.blueWash : "transparent",
        borderBottomWidth: last ? 0 : 1,
        borderBottomColor: S.ruleSoft,
      })}
    >
      <Pressable
        onPress={selectable ? onToggleSelect : undefined}
        disabled={!selectable}
        hitSlop={6}
        accessibilityLabel={selectable ? (selected ? "Deselect" : "Select") : undefined}
        style={{ width: 32, height: 32, alignItems: "center", justifyContent: "center", borderWidth: 1, borderColor: selected ? S.ink : S.line40, backgroundColor: S.paper }}
      >
        {loading === "preview" ? (
          <ActivityIndicator size="small" color={S.ink} />
        ) : selectable ? (
          selected ? <SquareCheck size={15} color={S.ink} /> : <Square size={15} color={S.graphite} />
        ) : (
          <FileTypeIcon type={record.mimeType} />
        )}
      </Pressable>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={2} style={{ fontFamily: fonts.body.medium, fontSize: 13, lineHeight: 17, color: S.ink }}>{record.filename}</Text>
        <Text numberOfLines={1} style={[NUM, { fontSize: 10.5, color: S.graphite }]}>
          {formatFileSize(record.size)}  ·  {fmtStamp(record.uploadedAt)}
        </Text>
        {!!record.uploadedBy && <Text numberOfLines={1} style={{ fontFamily: fonts.body.regular, fontSize: 10.5, color: S.faint }}>{record.uploadedBy}</Text>}
        {record.pendingDeletion && (
          <View style={{ alignSelf: "flex-start", marginTop: 2, borderWidth: 1, borderColor: S.red, paddingHorizontal: 5, paddingVertical: 1 }}>
            <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 9, letterSpacing: 0.7, textTransform: "uppercase", color: S.red }}>
              Deleted · purges in {record.purgeAt ? daysUntil(record.purgeAt) : "?"}d
            </Text>
          </View>
        )}
      </View>
      <Act onPress={() => run("download")} disabled={loading !== null} busy={loading === "download"} label={`Download ${record.filename}`}>
        <Download size={15} color={S.graphite} />
      </Act>
      {personal && canDelete && (
        <Act onPress={del} disabled={loading !== null} busy={loading === "delete"} red label={`Delete ${record.filename}`}>
          <Trash2 size={15} color={S.graphite} />
        </Act>
      )}
      <ImagePreviewModal visible={!!imageUri} localUri={imageUri} title={record.filename} onClose={() => setImageUri(null)} />
    </Press>
  );
}

function AddFilesButton({ folderName, onUploaded, vaultToken }: { folderName: string; onUploaded?: () => void; vaultToken?: string | null }) {
  const [uploading, setUploading] = useState(false);
  const add = async () => {
    try {
      const files = await pickFiles();
      if (!files.length) return;
      setUploading(true);
      await uploadMoreToPersonalVault(folderName, files, vaultToken);
      Alert.alert(`${files.length} file${files.length !== 1 ? "s" : ""} added`);
      onUploaded?.();
    } catch (e) {
      fail("Couldn't upload the files", e, "Couldn't upload the files.");
    } finally {
      setUploading(false);
    }
  };
  return (
    <Key
      tone="ink"
      label={uploading ? "Uploading…" : "Add files"}
      icon={uploading ? <ActivityIndicator size="small" color={S.paper} /> : <Upload size={12} color={S.paper} />}
      onPress={add}
      disabled={uploading}
      style={{ flex: 1, minHeight: 38, paddingHorizontal: 10 }}
    />
  );
}

// ─── Personal Vault — folder unlock screen ───────────────────────────────────

function VaultUnlockPanel({ folderName, onUnlocked, onFieldFocus }: { folderName: string; onUnlocked: (token: string) => void; onFieldFocus?: () => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [forgotOpen, setForgotOpen] = useState(false);
  const [accountPassword, setAccountPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");

  const handleUnlock = async () => {
    if (!password) return;
    setBusy(true);
    try {
      const { token } = await unlockPersonalVaultFolder(folderName, password);
      onUnlocked(token);
    } catch (e) {
      fail("Couldn't unlock the folder", e, "Wrong password");
    } finally {
      setBusy(false);
    }
  };

  const handleReset = async () => {
    if (!accountPassword || !newPassword) {
      Alert.alert("Fill in both fields");
      return;
    }
    setBusy(true);
    try {
      const { token } = await resetPersonalVaultFolderPassword(folderName, accountPassword, newPassword);
      Alert.alert("Password reset");
      if (token) onUnlocked(token);
      setForgotOpen(false);
    } catch (e) {
      fail("Couldn't reset the password", e, "Couldn't reset the password.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ alignItems: "center", gap: 10, paddingVertical: 36, paddingHorizontal: 6 }}>
      <View style={{ width: 44, height: 44, borderWidth: 1, borderColor: S.ink, alignItems: "center", justifyContent: "center" }}>
        <Lock size={18} color={S.ink} />
      </View>
      <Label>Password-protected</Label>
      <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 14, color: S.ink }}>{folderName}</Text>
      {!forgotOpen ? (
        <>
          <View style={{ alignSelf: "stretch", gap: 8, marginTop: 4 }}>
            <PasswordInput autoFocus value={password} onChange={setPassword} onSubmit={handleUnlock} onFocus={onFieldFocus} placeholder="Folder password" />
            <Key
              tone="ink"
              label="Unlock"
              icon={busy ? <ActivityIndicator size="small" color={S.paper} /> : <KeyRound size={12} color={S.paper} />}
              onPress={handleUnlock}
              disabled={busy || !password}
            />
          </View>
          <Pressable onPress={() => setForgotOpen(true)} hitSlop={8}>
            <Text style={{ fontFamily: fonts.body.regular, fontSize: 12, color: S.graphite, textDecorationLine: "underline" }}>Forgot password?</Text>
          </Pressable>
        </>
      ) : (
        <View style={{ alignSelf: "stretch", gap: 8, marginTop: 4 }}>
          <Body size={12} color={S.graphite}>Verify your account password to reset this folder's password.</Body>
          <PasswordInput value={accountPassword} onChange={setAccountPassword} onFocus={onFieldFocus} placeholder="Your account password" />
          <PasswordInput value={newPassword} onChange={setNewPassword} onFocus={onFieldFocus} placeholder="New folder password" />
          <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
            <Key label="Back" onPress={() => setForgotOpen(false)} style={{ flex: 1 }} />
            <Key tone="ink" label={busy ? "…" : "Reset"} onPress={handleReset} disabled={busy} style={{ flex: 1 }} />
          </View>
        </View>
      )}
    </View>
  );
}

// ─── Personal Vault — set/change password dialog ─────────────────────────────

function VaultSetPasswordDialog({ open, folderName, hasPassword, vaultToken, onClose, onSaved }: {
  open: boolean; folderName: string; hasPassword: boolean; vaultToken?: string | null; onClose: () => void; onSaved: (token: string | null) => void;
}) {
  const [newPassword, setNewPassword] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setNewPassword("");
  }, [open]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const { token } = await setPersonalVaultFolderPassword(folderName, newPassword || null, vaultToken);
      Alert.alert(newPassword ? "Password set" : "Password removed");
      onSaved(token ?? null);
      onClose();
    } catch (e) {
      fail("Couldn't update the password", e, "Couldn't update the password.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <SheetDialog
      visible={open}
      onClose={onClose}
      eyebrow={`Personal vault · ${folderName}`}
      title={hasPassword ? "Change password" : "Set password"}
      description={hasPassword ? "Leave it blank and save to remove the password." : "You'll need it — or your account password — to open this folder."}
      footer={
        <>
          <Key label="Cancel" onPress={onClose} />
          <Key tone="ink" label={saving ? "Saving…" : "Save"} onPress={handleSave} disabled={saving} />
        </>
      }
    >
      <PasswordInput autoFocus value={newPassword} onChange={setNewPassword} placeholder={hasPassword ? "New password (blank to remove)" : "New password"} />
    </SheetDialog>
  );
}

// ─── Folder browser ──────────────────────────────────────────────────────────

function RecordsFolderBrowser({ records, searchActive, onChanged, rights, onFieldFocus }: {
  records: UnifiedRecord[]; searchActive: boolean; onChanged?: () => void; rights: { canCreate: boolean; canEdit: boolean; canDelete: boolean };
  onFieldFocus?: () => void;
}) {
  const [moduleKey, setModuleKey] = useState<string | null>(null);
  const [docRefKey, setDocRefKey] = useState<string | null>(null);
  // Personal Vault folder metadata (HasPassword) + session-only unlock tokens, keyed by folder name. Tokens are never
  // stored: leaving the screen re-locks any protected folder, which is the point of a lock.
  const [vaultFolders, setVaultFolders] = useState<PersonalVaultFolder[]>([]);
  const [vaultLoaded, setVaultLoaded] = useState(false);
  const [vaultTokens, setVaultTokens] = useState<Record<string, string>>({});
  const [passwordDialogFolder, setPasswordDialogFolder] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkDeleting, setBulkDeleting] = useState(false);

  // Said out loud when it fails: without it a protected folder can't show as locked.
  const refreshVaultFolders = () => {
    getPersonalVaultFolders()
      .then((rows) => {
        setVaultFolders(rows);
        setVaultLoaded(true);
      })
      .catch((e) => fail("Couldn't load your Personal Vault folders", e, "Couldn't load your Personal Vault folders"));
  };

  // Reloaded with the records (New folder, Refresh, a delete), so a folder just created with a password shows locked
  // at once. It used to load only once, so a new protected folder opened without asking.
  useEffect(() => {
    refreshVaultFolders();
  }, [records]);

  const tree = useMemo(() => buildFolderTree(records), [records]);
  const currentModule = moduleKey ? tree.find((m) => m.key === moduleKey) : null;
  const currentDocRef = currentModule && docRefKey ? currentModule.docRefGroups.find((d) => d.key === docRefKey) : null;
  const vaultMeta = currentDocRef ? vaultFolders.find((f) => f.FolderName === currentDocRef.docRef) : null;
  const currentToken = currentDocRef ? vaultTokens[currentDocRef.docRef] : undefined;
  // A Personal Vault folder whose lock state isn't known yet stays shut until the folder list says it's open.
  const isLocked = !!(currentModule?.source === "personal" && currentDocRef && (!vaultLoaded || vaultMeta?.HasPassword || !vaultMeta) && !currentToken);

  // Reset dangling selections if a refresh removed the module/doc-ref currently drilled into.
  useEffect(() => {
    if (moduleKey && !currentModule) {
      setModuleKey(null);
      setDocRefKey(null);
    } else if (docRefKey && currentModule && !currentDocRef) {
      setDocRefKey(null);
    }
  }, [moduleKey, docRefKey, currentModule, currentDocRef]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [docRefKey]);

  const handleChanged = () => {
    onChanged?.();
    refreshVaultFolders();
  };

  // Mid-search, folder navigation doesn't make sense (matches can span every module/doc): a flat list of matches.
  if (searchActive) {
    const flat = [...records].sort((a, b) => ts(b.uploadedAt) - ts(a.uploadedAt));
    return (
      <View>
        {flat.map((r, i) => (
          <FileRow key={r.id} record={r} onChanged={handleChanged} vaultToken={r.source === "personal" ? vaultTokens[r.docRef] : undefined} canDelete={rights.canDelete} last={i === flat.length - 1} />
        ))}
      </View>
    );
  }

  // Kept to one line: inside a document folder the root crumb drops out (the Back key covers it).
  const crumbs: { label: string; onPress: () => void }[] = currentDocRef ? [] : [{ label: "All attachments", onPress: () => { setModuleKey(null); setDocRefKey(null); } }];
  if (currentModule) crumbs.push({ label: currentModule.module, onPress: () => setDocRefKey(null) });
  if (currentDocRef) crumbs.push({ label: currentDocRef.docRef, onPress: () => {} });

  const goBack = () => {
    if (currentDocRef) setDocRefKey(null);
    else if (currentModule) setModuleKey(null);
  };

  const handleDeleteFolder = (folderName: string, token?: string | null) =>
    confirm("Delete folder", `Delete the entire "${folderName}" folder and all its files? This can't be undone.`, "Delete", async () => {
      try {
        await deletePersonalVaultFolder(folderName, token);
        Alert.alert(`"${folderName}" deleted`);
        setDocRefKey(null);
        handleChanged();
      } catch (e) {
        fail("Couldn't delete the folder", e, "Failed to delete folder — unlock it first if it's protected");
      }
    });

  const toggleSelect = (id: number) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const handleBulkDelete = () => {
    if (selectedIds.size === 0) return;
    const n = selectedIds.size;
    confirm("Delete files", `Delete ${n} selected file${n !== 1 ? "s" : ""}? This can't be undone.`, "Delete", async () => {
      setBulkDeleting(true);
      try {
        await deletePersonalVaultFilesBulk(Array.from(selectedIds), currentToken);
        Alert.alert(`${n} file${n !== 1 ? "s" : ""} deleted`);
        setSelectedIds(new Set());
        handleChanged();
      } catch (e) {
        fail("Couldn't delete the files", e, "Couldn't delete the files.");
      } finally {
        setBulkDeleting(false);
      }
    });
  };

  const grid = { flexDirection: "row" as const, flexWrap: "wrap" as const, justifyContent: "space-between" as const, rowGap: 8 };
  const empty = (text: string) => <Body size={13} color={S.graphite} style={{ textAlign: "center", paddingVertical: 28 }}>{text}</Body>;

  return (
    <View>
      {/* Breadcrumb trail, once inside a folder (at the top it only repeated the panel's title) */}
      {currentModule && (
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6, paddingLeft: 4, paddingRight: 12, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: S.ruleSoft }}>
        <Act onPress={goBack} label="Back">
          <ArrowLeft size={15} color={S.ink} />
        </Act>
        {crumbs.map((c, i) => {
          const lastCrumb = i === crumbs.length - 1;
          return (
            <React.Fragment key={i}>
              {i > 0 && <ChevronRight size={12} color={S.faint} />}
              <Pressable onPress={c.onPress} disabled={lastCrumb} hitSlop={6} style={{ flexShrink: 1 }}>
                <Text numberOfLines={1} style={{ fontFamily: fonts.heading.semibold, fontSize: 10, letterSpacing: 1, textTransform: "uppercase", color: lastCrumb ? S.ink : S.graphite }}>{c.label}</Text>
              </Pressable>
            </React.Fragment>
          );
        })}
      </View>
      )}

      <View style={{ padding: 10 }}>
        {!currentModule ? (
          tree.length === 0 ? (
            empty("No attachments yet.")
          ) : (
            <View style={grid}>
              {tree.map((mg) => (
                <FolderCard key={mg.key} icon={MODULE_META[mg.source]?.icon ?? FileIcon} label={mg.module} count={mg.fileCount} size={mg.totalSize} onPress={() => setModuleKey(mg.key)} />
              ))}
            </View>
          )
        ) : !currentDocRef ? (
          currentModule.docRefGroups.length === 0 ? (
            empty("This folder is empty.")
          ) : (
            <View style={grid}>
              {currentModule.docRefGroups.map((dg) => {
                const isPersonal = currentModule.source === "personal";
                const meta = isPersonal ? vaultFolders.find((f) => f.FolderName === dg.docRef) : null;
                const token = vaultTokens[dg.docRef];
                const menu = isPersonal
                  ? [
                      ...(rights.canEdit ? [{ label: meta?.HasPassword ? "Change password" : "Set password", onPress: () => setPasswordDialogFolder(dg.docRef) }] : []),
                      ...(rights.canDelete ? [{ label: "Delete folder", danger: true, onPress: () => handleDeleteFolder(dg.docRef, token) }] : []),
                    ]
                  : undefined;
                return (
                  <FolderCard
                    key={dg.key}
                    icon={Folder}
                    label={dg.docRef}
                    sublabel={dg.docLabel !== dg.docRef ? dg.docLabel : undefined}
                    count={dg.files.length}
                    size={dg.totalSize}
                    locked={isPersonal && !!meta?.HasPassword && !token}
                    onPress={() => setDocRefKey(dg.key)}
                    menuItems={menu}
                  />
                );
              })}
            </View>
          )
        ) : isLocked ? (
          <VaultUnlockPanel folderName={currentDocRef.docRef} onFieldFocus={onFieldFocus} onUnlocked={(token) => setVaultTokens((prev) => ({ ...prev, [currentDocRef.docRef]: token }))} />
        ) : (
          <View style={{ gap: 10 }}>
            {currentModule.source === "personal" && selectedIds.size > 0 ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 12, paddingRight: 6, height: 44, borderWidth: 1, borderColor: S.ink, backgroundColor: S.blueWash }}>
                <Text style={[NUM, { flex: 1, fontSize: 12, color: S.ink }]}>{selectedIds.size} selected</Text>
                <Key label="Clear" onPress={() => setSelectedIds(new Set())} style={{ minHeight: 32, paddingHorizontal: 10 }} />
                <Key
                  tone="red"
                  label="Delete"
                  icon={bulkDeleting ? <ActivityIndicator size="small" color="#fff" /> : <Trash2 size={12} color="#fff" />}
                  onPress={handleBulkDelete}
                  disabled={bulkDeleting}
                  style={{ minHeight: 32, paddingHorizontal: 10 }}
                />
              </View>
            ) : currentModule.source === "personal" && (rights.canCreate || rights.canEdit) ? (
              <View style={{ flexDirection: "row", gap: 8 }}>
                {rights.canCreate && <AddFilesButton folderName={currentDocRef.docRef} onUploaded={handleChanged} vaultToken={currentToken} />}
                {rights.canEdit && (
                  <Key
                    label={vaultMeta?.HasPassword ? "Password" : "Set password"}
                    icon={<KeyRound size={12} color={S.ink} />}
                    onPress={() => setPasswordDialogFolder(currentDocRef.docRef)}
                    style={{ flex: 1, minHeight: 38, paddingHorizontal: 10 }}
                  />
                )}
              </View>
            ) : null}
            <View style={{ borderWidth: 1, borderColor: S.ruleSoft }}>
              {currentDocRef.files.map((r, i) => (
                <FileRow
                  key={r.id}
                  record={r}
                  onChanged={handleChanged}
                  vaultToken={currentToken}
                  selectMode={currentModule.source === "personal" && rights.canDelete}
                  selected={selectedIds.has(r.sourceId)}
                  onToggleSelect={() => toggleSelect(r.sourceId)}
                  canDelete={rights.canDelete}
                  last={i === currentDocRef.files.length - 1}
                />
              ))}
            </View>
          </View>
        )}
      </View>

      <VaultSetPasswordDialog
        open={!!passwordDialogFolder}
        folderName={passwordDialogFolder || ""}
        hasPassword={!!vaultFolders.find((f) => f.FolderName === passwordDialogFolder)?.HasPassword}
        vaultToken={passwordDialogFolder ? vaultTokens[passwordDialogFolder] : undefined}
        onClose={() => setPasswordDialogFolder(null)}
        onSaved={(token) => {
          if (!passwordDialogFolder) return;
          setVaultTokens((prev) => {
            const next = { ...prev };
            if (token) next[passwordDialogFolder] = token;
            else delete next[passwordDialogFolder];
            return next;
          });
          refreshVaultFolders();
        }}
      />
    </View>
  );
}

// ─── New Folder dialog — Personal Vault ──────────────────────────────────────
// Private, per-user storage for files unrelated to any project record, any format. A "folder" is created implicitly
// the first time a file is uploaded under that name.

function NewFolderDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const [folderName, setFolderName] = useState("");
  const [password, setPassword] = useState("");
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [saving, setSaving] = useState(false);

  // Reset only on a successful create or an explicit cancel, never on re-render (a records refresh mid-fill would
  // wipe what was typed).
  const resetForm = () => {
    setFolderName("");
    setPassword("");
    setFiles([]);
  };

  const choose = async () => {
    try {
      const picked = await pickFiles();
      if (picked.length) setFiles(picked);
    } catch (e) {
      fail("Couldn't open the files", e, "Couldn't open the files.");
    }
  };

  const handleCreate = async () => {
    const name = folderName.trim();
    if (!name) {
      Alert.alert('Give the folder a name — e.g. "XYZ Vault"');
      return;
    }
    if (files.length === 0) {
      Alert.alert("Pick at least one file to create the folder with");
      return;
    }
    setSaving(true);
    try {
      await uploadToPersonalVault(name, files, password.trim() || undefined);
      Alert.alert(`"${name}" created`);
      onCreated();
      resetForm();
      onClose();
    } catch (e) {
      fail("Couldn't create the folder", e, "Couldn't create the folder.");
    } finally {
      setSaving(false);
    }
  };

  const handleCancel = () => {
    resetForm();
    onClose();
  };

  return (
    <SheetDialog
      visible={open}
      onClose={handleCancel}
      eyebrow="Personal vault"
      title="New folder"
      description="Private to you — unrelated to any project record. Any file type is accepted."
      footer={
        <>
          <Key label="Cancel" onPress={handleCancel} />
          <Key
            tone="ink"
            label={saving ? "Uploading…" : "Create folder"}
            icon={saving ? <ActivityIndicator size="small" color={S.paper} /> : <Upload size={12} color={S.paper} />}
            onPress={handleCreate}
            disabled={saving}
          />
        </>
      }
    >
      <View style={{ gap: 14 }}>
        <View style={{ gap: 6 }}>
          <Label>Folder name</Label>
          <Input autoFocus value={folderName} onChangeText={setFolderName} placeholder="e.g. XYZ Vault" />
        </View>
        <View style={{ gap: 6 }}>
          <Label>Password (optional)</Label>
          <PasswordInput value={password} onChange={setPassword} placeholder="Leave blank for no password" />
          <Body size={11} color={S.graphite}>You'll need it — or your account password to reset it — to open this folder later.</Body>
        </View>
        <View style={{ gap: 6 }}>
          <Label>Files</Label>
          <Key label={files.length ? "Choose other files" : "Choose files"} icon={<Upload size={12} color={S.ink} />} onPress={choose} style={{ alignSelf: "flex-start", minHeight: 36, paddingHorizontal: 12 }} />
          {files.length > 0 && (
            <Text style={[NUM, { fontSize: 11, color: S.graphite }]}>
              {files.length} file{files.length !== 1 ? "s" : ""} selected · {formatFileSize(files.reduce((s, f) => s + f.size, 0))}
            </Text>
          )}
        </View>
      </View>
    </SheetDialog>
  );
}

// ─── Screen ──────────────────────────────────────────────────────────────────

export default function RecordsScreen() {
  const rights = usePageRights("records");
  const { records, failedSources, loading, fetching, error, refreshRecords } = useRecords();
  const [moduleFilter, setModuleFilter] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

  // The vault's password box sits at the foot of the page: once the keyboard is up (the page shrinks above it), scroll
  // to the end so the box and its Unlock key sit just over the keyboard instead of under it.
  const revealFocusedField = () => {
    const go = () => scrollRef.current?.scrollToEnd({ animated: true });
    if (Keyboard.isVisible()) return go();
    const sub = Keyboard.addListener("keyboardDidShow", () => {
      sub.remove();
      setTimeout(go, 50);
    });
    setTimeout(() => sub.remove(), 1500);
  };

  const counts = useMemo(() => {
    const byModule: Record<string, number> = {};
    for (const r of records) byModule[r.source] = (byModule[r.source] ?? 0) + 1;
    return byModule;
  }, [records]);

  const filteredByModule = useMemo(() => (moduleFilter ? records.filter((r) => r.source === moduleFilter) : records), [records, moduleFilter]);

  // Search across doc ref, reference label, filename, module and uploader, on top of the module filter.
  const searched = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return filteredByModule;
    return filteredByModule.filter((r) => [r.docRef, r.docLabel, r.filename, r.module, r.uploadedBy ?? ""].join(" ").toLowerCase().includes(q));
  }, [filteredByModule, search]);

  if (!rights.canView) return <NoAccess eyebrow="CivilierERP · Records" title="Records" what="records" />;

  const totalSize = records.reduce((s, r) => s + (r.size || 0), 0);
  const figures = [
    { label: "Total files", value: loading ? "…" : String(records.length), note: `${Object.keys(counts).length} sources` },
    { label: "Tickets", value: loading ? "…" : String(counts.ticket ?? 0), note: "ticket attachments" },
    { label: "Vehicle In/Out", value: loading ? "…" : String(counts.vehicle ?? 0), note: "gate photos and papers" },
    { label: "Storage used", value: loading ? "…" : formatFileSize(totalSize), note: "across everything listed" },
  ];
  // Filter chips: only sources that have something to show (plus the one selected, so it can be cleared).
  const chipKeys = Object.keys(MODULE_META).filter((k) => (counts[k] ?? 0) > 0 || moduleFilter === k);

  return (
    // The page shrinks above the keyboard (KeyboardAvoidingView), so a field near the foot can be scrolled into view.
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : "height"}>
    <ScrollView
      ref={scrollRef}
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ paddingBottom: 32 }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshControl={<RefreshControl refreshing={fetching && !loading} onRefresh={refreshRecords} tintColor={S.ink} />}
    >
      <SheetShell
        eyebrow="CivilierERP · Records"
        title="Records"
        subtitle="Every attachment across the ERP — tickets, vehicle entries, GRNs, loans, contracts — and your own Personal Vault, in one searchable place."
        action={
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {rights.canCreate && <Key tone="ink" label="New folder" icon={<FolderPlus size={12} color={S.paper} />} onPress={() => setNewFolderOpen(true)} />}
            <IconKey onPress={refreshRecords} size={44}>
              {fetching ? <ActivityIndicator size="small" color={S.ink} /> : <RefreshCw size={13} color={S.ink} />}
            </IconKey>
          </View>
        }
      >
        <View style={{ borderWidth: 1, borderColor: S.ink, flexDirection: "row", flexWrap: "wrap" }}>
          {figures.map((x, i) => (
            <View
              key={x.label}
              style={{ width: "50%", paddingHorizontal: 12, paddingVertical: 10, borderLeftWidth: i % 2 ? 1 : 0, borderTopWidth: i > 1 ? 1 : 0, borderColor: S.rule }}
            >
              <Label>{x.label}</Label>
              <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7} style={[NUM, { fontSize: 19, letterSpacing: -0.3, color: S.ink, marginTop: 4 }]}>{x.value}</Text>
              <Text numberOfLines={1} style={{ fontFamily: fonts.body.regular, fontSize: 10.5, color: S.graphite, marginTop: 2 }}>{x.note}</Text>
            </View>
          ))}
        </View>

        {!!error && <Notice>{`Couldn't load records: ${error}`}</Notice>}
        {failedSources.length > 0 && (
          <View style={{ borderWidth: 1, borderColor: S.ink, borderLeftWidth: 3, borderLeftColor: S.red, paddingHorizontal: 12, paddingVertical: 9 }}>
            <Body size={12}>
              {`Some attachments couldn't be loaded (${failedSources.map((k) => MODULE_META[k]?.label ?? k).join(", ")}) — the rest are listed. Refresh to try again.`}
            </Body>
          </View>
        )}

        <View style={{ borderWidth: 1, borderColor: S.ink }}>
          <View style={{ gap: 8, paddingHorizontal: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: S.ink }}>
            <Text style={{ fontFamily: fonts.heading.bold, fontSize: 11, letterSpacing: 1.5, textTransform: "uppercase", color: S.ink }}>
              All attachments <Text style={[NUM, { fontFamily: fonts.body.regular, color: S.graphite }]}>{` ${searched.length}`}</Text>
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -10 }} contentContainerStyle={{ gap: 6, paddingHorizontal: 10 }}>
              <Chip on={moduleFilter === null} label="All" onPress={() => setModuleFilter(null)} />
              {chipKeys.map((key) => (
                <Chip key={key} on={moduleFilter === key} label={MODULE_META[key].label} count={counts[key] ?? 0} onPress={() => setModuleFilter(moduleFilter === key ? null : key)} />
              ))}
            </ScrollView>
            <SearchBox value={search} onChange={setSearch} placeholder="Search number, file, module, uploader…" />
          </View>

          {loading ? (
            <Body size={13} color={S.graphite} style={{ textAlign: "center", paddingVertical: 28 }}>Loading records…</Body>
          ) : searched.length === 0 ? (
            <Body size={13} color={S.graphite} style={{ textAlign: "center", paddingVertical: 28, paddingHorizontal: 16 }}>
              {records.length === 0
                ? "No attachments yet. Files uploaded in Tickets, Vehicle In/Out, GRNs, Loans, Contracts or your Personal Vault appear here automatically."
                : "No attachments match your search."}
            </Body>
          ) : (
            <RecordsFolderBrowser
              records={searched}
              searchActive={search.trim().length > 0}
              onChanged={refreshRecords}
              rights={{ canCreate: rights.canCreate, canEdit: rights.canEdit, canDelete: rights.canDelete }}
              onFieldFocus={revealFocusedField}
            />
          )}
        </View>
      </SheetShell>
      <NewFolderDialog open={newFolderOpen} onClose={() => setNewFolderOpen(false)} onCreated={refreshRecords} />
    </ScrollView>
    </KeyboardAvoidingView>
  );
}
