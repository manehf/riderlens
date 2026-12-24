import { describe, expect, it } from "vitest";

import { shouldShowOnboarding } from "../src/services/onboarding";

describe("shouldShowOnboarding", () => {
  it("shows onboarding on a hydrated fresh install with zero records", () => {
    expect(shouldShowOnboarding({ hydrated: true, completed: false, recordCount: 0 })).toBe(true);
  });

  it("hides onboarding before storage hydration finishes", () => {
    expect(shouldShowOnboarding({ hydrated: false, completed: false, recordCount: 0 })).toBe(false);
  });

  it("hides onboarding once the rider has completed or skipped it", () => {
    expect(shouldShowOnboarding({ hydrated: true, completed: true, recordCount: 0 })).toBe(false);
  });

  it("hides onboarding for existing riders who already have saved records", () => {
    expect(shouldShowOnboarding({ hydrated: true, completed: false, recordCount: 2 })).toBe(false);
  });
});
