import AsyncStorage from "@react-native-async-storage/async-storage";

const STORAGE_KEY = "riderlens:onboarding:v1";

/** Pure decision rule: show onboarding only on a fresh install that has not
 * completed onboarding and does not already have saved riding records. */
export function shouldShowOnboarding(params: {
  hydrated: boolean;
  completed: boolean;
  recordCount: number;
}): boolean {
  return params.hydrated && !params.completed && params.recordCount === 0;
}

export async function loadOnboardingCompleted(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(STORAGE_KEY)) === "1";
  } catch {
    return false;
  }
}

export async function saveOnboardingCompleted(): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, "1");
}
