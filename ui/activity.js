/**
 * Pure formatting and filtering helpers for the Options Activity tab.
 */

const METHOD_LABELS = Object.freeze({
  chat: "Chat",
  decide: "Decisions",
  transcribe: "Transcribe",
  synthesize: "Synthesize",
});

/**
 * @param {string} method
 * @returns {string}
 */
export function formatActivityMethod(method) {
  return METHOD_LABELS[method] || method || "Request";
}

/**
 * @param {{ outcome?: string, errorCode?: string }} entry
 * @returns {{ label: string, tone: "ok" | "err" | "muted" }}
 */
export function formatActivityOutcome(entry) {
  if (entry?.outcome === "ok") return { label: "OK", tone: "ok" };
  if (entry?.outcome === "denied") return { label: "Denied", tone: "muted" };
  if (entry?.outcome === "aborted") return { label: "Stopped", tone: "muted" };
  return { label: entry?.errorCode || "error", tone: "err" };
}

/**
 * Format reported usage metrics into a compact single-line summary.
 * @param {import("../src/activity-log.js").ActivityUsage | undefined} usage
 * @returns {string}
 */
export function formatActivityUsage(usage) {
  if (!usage || typeof usage !== "object") return "";
  const parts = [];
  const hasIn = typeof usage.inputTokens === "number" && Number.isFinite(usage.inputTokens);
  const hasOut = typeof usage.outputTokens === "number" && Number.isFinite(usage.outputTokens);
  if (hasIn && hasOut) {
    parts.push(
      `${usage.inputTokens.toLocaleString()} in / ${usage.outputTokens.toLocaleString()} out tokens`,
    );
  } else if (hasIn) {
    parts.push(`${usage.inputTokens.toLocaleString()} in tokens`);
  } else if (hasOut) {
    parts.push(`${usage.outputTokens.toLocaleString()} out tokens`);
  }
  if (typeof usage.inputSeconds === "number" && Number.isFinite(usage.inputSeconds)) {
    parts.push(`${Number(usage.inputSeconds.toFixed(1))}s input audio`);
  }
  if (typeof usage.inputCharacters === "number" && Number.isFinite(usage.inputCharacters)) {
    parts.push(`${usage.inputCharacters.toLocaleString()} chars`);
  }
  if (typeof usage.outputSeconds === "number" && Number.isFinite(usage.outputSeconds)) {
    parts.push(`${Number(usage.outputSeconds.toFixed(1))}s output audio`);
  }
  return parts.join(" · ");
}

/**
 * Format a millisecond epoch timestamp as an ISO string for <time datetime>.
 * Returns "" for invalid or out-of-range Date values instead of throwing.
 * @param {number} timestamp
 * @returns {string}
 */
export function formatActivityDateTimeAttr(timestamp) {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return "";
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

/**
 * Format a millisecond epoch timestamp for compact display.
 * @param {number} timestamp
 * @returns {string}
 */
export function formatActivityTimestamp(timestamp) {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return "";
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

/**
 * Return sorted unique origins present in activity entries.
 * @param {Array<{ origin?: string }>} entries
 * @returns {string[]}
 */
export function listActivityOrigins(entries) {
  if (!Array.isArray(entries)) return [];
  const origins = new Set();
  for (const entry of entries) {
    if (typeof entry?.origin === "string" && entry.origin) {
      origins.add(entry.origin);
    }
  }
  return Array.from(origins).sort((a, b) => a.localeCompare(b));
}

/**
 * Filter activity entries by exact origin; empty origin returns all entries.
 * @template {{ origin?: string }} T
 * @param {T[]} entries
 * @param {string} origin
 * @returns {T[]}
 */
export function filterActivityEntries(entries, origin) {
  if (!Array.isArray(entries)) return [];
  if (!origin) return entries;
  return entries.filter((entry) => entry?.origin === origin);
}
