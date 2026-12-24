import { describe, expect, it, vi } from "vitest";

const fsMock = vi.hoisted(() => ({
  documentDirectory: "file:///documents/",
  makeDirectoryAsync: vi.fn(async () => undefined),
  downloadAsync: vi.fn(),
  getInfoAsync: vi.fn(),
  readAsStringAsync: vi.fn(),
  deleteAsync: vi.fn(async () => undefined)
}));

vi.mock("expo-file-system/legacy", () => fsMock);
vi.mock("../src/services/analysisWorker", () => ({
  getWorkerUrlCandidates: () => []
}));

import { importSharedJumpFiles, parseShareIdFromUrl, validateSharedManifest } from "../src/services/sharedImport";

describe("parseShareIdFromUrl", () => {
  it("parses custom scheme deep links", () => {
    expect(parseShareIdFromUrl("riderlens://s/AbCdEf1234567890")).toBe("AbCdEf1234567890");
    expect(parseShareIdFromUrl("riderlens://share/AbCdEf_123456-78?utm=qr")).toBe("AbCdEf_123456-78");
  });

  it("parses hosted s.riderlens.app share URLs", () => {
    expect(parseShareIdFromUrl("https://s.riderlens.app/AbCdEf1234567890")).toBe("AbCdEf1234567890");
    expect(parseShareIdFromUrl("https://s.riderlens.app/s/AbCdEf1234567890/")).toBe("AbCdEf1234567890");
  });

  it("rejects unrelated domains, invalid characters, and short IDs", () => {
    expect(parseShareIdFromUrl("https://riderlens.app/privacy")).toBeNull();
    expect(parseShareIdFromUrl("https://s.riderlens.app/short")).toBeNull();
    expect(parseShareIdFromUrl("riderlens://s/../../../etc")).toBeNull();
    expect(parseShareIdFromUrl("")).toBeNull();
  });
});

describe("validateSharedManifest", () => {
  it("accepts a valid enriched share manifest", () => {
    const manifest = validateSharedManifest({
      schemaVersion: 1,
      shareId: "AbCdEf1234567890",
      skillType: "regular_jump",
      durationSeconds: 2.6,
      sharedByName: "António",
      events: [{ name: "takeoff", time_seconds: 1.1, why: "left lip" }],
      urls: {
        clean: "https://example.supabase.co/storage/v1/object/public/shares/AbCdEf1234567890/clean.mp4",
        skeleton: "https://example.supabase.co/storage/v1/object/public/shares/AbCdEf1234567890/skeleton.mp4",
        poster: "https://example.supabase.co/storage/v1/object/public/shares/AbCdEf1234567890/poster.jpg",
        detail: "https://example.supabase.co/storage/v1/object/public/shares/AbCdEf1234567890/detail.json",
        playback: "https://example.supabase.co/storage/v1/object/public/shares/AbCdEf1234567890/skeleton.mp4"
      }
    });

    expect(manifest.shareId).toBe("AbCdEf1234567890");
    expect(manifest.sharedByName).toBe("António");
    expect(manifest.urls.detail).toContain("detail.json");
  });

  it("rejects unsafe or incomplete media URLs", () => {
    expect(() =>
      validateSharedManifest({
        shareId: "AbCdEf1234567890",
        urls: { clean: "file:///etc/passwd", poster: "https://example.com/poster.jpg" }
      })
    ).toThrow(/incomplete/i);
  });
});

describe("importSharedJumpFiles", () => {
  it("cleans up its staging folder if any asset fails to download", async () => {
    fsMock.downloadAsync
      .mockResolvedValueOnce({ status: 200, uri: "file:///documents/clip.mp4" })
      .mockResolvedValueOnce({ status: 500, uri: "file:///documents/poster.jpg" });
    fsMock.getInfoAsync.mockResolvedValue({ exists: true, size: 1234 });

    const manifest = validateSharedManifest({
      schemaVersion: 1,
      shareId: "AbCdEf1234567890",
      durationSeconds: 2.5,
      urls: {
        clean: "https://example.com/clean.mp4",
        poster: "https://example.com/poster.jpg",
        playback: "https://example.com/clean.mp4"
      }
    });

    await expect(importSharedJumpFiles("record-1", manifest)).rejects.toThrow(/500/);
    expect(fsMock.deleteAsync).toHaveBeenCalledWith(
      expect.stringContaining("riderlens/records/record-1/attempts/import/"),
      { idempotent: true }
    );
  });
});
