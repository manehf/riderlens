import AsyncStorage from "@react-native-async-storage/async-storage";

import { getRevenueCatAppUserId } from "./revenueCat";

const INSTALL_ID_KEY = "riderlens:install-id:v1";
let cachedInstallId: string | null = null;

function generateInstallId(): string {
  return `rl-inst-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** Return a stable anonymous client identifier for worker AI fair-use & trial
 * verification. Prefers RevenueCat's App User ID (persisted in iOS Keychain),
 * falling back to a local AsyncStorage UUID when billing SDK is unavailable.
 * Never sent to GA4 or Sentry; the worker stores only a salted SHA-256 hash. */
export async function getRiderLensClientId(): Promise<string | undefined> {
  try {
    const rcId = await getRevenueCatAppUserId();
    if (rcId && rcId.trim()) return rcId.trim();
  } catch {
    // Fall back to local install ID.
  }
  if (cachedInstallId) return cachedInstallId;
  try {
    const stored = await AsyncStorage.getItem(INSTALL_ID_KEY);
    if (stored && stored.trim()) {
      cachedInstallId = stored.trim();
      return cachedInstallId;
    }
    const created = generateInstallId();
    cachedInstallId = created;
    await AsyncStorage.setItem(INSTALL_ID_KEY, created);
    return created;
  } catch {
    cachedInstallId = cachedInstallId ?? generateInstallId();
    return cachedInstallId;
  }
}
