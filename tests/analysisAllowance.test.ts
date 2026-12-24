import { describe, expect, it } from "vitest";

import {
  canFreeRebuildRecord,
  commitFreeAiCoach,
  commitFreeAnalysis,
  commitProAiCoach,
  currentAllowanceMonth,
  FREE_AI_COACH_LIMIT,
  FREE_ANALYSIS_LIMIT,
  FREE_REBUILD_LIMIT_PER_RECORD,
  getFreeAiCoachRemaining,
  getFreeAiCoachUsed,
  getFreeAnalysesRemaining,
  getFreeAnalysesUsed,
  getProAiCoachMonthlyRemaining,
  getProAiCoachMonthlyUsed,
  hasUsefulPose,
  isUsefulCoachReview,
  markFirstResultPaywallShown,
  normalizeFreeAnalysesUsed,
  PRO_MONTHLY_AI_FAIR_USE_LIMIT,
  releaseFreeAnalysis,
  reserveFreeAnalysis
} from "../src/services/analysisAllowance";
import type { SeriesPoint } from "../src/types/domain";

function point(confidence: number, withAngles = true): SeriesPoint {
  return {
    t: 0,
    kneeAngle: withAngles ? 135 : null,
    torsoAngle: withAngles ? 50 : null,
    hipHeight: withAngles ? 0.5 : null,
    pitch: null,
    confidence
  };
}

describe("analysis allowance", () => {
  it("starts every new installation with three total free analyses", () => {
    expect(getFreeAnalysesRemaining(undefined)).toBe(FREE_ANALYSIS_LIMIT);
    expect(getFreeAnalysesUsed(undefined)).toBe(0);
  });

  it("blocks once three lifetime free analyses are used or reserved", () => {
    expect(getFreeAnalysesRemaining({ used: 3, reservedIds: [] })).toBe(0);
    expect(getFreeAnalysesRemaining({ used: 8, reservedIds: [] })).toBe(0);
    expect(getFreeAnalysesRemaining({ used: 1, reservedIds: ["r1", "r2"] })).toBe(0);
  });

  it("reserves, commits, and releases credits idempotently without double-charging", () => {
    const r1 = reserveFreeAnalysis(undefined, "rec-1");
    expect(r1).toMatchObject({ used: 0, reservedIds: ["rec-1"], firstResultPaywallShown: false });
    expect(getFreeAnalysesRemaining(r1)).toBe(2);

    // Reserving the same record twice does not consume two credits.
    expect(reserveFreeAnalysis(r1, "rec-1")).toEqual(r1);

    // Committing turns the reservation into confirmed spend.
    const c1 = commitFreeAnalysis(r1, "rec-1");
    expect(c1).toMatchObject({ used: 1, reservedIds: [], firstResultPaywallShown: false });
    expect(getFreeAnalysesRemaining(c1)).toBe(2);

    // Re-committing or releasing an already committed record is a no-op.
    expect(commitFreeAnalysis(c1, "rec-1")).toEqual(c1);
    expect(releaseFreeAnalysis(c1, "rec-1")).toEqual(c1);

    // Releasing an in-flight failure restores the credit immediately.
    const r2 = reserveFreeAnalysis(c1, "rec-2");
    expect(getFreeAnalysesRemaining(r2)).toBe(1);
    const released = releaseFreeAnalysis(r2, "rec-2");
    expect(released).toMatchObject({ used: 1, reservedIds: [], firstResultPaywallShown: false });
    expect(getFreeAnalysesRemaining(released)).toBe(2);
  });

  it("marks first-result paywall prompt once", () => {
    const once = markFirstResultPaywallShown(undefined);
    expect(once.firstResultPaywallShown).toBe(true);
    expect(markFirstResultPaywallShown(once)).toEqual(once);
  });

  it("rejects empty or zero-confidence pose series as unusable", () => {
    expect(hasUsefulPose(undefined)).toBe(false);
    expect(hasUsefulPose([])).toBe(false);
    expect(hasUsefulPose(Array.from({ length: 30 }, () => point(0, false)))).toBe(false);
    // Only 2 noisy frames out of 30 is below the useful threshold.
    expect(hasUsefulPose([point(0.8), point(0.7), ...Array.from({ length: 28 }, () => point(0.1, false))])).toBe(false);
    // 5 confident frames out of 30 (>=3 frames and >=10%) passes.
    expect(hasUsefulPose([...Array.from({ length: 5 }, () => point(0.75)), ...Array.from({ length: 25 }, () => point(0.1, false))])).toBe(true);
    // Very short clip (2 frames) with valid pose still passes.
    expect(hasUsefulPose([point(0.8), point(0.9)])).toBe(true);
  });

  it("keys analytics months in local time with zero padding", () => {
    expect(currentAllowanceMonth(new Date(2026, 0, 31, 23, 59, 59))).toBe("2026-01");
    expect(currentAllowanceMonth(new Date(2026, 11, 1))).toBe("2026-12");
    expect(currentAllowanceMonth(new Date(2026, 6, 31, 23, 59))).not.toBe(
      currentAllowanceMonth(new Date(2026, 7, 1, 0, 0))
    );
  });

  it("normalizes invalid persisted usage safely", () => {
    expect(normalizeFreeAnalysesUsed(undefined)).toBe(0);
    expect(normalizeFreeAnalysesUsed("2")).toBe(2);
    expect(normalizeFreeAnalysesUsed(-1)).toBe(0);
    expect(normalizeFreeAnalysesUsed(2.9)).toBe(2);
    expect(getFreeAnalysesRemaining({ used: Number.NaN, reservedIds: [] })).toBe(FREE_ANALYSIS_LIMIT);
  });

  it("tracks lifetime free AI Jump Coach allowance and excludes unclear/no_jump reviews", () => {
    expect(getFreeAiCoachRemaining(undefined)).toBe(FREE_AI_COACH_LIMIT);
    expect(getFreeAiCoachUsed(undefined)).toBe(0);

    const after1 = commitFreeAiCoach(undefined);
    const after3 = commitFreeAiCoach(commitFreeAiCoach(after1));
    expect(getFreeAiCoachUsed(after3)).toBe(3);
    expect(getFreeAiCoachRemaining(after3)).toBe(0);

    expect(isUsefulCoachReview({ jumpType: "straight_jump" })).toBe(true);
    expect(isUsefulCoachReview({ jumpType: "crash" })).toBe(true);
    expect(isUsefulCoachReview({ jumpType: "no_jump" })).toBe(false);
    expect(isUsefulCoachReview({ jumpType: "unclear" })).toBe(false);
  });

  it("resets Pro monthly AI fair-use allowance on month rollover", () => {
    const dec = new Date(2026, 11, 24);
    const jan = new Date(2027, 0, 1);

    const a1 = commitProAiCoach(undefined, dec);
    expect(getProAiCoachMonthlyUsed(a1, dec)).toBe(1);
    expect(getProAiCoachMonthlyRemaining(a1, dec)).toBe(PRO_MONTHLY_AI_FAIR_USE_LIMIT - 1);

    // New month resets automatically.
    expect(getProAiCoachMonthlyUsed(a1, jan)).toBe(0);
    expect(getProAiCoachMonthlyRemaining(a1, jan)).toBe(PRO_MONTHLY_AI_FAIR_USE_LIMIT);
  });

  it("enforces free Rebuild limit only on ready local records and blocks shared records", () => {
    expect(canFreeRebuildRecord({ status: "failed", rebuildCount: 5 })).toBe(true);
    expect(canFreeRebuildRecord({ status: "ready", rebuildCount: 0 })).toBe(true);
    expect(canFreeRebuildRecord({ status: "ready", rebuildCount: FREE_REBUILD_LIMIT_PER_RECORD - 1 })).toBe(true);
    expect(canFreeRebuildRecord({ status: "ready", rebuildCount: FREE_REBUILD_LIMIT_PER_RECORD })).toBe(false);
    expect(canFreeRebuildRecord({ status: "ready", origin: "shared", rebuildCount: 0 })).toBe(false);
  });
});
