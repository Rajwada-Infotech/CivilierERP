import { createNativeStackNavigator } from "@react-navigation/native-stack";
import NotificationsScreen from "@/screens/dashboard/NotificationsScreen";
import ProfileScreen from "@/screens/dashboard/ProfileScreen";
import RecordsScreen from "@/screens/records/RecordsScreen";
import { TopHeader } from "./TopHeader";

export type MainStackParamList = {
  Notifications: undefined;
  Profile: undefined;
  Records: undefined;
};

const Stack = createNativeStackNavigator<MainStackParamList>();

// Records is the whole app, so it opens straight on it; Profile and Notifications are reached from the header.
export default function MainStack() {
  return (
    <Stack.Navigator initialRouteName="Records" screenOptions={{ header: (props) => <TopHeader {...props} /> }}>
      <Stack.Screen name="Notifications" component={NotificationsScreen} options={{ title: "Notifications" }} />
      <Stack.Screen name="Profile" component={ProfileScreen} options={{ title: "Profile" }} />
      <Stack.Screen name="Records" component={RecordsScreen} options={{ title: "Records" }} />
    </Stack.Navigator>
  );
}
