import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import { useAuth } from "@/auth/AuthContext";
import { registerForPushAsync } from "./pushNotifications";

export type PushPayload = Record<string, unknown>;

/**
 * Mount once inside <AuthProvider>. Registers this phone for push whenever a user
 * is signed in, re-registers if Expo rotates the token, and calls `onOpen` with the
 * notification's data when one is tapped (including the tap that launched the app).
 */
export function PushNotificationsGate({
  appKey, onOpen,
}: { appKey: string; onOpen?: (data: PushPayload) => void }) {
  const { currentUser } = useAuth();
  const userId = currentUser?.id;
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  useEffect(() => {
    if (!userId) return;
    void registerForPushAsync(appKey);
    // Android announces a "new" token every time the app asks for one, not only when it changes. So: use the token it
    // hands over (asking again would announce again, forever) and act once per token.
    let last: string | undefined;
    const sub = Notifications.addPushTokenListener((deviceToken) => {
      if (deviceToken.data === last) return;
      last = deviceToken.data;
      void registerForPushAsync(appKey, deviceToken);
    });
    return () => sub.remove();
  }, [userId, appKey]);

  useEffect(() => {
    if (!userId) return;
    const handle = (response: Notifications.NotificationResponse) => {
      const data = (response.notification.request.content.data ?? {}) as PushPayload;
      onOpenRef.current?.(data);
    };
    const sub = Notifications.addNotificationResponseReceivedListener(handle);
    // The tap that started the app from closed. (Not on web: the module has no such call there, and it threw — the web
    // preview crashed to a blank page the moment someone signed in.)
    const launched = Platform.OS === "web" ? null : Notifications.getLastNotificationResponse();
    if (launched) {
      handle(launched);
      Notifications.clearLastNotificationResponse();
    }
    return () => sub.remove();
  }, [userId]);

  return null;
}
