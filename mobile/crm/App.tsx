import "./global.css";
import { useRef } from "react";
import { StatusBar } from "expo-status-bar";
import { View, ActivityIndicator, Platform } from "react-native";
import type { InitialState } from "@react-navigation/native";
import { QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { KeyboardProvider, KeyboardToolbar } from "react-native-keyboard-controller";
import { queryClient } from "@/services/queryClient";
import { AuthProvider } from "@/auth/AuthContext";
import { ToastProvider } from "@/components/Toast";
import { PaperSourceHost } from "@/screens/crm/CrmForms";
import RootNavigator from "@/navigation/RootNavigator";
import { OtaUpdateGate } from "@/updater/OtaUpdateGate";
import { UpdateGate } from "@/updater/UpdateGate";
import { PushNotificationsGate } from "@/notifications/PushNotificationsGate";
import { openNotification } from "@/navigation/navigationRef";
import { APP_KEY } from "@/services/appSession";
import { useAppFonts } from "@/theme/fonts";
import { colors } from "@/theme/colors";
import { ThemeProvider, useTheme } from "@/theme/ThemeContext";

// A tapped notification opens what it is about — an approval opens the Approval Inbox, a booking or ticket its own
// screen, anything else the Notifications screen (navigationRef.ts openNotification). The app may have been closed,
// so it waits briefly for the navigator to mount.
function openFromNotification(data?: Record<string, unknown>) {
  // "Update available": opening the app is enough — UpdateGate checks for the new build as the app comes forward.
  if (data?.type === "app-update") return;
  openNotification(data);
}

/** The signed-in app, redrawn when the theme changes (light / dark) while keeping the active navigation stack. */
function ThemedApp() {
  const { themeKey, mode } = useTheme();
  const navStateRef = useRef<InitialState | undefined>(undefined);
  return (
    <>
      <View key={themeKey} style={{ flex: 1, backgroundColor: colors.background }}>
        <RootNavigator
          initialState={navStateRef.current}
          onStateChange={(state) => {
            if (state) navStateRef.current = state as InitialState;
          }}
        />
      </View>
      <StatusBar style={mode === "dark" ? "light" : "dark"} />
    </>
  );
}

export default function App() {
  const [fontsLoaded] = useAppFonts();

  if (!fontsLoaded) {
    return (
      <View className="flex-1 items-center justify-center" style={{ backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  return (
    <SafeAreaProvider>
      {/* The keyboard's real position, frame by frame, for every page and pop-up (KeyboardAvoid.tsx). The app is
          edge-to-edge, so the library must not pad for the status or navigation bar itself. */}
      <KeyboardProvider statusBarTranslucent navigationBarTranslucent>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <ToastProvider>
              <ThemedApp />
              {/* Previous / next / done above the keyboard, between a form's fields. */}
              {Platform.OS !== "web" ? <KeyboardToolbar /> : null}
              <PushNotificationsGate appKey={APP_KEY} onOpen={openFromNotification} />
              {/* The paper picker: device, photo, or scan to PDF (CrmForms.tsx pickAssets). */}
              <PaperSourceHost />
            </ToastProvider>
          </AuthProvider>
        </QueryClientProvider>
        <OtaUpdateGate />
        <UpdateGate appKey={APP_KEY} />
      </ThemeProvider>
      </KeyboardProvider>
    </SafeAreaProvider>
  );
}
