import "./global.css";
import { StatusBar } from "expo-status-bar";
import { View, ActivityIndicator } from "react-native";
import { QueryClientProvider } from "@tanstack/react-query";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { queryClient } from "@/services/queryClient";
import { AuthProvider } from "@/auth/AuthContext";
import RootNavigator from "@/navigation/RootNavigator";
import { UpdateGate } from "@/updater/UpdateGate";
import { PushNotificationsGate } from "@/notifications/PushNotificationsGate";
import { navigationRef } from "@/navigation/navigationRef";
import { useAppFonts } from "@/theme/fonts";

// A tapped notification opens the app's Notifications screen (the app may have been
// closed, so wait briefly for the navigator to mount).
function openFromNotification(data?: Record<string, unknown>) {
  // "Update available": opening the app is enough — UpdateGate checks for the new build as the app comes forward.
  if (data?.type === "app-update") return;
  // A recurring-task update reminder opens that update to post it.
  const entryId = data?.refType === "followup_entry" ? Number(data.refId) : NaN;
  let tries = 0;
  const go = () => {
    if (!navigationRef.isReady()) {
      if (tries++ < 20) setTimeout(go, 250);
      return;
    }
    if (Number.isInteger(entryId) && entryId > 0) navigationRef.navigate("PostUpdate", { entryId });
    else navigationRef.navigate("Notifications" as never);
  };
  go();
}

export default function App() {
  const [fontsLoaded] = useAppFonts();

  if (!fontsLoaded) {
    return (
      <View className="flex-1 items-center justify-center" style={{ backgroundColor: "#0d0a1a" }}>
        <ActivityIndicator color="#0d9488" />
      </View>
    );
  }

  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <RootNavigator />
          <PushNotificationsGate appKey="follow-up" onOpen={openFromNotification} />
        </AuthProvider>
      </QueryClientProvider>
      <UpdateGate appKey="follow-up" />
      <StatusBar style="light" />
    </SafeAreaProvider>
  );
}
