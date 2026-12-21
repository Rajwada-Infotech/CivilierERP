import {
  createContext, forwardRef, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type ComponentRef, type ReactNode,
} from "react";
import {
  Dimensions,
  Keyboard,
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
import Animated, { runOnJS, useAnimatedReaction, useAnimatedStyle } from "react-native-reanimated";
import { useKeyboardHandler, useReanimatedFocusedInput, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import { findNodeHandle } from "react-native";

/**
 * Tracks whether an ancestor screen container already shrinks above the soft keyboard so nested
 * form containers never double-pad. Containers inside a `<Modal>` pass `modal` to opt back in
 * because native Modal dialogs render in their own window outside the screen tree.
 */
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

/** Returns a callback that scrolls the nearest focused input into view above an open keyboard. */
export function useKeyboardNudge(): () => void {
  const reg = useContext(ScrollRegistryContext);
  return reg?.requestScrollToFocused ?? noop;
}

/** Returns true while an on-screen keyboard is open on native platforms. */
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
    State?: {
      currentlyFocusedInput?: () => MeasurableNode | null;
    };
  }).State;
  const focused = tiState?.currentlyFocusedInput?.();
  if (!focused || typeof focused.measureInWindow !== "function") return;

  const buffer = Platform.OS === "android" ? 44 : 20;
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

function scrollFocusedWebInput() {
  if (Platform.OS !== "web" || typeof document === "undefined") return;
  const el = document.activeElement as HTMLElement | null;
  if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")) return;
  const run = () => el.scrollIntoView?.({ block: "center", behavior: "smooth" });
  requestAnimationFrame(() => {
    setTimeout(run, 60);
    setTimeout(run, 280);
  });
}

/**
 * Measures how many pixels of the wrapped container are currently obscured by the software keyboard
 * on iOS, Android (both `adjustPan`/Edge-to-Edge and `<Modal>` dialogs, without double-padding
 * when `adjustResize` already shrank the window), and mobile Web (`window.visualViewport`),
 * applying exact `paddingBottom` clearance and keeping focused scrollable inputs visible above it.
 */
function WebKeyboardAvoid({
  children,
  style,
  modal = false,
  extraOffset = 0,
  enabled = true,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Set true inside any `<Modal>` since Modals render in a separate window from the screen. */
  modal?: boolean;
  /** Optional extra breathing room (dp) above the keyboard when open. */
  extraOffset?: number;
  enabled?: boolean;
}) {
  const ancestorHandled = useContext(KeyboardAvoidContext);
  const active = enabled && (modal || !ancestorHandled);

  const viewRef = useRef<ComponentRef<typeof View>>(null);
  const baseWinHRef = useRef(Dimensions.get("window").height);
  const kbRef = useRef<{ screenY: number; height: number } | null>(null);
  const scrollTargetRef = useRef<ScrollTarget | null>(null);
  const [overlap, setOverlap] = useState(0);

  const registerScroll = useCallback((t: ScrollTarget) => {
    scrollTargetRef.current = t;
    return () => {
      if (scrollTargetRef.current === t) scrollTargetRef.current = null;
    };
  }, []);

  const requestScrollToFocused = useCallback(() => {
    if (Platform.OS === "web") {
      scrollFocusedWebInput();
      return;
    }
    const kb = kbRef.current;
    const target = scrollTargetRef.current;
    if (!kb || !target) return;
    requestAnimationFrame(() => {
      setTimeout(() => {
        if (scrollTargetRef.current === target && kbRef.current) {
          measureFocusedAndScroll(target, kbRef.current.screenY);
        }
      }, 80);
    });
  }, []);

  const recalculate = useCallback(() => {
    if (!active) {
      setOverlap(0);
      return;
    }

    if (Platform.OS === "web") {
      if (typeof window === "undefined") return;
      const vv = window.visualViewport;
      const node = viewRef.current as unknown as { getBoundingClientRect?: () => DOMRect } | null;
      if (!vv || !node || typeof node.getBoundingClientRect !== "function") {
        setOverlap(0);
        return;
      }
      const rect = node.getBoundingClientRect();
      const visibleBottom = vv.offsetTop + vv.height;
      const covered = Math.max(0, Math.round(rect.bottom - visibleBottom));
      const keyboardLikelyOpen = vv.height < window.innerHeight - 80 || covered > 80;
      const next = keyboardLikelyOpen && covered > 0 ? covered + extraOffset : 0;
      setOverlap((prev) => (prev === next ? prev : next));
      if (keyboardLikelyOpen) scrollFocusedWebInput();
      return;
    }

    let kb = kbRef.current;
    if (!kb && Keyboard.isVisible?.()) {
      const m = Keyboard.metrics?.();
      if (m && m.height > 0) {
        kb = { screenY: m.screenY, height: m.height };
        kbRef.current = kb;
      }
    }
    if (!kb || kb.height <= 0) {
      baseWinHRef.current = Dimensions.get("window").height;
      setOverlap(0);
      return;
    }

    const node = viewRef.current as unknown as MeasurableNode | null;
    if (!node || typeof node.measureInWindow !== "function") {
      const shrank = Platform.OS === "android" && !modal
        ? Math.max(0, baseWinHRef.current - Dimensions.get("window").height)
        : 0;
      const next = Math.max(0, Math.round(kb.height - shrank) + (kb.height > shrank ? extraOffset : 0));
      setOverlap((prev) => (prev === next ? prev : next));
      return;
    }

    node.measureInWindow((_x, y, _w, h) => {
      if (Platform.OS === "android") {
        const winH = Dimensions.get("window").height;
        const windowShrank = Math.max(0, baseWinHRef.current - winH);
        if (!modal && windowShrank >= kb.height * 0.45) {
          setOverlap((prev) => (prev === 0 ? prev : 0));
          requestScrollToFocused();
          return;
        }
        const measuredOverlap = h > 0 ? Math.max(0, Math.round(y + h - kb.screenY)) : 0;
        // Full-screen or bottom-reaching container on Android (including translucent/edge-to-edge Modals):
        // ensure clearance clears BOTH `kb.height` and `y + h - kb.screenY` (which includes nav-bar overlap).
        if (h > 0 && (h >= baseWinHRef.current - 80 || y + h >= baseWinHRef.current - 90)) {
          const next = Math.max(Math.round(kb.height), measuredOverlap) + extraOffset;
          setOverlap((prev) => (prev === next ? prev : next));
          return;
        }
        if (h > 0) {
          const clamped = measuredOverlap > 0 ? measuredOverlap + extraOffset : 0;
          setOverlap((prev) => (prev === clamped ? prev : clamped));
          return;
        }
        const fallback = Math.round(kb.height + extraOffset);
        setOverlap((prev) => (prev === fallback ? prev : fallback));
        return;
      }

      // iOS: measureInWindow shares exact screen point coordinates with keyboard endCoordinates.screenY
      if (h > 0) {
        const raw = Math.round(y + h - kb.screenY);
        const next = raw > 0 ? raw + extraOffset : 0;
        setOverlap((prev) => (prev === next ? prev : next));
      } else {
        const next = Math.round(kb.height + extraOffset);
        setOverlap((prev) => (prev === next ? prev : next));
      }
    });
  }, [active, extraOffset, modal, requestScrollToFocused]);

  // Trigger scroll AFTER paddingBottom overlap actually commits into layout.
  useEffect(() => {
    if (overlap > 0) {
      requestScrollToFocused();
    }
  }, [overlap, requestScrollToFocused]);

  useEffect(() => {
    if (!active) {
      kbRef.current = null;
      setOverlap(0);
      return;
    }

    if (Platform.OS === "web") {
      if (typeof window === "undefined") return;
      const vv = window.visualViewport;
      const onChange = () => recalculate();
      const onFocusIn = () => {
        scrollFocusedWebInput();
        setTimeout(() => recalculate(), 120);
        setTimeout(() => recalculate(), 300);
      };
      vv?.addEventListener("resize", onChange);
      vv?.addEventListener("scroll", onChange);
      document.addEventListener("focusin", onFocusIn);
      recalculate();
      const t1 = setTimeout(() => recalculate(), 150);
      const t2 = setTimeout(() => recalculate(), 340);
      return () => {
        clearTimeout(t1);
        clearTimeout(t2);
        vv?.removeEventListener("resize", onChange);
        vv?.removeEventListener("scroll", onChange);
        document.removeEventListener("focusin", onFocusIn);
      };
    }

    // Sync immediately in case the keyboard opened before/during a Modal opening (e.g. autoFocus)
    const m = Keyboard.metrics?.();
    if (m && m.height > 0) {
      kbRef.current = { screenY: m.screenY, height: m.height };
      recalculate();
    }
    const syncTimer = setTimeout(() => {
      const cur = Keyboard.metrics?.();
      if (cur && cur.height > 0) {
        kbRef.current = { screenY: cur.screenY, height: cur.height };
        recalculate();
      }
    }, 140);

    const onShow = (e: KeyboardEvent) => {
      const h = e.endCoordinates?.height ?? 0;
      const screenY = e.endCoordinates?.screenY ?? Dimensions.get("window").height - h;
      kbRef.current = { screenY, height: h };
      recalculate();
      requestScrollToFocused();
    };
    const onHide = () => {
      kbRef.current = null;
      baseWinHRef.current = Dimensions.get("window").height;
      setOverlap(0);
    };

    const subs = Platform.OS === "ios"
      ? [
          Keyboard.addListener("keyboardWillChangeFrame", onShow),
          Keyboard.addListener("keyboardWillHide", onHide),
        ]
      : [
          Keyboard.addListener("keyboardDidShow", onShow),
          Keyboard.addListener("keyboardDidHide", onHide),
        ];

    return () => {
      clearTimeout(syncTimer);
      subs.forEach((s) => s.remove());
    };
  }, [active, recalculate, requestScrollToFocused]);

  const onLayout = useCallback((_e: LayoutChangeEvent) => {
    if (!active) return;
    if (kbRef.current || Platform.OS === "web") {
      recalculate();
    } else if (Platform.OS === "android") {
      baseWinHRef.current = Dimensions.get("window").height;
    }
  }, [active, recalculate]);

  const registryValue = useMemo(
    () => ({ register: registerScroll, requestScrollToFocused }),
    [registerScroll, requestScrollToFocused],
  );

  // If keyboard avoidance is handled by an outer screen (not a Modal), pass straight through
  // so nested KeyboardScrollViews register directly with the active ancestor.
  if (!active) {
    return <View style={style}>{children}</View>;
  }

  return (
    <KeyboardAvoidContext.Provider value={true}>
      <ScrollRegistryContext.Provider value={registryValue}>
        <View
          ref={viewRef}
          onLayout={onLayout}
          style={[
            style,
            overlap > 0 ? { paddingBottom: overlap } : undefined,
          ]}
        >
          {children}
        </View>
      </ScrollRegistryContext.Provider>
    </KeyboardAvoidContext.Provider>
  );
}

/**
 * Drop-in `ScrollView` that registers with the nearest `KeyboardAvoid` container and automatically
 * scrolls any newly focused `TextInput` above the keyboard once viewport shrinkage settles.
 */
const WebKeyboardScrollView = forwardRef<ComponentRef<typeof ScrollView>, ScrollViewProps>(
  function WebKeyboardScrollView({ onScroll, onLayout, keyboardShouldPersistTaps = "handled", automaticallyAdjustKeyboardInsets, ...rest }, ref) {
    const innerRef = useRef<ComponentRef<typeof ScrollView>>(null);
    const scrollYRef = useRef(0);
    const reg = useContext(ScrollRegistryContext);

    const setMergedRef = useCallback((node: ComponentRef<typeof ScrollView> | null) => {
      innerRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as { current: ComponentRef<typeof ScrollView> | null }).current = node;
    }, [ref]);

    useEffect(() => {
      if (!reg || rest.horizontal) return;
      return reg.register({
        scrollTo: (opts) => innerRef.current?.scrollTo(opts),
        getScrollY: () => scrollYRef.current,
        getNode: () => innerRef.current as unknown as MeasurableNode | null,
      });
    }, [reg, rest.horizontal]);

    return (
      <ScrollView
        ref={setMergedRef}
        keyboardShouldPersistTaps={keyboardShouldPersistTaps}
        automaticallyAdjustKeyboardInsets={automaticallyAdjustKeyboardInsets ?? Platform.OS === "ios"}
        scrollEventThrottle={16}
        onLayout={(e) => {
          onLayout?.(e);
          if (reg && !rest.horizontal) reg.requestScrollToFocused();
        }}
        onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => {
          scrollYRef.current = e.nativeEvent.contentOffset.y;
          onScroll?.(e);
        }}
        {...rest}
      />
    );
  },
);

// ── Phones: react-native-keyboard-controller ─────────────────────────────────────────────────────────────────
// The app is edge-to-edge, so Android no longer shrinks the window for the keyboard. The library reads the
// keyboard's real position from the phone (also inside a <Modal>), so a container pads exactly what the keyboard
// covers and a scroll view brings the field being typed in above it. The web keeps the visualViewport handling above.
type KeyboardAvoidProps = {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Set true inside any `<Modal>`: it is its own window, so it pads even inside a padded page. */
  modal?: boolean;
  /** Extra room (dp) between the keyboard and the container's bottom. */
  extraOffset?: number;
  enabled?: boolean;
};

/**
 * What a native app gets from the system: the window shrinks by exactly the keyboard's height (Android
 * "adjustResize"), frame by frame with the keyboard, and the scroll views inside bring the focused field into view.
 * Used once at the app's root (App.tsx) and once at the root of each pop-up, which is its own window.
 */
function KeyboardShrink({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { height } = useReanimatedKeyboardAnimation();
  // `height` runs from 0 down to minus the keyboard's height as it opens.
  const shrink = useAnimatedStyle(() => ({ paddingBottom: Math.max(0, -height.value) }), [height]);
  return <Animated.View style={[{ flex: 1 }, style, shrink]}>{children}</Animated.View>;
}

/** The whole app, shrunk above the keyboard (App.tsx). The web keeps the browser's own behaviour. */
export function KeyboardRoot({ children }: { children: ReactNode }) {
  if (Platform.OS === "web") return <>{children}</>;
  return <KeyboardShrink>{children}</KeyboardShrink>;
}

function NativeKeyboardAvoid({ children, style, modal = false, enabled = true }: KeyboardAvoidProps) {
  // A page already sits in the shrunk app (KeyboardRoot): it only lays out. A pop-up is its own window, so it shrinks.
  if (!modal || !enabled) return <View style={style}>{children}</View>;
  return <KeyboardShrink style={style}>{children}</KeyboardShrink>;
}

/** Pads a page or pop-up by what the keyboard covers (one per page: nested ones pass through; a Modal's pads again). */
export function KeyboardAvoid(props: KeyboardAvoidProps) {
  return Platform.OS === "web" ? <WebKeyboardAvoid {...props} /> : <NativeKeyboardAvoid {...props} />;
}

/**
 * A phone's scroll view, as native apps have it: the app has already shrunk above the keyboard (KeyboardShrink), so
 * this only brings the field being typed in just into view: when the keyboard finishes opening, and when focus moves
 * to another field while it is open. No blank space is added under the content. Horizontal ones stay plain.
 */
const NativeKeyboardScrollView = forwardRef<ComponentRef<typeof ScrollView>, ScrollViewProps>(
  function NativeKeyboardScrollView({ onScroll, onLayout, ...rest }, ref) {
    const innerRef = useRef<ComponentRef<typeof ScrollView>>(null);
    const scrollY = useRef(0);
    const open = useRef(false);
    const setRefs = useCallback((node: ComponentRef<typeof ScrollView> | null) => {
      innerRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) (ref as { current: ComponentRef<typeof ScrollView> | null }).current = node;
    }, [ref]);

    /** Scroll just enough that the focused field sits inside this scroll view, with a little room around it. */
    const reveal = useCallback((parentTag: number) => {
      const sv = innerRef.current;
      if (!sv || !open.current) return;
      const tag = findNodeHandle(sv);
      if (tag == null || parentTag !== tag) return;
      const focused = (TextInput as unknown as { State?: { currentlyFocusedInput?: () => MeasurableNode | null } }).State?.currentlyFocusedInput?.();
      const svNode = sv as unknown as MeasurableNode;
      if (!focused?.measureInWindow || !svNode.measureInWindow) return;
      svNode.measureInWindow((_sx, sy, _sw, sh) => {
        focused.measureInWindow?.((_fx, fy, _fw, fh) => {
          if (sh <= 0 || fh <= 0) return;
          const room = 16, top = sy + room, bottom = sy + sh - room;
          const delta = fy + fh > bottom ? Math.min(fy - top, fy + fh - bottom) : fy < top ? fy - top : 0;
          if (delta !== 0) sv.scrollTo({ y: Math.max(0, scrollY.current + delta), animated: true });
        });
      });
    }, []);

    const { input } = useReanimatedFocusedInput();
    const revealFocused = useCallback(() => { const t = input.value?.parentScrollViewTarget; if (t != null) reveal(t); }, [input, reveal]);
    useKeyboardHandler({
      onStart: (e) => { "worklet"; if (e.height <= 0) runOnJS(setClosed)(); },
      onEnd: (e) => { "worklet"; if (e.height > 0) runOnJS(openAndReveal)(); },
    }, []);
    function setClosed() { open.current = false; }
    function openAndReveal() { open.current = true; revealFocused(); }
    // Focus moved to another field while the keyboard stays open.
    useAnimatedReaction(() => input.value?.target ?? -1, (cur, prev) => {
      if (cur !== -1 && cur !== prev) runOnJS(revealFocused)();
    }, [revealFocused]);

    return (
      <ScrollView
        ref={setRefs}
        scrollEventThrottle={16}
        onScroll={(e: NativeSyntheticEvent<NativeScrollEvent>) => { scrollY.current = e.nativeEvent.contentOffset.y; onScroll?.(e); }}
        // The app shrinking under it changes its size: keep the field in view once the new size settles.
        onLayout={(e) => { onLayout?.(e); if (open.current) requestAnimationFrame(revealFocused); }}
        {...rest}
      />
    );
  },
);

/** A ScrollView that keeps the field being typed in above the keyboard. Horizontal ones stay plain. */
export const KeyboardScrollView = forwardRef<ComponentRef<typeof ScrollView>, ScrollViewProps>(
  function KeyboardScrollView({ keyboardShouldPersistTaps = "handled", ...rest }, ref) {
    if (Platform.OS === "web") return <WebKeyboardScrollView ref={ref} keyboardShouldPersistTaps={keyboardShouldPersistTaps} {...rest} />;
    if (rest.horizontal) return <ScrollView ref={ref} keyboardShouldPersistTaps={keyboardShouldPersistTaps} {...rest} />;
    return <NativeKeyboardScrollView ref={ref} keyboardShouldPersistTaps={keyboardShouldPersistTaps} {...rest} />;
  },
);
