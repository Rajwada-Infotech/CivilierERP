// Lightweight toast — the mobile stand-in for the web app's `sonner`.
// `toast.success(msg)` / `toast.error(msg)` from anywhere; renders a single
// stacked notice near the top, auto-dismissing after 3.5s.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type PropsWithChildren } from "react";
import { View, Text, Pressable, Animated, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { CheckCircle2, AlertCircle, Info, X } from "lucide-react-native";
import { useBrand } from "@/theme/ThemeContext";
import { fonts } from "@/theme/fonts";

type ToastKind = "success" | "error" | "info" | "warning";
/** A key on the notice, as the web's sonner `action` (e.g. Refunds' "Retry Ledger"). */
type ToastAction = { label: string; onPress: () => void };
interface ToastItem { id: number; kind: ToastKind; message: string; action?: ToastAction }

interface ToastApi {
  success: (m: string) => void;
  error: (m: string) => void;
  info: (m: string, action?: ToastAction) => void;
  warning: (m: string, action?: ToastAction) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

let external: ToastApi | null = null;
// Module-level proxy so non-component code (mutation callbacks) can call it.
export const toast: ToastApi = {
  success: (m) => external?.success(m),
  error: (m) => external?.error(m),
  info: (m, a) => external?.info(m, a),
  warning: (m, a) => external?.warning(m, a),
};

const TONE: Record<ToastKind, { color: string; Icon: typeof CheckCircle2 }> = {
  success: { color: "#30D158", Icon: CheckCircle2 },
  error: { color: "#FF453A", Icon: AlertCircle },
  info: { color: "#0A84FF", Icon: Info },
  warning: { color: "#FF9F0A", Icon: AlertCircle },
};

export function ToastProvider({ children }: PropsWithChildren) {
  const b = useBrand();
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);

  const remove = useCallback((id: number) => {
    setItems((p) => p.filter((t) => t.id !== id));
  }, []);

  const push = useCallback((kind: ToastKind, message: string, action?: ToastAction) => {
    const id = ++seq.current;
    setItems((p) => [...p.slice(-2), { id, kind, message, action }]);
    setTimeout(() => remove(id), action ? 10000 : 3500);
  }, [remove]);

  const api: ToastApi = {
    success: (m) => push("success", m),
    error: (m) => push("error", m),
    info: (m, a) => push("info", m, a),
    warning: (m, a) => push("warning", m, a),
  };
  external = api;

  const hudBg = Platform.OS === "web"
    ? (b.isDark ? "rgba(28,28,30,0.94)" : "rgba(255,255,255,0.95)")
    : (b.isDark ? "#1C1C1E" : "#FFFFFF");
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
                    borderWidth: 1, borderColor: b.isDark ? b.border : "rgba(15,23,42,0.08)",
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
                  {t.action ? (
                    <Pressable onPress={() => { remove(t.id); t.action!.onPress(); }} hitSlop={6}
                      style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10, backgroundColor: `${color}22` }}>
                      <Text style={{ color, fontSize: 12, fontFamily: fonts.body.semibold }}>{t.action.label}</Text>
                    </Pressable>
                  ) : null}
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
