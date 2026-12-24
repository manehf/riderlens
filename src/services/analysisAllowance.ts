import AsyncStorage from "@react-native-async-storage/async-storage";

import type { JumpCoachReview, JumpRecord, SeriesPoint } from "../types/domain";

export const FREE_ANALYSIS_LIMIT = 3;
export const FREE_AI_COACH_LIMIT = 3;
export const FREE_REBUILD_LIMIT_PER_RECORD = 2;
export const PRO_MONTHLY_AI_FAIR_USE_LIMIT = 100;

// v3 tracks lifetime free analyses with explicit reservations so failed
// uploads or empty-pose results never spend a rider's free credit, while
// concurrent submissions still respect the 3-analysis cap.
const STORAGE_KEY = "riderlens:free-analyses:v3";
const V2_STORAGE_KEY = "riderlens:free-analyses:v2";
const LEGACY_STORAGE_KEY = "riderlens:free-analyses-used:v1";

// Minimum useful pose signal before a finished analysis counts as a delivered
// result (and consumes a free credit).
export const MIN_USEFUL_POSE_CONFIDENCE = 0.3;
export const MIN_USEFUL_POSE_FRAMES = 3;
export const MIN_USEFUL_POSE_RATIO = 0.1;

export type FreeAllowance = {
  /** Completed free analyses that delivered a usable pose result. */
  used: number;
  /** Pending/processing record IDs currently holding a free-credit reservation. */
  reservedIds: string[];
  /** True once the dismissible paywall was shown after viewing the first result. */
  firstResultPaywallShown?: boolean;
  /** Completed free AI Jump Coach reviews (lifetime, excludes no_jump/unclear). */
  aiCoachUsed?: number;
  /** Active calendar month (YYYY-MM) for Pro AI fair-use accounting. */
  proAiCoachMonth?: string;
  /** Pro AI calls (Jump Coach + Evolution) counted in proAiCoachMonth. */
  proAiCoachUsed?: number;
};

/** Kept for analytics payloads where a local YYYY-MM key is helpful. */
export function currentAllowanceMonth(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function normalizeFreeAnalysesUsed(value: unknown): number {
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(numeric) || numeric < 0) return 0;
  return Math.floor(numeric);
}

function normalizeReservedIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim() && !seen.has(item)) {
      seen.add(item);
      clean.push(item);
    }
  }
  return clean;
}

export function normalizeFreeAllowance(value: Partial<FreeAllowance> | undefined | null): FreeAllowance {
  const proMonth =
    typeof value?.proAiCoachMonth === "string" && /^\d{4}-\d{2}$/.test(value.proAiCoachMonth)
      ? value.proAiCoachMonth
      : undefined;
  return {
    used: normalizeFreeAnalysesUsed(value?.used),
    reservedIds: normalizeReservedIds(value?.reservedIds),
    firstResultPaywallShown: Boolean(value?.firstResultPaywallShown),
    aiCoachUsed: normalizeFreeAnalysesUsed(value?.aiCoachUsed),
    proAiCoachMonth: proMonth,
    proAiCoachUsed: normalizeFreeAnalysesUsed(value?.proAiCoachUsed)
  };
}

/** Effective free credits claimed (confirmed delivered + active reservations). */
export function getFreeAnalysesUsed(allowance: FreeAllowance | undefined): number {
  const normalized = normalizeFreeAllowance(allowance);
  return normalized.used + normalized.reservedIds.length;
}

export function getFreeAnalysesRemaining(allowance: FreeAllowance | undefined): number {
  return Math.max(0, FREE_ANALYSIS_LIMIT - getFreeAnalysesUsed(allowance));
}

export function getFreeAiCoachUsed(allowance: FreeAllowance | undefined): number {
  return normalizeFreeAllowance(allowance).aiCoachUsed ?? 0;
}

export function getFreeAiCoachRemaining(allowance: FreeAllowance | undefined): number {
  return Math.max(0, FREE_AI_COACH_LIMIT - getFreeAiCoachUsed(allowance));
}

export function commitFreeAiCoach(allowance: FreeAllowance | undefined): FreeAllowance {
  const normalized = normalizeFreeAllowance(allowance);
  return {
    ...normalized,
    aiCoachUsed: (normalized.aiCoachUsed ?? 0) + 1
  };
}

export function getProAiCoachMonthlyUsed(allowance: FreeAllowance | undefined, now: Date = new Date()): number {
  const normalized = normalizeFreeAllowance(allowance);
  const month = currentAllowanceMonth(now);
  return normalized.proAiCoachMonth === month ? (normalized.proAiCoachUsed ?? 0) : 0;
}

export function getProAiCoachMonthlyRemaining(allowance: FreeAllowance | undefined, now: Date = new Date()): number {
  return Math.max(0, PRO_MONTHLY_AI_FAIR_USE_LIMIT - getProAiCoachMonthlyUsed(allowance, now));
}

export function commitProAiCoach(allowance: FreeAllowance | undefined, now: Date = new Date()): FreeAllowance {
  const normalized = normalizeFreeAllowance(allowance);
  const month = currentAllowanceMonth(now);
  const current = normalized.proAiCoachMonth === month ? (normalized.proAiCoachUsed ?? 0) : 0;
  return {
    ...normalized,
    proAiCoachMonth: month,
    proAiCoachUsed: current + 1
  };
}

/** True when an AI Jump Coach review produced actionable jump feedback rather
 * than an inconclusive / non-jump response, so unclear runs never burn a free credit. */
export function isUsefulCoachReview(review: Pick<JumpCoachReview, "jumpType">): boolean {
  return review.jumpType !== "no_jump" && review.jumpType !== "unclear";
}

/** True when a Free rider is allowed to rebuild this record. Rebuilding a
 * failed/empty-pose record never counts against the per-record cap. */
export function canFreeRebuildRecord(
  record: Pick<JumpRecord, "status" | "origin" | "rebuildCount">
): boolean {
  if (record.origin === "shared") return false;
  if (record.status !== "ready") return true;
  return (record.rebuildCount ?? 0) < FREE_REBUILD_LIMIT_PER_RECORD;
}

/** Reserve one free credit for an admitted record. Idempotent per recordId. */
export function reserveFreeAnalysis(allowance: FreeAllowance | undefined, recordId: string): FreeAllowance {
  const normalized = normalizeFreeAllowance(allowance);
  if (!recordId || normalized.reservedIds.includes(recordId)) return normalized;
  return {
    ...normalized,
    reservedIds: [...normalized.reservedIds, recordId]
  };
}

/** Confirm a reserved free credit once a usable pose result is saved.
 * Idempotent: if recordId is not reserved, does not double-charge. */
export function commitFreeAnalysis(allowance: FreeAllowance | undefined, recordId: string): FreeAllowance {
  const normalized = normalizeFreeAllowance(allowance);
  if (!recordId || !normalized.reservedIds.includes(recordId)) return normalized;
  return {
    ...normalized,
    used: normalized.used + 1,
    reservedIds: normalized.reservedIds.filter((id) => id !== recordId)
  };
}

/** Release a reserved free credit on terminal failure, empty pose, or deleting
 * an unfinished record. Never refunds an already-committed credit. */
export function releaseFreeAnalysis(allowance: FreeAllowance | undefined, recordId: string): FreeAllowance {
  const normalized = normalizeFreeAllowance(allowance);
  if (!recordId || !normalized.reservedIds.includes(recordId)) return normalized;
  return {
    ...normalized,
    reservedIds: normalized.reservedIds.filter((id) => id !== recordId)
  };
}

export function markFirstResultPaywallShown(allowance: FreeAllowance | undefined): FreeAllowance {
  const normalized = normalizeFreeAllowance(allowance);
  if (normalized.firstResultPaywallShown) return normalized;
  return { ...normalized, firstResultPaywallShown: true };
}

/** True when a worker pose series contains enough confident rider detections
 * to count as a useful analysis rather than an empty-skeleton video. */
export function hasUsefulPose(series: SeriesPoint[] | undefined): boolean {
  if (!series || series.length === 0) return false;
  let useful = 0;
  for (const point of series) {
    const hasMeasurement = point.kneeAngle !== null || point.torsoAngle !== null || point.hipHeight !== null;
    if (point.confidence >= MIN_USEFUL_POSE_CONFIDENCE && hasMeasurement) {
      useful += 1;
    }
  }
  const minFrames = Math.min(MIN_USEFUL_POSE_FRAMES, series.length);
  return useful >= minFrames && useful / series.length >= MIN_USEFUL_POSE_RATIO;
}

export async function loadFreeAllowance(now: Date = new Date()): Promise<FreeAllowance | undefined> {
  try {
    const rawV3 = await AsyncStorage.getItem(STORAGE_KEY);
    if (rawV3) {
      const parsed = JSON.parse(rawV3) as Partial<FreeAllowance> | null;
      if (parsed && typeof parsed === "object") {
        return normalizeFreeAllowance(parsed);
      }
    }
    // One-time migration from v2 (monthly) -> v3 (lifetime): carry over any
    // usage from the active month so existing riders keep an honest count.
    const rawV2 = await AsyncStorage.getItem(V2_STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as { month?: unknown; used?: unknown } | null;
      if (parsed && typeof parsed.month === "string" && parsed.month === currentAllowanceMonth(now)) {
        return normalizeFreeAllowance({ used: normalizeFreeAnalysesUsed(parsed.used), reservedIds: [] });
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function saveFreeAllowance(allowance: FreeAllowance): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeFreeAllowance(allowance)));
  AsyncStorage.removeItem(LEGACY_STORAGE_KEY).catch(() => undefined);
}
