// The layout drawings of one activity's room (web Setup › Layout Drawings): every drawing covering the room, closest
// first — room, unit, floor, block, project. The preview is the activity's own marked-up copy if someone has drawn on
// it, else the closest drawing; tapping another drawing in the list shows that one. Drawing the markup itself stays on
// the web (its Konva editor). Same data as the web Work Allocation's preview. A PDF comes from the server as a picture.
import { useRef, useState } from "react";
import { Animated, Image, Modal, Pressable, Text, TouchableOpacity, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import { useQuery } from "@tanstack/react-query";
import { FileText, X } from "lucide-react-native";
import { sheet as S } from "@/theme/colors";
import { fonts } from "@/theme/fonts";
import { getBlueprintAnnotation, getLayoutFile, getRoomLayouts, type LayoutLevel } from "@/api/cwdApi";

const LEVEL_LABEL: Record<LayoutLevel, string> = { project: "Project", block: "Block", floor: "Floor", unit: "Unit", room: "Room" };

const MAX_ZOOM = 8;

/** A picture that fills its space: pinch to zoom, drag to move, double-tap to zoom in or back to the whole drawing. */
function ZoomableImage({ uri }: { uri: string }) {
  const box = useRef({ w: 0, h: 0 });
  const at = useRef({ scale: 1, x: 0, y: 0 });
  const from = useRef({ scale: 1, x: 0, y: 0, fx: 0, fy: 0 });
  const scale = useRef(new Animated.Value(1)).current;
  const x = useRef(new Animated.Value(0)).current;
  const y = useRef(new Animated.Value(0)).current;

  // Keeps the drawing over the screen: it can't be dragged further than its own zoomed edge.
  const place = (s: number, tx: number, ty: number) => {
    const z = Math.min(MAX_ZOOM, Math.max(1, s));
    const mx = (box.current.w * (z - 1)) / 2, my = (box.current.h * (z - 1)) / 2;
    at.current = { scale: z, x: Math.min(mx, Math.max(-mx, tx)), y: Math.min(my, Math.max(-my, ty)) };
    scale.setValue(at.current.scale);
    x.setValue(at.current.x);
    y.setValue(at.current.y);
  };
  // Zooms to `s` keeping the point under the fingers (measured from the centre) where it is.
  const zoomAt = (s: number, start: { scale: number; x: number; y: number }, fx: number, fy: number) => {
    const z = Math.min(MAX_ZOOM, Math.max(1, s));
    const k = z / start.scale;
    place(z, fx - (fx - start.x) * k, fy - (fy - start.y) * k);
  };

  const pinch = Gesture.Pinch().runOnJS(true)
    .onStart((e) => { from.current = { ...at.current, fx: e.focalX - box.current.w / 2, fy: e.focalY - box.current.h / 2 }; })
    .onUpdate((e) => zoomAt(from.current.scale * e.scale, from.current, from.current.fx, from.current.fy));
  const drag = Gesture.Pan().runOnJS(true).maxPointers(1)
    .onStart(() => { from.current = { ...at.current, fx: 0, fy: 0 }; })
    .onUpdate((e) => place(at.current.scale, from.current.x + e.translationX, from.current.y + e.translationY));
  const doubleTap = Gesture.Tap().runOnJS(true).numberOfTaps(2)
    .onEnd((e) => (at.current.scale > 1 ? place(1, 0, 0) : zoomAt(3, at.current, e.x - box.current.w / 2, e.y - box.current.h / 2)));

  return (
    <GestureDetector gesture={Gesture.Race(doubleTap, pinch, drag)}>
      <View collapsable={false} onLayout={(e) => { box.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height }; }} style={{ flex: 1, overflow: "hidden" }}>
        <Animated.Image source={{ uri }} resizeMode="contain" resizeMethod="scale" style={{ width: "100%", height: "100%", transform: [{ translateX: x }, { translateY: y }, { scale }] }} />
      </View>
    </GestureDetector>
  );
}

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

  // The markup is on a drawing that has since been replaced or removed: say so, so nobody works from the old sheet.
  const onEarlier = marked && ann.data?.layoutDrawingId != null && !list.some((d) => d.id === ann.data!.layoutDrawingId);
  const uri = marked
    ? `data:image/png;base64,${ann.data!.thumbnailBase64}`
    : file.data?.mimeType.startsWith("image/") ? `data:${file.data.mimeType};base64,${file.data.dataBase64}` : null;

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
              {file.isLoading ? "Loading the drawing…" : (file.error as Error | null)?.message ?? "Couldn't load the drawing"}
            </Text>
          </View>
        )}
        {marked && (
          <View style={{ position: "absolute", top: 8, right: 8, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 0, backgroundColor: S.blue }}>
            <Text style={{ fontSize: 10, color: "#fff", fontFamily: fonts.heading.bold }}>{onEarlier ? "Marked · earlier drawing" : "Marked"}</Text>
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
        <GestureHandlerRootView style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.92)" }}>
          <View style={{ paddingTop: 48, paddingBottom: 14, paddingHorizontal: 16, flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Text numberOfLines={1} style={{ flex: 1, color: "#fff", fontSize: 13, fontFamily: fonts.heading.semibold }}>{title || "Layout drawing"}{marked ? " · marked" : ""}</Text>
            <TouchableOpacity onPress={() => setFull(false)} hitSlop={10}><X size={22} color="#fff" /></TouchableOpacity>
          </View>
          <View style={{ flex: 1, backgroundColor: "#fff" }}>{!!uri && <ZoomableImage uri={uri} />}</View>
        </GestureHandlerRootView>
      </Modal>
    </View>
  );
}
