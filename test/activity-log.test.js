import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import {
  ACTIVITY_LOG_STORAGE_KEY,
  MAX_ACTIVITY_LOG_ENTRIES,
  MAX_ACTIVITY_TIMESTAMP,
  appendActivityEntry,
  boundActivityLog,
  clearActivityLog,
  getActivityLog,
  normalizeActivityEntry,
  normalizeActivityUsage,
  sanitizeErrorCode,
} from "../src/activity-log.js";
import { SettingsStorageError } from "../src/storage-errors.js";

const mock = installChromeMock();

beforeEach(() => mock.reset());
afterEach(() => vi.restoreAllMocks());

describe("activity log normalization and privacy", () => {
  it("strips prompt, response, audio, API key, and raw error fields", () => {
    const normalized = normalizeActivityEntry({
      id: "stream_1",
      timestamp: 1000,
      origin: "https://app.example",
      method: "chat",
      providerId: "openai",
      providerLabel: "OpenAI",
      model: "gpt-6-luna",
      outcome: "ok",
      usage: { inputTokens: 12, outputTokens: 34, extraField: 99 },
      prompt: "secret prompt",
      messages: [{ role: "user", content: "secret message" }],
      response: "secret response",
      text: "secret text",
      state: { private: true },
      answers: { q: { type: "noul", noul: 0.9 } },
      transcript: { text: "secret audio transcript" },
      audio: "base64-audio",
      apiKey: "sk-secret",
      errorMessage: "raw error text",
      errorCode: "should_be_omitted_for_ok",
    });

    expect(normalized).toEqual({
      id: "stream_1",
      timestamp: 1000,
      origin: "https://app.example",
      method: "chat",
      providerId: "openai",
      providerLabel: "OpenAI",
      model: "gpt-6-luna",
      usage: { inputTokens: 12, outputTokens: 34 },
      outcome: "ok",
    });
  });

  it("sanitizes error codes and omits arbitrary error messages", () => {
    expect(sanitizeErrorCode("rate_limit_exceeded")).toBe("rate_limit_exceeded");
    expect(sanitizeErrorCode("Bad key: sk-secret")).toBe("provider_error");
    expect(sanitizeErrorCode("x".repeat(65))).toBe("provider_error");
    expect(sanitizeErrorCode(undefined)).toBe("provider_error");

    expect(
      normalizeActivityEntry({
        timestamp: 2000,
        origin: "https://app.example",
        method: "decide",
        outcome: "error",
        errorCode: "API key sk-secret rejected",
      }),
    ).toMatchObject({
      outcome: "error",
      errorCode: "provider_error",
    });

    expect(
      normalizeActivityEntry({
        timestamp: 2000,
        origin: "https://app.example",
        method: "transcribe",
        outcome: "denied",
      }),
    ).toMatchObject({ outcome: "denied", errorCode: "permission_denied" });

    expect(
      normalizeActivityEntry({
        timestamp: 2000,
        origin: "https://app.example",
        method: "synthesize",
        outcome: "aborted",
      }),
    ).toMatchObject({ outcome: "aborted", errorCode: "aborted" });
  });

  it("rejects invalid origins, methods, outcomes, and timestamps", () => {
    const base = {
      timestamp: 1000,
      origin: "https://app.example",
      method: "chat",
      outcome: "ok",
    };
    expect(normalizeActivityEntry({ ...base, origin: "null" })).toBeNull();
    expect(normalizeActivityEntry({ ...base, origin: "file:///etc/passwd" })).toBeNull();
    expect(normalizeActivityEntry({ ...base, origin: "" })).toBeNull();
    expect(normalizeActivityEntry({ ...base, origin: "https://app.example/path" })).toBeNull();
    expect(normalizeActivityEntry({ ...base, origin: "not-a-url" })).toBeNull();
    expect(normalizeActivityEntry({ ...base, method: "embeddings" })).toBeNull();
    expect(normalizeActivityEntry({ ...base, outcome: "unknown" })).toBeNull();
    expect(normalizeActivityEntry({ ...base, timestamp: -1 })).toBeNull();
    expect(normalizeActivityEntry({ ...base, timestamp: NaN })).toBeNull();
    expect(normalizeActivityEntry({ ...base, timestamp: 1e20 })).toBeNull();
    expect(normalizeActivityEntry({ ...base, timestamp: MAX_ACTIVITY_TIMESTAMP + 1 })).toBeNull();
    expect(normalizeActivityEntry({ ...base, timestamp: MAX_ACTIVITY_TIMESTAMP })).not.toBeNull();
  });

  it("preserves valid origins longer than 256 characters and prunes out-of-range timestamps", async () => {
    const longOrigin = `https://${"a".repeat(63)}.${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(61)}:8443`;
    expect(longOrigin.length).toBeGreaterThan(256);

    const normalized = normalizeActivityEntry({
      timestamp: 1000,
      origin: longOrigin,
      method: "chat",
      outcome: "ok",
    });
    expect(normalized?.origin).toBe(longOrigin);

    mock.store.set(ACTIVITY_LOG_STORAGE_KEY, [
      { id: "bad-ts", timestamp: 1e20, origin: "https://app.example", method: "chat", outcome: "ok" },
      { id: "good-long", timestamp: 2000, origin: longOrigin, method: "chat", outcome: "ok" },
    ]);
    const entries = await getActivityLog();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ id: "good-long", origin: longOrigin });
  });

  it("keeps only valid non-negative finite usage metrics", () => {
    expect(normalizeActivityUsage({ inputTokens: 0, outputTokens: -5, inputSeconds: 2.5, outputSeconds: NaN, inputCharacters: "10" })).toEqual({
      inputTokens: 0,
      inputSeconds: 2.5,
    });
    expect(normalizeActivityUsage({ inputTokens: -1, extra: 5 })).toBeUndefined();
    expect(normalizeActivityUsage(null)).toBeUndefined();
  });
});

describe("activity log bounding and persistence", () => {
  it("caps stored entries to MAX_ACTIVITY_LOG_ENTRIES newest-first", async () => {
    const existing = Array.from({ length: MAX_ACTIVITY_LOG_ENTRIES + 5 }, (_, i) => ({
      id: `e_${i}`,
      timestamp: i + 1,
      origin: "https://app.example",
      method: "chat",
      outcome: "ok",
    }));
    expect(boundActivityLog(existing)).toHaveLength(MAX_ACTIVITY_LOG_ENTRIES);

    mock.store.set(ACTIVITY_LOG_STORAGE_KEY, existing);
    const pruned = await getActivityLog();
    expect(pruned).toHaveLength(MAX_ACTIVITY_LOG_ENTRIES);
    expect(pruned[0].id).toBe(`e_${MAX_ACTIVITY_LOG_ENTRIES + 4}`);
    expect(pruned.at(-1).id).toBe("e_5");
    expect(mock.store.get(ACTIVITY_LOG_STORAGE_KEY)).toHaveLength(MAX_ACTIVITY_LOG_ENTRIES);

    await appendActivityEntry({
      id: "newest",
      timestamp: MAX_ACTIVITY_LOG_ENTRIES + 100,
      origin: "https://new.example",
      method: "decide",
      outcome: "ok",
    });
    const after = await getActivityLog();
    expect(after).toHaveLength(MAX_ACTIVITY_LOG_ENTRIES);
    expect(after[0].id).toBe("newest");
    expect(after.at(-1).id).toBe("e_6");
  });

  it("serializes concurrent appends without dropping entries", async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        appendActivityEntry({
          id: `concurrent_${i}`,
          timestamp: 1000 + i,
          origin: "https://app.example",
          method: "chat",
          outcome: "ok",
        }),
      ),
    );
    const log = await getActivityLog();
    expect(log).toHaveLength(20);
    expect(new Set(log.map((e) => e.id)).size).toBe(20);
  });

  it("tolerates read-side prune failures, soft-fails appends, and throws on clear failures", async () => {
    const oversized = Array.from({ length: MAX_ACTIVITY_LOG_ENTRIES + 2 }, (_, i) => ({
      id: `e_${i}`,
      timestamp: i + 1,
      origin: "https://app.example",
      method: "chat",
      outcome: "ok",
    }));
    mock.store.set(ACTIVITY_LOG_STORAGE_KEY, oversized);
    vi.spyOn(chrome.storage.local, "set").mockRejectedValueOnce(new Error("disk full"));
    const read = await getActivityLog();
    expect(read).toHaveLength(MAX_ACTIVITY_LOG_ENTRIES);

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(chrome.storage.local, "set").mockRejectedValueOnce(new Error("quota"));
    await expect(
      appendActivityEntry({
        id: "lost",
        timestamp: 999999,
        origin: "https://app.example",
        method: "chat",
        outcome: "ok",
      }),
    ).resolves.toBe(false);
    expect(warn).toHaveBeenCalled();

    vi.spyOn(chrome.storage.local, "remove").mockRejectedValueOnce(new Error("disk error"));
    const clearError = await clearActivityLog().catch((error) => error);
    expect(clearError).toBeInstanceOf(SettingsStorageError);
    expect(clearError.code).toBe("unavailable");
    expect(clearError.message).toContain("Could not clear activity log");
    expect(clearError.message).not.toMatch(/settings or site permissions|disk error/i);

    vi.restoreAllMocks();
    await clearActivityLog();
    expect(await getActivityLog()).toEqual([]);
  });
});
