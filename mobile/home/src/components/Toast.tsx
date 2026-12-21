// Lightweight Liquid Glass toast — floating frosted pill notice rendered near top, auto-dismissing after 3.5s.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren } from "react";
import { View, Text, Pressable, Animated, Platform } from "react-native";
import { BlurView } from "expo-blur";
import { LinearGradient } from "expo-linear-gradient";
import { SafeAreaView } from "react-native-safe-area-context";
import { CheckCircle2, AlertCircle, X } from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { material } from "@/theme/colors";
import { fonts } from "@/theme/fonts";

type ToastKind = "success" | "error" | "info";
interface ToastItem { id: number; kind: ToastKind; message: string }

interface ToastApi {
  success: (m: string) => void;
  error: (m: string) => void;
  info: (m: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

let external: ToastApi | null = null;
// Module-level proxy so non-component code (mutation callbacks) can call it.
export const toast: ToastApi = {
  success: (m) => external?.success(m),
  error: (m) => external?.error(m),
  info: (m) => external?.info(m),
};

export function ToastProvider({ children }: PropsWithChildren) {
  const b = useBrand();
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);

  const remove = useCallback((id: number) => {
    setItems((p) => p.filter((t) => t.id !== id));
  }, []);

  const push = useCallback((kind: ToastKind, message: string) => {
    const id = ++seq.current;
    setItems((p) => [...p.slice(-2), { id, kind, message }]);
    setTimeout(() => remove(id), 3500);
  }, [remove]);

  const api: ToastApi = {
    success: (m) => push("success", m),
    error: (m) => push("error", m),
    info: (m) => push("info", m),
  };
  external = api;

  const toneOf = (kind: ToastKind) =>
    kind === "success"
      ? { color: b.success, Icon: CheckCircle2 }
      : kind === "error"
        ? { color: b.danger, Icon: AlertCircle }
        : { color: b.accent, Icon: AlertCircle };

  return (
    <ToastContext.Provider value={api}>
      {children}
      <SafeAreaView
        edges={["top"]}
        pointerEvents="box-none"
        style={{ position: "absolute", left: 0, right: 0, top: 0, alignItems: "center", zIndex: 200 }}
      >
        <View style={{ width: "100%", maxWidth: 460, paddingHorizontal: 14, paddingTop: 6, gap: 8 }}>
          {items.map((t) => {
            const { color, Icon } = toneOf(t.kind);
            return (
              <Row key={t.id}>
                <View
                  style={[
                    {
                      flexDirection: "row", alignItems: "center", gap: 10,
                      backgroundColor: b.glass
                        ? b.isDark ? "rgba(18, 22, 34, 0.78)" : "rgba(255, 255, 255, 0.86)"
                        : b.surfaceCard,
                      borderRadius: 18,
                      overflow: "hidden",
                      borderWidth: 1,
                      borderColor: `${color}55`,
                      paddingVertical: 11, paddingHorizontal: 14,
                      shadowColor: "#000", shadowOpacity: b.isDark ? 0.42 : 0.14, shadowRadius: 16, shadowOffset: { width: 0, height: 8 }, elevation: 10,
                    },
                    b.glass ? material.panel : null,
                  ]}
                >
                  {b.glass && Platform.OS === "ios" ? (
                    <BlurView intensity={60} tint={b.isDark ? "dark" : "light"} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
                  ) : null}
                  {b.glass && Platform.OS !== "web" ? (
                    <LinearGradient
                      pointerEvents="none"
                      colors={
                        b.isDark
                          ? ["rgba(255,255,255,0.16)", "rgba(255,255,255,0.02)", "rgba(255,255,255,0.06)"]
                          : ["rgba(255,255,255,0.82)", "rgba(255,255,255,0.28)", "rgba(255,255,255,0.52)"]
                      }
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 1 }}
                      style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }}
                    />
                  ) : null}
                  <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: `${color}20`, alignItems: "center", justifyContent: "center" }}>
                    <Icon size={15} color={color} />
                  </View>
                  <Text style={{ flex: 1, color: b.textPrimary, fontSize: 13, fontFamily: fonts.body.medium, lineHeight: 18 }}>
                    {t.message}
                  </Text>
                  <Pressable onPress={() => remove(t.id)} hitSlop={8}>
                    <X size={14} color={b.textSecondary} />
                  </Pressable>
                </View>
              </Row>
            );
          })}
        </View>
      </SafeAreaView>
    </ToastContext.Provider>
  );
}

function Row({ children }: PropsWithChildren) {
  const anim = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(anim, { toValue: 1, duration: 180, useNativeDriver: true }).start();
  }, [anim]);
  return (
    <Animated.View
      style={{
        opacity: anim,
        transform: [{ translateY: anim.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }],
      }}
    >
      {children}
    </Animated.View>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
