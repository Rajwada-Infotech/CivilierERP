// My Updates: the signed-in person's recurring-task updates. "Due now" lists the open periods still to post (tap one
// to post it with a live photo); History shows what was posted and the periods that ended without an update.
import { useState } from "react";
import { ActivityIndicator, Image, Modal, Pressable, RefreshControl, ScrollView, Text, View } from "react-native";
import { useNavigation, type NavigationProp } from "@react-navigation/native";
import { useQuery } from "@tanstack/react-query";
import { Camera, ChevronRight, Image as ImageIcon, X } from "lucide-react-native";
import { getEntryPhoto, getMyUpdates, type RecurringEntry } from "@/api/recurringApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ACCENT, Pill, QueryState, Section, fmtDate } from "@/components/formKit";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";

const body = { color: colors.foreground, fontSize: 13, fontFamily: fonts.body.regular } as const;
const muted = { color: colors.mutedForeground, fontSize: 11, fontFamily: fonts.body.regular } as const;

export function endsIn(e: Pick<RecurringEntry, "periodEnd">, today: string) {
  if (e.periodEnd === today) return "ends today";
  const d = new Date(`${e.periodEnd}T00:00:00Z`);
  return `ends ${d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}`;
}

export function entryMark(e: RecurringEntry): { label: string; color: string } {
  if (e.status === "Updated") return { label: e.missedMarkedAt ? "Updated · corrected" : "Updated", color: "#16a34a" };
  if (e.status === "NotUpdated") return { label: "Not updated", color: "#dc2626" };
  if (e.status === "Missing") return { label: e.correctedAt ? "Missing · corrected" : "Missing", color: "#ef4444" };
  return { label: "Pending", color: "#d97706" };
}

function PhotoModal({ entry, onClose }: { entry: RecurringEntry | null; onClose: () => void }) {
  const photo = useQuery({
    queryKey: ["recurring-photo", entry?.id],
    queryFn: () => getEntryPhoto(entry!.id),
    enabled: !!entry,
    staleTime: 10 * 60_000,
  });
  return (
    <Modal visible={!!entry} transparent animationType="fade" onRequestClose={onClose}>
      <View className="flex-1 justify-center p-4" style={{ backgroundColor: "#000e" }}>
        <Pressable onPress={onClose} className="absolute right-4 top-12 p-2 z-10">
          <X size={24} color="#fff" />
        </Pressable>
        <Text style={{ color: "#fff", fontSize: 14, fontFamily: fonts.heading.semibold, marginBottom: 8 }}>
          {entry?.title} · {entry?.periodLabel}
        </Text>
        <View style={{ height: 420, alignItems: "center", justifyContent: "center" }}>
          {photo.isLoading ? <ActivityIndicator color="#fff" />
            : photo.data ? <Image source={{ uri: photo.data }} style={{ width: "100%", height: "100%" }} resizeMode="contain" />
            : <Text style={{ color: "#fffa", fontSize: 13 }}>The photo couldn't be loaded.</Text>}
        </View>
        {entry?.updateText ? <Text style={{ color: "#fff", fontSize: 13, marginTop: 10, fontFamily: fonts.body.regular }}>{entry.updateText}</Text> : null}
      </View>
    </Modal>
  );
}

export default function MyUpdatesScreen() {
  const nav = useNavigation<NavigationProp<MainStackParamList>>();
  const q = useQuery({ queryKey: ["recurring-my"], queryFn: getMyUpdates, staleTime: 30_000 });
  const [photoOf, setPhotoOf] = useState<RecurringEntry | null>(null);
  const today = q.data?.today ?? "";
  const pending = q.data?.pending ?? [];
  const history = q.data?.history ?? [];

  return (
    <QueryState isLoading={q.isLoading} isError={q.isError} error={q.error} onRetry={() => q.refetch()}>
      <ScrollView
        style={{ flex: 1, backgroundColor: colors.background }}
        contentContainerStyle={{ padding: 16, paddingBottom: 60 }}
        refreshControl={<RefreshControl refreshing={q.isRefetching} onRefresh={() => { void q.refetch(); }} tintColor={ACCENT} />}
      >
        <Section title={`Due now (${pending.length})`}>
          {pending.length === 0 ? (
            <Text style={muted}>Nothing to post — every open period is updated.</Text>
          ) : pending.map((e) => {
            const urgent = e.periodEnd === today;
            return (
              <Pressable
                key={e.id}
                onPress={() => nav.navigate("PostUpdate", { entryId: e.id })}
                className="flex-row items-center py-3"
                style={{ borderBottomWidth: 1, borderBottomColor: `${colors.border}88`, borderLeftWidth: urgent ? 3 : 0, borderLeftColor: "#ef4444", paddingLeft: urgent ? 8 : 0 }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ ...body, fontFamily: fonts.heading.semibold }}>{e.title}</Text>
                  <Text style={{ ...muted, marginTop: 2, color: urgent ? "#ef4444" : colors.mutedForeground }}>
                    {e.parentTitle ? `Under ${e.parentTitle} · ` : ""}{e.frequency} · {e.periodLabel} · {endsIn(e, today)}
                  </Text>
                  {e.status === "NotUpdated" ? (
                    <Text style={{ ...muted, marginTop: 2, color: "#dc2626" }} numberOfLines={1}>Not updated: {e.updateText}</Text>
                  ) : null}
                </View>
                <View className="flex-row items-center gap-1 rounded-lg px-2.5 py-1.5" style={{ backgroundColor: ACCENT }}>
                  <Camera size={13} color="#fff" />
                  <Text style={{ color: "#fff", fontSize: 12, fontFamily: fonts.heading.semibold }}>Post</Text>
                </View>
                <ChevronRight size={16} color={colors.mutedForeground} />
              </Pressable>
            );
          })}
        </Section>

        <Section title="History">
          {history.length === 0 ? (
            <Text style={muted}>No updates yet.</Text>
          ) : history.map((e) => {
            const m = entryMark(e);
            return (
              <View key={e.id} className="py-3" style={{ borderBottomWidth: 1, borderBottomColor: `${colors.border}88` }}>
                <View className="flex-row items-center justify-between gap-2">
                  <Text style={{ ...body, fontFamily: fonts.heading.semibold, flex: 1 }} numberOfLines={1}>{e.title}</Text>
                  <Pill label={m.label} color={m.color} />
                </View>
                <Text style={{ ...muted, marginTop: 2 }}>
                  {e.parentTitle ? `Under ${e.parentTitle} · ` : ""}{e.frequency} · {e.periodLabel}
                  {e.status === "Updated" && e.submittedAt ? ` · posted ${fmtDate(e.submittedAt, true)}` : ""}
                  {e.status === "NotUpdated" && e.submittedAt ? ` · reported ${fmtDate(e.submittedAt, true)}` : ""}
                </Text>
                {e.updateText ? <Text style={{ ...body, marginTop: 4 }} numberOfLines={3}>{e.status === "NotUpdated" ? `Reason: ${e.updateText}` : e.updateText}</Text> : null}
                {e.correctionNote ? <Text style={{ ...muted, marginTop: 2 }}>Corrected: {e.correctionNote}</Text> : null}
                {e.hasPhoto ? (
                  <Pressable onPress={() => setPhotoOf(e)} className="flex-row items-center gap-1 mt-2 self-start rounded-lg px-2 py-1" style={{ borderWidth: 1, borderColor: colors.border }}>
                    <ImageIcon size={12} color={colors.foreground} />
                    <Text style={{ ...muted, color: colors.foreground }}>Photo</Text>
                  </Pressable>
                ) : null}
              </View>
            );
          })}
        </Section>
      </ScrollView>
      <PhotoModal entry={photoOf} onClose={() => setPhotoOf(null)} />
    </QueryState>
  );
}
