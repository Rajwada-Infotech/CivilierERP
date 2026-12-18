// Pull-to-refresh also picks up a new app update: download it if there is one and restart the app on it.
import * as Updates from "expo-updates";

let busy = false;
export async function updateOnPull() {
  if (__DEV__ || !Updates.isEnabled || busy) return;
  busy = true;
  try {
    const check = await Updates.checkForUpdateAsync();
    if (!check.isAvailable) return;
    const got = await Updates.fetchUpdateAsync();
    if (got.isNew) await Updates.reloadAsync();
  } catch {
    // No network or update server unreachable: the normal refresh already ran.
  } finally {
    busy = false;
  }
}
