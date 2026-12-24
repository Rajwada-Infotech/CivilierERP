// Post one recurring-task update: the progress / remarks and a live photo taken with the camera now. The gallery is
// never offered — the photo is the proof the update was made on the spot. Or report the period "Not updated" with the
// reason (no photo); the update can still follow while the period is open. A push for the update opens this screen.
import { useState } from "react";
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, Text, View } from "react-native";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as ImagePicker from "expo-image-picker";
import { Camera, RefreshCw } from "lucide-react-native";
import { getEntry, reportNotUpdated, submitUpdate } from "@/api/recurringApi";
import type { MainStackParamList } from "@/navigation/MainStack";
import { ACCENT, Btn, Label, Pill, QueryState, Section, TextField } from "@/components/formKit";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { endsIn, entryMark } from "./MyUpdatesScreen";

const muted = { color: colors.mutedForeground, fontSize: 11, fontFamily: fonts.body.regular } as const;
const MAX_CHARS = 4 * 1024 * 1024; // the server's cap on the data URI

export default function PostUpdateScreen() {
  const { entryId } = useRoute<RouteProp<MainStackParamList, "PostUpdate">>().params;
  const nav = useNavigation();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["recurring-entry", entryId], queryFn: () => getEntry(entryId) });
  const [text, setText] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const [mode, setMode] = useState<"update" | "not">("update");

  const e = q.data;
  // Open: Pending, or reported Not updated with the period still running (the update can still follow).
  const open = e?.status === "Pending" || (e?.status === "NotUpdated" && !!e.today && e.periodEnd >= e.today);
  const notUpdated = mode === "not" && e?.status === "Pending";

  const post = useMutation({
    mutationFn: () => (notUpdated ? reportNotUpdated(entryId, text.trim()) : submitUpdate(entryId, text.trim(), photo!)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["recurring-my"] });
      void qc.invalidateQueries({ queryKey: ["recurring-entry", entryId] });
      Alert.alert(notUpdated ? "Reported as not updated" : "Update posted");
      nav.goBack();
    },
    onError: (e: Error) => Alert.alert("Couldn't post the update", e.message),
  });

  const takePhoto = async () => {
    try {
      setOpening(true);
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) return Alert.alert("Camera permission needed", "Allow the camera in Settings to post the update.");
      const res = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], base64: true, quality: 0.5, allowsEditing: false });
      const asset = res.canceled ? null : res.assets?.[0];
      if (!asset?.base64) return;
      const mime = (asset.mimeType || "image/jpeg").replace("jpg", "jpeg");
      const uri = `data:${mime === "image/png" ? "image/png" : "image/jpeg"};base64,${asset.base64}`;
      if (uri.length > MAX_CHARS) return Alert.alert("Photo too large", "Take it again a little further away.");
      setPhoto(uri);
    } catch (e) {
      Alert.alert("Camera", e instanceof Error ? e.message : "The camera couldn't be opened.");
    } finally {
      setOpening(false);
    }
  };

  return (
    <QueryState isLoading={q.isLoading} isError={q.isError} error={q.error} onRetry={() => q.refetch()}>
      {e ? (
        <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={{ padding: 16, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
          <Section title={e.title} right={<Pill label={entryMark(e).label} color={entryMark(e).color} />}>
            <Text style={muted}>
              {e.parentTitle ? `Under ${e.parentTitle} · ` : ""}{e.frequency} update · {e.periodLabel}
              {open && e.today ? ` · ${endsIn(e, e.today)}` : ""}
            </Text>
            {!open ? (
              <Text style={{ ...muted, marginTop: 6 }}>
                {e.status === "Updated" ? "This update is already posted."
                  : e.status === "NotUpdated" ? `Reported not updated: ${e.updateText ?? ""}`
                  : "This period has ended without an update."}
              </Text>
            ) : e.status === "NotUpdated" ? (
              <Text style={{ ...muted, marginTop: 6 }}>Reported not updated: {e.updateText}. You can still post the update before the period ends.</Text>
            ) : null}
          </Section>

          {open ? (
            <Section title={notUpdated ? "Report not updated" : "Post update"}>
              {e.status === "Pending" ? (
                <View className="flex-row mb-3 self-start rounded-lg overflow-hidden" style={{ borderWidth: 1, borderColor: colors.border }}>
                  {([["update", "Updated"], ["not", "Not updated"]] as const).map(([k, l]) => {
                    const on = mode === k;
                    const bg = on ? (k === "not" ? "#dc2626" : ACCENT) : "transparent";
                    return (
                      <Pressable key={k} onPress={() => setMode(k)} className="px-4 py-2" style={{ backgroundColor: bg }}>
                        <Text style={{ color: on ? "#fff" : colors.foreground, fontSize: 12, fontFamily: fonts.heading.semibold }}>{l}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}
              <TextField
                label={notUpdated ? "Reason *" : "Update *"}
                value={text}
                onChangeText={setText}
                multiline
                maxLength={2000}
                placeholder={notUpdated ? "Why it wasn't done this period" : "Progress or remarks for this period"}
                style={{ minHeight: 100, textAlignVertical: "top" }}
              />
              {notUpdated ? null : <>
              <Label>Live photo *</Label>
              {photo ? (
                <View className="mb-2">
                  <Image source={{ uri: photo }} style={{ width: "100%", height: 260, borderRadius: 12 }} resizeMode="cover" />
                  <Pressable onPress={takePhoto} className="flex-row items-center gap-1 mt-2 self-start rounded-lg px-3 py-1.5" style={{ borderWidth: 1, borderColor: colors.border }}>
                    <RefreshCw size={13} color={colors.foreground} />
                    <Text style={{ color: colors.foreground, fontSize: 12, fontFamily: fonts.body.medium }}>Retake</Text>
                  </Pressable>
                </View>
              ) : (
                <Pressable
                  onPress={takePhoto}
                  disabled={opening}
                  className="items-center justify-center rounded-xl mb-2"
                  style={{ height: 160, borderWidth: 1, borderStyle: "dashed", borderColor: ACCENT, backgroundColor: colors.surface }}
                >
                  {opening ? <ActivityIndicator color={ACCENT} /> : (
                    <>
                      <Camera size={26} color={ACCENT} />
                      <Text style={{ color: ACCENT, fontSize: 13, fontFamily: fonts.heading.semibold, marginTop: 6 }}>Take photo</Text>
                    </>
                  )}
                </Pressable>
              )}
              <Text style={{ ...muted, marginBottom: 12 }}>Taken with the camera now; a photo from the gallery can't be used.</Text>
              </>}
              <Btn
                label={notUpdated ? "Report not updated" : "Post update"}
                busy={post.isPending}
                disabled={!text.trim() || (!notUpdated && !photo)}
                onPress={() => post.mutate()}
              />
            </Section>
          ) : null}
        </ScrollView>
      ) : null}
    </QueryState>
  );
}
