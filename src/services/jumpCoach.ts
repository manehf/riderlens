import AsyncStorage from "@react-native-async-storage/async-storage";

import type { EvolutionReport, JumpCoachReview, JumpCoachType, JumpRecord, SkillType } from "../types/domain";
import { getWorkerUrlCandidates } from "./analysisWorker";

const EVOLUTION_CACHE_STORAGE_KEY = "riderlens:evolution-cache:v1";
const EVOLUTION_CACHE_MAX_ENTRIES = 10;

export const JUMP_TYPE_LABELS: Record<JumpCoachType, string> = {
  straight_jump: "Straight jump",
  absorption: "Absorption",
  drop: "Drop",
  bunnyhop: "Bunnyhop",
  whip: "Whip",
  scrub: "Scrub",
  tabletop: "Tabletop",
  style_or_off_plane: "Style / Off-plane",
  crash: "Crash",
  no_jump: "No jump",
  unclear: "Unclear"
};

export const CORRECTABLE_JUMP_TYPES: JumpCoachType[] = [
  "straight_jump",
  "absorption",
  "scrub",
  "whip",
  "tabletop",
  "drop",
  "bunnyhop"
];

export type EvolutionRunPayload = {
  date: string;
  jumpType: JumpCoachType;
  confidence: "high" | "medium" | "low";
  summary: string;
  positives: string[];
  nextFocus: string;
};

export function effectiveJumpType(record: JumpRecord): JumpCoachType | undefined {
  return record.userJumpType ?? record.coachReview?.jumpType;
}

/** Build the chronological payload (oldest → newest, max 15 runs) for AI evolution synthesis. */
export function buildEvolutionRuns(records: JumpRecord[]): EvolutionRunPayload[] {
  const reviewed = records
    .filter((record): record is JumpRecord & { coachReview: JumpCoachReview } =>
      record.status === "ready" && Boolean(record.coachReview)
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-15);

  return reviewed.map((record) => ({
    date: record.createdAt.slice(0, 10),
    jumpType: record.userJumpType ?? record.coachReview.jumpType,
    confidence: record.coachReview.confidence,
    summary: record.coachReview.summary,
    positives: record.coachReview.positives,
    nextFocus: record.coachReview.nextFocus
  }));
}

export function evolutionCacheKey(records: JumpRecord[], tag?: string): string {
  const reviewed = records
    .filter((record) => record.status === "ready" && Boolean(record.coachReview))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(-15);
  const sig = reviewed.map((r) => `${r.id}:${r.userJumpType ?? r.coachReview?.jumpType ?? ""}`).join("|");
  return `${tag ?? "__all__"}::${sig}`;
}

type EvolutionCacheStore = Record<string, { report: EvolutionReport; savedAt: number }>;

export async function loadCachedEvolutionReport(key: string): Promise<EvolutionReport | undefined> {
  try {
    const raw = await AsyncStorage.getItem(EVOLUTION_CACHE_STORAGE_KEY);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as EvolutionCacheStore;
    return parsed?.[key]?.report;
  } catch {
    return undefined;
  }
}

export async function saveCachedEvolutionReport(key: string, report: EvolutionReport): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(EVOLUTION_CACHE_STORAGE_KEY);
    const parsed: EvolutionCacheStore = raw ? (JSON.parse(raw) as EvolutionCacheStore) : {};
    parsed[key] = { report, savedAt: Date.now() };
    const entries = Object.entries(parsed)
      .sort((a, b) => b[1].savedAt - a[1].savedAt)
      .slice(0, EVOLUTION_CACHE_MAX_ENTRIES);
    await AsyncStorage.setItem(EVOLUTION_CACHE_STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Cache persistence is best-effort.
  }
}

function workerHeaders(clientId?: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const key = process.env.EXPO_PUBLIC_ANALYSIS_WORKER_KEY;
  if (key) headers["x-riderlens-key"] = key;
  if (clientId && clientId.trim()) headers["x-riderlens-client-id"] = clientId.trim();
  return headers;
}

function videoFormPart(videoUri: string) {
  const name = videoUri.split("/").filter(Boolean).pop() ?? "clip.mp4";
  const lower = name.toLowerCase();
  const type = lower.endsWith(".mov") ? "video/quicktime" : "video/mp4";
  return { uri: videoUri, name: name.includes(".") ? name : "clip.mp4", type } as unknown as Blob;
}

async function resolveCoachWorkerUrl(): Promise<string> {
  const candidates = getWorkerUrlCandidates();
  if (candidates.length === 0) {
    throw new Error("No analysis worker configured.");
  }
  for (const url of candidates) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), url.includes(".fly.dev") ? 25_000 : 4_000);
    try {
      const response = await fetch(`${url}/health`, { method: "GET", signal: controller.signal });
      if (response.ok) return url;
    } catch {
      // Try next candidate
    } finally {
      clearTimeout(timeout);
    }
  }
  throw new Error("Could not reach RiderLens AI Coach. Check your connection and try again.");
}

async function readErrorDetail(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { detail?: unknown };
    if (typeof data.detail === "string" && data.detail.trim()) return data.detail;
  } catch {
    // ignore
  }
  return `AI Coach responded ${response.status}.`;
}

export async function requestJumpCoachReview(input: {
  videoUri: string;
  userIntent?: JumpCoachType;
  skillType?: SkillType;
  clientId?: string;
}): Promise<JumpCoachReview> {
  const workerUrl = await resolveCoachWorkerUrl();
  const formData = new FormData();
  formData.append("video", videoFormPart(input.videoUri));
  if (input.userIntent) {
    formData.append("user_intent", input.userIntent);
  }
  if (input.skillType) {
    formData.append("skill_type", input.skillType);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 90_000);
  try {
    const response = await fetch(`${workerUrl}/coach/jump`, {
      method: "POST",
      headers: workerHeaders(input.clientId),
      body: formData,
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(await readErrorDetail(response));
    }
    const review = (await response.json()) as JumpCoachReview;
    return {
      ...review,
      reviewedAt: new Date().toISOString()
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function requestEvolutionReport(input: {
  tag?: string;
  records: JumpRecord[];
  clientId?: string;
}): Promise<EvolutionReport> {
  const runs = buildEvolutionRuns(input.records);
  if (runs.length < 2) {
    throw new Error("Review at least 2 jumps with AI Coach to see your evolution.");
  }

  const workerUrl = await resolveCoachWorkerUrl();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  try {
    const response = await fetch(`${workerUrl}/coach/evolution`, {
      method: "POST",
      headers: {
        ...workerHeaders(input.clientId),
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        tag: input.tag ?? null,
        runs
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(await readErrorDetail(response));
    }
    return (await response.json()) as EvolutionReport;
  } finally {
    clearTimeout(timeout);
  }
}
