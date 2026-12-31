import { Modal, Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ArrowLeft } from "lucide-react-native";
import { AuthImage } from "@/components/AuthImage";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";

/** Full-screen view of one picture. Tap anywhere, the Back key or the phone's back to close. */
export function ImagePreviewModal({
  visible, url, localUri, title, onClose,
}: {
  visible: boolean;
  url?: string | null;
  localUri?: string | null;
  title?: string;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.94)" }} onPress={onClose}>
        <View style={{ flex: 1, paddingTop: insets.top + 48, paddingBottom: insets.bottom + 16, paddingHorizontal: 8 }}>
          <AuthImage url={url} localUri={localUri} resizeMode="contain" style={{ flex: 1, width: "100%" }} />
          {!!title && (
            <Text numberOfLines={1} style={{ color: colors.mutedForeground, fontSize: 11.5, fontFamily: fonts.body.regular, textAlign: "center", marginTop: 10 }}>
              {title}
            </Text>
          )}
        </View>
        {/* A Back key at the top left, where a phone's back sits (Android's back button and a tap anywhere also close). */}
        <Pressable
          onPress={onClose}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Back"
          style={{ position: "absolute", top: insets.top + 10, left: 12, height: 38, paddingHorizontal: 12, flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderColor: "rgba(255,255,255,0.55)", backgroundColor: "rgba(255,255,255,0.12)" }}
        >
          <ArrowLeft size={16} color="#fff" />
          <Text style={{ color: "#fff", fontSize: 11, letterSpacing: 1.1, textTransform: "uppercase", fontFamily: fonts.heading.semibold }}>Back</Text>
        </Pressable>
      </Pressable>
    </Modal>
  );
}
