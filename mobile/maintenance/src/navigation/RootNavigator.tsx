import { DarkTheme, DefaultTheme, NavigationContainer, type InitialState, type NavigationState } from "@react-navigation/native";
import { View, ActivityIndicator } from "react-native";
import { useAuth } from "@/auth/AuthContext";
import AuthStack from "./AuthStack";
import CustomerStack from "./CustomerStack";
import { navigationRef } from "./navigationRef";
import { useBrand } from "@/theme/ThemeContext";

export default function RootNavigator({
  initialState,
  onStateChange,
}: {
  initialState?: InitialState;
  onStateChange?: (state: NavigationState | undefined) => void;
}) {
  const { currentUser, isLoading } = useAuth();
  const brand = useBrand();

  if (isLoading) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: brand.surface }}>
        <ActivityIndicator color={brand.accent} />
      </View>
    );
  }

  const navTheme = {
    ...(brand.isDark ? DarkTheme : DefaultTheme),
    dark: brand.isDark,
    colors: {
      ...(brand.isDark ? DarkTheme.colors : DefaultTheme.colors),
      primary: brand.accent,
      background: brand.surface,
      card: brand.chrome,
      text: brand.textPrimary,
      border: brand.border,
      notification: brand.danger,
    },
  };

  return (
    <NavigationContainer ref={navigationRef} theme={navTheme} initialState={initialState} onStateChange={onStateChange}>
      {currentUser ? <CustomerStack /> : <AuthStack />}
    </NavigationContainer>
  );
}
