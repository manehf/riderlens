import { describe, expect, it } from "vitest";

import {
  commitFreeAnalysis,
  currentAllowanceMonth,
  FREE_ANALYSIS_LIMIT,
  getFreeAnalysesRemaining,
  getFreeAnalysesUsed,
  hasUsefulPose,
  markFirstResultPaywallShown,
  normalizeFreeAnalysesUsed,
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
    expect(r1).toEqual({ used: 0, reservedIds: ["rec-1"], firstResultPaywallShown: false });
    expect(getFreeAnalysesRemaining(r1)).toBe(2);

    // Reserving the same record twice does not consume two credits.
    expect(reserveFreeAnalysis(r1, "rec-1")).toEqual(r1);

    // Committing turns the reservation into confirmed spend.
    const c1 = commitFreeAnalysis(r1, "rec-1");
    expect(c1).toEqual({ used: 1, reservedIds: [], firstResultPaywallShown: false });
    expect(getFreeAnalysesRemaining(c1)).toBe(2);

    // Re-committing or releasing an already committed record is a no-op.
    expect(commitFreeAnalysis(c1, "rec-1")).toEqual(c1);
    expect(releaseFreeAnalysis(c1, "rec-1")).toEqual(c1);

    // Releasing an in-flight failure restores the credit immediately.
    const r2 = reserveFreeAnalysis(c1, "rec-2");
    expect(getFreeAnalysesRemaining(r2)).toBe(1);
    const released = releaseFreeAnalysis(r2, "rec-2");
    expect(released).toEqual({ used: 1, reservedIds: [], firstResultPaywallShown: false });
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
});
