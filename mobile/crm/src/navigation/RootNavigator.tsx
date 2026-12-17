import { DefaultTheme, NavigationContainer, type InitialState, type NavigationState } from "@react-navigation/native";
import { View, ActivityIndicator } from "react-native";
import { useAuth } from "@/auth/AuthContext";
import AuthStack from "./AuthStack";
import MainStack from "./MainStack";
import { navigationRef } from "./navigationRef";
import { colors } from "@/theme/colors";

export default function RootNavigator({
  initialState,
  onStateChange,
}: {
  initialState?: InitialState;
  onStateChange?: (state: NavigationState | undefined) => void;
}) {
  const { currentUser, isLoading } = useAuth();

  if (isLoading) {
    return (
      <View className="flex-1 items-center justify-center" style={{ backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  return (
    // The page colour behind the glass header (the navigator's own is light grey).
    <NavigationContainer theme={{ ...DefaultTheme, colors: { ...DefaultTheme.colors, background: colors.background } }} ref={navigationRef} initialState={initialState} onStateChange={onStateChange}>
      {currentUser ? <MainStack /> : <AuthStack />}
    </NavigationContainer>
  );
}
