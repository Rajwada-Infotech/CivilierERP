// The layout drawings of one activity's room (web Setup › Layout Drawings): every drawing covering the room, closest
// first — room, unit, floor, block, project. The preview is the activity's own marked-up copy if someone has drawn on
// it, else the closest drawing; tapping another drawing in the list shows that one. Drawing the markup itself stays on
// the web (its Konva editor). Same data as the web Work Allocation's preview.
import { useState } from "react";
import { Image, Modal, Pressable, Text, TouchableOpacity, View } from "react-native";
import { useQuery } from "@tanstack/react-query";
import { FileText, X } from "lucide-react-native";
import { sheet as S } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { getBlueprintAnnotation, getLayoutFile, getRoomLayouts, type LayoutLevel } from "@/api/cwdApi";

const LEVEL_LABEL: Record<LayoutLevel, string> = { project: "Project", block: "Block", floor: "Floor", unit: "Unit", room: "Room" };

export function BlueprintPreview({ rungId, roomId, title }: { rungId: number; roomId: number; title?: string }) {
  const [full, setFull] = useState(false);
  const [pickedId, setPickedId] = useState<number | null>(null);
  const stack = useQuery({ queryKey: ["cwd-room-layouts", roomId], queryFn: () => getRoomLayouts(roomId), staleTime: 5 * 60_000 });
  const ann = useQuery({ queryKey: ["cwd-blueprint-annotation", rungId, roomId], queryFn: () => getBlueprintAnnotation(rungId, roomId).catch(() => null) });
  const list = stack.data ?? [];

  // The marked-up copy shows until another drawing is picked from the list.
  const marked = !!ann.data?.thumbnailBase64 && pickedId == null;
  const shownId = pickedId ?? list[0]?.id ?? null;
  const file = useQuery({
    queryKey: ["cwd-layout-file", shownId],
    queryFn: () => getLayoutFile(shownId as number),
    enabled: shownId != null && !marked,
    staleTime: 5 * 60_000,
  });

  const isPdf = !marked && file.data?.mimeType === "application/pdf";
  const uri = marked
    ? `data:image/png;base64,${ann.data!.thumbnailBase64}`
    : file.data && !isPdf ? `data:${file.data.mimeType};base64,${file.data.dataBase64}` : null;

  if (stack.isLoading) {
    return <View style={{ height: 140, borderRadius: 0, borderWidth: 1, borderColor: S.rule, backgroundColor: S.line15 }} />;
  }
  if (!list.length && !ann.data?.thumbnailBase64) {
    return (
      <Text style={{ fontSize: 11.5, fontStyle: "italic", color: S.graphite, fontFamily: fonts.body.regular }}>
        No layout drawing covers this room yet. It's added on the web, in Setup › Layout Drawings.
      </Text>
    );
  }

  return (
    <View style={{ gap: 8 }}>
      <TouchableOpacity activeOpacity={0.8} disabled={!uri} onPress={() => setFull(true)} style={{ borderRadius: 0, borderWidth: 1, borderColor: S.rule, overflow: "hidden", backgroundColor: "#fff" }}>
        {uri ? (
          <Image source={{ uri }} resizeMode="contain" style={{ width: "100%", height: 170 }} />
        ) : (
          <View style={{ height: 120, alignItems: "center", justifyContent: "center", gap: 6, backgroundColor: S.line15 }}>
            <FileText size={22} color={S.graphite} />
            <Text style={{ fontSize: 11, color: S.graphite, fontFamily: fonts.body.regular }}>
              {file.isLoading ? "Loading the drawing…" : "PDF drawing — open it on the web to view"}
            </Text>
          </View>
        )}
        {marked && (
          <View style={{ position: "absolute", top: 8, right: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 0, backgroundColor: S.blue }}>
            <Text style={{ fontSize: 10, color: "#fff", fontFamily: fonts.heading.bold }}>Marked</Text>
          </View>
        )}
        {!!uri && (
          <View style={{ position: "absolute", left: 0, right: 0, bottom: 0, paddingVertical: 4, backgroundColor: "rgba(0,0,0,0.55)" }}>
            <Text style={{ textAlign: "center", fontSize: 10.5, color: "#fff", fontFamily: fonts.body.medium }}>Tap to view full screen</Text>
          </View>
        )}
      </TouchableOpacity>

      {list.length > 0 && (
        <View style={{ borderWidth: 1, borderColor: S.rule }}>
          {list.map((d, i) => {
            const on = !marked && d.id === shownId;
            return (
              <Pressable
                key={d.id}
                onPress={() => setPickedId(d.id)}
                style={({ pressed }) => ({
                  flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 9,
                  borderTopWidth: i === 0 ? 0 : 1, borderTopColor: S.ruleSoft,
                  backgroundColor: on ? S.line15 : pressed ? S.line15 : "transparent",
                })}
              >
                <Text style={{ width: 52, fontSize: 9.5, letterSpacing: 1, textTransform: "uppercase", color: S.graphite, fontFamily: fonts.heading.semibold }}>
                  {LEVEL_LABEL[d.level]}
                </Text>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={{ fontSize: 12.5, color: S.ink, fontFamily: fonts.body.medium }}>{d.scopeLabel}</Text>
                  <Text numberOfLines={1} style={{ fontSize: 10.5, color: S.graphite, fontFamily: fonts.body.regular }}>{d.fileName}</Text>
                </View>
                <Text style={{ fontSize: 9.5, letterSpacing: 1, textTransform: "uppercase", color: i === 0 ? S.ink : S.graphite, fontFamily: fonts.heading.bold }}>
                  {i === 0 ? "Shown" : "Under"}
                </Text>
              </Pressable>
            );
          })}
        </View>
      )}

      <Modal visible={full} transparent animationType="fade" onRequestClose={() => setFull(false)}>
        <Pressable onPress={() => setFull(false)} style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.92)", justifyContent: "center" }}>
          <View style={{ position: "absolute", top: 48, left: 16, right: 16, flexDirection: "row", alignItems: "center", gap: 10, zIndex: 2 }}>
            <Text numberOfLines={1} style={{ flex: 1, color: "#fff", fontSize: 13, fontFamily: fonts.heading.semibold }}>{title || "Layout drawing"}{marked ? " · marked" : ""}</Text>
            <TouchableOpacity onPress={() => setFull(false)} hitSlop={10}><X size={22} color="#fff" /></TouchableOpacity>
          </View>
          {!!uri && <Image source={{ uri }} resizeMode="contain" style={{ width: "100%", height: "80%" }} />}
        </Pressable>
      </Modal>
    </View>
  );
}
