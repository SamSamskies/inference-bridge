/** User preferences for chat generation, independent of permission scopes. */

/** @typedef {"page" | import("./providers/types.js").ReasoningEffort} ChatReasoningEffort */
/** @typedef {"global" | ChatReasoningEffort} SiteChatReasoningEffort */
/** @typedef {"global" | import("./providers/types.js").ReasoningEffort} BuiltInChatReasoningEffort */
const REASONING_EFFORTS = new Set([
  "auto", "none", "low", "medium", "high", "xhigh",
]);
const CHAT_REASONING_EFFORTS = new Set([
  "page", ...REASONING_EFFORTS,
]);

/** @param {unknown} value @returns {ChatReasoningEffort} */
export function normalizeChatReasoningEffort(value) {
  return CHAT_REASONING_EFFORTS.has(value)
    ? /** @type {ChatReasoningEffort} */ (value)
    : "page";
}

/** @param {unknown} value @returns {SiteChatReasoningEffort} */
export function normalizeSiteChatReasoningEffort(value) {
  return CHAT_REASONING_EFFORTS.has(value)
    ? /** @type {ChatReasoningEffort} */ (value)
    : "global";
}

/** @param {unknown} value @returns {BuiltInChatReasoningEffort} */
export function normalizeBuiltInChatReasoningEffort(value) {
  return REASONING_EFFORTS.has(value)
    ? /** @type {import("./providers/types.js").ReasoningEffort} */ (value)
    : "global";
}

/**
 * Resolve the effective effort shown and applied in built-in chat.
 * @param {unknown} preference
 * @param {unknown} globalPreference
 * @returns {import("./providers/types.js").ReasoningEffort}
 */
export function resolveBuiltInChatReasoningEffort(preference, globalPreference) {
  const chat = normalizeBuiltInChatReasoningEffort(preference);
  if (chat !== "global") return chat;
  const global = normalizeChatReasoningEffort(globalPreference);
  return global === "page" ? "auto" : global;
}

/**
 * Apply the user override after page validation and permission approval.
 * `page` preserves the request, including omission; `auto` overrides a page's
 * explicit effort with the provider/model default via the existing adapters.
 * @param {import("./providers/types.js").InferenceOptions | undefined} options
 * @param {ChatReasoningEffort} preference
 * @param {SiteChatReasoningEffort} [sitePreference]
 * @returns {import("./providers/types.js").InferenceOptions | undefined}
 */
export function applyChatReasoningEffort(options, preference, sitePreference = "global") {
  const site = normalizeSiteChatReasoningEffort(sitePreference);
  const effort = site === "global" ? normalizeChatReasoningEffort(preference) : site;
  return effort === "page" ? options : { ...options, reasoningEffort: effort };
}
