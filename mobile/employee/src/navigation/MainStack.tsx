// Five tabs (Home, Attendance, Leave, Salary & payslips, Profile) plus pages opened from them.
import { createBottomTabNavigator, type BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { sheet as S } from "@/theme/colors";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { CalendarCheck, Home, Plane, User, Wallet } from "lucide-react-native";
import HomeScreen from "@/screens/home/HomeScreen";
import { useNotices } from "@/screens/home/NoticesPanel";
import { FloatingBellSpace } from "@/components/Screen";
import { useNavigation } from "@react-navigation/native";
import { Bell } from "lucide-react-native";
import AttendanceScreen from "@/screens/attendance/AttendanceScreen";
import LeaveScreen from "@/screens/leave/LeaveScreen";
import PayScreen from "@/screens/pay/PayScreen";
import PayslipScreen from "@/screens/pay/PayslipScreen";
import ProfileScreen from "@/screens/profile/ProfileScreen";
import RequestsScreen from "@/screens/profile/RequestsScreen";
import TeamScreen from "@/screens/profile/TeamScreen";
import HolidaysScreen from "@/screens/profile/HolidaysScreen";
import LoginHistoryScreen from "@/screens/profile/LoginHistoryScreen";
import FaceRegistrationScreen from "@/screens/profile/FaceRegistrationScreen";
import NoticesScreen from "@/screens/home/NoticesScreen";
import { colors } from "@/theme/colors";
import { fonts } from "@/theme/fonts";

export type MainParamList = {
  Tabs: undefined;
  Payslip: { runId: number };
  Holidays: undefined;
  LoginHistory: undefined;
  FaceRegistration: undefined;
  Notices: undefined;
  Requests: undefined;
  Team: undefined;
};

const Stack = createNativeStackNavigator<MainParamList>();
const Tab = createBottomTabNavigator();

/** Floating pill bar: the open tab is a filled pill with its name, the others are icons only. */
function PillTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ position: "absolute", left: 12, right: 12, bottom: Math.max(insets.bottom, 10) + 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", backgroundColor: S.paper, borderRadius: 999, padding: 6,
        shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 10 }}>
        {state.routes.map((route, i) => {
          const focused = state.index === i;
          const { options } = descriptors[route.key];
          const label = (options.title ?? route.name) as string;
          const color = focused ? S.onAccent : S.graphite;
          return (
            <Pressable key={route.key} accessibilityRole="button" accessibilityState={{ selected: focused }} accessibilityLabel={label}
              onPress={() => {
                const e = navigation.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
                if (!focused && !e.defaultPrevented) navigation.navigate(route.name);
              }}
              style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, height: 46, borderRadius: 999,
                paddingHorizontal: focused ? 10 : 0, flex: focused ? 2.8 : 1, minWidth: 0, backgroundColor: focused ? S.accent : "transparent" }}>
              {options.tabBarIcon?.({ focused, color, size: 22 })}
              {focused && <Text numberOfLines={1} style={{ color, fontFamily: fonts.body.semibold, fontSize: 12.5, flexShrink: 1 }}>{label}</Text>}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Notices: a floating bell in the top-left corner of every tab page, with the unread count. The only way in. */
function NoticeBell() {
  const insets = useSafeAreaInsets();
  const nav = useNavigation<{ navigate: (name: string) => void }>();
  const { data } = useNotices();
  const unread = (data ?? []).filter((n) => !n.IsRead).length;
  return (
    <Pressable onPress={() => nav.navigate("Notices")} accessibilityRole="button" accessibilityLabel={unread ? `Notices, ${unread} new` : "Notices"} hitSlop={8}
      style={{ position: "absolute", top: insets.top + 10, left: 16, width: 46, height: 46, borderRadius: 23, backgroundColor: S.paper,
        alignItems: "center", justifyContent: "center",
        shadowColor: "#000", shadowOpacity: 0.18, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 8 }}>
      <Bell size={20} color={S.ink} />
      {unread > 0 && (
        <View style={{ position: "absolute", top: 4, right: 4, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, backgroundColor: S.red, alignItems: "center", justifyContent: "center" }}>
          <Text style={{ color: "#ffffff", fontFamily: fonts.body.bold, fontSize: 10 }}>{unread > 99 ? "99+" : unread}</Text>
        </View>
      )}
    </Pressable>
  );
}

function Tabs() {
  return (
    <View style={{ flex: 1 }}>
    <Tab.Navigator
      tabBar={(p) => <PillTabBar {...p} />}
      screenOptions={{ headerShown: false }}
    >
      <Tab.Screen name="Home" component={HomeScreen} options={{ tabBarIcon: ({ color, size }) => <Home color={color} size={size - 2} /> }} />
      <Tab.Screen name="Attendance" component={AttendanceScreen} options={{ tabBarIcon: ({ color, size }) => <CalendarCheck color={color} size={size - 2} /> }} />
      <Tab.Screen name="Leave" component={LeaveScreen} options={{ tabBarIcon: ({ color, size }) => <Plane color={color} size={size - 2} /> }} />
      <Tab.Screen name="Pay" component={PayScreen} options={{ title: "Salary", tabBarIcon: ({ color, size }) => <Wallet color={color} size={size - 2} /> }} />
      <Tab.Screen name="Profile" component={ProfileScreen} options={{ tabBarIcon: ({ color, size }) => <User color={color} size={size - 2} /> }} />
    </Tab.Navigator>
    </View>
  );
}

export default function MainStack() {
  return (
    <Stack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: colors.background },
        headerShadowVisible: false,
        headerTintColor: colors.foreground,
        headerTitleStyle: { fontFamily: fonts.heading.semibold, fontSize: 16 },
        contentStyle: { backgroundColor: colors.background },
      }}
    >
      <Stack.Screen name="Tabs" component={Tabs} options={{ headerShown: false }} />
      <Stack.Screen name="Payslip" component={PayslipScreen} options={{ title: "Payslip" }} />
      <Stack.Screen name="Holidays" component={HolidaysScreen} options={{ title: "Holiday calendar" }} />
      <Stack.Screen name="LoginHistory" component={LoginHistoryScreen} options={{ title: "Login history" }} />
      <Stack.Screen name="Notices" component={NoticesScreen} options={{ title: "Notices" }} />
      <Stack.Screen name="Requests" component={RequestsScreen} options={{ title: "Requests & documents" }} />
      <Stack.Screen name="Team" component={TeamScreen} options={{ title: "My team" }} />
      <Stack.Screen name="FaceRegistration" component={FaceRegistrationScreen} options={{ title: "Face registration" }} />
    </Stack.Navigator>
  );
}
