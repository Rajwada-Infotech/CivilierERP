// Profile & Settings — futuristic account hub backed by backend/routes/userProfile.js:
//   ProfileScreen   live profile fetch, photo upload/remove, display name editing, password change in a BottomSheet,
//                   effective page rights matrix (Rights tab), and recent login/activity log (Activity tab).
//   SettingsScreen  dark/light toggle, gradient accent theme orbs, data sync/cache refresh, and app update check.
import { useState } from "react";
import { ActivityIndicator, Linking, Platform, RefreshControl, ScrollView, Share, Text, TextInput, View } from "react-native";
import * as Application from "expo-application";
import * as ImagePicker from "expo-image-picker";
import * as ImageManipulator from "expo-image-manipulator";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  Activity, Bell, BellRing, Briefcase, Camera, Check, ChevronRight, Compass, Copy, Database, Download, ExternalLink, Eye, EyeOff, FolderKanban, Home, Inbox, KeyRound,
  Laptop, LayoutGrid, LogIn, LogOut, Moon, Pencil, RefreshCw, RotateCw, Server, Settings, Share2, ShieldCheck, SlidersHorizontal, Sparkles, Sun, Trash2, UserRound, Wrench,
} from "lucide-react-native";
import { useAuth } from "@/auth/AuthContext";
import { isPrivilegedRole } from "@/auth/permissions";
import { CommonHeader, HeaderKey, roleText, useApprovalsWaiting } from "@/navigation/TopHeader";
import type { MainStackParamList } from "@/navigation/MainStack";
import { fetchWithAuth } from "@/services/fetchWithAuth";
import { appSessionId } from "@/services/appSession";
import { API_BASE_URL } from "@/utils/apiBase";
import { pushAvailable, registerForPushAsync } from "@/notifications/pushNotifications";
import { checkForUpdateNow } from "@/updater/UpdateGate";
import { useAppVersion } from "@/hooks/useAppVersion";
import { ACCENTS, contrastInk, useBrand, useTheme, type AccentKey, type PresetAccentKey, type StartTab } from "@/theme/ThemeContext";
import { ColorPickerSheet, ColorWheelOrb, useDragSurface } from "@/components/ColorPickerSheet";
import { KeyboardScrollView, useKeyboardNudge } from "@/components/KeyboardAvoid";
import { GLASS_PATTERNS, GlassBackdropLayer } from "@/components/GlassBackgroundPattern";
import { fonts } from "@/theme/fonts";
import { toast } from "@/components/Toast";
import { useHasCrm } from "@/screens/crm/crmRegisters";
import { useBellCount } from "@/screens/notifications/NotificationsScreen";
import { useHasMaintenance } from "@/screens/dashboard/MaintenanceScreen";
import {
  AccentAvatar, ActionBanner, ActionKey, BottomSheet, DOMAIN_TONE, Empty, ErrorText, Figure,
  HeroSurface, Pill, RoundKey, SearchField, Section, Tabs, Tap, fmtDate, joinDot, useCardStyle, useOnHero, words,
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
  SessionId?: string | null;
  CreatedAt?: string;
}

function PasswordInput({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const b = useBrand();
  const nudge = useKeyboardNudge();
  const [show, setShow] = useState(false);
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary }}>{label}</Text>
      <View style={{ flexDirection: "row", alignItems: "center", borderRadius: 14, backgroundColor: b.surface, borderWidth: 1, borderColor: focused ? b.accent : b.border, paddingHorizontal: 14 }}>
        <TextInput value={value} onChangeText={onChange}
          onFocus={() => { setFocused(true); nudge(); }}
          onBlur={() => setFocused(false)}
          secureTextEntry={!show} autoCapitalize="none" autoCorrect={false}
          placeholder="••••••••" placeholderTextColor={b.textFaint}
          style={[
            { flex: 1, paddingVertical: 12, color: b.textPrimary, fontFamily: fonts.body.regular, fontSize: 15 },
            Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
          ]} />
        <Tap onPress={() => setShow((v) => !v)} hitSlop={8} accessibilityRole="button" accessibilityLabel={show ? "Hide password" : "Show password"}>
          {show ? <EyeOff size={17} color={b.textSecondary} /> : <Eye size={17} color={b.textSecondary} />}
        </Tap>
      </View>
    </View>
  );
}

function SwitchPill({ on }: { on: boolean }) {
  const b = useBrand();
  return (
    <View
      pointerEvents="none"
      style={{
        width: 52,
        height: 30,
        borderRadius: 15,
        padding: 3,
        justifyContent: "center",
        backgroundColor: on ? b.accent : b.surfaceGlass,
        borderWidth: 1,
        borderColor: on ? b.accent : b.border,
      }}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 11,
          backgroundColor: "#FFFFFF",
          alignSelf: on ? "flex-end" : "flex-start",
          shadowColor: "#000",
          shadowOpacity: 0.22,
          shadowRadius: 4,
          shadowOffset: { width: 0, height: 2 },
          elevation: 2,
        }}
      />
    </View>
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

function IosRow({
  title,
  sub,
  icon: Icon,
  iconBg,
  onPress,
  last = false,
  badge,
  badgeTone,
}: {
  title: string;
  sub: string;
  icon: typeof Home;
  iconBg: string;
  onPress?: () => void;
  last?: boolean;
  badge?: number;
  badgeTone?: string;
}) {
  const b = useBrand();
  return (
    <View>
      <Tap
        disabled={!onPress}
        onPress={onPress}
        accessibilityRole="button"
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          minHeight: 52,
          paddingVertical: 9,
          opacity: pressed && onPress ? 0.65 : !onPress ? 0.55 : 1,
        })}
      >
        <View style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: iconBg, alignItems: "center", justifyContent: "center" }}>
          <Icon size={16} color="#FFFFFF" strokeWidth={2.1} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text numberOfLines={1} style={{ fontSize: 15, fontFamily: fonts.body.medium, color: b.textPrimary }}>{title}</Text>
          <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{sub}</Text>
        </View>
        {badge != null && badge > 0 ? <Pill label={String(badge)} tone={badgeTone ?? DOMAIN_TONE.urgent} /> : null}
        {onPress ? <ChevronRight size={17} color={b.textFaint} /> : null}
      </Tap>
      {last ? null : <View style={{ height: 1, backgroundColor: b.border, marginLeft: 42 }} />}
    </View>
  );
}

function FactRow({
  label,
  value,
  last = false,
  onCopy,
}: {
  label: string;
  value: string;
  last?: boolean;
  onCopy?: () => void;
}) {
  const b = useBrand();
  const rowStyle = {
    ...(last ? {} : { borderBottomWidth: 1, borderBottomColor: b.border }),
    flexDirection: "row" as const,
    alignItems: "center" as const,
    justifyContent: "space-between" as const,
    gap: 14,
    paddingVertical: 11,
  };
  const content = (
    <>
      <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: b.textSecondary }}>{label}</Text>
      <View style={{ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 6 }}>
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, fontFamily: fonts.body.medium, color: b.textPrimary, textAlign: "right", fontVariant: ["tabular-nums"] }}>
          {value || "—"}
        </Text>
        {onCopy ? <Copy size={13} color={b.textFaint} /> : null}
      </View>
    </>
  );
  if (onCopy) {
    return (
      <Tap onPress={onCopy} accessibilityRole="button" accessibilityLabel={`Copy ${label}`} style={({ pressed }) => [rowStyle, { opacity: pressed ? 0.65 : 1 }]}>
        {content}
      </Tap>
    );
  }
  return <View style={rowStyle}>{content}</View>;
}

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
  const card = useCardStyle();
  const onHero = useOnHero();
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
  const [sessionsSheet, setSessionsSheet] = useState(false);
  const [rightsSearch, setRightsSearch] = useState("");
  const [rightsActionFilter, setRightsActionFilter] = useState<"view" | "create" | "edit" | "delete" | null>(null);
  const [actFilter, setActFilter] = useState<"all" | "login" | "actions">("all");
  const [actSearch, setActSearch] = useState("");
  const [actLimit, setActLimit] = useState<25 | 50 | 100>(25);
  const [actDetail, setActDetail] = useState<(ReturnType<typeof describeActivity> & { raw: ActivityRow; repeat: number }) | null>(null);
  const [savingPref, setSavingPref] = useState(false);

  const userId = currentUser?.id;
  const currentSessionId = appSessionId();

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

  const projectScopeQ = useQuery({
    queryKey: ["user-project-access-my", userId],
    enabled: !!userId,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await fetchWithAuth("/api/user-project-access/my");
      if (!r.ok) return { projectIds: null as number[] | null };
      return (await r.json()) as { projectIds: number[] | null };
    },
  });

  const scopedProjectIds = projectScopeQ.data?.projectIds ?? null;
  const projectOptionsQ = useQuery({
    queryKey: ["enterprise-project-options"],
    enabled: !!userId && Array.isArray(scopedProjectIds) && scopedProjectIds.length > 0,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const r = await fetchWithAuth("/api/enterprises/options?business_type=P");
      if (!r.ok) return [] as { id: number; label: string }[];
      const rows = await r.json();
      return Array.isArray(rows) ? (rows as { id: number; label: string }[]) : [];
    },
  });
  const projectNamesById = new Map((projectOptionsQ.data ?? []).map((proj) => [Number(proj.id), proj.label]));
  const scopedProjects = scopedProjectIds
    ? scopedProjectIds.map((pid) => ({ id: pid, name: projectNamesById.get(Number(pid)) || `Project #${pid}` }))
    : [];
  const projectScopeSummary = scopedProjectIds === null
    ? "All active projects"
    : scopedProjects.length === 0
      ? "No projects assigned"
      : `${scopedProjects.length} assigned project${scopedProjects.length === 1 ? "" : "s"}`;

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([
      profileQ.refetch(),
      activityQ.refetch(),
      projectScopeQ.refetch(),
      ...(Array.isArray(scopedProjectIds) && scopedProjectIds.length > 0 ? [projectOptionsQ.refetch()] : []),
    ]);
    setRefreshing(false);
  };

  const p = profileQ.data;
  const loginReminders = p?.showLoginReminders !== false;
  const displayName = p?.name || currentUser?.name || "Staff";
  const displayEmail = p?.email || currentUser?.email || "";
  const displayRole = roleText(p?.roleName || p?.role || currentUser?.role);
  const avatarUrl = p?.avatar_url || null;
  const initials = displayName.split(" ").filter(Boolean).map((n) => n[0]).join("").toUpperCase().slice(0, 2) || "?";
  const modulesList = [hasCrm && "CRM", canAccessPage("approval-inbox") && "Approvals", hasMaintenance && "Maintenance"].filter(Boolean) as string[];
  const opens = modulesList.join(", ");
  const isEmployeePortal = (p?.role || currentUser?.role || "").toLowerCase() === "employee portal";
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
  const filteredPerms = perms.filter((perm) => {
    if (rightsActionFilter && !perm.actions.includes(rightsActionFilter)) return false;
    if (rightsSearch.trim()) return perm.page.toLowerCase().includes(rightsSearch.trim().toLowerCase());
    return true;
  });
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
  const latestLoginRow = describedActivities.find((a) => a.kind === "login" && a.title === "Signed in");
  const latestLoginSummary = latestLoginRow
    ? joinDot(
        latestLoginRow.raw.CreatedAt ? `${dayBucket(latestLoginRow.raw.CreatedAt)}, ${fmtTimeOnly(latestLoginRow.raw.CreatedAt)}` : "",
        latestLoginRow.raw.IpAddress === "::1" || latestLoginRow.raw.IpAddress === "127.0.0.1" ? "Localhost" : latestLoginRow.raw.IpAddress || "",
      )
    : "";

  const sessionMap = new Map<string, { id: string; isCurrent: boolean; ip: string; latestAt?: string; earliestAt?: string; count: number; hasLogin: boolean }>();
  for (const a of activities) {
    const sid = (a.SessionId || "").trim() || `event-${a.Id}`;
    const ip = a.IpAddress === "::1" || a.IpAddress === "127.0.0.1" ? "Localhost" : a.IpAddress || "Unknown IP";
    const existing = sessionMap.get(sid);
    if (!existing) {
      sessionMap.set(sid, {
        id: sid,
        isCurrent: sid === currentSessionId,
        ip,
        latestAt: a.CreatedAt,
        earliestAt: a.CreatedAt,
        count: 1,
        hasLogin: (a.EventType || "").toLowerCase() === "login",
      });
    } else {
      existing.count += 1;
      existing.earliestAt = a.CreatedAt || existing.earliestAt;
      if ((a.EventType || "").toLowerCase() === "login") existing.hasLogin = true;
    }
  }
  if (!sessionMap.has(currentSessionId)) {
    sessionMap.set(currentSessionId, {
      id: currentSessionId,
      isCurrent: true,
      ip: Platform.OS === "web" ? "This browser" : "This device",
      latestAt: new Date().toISOString(),
      earliestAt: new Date().toISOString(),
      count: 0,
      hasLogin: true,
    });
  }
  const sessionsList = Array.from(sessionMap.values()).sort((a, z) => (a.isCurrent === z.isCurrent ? 0 : a.isCurrent ? -1 : 1));

  const shareStaffCard = () => {
    const cardText = [
      `${displayName} — ${displayRole || "Staff"}`,
      displayEmail ? `Email: ${displayEmail}` : "",
      `Workspace: ${projectScopeSummary}`,
      modulesList.length ? `Modules: ${modulesList.join(", ")}` : "",
      userId ? `Staff ID: #${userId}` : "",
    ].filter(Boolean).join("\n");
    void copyText("Staff contact card", cardText);
  };

  const exportActivityAudit = () => {
    if (!filteredActivity.length) return toast.info("No matching activity rows to export.");
    const lines = filteredActivity.slice(0, 50).map((a) => {
      const ts = a.raw.CreatedAt ? `${dayBucket(a.raw.CreatedAt)} ${fmtTimeOnly(a.raw.CreatedAt)}` : "";
      const ip = a.raw.IpAddress === "::1" || a.raw.IpAddress === "127.0.0.1" ? "Localhost" : a.raw.IpAddress || "—";
      return `${ts} | ${a.title} | IP: ${ip}${a.raw.Resource ? ` | ${a.raw.Resource}` : ""}`;
    });
    const report = [`Civilier CRM Activity Audit — ${displayName} (${displayEmail || `#${userId}`})`, ...lines].join("\n");
    void copyText("Activity audit", report);
  };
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

  const permTone = (action: string) =>
    action === "delete"
      ? b.danger
      : action === "create"
        ? DOMAIN_TONE.finance
        : action === "edit"
          ? DOMAIN_TONE.legal
          : DOMAIN_TONE.sales;

  return (
    <View style={{ flex: 1 }}>
      <CommonHeader
        title="My profile"
        subtitle={displayRole || "Staff account"}
        onBack={() => nav.goBack()}
        hideAccount
        rightActions={<HeaderKey icon={Settings} label="Settings" onPress={() => nav.navigate("Settings")} />}
        tabsBar={<Tabs tabs={tabs} value={tab} onChange={setTab} />}
      />

      <KeyboardScrollView
        key={tab}
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingTop: 16, paddingBottom: insets.bottom + 36 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
      >
        {tab === "profile" ? (
          <>
            <View style={{ marginBottom: 12 }}>
              <HeroSurface padding={18}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 14 }}>
                  <Tap onPress={() => setPhotoSheet(true)} accessibilityRole="button" accessibilityLabel="Change profile photo"
                    style={({ pressed }) => ({ position: "relative", opacity: pressed ? 0.8 : 1 })}>
                    <AccentAvatar text={initials} size={62} uri={avatarUrl} />
                    <View style={{ position: "absolute", right: -2, bottom: -2, width: 24, height: 24, borderRadius: 12, backgroundColor: b.accent, borderWidth: 2, borderColor: b.isDark ? "#1C1C1E" : "#FFFFFF", alignItems: "center", justifyContent: "center" }}>
                      <Camera size={12} color={b.accentInk} />
                    </View>
                  </Tap>
                  <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                    <Text numberOfLines={1} style={{ fontSize: 20, lineHeight: 25, fontFamily: fonts.heading.semibold, color: onHero.primary, letterSpacing: -0.4 }}>
                      {displayName}
                    </Text>
                    <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.body.regular, color: onHero.secondary }}>
                      {displayEmail}
                    </Text>
                    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, marginTop: 4 }}>
                      <View style={{ borderRadius: 999, backgroundColor: onHero.glass, borderWidth: 1, borderColor: b.border, paddingHorizontal: 10, paddingVertical: 3 }}>
                        <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: onHero.primary }}>{displayRole || "Staff"}</Text>
                      </View>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 5, borderRadius: 999, backgroundColor: b.successSoft, paddingHorizontal: 9, paddingVertical: 3 }}>
                        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: b.success }} />
                        <Text style={{ fontSize: 11.5, fontFamily: fonts.heading.semibold, color: b.success }}>Active</Text>
                      </View>
                      {p?.created_datetime ? (
                        <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: onHero.secondary }}>Since {fmtDate(p.created_datetime)}</Text>
                      ) : null}
                    </View>
                  </View>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: b.border }}>
                  <Tap onPress={() => setPhotoSheet(true)} accessibilityRole="button" accessibilityLabel="Change photo"
                    style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 2, opacity: pressed ? 0.65 : 1 })}>
                    <Camera size={14} color={onHero.secondary} />
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: onHero.primary }}>Photo</Text>
                  </Tap>
                  <View style={{ width: 1, height: 16, backgroundColor: b.border }} />
                  <Tap onPress={() => { setDraftName(displayName); setNameSheet(true); }} accessibilityRole="button" accessibilityLabel="Edit display name"
                    style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 2, opacity: pressed ? 0.65 : 1 })}>
                    <Pencil size={14} color={onHero.secondary} />
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: onHero.primary }}>Rename</Text>
                  </Tap>
                  <View style={{ width: 1, height: 16, backgroundColor: b.border }} />
                  <Tap onPress={shareStaffCard} accessibilityRole="button" accessibilityLabel="Share staff card"
                    style={({ pressed }) => ({ flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 2, opacity: pressed ? 0.65 : 1 })}>
                    <Share2 size={14} color={onHero.secondary} />
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: onHero.primary }}>Share card</Text>
                  </Tap>
                </View>
              </HeroSurface>
            </View>

            <View style={{ flexDirection: "row", gap: 10, marginBottom: 12 }}>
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
              <View style={{ marginBottom: 12 }}>
                <ActionBanner
                  tone="amber"
                  icon={Inbox}
                  title={`${approvalsWaiting} approval${approvalsWaiting === 1 ? "" : "s"} waiting on you`}
                  sub="Review and approve or send back from Approval Inbox"
                  cta="Open ›"
                  onPress={() => nav.navigate("Approvals")}
                />
              </View>
            ) : null}

            <Section title="Account details" icon={UserRound}>
              <FactRow
                label="Email"
                value={displayEmail}
                onCopy={displayEmail ? () => { void copyText("Email", displayEmail); } : undefined}
              />
              <FactRow
                label="Role"
                value={displayRole || "Staff"}
                last={!latestLoginSummary && !p?.created_datetime && !userId}
              />
              {latestLoginSummary ? (
                <FactRow
                  label="Last sign-in"
                  value={latestLoginSummary}
                  last={!p?.created_datetime && !userId}
                />
              ) : null}
              {p?.created_datetime ? (
                <FactRow
                  label="Member since"
                  value={fmtDate(p.created_datetime)}
                  last={!userId}
                />
              ) : null}
              {userId ? (
                <FactRow
                  label="User ID"
                  value={`#${userId}`}
                  onCopy={() => { void copyText("User ID", `#${userId}`); }}
                  last
                />
              ) : null}
            </Section>

            <Section title="Workspace & access" icon={FolderKanban}>
              <FactRow label="Project scope" value={projectScopeSummary} last={scopedProjects.length > 0} />
              {scopedProjects.length > 0 ? (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingBottom: 11, borderBottomWidth: 1, borderBottomColor: b.border }}>
                  {scopedProjects.map((proj) => (
                    <Pill key={proj.id} label={proj.name} />
                  ))}
                </View>
              ) : null}
              <FactRow
                label="Service tickets"
                value={currentUser?.can_accept_tickets ? "Accepts ticket queue" : "Standard"}
                last={!modulesList.length}
              />
              {modulesList.length > 0 ? (
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingTop: 11, paddingBottom: 4 }}>
                  <Text style={{ fontSize: 14, fontFamily: fonts.body.regular, color: b.textSecondary }}>Modules</Text>
                  <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 6, justifyContent: "flex-end" }}>
                    {modulesList.map((m) => (
                      <Pill key={m} label={m} tone={DOMAIN_TONE.finance} />
                    ))}
                  </View>
                </View>
              ) : null}
            </Section>

            <Section title="Preferences" icon={BellRing}>
              <Tap
                onPress={() => { void toggleLoginReminders(); }}
                disabled={savingPref}
                accessibilityRole="switch"
                accessibilityState={{ checked: loginReminders }}
                accessibilityLabel="Login reminders"
                style={({ pressed }) => ({
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  paddingVertical: 4,
                  opacity: savingPref ? 0.65 : pressed ? 0.72 : 1,
                })}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Login reminders</Text>
                  <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                    Show due reminders popup on web sign-in
                  </Text>
                </View>
                <SwitchPill on={loginReminders} />
              </Tap>
            </Section>

            <Section title="Security & sessions" icon={ShieldCheck}>
              <IosRow
                title="Active & recent sessions"
                sub={activityQ.isLoading ? "This session active · Checking recent history…" : `This session active · ${sessionsList.length} recent session${sessionsList.length === 1 ? "" : "s"}`}
                icon={Laptop}
                iconBg="#5856D6"
                onPress={() => setSessionsSheet(true)}
                badge={sessionsList.length > 1 ? sessionsList.length : undefined}
                badgeTone={b.accent}
              />
              <IosRow
                title="Edit display name"
                sub={displayName}
                icon={Pencil}
                iconBg={b.isDark ? "#0A84FF" : "#007AFF"}
                onPress={() => { setDraftName(displayName); setNameSheet(true); }}
              />
              <IosRow
                title="Profile photo"
                sub={avatarUrl ? "Change or remove photo" : "Upload a staff photo"}
                icon={Camera}
                iconBg="#BF5AF2"
                onPress={() => setPhotoSheet(true)}
              />
              <IosRow
                title="Change password"
                sub={isEmployeePortal ? "Managed by HR (Employee Master)" : "Update your CivilierERP sign-in password"}
                icon={KeyRound}
                iconBg={b.isDark ? "#FF9F0A" : "#E68A00"}
                onPress={() => {
                  if (isEmployeePortal) return toast.info("Employee Portal passwords are managed by HR.");
                  setPwdError(null);
                  setPwdSheet(true);
                }}
              />
              <IosRow
                title="Theme & sync settings"
                sub="Dark/light mode, Liquid Glass & CRM cache"
                icon={SlidersHorizontal}
                iconBg={b.isDark ? "#30D158" : "#248A3D"}
                onPress={() => nav.navigate("Settings")}
                last
              />
            </Section>

            <Tap
              onPress={() => setSignOutSheet(true)}
              accessibilityRole="button"
              accessibilityLabel="Sign out"
              style={({ pressed }) => [
                card,
                {
                  marginBottom: 12,
                  minHeight: 52,
                  paddingHorizontal: 16,
                  paddingVertical: 12,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 8,
                  opacity: pressed ? 0.72 : 1,
                },
              ]}
            >
              <LogOut size={17} color={b.danger} strokeWidth={2.1} />
              <Text style={{ fontSize: 15.5, fontFamily: fonts.heading.semibold, color: b.danger }}>Sign out</Text>
            </Tap>
          </>
        ) : tab === "rights" ? (
          <>
            <Section title="Project access" icon={FolderKanban} right={<Pill label={scopedProjectIds === null ? "Unrestricted" : `${scopedProjects.length} project${scopedProjects.length === 1 ? "" : "s"}`} tone={scopedProjectIds === null ? DOMAIN_TONE.finance : undefined} />}>
              {scopedProjectIds === null ? (
                <Text style={{ fontSize: 13.5, lineHeight: 19, fontFamily: fonts.body.regular, color: b.textSecondary, paddingVertical: 4 }}>
                  You have access across all active CivilierERP projects.
                </Text>
              ) : scopedProjects.length === 0 ? (
                <Empty text="No projects assigned yet. Ask your administrator to update project access." />
              ) : (
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingVertical: 4 }}>
                  {scopedProjects.map((proj) => (
                    <Pill key={proj.id} label={proj.name} />
                  ))}
                </View>
              )}
            </Section>

            {!fullAccess && perms.length > 0 ? (
              <>
                <View style={{ flexDirection: "row", gap: 8, marginBottom: 12 }}>
                  {([
                    { key: "view", label: "View", count: actionTotals.view, tone: DOMAIN_TONE.sales },
                    { key: "create", label: "Create", count: actionTotals.create, tone: DOMAIN_TONE.finance },
                    { key: "edit", label: "Edit", count: actionTotals.edit, tone: DOMAIN_TONE.legal },
                    { key: "delete", label: "Delete", count: actionTotals.delete, tone: b.danger },
                  ] as const).map((x) => {
                    const selected = rightsActionFilter === x.key;
                    return (
                      <Tap
                        key={x.key}
                        onPress={() => setRightsActionFilter(selected ? null : x.key)}
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        style={({ pressed }) => [
                          card,
                          {
                            flex: 1,
                            borderRadius: 16,
                            paddingVertical: 11,
                            paddingHorizontal: 6,
                            alignItems: "center",
                            gap: 2,
                            borderColor: selected ? x.tone : b.border,
                            borderWidth: selected ? 1.5 : 1,
                            backgroundColor: selected ? `${x.tone}1C` : card.backgroundColor,
                            opacity: pressed ? 0.78 : 1,
                          },
                        ]}
                      >
                        <Text style={{ fontSize: 17, fontFamily: fonts.heading.semibold, color: x.tone, fontVariant: ["tabular-nums"] }}>{x.count}</Text>
                        <Text style={{ fontSize: 11.5, fontFamily: selected ? fonts.heading.semibold : fonts.body.medium, color: selected ? b.textPrimary : b.textSecondary }}>{x.label}</Text>
                      </Tap>
                    );
                  })}
                </View>
                <View style={{ marginBottom: 12 }}>
                  <SearchField value={rightsSearch} onChangeText={setRightsSearch} placeholder="Filter granted pages…"
                    onClear={rightsSearch ? () => setRightsSearch("") : undefined} />
                </View>
              </>
            ) : null}
            <Section
              title={fullAccess ? "Full system access" : `Granted pages (${filteredPerms.length})`}
              icon={ShieldCheck}
              right={
                rightsActionFilter ? (
                  <Tap onPress={() => setRightsActionFilter(null)} hitSlop={8}>
                    <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.accent }}>Clear filter</Text>
                  </Tap>
                ) : undefined
              }
            >
              {fullAccess ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6 }}>
                  <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: b.successSoft, alignItems: "center", justifyContent: "center" }}>
                    <ShieldCheck size={18} color={b.success} />
                  </View>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{displayRole}</Text>
                    <Text style={{ fontSize: 13, lineHeight: 18, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                      Your role grants view, create, edit and delete rights across all CRM modules.
                    </Text>
                  </View>
                </View>
              ) : filteredPerms.length === 0 ? (
                <Empty
                  text={
                    rightsSearch
                      ? `No granted pages match "${rightsSearch.trim()}".`
                      : rightsActionFilter
                        ? `No granted pages with "${rightsActionFilter}" permission.`
                        : "No module permissions assigned. Ask your admin to update Menu Rights."
                  }
                />
              ) : (
                filteredPerms.map((perm, idx) => (
                  <View
                    key={perm.page}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 12,
                      paddingVertical: 11,
                      borderBottomWidth: idx === filteredPerms.length - 1 ? 0 : 1,
                      borderBottomColor: b.border,
                    }}
                  >
                    <Text style={{ flex: 1, fontSize: 14.5, fontFamily: fonts.body.medium, color: b.textPrimary }}>
                      {words(perm.page.replace(/^crm-/, "").replace(/-/g, " "))}
                    </Text>
                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, justifyContent: "flex-end" }}>
                      {perm.actions.map((a) => <Pill key={a} label={a} tone={permTone(a)} />)}
                    </View>
                  </View>
                ))
              )}
            </Section>
            {fullAccess ? null : (
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary, paddingHorizontal: 4 }}>
                Set by your Menu Rights on the web. Ask your admin to change them.
              </Text>
            )}
          </>
        ) : (
          <>
            <View style={{ flexDirection: "row", gap: 10, marginBottom: 12 }}>
              <Figure label="Sign-ins" value={String(loginCount)} tone={DOMAIN_TONE.finance} sub="Recent sessions" />
              <Figure label="Actions" value={String(actionCount)} tone={DOMAIN_TONE.sales} sub="API & pages" />
            </View>

            <View style={{ marginBottom: 12 }}>
              <SearchField value={actSearch} onChangeText={setActSearch} placeholder="Search activity, booking, or IP…"
                onClear={actSearch ? () => setActSearch("") : undefined} />
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, marginBottom: 12 }}>
              <View style={[card, { flex: 1, height: 44, borderRadius: 14, flexDirection: "row", padding: 4, gap: 4 }]}>
                {([["all", "All"], ["login", "Sign-ins"], ["actions", "Actions"]] as const).map(([k, lbl]) => {
                  const on = actFilter === k;
                  return (
                    <Tap key={k} onPress={() => setActFilter(k)} accessibilityRole="tab" accessibilityState={{ selected: on }}
                      style={({ pressed }) => ({ flex: 1, borderRadius: 10, overflow: "hidden", opacity: pressed ? 0.85 : 1 })}>
                      {on ? (
                        <LinearGradient
                          colors={b.isGradient ? [...b.accentGradient] : [b.accent, b.accent]}
                          start={{ x: 0, y: 0 }}
                          end={{ x: 1, y: 1 }}
                          style={{ flex: 1, alignItems: "center", justifyContent: "center" }}
                        >
                          <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.accentInk }}>{lbl}</Text>
                        </LinearGradient>
                      ) : (
                        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
                          <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary }}>{lbl}</Text>
                        </View>
                      )}
                    </Tap>
                  );
                })}
              </View>
              <Tap
                onPress={exportActivityAudit}
                accessibilityRole="button"
                accessibilityLabel="Export activity log"
                style={({ pressed }) => [
                  card,
                  {
                    height: 44,
                    borderRadius: 14,
                    paddingHorizontal: 14,
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 6,
                    opacity: pressed ? 0.72 : 1,
                  },
                ]}
              >
                <Download size={14} color={b.accent} />
                <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.accent }}>Export</Text>
              </Tap>
            </View>

            {activityQ.isLoading ? (
              <ActivityIndicator color={b.accent} style={{ paddingVertical: 24 }} />
            ) : activityQ.error ? (
              <ErrorText error={activityQ.error} />
            ) : activityDays.length === 0 ? (
              <View style={[card, { paddingHorizontal: 16, paddingVertical: 8, marginBottom: 12 }]}>
                <Empty text={actSearch ? `No activity matches "${actSearch.trim()}".` : "No activity recorded for this filter."} />
              </View>
            ) : (
              <>
                {activityDays.map((grp) => (
                  <Section key={grp.day} title={grp.day} icon={Activity} right={<Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: b.textSecondary, fontVariant: ["tabular-nums"] }}>{grp.rows.length}</Text>}>
                    {grp.rows.map((a, idx) => {
                      const isThisSession = !!a.raw.SessionId && a.raw.SessionId === currentSessionId;
                      return (
                        <View key={a.raw.Id}>
                          <Tap
                            onPress={() => {
                              if (a.onPress) a.onPress();
                              else setActDetail(a);
                            }}
                            style={({ pressed }) => ({
                              flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10,
                              opacity: pressed ? 0.65 : 1,
                            })}
                          >
                            <View style={{ width: 30, height: 30, borderRadius: 8, backgroundColor: `${a.tone}22`, borderWidth: 1, borderColor: `${a.tone}38`, alignItems: "center", justifyContent: "center" }}>
                              <a.icon size={15} color={a.tone} />
                            </View>
                            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>{a.title}</Text>
                                {isThisSession ? (
                                  <View style={{ borderRadius: 999, backgroundColor: b.successSoft, paddingHorizontal: 7, paddingVertical: 1.5 }}>
                                    <Text style={{ fontSize: 10.5, fontFamily: fonts.heading.semibold, color: b.success }}>Current</Text>
                                  </View>
                                ) : null}
                                {a.repeat > 1 ? (
                                  <View style={{ borderRadius: 999, backgroundColor: b.surfaceGlass, paddingHorizontal: 7, paddingVertical: 1.5 }}>
                                    <Text style={{ fontSize: 11, fontFamily: fonts.heading.semibold, color: b.textSecondary }}>×{a.repeat}</Text>
                                  </View>
                                ) : null}
                              </View>
                              <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary }}>{a.sub}</Text>
                            </View>
                            <ChevronRight size={17} color={b.textFaint} />
                          </Tap>
                          {idx === grp.rows.length - 1 ? null : <View style={{ height: 1, backgroundColor: b.border, marginLeft: 42 }} />}
                        </View>
                      );
                    })}
                  </Section>
                ))}
                {activities.length >= actLimit && actLimit < 100 ? (
                  <ActionKey outline label={activityQ.isFetching ? "Loading…" : `Load more (up to ${actLimit === 25 ? 50 : 100})`}
                    onPress={() => setActLimit((l) => (l === 25 ? 50 : 100))} />
                ) : null}
              </>
            )}
          </>
        )}
      </KeyboardScrollView>

      <BottomSheet open={nameSheet} title="Edit display name" onClose={() => { if (!savingName) setNameSheet(false); }}>
        <View style={{ gap: 12 }}>
          <TextInput
            value={draftName}
            onChangeText={setDraftName}
            placeholder="Your full name"
            placeholderTextColor={b.textFaint}
            autoFocus
            style={[
              { borderRadius: 14, backgroundColor: b.surface, borderWidth: 1, borderColor: b.border, paddingHorizontal: 14, paddingVertical: 12, color: b.textPrimary, fontFamily: fonts.body.regular, fontSize: 15 },
              Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : undefined,
            ]}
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

      <BottomSheet open={sessionsSheet} title="Active & recent sessions" onClose={() => setSessionsSheet(false)}>
        <View style={{ gap: 10 }}>
          <Text style={{ fontSize: 13, lineHeight: 19, fontFamily: fonts.body.regular, color: b.textSecondary }}>
            Sessions tracked across your recent sign-ins and API activity. Tap any session to copy its ID for audit support.
          </Text>
          <View style={[card, { paddingHorizontal: 14, paddingVertical: 4 }]}>
            {sessionsList.map((sess, idx) => (
              <View key={sess.id}>
                <Tap
                  onPress={() => { void copyText("Session ID", sess.id); }}
                  style={({ pressed }) => ({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 12,
                    paddingVertical: 11,
                    opacity: pressed ? 0.68 : 1,
                  })}
                >
                  <View style={{ width: 32, height: 32, borderRadius: 9, backgroundColor: sess.isCurrent ? b.successSoft : b.surfaceGlass, alignItems: "center", justifyContent: "center" }}>
                    <Laptop size={16} color={sess.isCurrent ? b.success : b.textSecondary} />
                  </View>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <Text numberOfLines={1} style={{ fontSize: 14.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                        {sess.ip}
                      </Text>
                      {sess.isCurrent ? <Pill label="Current" tone={b.success} /> : null}
                    </View>
                    <Text numberOfLines={1} style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>
                      {joinDot(
                        sess.latestAt ? `${dayBucket(sess.latestAt)}, ${fmtTimeOnly(sess.latestAt)}` : "Active",
                        `${sess.count} event${sess.count === 1 ? "" : "s"}`,
                      )}
                    </Text>
                  </View>
                  <Copy size={14} color={b.textFaint} />
                </Tap>
                {idx === sessionsList.length - 1 ? null : <View style={{ height: 1, backgroundColor: b.border, marginLeft: 44 }} />}
              </View>
            ))}
          </View>
        </View>
      </BottomSheet>

      <BottomSheet open={!!actDetail} title="Activity details" onClose={() => setActDetail(null)}>
        {actDetail ? (
          <View style={{ gap: 10 }}>
            <View style={[card, { paddingHorizontal: 14, paddingVertical: 4 }]}>
              <FactRow label="Summary" value={actDetail.title} />
              <FactRow label="Type" value={titleWord(actDetail.raw.EventType || actDetail.raw.ActionType || "Activity")} />
              <FactRow label="Timestamp" value={actDetail.raw.CreatedAt ? `${dayBucket(actDetail.raw.CreatedAt)} · ${fmtTimeOnly(actDetail.raw.CreatedAt)}` : "—"} />
              <FactRow
                label="IP address"
                value={actDetail.raw.IpAddress === "::1" || actDetail.raw.IpAddress === "127.0.0.1" ? "Localhost" : actDetail.raw.IpAddress || "—"}
                last={!actDetail.raw.Resource && !actDetail.raw.SessionId}
              />
              {actDetail.raw.Resource ? (
                <FactRow
                  label="Resource"
                  value={actDetail.raw.Resource}
                  onCopy={() => { void copyText("Resource", actDetail.raw.Resource || ""); }}
                  last={!actDetail.raw.SessionId}
                />
              ) : null}
              {actDetail.raw.SessionId ? (
                <FactRow
                  label="Session ID"
                  value={actDetail.raw.SessionId.slice(0, 14) + "…"}
                  onCopy={() => { void copyText("Session ID", actDetail.raw.SessionId || ""); }}
                  last
                />
              ) : null}
            </View>
          </View>
        ) : null}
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
  const onHero = useOnHero();
  const insets = useSafeAreaInsets();
  const nav = useNavigation<NativeStackNavigationProp<MainStackParamList>>();
  const qc = useQueryClient();
  const { currentUser, canAccessPage } = useAuth();
  const hasCrm = useHasCrm();
  const hasMaintenance = useHasMaintenance();
  const { mode, toggleMode, glass, toggleGlass, glassPattern, glassOpacity, setGlassPattern, setGlassOpacity, accentKey, accentLabel, customHex, customToHex, customGradient, customHistory, setAccent, setCustomAccent, startTab, setStartTab, resetAppearance } = useTheme();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [slidingOpacity, setSlidingOpacity] = useState(false);
  const opacityDrag = useDragSurface((nx) => setGlassOpacity(0.1 + nx * 0.9), setSlidingOpacity);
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

  const startTabChoices: { key: StartTab; label: string; icon: typeof Home }[] = [
    { key: "Home", label: "Home", icon: Home },
    ...(canAccessPage("crm-bookings") ? [{ key: "Bookings" as const, label: "Bookings", icon: Briefcase }] : []),
    ...(hasCrm ? [{ key: "CRM" as const, label: "CRM", icon: LayoutGrid }] : []),
    ...(hasMaintenance ? [{ key: "Maintenance" as const, label: "Maint.", icon: Wrench }] : []),
  ];
  const effectiveStartTab: StartTab = startTabChoices.some((t) => t.key === startTab) ? startTab : "Home";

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
      `Theme: ${mode} · ${glass ? "Liquid Glass" : "Solid iOS"} (${accentLabel})`,
      `Start tab: ${effectiveStartTab}`,
      `Push: ${pushAvailable ? "Supported" : "Unavailable on web / Expo Go"}`,
    ].join("\n");
    await copyText("Diagnostics", report);
  };

  const isCustomAppearance = accentKey !== "sky" || !glass || glassPattern !== "silk" || Math.abs(glassOpacity - 0.68) > 0.02;

  const themeChoices: { key: "dark" | "light"; title: string; sub: string; bg: string; card: string; bar: string; ink: string; line: string }[] = [
    {
      key: "dark",
      title: "Dark",
      sub: "Pure charcoal contrast",
      bg: glass ? "#080A10" : "#000000",
      card: glass ? "rgba(32, 34, 42, 0.72)" : "#1C1C1E",
      bar: b.accent,
      ink: "#FFFFFF",
      line: glass ? "rgba(255,255,255,0.16)" : "rgba(60,60,67,0.36)",
    },
    {
      key: "light",
      title: "Light",
      sub: "Clean neutral contrast",
      bg: glass ? "#E7ECF5" : "#F2F2F7",
      card: glass ? "rgba(255, 255, 255, 0.74)" : "#FFFFFF",
      bar: b.accent,
      ink: "#000000",
      line: glass ? "rgba(255,255,255,0.88)" : "rgba(60,60,67,0.22)",
    },
  ];

  return (
    <View style={{ flex: 1 }}>
      <CommonHeader
        title="Settings"
        subtitle="System preferences & diagnostics"
        onBack={() => nav.goBack()}
      />

      <KeyboardScrollView
        style={{ flex: 1 }}
        scrollEnabled={!slidingOpacity}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: 16, paddingTop: 16, paddingBottom: insets.bottom + 36 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await refreshData(); setRefreshing(false); }} tintColor={b.accent} colors={[b.accent]} progressBackgroundColor={b.surfaceCard} />}
      >
        <View style={{ marginBottom: 12 }}>
          <HeroSurface padding={18}>
            <Tap onPress={() => nav.navigate("Profile")} accessibilityRole="button"
              style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 14, opacity: pressed ? 0.8 : 1 })}>
              <View style={{ position: "relative" }}>
                <AccentAvatar text={initials} size={50} uri={avatarUrl} />
                <View style={{ position: "absolute", right: 0, bottom: 0, width: 13, height: 13, borderRadius: 7, backgroundColor: b.success, borderWidth: 2, borderColor: b.isDark ? "#1C1C1E" : "#FFFFFF" }} />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text numberOfLines={1} style={{ fontSize: 18, fontFamily: fonts.heading.semibold, color: onHero.primary, letterSpacing: -0.3 }}>
                  {displayName}
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: onHero.secondary }}>
                  {heroSub}
                </Text>
              </View>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, borderRadius: 999, paddingHorizontal: 11, paddingVertical: 6, backgroundColor: onHero.glass, borderWidth: 1, borderColor: b.border }}>
                <Text style={{ fontSize: 12.5, fontFamily: fonts.heading.semibold, color: onHero.primary }}>Profile</Text>
                <ChevronRight size={14} color={onHero.secondary} />
              </View>
            </Tap>

            <View style={{ flexDirection: "row", marginTop: 15, paddingTop: 13, borderTopWidth: 1, borderTopColor: b.border }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: onHero.secondary }}>Server</Text>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: b.success }} />
                  <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: onHero.primary, fontVariant: ["tabular-nums"] }}>
                    {appVersion && appVersion !== "…" ? `v${appVersion}` : "Online"}
                  </Text>
                </View>
              </View>
              <View style={{ width: 1, backgroundColor: b.border, marginHorizontal: 12 }} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: onHero.secondary }}>Platform</Text>
                <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: onHero.primary }}>{platformLabel}</Text>
              </View>
              <View style={{ width: 1, backgroundColor: b.border, marginHorizontal: 12 }} />
              <View style={{ flex: 1, alignItems: "flex-end", gap: 2 }}>
                <Text style={{ fontSize: 11.5, fontFamily: fonts.body.regular, color: onHero.secondary }}>Start tab</Text>
                <Text numberOfLines={1} style={{ fontSize: 14, fontFamily: fonts.heading.semibold, color: onHero.primary }}>{effectiveStartTab}</Text>
              </View>
            </View>
          </HeroSurface>
        </View>

        <Section
          title="Theme & Colour"
          icon={SlidersHorizontal}
          right={
            isCustomAppearance ? (
              <Tap
                onPress={() => {
                  resetAppearance();
                  toast.success("Appearance reset to default");
                }}
                hitSlop={8}
                accessibilityRole="button"
                style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}
              >
                <Text style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.accent }}>Reset</Text>
              </Tap>
            ) : undefined
          }
        >
          <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary, marginBottom: 10 }}>Display mode</Text>
          <View style={{ flexDirection: "row", gap: 10 }}>
            {themeChoices.map((opt) => {
              const on = mode === opt.key;
              return (
                <Tap
                  key={opt.key}
                  onPress={() => {
                    if (!on) toggleMode();
                  }}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                  style={({ pressed }) => ({
                    flex: 1, borderRadius: 16, overflow: "hidden",
                    borderWidth: on ? 1.5 : 1,
                    borderColor: on ? b.accent : b.border,
                    backgroundColor: opt.bg,
                    opacity: pressed ? 0.85 : 1,
                  })}
                >
                  {/* Miniature iOS-style preview */}
                  <View style={{ padding: 10, gap: 6 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                      <View style={{ width: 28, height: 6, borderRadius: 3, backgroundColor: opt.bar }} />
                      <View style={{ flexDirection: "row", gap: 3 }}>
                        <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: "#30D158" }} />
                        <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: "#5E5CE6" }} />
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
                      <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: b.accent, alignItems: "center", justifyContent: "center" }}>
                        <Check size={11} color={b.accentInk} strokeWidth={3} />
                      </View>
                    ) : (
                      <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: opt.line }} />
                    )}
                  </View>
                </Tap>
              );
            })}
          </View>

          <View style={{ height: 1, backgroundColor: b.border, marginVertical: 15 }} />

          <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary, marginBottom: 10 }}>Accent colour</Text>
          <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
            {(Object.keys(ACCENTS) as PresetAccentKey[]).map((k) => {
              const on = accentKey === k;
              const orbHex = b.isDark ? ACCENTS[k].hex : ACCENTS[k].lightHex;
              return (
                <Tap key={k} onPress={() => setAccent(k)} accessibilityRole="button" accessibilityLabel={ACCENTS[k].label} accessibilityState={{ selected: on }}
                  style={({ pressed }) => ({ flex: 1, alignItems: "center", gap: 6, opacity: pressed ? 0.75 : 1 })}>
                  <View style={{ width: 42, height: 42, borderRadius: 21, padding: 3, borderWidth: 2, borderColor: on ? b.accent : "transparent" }}>
                    <View
                      style={{
                        flex: 1,
                        borderRadius: 18,
                        backgroundColor: orbHex,
                        borderWidth: 1,
                        borderColor: b.isDark ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.08)",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {on ? <Check size={15} color={contrastInk(orbHex)} strokeWidth={3} /> : null}
                    </View>
                  </View>
                  <Text style={{ fontSize: 11.5, fontFamily: on ? fonts.heading.semibold : fonts.body.medium, color: on ? b.textPrimary : b.textSecondary }}>{ACCENTS[k].label}</Text>
                </Tap>
              );
            })}
            <ColorWheelOrb
              active={accentKey === "custom"}
              customHex={customHex}
              customToHex={customToHex}
              isGradient={customGradient}
              onPress={() => setPickerOpen(true)}
            />
          </View>
        </Section>

        <Section title="Liquid Glass & Backdrop" icon={Sparkles}>
          <Tap
            onPress={toggleGlass}
            accessibilityRole="switch"
            accessibilityState={{ checked: glass }}
            accessibilityLabel="Liquid Glass appearance"
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              paddingVertical: 4,
              opacity: pressed ? 0.72 : 1,
            })}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ fontSize: 15, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>Liquid Glass</Text>
              <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary, lineHeight: 17 }}>
                Translucent depth for Dark and Light themes
              </Text>
            </View>
            <SwitchPill on={glass} />
          </Tap>

          {glass ? (
            <>
              <View style={{ height: 1, backgroundColor: b.border, marginTop: 14, marginBottom: 12 }} />
              <View style={{ gap: 12 }}>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary }}>
                    Background design
                  </Text>
                  <Text style={{ fontSize: 12, fontFamily: fonts.heading.semibold, color: b.accent, fontVariant: ["tabular-nums"] }}>
                    {Math.round(glassOpacity * 100)}% intensity
                  </Text>
                </View>

                <KeyboardScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -16 }} contentContainerStyle={{ paddingHorizontal: 16, gap: 9 }}>
                  {GLASS_PATTERNS.map((pat) => {
                    const selected = glassPattern === pat.key;
                    const secondary = b.isGradient ? b.accentSecondary : "#5E5CE6";
                    return (
                      <Tap
                        key={pat.key}
                        onPress={() => setGlassPattern(pat.key)}
                        accessibilityRole="button"
                        accessibilityLabel={`${pat.label} background`}
                        accessibilityState={{ selected }}
                        style={({ pressed }) => ({
                          width: 78,
                          alignItems: "center",
                          gap: 5,
                          opacity: pressed ? 0.8 : 1,
                        })}
                      >
                      <View
                        style={{
                          width: 78,
                          height: 100,
                          borderRadius: 16,
                          overflow: "hidden",
                          backgroundColor: b.isDark ? "#080A10" : "#EAEFF7",
                          borderWidth: selected ? 2 : 1,
                          borderColor: selected ? b.accent : b.border,
                          padding: 7,
                          justifyContent: "space-between",
                        }}
                      >
                        <GlassBackdropLayer
                          pattern={pat.key}
                          opacity={Math.max(0.55, glassOpacity)}
                          isDark={b.isDark}
                          accent={b.accent}
                          secondary={secondary}
                          uid={`thumb-${pat.key}`}
                        />
                        <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
                          {selected ? (
                            <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: b.accent, alignItems: "center", justifyContent: "center" }}>
                              <Check size={11} color={b.accentInk} strokeWidth={3} />
                            </View>
                          ) : (
                            <View style={{ width: 18, height: 18 }} />
                          )}
                        </View>
                        <View
                          style={{
                            borderRadius: 8,
                            paddingVertical: 4,
                            paddingHorizontal: 5,
                            alignItems: "center",
                            backgroundColor: b.isDark ? "rgba(28,30,36,0.62)" : "rgba(255,255,255,0.74)",
                            borderWidth: 1,
                            borderColor: b.isDark ? "rgba(255,255,255,0.18)" : "rgba(255,255,255,0.92)",
                          }}
                        >
                          <Text numberOfLines={1} style={{ fontSize: 9.5, fontFamily: fonts.heading.semibold, color: b.textPrimary }}>
                            {pat.sub}
                          </Text>
                        </View>
                      </View>
                      <Text numberOfLines={1} style={{ fontSize: 11, fontFamily: selected ? fonts.heading.semibold : fonts.body.medium, color: selected ? b.textPrimary : b.textSecondary }}>
                        {pat.label}
                      </Text>
                    </Tap>
                  );
                })}
              </KeyboardScrollView>

              <View style={{ gap: 6, paddingTop: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                  <Tap
                    onPress={() => setGlassOpacity(Math.max(0.1, glassOpacity - 0.1))}
                    hitSlop={8}
                    accessibilityLabel="Decrease opacity"
                    style={({ pressed }) => ({ padding: 4, opacity: pressed ? 0.65 : 1 })}
                  >
                    <Sun size={13.5} color={b.textFaint} />
                  </Tap>
                  <View style={{ flex: 1, paddingHorizontal: 11 }}>
                    <View
                      ref={opacityDrag.ref}
                      onLayout={opacityDrag.measure}
                      {...opacityDrag.panHandlers}
                      style={[
                        { height: 32, justifyContent: "center", position: "relative" },
                        Platform.OS === "web"
                          ? ({ cursor: "ew-resize", touchAction: "none", overscrollBehaviorX: "none", userSelect: "none" } as object)
                          : undefined,
                      ]}
                    >
                      <View pointerEvents="none" style={{ height: 6, borderRadius: 3, backgroundColor: b.surfaceGlass, overflow: "hidden" }}>
                        <LinearGradient
                          colors={b.isGradient ? [...b.accentGradient] : [b.accent, b.accent]}
                          start={{ x: 0, y: 0 }}
                          end={{ x: 1, y: 0 }}
                          style={{ height: "100%", width: `${Math.round(((glassOpacity - 0.1) / 0.9) * 100)}%`, borderRadius: 3 }}
                        />
                      </View>
                      <View
                        pointerEvents="none"
                        style={{
                          position: "absolute",
                          left: `${Math.round(((glassOpacity - 0.1) / 0.9) * 100)}%`,
                          width: 22,
                          height: 22,
                          marginLeft: -11,
                          borderRadius: 11,
                          backgroundColor: "#FFFFFF",
                          borderWidth: 2,
                          borderColor: b.accent,
                          boxShadow: "0px 2px 8px rgba(0,0,0,0.32)",
                          transform: [{ scale: slidingOpacity ? 1.12 : 1 }],
                        }}
                      />
                    </View>
                  </View>
                  <Tap
                    onPress={() => setGlassOpacity(Math.min(1, glassOpacity + 0.1))}
                    hitSlop={8}
                    accessibilityLabel="Increase opacity"
                    style={({ pressed }) => ({ padding: 4, opacity: pressed ? 0.65 : 1 })}
                  >
                    <Sun size={16.5} color={b.accent} />
                  </Tap>
                </View>
              </View>
            </View>
            </>
          ) : (
            <Text style={{ fontSize: 12.5, fontFamily: fonts.body.regular, color: b.textSecondary, marginTop: 10 }}>
              Enable Liquid Glass above to customize ambient background designs and depth.
            </Text>
          )}
        </Section>

        {startTabChoices.length > 1 ? (
          <Section title="Navigation" icon={Compass} right={<Text style={{ fontSize: 12, fontFamily: fonts.body.regular, color: b.textSecondary }}>Opens on launch</Text>}>
            <View style={{ flexDirection: "row", padding: 4, borderRadius: 14, backgroundColor: b.surface, borderWidth: 1, borderColor: b.border, gap: 4 }}>
              {startTabChoices.map((t) => {
                const on = effectiveStartTab === t.key;
                const Icon = t.icon;
                return (
                  <Tap
                    key={t.key}
                    onPress={() => setStartTab(t.key)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    style={({ pressed }) => ({
                      flex: 1, borderRadius: 10, overflow: "hidden", opacity: pressed ? 0.85 : 1,
                    })}
                  >
                    {on ? (
                      <LinearGradient
                        colors={b.isGradient ? [...b.accentGradient] : [b.accent, b.accent]}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 1 }}
                        style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 9 }}
                      >
                        <Icon size={14} color={b.accentInk} />
                        <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.heading.semibold, color: b.accentInk }}>{t.label}</Text>
                      </LinearGradient>
                    ) : (
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, paddingVertical: 9 }}>
                        <Icon size={14} color={b.textSecondary} />
                        <Text numberOfLines={1} style={{ fontSize: 13, fontFamily: fonts.body.medium, color: b.textSecondary }}>{t.label}</Text>
                      </View>
                    )}
                  </Tap>
                );
              })}
            </View>
          </Section>
        ) : null}

        <Section title="Data & Sync" icon={Database}>
          <IosRow
            title={syncing ? "Syncing…" : "Refresh all CRM data"}
            sub="Fetch latest dashboards, bookings & approvals"
            icon={RotateCw}
            iconBg={b.isDark ? "#0A84FF" : "#007AFF"}
            onPress={syncing ? undefined : refreshData}
          />
          <IosRow
            title={clearing ? "Clearing…" : "Clear local cache"}
            sub="Reset stored query cache without signing out"
            icon={Trash2}
            iconBg={b.isDark ? "#FF9F0A" : "#E68A00"}
            onPress={clearing ? undefined : clearCache}
          />
          <IosRow
            title="Notifications"
            sub={unreadBell > 0 ? `${unreadBell} unread alerts` : "Manage CRM alerts"}
            icon={Bell}
            iconBg={b.isDark ? "#30D158" : "#248A3D"}
            onPress={() => nav.navigate("Notifications")}
            badge={unreadBell}
          />
          <IosRow
            title={regPush ? "Registering…" : "Push notifications"}
            sub={pushAvailable ? "Active on this Android build · tap to re-register" : "Available in the installed Android app"}
            icon={BellRing}
            iconBg={b.isDark ? "#BF5AF2" : "#8944AB"}
            onPress={retryPush}
            last
          />
        </Section>

        <Section title="System & Support" icon={Server}>
          <View style={{ marginBottom: 8 }}>
            <FactRow label="Platform" value={Platform.OS === "web" ? "Web preview" : Platform.OS === "ios" ? "iOS" : "Android"} />
            <FactRow label="Installed" value={Application.nativeApplicationVersion ? `${Application.nativeApplicationVersion} (${Application.nativeBuildVersion})` : "Web bundle"} />
            <FactRow label="Server version" value={appVersion && appVersion !== "…" ? appVersion : "—"} />
            <FactRow label="Endpoint" value={API_BASE_URL.replace(/^https?:\/\//, "")} last />
          </View>
          <View style={{ height: 1, backgroundColor: b.border, marginBottom: 4 }} />
          <IosRow
            title={checking ? "Checking…" : "Check for update"}
            sub={Platform.OS === "android" ? "Download latest Android build" : "Available on Android app"}
            icon={RefreshCw}
            iconBg={b.isDark ? "#BF5AF2" : "#8944AB"}
            onPress={checking ? undefined : checkUpdate}
          />
          <IosRow
            title="Open CivilierERP Web"
            sub="CSV exports, project auto-setup & full desktop tools"
            icon={ExternalLink}
            iconBg={b.isDark ? "#0A84FF" : "#007AFF"}
            onPress={() => { void Linking.openURL("https://civiliererp.in"); }}
          />
          <IosRow
            title="Copy diagnostics report"
            sub="Share app, server & theme info for support"
            icon={Share2}
            iconBg={b.isDark ? "#30D158" : "#248A3D"}
            onPress={() => { void shareDiagnostics(); }}
            last
          />
        </Section>
      </KeyboardScrollView>

      <ColorPickerSheet
        open={pickerOpen}
        initialHex={accentKey === "custom" ? customHex : b.accent}
        initialToHex={customToHex}
        initialGradient={accentKey === "custom" ? customGradient : false}
        history={customHistory}
        onApply={(hex, opts) => {
          setCustomAccent(hex, opts);
          toast.success(opts.gradient ? `Gradient set (${hex} → ${opts.toHex})` : `Accent colour set to ${hex}`);
        }}
        onClose={() => setPickerOpen(false)}
      />
    </View>
  );
}
