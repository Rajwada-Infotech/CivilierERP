// The app's calm-premium kit, on top of the sheet primitives: themed dialogs (instead of the plain system alert), list
// rows, empty states, inline metric strips, a progress bar and a date badge. Rounded, soft fills, no boxed borders.
import React, { useEffect, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ChevronRight } from "lucide-react-native";
import { sheet as S } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { Body } from "@/components/sheet/Sheet";

/** Minutes as people say them: 143 → "2h 23m", 45 → "45m", 0 → "0m". */
/** Minutes (a whole number from the server) as hours · minutes · seconds, like fmtDur. */
export const fmtMins = (m?: number | null) => {
  const v = Math.max(0, Math.round(Number(m) || 0));
  const h = Math.floor(v / 60), r = v % 60;
  return h ? `${h}h ${String(r).padStart(2, "0")}m 00s` : `${r}m 00s`;
};

// ── Dialog ───────────────────────────────────────────────────────────────────
// dialog.alert / dialog.confirm, same shape as Alert.alert, drawn in the app's theme. One host (DialogHost in App.tsx).
type Btn = { text: string; style?: "default" | "cancel" | "destructive"; onPress?: () => void };
type DialogReq = { title: string; message?: string; buttons: Btn[] };
let push: ((d: DialogReq) => void) | null = null;
const backlog: DialogReq[] = [];
export const dialog = {
  show(title: string, message?: string, buttons?: Btn[]) {
    const d = { title, message, buttons: buttons?.length ? buttons : [{ text: "OK" }] };
    if (push) push(d); else backlog.push(d);
  },
};

export function DialogHost() {
  const [queue, setQueue] = useState<DialogReq[]>([]);
  useEffect(() => {
    push = (d) => setQueue((q) => [...q, d]);
    if (backlog.length) setQueue((q) => [...q, ...backlog.splice(0)]);
    return () => { push = null; };
  }, []);
  const cur = queue[0];
  if (!cur) return null;
  const close = (b?: Btn) => { setQueue((q) => q.slice(1)); b?.onPress?.(); };
  const cancel = cur.buttons.find((b) => b.style === "cancel");
  const stacked = cur.buttons.length > 2;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => close(cancel)}>
      <Pressable onPress={() => cancel && close(cancel)} style={{ flex: 1, backgroundColor: "#000000a6", justifyContent: "center", padding: 28 }}>
        <Pressable style={{ backgroundColor: S.paper, borderRadius: 24, padding: 22, gap: 10 }}>
          <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 18, color: S.ink }}>{cur.title}</Text>
          {!!cur.message && <Body size={14} color={S.ink2} style={{ lineHeight: 20 }}>{cur.message}</Body>}
          <View style={{ flexDirection: stacked ? "column" : "row", gap: 10, marginTop: 10 }}>
            {cur.buttons.map((b) => {
              const primary = b.style !== "cancel" && b === cur.buttons[cur.buttons.length - 1];
              const bg = b.style === "destructive" ? S.red : primary ? S.accent : S.surface;
              const fg = b.style === "destructive" ? "#ffffff" : primary ? S.onAccent : S.ink;
              return (
                <Pressable key={b.text} onPress={() => close(b)} accessibilityRole="button"
                  style={{ flex: stacked ? undefined : 1, minHeight: 48, borderRadius: 999, backgroundColor: bg, alignItems: "center", justifyContent: "center" }}>
                  <Text style={{ fontFamily: fonts.body.semibold, fontSize: 14.5, color: fg }}>{b.text}</Text>
                </Pressable>
              );
            })}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// ── Status pill ──────────────────────────────────────────────────────────────
const PILL = { ok: "#2f9e62", warn: "#c08a2b", bad: "#d6584a", info: "#8a8178", accent: "" } as const;
export type PillTone = keyof typeof PILL;
export function Pill({ text, tone = "info", style }: { text: string; tone?: PillTone; style?: StyleProp<ViewStyle> }) {
  const c = tone === "accent" ? S.accent : PILL[tone];
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: `${c}24` }, style]}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c }} />
      <Text style={{ fontFamily: fonts.body.semibold, fontSize: 11.5, color: c }}>{text}</Text>
    </View>
  );
}

// ── Metrics ──────────────────────────────────────────────────────────────────
/** Figures side by side, split by hairlines — no boxes. */
export function MetricStrip({ items, onAccent }: { items: { label: string; value: string; tone?: "red" | "muted" }[]; onAccent?: boolean }) {
  const ink = onAccent ? S.onAccent : S.ink;
  return (
    <View style={{ flexDirection: "row" }}>
      {items.map((m, i) => (
        <View key={m.label} style={{ flex: 1, paddingHorizontal: 12, borderLeftWidth: i ? 1 : 0, borderLeftColor: onAccent ? `${S.onAccent}33` : S.rule, gap: 3 }}>
          <Text style={{ fontFamily: fonts.body.medium, fontSize: 11.5, color: onAccent ? S.onAccent : S.graphite, opacity: onAccent ? 0.75 : 1 }}>{m.label}</Text>
          <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontFamily: fonts.heading.semibold, fontSize: 17, color: m.tone === "red" ? S.red : m.tone === "muted" ? S.graphite : ink, fontVariant: ["tabular-nums"] }}>{m.value}</Text>
        </View>
      ))}
    </View>
  );
}

export function Progress({ value, color = S.accent, track = S.surface, height = 8 }: { value: number; color?: string; track?: string; height?: number }) {
  const v = Math.max(0, Math.min(1, value || 0));
  return (
    <View style={{ height, borderRadius: height, backgroundColor: track, overflow: "hidden" }}>
      <View style={{ width: `${v * 100}%`, height: "100%", borderRadius: height, backgroundColor: color }} />
    </View>
  );
}

// ── Lists ────────────────────────────────────────────────────────────────────
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** A date as a small badge: weekday over the day number (or month over year for a month). */
export function DateBadge({ date, month }: { date?: string; month?: { m: number; y: number } }) {
  const d = date ? new Date(`${date.slice(0, 10)}T00:00:00`) : null;
  const top = month ? MO[month.m - 1] : d ? WD[d.getDay()] : "";
  const big = month ? String(month.y).slice(2) : d ? String(d.getDate()) : "";
  return (
    <View style={{ width: 46, height: 50, borderRadius: 14, backgroundColor: S.surface, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ fontFamily: fonts.body.medium, fontSize: 10.5, color: S.graphite }}>{top}</Text>
      <Text style={{ fontFamily: fonts.heading.semibold, fontSize: 18, color: S.ink, fontVariant: ["tabular-nums"] }}>{month ? `'${big}` : big}</Text>
    </View>
  );
}

/** One row of a list: leading badge/icon, title + subtitle, trailing value, chevron when it opens something. */
export function ListRow({ lead, title, sub, extra, trail, onPress, last }: {
  lead?: React.ReactNode; title: React.ReactNode; sub?: React.ReactNode; extra?: React.ReactNode; trail?: React.ReactNode; onPress?: () => void; last?: boolean;
}) {
  const body = (pressed: boolean) => (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, borderBottomWidth: last ? 0 : 1, borderBottomColor: S.ruleSoft, opacity: pressed ? 0.6 : 1 }}>
      {lead}
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        {typeof title === "string" ? <Body size={14} weight="semibold" style={{ color: S.ink }}>{title}</Body> : title}
        {typeof sub === "string" ? <Body size={12} color={S.graphite}>{sub}</Body> : sub}
        {extra}
      </View>
      {trail}
      {onPress && <ChevronRight size={16} color={S.faint} />}
    </View>
  );
  return onPress ? <Pressable onPress={onPress} accessibilityRole="button">{({ pressed }) => body(pressed)}</Pressable> : body(false);
}

/** Nothing to show yet: an icon in a soft circle, a line, and an optional hint. */
export function EmptyState({ icon, title, hint }: { icon: React.ReactNode; title: string; hint?: string }) {
  return (
    <View style={{ alignItems: "center", paddingVertical: 18, gap: 8 }}>
      <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: S.surface, alignItems: "center", justifyContent: "center" }}>{icon}</View>
      <Body size={14} weight="semibold">{title}</Body>
      {hint && <Body size={12.5} color={S.graphite} style={{ textAlign: "center", maxWidth: 280 }}>{hint}</Body>}
    </View>
  );
}

// ── Bottom sheet ─────────────────────────────────────────────────────────────
/** A sheet from the bottom that rises above the keyboard and clears the phone's navigation bar; scrolls when tall. */
export function BottomSheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: React.ReactNode }) {
  const insets = useSafeAreaInsets();
  // Not kept on the page while closed: a hidden full-screen Modal could leave a grey cover on some Android phones.
  if (!open) return null;
  return (
    <Modal visible transparent animationType="slide" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={{ flex: 1 }}>
        <Pressable onPress={onClose} style={{ flex: 1, backgroundColor: "#000000a6", justifyContent: "flex-end" }}>
          <Pressable onPress={() => {}} style={{ backgroundColor: S.paper, borderTopLeftRadius: 26, borderTopRightRadius: 26, maxHeight: "88%" }}>
            <View style={{ alignSelf: "center", width: 40, height: 4, borderRadius: 2, backgroundColor: S.rule, marginTop: 10 }} />
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 18, paddingBottom: 18 + Math.max(insets.bottom, 12), gap: 14 }}>
              {children}
            </ScrollView>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}
