// Universal soft-keyboard avoidance for every scrollable page and modal sheet in Civilier Home.
// Uses pure React Native Keyboard API + window measurement without double-shrinking Android resized windows.
import {
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  Dimensions,
  Keyboard,
  KeyboardAvoidingView as RNKeyboardAvoidingView,
  Platform,
  ScrollView,
  TextInput,
  View,
  type KeyboardEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewProps,
  type StyleProp,
  type ViewStyle,
} from "react-native";

const KeyboardAvoidContext = createContext(false);

type MeasurableNode = {
  measureInWindow?: (cb: (x: number, y: number, w: number, h: number) => void) => void;
};

type ScrollTarget = {
  scrollTo: (opts: { y: number; animated?: boolean }) => void;
  getScrollY: () => number;
  getNode: () => MeasurableNode | null;
};

const ScrollRegistryContext = createContext<{
  register: (t: ScrollTarget) => () => void;
  requestScrollToFocused: () => void;
} | null>(null);

const noop = () => undefined;

export function useKeyboardNudge(): () => void {
  const reg = useContext(ScrollRegistryContext);
  return reg?.requestScrollToFocused ?? noop;
}

export function useKeyboardVisible(): boolean {
  const [visible, setVisible] = useState(() => Platform.OS !== "web" && !!Keyboard.isVisible?.());

  useEffect(() => {
    if (Platform.OS === "web") return;
    setVisible(!!Keyboard.isVisible?.());
    const showEv = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEv = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const s1 = Keyboard.addListener(showEv, () => setVisible(true));
    const s2 = Keyboard.addListener(hideEv, () => setVisible(false));
    return () => {
      s1.remove();
      s2.remove();
    };
  }, []);

  return visible;
}

function measureFocusedAndScroll(target: ScrollTarget, kbTop: number) {
  if (Platform.OS === "web") return;
  const tiState = (TextInput as unknown as {
    State?: { currentlyFocusedInput?: () => MeasurableNode | null };
  }).State;
  const focused = tiState?.currentlyFocusedInput?.();
  if (!focused || typeof focused.measureInWindow !== "function") return;

  const buffer = Platform.OS === "android" ? 28 : 20;
  const scrollWithBounds = (scrollBottom: number | null) => {
    focused.measureInWindow?.((_x, fy, _w, fh) => {
      if (fh <= 0) return;
      const limitFromKb = kbTop - buffer;
      const safeBottom = scrollBottom != null ? Math.min(limitFromKb, scrollBottom - 12) : limitFromKb;
      const bottom = fy + fh;
      if (bottom > safeBottom) {
        const delta = Math.round(bottom - safeBottom);
        target.scrollTo({ y: Math.max(0, target.getScrollY() + delta), animated: true });
      }
    });
  };

  const svNode = target.getNode();
  if (svNode && typeof svNode.measureInWindow === "function") {
    svNode.measureInWindow((_sx, sy, _sw, sh) => {
      scrollWithBounds(sh > 0 ? sy + sh : null);
    });
  } else {
    scrollWithBounds(null);
  }
}

export function KeyboardAvoid({
  children,
  style,
  offset = 0,
  modal = false,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  offset?: number;
  modal?: boolean;
}) {
  const alreadyProtected = useContext(KeyboardAvoidContext);
  const targetsRef = useRef<Set<ScrollTarget>>(new Set());
  const kbTopRef = useRef<number | null>(null);
  const kbTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const nudgeAll = useCallback((explicitKbTop?: number) => {
    const winH = Dimensions.get("window").height;
    const kbTop = explicitKbTop ?? kbTopRef.current ?? winH * 0.56;
    if (kbTimerRef.current) clearTimeout(kbTimerRef.current);
    kbTimerRef.current = setTimeout(() => {
      targetsRef.current.forEach((t) => measureFocusedAndScroll(t, kbTop));
    }, 90);
  }, []);

  useEffect(() => {
    if (Platform.OS === "web" || (alreadyProtected && !modal)) return;
    const showEv = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEv = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const onShow = Keyboard.addListener(showEv, (e: KeyboardEvent) => {
      const winH = Dimensions.get("window").height;
      const top =
        e.endCoordinates?.screenY && e.endCoordinates.screenY > 0
          ? e.endCoordinates.screenY
          : winH - (e.endCoordinates?.height || winH * 0.4);
      kbTopRef.current = top;
      nudgeAll(top);
    });
    const onHide = Keyboard.addListener(hideEv, () => {
      kbTopRef.current = null;
      if (kbTimerRef.current) clearTimeout(kbTimerRef.current);
    });
    return () => {
      onShow.remove();
      onHide.remove();
      if (kbTimerRef.current) clearTimeout(kbTimerRef.current);
    };
  }, [alreadyProtected, modal, nudgeAll]);

  const registry = useMemo(
    () => ({
      register: (t: ScrollTarget) => {
        targetsRef.current.add(t);
        return () => {
          targetsRef.current.delete(t);
        };
      },
      requestScrollToFocused: () => nudgeAll(),
    }),
    [nudgeAll],
  );

  if (Platform.OS === "web" || (alreadyProtected && !modal)) {
    return <View style={[{ flex: 1 }, style]}>{children}</View>;
  }

  // On Android, non-modal screens rely on app.json's softwareKeyboardLayoutMode="resize";
  // using behavior="height" on top of system resize would double-shrink the viewport.
  const behavior = Platform.OS === "ios" ? "padding" : modal ? "height" : undefined;

  return (
    <KeyboardAvoidContext.Provider value>
      <ScrollRegistryContext.Provider value={registry}>
        <RNKeyboardAvoidingView style={[{ flex: 1 }, style]} behavior={behavior} keyboardVerticalOffset={offset}>
          {children}
        </RNKeyboardAvoidingView>
      </ScrollRegistryContext.Provider>
    </KeyboardAvoidContext.Provider>
  );
}

export const KeyboardScrollView = forwardRef<
  ComponentRef<typeof ScrollView>,
  ScrollViewProps & { extraBottom?: number; autoAvoid?: boolean }
>(function KeyboardScrollView(
  {
    children,
    style,
    contentContainerStyle,
    keyboardShouldPersistTaps = "handled",
    keyboardDismissMode = Platform.OS === "ios" ? "interactive" : "on-drag",
    extraBottom = 28,
    autoAvoid = true,
    onScroll,
    onLayout,
    scrollEventThrottle,
    ...rest
  },
  forwardedRef,
) {
  const innerRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollYRef = useRef(0);
  const registry = useContext(ScrollRegistryContext);
  const kbVisible = useKeyboardVisible();

  const setRef = useCallback(
    (node: ComponentRef<typeof ScrollView> | null) => {
      innerRef.current = node;
      if (typeof forwardedRef === "function") forwardedRef(node);
      else if (forwardedRef) (forwardedRef as { current: ComponentRef<typeof ScrollView> | null }).current = node;
    },
    [forwardedRef],
  );

  useEffect(() => {
    if (!registry) return;
    return registry.register({
      scrollTo: ({ y, animated = true }) => innerRef.current?.scrollTo({ y, animated }),
      getScrollY: () => scrollYRef.current,
      getNode: () => innerRef.current as unknown as MeasurableNode | null,
    });
  }, [registry]);

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      scrollYRef.current = e.nativeEvent.contentOffset.y;
      onScroll?.(e);
    },
    [onScroll],
  );

  const handleLayout = useCallback(
    (e: LayoutChangeEvent) => {
      onLayout?.(e);
    },
    [onLayout],
  );

  const scrollBody = (
    <ScrollView
      ref={setRef}
      style={style}
      contentContainerStyle={[contentContainerStyle, kbVisible && Platform.OS !== "web" ? { paddingBottom: extraBottom } : null]}
      keyboardShouldPersistTaps={keyboardShouldPersistTaps}
      keyboardDismissMode={keyboardDismissMode}
      automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
      scrollEventThrottle={scrollEventThrottle ?? 16}
      onScroll={handleScroll}
      onLayout={handleLayout}
      {...rest}
    >
      {children}
    </ScrollView>
  );

  if (autoAvoid) {
    return <KeyboardAvoid>{scrollBody}</KeyboardAvoid>;
  }
  return scrollBody;
});
