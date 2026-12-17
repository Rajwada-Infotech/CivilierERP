// One day's movement while on duty (trips outside the office, office visits, location off), as a bottom sheet.
import { Modal, Pressable, ScrollView, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { X } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { api, type DayMovement } from "@/api/employeeApi";
import { Body, Label, Notice, Skel, TitleText } from "@/components/sheet/Sheet";
import { sheet as S } from "@/theme/colors";
import { fmtDate, fmtTime } from "@/utils/format";

const dur = (s: number | null) => {
  if (s == null) return "";
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} m` : `${m} m`;
};
const AMBER = "#b7791f";
function what(m: DayMovement): [string, string] {
  if (m.kind === "TrackingLost") return ["Tracking stopped (app closed)", S.red];
  if (m.kind === "LocationOff") return ["Location turned off", S.red];
  if (m.kind === "Visit") return [`${m.locationName ?? "Other office"} · visit`, S.ink];
  if (m.kind === "Travel") return [m.legLabel ?? "Travel", "#0369a1"];
  return ["Outside office", AMBER];
}
function reason(m: DayMovement): [string, string] {
  if (m.kind === "Visit") return ["Office visit", S.graphite];
  if (m.kind === "Travel") return [m.reason ?? "Travel between offices", S.graphite];
  if (m.reason) return [m.reason, S.ink];
  if (m.hasVisit) return ["Went to another office", S.graphite];
  if (m.skipped) return ["Skipped — no reason given", S.red];
  if (m.end || m.kind !== "Outside") return ["Reason not given yet", S.red];
  return ["Still outside", S.graphite];
}

export function DayMovementSheet({ date, onClose }: { date: string; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const q = useQuery({ queryKey: ["day-movement", date], queryFn: () => api.dayMovement(date) });
  const items = q.data?.movements ?? [];
  return (
    <Modal transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)" }} onPress={onClose} />
      <View style={{ maxHeight: "75%", backgroundColor: S.paper, borderTopWidth: 1, borderColor: S.ink, paddingBottom: insets.bottom + 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", padding: 16, borderBottomWidth: 1, borderBottomColor: S.rule }}>
          <View style={{ flex: 1, gap: 2 }}>
            <Label>Movement while on duty</Label>
            <TitleText size={18}>{fmtDate(date)}</TitleText>
          </View>
          <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Close"><X size={20} color={S.ink} /></Pressable>
        </View>
        <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
          {q.isLoading ? <Skel h={80} /> : q.isError ? <Notice>{(q.error as Error).message}</Notice> : !items.length ? (
            <Body color={S.graphite}>No movement recorded on this day.</Body>
          ) : items.map((m) => {
            const [w, wc] = what(m); const [r, rc] = reason(m);
            return (
              <View key={m.movementId} style={{ gap: 3, borderBottomWidth: 1, borderBottomColor: S.ruleSoft, paddingBottom: 10 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                  <Body weight="semibold" color={wc} style={{ flex: 1 }}>{w}</Body>
                  <Body size={12} color={S.graphite}>{dur(m.seconds)}</Body>
                </View>
                <Body size={12} color={S.ink2}>{fmtTime(m.start)} – {m.end ? fmtTime(m.end) : "now"}</Body>
                <Body size={12} color={rc}>{r}</Body>
              </View>
            );
          })}
        </ScrollView>
      </View>
    </Modal>
  );
}
