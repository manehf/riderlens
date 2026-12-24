import * as FileSystem from "expo-file-system/legacy";

import type { CaptureEvent, FlightEstimate, SkillType } from "../types/domain";
import { getWorkerUrlCandidates } from "./analysisWorker";
import { createId } from "./analysis";

const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{8,32}$/;
const SHARE_PAGE_ORIGIN = "https://s.riderlens.app";
const VALID_SKILLS = new Set<SkillType>(["regular_jump", "bunnyhop", "manual", "wheelie", "drop"]);

export type SharedJumpManifest = {
  schemaVersion: number;
  shareId: string;
  createdAt?: string;
  skillType: SkillType;
  durationSeconds: number;
  sharedByName?: string;
  flight?: FlightEstimate;
  events: CaptureEvent[];
  urls: {
    clean: string;
    skeleton?: string;
    poster: string;
    detail?: string;
    playback: string;
  };
};

/** Extract a RiderLens share ID from deep links (`riderlens://s/{id}`) or
 * hosted share URLs (`https://s.riderlens.app/{id}` / `/s/{id}`). */
export function parseShareIdFromUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  // Custom scheme: riderlens://s/<id> or riderlens://share/<id>
  const schemeMatch = trimmed.match(/^riderlens:\/\/(?:s|share)\/([A-Za-z0-9_-]+)(?:[/?#]|$)/i);
  if (schemeMatch && SHARE_ID_PATTERN.test(schemeMatch[1])) {
    return schemeMatch[1];
  }

  // Hosted web share link: https://s.riderlens.app/<id> or /s/<id>
  const httpsMatch = trimmed.match(/^https?:\/\/s\.riderlens\.app\/(?:s\/)?([A-Za-z0-9_-]+)(?:[/?#]|$)/i);
  if (httpsMatch && SHARE_ID_PATTERN.test(httpsMatch[1])) {
    return httpsMatch[1];
  }

  return null;
}

function isSafeHttpsUrl(value: unknown): value is string {
  return typeof value === "string" && /^https?:\/\/[^\s]+$/i.test(value);
}

export function validateSharedManifest(raw: unknown): SharedJumpManifest {
  if (!raw || typeof raw !== "object") {
    throw new Error("Invalid shared jump data.");
  }
  const obj = raw as Record<string, unknown>;
  const shareId = typeof obj.shareId === "string" ? obj.shareId.trim() : "";
  if (!SHARE_ID_PATTERN.test(shareId)) {
    throw new Error("Invalid share ID.");
  }
  const urlsRaw = obj.urls;
  if (!urlsRaw || typeof urlsRaw !== "object") {
    throw new Error("Shared jump is missing media links.");
  }
  const urls = urlsRaw as Record<string, unknown>;
  if (!isSafeHttpsUrl(urls.clean) || !isSafeHttpsUrl(urls.poster)) {
    throw new Error("Shared jump media links are incomplete.");
  }
  const skillRaw = typeof obj.skillType === "string" ? (obj.skillType as SkillType) : "regular_jump";
  const skillType: SkillType = VALID_SKILLS.has(skillRaw) ? skillRaw : "regular_jump";
  const durationSeconds =
    typeof obj.durationSeconds === "number" && Number.isFinite(obj.durationSeconds) && obj.durationSeconds > 0
      ? obj.durationSeconds
      : 2;

  return {
    schemaVersion: typeof obj.schemaVersion === "number" ? obj.schemaVersion : 1,
    shareId,
    createdAt: typeof obj.createdAt === "string" ? obj.createdAt : undefined,
    skillType,
    durationSeconds,
    sharedByName: typeof obj.sharedByName === "string" && obj.sharedByName.trim() ? obj.sharedByName.trim().slice(0, 40) : undefined,
    flight: obj.flight && typeof obj.flight === "object" ? (obj.flight as FlightEstimate) : undefined,
    events: Array.isArray(obj.events) ? (obj.events as CaptureEvent[]) : [],
    urls: {
      clean: urls.clean,
      skeleton: isSafeHttpsUrl(urls.skeleton) ? urls.skeleton : undefined,
      poster: urls.poster,
      detail: isSafeHttpsUrl(urls.detail) ? urls.detail : undefined,
      playback: isSafeHttpsUrl(urls.playback) ? urls.playback : urls.clean
    }
  };
}

export async function fetchSharedJumpManifest(shareId: string): Promise<SharedJumpManifest> {
  if (!SHARE_ID_PATTERN.test(shareId)) {
    throw new Error("Invalid share link.");
  }

  const origins = Array.from(
    new Set([
      SHARE_PAGE_ORIGIN,
      ...getWorkerUrlCandidates().map((url) => url.replace(/\/$/, ""))
    ])
  );

  let lastError: unknown;
  for (const origin of origins) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const response = await fetch(`${origin}/s/${shareId}/manifest.json`, {
        method: "GET",
        signal: controller.signal
      });
      if (response.status === 404) {
        throw new Error("This shared jump is no longer available.");
      }
      if (!response.ok) {
        throw new Error(`Could not load shared jump (${response.status}).`);
      }
      return validateSharedManifest(await response.json());
    } catch (error) {
      lastError = error;
      if (error instanceof Error && error.message.includes("no longer available")) {
        throw error;
      }
    } finally {
      clearTimeout(timeout);
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Could not reach RiderLens to load this jump.");
}

async function downloadFile(url: string, destination: string): Promise<string> {
  const result = await FileSystem.downloadAsync(url, destination);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`Failed to download shared media (${result.status}).`);
  }
  const info = await FileSystem.getInfoAsync(destination);
  if (!info.exists || ("size" in info && typeof info.size === "number" && info.size === 0)) {
    throw new Error("Downloaded file was empty.");
  }
  return result.uri;
}

/** Download a shared jump's assets into an isolated local attempt folder so
 * it plays back 100% offline inside the recipient's RiderLens library. */
export async function importSharedJumpFiles(
  recordId: string,
  manifest: SharedJumpManifest
): Promise<{
  sourceVideoUri: string;
  clipUri: string;
  skeletonClipUri?: string;
  posterUri: string;
  detailUri?: string;
}> {
  if (!FileSystem.documentDirectory) {
    throw new Error("Local storage is unavailable on this device.");
  }
  const directory = `${FileSystem.documentDirectory}riderlens/records/${recordId}/attempts/import/${createId("payload")}/`;
  await FileSystem.makeDirectoryAsync(directory, { intermediates: true });

  try {
    const clipUri = await downloadFile(manifest.urls.clean, `${directory}clip.mp4`);
    const posterUri = await downloadFile(manifest.urls.poster, `${directory}poster.jpg`);
    const skeletonClipUri = manifest.urls.skeleton
      ? await downloadFile(manifest.urls.skeleton, `${directory}skeleton.mp4`)
      : undefined;
    const detailUri = manifest.urls.detail
      ? await downloadFile(manifest.urls.detail, `${directory}detail.json`)
      : undefined;

    if (detailUri) {
      // Verify detail.json is valid JSON with filmstrip/series arrays before committing.
      const raw = await FileSystem.readAsStringAsync(detailUri);
      const parsed = JSON.parse(raw) as { series?: unknown; filmstrip?: unknown };
      if (!Array.isArray(parsed.series) || !Array.isArray(parsed.filmstrip)) {
        throw new Error("Shared jump frame data was invalid.");
      }
    }

    return {
      sourceVideoUri: clipUri,
      clipUri,
      skeletonClipUri,
      posterUri,
      detailUri
    };
  } catch (error) {
    await FileSystem.deleteAsync(directory, { idempotent: true }).catch(() => undefined);
    throw error;
  }
}
