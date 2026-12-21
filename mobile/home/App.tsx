import "./global.css";
import { StatusBar } from "expo-status-bar";
import { View, ActivityIndicator } from "react-native";
import { QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { queryClient } from "@/services/queryClient";
import { AuthProvider } from "@/auth/AuthContext";
import { ToastProvider } from "@/components/Toast";
import RootNavigator from "@/navigation/RootNavigator";
import { UpdateGate } from "@/updater/UpdateGate";
import { OtaUpdateGate } from "@/updater/OtaUpdateGate";
import { PushNotificationsGate } from "@/notifications/PushNotificationsGate";
import { navigationRef, openCustomerScreen } from "@/navigation/navigationRef";
import { showApplication } from "@/customer/CustomerContext";
import { useAppFonts } from "@/theme/fonts";
import { colors } from "@/theme/colors";
import { ThemeProvider, useBrand, useTheme } from "@/theme/ThemeContext";

function openFromNotification(data?: Record<string, unknown>) {
  if (data?.type === "app-update") return;
  if (Number.isInteger(Number(data?.applicationId))) showApplication(Number(data?.applicationId));
  const screen = typeof data?.screen === "string" ? data.screen : "CustomerTabs";
  let tries = 0;
  const go = () => {
    if (navigationRef.isReady()) openCustomerScreen(screen);
    else if (tries++ < 20) setTimeout(go, 250);
  };
  go();
}

function ThemedApp() {
  const { mode } = useTheme();
  const brand = useBrand();
  return (
    <>
      <View style={{ flex: 1, backgroundColor: brand.surface }}>
        <RootNavigator />
      </View>
      <StatusBar style={mode === "dark" ? "light" : "dark"} />
    </>
  );
}

export default function App() {
  const [fontsLoaded] = useAppFonts();

  if (!fontsLoaded) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  return (
    <SafeAreaProvider>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <AuthProvider>
            <ToastProvider>
              <ThemedApp />
              <PushNotificationsGate appKey="maintenance" onOpen={openFromNotification} />
            </ToastProvider>
          </AuthProvider>
        </QueryClientProvider>
        <OtaUpdateGate />
        <UpdateGate appKey="maintenance" />
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
