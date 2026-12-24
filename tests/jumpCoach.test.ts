import { describe, expect, it, vi } from "vitest";

vi.mock("../src/services/analysisWorker", () => ({
  getWorkerUrlCandidates: () => []
}));

import {
  buildEvolutionRuns,
  effectiveJumpType,
  evolutionCacheKey,
  JUMP_TYPE_LABELS
} from "../src/services/jumpCoach";
import type { JumpCoachReview, JumpRecord } from "../src/types/domain";

function makeReview(overrides: Partial<JumpCoachReview> = {}): JumpCoachReview {
  return {
    jumpType: "straight_jump",
    confidence: "high",
    cameraAngle: "side",
    slowMotionSuspected: false,
    summary: "Balanced jump.",
    phases: [{ phase: "takeoff", note: "Smooth extension." }],
    positives: ["Matched landing."],
    nextFocus: "Stay relaxed in mid-air.",
    ...overrides
  };
}

function makeRecord(id: string, createdAt: string, overrides: Partial<JumpRecord> = {}): JumpRecord {
  return {
    id,
    createdAt,
    skillType: "regular_jump",
    status: "ready",
    sourceVideoUri: "file:///src.mp4",
    windowStart: 0,
    windowEnd: 2,
    aiWindow: false,
    ...overrides
  };
}

describe("jumpCoach helpers", () => {
  it("prefers rider-corrected userJumpType over AI-detected jumpType", () => {
    const rec = makeRecord("r1", "2026-12-20T10:00:00Z", {
      coachReview: makeReview({ jumpType: "straight_jump" }),
      userJumpType: "scrub"
    });
    expect(effectiveJumpType(rec)).toBe("scrub");
    expect(JUMP_TYPE_LABELS[effectiveJumpType(rec)!]).toBe("Scrub");
  });

  it("sorts reviewed ready runs oldest-to-newest and caps at 15", () => {
    const records: JumpRecord[] = [
      makeRecord("r-unreviewed", "2026-12-22T10:00:00Z"),
      makeRecord("r-pending", "2026-12-23T10:00:00Z", { status: "pending", coachReview: makeReview() }),
      ...Array.from({ length: 18 }, (_, i) => {
        const day = String(i + 1).padStart(2, "0");
        return makeRecord(`r-${day}`, `2026-12-${day}T10:00:00Z`, {
          coachReview: makeReview({ summary: `Run ${day}` }),
          userJumpType: i === 17 ? "whip" : undefined
        });
      })
    ];

    const runs = buildEvolutionRuns(records);
    expect(runs).toHaveLength(15);
    expect(runs[0].date).toBe("2026-12-04");
    expect(runs[14].date).toBe("2026-12-18");
    expect(runs[14].jumpType).toBe("whip");
  });

  it("invalidates evolutionCacheKey when tag or corrected jumpType changes", () => {
    const a = makeRecord("r1", "2026-12-10T10:00:00Z", { coachReview: makeReview() });
    const b = makeRecord("r2", "2026-12-12T10:00:00Z", { coachReview: makeReview() });
    const keyAll = evolutionCacheKey([a, b]);
    const keyTag = evolutionCacheKey([a, b], "Sintra");
    const keyCorrected = evolutionCacheKey([a, { ...b, userJumpType: "scrub" }], "Sintra");

    expect(keyAll).not.toBe(keyTag);
    expect(keyTag).not.toBe(keyCorrected);
  });
});
