/**
 * Bounded, metadata-only local activity / usage log stored in chrome.storage.local.
 * Never persists prompt, response, state, answers, transcript, audio, API keys,
 * or raw error messages.
 */

import { ensureTrustedStorageAccess } from "./storage-access.js";
import { SettingsStorageError } from "./storage-errors.js";
import { isValidOrigin } from "./validate.js";

export const ACTIVITY_LOG_STORAGE_KEY = "activityLog";
export const ACTIVITY_LOG_LOCK = "inference-bridge:activity-log";
export const MAX_ACTIVITY_LOG_ENTRIES = 100;
export const MAX_ACTIVITY_TIMESTAMP = 8_640_000_000_000_000;
export const MAX_ACTIVITY_ORIGIN_LENGTH = 512;

const ACTIVITY_METHODS = new Set(["chat", "decide", "transcribe", "synthesize"]);
const ACTIVITY_OUTCOMES = new Set(["ok", "error", "aborted", "denied"]);
const USAGE_KEYS = /** @type {const} */ ([
  "inputTokens",
  "outputTokens",
  "inputSeconds",
  "inputCharacters",
  "outputSeconds",
]);

/**
 * @typedef {"chat" | "decide" | "transcribe" | "synthesize"} ActivityMethod
 * @typedef {"ok" | "error" | "aborted" | "denied"} ActivityOutcome
 * @typedef {{
 *   inputTokens?: number,
 *   outputTokens?: number,
 *   inputSeconds?: number,
 *   inputCharacters?: number,
 *   outputSeconds?: number,
 * }} ActivityUsage
 * @typedef {{
 *   id: string,
 *   timestamp: number,
 *   origin: string,
 *   method: ActivityMethod,
 *   providerId?: string,
 *   providerLabel?: string,
 *   model?: string,
 *   usage?: ActivityUsage,
 *   outcome: ActivityOutcome,
 *   errorCode?: string,
 * }} ActivityEntry
 */

/**
 * Trim and bound an optional string field.
 * @param {unknown} value
 * @param {number} maxLength
 * @returns {string | undefined}
 */
function sanitizeString(value, maxLength) {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.slice(0, maxLength);
}

/**
 * Keep only whitelisted non-negative finite numeric usage metrics.
 * @param {unknown} usage
 * @returns {ActivityUsage | undefined}
 */
export function normalizeActivityUsage(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) {
    return undefined;
  }
  /** @type {ActivityUsage} */
  const out = {};
  let hasAny = false;
  for (const key of USAGE_KEYS) {
    const value = /** @type {Record<string, unknown>} */ (usage)[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      out[key] = value;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

/**
 * Accept only short identifier-like error codes; never persist raw error text.
 * @param {unknown} code
 * @returns {string}
 */
export function sanitizeErrorCode(code) {
  if (typeof code !== "string") return "provider_error";
  const trimmed = code.trim();
  if (!trimmed || trimmed.length > 64 || !/^[a-z0-9_]+$/i.test(trimmed)) {
    return "provider_error";
  }
  return trimmed;
}

/**
 * Validate and strip an activity entry down to allowlisted metadata fields only.
 * @param {unknown} raw
 * @returns {ActivityEntry | null}
 */
export function normalizeActivityEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const source = /** @type {Record<string, unknown>} */ (raw);

  const rawOrigin = typeof source.origin === "string" ? source.origin.trim() : "";
  if (
    !rawOrigin ||
    rawOrigin.length > MAX_ACTIVITY_ORIGIN_LENGTH ||
    !isValidOrigin(rawOrigin)
  ) {
    return null;
  }
  const origin = rawOrigin;

  const method = source.method;
  if (typeof method !== "string" || !ACTIVITY_METHODS.has(method)) {
    return null;
  }

  const outcome = source.outcome;
  if (typeof outcome !== "string" || !ACTIVITY_OUTCOMES.has(outcome)) {
    return null;
  }

  const timestamp = source.timestamp;
  if (
    typeof timestamp !== "number" ||
    !Number.isFinite(timestamp) ||
    timestamp < 0 ||
    timestamp > MAX_ACTIVITY_TIMESTAMP
  ) {
    return null;
  }

  const id =
    sanitizeString(source.id, 128) || `${timestamp}-${origin}-${method}`;
  const providerId = sanitizeString(source.providerId, 128);
  const providerLabel = sanitizeString(source.providerLabel, 128);
  const model = sanitizeString(source.model, 256);
  const usage = normalizeActivityUsage(source.usage);

  /** @type {ActivityEntry} */
  const entry = {
    id,
    timestamp,
    origin,
    method: /** @type {ActivityMethod} */ (method),
    outcome: /** @type {ActivityOutcome} */ (outcome),
  };

  if (providerId) entry.providerId = providerId;
  if (providerLabel) entry.providerLabel = providerLabel;
  if (model) entry.model = model;
  if (usage) entry.usage = usage;

  if (outcome !== "ok") {
    const fallbackCode =
      outcome === "denied"
        ? "permission_denied"
        : outcome === "aborted"
          ? "aborted"
          : "provider_error";
    entry.errorCode = sanitizeErrorCode(source.errorCode || fallbackCode);
  }

  return entry;
}

/**
 * Normalize, sort newest-first, and cap an activity log array.
 * @param {unknown} entries
 * @param {number} [maxEntries]
 * @returns {ActivityEntry[]}
 */
export function boundActivityLog(entries, maxEntries = MAX_ACTIVITY_LOG_ENTRIES) {
  if (!Array.isArray(entries)) return [];
  /** @type {ActivityEntry[]} */
  const normalized = [];
  for (const item of entries) {
    const entry = normalizeActivityEntry(item);
    if (entry) normalized.push(entry);
  }
  normalized.sort((a, b) => b.timestamp - a.timestamp);
  const limit = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : 0;
  return normalized.slice(0, limit);
}

/**
 * Run a storage callback under the shared activity-log Web Lock.
 * @template Result
 * @param {() => Promise<Result>} operation
 * @returns {Promise<Result>}
 */
async function withActivityLock(operation) {
  await ensureTrustedStorageAccess();
  const locks = globalThis.navigator?.locks;
  if (!locks) {
    throw new Error("Activity log access requires the Web Locks API.");
  }
  return locks.request(ACTIVITY_LOG_LOCK, operation);
}

/**
 * Read the bounded activity log, pruning oversized or malformed stored values best-effort.
 * @returns {Promise<ActivityEntry[]>}
 */
export async function getActivityLog() {
  return withActivityLock(async () => {
    const stored = await chrome.storage.local.get([ACTIVITY_LOG_STORAGE_KEY]);
    const raw = stored[ACTIVITY_LOG_STORAGE_KEY];
    const bounded = boundActivityLog(raw, MAX_ACTIVITY_LOG_ENTRIES);
    if (
      raw !== undefined &&
      (!Array.isArray(raw) || raw.length !== bounded.length)
    ) {
      try {
        await chrome.storage.local.set({ [ACTIVITY_LOG_STORAGE_KEY]: bounded });
      } catch {
        // Best-effort prune on read; keep returning the bounded entries.
      }
    }
    return bounded;
  });
}

/**
 * Append a single metadata-only activity entry. Fails softly so logging errors
 * never interrupt or fail inference requests.
 * @param {unknown} rawEntry
 * @returns {Promise<boolean>} Whether the entry was persisted.
 */
export async function appendActivityEntry(rawEntry) {
  const entry = normalizeActivityEntry(rawEntry);
  if (!entry) return false;
  try {
    return await withActivityLock(async () => {
      const stored = await chrome.storage.local.get([ACTIVITY_LOG_STORAGE_KEY]);
      const existing = Array.isArray(stored[ACTIVITY_LOG_STORAGE_KEY])
        ? stored[ACTIVITY_LOG_STORAGE_KEY]
        : [];
      const next = boundActivityLog([entry, ...existing], MAX_ACTIVITY_LOG_ENTRIES);
      await chrome.storage.local.set({ [ACTIVITY_LOG_STORAGE_KEY]: next });
      return true;
    });
  } catch (error) {
    console.warn("Could not record activity log entry.", error);
    return false;
  }
}

/**
 * Clear all persisted activity log entries.
 * Throws SettingsStorageError on storage failure so Options can report it.
 * @returns {Promise<void>}
 */
export async function clearActivityLog() {
  await withActivityLock(async () => {
    try {
      await chrome.storage.local.remove(ACTIVITY_LOG_STORAGE_KEY);
    } catch {
      throw new SettingsStorageError(
        "Could not clear activity log. Storage may be unavailable; retry the change.",
      );
    }
  });
}
