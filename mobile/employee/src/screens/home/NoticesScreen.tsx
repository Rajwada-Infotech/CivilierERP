// Every notice from HR (Home shows only the latest three).
import { Screen } from "@/components/Screen";
import NoticesPanel, { useNotices } from "./NoticesPanel";

export default function NoticesScreen() {
  const { isRefetching, refetch } = useNotices();
  return (
    <Screen refreshing={isRefetching} onRefresh={() => refetch()}>
      <NoticesPanel all />
    </Screen>
  );
}
