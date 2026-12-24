import { beforeEach, describe, expect, it, vi } from "vitest";

const memoryStorage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: vi.fn(async (key: string) => memoryStorage.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      memoryStorage.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      memoryStorage.delete(key);
    })
  }
}));

import {
  clampDelta,
  clearSavedCompareAnchors,
  comparePairKey,
  computeFrameStepSeconds,
  computeSyncedPairState,
  computeSyncRange,
  findFrameIndexForTime,
  formatSignedSeconds,
  isComparableRecord,
  loadSavedCompareAnchors,
  pickDefaultSyncAnchor,
  saveCompareAnchors
} from "../src/services/comparisonSync";
import type { FilmstripFrame, JumpRecord } from "../src/types/domain";

function makeFrames(start: number, count: number, step = 0.05): FilmstripFrame[] {
  return Array.from({ length: count }, (_, idx) => ({
    t: Number((start + idx * step).toFixed(4)),
    image: `file:///frame-${idx}.jpg`
  }));
}

function makeRecord(overrides: Partial<JumpRecord> = {}): JumpRecord {
  return {
    id: "rec-1",
    createdAt: "2026-12-24T10:00:00.000Z",
    skillType: "regular_jump",
    status: "ready",
    sourceVideoUri: "file:///src.mp4",
    windowStart: 1.0,
    windowEnd: 3.0,
    aiWindow: false,
    detailUri: "file:///detail.json",
    ...overrides
  };
}

describe("comparisonSync", () => {
  it("marks only ready records with media as comparable", () => {
    expect(isComparableRecord(makeRecord())).toBe(true);
    expect(isComparableRecord(makeRecord({ status: "pending" }))).toBe(false);
    expect(isComparableRecord(makeRecord({ status: "failed" }))).toBe(false);
    expect(isComparableRecord(makeRecord({ detailUri: undefined, clipUri: undefined, skeletonClipUri: undefined }))).toBe(false);
    expect(isComparableRecord(makeRecord({ detailUri: undefined, skeletonClipUri: "file:///skel.mp4" }))).toBe(true);
  });

  it("auto-aligns to takeoff when present, otherwise defaults to first frame", () => {
    const frames = makeFrames(1.0, 21, 0.1); // 1.0 .. 3.0
    const withFlight = makeRecord({
      flight: {
        airtimeSeconds: 0.7,
        heightMeters: 0.6,
        method: "symmetric",
        endedIn: "landing",
        takeoffTime: 1.78,
        landingTime: 2.48
      }
    });
    expect(pickDefaultSyncAnchor(withFlight, frames)).toBeCloseTo(1.8, 3);

    const withEvent = makeRecord({
      events: [{ name: "takeoff", time_seconds: 1.52, why: "left lip" }]
    });
    expect(pickDefaultSyncAnchor(withEvent, frames)).toBeCloseTo(1.5, 3);

    expect(pickDefaultSyncAnchor(makeRecord(), frames)).toBeCloseTo(1.0, 3);
  });

  it("computes the full union delta range across unequal clip lengths", () => {
    const framesA = makeFrames(1.0, 21, 0.1); // 1.0..3.0, anchor 2.0 => [-1.0, +1.0]
    const framesB = makeFrames(0.5, 36, 0.1); // 0.5..4.0, anchor 1.0 => [-0.5, +3.0]
    const range = computeSyncRange(framesA, 2.0, framesB, 1.0);
    expect(range.minDelta).toBeCloseTo(-1.0, 3);
    expect(range.maxDelta).toBeCloseTo(3.0, 3);
    expect(range.spanSeconds).toBeCloseTo(4.0, 3);
  });

  it("synchronizes frame indices and flags clips outside their active window", () => {
    const framesA = makeFrames(1.0, 11, 0.1); // 1.0..2.0
    const framesB = makeFrames(2.0, 21, 0.1); // 2.0..4.0

    // Align A at 1.5s with B at 3.0s
    const atSync = computeSyncedPairState({
      framesA,
      anchorA: 1.5,
      windowStartA: 1.0,
      windowEndA: 2.0,
      framesB,
      anchorB: 3.0,
      windowStartB: 2.0,
      windowEndB: 4.0,
      deltaSeconds: 0
    });
    expect(atSync.a.index).toBe(5);
    expect(atSync.b.index).toBe(10);
    expect(atSync.a.clipTime).toBeCloseTo(0.5, 3);
    expect(atSync.b.clipTime).toBeCloseTo(1.0, 3);
    expect(atSync.a.beforeStart).toBe(false);
    expect(atSync.b.afterEnd).toBe(false);

    // At delta = +0.8s, A is past its end (2.3 > 2.0), B is still active (3.8 <= 4.0)
    const late = computeSyncedPairState({
      framesA,
      anchorA: 1.5,
      windowStartA: 1.0,
      windowEndA: 2.0,
      framesB,
      anchorB: 3.0,
      windowStartB: 2.0,
      windowEndB: 4.0,
      deltaSeconds: 0.8
    });
    expect(late.a.index).toBe(10);
    expect(late.a.afterEnd).toBe(true);
    expect(late.b.index).toBe(18);
    expect(late.b.afterEnd).toBe(false);
  });

  it("handles nearest frame lookup, frame step, clamping, and signed formatting", () => {
    const frames = makeFrames(0, 6, 0.04); // 0.00..0.20
    expect(computeFrameStepSeconds(frames)).toBeCloseTo(0.04, 4);
    expect(findFrameIndexForTime(frames, -1)).toBe(0);
    expect(findFrameIndexForTime(frames, 0.09)).toBe(2);
    expect(findFrameIndexForTime(frames, 0.11)).toBe(3);
    expect(findFrameIndexForTime(frames, 99)).toBe(5);

    expect(clampDelta(-5, { minDelta: -1, maxDelta: 2, spanSeconds: 3 })).toBe(-1);
    expect(clampDelta(5, { minDelta: -1, maxDelta: 2, spanSeconds: 3 })).toBe(2);

    expect(formatSignedSeconds(0)).toBe("0.00s");
    expect(formatSignedSeconds(0.002)).toBe("0.00s");
    expect(formatSignedSeconds(0.15)).toBe("+0.15s");
    expect(formatSignedSeconds(-0.32)).toBe("-0.32s");
  });

  describe("anchor persistence", () => {
    beforeEach(() => {
      memoryStorage.clear();
    });

    it("persists per-record anchors across reloads and order swaps, and clears on reset", async () => {
      expect(comparePairKey("rec-a", "rec-b")).toBe(comparePairKey("rec-b", "rec-a"));
      expect(await loadSavedCompareAnchors("rec-a", "rec-b")).toBeUndefined();

      await saveCompareAnchors("rec-a", 1.42, "rec-b", 2.85);
      expect(await loadSavedCompareAnchors("rec-a", "rec-b")).toEqual({
        anchorA: 1.42,
        anchorB: 2.85
      });

      // Swapping A and B still restores each record's own saved anchor.
      expect(await loadSavedCompareAnchors("rec-b", "rec-a")).toEqual({
        anchorA: 2.85,
        anchorB: 1.42
      });

      await clearSavedCompareAnchors("rec-b", "rec-a");
      expect(await loadSavedCompareAnchors("rec-a", "rec-b")).toBeUndefined();
    });
  });
});
