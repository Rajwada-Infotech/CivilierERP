// Pull-to-refresh on any screen: reload all the app's data and tell the parts that read the phone (location on,
// precise, battery saver…) to check again, so a setting just changed on the phone shows at once.
import { queryClient } from "@/services/queryClient";

const listeners = new Set<() => void>();
export function onAppRefresh(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
export function refreshApp() {
  void queryClient.invalidateQueries();
  for (const fn of listeners) { try { fn(); } catch { /* keep going */ } }
}
