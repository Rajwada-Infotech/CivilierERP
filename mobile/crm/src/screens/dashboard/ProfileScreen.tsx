// Profile & Settings — futuristic account hub backed by backend/routes/userProfile.js:
//   ProfileScreen   live profile fetch, photo upload/remove, display name editing, password change in a BottomSheet,
//                   effective page rights matrix (Rights tab), and recent login/activity log (Activity tab).
//   SettingsScreen  dark/light toggle, gradient accent theme orbs, data sync/cache refresh, and app update check.
import { useState } from "react";
import { ActivityIndicator, Image, Linking, Platform, RefreshControl, ScrollView, Share, Text, TextInput, View } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import * as Application from "expo-application";
import * as ImagePicker from "expo-image-picker";
import * as ImageManipulator from "expo-image-manipulator";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Activity, Bell, BellRing, Briefcase, Camera, Check, ChevronLeft, ChevronRight, Compass, Copy, Database, ExternalLink, Eye, EyeOff, Home, Inbox, KeyRound,
  LayoutGrid, LogIn, LogOut, Moon, Pencil, RefreshCw, RotateCw, Server, Settings, Share2, ShieldCheck, SlidersHorizontal, Sun, Trash2, UserRound,
} from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { isPrivilegedRole } from "@/auth/permissions";
import { roleText, useApprovalsWaiting } from "@/navigation/TopHeader";
import type { MainStackParamList } from "@/navigation/MainStack";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { API_BASE_URL } from "@/utils/apiBase";
import { pushAvailable, registerForPushAsync } from "@/notifications/pushNotifications";
import { checkForUpdateNow } from "@/updater/UpdateGate";
import { useAppVersion } from "@/hooks/useAppVersion";
import { ACCENTS, useBrand, useTheme, type AccentKey, type StartTab } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";
import { toast } from "@/components/Toast";
import { useHasCrm } from "@/screens/crm/crmRegisters";
import { useBellCount } from "@/screens/notifications/NotificationsScreen";
import { useHasMaintenance } from "@/screens/dashboard/MaintenanceScreen";
import {
  AccentAvatar, ActionBanner, ActionKey, BottomSheet, DOMAIN_TONE, Empty, ErrorText, Figure, FlatSections,
  HeroSurface, Kv, LinkRow, ON_ACCENT, ON_HERO, Pill, RoundKey, SearchField, Section, Tabs, Tap, fmtDate, joinDot, words,
} from "@/screens/crm/ui";

interface ProfileData {
  id: number | string;
  name: string;
  email: string;
  role: string;
  roleName?: string;
  created_datetime?: string | null;
  avatar_url?: string | null;
  showLoginReminders?: boolean;
}

interface ActivityRow {
  Id: number;
  EventType?: string;
  ActionType?: string;
  Resource?: string;
  IpAddress?: string;
  CreatedAt?: string;
}

function PasswordInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const b = useBrand();
  const [show, setShow] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary }}>{label}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", borderRadius: 14, backgroundColor: b.surface, borderWidth: 1, borderColor: b.border, paddingHorizontal: 14 }}>
        <TextInput value={value} onChangeText={onChange} secureTextEntry={!show} autoCapitalize="none" autoCorrect={false}
          placeholder="••••••••" placeholderTextColor={b.textFaint}
          style={{ flex: 1, paddingVertical: 12, color: b.textPrimary, fontFamily: fonts.body.regular, fontSize: 15 }} />
        <Tap onPress={() => setShow((v) => !v)} hitSlop={8} accessibilityRole="button" accessibilityLabel={show ? "Hide password" : "Show password"}>
          {show ? <EyeOff size={17} color={b.textSecondary} /> : <Eye size={17} color={b.textSecondary} />}
        </Tap>
      </View>
    </View>
  );
}

function ThemeSwitch({ on, onToggle, themeIcons = false }: { on: boolean; onToggle: () => void; themeIcons?: boolean }) {
  const b = useBrand();
  return (
    <Tap
      onPress={onToggle}
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      style={({ pressed }) => ({
        width: 52, height: 30, borderRadius: 15, padding: 3, justifyContent: "center",
        opacity: pressed ? 0.8 : 1,
        backgroundColor: on ? undefined : b.surfaceGlass,
        borderWidth: 1, borderColor: on ? b.accentBorder : b.border,
        overflow: "hidden",
      })}
    >
      {on ? (
        <LinearGradient colors={b.accentGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
          style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0 }} />
      ) : null}
      <View style={{
        width: 22, height: 22, borderRadius: 11, backgroundColor: "#FFFFFF",
        alignItems: "center", justifyContent: "center",
        alignSelf: on ? "flex-end" : "flex-start",
        shadowColor: "#000", shadowOpacity: 0.22, shadowRadius: 4, shadowOffset: { width: 0, height: 2 }, elevation: 2,
      }}>
        {themeIcons ? (on ? <Moon size={12} color={b.accent} /> : <Sun size={12} color="#D97706" />) : null}
      </View>
    </Tap>
  );
}

const copyText = async (label: string, text: string) => {
  try {
    if (Platform.OS === "web" && typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied`);
      return;
    }
    await Share.share({ message: text, title: label });
  } catch {
    toast.error(`Couldn't copy ${label.toLowerCase()}`);
  }
};

const fmtTimeOnly = (d?: string | null) => {
  if (!d) return "";
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return "";
  return dt.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
};

const dayBucket = (d?: string | null) => {
  if (!d) return "Earlier";
  const dt = new Date(d);
  if (isNaN(dt.getTime())) return "Earlier";
  const today = new Date();
  const yest = new Date();
  yest.setDate(today.getDate() - 1);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(dt, today)) return "Today";
  if (sameDay(dt, yest)) return "Yesterday";
  return dt.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
};

const VERB_PAST: Record<string, string> = {
  approve: "Approved", reject: "Rejected", create: "Created", update: "Updated", delete: "Deleted",
  submit: "Submitted", cancel: "Cancelled", void: "Voided", bounce: "Bounced", resubmit: "Resubmitted",
  "post-to-gl": "Posted to GL", "ready-for-approval": "Sent for approval", verify: "Verified",
  waive: "Requested waiver on", undo: "Undid", demand: "Raised demand on", "resync-schedule": "Resynced schedule on",
  "upload-avatar": "Updated profile photo", "change-password": "Changed password",
};

const titleWord = (s: string) => s.replace(/[-_]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

function describeActivity(a: ActivityRow, b: ReturnType<typeof useBrand>, nav: NativeStackNavigationProp<MainStackParamList>) {
  const ev = (a.EventType || a.ActionType || "").toLowerCase();
  const res = (a.Resource || "").trim();
  const ip = a.IpAddress === "::1" || a.IpAddress === "127.0.0.1" ? "Localhost" : a.IpAddress || "";

  if (ev === "login") {
    return { kind: "login" as const, title: "Signed in", sub: joinDot(fmtTimeOnly(a.CreatedAt), ip), icon: LogIn, tone: DOMAIN_TONE.finance, onPress: undefined };
  }
  if (ev === "logout") {
    return { kind: "login" as const, title: "Signed out", sub: joinDot(fmtTimeOnly(a.CreatedAt), ip), icon: LogOut, tone: b.textSecondary, onPress: undefined };
  }

  let title = titleWord(a.ActionType || a.EventType || "Activity");
  let icon = Activity;
  let tone: string = DOMAIN_TONE.sales;
  let onPress: (() => void) | undefined;

  if (/^[a-z0-9_-]+:\//i.test(res)) {
    const [mod, route] = res.split(":/");
    const cleanRoute = route ? titleWord(route.replace(/\//g, " ")) : "";
    title = `Opened ${titleWord(mod)}${cleanRoute ? ` · ${cleanRoute}` : ""}`;
    icon = Compass;
    tone = DOMAIN_TONE.legal;
  } else if (res.startsWith("/api/")) {
    const parts = res.replace(/^\/api\//, "").split("/").filter(Boolean);
    const isCrm = parts[0] === "crm";
    const segs = isCrm ? parts.slice(1) : parts;
    const entity = segs[0] || "record";
    const idSeg = segs.find((s) => /^\d+$/.test(s));
    const last = segs[segs.length - 1];
    const sub = last && !/^\d+$/.test(last) && last !== entity ? last : "";
    const verb = VERB_PAST[sub] || "Updated";
    const entityName = entity.replace(/s$/, "").replace(/-/g, " ");
    title = `${verb} ${entityName}${idSeg ? ` #${idSeg}` : ""}${sub && !VERB_PAST[sub] ? ` · ${titleWord(sub)}` : ""}`;
    tone = /approve|verify|post-to-gl/.test(last || "") ? DOMAIN_TONE.finance : /reject|cancel|void|bounce/.test(last || "") ? b.danger : DOMAIN_TONE.sales;

    if (isCrm && idSeg) {
      const idNum = Number(idSeg);
      if (entity === "bookings") onPress = () => nav.navigate("CrmBooking", { bookingId: idNum, title: `Booking #${idNum}` });
      else if (entity === "customers") onPress = () => nav.navigate("CrmCustomer", { customerId: idNum, title: `Customer #${idNum}` });
      else if (entity === "service-tickets") onPress = () => nav.navigate("CrmTicket", { ticketId: idNum });
      else if (entity === "invoices") onPress = () => nav.navigate("CrmInvoice", { invoiceId: idNum, title: `Invoice #${idNum}` });
      else if (entity === "money-receipts") onPress = () => nav.navigate("CrmMoneyReceipt", { receiptId: idNum, title: `Receipt #${idNum}` });
    }
  } else if (res) {
    title = `${title} · ${res}`;
  }

  return { kind: "action" as const, title, sub: joinDot(fmtTimeOnly(a.CreatedAt), ip), icon, tone, onPress };
}

export default function ProfileScreen() {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const qc = useQueryClient();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const { currentUser, canAccessPage, updateUser, logout } = useAuth();
  const hasCrm = useHasCrm();
  const hasMaintenance = useHasMaintenance();
  const [tab, setTab] = useState("profile");
  const [refreshing, setRefreshing] = useState(false);

  // Edit display name sheet
  const [nameSheet, setNameSheet] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [savingName, setSavingName] = useState(false);

  // Password change sheet
  const [pwdSheet, setPwdSheet] = useState(false);
  const [curPwd, setCurPwd] = useState("");
  const [nextPwd, setNextPwd] = useState("");
  const [againPwd, setAgainPwd] = useState("");
  const [pwdError, setPwdError] = useState<string | null>(null);
  const [savingPwd, setSavingPwd] = useState(false);

  // Photo sheet & sign-out confirmation
  const [photoSheet, setPhotoSheet] = useState(false);
  const [busyPhoto, setBusyPhoto] = useState(false);
  const [signOutSheet, setSignOutSheet] = useState(false);
  const [rightsSearch, setRightsSearch] = useState("");
  const [actFilter, setActFilter] = useState<"all" | "login" | "actions">("all");
  const [actSearch, setActSearch] = useState("");
  const [actLimit, setActLimit] = useState<25 | 50 | 100>(25);
  const [savingPref, setSavingPref] = useState(false);

  const userId = currentUser?.id;

  const profileQ = useQuery({
    queryKey: ["user-profile", userId],
    enabled: !!userId,
    queryFn: async () => {
      const r = await fetchWithAuth(`/api/user-profile/${userId}/profile`);
      if (!r.ok) throw new Error("Couldn't load profile");
      return (await r.json()) as ProfileData;
    },
  });

  const activityQ = useQuery({
    queryKey: ["user-activity", userId, actLimit],
    enabled: !!userId,
    queryFn: async () => {
      const r = await fetchWithAuth(`/api/user-profile/${userId}/activity?limit=${actLimit}`);
      if (!r.ok) throw new Error("Couldn't load activity");
      const data = await r.json();
      return Array.isArray(data) ? (data as ActivityRow[]) : [];
    },
  });

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([profileQ.refetch(), activityQ.refetch()]);
    setRefreshing(false);
  };

  const p = profileQ.data;
  const loginReminders = p?.showLoginReminders !== false;
  const displayName = p?.name || currentUser?.name || "Staff";
  const displayEmail = p?.email || currentUser?.email || "";
  const displayRole = roleText(p?.roleName || p?.role || currentUser?.role);
  const avatarUrl = p?.avatar_url || null;
  const initials = displayName.split(" ").filter(Boolean).map((n) => n[0]).join("").toUpperCase().slice(0, 2) || "?";
  const opens = [hasCrm && "CRM", canAccessPage("approval-inbox") && "Approvals", hasMaintenance && "Maintenance"].filter(Boolean).join(", ");
  const fullAccess = currentUser?.role ? isPrivilegedRole(currentUser.role) : false;
  const perms = currentUser?.pagePermissions ?? [];
  const approvalsWaiting = useApprovalsWaiting();
  const actionTotals = {
    view: perms.filter((x) => x.actions.includes("view")).length,
    create: perms.filter((x) => x.actions.includes("create")).length,
    edit: perms.filter((x) => x.actions.includes("edit")).length,
    delete: perms.filter((x) => x.actions.includes("delete")).length,
  };
  const activities = activityQ.data ?? [];
  const filteredPerms = rightsSearch.trim()
    ? perms.filter((perm) => perm.page.toLowerCase().includes(rightsSearch.trim().toLowerCase()))
    : perms;
  const describedActivities = activities.map((a) => ({ raw: a, ...describeActivity(a, b, nav) }));
  // Collapse immediate back-to-back duplicate hits (e.g. double-logged same endpoint within the same minute)
  const dedupedActivities: ((typeof describedActivities)[number] & { repeat: number })[] = [];
  for (const item of describedActivities) {
    const prev = dedupedActivities[dedupedActivities.length - 1];
    if (prev && prev.title === item.title && prev.sub === item.sub) {
      prev.repeat += 1;
    } else {
      dedupedActivities.push({ ...item, repeat: 1 });
    }
  }
  const loginCount = describedActivities.filter((a) => a.kind === "login").length;
  const actionCount = describedActivities.length - loginCount;
  const filteredActivity = dedupedActivities.filter((a) => {
    if (actFilter === "login" && a.kind !== "login") return false;
    if (actFilter === "actions" && a.kind !== "action") return false;
    if (actSearch.trim()) {
      const q = actSearch.trim().toLowerCase();
      return `${a.title} ${a.raw.Resource || ""} ${a.raw.IpAddress || ""}`.toLowerCase().includes(q);
    }
    return true;
  });
  const activityDays: { day: string; rows: typeof filteredActivity }[] = [];
  for (const row of filteredActivity) {
    const day = dayBucket(row.raw.CreatedAt);
    const cur = activityDays[activityDays.length - 1];
    if (cur && cur.day === day) cur.rows.push(row);
    else activityDays.push({ day, rows: [row] });
  }

  const toggleLoginReminders = async () => {
    if (!userId || savingPref) return;
    const next = !loginReminders;
    const show = (on: boolean) => qc.setQueryData<ProfileData>(["user-profile", userId], (old) => (old ? { ...old, showLoginReminders: on } : old));
    show(next);
    setSavingPref(true);
    try {
      const r = await fetchWithAuth(`/api/user-profile/${userId}/preferences`, {
        method: "PATCH", body: JSON.stringify({ showLoginReminders: next }),
      });
      if (!r.ok) throw new Error("Couldn't save preference");
      toast.success(next ? "Login reminders enabled" : "Login reminders turned off");
    } catch (e) {
      show(!next);
      toast.error((e as Error).message);
    } finally {
      setSavingPref(false);
    }
  };

  const saveName = async () => {
    if (!userId || !draftName.trim()) return toast.error("Enter your name");
    setSavingName(true);
    try {
      const r = await fetchWithAuth(`/api/user-profile/${userId}/profile`, {
        method: "PATCH", body: JSON.stringify({ name: draftName.trim() }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "Couldn't update name");
      updateUser({ name: draftName.trim() });
      toast.success("Display name updated");
      setNameSheet(false);
      void qc.invalidateQueries({ queryKey: ["user-profile", userId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSavingName(false);
    }
  };

  const savePassword = async () => {
    if (!userId) return;
    setPwdError(null);
    if (!curPwd || !nextPwd) return setPwdError("Enter your current and new password.");
    if (nextPwd.length < 6) return setPwdError("The new password must be at least 6 characters.");
    if (nextPwd !== againPwd) return setPwdError("The new passwords don't match.");
    setSavingPwd(true);
    try {
      const r = await fetchWithAuth(`/api/user-profile/${userId}/change-password`, {
        method: "POST", body: JSON.stringify({ current_password: curPwd, new_password: nextPwd }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "Couldn't change the password.");
      toast.success("Password changed");
      setCurPwd(""); setNextPwd(""); setAgainPwd(""); setPwdSheet(false);
    } catch (e) {
      setPwdError((e as Error).message);
    } finally {
      setSavingPwd(false);
    }
  };

  const pickPhoto = async () => {
    if (!userId || busyPhoto) return;
    const pick = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsEditing: true, aspect: [1, 1], quality: 0.8 });
    if (pick.canceled || !pick.assets?.[0]?.uri) return;
    setBusyPhoto(true);
    try {
      const main = await ImageManipulator.manipulateAsync(
        pick.assets[0].uri,
        [{ resize: { width: 320 } }],
        { compress: 0.72, format: ImageManipulator.SaveFormat.JPEG, base64: true },
      );
      const thumb = await ImageManipulator.manipulateAsync(
        pick.assets[0].uri,
        [{ resize: { width: 96 } }],
        { compress: 0.65, format: ImageManipulator.SaveFormat.JPEG, base64: true },
      );
      if (!main.base64) throw new Error("Couldn't read image");
      const r = await fetchWithAuth(`/api/user-profile/${userId}/upload-avatar`, {
        method: "POST",
        body: JSON.stringify({
          avatar: `data:image/jpeg;base64,${main.base64}`,
          thumb: thumb.base64 ? `data:image/jpeg;base64,${thumb.base64}` : undefined,
        }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "Couldn't upload photo");
      toast.success("Profile photo updated");
      setPhotoSheet(false);
      void qc.invalidateQueries({ queryKey: ["user-profile", userId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusyPhoto(false);
    }
  };

  const removePhoto = async () => {
    if (!userId || busyPhoto) return;
    setBusyPhoto(true);
    try {
      const r = await fetchWithAuth(`/api/user-profile/${userId}/avatar`, { method: "DELETE" });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || "Couldn't remove photo");
      toast.success("Profile photo removed");
      setPhotoSheet(false);
      void qc.invalidateQueries({ queryKey: ["user-profile", userId] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusyPhoto(false);
    }
  };

  const tabs = [
    { key: "profile", label: "Profile" },
    { key: "rights", label: "Rights", count: fullAccess ? undefined : perms.length },
    { key: "activity", label: "Activity", count: activities.length || undefined },
  ];

  const line = { borderBottomWidth: 1, borderBottomColor: b.border } as const;

  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingTop: insets.top + 8, borderBottomWidth: 1, borderBottomColor: b.border }}>
        <View style={{ width: "100%", maxWidth: 680, alignSelf: "center" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingBottom: 2, minHeight: 50 }}>
            <RoundKey icon={ChevronLeft} label="Back" onPress={() => nav.goBack()} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} accessibilityRole="header" style={{ fontSize: 17, lineHeight: 23, fontFamily: fonts.heading.semibold, letterSpacing: -0.4, color: b.textPrimary }}>
                My profile
              </Text>
              <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                {displayRole || "Staff account"}
              </Text>
            </View>
            <RoundKey icon={Settings} label="Settings" onPress={() => nav.navigate("Settings")} />
          </View>
          <Tabs tabs={tabs} value={tab} onChange={setTab} />
        </View>
      </View>

      <ScrollView
        key={tab}
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 18, paddingTop: 16, paddingBottom: insets.bottom + 36, gap: 20 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
      >
        {tab === "profile" ? (
          <>
            <HeroSurface padding={18}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
                <Tap onPress={() => setPhotoSheet(true)} accessibilityRole="button" accessibilityLabel="Change profile photo"
                  style={({ pressed }) => ({ opacity: pressed ? 0.8 : 1 })}>
                  {avatarUrl ? (
                    <Image source={{ uri: avatarUrl }} style={{ width: 62, height: 62, borderRadius: 31, borderWidth: 2, borderColor: "rgba(255,255,255,0.28)" }} />
                  ) : (
                    <AccentAvatar text={initials} size={62} />
                  )}
                  <View style={{ position: "absolute", right: -2, bottom: -2, width: 24, height: 24, borderRadius: 12, backgroundColor: b.accent, borderWidth: 2, borderColor: b.heroMid, alignItems: "center", justifyContent: "center" }}>
                    <Camera size={12} color="#fff" />
                  </View>
                </Tap>
                <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                  <Text numberOfLines={1} style={{ fontSize: 20, lineHeight: 25, fontFamily: fonts.heading.semibold, color: ON_HERO.primary, letterSpacing: -0.4 }}>
                    {displayName}
                  </Text>
                  <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.body.regular, color: ON_HERO.secondary }}>
                    {displayEmail}
                  </Text>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 }}>
                    <View style={{ borderRadius: 999, backgroundColor: ON_HERO.glass, paddingHorizontal: 10, paddingVertical: 3 }}>
                      <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: ON_HERO.primary }}>{displayRole || "Staff"}</Text>
                    </View>
                    {p?.created_datetime ? (
                      <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: ON_HERO.secondary }}>Since {fmtDate(p.created_datetime)}</Text>
                    ) : null}
                  </View>
                </View>
                <Tap onPress={() => { setDraftName(displayName); setNameSheet(true); }} accessibilityLabel="Edit display name"
                  style={({ pressed }) => ({ width: 38, height: 38, borderRadius: 19, backgroundColor: ON_HERO.glass, alignItems: "center", justifyContent: "center", opacity: pressed ? 0.65 : 1 })}>
                  <Pencil size={16} color={ON_HERO.primary} />
                </Tap>
              </View>
            </HeroSurface>

            <View style={{ flexDirection: "row", gap: 10 }}>
              <Figure
                label="Access"
                value={fullAccess ? "Full access" : `${perms.length} page${perms.length === 1 ? "" : "s"}`}
                tone={DOMAIN_TONE.legal}
                sub={opens || "Home only"}
                onPress={() => setTab("rights")}
              />
              <Figure
                label="Activity"
                value={activityQ.isLoading ? "…" : String(activities.length)}
                tone={DOMAIN_TONE.finance}
                sub={activities[0]?.CreatedAt ? `Last ${fmtDate(activities[0].CreatedAt)}` : "View recent log"}
                onPress={() => setTab("activity")}
              />
            </View>

            {approvalsWaiting > 0 && canAccessPage("approval-inbox") ? (
              <ActionBanner
                tone="amber"
                icon={Inbox}
                title={`${approvalsWaiting} approval${approvalsWaiting === 1 ? "" : "s"} waiting on you`}
                sub="Review and approve or send back from Approval Inbox"
                cta="Open ›"
                onPress={() => nav.navigate("Approvals")}
              />
            ) : null}

            <FlatSections.Provider value>
              <Section title="Details">
                <Tap onPress={() => { if (displayEmail) void copyText("Email", displayEmail); }} disabled={!displayEmail}
                  style={({ pressed }) => ({ ...line, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 12, opacity: pressed ? 0.65 : 1 })}>
                  <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: b.textSecondary }}>Email</Text>
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
                    <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary }}>{displayEmail || "—"}</Text>
                    {displayEmail ? <Copy size={13} color={b.textFaint} /> : null}
                  </View>
                </Tap>
                <Kv label="Role" value={displayRole || "Staff"} />
                {p?.created_datetime ? <Kv label="Member since" value={fmtDate(p.created_datetime)} /> : null}
                {userId ? (
                  <Tap onPress={() => { void copyText("User ID", `#${userId}`); }}
                    style={({ pressed }) => ({ ...line, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 12, opacity: pressed ? 0.65 : 1 })}>
                    <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: b.textSecondary }}>User ID</Text>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text style={{ fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary, fontVariant: ["tabular-nums"] }}>#{userId}</Text>
                      <Copy size={13} color={b.textFaint} />
                    </View>
                  </Tap>
                ) : null}
              </Section>

              <Section title="Preferences">
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 10 }}>
                  <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 12 }}>
                    <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: `${DOMAIN_TONE.finance}20`, alignItems: "center", justifyContent: "center" }}>
                      <BellRing size={18} color={DOMAIN_TONE.finance} />
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Login reminders</Text>
                      <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>Show due reminders popup on web sign-in</Text>
                    </View>
                  </View>
                  <ThemeSwitch on={loginReminders} onToggle={() => { void toggleLoginReminders(); }} />
                </View>
              </Section>

              <Section title="Account & security">
                <View style={line}>
                  <LinkRow icon={Pencil} tone={DOMAIN_TONE.sales} title="Edit display name" sub={displayName}
                    onPress={() => { setDraftName(displayName); setNameSheet(true); }} />
                </View>
                <View style={line}>
                  <LinkRow icon={Camera} tone={DOMAIN_TONE.legal} title="Profile photo" sub={avatarUrl ? "Change or remove photo" : "Upload a staff photo"}
                    onPress={() => setPhotoSheet(true)} />
                </View>
                <View style={line}>
                  <LinkRow icon={KeyRound} tone={DOMAIN_TONE.urgent} title="Change password" sub="Update your CivilierERP sign-in password"
                    onPress={() => { setPwdError(null); setPwdSheet(true); }} />
                </View>
                <View style={line}>
                  <LinkRow icon={SlidersHorizontal} tone={b.accent} title="Appearance & data sync" sub="Dark/light mode, start tab & CRM cache"
                    onPress={() => nav.navigate("Settings")} />
                </View>
                <LinkRow icon={LogOut} tone={b.danger} title="Sign out" sub={displayEmail}
                  onPress={() => setSignOutSheet(true)} />
              </Section>
            </FlatSections.Provider>
          </>
        ) : tab === "rights" ? (
          <FlatSections.Provider value>
            {!fullAccess && perms.length > 0 ? (
              <>
                <View style={{ flexDirection: "row", gap: 8 }}>
                  {[
                    { label: "View", count: actionTotals.view, tone: DOMAIN_TONE.sales },
                    { label: "Create", count: actionTotals.create, tone: DOMAIN_TONE.finance },
                    { label: "Edit", count: actionTotals.edit, tone: DOMAIN_TONE.legal },
                    { label: "Delete", count: actionTotals.delete, tone: b.danger },
                  ].map((x) => (
                    <View key={x.label} style={{ flex: 1, borderRadius: 14, paddingVertical: 10, paddingHorizontal: 8, backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border, alignItems: "center", gap: 2 }}>
                      <Text style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: x.tone, fontVariant: ["tabular-nums"] }}>{x.count}</Text>
                      <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{x.label}</Text>
                    </View>
                  ))}
                </View>
                <SearchField value={rightsSearch} onChangeText={setRightsSearch} placeholder="Filter granted pages…"
                  onClear={rightsSearch ? () => setRightsSearch("") : undefined} />
              </>
            ) : null}
            <Section title={fullAccess ? "Full system access" : `Granted pages (${filteredPerms.length})`}>
              {fullAccess ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12 }}>
                  <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: b.successSoft, alignItems: "center", justifyContent: "center" }}>
                    <ShieldCheck size={19} color={b.success} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{displayRole}</Text>
                    <Text style={{ fontSize: 13, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                      Your role grants view, create, edit and delete rights across all CRM modules.
                    </Text>
                  </View>
                </View>
              ) : filteredPerms.length === 0 ? (
                <Empty text={rightsSearch ? `No granted pages match "${rightsSearch.trim()}".` : "No module permissions assigned. Ask your admin to update Menu Rights."} />
              ) : (
                filteredPerms.map((perm) => (
                  <View key={perm.page} style={{ ...line, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingVertical: 12 }}>
                    <Text style={{ flex: 1, fontSize: 14.5, fontFamily: fonts.body.medium, color: b.textPrimary }}>
                      {words(perm.page.replace(/^crm-/, "").replace(/-/g, " "))}
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, justifyContent: "flex-end" }}>
                      {perm.actions.map((a) => <Pill key={a} label={a} />)}
                    </View>
                  </View>
                ))
              )}
            </Section>
            {fullAccess ? null : (
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                Set by your Menu Rights on the web. Ask your admin to change them.
              </Text>
            )}
          </FlatSections.Provider>
        ) : (
          <FlatSections.Provider value>
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Figure label="Sign-ins" value={String(loginCount)} tone={DOMAIN_TONE.finance} sub="Sessions" onPress={() => setActFilter(actFilter === "login" ? "all" : "login")} />
              <Figure label="Actions" value={String(actionCount)} tone={DOMAIN_TONE.sales} sub="API & pages" onPress={() => setActFilter(actFilter === "actions" ? "all" : "actions")} />
            </View>

            <SearchField value={actSearch} onChangeText={setActSearch} placeholder="Search activity, booking, or IP…"
              onClear={actSearch ? () => setActSearch("") : undefined} />

            {/* iOS-style segmented control */}
            <View style={{ flexDirection: "row", padding: 3, borderRadius: 14, backgroundColor: b.surfaceCard, borderWidth: 1, borderColor: b.border }}>
              {([["all", "All"], ["login", "Sign-ins"], ["actions", "Actions"]] as const).map(([k, lbl]) => {
                const on = actFilter === k;
                return (
                  <Tap key={k} onPress={() => setActFilter(k)} accessibilityRole="tab" accessibilityState={{ selected: on }}
                    style={{ flex: 1, alignItems: "center", paddingVertical: 8, borderRadius: 11, backgroundColor: on ? b.accentSoft : "transparent" }}>
                    <Text style={{ fontSize: 13, fontFamily: on ? fonts.heading.semibold : fonts.body.medium, color: on ? b.accent : b.textSecondary }}>{lbl}</Text>
                  </Tap>
                );
              })}
            </View>

            {activityQ.isLoading ? (
              <ActivityIndicator color={b.accent} style={{ paddingVertical: 24 }} />
            ) : activityQ.error ? (
              <ErrorText error={activityQ.error} />
            ) : activityDays.length === 0 ? (
              <Empty text={actSearch ? `No activity matches "${actSearch.trim()}".` : "No activity recorded for this filter."} />
            ) : (
              <>
                {activityDays.map((grp) => (
                  <Section key={grp.day} title={grp.day} right={<Text style={{ fontSize: 12.5, fontFamily: fonts.body.medium, color: b.textSecondary }}>{grp.rows.length}</Text>}>
                    {grp.rows.map((a, idx) => (
                      <Tap key={a.raw.Id} disabled={!a.onPress} onPress={a.onPress}
                        style={({ pressed }) => ({
                          flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12,
                          borderBottomWidth: idx === grp.rows.length - 1 ? 0 : 1, borderBottomColor: b.border,
                          opacity: pressed ? 0.65 : 1,
                        })}>
                        <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: `${a.tone}1C`, borderWidth: 1, borderColor: `${a.tone}32`, alignItems: "center", justifyContent: "center" }}>
                          <a.icon size={17} color={a.tone} />
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{a.title}</Text>
                            {a.repeat > 1 ? (
                              <View style={{ borderRadius: 999, backgroundColor: b.surfaceGlass, paddingHorizontal: 7, paddingVertical: 1.5 }}>
                                <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>×{a.repeat}</Text>
                              </View>
                            ) : null}
                          </View>
                          <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{a.sub}</Text>
                        </View>
                        {a.onPress ? <ChevronRight size={17} color={b.textFaint} /> : null}
                      </Tap>
                    ))}
                  </Section>
                ))}
                {activities.length >= actLimit && actLimit < 100 ? (
                  <ActionKey outline label={activityQ.isFetching ? "Loading…" : `Load more (up to ${actLimit === 25 ? 50 : 100})`}
                    onPress={() => setActLimit((l) => (l === 25 ? 50 : 100))} />
                ) : null}
              </>
            )}
          </FlatSections.Provider>
        )}
      </ScrollView>

      <BottomSheet open={nameSheet} title="Edit display name" onClose={() => { if (!savingName) setNameSheet(false); }}>
        <View style={{ gap: 12 }}>
          <TextInput
            value={draftName}
            onChangeText={setDraftName}
            placeholder="Your full name"
            placeholderTextColor={b.textFaint}
            autoFocus
            style={{ borderRadius: 14, backgroundColor: b.surface, borderWidth: 1, borderColor: b.border, paddingHorizontal: 14, paddingVertical: 12, color: b.textPrimary, fontFamily: fonts.body.regular, fontSize: 15 }}
          />
          <View style={{ flexDirection: "row", gap: 10 }}>
            <ActionKey label="Cancel" outline tone={b.textSecondary} onPress={() => { if (!savingName) setNameSheet(false); }} />
            <ActionKey label={savingName ? "Saving…" : "Save"} onPress={saveName} />
          </View>
        </View>
      </BottomSheet>

      <BottomSheet open={pwdSheet} title="Change password" onClose={() => { if (!savingPwd) setPwdSheet(false); }}>
        <View style={{ gap: 12 }}>
          <PasswordInput label="Current password" value={curPwd} onChange={setCurPwd} />
          <PasswordInput label="New password" value={nextPwd} onChange={setNextPwd} />
          <PasswordInput label="Confirm new password" value={againPwd} onChange={setAgainPwd} />
          {pwdError ? <Text style={{ color: b.danger, fontSize: 13, fontFamily: fonts.body.medium }}>{pwdError}</Text> : null}
          <View style={{ flexDirection: "row", gap: 10, marginTop: 4 }}>
            <ActionKey label="Cancel" outline tone={b.textSecondary} onPress={() => { if (!savingPwd) setPwdSheet(false); }} />
            <ActionKey label={savingPwd ? "Saving…" : "Update password"} onPress={savePassword} />
          </View>
        </View>
      </BottomSheet>

      <BottomSheet open={photoSheet} title="Profile photo" onClose={() => { if (!busyPhoto) setPhotoSheet(false); }}>
        <View style={{ gap: 10 }}>
          <ActionKey icon={Camera} label={busyPhoto ? "Uploading…" : "Choose from library"} onPress={pickPhoto} />
          {avatarUrl ? (
            <ActionKey icon={Trash2} label="Remove photo" outline tone={b.danger} onPress={removePhoto} />
          ) : null}
          <ActionKey label="Cancel" outline tone={b.textSecondary} onPress={() => { if (!busyPhoto) setPhotoSheet(false); }} />
        </View>
      </BottomSheet>

      <BottomSheet open={signOutSheet} title="Sign out?" onClose={() => setSignOutSheet(false)}>
        <View style={{ gap: 12 }}>
          <Text style={{ fontSize: 14, lineHeight: 20, fontFamily: fonts.body.regular, color: b.textSecondary }}>
            You'll need your email and password to sign back in to Civilier CRM.
          </Text>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <ActionKey label="Cancel" outline tone={b.textSecondary} onPress={() => setSignOutSheet(false)} />
            <ActionKey label="Sign out" tone={b.danger} onPress={() => { setSignOutSheet(false); void logout(); }} />
          </View>
        </View>
      </BottomSheet>
    </View>
  );
}

export function SettingsScreen() {
  const b = useBrand();
  const insets = useSafeAreaInsets();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const qc = useQueryClient();
  const { currentUser } = useAuth();
  const { mode, toggleMode, accentKey, setAccent, startTab, setStartTab } = useTheme();
  const { appVersion } = useAppVersion();
  const unreadBell = useBellCount();
  const [checking, setChecking] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [regPush, setRegPush] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const userId = currentUser?.id;
  const profileQ = useQuery({
    queryKey: ["user-profile", userId],
    enabled: !!userId,
    queryFn: async () => {
      const r = await fetchWithAuth(`/api/user-profile/${userId}/profile`);
      if (!r.ok) return null as ProfileData | null;
      return (await r.json()) as ProfileData;
    },
  });

  const displayName = profileQ.data?.name || currentUser?.name || "Staff";
  const displayRole = roleText(profileQ.data?.roleName || profileQ.data?.role || currentUser?.role);
  const displayEmail = profileQ.data?.email || currentUser?.email || "";
  const avatarUrl = profileQ.data?.avatar_url || null;
  const initials = displayName.split(" ").filter(Boolean).map((n) => n[0]).join("").toUpperCase().slice(0, 2) || "?";
  const platformLabel = Platform.OS === "web" ? "Web" : Platform.OS === "ios" ? "iOS" : "Android";
  const heroSub = joinDot(
    displayRole && displayRole.toLowerCase() !== displayName.toLowerCase() ? displayRole : "",
    displayEmail,
  ) || displayRole || "Signed in";

  const checkUpdate = async () => {
    if (Platform.OS !== "android") return toast.info("Updates are installed from the Android app.");
    setChecking(true);
    const r = await checkForUpdateNow();
    setChecking(false);
    if (r === "latest") toast.success("You have the latest version.");
    else if (r === "unavailable") toast.error("Couldn't check for updates. Check your connection.");
  };

  const refreshData = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      await qc.invalidateQueries();
      toast.success("Synced latest CRM data");
    } finally {
      setSyncing(false);
    }
  };

  const clearCache = async () => {
    if (clearing) return;
    setClearing(true);
    try {
      await qc.resetQueries();
      toast.success("Local cache cleared — screens will reload fresh data");
    } finally {
      setClearing(false);
    }
  };

  const retryPush = async () => {
    if (!pushAvailable) return toast.info("Push notifications require the installed Android APK.");
    if (regPush) return;
    setRegPush(true);
    try {
      const tok = await registerForPushAsync("crm");
      if (tok) toast.success("Push notifications registered");
      else toast.error("Couldn't register push — check notification permissions");
    } finally {
      setRegPush(false);
    }
  };

  const shareDiagnostics = async () => {
    const installed = Application.nativeApplicationVersion ? `${Application.nativeApplicationVersion} (${Application.nativeBuildVersion})` : "Web bundle";
    const report = [
      `Civilier CRM Diagnostics`,
      `User: ${displayName} (${displayEmail || "—"})`,
      `Role: ${displayRole || "—"}`,
      `Platform: ${Platform.OS}`,
      `App: ${installed}`,
      `Server: ${appVersion || "—"}`,
      `Endpoint: ${API_BASE_URL}`,
      `Theme: ${mode} (${ACCENTS[accentKey].label})`,
      `Start tab: ${startTab}`,
      `Push: ${pushAvailable ? "Supported" : "Unavailable on web / Expo Go"}`,
    ].join("\n");
    await copyText("Diagnostics", report);
  };

  const line = { borderBottomWidth: 1, borderBottomColor: b.border } as const;
  const fact = (label: string, value: string) => (
    <View key={label} style={{ ...line, flexDirection: "row", justifyContent: "space-between", gap: 16, paddingVertical: 11 }}>
      <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: b.textSecondary }}>{label}</Text>
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary, textAlign: "right", fontVariant: ["tabular-nums"] }}>{value || "—"}</Text>
    </View>
  );

  const startTabChoices: { key: StartTab; label: string; icon: typeof Home }[] = [
    { key: "Home", label: "Home", icon: Home },
    { key: "Bookings", label: "Bookings", icon: Briefcase },
    { key: "CRM", label: "CRM", icon: LayoutGrid },
  ];

  const themeChoices: { key: "dark" | "light"; title: string; sub: string; bg: string; card: string; bar: string; ink: string; line: string }[] = [
    { key: "dark", title: "Obsidian Dark", sub: "Deep sapphire contrast", bg: "#060A17", card: "#101933", bar: "#38BDF8", ink: "#F1F5F9", line: "rgba(148,163,184,0.18)" },
    { key: "light", title: "Ice Slate", sub: "Crisp daylight clarity", bg: "#E7EFF9", card: "#FFFFFF", bar: "#0284C7", ink: "#0F172A", line: "rgba(15,23,42,0.09)" },
  ];

  return (
    <View style={{ flex: 1 }}>
      <View style={{ paddingTop: insets.top + 8, borderBottomWidth: 1, borderBottomColor: b.border }}>
        <View style={{ width: "100%", maxWidth: 680, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingBottom: 12, minHeight: 50 }}>
          <RoundKey icon={ChevronLeft} label="Back" onPress={() => nav.goBack()} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} accessibilityRole="header" style={{ fontSize: 17, lineHeight: 23, fontFamily: fonts.heading.semibold, letterSpacing: -0.4, color: b.textPrimary }}>
              Settings
            </Text>
            <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary }}>
              System preferences & diagnostics
            </Text>
          </View>
          <Tap onPress={() => nav.navigate("Profile")} accessibilityRole="button" accessibilityLabel="My profile"
            style={({ pressed }) => ({ opacity: pressed ? 0.72 : 1 })}>
            <AccentAvatar text={initials} size={40} uri={avatarUrl} />
          </Tap>
        </View>
      </View>

      <ScrollView
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingTop: 16, paddingBottom: insets.bottom + 36, gap: 14 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refreshData(); setRefreshing(false); }} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
      >
        <HeroSurface padding={18}>
          <Tap onPress={() => nav.navigate("Profile")} accessibilityRole="button"
            style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, opacity: pressed ? 0.8 : 1 })}>
            <View style={{ position: "relative" }}>
              <AccentAvatar text={initials} size={50} uri={avatarUrl} />
              <View style={{ position: "absolute", right: 0, bottom: 0, width: 13, height: 13, borderRadius: 7, backgroundColor: "#10B981", borderWidth: 2, borderColor: b.heroFrom }} />
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text numberOfLines={1} style={{ fontSize: 18, fontFamily: fonts.heading.semibold, color: ON_HERO.primary, letterSpacing: -0.3 }}>
                {displayName}
              </Text>
              <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: ON_HERO.secondary }}>
                {heroSub}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6, backgroundColor: ON_HERO.glass, borderWidth: 1, borderColor: "rgba(255,255,255,0.22)" }}>
              <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: ON_HERO.primary }}>Profile</Text>
              <ChevronRight size={14} color={ON_HERO.secondary} />
            </View>
          </Tap>

          <View style={{ flexDirection: "row", marginTop: 15, paddingTop: 13, borderTopWidth: 1, borderTopColor: ON_HERO.glass }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: ON_HERO.secondary }}>Server</Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: "#10B981" }} />
                <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: ON_HERO.primary, fontVariant: ["tabular-nums"] }}>
                  {appVersion && appVersion !== "…" ? `v${appVersion}` : "Online"}
                </Text>
              </View>
            </View>
            <View style={{ width: 1, backgroundColor: ON_HERO.glass, marginHorizontal: 12 }} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: ON_HERO.secondary }}>Platform</Text>
              <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: ON_HERO.primary }}>{platformLabel}</Text>
            </View>
            <View style={{ width: 1, backgroundColor: ON_HERO.glass, marginHorizontal: 12 }} />
            <View style={{ flex: 1, alignItems: "flex-end", gap: 2 }}>
              <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: ON_HERO.secondary }}>Start tab</Text>
              <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: ON_HERO.primary }}>{startTab}</Text>
            </View>
          </View>
        </HeroSurface>

        <View style={{ flexDirection: "row", gap: 10 }}>
          <Figure
            label="Sync status"
            value={syncing ? "Syncing…" : "Up to date"}
            tone={DOMAIN_TONE.finance}
            sub="Tap to refresh all CRM data"
            onPress={refreshData}
          />
          <Figure
            label="Alerts"
            value={String(unreadBell)}
            tone={unreadBell > 0 ? DOMAIN_TONE.urgent : DOMAIN_TONE.sales}
            sub={unreadBell > 0 ? "Unread notifications" : "All caught up"}
            onPress={() => nav.navigate("Notifications")}
          />
        </View>

        <Section title="Appearance" icon={SlidersHorizontal}>
          <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary, marginBottom: 10 }}>Display mode</Text>
          <View style={{ flexDirection: "row", gap: 10 }}>
            {themeChoices.map((opt) => {
              const on = mode === opt.key;
              return (
                <Tap
                  key={opt.key}
                  onPress={() => {
                    if (!on) {
                      toggleMode();
                      toast.success(`Switched to ${opt.title}`);
                    }
                  }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  style={({ pressed }) => ({
                    flex: 1, borderRadius: 16, overflow: "hidden",
                    borderWidth: on ? 1.5 : 1,
                    borderColor: on ? b.accent : b.border,
                    backgroundColor: opt.bg,
                    opacity: pressed ? 0.85 : 1,
                    ...(on ? { shadowColor: b.accent, shadowOpacity: 0.28, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 4 } : {}),
                  })}
                >
                  {/* Miniature macOS-style UI preview */}
                  <View style={{ padding: 10, gap: 6 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                      <View style={{ width: 28, height: 6, borderRadius: 3, backgroundColor: opt.bar }} />
                      <View style={{ flexDirection: "row", gap: 3 }}>
                        <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: "#10B981" }} />
                        <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: "#6366F1" }} />
                      </View>
                    </View>
                    <View style={{ borderRadius: 9, backgroundColor: opt.card, borderWidth: 1, borderColor: opt.line, padding: 8, gap: 5 }}>
                      <View style={{ width: "68%", height: 5, borderRadius: 2.5, backgroundColor: opt.ink, opacity: 0.78 }} />
                      <View style={{ width: "44%", height: 4, borderRadius: 2, backgroundColor: opt.ink, opacity: 0.26 }} />
                    </View>
                  </View>

                  <View style={{
                    flexDirection: "row", alignItems: "center", justifyContent: "space-between",
                    paddingHorizontal: 11, paddingVertical: 9,
                    backgroundColor: opt.card, borderTopWidth: 1, borderTopColor: opt.line,
                  }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 }}>
                      {opt.key === "dark" ? <Moon size={13.5} color={on ? b.accent : opt.ink} /> : <Sun size={13.5} color={on ? b.accent : "#D97706"} />}
                      <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: on ? fonts.heading.semibold : fonts.body.medium, color: opt.ink }}>
                        {opt.title}
                      </Text>
                    </View>
                    {on ? (
                      <LinearGradient colors={b.accentGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                        style={{ width: 18, height: 18, borderRadius: 9, alignItems: "center", justifyContent: "center" }}>
                        <Check size={11} color="#FFFFFF" strokeWidth={3} />
                      </LinearGradient>
                    ) : (
                      <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: opt.line }} />
                    )}
                  </View>
                </Tap>
              );
            })}
          </View>

          <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary, marginTop: 15, marginBottom: 10 }}>Accent colour</Text>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            {(Object.keys(ACCENTS) as AccentKey[]).map((k) => {
              const on = accentKey === k;
              return (
                <Tap key={k} onPress={() => setAccent(k)} accessibilityRole="button" accessibilityLabel={ACCENTS[k].label} accessibilityState={{ selected: on }}
                  style={({ pressed }) => ({ flex: 1, alignItems: "center", gap: 6, opacity: pressed ? 0.75 : 1 })}>
                  <View style={{ width: 42, height: 42, borderRadius: 21, padding: 3, borderWidth: 2, borderColor: on ? b.accent : "transparent" }}>
                    <LinearGradient colors={ACCENTS[k].grad} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                      style={{ flex: 1, borderRadius: 18, alignItems: "center", justifyContent: "center" }}>
                      {on ? <Check size={16} color="#FFFFFF" strokeWidth={3} /> : null}
                    </LinearGradient>
                  </View>
                  <Text style={{ fontSize: 11.5, fontFamily: fonts.body.medium, color: on ? b.textPrimary : b.textSecondary }}>{ACCENTS[k].label}</Text>
                </Tap>
              );
            })}
          </View>

          <View style={{ height: 1, backgroundColor: b.border, marginVertical: 15 }} />

          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
              <Compass size={15} color={b.accent} />
              <Text style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Default start tab</Text>
            </View>
            <Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>Opens on launch</Text>
          </View>

          <View style={{ flexDirection: "row", padding: 4, borderRadius: 14, backgroundColor: b.surface, borderWidth: 1, borderColor: b.border, marginTop: 10, gap: 4 }}>
            {startTabChoices.map((t) => {
              const on = startTab === t.key;
              const Icon = t.icon;
              return (
                <Tap
                  key={t.key}
                  onPress={() => { setStartTab(t.key); toast.success(`Default start tab set to ${t.label}`); }}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  style={({ pressed }) => ({
                    flex: 1, borderRadius: 10, overflow: "hidden", opacity: pressed ? 0.85 : 1,
                    ...(on ? { shadowColor: b.accent, shadowOpacity: 0.28, shadowRadius: 8, shadowOffset: { width: 0, height: 3 }, elevation: 3 } : {}),
                  })}
                >
                  {on ? (
                    <LinearGradient colors={b.accentGradient} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }}
                      style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 9 }}>
                      <Icon size={14} color={ON_ACCENT} />
                      <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: ON_ACCENT }}>{t.label}</Text>
                    </LinearGradient>
                  ) : (
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 9 }}>
                      <Icon size={14} color={b.textSecondary} />
                      <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary }}>{t.label}</Text>
                    </View>
                  )}
                </Tap>
              );
            })}
          </View>
        </Section>

        <Section title="Data & sync" icon={Database}>
          <View style={line}>
            <LinkRow title={syncing ? "Syncing…" : "Refresh all CRM data"} sub="Fetch latest dashboards, bookings & approvals" icon={RotateCw} tone={DOMAIN_TONE.sales}
              onPress={syncing ? undefined : refreshData} />
          </View>
          <View style={line}>
            <LinkRow title={clearing ? "Clearing…" : "Clear local cache"} sub="Reset stored query cache without signing out" icon={Database} tone={DOMAIN_TONE.urgent}
              onPress={clearing ? undefined : clearCache} />
          </View>
          <View style={line}>
            <LinkRow title="Notifications" sub={unreadBell > 0 ? `${unreadBell} unread alerts` : "Manage CRM alerts"} icon={Bell} tone={DOMAIN_TONE.finance}
              right={unreadBell > 0 ? <Pill label={String(unreadBell)} tone={DOMAIN_TONE.urgent} /> : undefined}
              onPress={() => nav.navigate("Notifications")} />
          </View>
          <LinkRow title={regPush ? "Registering…" : "Push notifications"}
            sub={pushAvailable ? "Active on this Android build · tap to re-register" : "Available in the installed Android app"}
            icon={BellRing} tone={DOMAIN_TONE.legal} onPress={retryPush} />
        </Section>

        <Section title="App & environment" icon={Server}>
          {fact("Platform", Platform.OS === "web" ? "Web preview" : Platform.OS === "ios" ? "iOS" : "Android")}
          {fact("Installed", Application.nativeApplicationVersion ? `${Application.nativeApplicationVersion} (${Application.nativeBuildVersion})` : "Web bundle")}
          {fact("Server version", appVersion && appVersion !== "…" ? appVersion : "—")}
          {fact("Endpoint", API_BASE_URL.replace(/^https?:\/\//, ""))}
          <View style={line}>
            <LinkRow title={checking ? "Checking…" : "Check for update"} sub={Platform.OS === "android" ? "Download latest Android build" : "Available on Android app"} icon={RefreshCw} tone={DOMAIN_TONE.legal}
              onPress={checking ? undefined : checkUpdate} />
          </View>
          <View style={line}>
            <LinkRow title="Open CivilierERP Web" sub="CSV exports, project auto-setup & full desktop tools" icon={ExternalLink} tone={DOMAIN_TONE.sales}
              onPress={() => { void Linking.openURL("https://civiliererp.in"); }} />
          </View>
          <View style={line}>
            <LinkRow title="Copy diagnostics report" sub="Share app, server & theme info for support" icon={Share2} tone={DOMAIN_TONE.finance}
              onPress={() => { void shareDiagnostics(); }} />
          </View>
          <LinkRow title="My profile & security" sub="Photo, display name, password & rights" icon={UserRound} tone={b.accent}
            onPress={() => nav.navigate("Profile")} />
        </Section>
      </ScrollView>
    </View>
  );
}
