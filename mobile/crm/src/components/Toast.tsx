// Lightweight toast — the mobile stand-in for the web app's `sonner`.
// `toast.success(msg)` / `toast.error(msg)` from anywhere; renders a single
// stacked notice near the top, auto-dismissing after 3.5s.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren } from "react";
import { View, Text, Pressable, Animated, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CheckCircle2, AlertCircle, Info, X } from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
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

const TONE: Record<ToastKind, { color: string; Icon: typeof CheckCircle2 }> = {
  success: { color: "#10B981", Icon: CheckCircle2 },
  error: { color: "#EF4444", Icon: AlertCircle },
  info: { color: "#38BDF8", Icon: Info },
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

  const hudBg = Platform.OS === "web"
    ? (b.isDark ? "rgba(12,18,36,0.92)" : "rgba(255,255,255,0.95)")
    : (b.isDark ? "#0D142C" : "#FFFFFF");
  const webBlur = Platform.OS === "web"
    ? ({ backdropFilter: "blur(22px) saturate(170%)", WebkitBackdropFilter: "blur(22px) saturate(170%)" } as Record<string, string>)
    : undefined;

  return (
    <ToastContext.Provider value={api}>
      {children}
      <SafeAreaView
        edges={["top"]}
        pointerEvents="box-none"
        style={{ position: "absolute", left: 0, right: 0, top: 0, alignItems: "center" }}
      >
        <View pointerEvents="box-none" style={{ width: "100%", maxWidth: 460, paddingHorizontal: 14, paddingTop: 8, gap: 8 }}>
          {items.map((t) => {
            const { color, Icon } = TONE[t.kind];
            return (
              <Row key={t.id}>
                <View
                  style={[{
                    flexDirection: "row", alignItems: "center", gap: 10,
                    backgroundColor: hudBg, borderRadius: 20,
                    borderWidth: 1, borderColor: b.isDark ? "rgba(255,255,255,0.14)" : "rgba(15,23,42,0.08)",
                    paddingVertical: 10, paddingHorizontal: 12,
                    shadowColor: "#000", shadowOpacity: b.isDark ? 0.5 : 0.14, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 12,
                  }, webBlur as never]}
                >
                  <View style={{ width: 28, height: 28, borderRadius: 10, backgroundColor: `${color}22`, alignItems: "center", justifyContent: "center" }}>
                    <Icon size={15} color={color} />
                  </View>
                  <Text style={{ flex: 1, color: b.textPrimary, fontSize: 13, fontFamily: fonts.body.medium, lineHeight: 18 }}>
                    {t.message}
                  </Text>
                  <Pressable onPress={() => remove(t.id)} hitSlop={8}
                    style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: b.surfaceGlass }}>
                    <X size={12} color={b.textSecondary} />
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
