import AsyncStorage from "@react-native-async-storage/async-storage";

import type { FilmstripFrame, JumpRecord } from "../types/domain";

const COMPARE_SYNC_STORAGE_KEY = "riderlens:compare-sync:v1";
const COMPARE_SYNC_MAX_PAIRS = 50;

export type SyncRange = {
  minDelta: number;
  maxDelta: number;
  spanSeconds: number;
};

export type SyncedClipPosition = {
  index: number;
  sourceTime: number;
  clipTime: number;
  beforeStart: boolean;
  afterEnd: boolean;
};

export type SyncedPairState = {
  a: SyncedClipPosition;
  b: SyncedClipPosition;
};

/** Only ready records with playable media can be compared side by side. */
export function isComparableRecord(record: JumpRecord): boolean {
  return record.status === "ready" && Boolean(record.detailUri || record.skeletonClipUri || record.clipUri);
}

/** Pick the best initial alignment point for a record: detected takeoff if
 * present (so two jumps auto-align on lip exit), else the first frame. */
export function pickDefaultSyncAnchor(record: JumpRecord, frames: FilmstripFrame[]): number {
  const takeoff =
    record.flight?.takeoffTime ??
    record.events?.find((event) => event.name === "takeoff")?.time_seconds;
  if (frames.length === 0) {
    return takeoff ?? record.windowStart;
  }
  if (takeoff !== undefined && Number.isFinite(takeoff)) {
    const index = findFrameIndexForTime(frames, takeoff);
    return frames[index].t;
  }
  return frames[0].t;
}

/** Typical time step between analyzed frames for single-frame stepping/nudging. */
export function computeFrameStepSeconds(frames: FilmstripFrame[]): number {
  if (frames.length < 2) return 1 / 30;
  const span = frames[frames.length - 1].t - frames[0].t;
  if (!Number.isFinite(span) || span <= 0) return 1 / 30;
  const step = span / (frames.length - 1);
  return Math.max(1 / 120, Math.min(0.25, step));
}

/** Nearest frame index in a monotonically ordered filmstrip. */
export function findFrameIndexForTime(frames: FilmstripFrame[], sourceTime: number): number {
  if (frames.length <= 1) return 0;
  if (sourceTime <= frames[0].t) return 0;
  const last = frames.length - 1;
  if (sourceTime >= frames[last].t) return last;

  let lo = 0;
  let hi = last;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t < sourceTime) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  const prev = Math.max(0, lo - 1);
  return Math.abs(frames[lo].t - sourceTime) < Math.abs(frames[prev].t - sourceTime) ? lo : prev;
}

/** Shared delta range relative to each clip's sync anchor (delta = 0 is the
 * aligned moment). Covers the full union of both clips so neither gets cut off. */
export function computeSyncRange(
  framesA: FilmstripFrame[],
  anchorA: number,
  framesB: FilmstripFrame[],
  anchorB: number,
  fallbackStartA = 0,
  fallbackEndA = 1,
  fallbackStartB = 0,
  fallbackEndB = 1
): SyncRange {
  const startA = framesA[0]?.t ?? fallbackStartA;
  const endA = framesA[framesA.length - 1]?.t ?? fallbackEndA;
  const startB = framesB[0]?.t ?? fallbackStartB;
  const endB = framesB[framesB.length - 1]?.t ?? fallbackEndB;

  const minDelta = Math.min(startA - anchorA, startB - anchorB);
  const maxDelta = Math.max(endA - anchorA, endB - anchorB);
  const safeMax = Math.max(minDelta + 0.05, maxDelta);
  return {
    minDelta,
    maxDelta: safeMax,
    spanSeconds: safeMax - minDelta
  };
}

function positionForClip(
  frames: FilmstripFrame[],
  anchor: number,
  deltaSeconds: number,
  windowStart: number,
  windowEnd: number
): SyncedClipPosition {
  const targetSourceTime = anchor + deltaSeconds;
  if (frames.length === 0) {
    const start = windowStart;
    const end = Math.max(windowStart, windowEnd);
    const clamped = Math.max(start, Math.min(end, targetSourceTime));
    return {
      index: 0,
      sourceTime: clamped,
      clipTime: Math.max(0, clamped - windowStart),
      beforeStart: targetSourceTime < start - 0.005,
      afterEnd: targetSourceTime > end + 0.005
    };
  }

  const firstTime = frames[0].t;
  const lastTime = frames[frames.length - 1].t;
  const index = findFrameIndexForTime(frames, targetSourceTime);
  const frameTime = frames[index].t;
  return {
    index,
    sourceTime: frameTime,
    clipTime: Math.max(0, frameTime - windowStart),
    beforeStart: targetSourceTime < firstTime - 0.005,
    afterEnd: targetSourceTime > lastTime + 0.005
  };
}

export function computeSyncedPairState(params: {
  framesA: FilmstripFrame[];
  anchorA: number;
  windowStartA: number;
  windowEndA: number;
  framesB: FilmstripFrame[];
  anchorB: number;
  windowStartB: number;
  windowEndB: number;
  deltaSeconds: number;
}): SyncedPairState {
  return {
    a: positionForClip(params.framesA, params.anchorA, params.deltaSeconds, params.windowStartA, params.windowEndA),
    b: positionForClip(params.framesB, params.anchorB, params.deltaSeconds, params.windowStartB, params.windowEndB)
  };
}

export function clampDelta(deltaSeconds: number, range: SyncRange): number {
  return Math.max(range.minDelta, Math.min(range.maxDelta, deltaSeconds));
}

export function formatSignedSeconds(seconds: number): string {
  if (Math.abs(seconds) < 0.005) return "0.00s";
  const sign = seconds > 0 ? "+" : "-";
  return `${sign}${Math.abs(seconds).toFixed(2)}s`;
}

/** Order-independent key for a pair of records so swapping A/B or picking B
 * first still restores the exact per-record alignment anchors. */
export function comparePairKey(recordIdA: string, recordIdB: string): string {
  return [recordIdA, recordIdB].sort().join("::");
}

type SavedComparePair = {
  anchors: Record<string, number>;
  updatedAt: number;
};

type SavedCompareStore = Record<string, SavedComparePair>;

export async function loadSavedCompareAnchors(
  recordIdA: string,
  recordIdB: string
): Promise<{ anchorA?: number; anchorB?: number } | undefined> {
  try {
    const raw = await AsyncStorage.getItem(COMPARE_SYNC_STORAGE_KEY);
    if (!raw) return undefined;
    const store = JSON.parse(raw) as SavedCompareStore;
    const entry = store?.[comparePairKey(recordIdA, recordIdB)];
    if (!entry?.anchors) return undefined;
    const anchorA = entry.anchors[recordIdA];
    const anchorB = entry.anchors[recordIdB];
    return {
      anchorA: typeof anchorA === "number" && Number.isFinite(anchorA) ? anchorA : undefined,
      anchorB: typeof anchorB === "number" && Number.isFinite(anchorB) ? anchorB : undefined
    };
  } catch {
    return undefined;
  }
}

export async function saveCompareAnchors(
  recordIdA: string,
  anchorA: number,
  recordIdB: string,
  anchorB: number
): Promise<void> {
  if (!Number.isFinite(anchorA) || !Number.isFinite(anchorB)) return;
  try {
    const raw = await AsyncStorage.getItem(COMPARE_SYNC_STORAGE_KEY);
    const store: SavedCompareStore = raw ? (JSON.parse(raw) as SavedCompareStore) : {};
    store[comparePairKey(recordIdA, recordIdB)] = {
      anchors: { [recordIdA]: anchorA, [recordIdB]: anchorB },
      updatedAt: Date.now()
    };
    const trimmed = Object.entries(store)
      .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
      .slice(0, COMPARE_SYNC_MAX_PAIRS);
    await AsyncStorage.setItem(COMPARE_SYNC_STORAGE_KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch {
    // Best-effort persistence.
  }
}

export async function clearSavedCompareAnchors(recordIdA: string, recordIdB: string): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(COMPARE_SYNC_STORAGE_KEY);
    if (!raw) return;
    const store = JSON.parse(raw) as SavedCompareStore;
    const key = comparePairKey(recordIdA, recordIdB);
    if (!(key in store)) return;
    delete store[key];
    await AsyncStorage.setItem(COMPARE_SYNC_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Best-effort persistence.
  }
}
