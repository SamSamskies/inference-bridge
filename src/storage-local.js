/**
 * Storage implementation used only by storage.js, which holds the shared Web
 * Lock for each complete call (including nested reads, migrations and writes).
 * Other modules must import storage.js rather than this unlocked implementation.
 */

import { pruneLastUsed } from "./storage-retention.js";
import { SettingsStorageError } from "./storage-errors.js";

import { OPENAI_MODELS } from "./providers/openai.js";
import { normalizeCompatBaseUrl } from "./host-permissions.js";
import { normalizeChatReasoningEffort, normalizeSiteChatReasoningEffort } from "./chat-options.js";
import { ppqTransferModel, ppqTransferPreview } from "./ppq-transfer.js";
import { isFirefoxBuild, isSafariBuild } from "./runtime-browser.js";
import { normalizeCompatWebSearch } from "./providers/hosted-tools.js";
import { computeSettingsImportPatch } from "./settings-backup.js";

/** Storage promises reject on quota and browser persistence failures. */
async function writeSettings(patch) {
  try {
    await chrome.storage.local.set(patch);
  } catch {
    throw new SettingsStorageError();
  }
}

async function removeSettingsKeys(keys) {
  try {
    await chrome.storage.local.remove(keys);
  } catch {
    throw new SettingsStorageError();
  }
}

/**
 * @typedef {{
 *   allowedAt: number,
 *   providerId?: string,
 *   model?: string,
 *   toolFingerprint?: string,
 *   toolChoiceNone?: boolean,
 *   imageInput?: boolean,
 *   imageOutput?: boolean,
 * }} OriginGrant
 * @typedef {{ blockedAt: number }} OriginBlock
 * @typedef {{ providerId: string, model?: string, usedAt: number }} OriginLastUsed
 * @typedef {{ id: string, name: string, baseUrl: string, webSearch?: import("./providers/hosted-tools.js").CompatWebSearchConfig }} CompatEndpoint
 * @typedef {"decide" | "transcribe" | "synthesize"} ExperimentalOperation
 * @typedef {{ providerId: string, model: string, voice?: string, imageMediaTypes?: string[] }} OperationRoute
 * @typedef {OperationRoute & { allowedAt: number }} OperationGrant
 * @typedef {OperationRoute & { usedAt: number }} OperationLastUsed
 * @typedef {Partial<Record<ExperimentalOperation, OperationRoute>>} OperationDefaults
 * @typedef {Record<string, Partial<Record<ExperimentalOperation, OperationGrant>>>} OperationGrants
 * @typedef {Record<string, Partial<Record<ExperimentalOperation, OperationLastUsed>>>} OperationLastUsedByOrigin
 */

const DEFAULTS = Object.freeze({
  /** @type {Record<string, string>} */
  apiKeys: {},
  defaultProviderId: "openai",
  /** @type {import("./chat-options.js").ChatReasoningEffort} */
  chatReasoningEffort: "page",
  /** Site preferences are independent of access grants; absence inherits global. */
  /** @type {Record<string, import("./chat-options.js").ChatReasoningEffort>} */
  originChatReasoningEfforts: {},
  /** Per-provider remembered models. Active model is defaultModels[defaultProviderId]. */
  /** @type {Readonly<Record<string, string>>} */
  defaultModels: Object.freeze({
    openai: "gpt-6-luna",
    anthropic: "claude-sonnet-5-6",
    gemini: "gemini-helium",
    openrouter: "openrouter/auto",
    ppq: "auto",
  }),
  /** @type {readonly CompatEndpoint[]} */
  compatEndpoints: Object.freeze([]),
  /** @type {Record<string, OriginGrant>} */
  allowedOrigins: {},
  /** @type {Record<string, OriginBlock>} */
  blockedOrigins: {},
  /**
   * Last provider/model chosen in the approval popup per origin.
   * Prefills later prompts; does not skip approval (unlike allowedOrigins).
   * @type {Record<string, OriginLastUsed>}
   */
  originLastUsed: {},
  /** @type {Readonly<OperationDefaults>} */
  operationDefaults: Object.freeze({}),
  /** @type {Readonly<OperationGrants>} */
  operationGrants: Object.freeze({}),
  /** @type {Readonly<OperationLastUsedByOrigin>} */
  operationLastUsed: Object.freeze({}),
});

// Keep retired picker entries recognizable when migrating older preferences.
const OPENAI_MODEL_SET = new Set([
  ...OPENAI_MODELS,
  "gpt-6-sol",
  "gpt-5.6-luna",
  "gpt-5.6-terra",
  "gpt-5.6-sol",
  "gpt-5.4-nano",
  "gpt-5.4-mini",
  "gpt-5.4",
  "gpt-5-nano",
  "gpt-5-mini",
  "gpt-4.1-nano",
  "gpt-4.1-mini",
  "gpt-4.1",
  "gpt-4o-mini",
  "gpt-4o",
]);

/**
 * @param {string} providerId
 * @returns {boolean}
 */
export function isCompatProviderId(providerId) {
  return typeof providerId === "string" && providerId.startsWith("compat:");
}

/**
 * Built-ins omitted from this browser's registry (mirror providers/registry.js).
 * Keep checks here to avoid a storage ↔ registry import cycle.
 * @param {string} providerId
 * @returns {boolean}
 */
export function isUnavailableBuiltInProviderId(providerId) {
  if (providerId === "on-device") return isFirefoxBuild() || isSafariBuild();
  if (providerId === "ollama") return isSafariBuild();
  return false;
}

/**
 * OpenRouter catalog ids are always `org/model`. OpenAI's curated list has no
 * slash. Anthropic ids are `claude-…` without a provider slash. Reject
 * cross-contaminated prefs (e.g. gpt-5.6-luna stored under openrouter after an
 * older single-defaultModel save). Ollama accepts local tags (`gemma4`,
 * `llama3.2:latest`, `user/model`) but not OpenAI curated ids. Named
 * OpenAI-compatible endpoints accept any non-empty model string.
 * @param {string} providerId
 * @param {string} model
 * @returns {boolean}
 */
export function isPlausibleModelForProvider(providerId, model) {
  const trimmed = typeof model === "string" ? model.trim() : "";
  if (!trimmed) return false;
  if (isCompatProviderId(providerId)) return true;
  if (providerId === "openrouter") return trimmed.includes("/");
  if (providerId === "openai") return !trimmed.includes("/");
  if (providerId === "anthropic") {
    return trimmed.startsWith("claude-") && !trimmed.includes("/");
  }
  if (providerId === "gemini") return /^[a-zA-Z0-9._-]+$/.test(trimmed);
  if (providerId === "ollama") return !OPENAI_MODEL_SET.has(trimmed);
  if (providerId === "on-device") return trimmed === "on-device";
  // PayPerQ `:online` always enables provider-side search, outside the
  // web_search approval boundary; the adapter rejects it at request time.
  if (providerId === "ppq") {
    return !trimmed.split(":").slice(1).some((s) => s.toLowerCase() === "online");
  }
  return true;
}

/**
 * Legacy grants / settings without a providerId are treated as OpenAI.
 * @param {string | undefined} providerId
 * @returns {string}
 */
export function normalizeProviderId(providerId) {
  return typeof providerId === "string" && providerId.trim()
    ? providerId.trim()
    : DEFAULTS.defaultProviderId;
}

/**
 * True when a saved API key has non-whitespace content.
 * Whitespace-only values are treated as missing (same as streaming).
 * @param {unknown} apiKey
 * @returns {boolean}
 */
export function hasStoredApiKey(apiKey) {
  return typeof apiKey === "string" && apiKey.trim().length > 0;
}

/**
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function normalizeStringMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (hasStoredApiKey(entry)) {
      out[key] = /** @type {string} */ (entry).trim();
    }
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function normalizeApiKeys(value) {
  return normalizeStringMap(value);
}

/**
 * @param {unknown} value
 * @returns {Record<string, OriginLastUsed>}
 */
function normalizeOriginLastUsed(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  /** @type {Record<string, OriginLastUsed>} */
  const out = {};
  for (const [origin, entry] of Object.entries(value)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const providerId = normalizeProviderId(
      typeof /** @type {{ providerId?: unknown }} */ (entry).providerId === "string"
        ? /** @type {{ providerId: string }} */ (entry).providerId
        : undefined
    );
    const modelRaw = /** @type {{ model?: unknown }} */ (entry).model;
    const model =
      typeof modelRaw === "string" && modelRaw.trim() ? modelRaw.trim() : undefined;
    const usedAtRaw = /** @type {{ usedAt?: unknown }} */ (entry).usedAt;
    const usedAt =
      typeof usedAtRaw === "number" && Number.isFinite(usedAtRaw) ? usedAtRaw : 0;
    out[origin] = { providerId, model, usedAt };
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {value is "transcribe" | "synthesize"}
 */
export function isSpeechOperation(value) {
  return value === "transcribe" || value === "synthesize";
}

/** @param {unknown} value @returns {value is ExperimentalOperation} */
export function isExperimentalOperation(value) {
  return value === "decide" || isSpeechOperation(value);
}

/**
 * Experimental models are operation-scoped and must not be checked against chat
 * catalogs. A synthesis route is incomplete until it includes a voice.
 * @param {unknown} value
 * @param {ExperimentalOperation} operation
 * @returns {OperationRoute | null}
 */
function normalizeOperationRoute(value, operation) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const entry = /** @type {{ providerId?: unknown, model?: unknown, voice?: unknown }} */ (
    value
  );
  const providerId =
    typeof entry.providerId === "string" ? entry.providerId.trim() : "";
  const model = typeof entry.model === "string" ? entry.model.trim() : "";
  const voice = typeof entry.voice === "string" ? entry.voice.trim() : "";
  if (!providerId || !model || (operation === "synthesize" && !voice)) {
    return null;
  }
  return {
    providerId,
    model,
    ...(operation === "synthesize" ? { voice } : {}),
    ...(operation === "decide" && Array.isArray(value.imageMediaTypes) && value.imageMediaTypes.length && value.imageMediaTypes.length <= 3 &&
      Array.from(value.imageMediaTypes).every((type) => ["image/jpeg", "image/png", "image/webp"].includes(type))
      ? { imageMediaTypes: [...new Set(value.imageMediaTypes)].sort() } : {}),
  };
}

/**
 * @param {unknown} value
 * @returns {OperationDefaults}
 */
function normalizeOperationDefaults(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  /** @type {OperationDefaults} */
  const out = {};
  for (const operation of /** @type {const} */ ([
    "decide",
    "transcribe",
    "synthesize",
  ])) {
    const route = normalizeOperationRoute(
      /** @type {Record<string, unknown>} */ (value)[operation],
      operation
    );
    if (route) out[operation] = route;
  }
  return out;
}

/**
 * @param {unknown} value
 * @param {"allowedAt" | "usedAt"} timestampKey
 * @returns {OperationGrants | OperationLastUsedByOrigin}
 */
function normalizeOperationOriginMap(value, timestampKey) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  /** @type {Record<string, Record<string, unknown>>} */
  const out = {};
  for (const [origin, operations] of Object.entries(value)) {
    if (
      !isPersistableOriginKey(origin) ||
      !operations ||
      typeof operations !== "object" ||
      Array.isArray(operations)
    ) {
      continue;
    }
    /** @type {Record<string, unknown>} */
    const normalized = {};
    for (const operation of /** @type {const} */ ([
      "decide",
      "transcribe",
      "synthesize",
    ])) {
      const raw = /** @type {Record<string, unknown>} */ (operations)[
        operation
      ];
      const route = normalizeOperationRoute(raw, operation);
      if (!route || !raw || typeof raw !== "object") continue;
      const timestamp = /** @type {Record<string, unknown>} */ (raw)[
        timestampKey
      ];
      normalized[operation] = {
        ...route,
        [timestampKey]:
          typeof timestamp === "number" && Number.isFinite(timestamp)
            ? timestamp
            : 0,
      };
    }
    if (Object.keys(normalized).length > 0) out[origin] = normalized;
  }
  return /** @type {OperationGrants | OperationLastUsedByOrigin} */ (out);
}

/**
 * @param {unknown} value
 * @returns {CompatEndpoint[]}
 */
export function normalizeCompatEndpoints(value) {
  if (!Array.isArray(value)) return [];
  /** @type {CompatEndpoint[]} */
  const out = [];
  const seen = new Set();
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const idRaw = /** @type {{ id?: unknown }} */ (entry).id;
    const nameRaw = /** @type {{ name?: unknown }} */ (entry).name;
    const baseRaw = /** @type {{ baseUrl?: unknown }} */ (entry).baseUrl;
    const id = typeof idRaw === "string" ? idRaw.trim() : "";
    const name = typeof nameRaw === "string" ? nameRaw.trim() : "";
    if (!isCompatProviderId(id) || !name || seen.has(id)) continue;
    const baseUrl = normalizeCompatBaseUrl(baseRaw);
    if (!baseUrl) continue;
    seen.add(id);
    const webSearch = normalizeCompatWebSearch(
      /** @type {{ webSearch?: unknown }} */ (entry).webSearch
    );
    out.push(webSearch ? { id, name, baseUrl, webSearch } : { id, name, baseUrl });
  }
  return out;
}

/**
 * Safari optional hosts are HTTPS-only. Drop HTTP/loopback compat endpoints
 * that can never receive host permission (e.g. synced from Chrome).
 * @param {CompatEndpoint[]} endpoints
 * @returns {CompatEndpoint[]}
 */
export function compatEndpointsForBrowser(endpoints) {
  if (!isSafariBuild()) return endpoints;
  return endpoints.filter((endpoint) => {
    try {
      return new URL(endpoint.baseUrl).protocol === "https:";
    } catch {
      return false;
    }
  });
}

/**
 * @returns {Promise<{
 *   apiKeys: Record<string, string>,
 *   defaultProviderId: string,
 *   chatReasoningEffort: import("./chat-options.js").ChatReasoningEffort,
 *   originChatReasoningEfforts: Record<string, import("./chat-options.js").ChatReasoningEffort>,
 *   defaultModel: string,
 *   defaultModels: Record<string, string>,
 *   compatEndpoints: CompatEndpoint[],
 *   allowedOrigins: Record<string, OriginGrant>,
 *   blockedOrigins: Record<string, OriginBlock>,
 *   originLastUsed: Record<string, OriginLastUsed>,
 *   operationDefaults: OperationDefaults,
 *   operationGrants: OperationGrants,
 *   operationLastUsed: OperationLastUsedByOrigin,
 * }>}
 */
export async function getSettings() {
  // Always read legacy keys even though they are no longer in DEFAULTS, so
  // upgrades can migrate them and remove the retired speech toggle.
  const stored = await chrome.storage.local.get([
    ...Object.keys(DEFAULTS),
    "blockedOrigins",
    "openaiApiKey",
    "defaultModel",
    "experimentalSpeechEnabled",
  ]);
  const allowedOrigins =
    stored.allowedOrigins && typeof stored.allowedOrigins === "object"
      ? /** @type {Record<string, OriginGrant>} */ ({ ...stored.allowedOrigins })
      : {};
  const blockedOrigins =
    stored.blockedOrigins && typeof stored.blockedOrigins === "object"
      ? /** @type {Record<string, OriginBlock>} */ ({ ...stored.blockedOrigins })
      : {};
  const originLastUsed = normalizeOriginLastUsed(stored.originLastUsed);
  const operationDefaults = normalizeOperationDefaults(stored.operationDefaults);
  const operationGrants = /** @type {OperationGrants} */ (
    normalizeOperationOriginMap(stored.operationGrants, "allowedAt")
  );
  const operationLastUsed = /** @type {OperationLastUsedByOrigin} */ (
    normalizeOperationOriginMap(stored.operationLastUsed, "usedAt")
  );
  const compatEndpoints = compatEndpointsForBrowser(
    normalizeCompatEndpoints(stored.compatEndpoints),
  );
  const originChatReasoningEfforts = {};
  if (stored.originChatReasoningEfforts && typeof stored.originChatReasoningEfforts === "object" && !Array.isArray(stored.originChatReasoningEfforts)) {
    for (const [origin, raw] of Object.entries(stored.originChatReasoningEfforts)) {
      const effort = normalizeSiteChatReasoningEffort(raw);
      if (isPersistableOriginKey(origin) && effort !== "global") {
        originChatReasoningEfforts[origin] = effort;
      }
    }
  }
  const compatIds = new Set(compatEndpoints.map((e) => e.id));

  // Drop opaque / file principals if a prior build stored grants under them.
  // Those keys are not stable site identities and must never authorize broadly.
  const hasLegacySpeechToggle = "experimentalSpeechEnabled" in stored;
  let scrubbed = hasLegacySpeechToggle;
  for (const key of Object.keys(allowedOrigins)) {
    if (key === "null" || key === "file://" || key.startsWith("file:")) {
      delete allowedOrigins[key];
      scrubbed = true;
    }
  }
  for (const key of Object.keys(blockedOrigins)) {
    if (key === "null" || key === "file://" || key.startsWith("file:")) {
      delete blockedOrigins[key];
      scrubbed = true;
    }
  }
  for (const key of Object.keys(originLastUsed)) {
    if (key === "null" || key === "file://" || key.startsWith("file:")) {
      delete originLastUsed[key];
      scrubbed = true;
    }
  }
  for (const [raw, normalized] of [
    [stored.operationDefaults, operationDefaults],
    [stored.operationGrants, operationGrants],
    [stored.operationLastUsed, operationLastUsed],
  ]) {
    if (
      raw !== undefined &&
      JSON.stringify(raw) !== JSON.stringify(normalized)
    ) {
      scrubbed = true;
    }
  }

  const apiKeys = normalizeApiKeys(stored.apiKeys);
  const legacyOpenAiKey =
    typeof stored.openaiApiKey === "string" ? stored.openaiApiKey.trim() : "";
  // Migrate once: fold the flat openaiApiKey into the map when openai is unset.
  if (legacyOpenAiKey && !apiKeys.openai) {
    apiKeys.openai = legacyOpenAiKey;
    scrubbed = true;
  }
  const hasLegacyApiKey = Object.prototype.hasOwnProperty.call(stored, "openaiApiKey");
  if (hasLegacyApiKey) {
    scrubbed = true;
  }

  // Drop api keys for deleted compat endpoints and unavailable built-ins.
  for (const key of Object.keys(apiKeys)) {
    if (
      (isCompatProviderId(key) && !compatIds.has(key)) ||
      isUnavailableBuiltInProviderId(key)
    ) {
      delete apiKeys[key];
      scrubbed = true;
    }
  }

  let defaultProviderId = normalizeProviderId(
    typeof stored.defaultProviderId === "string" ? stored.defaultProviderId : undefined
  );
  if (
    (isCompatProviderId(defaultProviderId) && !compatIds.has(defaultProviderId)) ||
    isUnavailableBuiltInProviderId(defaultProviderId)
  ) {
    defaultProviderId = DEFAULTS.defaultProviderId;
    scrubbed = true;
  }

  /** @type {Record<string, string>} */
  let defaultModels = normalizeStringMap(stored.defaultModels);
  const legacyDefaultModel =
    typeof stored.defaultModel === "string" && stored.defaultModel.trim()
      ? stored.defaultModel.trim()
      : "";
  // Fold the legacy flat defaultModel into the per-provider map when missing,
  // but only when the model looks like it belongs to that provider.
  if (
    legacyDefaultModel &&
    !defaultModels[defaultProviderId] &&
    isPlausibleModelForProvider(defaultProviderId, legacyDefaultModel)
  ) {
    defaultModels[defaultProviderId] = legacyDefaultModel;
    scrubbed = true;
  }
  const hasLegacyDefaultModel = Object.prototype.hasOwnProperty.call(
    stored,
    "defaultModel"
  );
  if (hasLegacyDefaultModel) {
    scrubbed = true;
  }

  // Drop cross-provider contamination (e.g. an OpenAI slug under openrouter).
  for (const [providerId, model] of Object.entries(defaultModels)) {
    if (!isPlausibleModelForProvider(providerId, model)) {
      delete defaultModels[providerId];
      scrubbed = true;
      continue;
    }
    if (
      (isCompatProviderId(providerId) && !compatIds.has(providerId)) ||
      isUnavailableBuiltInProviderId(providerId)
    ) {
      delete defaultModels[providerId];
      scrubbed = true;
    }
  }

  // Fresh install / empty map: use baked-in defaults without forcing a storage
  // write until the user saves.
  if (Object.keys(defaultModels).length === 0) {
    defaultModels = { ...DEFAULTS.defaultModels };
  }

  // Never fall across providers (e.g. Ollama must not inherit the OpenAI default).
  const defaultModel =
    defaultModels[defaultProviderId] ||
    DEFAULTS.defaultModels[defaultProviderId] ||
    "";

  // Drop grants / last-used that pointed at deleted compat endpoints or
  // built-ins unavailable in this browser (e.g. local Ollama / On-device on
  // Safari). Do not retarget them to another provider — that would keep
  // always-allow active and could send previously local-only traffic to
  // OpenAI without a new prompt.
  for (const [origin, grant] of Object.entries(allowedOrigins)) {
    const pid = normalizeProviderId(grant?.providerId);
    if (
      (isCompatProviderId(pid) && !compatIds.has(pid)) ||
      isUnavailableBuiltInProviderId(pid)
    ) {
      delete allowedOrigins[origin];
      scrubbed = true;
      continue;
    }
    // A PPQ grant on an unusable model (e.g. :online) can only fail at
    // request time; revoke it so the user is prompted again.
    if (
      pid === "ppq" &&
      typeof grant?.model === "string" &&
      grant.model.trim() &&
      !isPlausibleModelForProvider(pid, grant.model)
    ) {
      delete allowedOrigins[origin];
      scrubbed = true;
    }
  }
  for (const [origin, entry] of Object.entries(originLastUsed)) {
    if (
      (isCompatProviderId(entry.providerId) && !compatIds.has(entry.providerId)) ||
      isUnavailableBuiltInProviderId(entry.providerId)
    ) {
      delete originLastUsed[origin];
      scrubbed = true;
      continue;
    }
    if (
      entry.providerId === "ppq" &&
      entry.model &&
      !isPlausibleModelForProvider(entry.providerId, entry.model)
    ) {
      originLastUsed[origin] = { ...entry, model: undefined };
      scrubbed = true;
    }
  }
  for (const operation of /** @type {const} */ (["decide", "transcribe", "synthesize"])) {
    const route = operationDefaults[operation];
    if (
      route &&
      ((isCompatProviderId(route.providerId) && !compatIds.has(route.providerId)) ||
        isUnavailableBuiltInProviderId(route.providerId))
    ) {
      delete operationDefaults[operation];
      scrubbed = true;
    }
  }
  for (const operationMap of [operationGrants, operationLastUsed]) {
    for (const [origin, operations] of Object.entries(operationMap)) {
      for (const operation of /** @type {const} */ ([
        "decide",
        "transcribe",
        "synthesize",
      ])) {
        const route = operations[operation];
        if (
          route &&
          ((isCompatProviderId(route.providerId) && !compatIds.has(route.providerId)) ||
            isUnavailableBuiltInProviderId(route.providerId))
        ) {
          delete operations[operation];
          scrubbed = true;
        }
      }
      if (Object.keys(operations).length === 0) {
        delete operationMap[origin];
      }
    }
  }

  // Bound existing installations too, under the same shared settings lock.
  // Pruning never examines or expires grants, blocks or explicit preferences.
  const prunedOriginLastUsed = pruneLastUsed(originLastUsed);
  const prunedOperationLastUsed = pruneLastUsed(operationLastUsed, true);

  // Persist normalized compat list when stored data was dirty.
  const storedCompatRaw = stored.compatEndpoints;
  if (
    Array.isArray(storedCompatRaw) &&
    JSON.stringify(storedCompatRaw) !== JSON.stringify(compatEndpoints)
  ) {
    scrubbed = true;
  }

  if (scrubbed) {
    /** @type {Record<string, unknown>} */
    const patch = {
      allowedOrigins,
      blockedOrigins,
      originLastUsed,
      apiKeys,
      defaultModels,
      defaultProviderId,
      compatEndpoints,
      operationDefaults,
      operationGrants,
      operationLastUsed,
    };
    await writeSettings(patch);
    /** @type {string[]} */
    const toRemove = [];
    if (hasLegacyApiKey) toRemove.push("openaiApiKey");
    if (hasLegacyDefaultModel) toRemove.push("defaultModel");
    if (hasLegacySpeechToggle) toRemove.push("experimentalSpeechEnabled");
    if (toRemove.length > 0) {
      await removeSettingsKeys(toRemove);
    }
  } else if (prunedOriginLastUsed || prunedOperationLastUsed) {
    // Last-used maps only prefill prompts. Persist them with a prune-only
    // patch so a full settings rewrite cannot fail a read that is trying to
    // shrink storage. If even that write fails, still return the in-memory
    // prune so Options and inference can load; a later write retries persist.
    /** @type {Record<string, unknown>} */
    const prunePatch = {};
    if (prunedOriginLastUsed) prunePatch.originLastUsed = originLastUsed;
    if (prunedOperationLastUsed) prunePatch.operationLastUsed = operationLastUsed;
    try {
      await writeSettings(prunePatch);
    } catch (error) {
      if (!(error instanceof SettingsStorageError)) throw error;
    }
  }

  return {
    apiKeys,
    defaultProviderId,
    chatReasoningEffort: normalizeChatReasoningEffort(stored.chatReasoningEffort),
    originChatReasoningEfforts,
    defaultModel,
    defaultModels,
    compatEndpoints,
    allowedOrigins,
    blockedOrigins,
    originLastUsed,
    operationDefaults,
    operationGrants,
    operationLastUsed,
  };
}

/**
 * Opaque `"null"` is not a persistable site identity.
 * @param {string} origin
 * @returns {boolean}
 */
function isPersistableOriginKey(origin) {
  return (
    typeof origin === "string" &&
    origin.length > 0 &&
    origin !== "null" &&
    !origin.startsWith("file:")
  );
}

/**
 * @param {Partial<{
 *   apiKeys: Record<string, string>,
 *   defaultProviderId: string,
 *   chatReasoningEffort: import("./chat-options.js").ChatReasoningEffort,
 *   defaultModel: string,
 *   defaultModels: Record<string, string>,
 *   operationDefaults: Partial<Record<ExperimentalOperation, OperationRoute | null>>,
 * }>} patch
 */
export async function saveSettings(patch) {
  const current = await getSettings();
  /** @type {Record<string, unknown>} */
  const next = {};

  if (patch.chatReasoningEffort !== undefined) {
    next.chatReasoningEffort = normalizeChatReasoningEffort(patch.chatReasoningEffort);
  }

  if (patch.apiKeys && typeof patch.apiKeys === "object") {
    /** @type {Record<string, string>} */
    const merged = { ...current.apiKeys };
    for (const [providerId, key] of Object.entries(patch.apiKeys)) {
      if (typeof key !== "string") continue;
      if (hasStoredApiKey(key)) {
        merged[providerId] = key.trim();
      } else {
        delete merged[providerId];
      }
    }
    next.apiKeys = merged;
  }

  const nextProviderId =
    typeof patch.defaultProviderId === "string" && patch.defaultProviderId.trim()
      ? patch.defaultProviderId.trim()
      : current.defaultProviderId;

  /** @type {Record<string, string>} */
  let nextDefaultModels = { ...current.defaultModels };
  let modelsTouched = false;

  if (patch.defaultModels && typeof patch.defaultModels === "object") {
    modelsTouched = true;
    for (const [providerId, model] of Object.entries(patch.defaultModels)) {
      if (typeof model !== "string") continue;
      const trimmed = model.trim();
      if (!trimmed) {
        delete nextDefaultModels[providerId];
      } else if (isPlausibleModelForProvider(providerId, trimmed)) {
        nextDefaultModels[providerId] = trimmed;
      }
      // Implausible non-empty values are ignored so a bad write cannot wipe a
      // previously saved model while the caller still believes save succeeded.
    }
  }

  // Convenience: patch.defaultModel writes the active provider's map entry.
  if (typeof patch.defaultModel === "string" && patch.defaultModel.trim()) {
    const trimmed = patch.defaultModel.trim();
    modelsTouched = true;
    if (isPlausibleModelForProvider(nextProviderId, trimmed)) {
      nextDefaultModels[nextProviderId] = trimmed;
    }
    // else: ignore — do not delete the existing entry
  }

  if (typeof patch.defaultProviderId === "string" && patch.defaultProviderId.trim()) {
    next.defaultProviderId = nextProviderId;
  }

  if (modelsTouched || next.defaultProviderId) {
    next.defaultModels = nextDefaultModels;
  }

  if (
    patch.operationDefaults &&
    typeof patch.operationDefaults === "object" &&
    !Array.isArray(patch.operationDefaults)
  ) {
    const merged = { ...current.operationDefaults };
    for (const operation of /** @type {const} */ ([
      "decide",
      "transcribe",
      "synthesize",
    ])) {
      if (!Object.prototype.hasOwnProperty.call(patch.operationDefaults, operation)) {
        continue;
      }
      const candidate = patch.operationDefaults[operation];
      if (candidate == null) {
        delete merged[operation];
        continue;
      }
      const route = normalizeOperationRoute(candidate, operation);
      if (route) merged[operation] = route;
    }
    next.operationDefaults = merged;
  }

  if (Object.keys(next).length > 0) {
    await writeSettings(next);
    // Drop any leftover flat defaultModel key — the map is the source of truth.
    await removeSettingsKeys("defaultModel");
  }
}

/**
 * @param {string} origin
 * @param {import("./chat-options.js").SiteChatReasoningEffort} preference
 * @returns {Promise<void>}
 */
export async function setOriginChatReasoningEffort(origin, preference) {
  if (!isPersistableOriginKey(origin)) return;
  const { originChatReasoningEfforts } = await getSettings();
  const effort = normalizeSiteChatReasoningEffort(preference);
  if (effort === "global") delete originChatReasoningEfforts[origin];
  else originChatReasoningEfforts[origin] = effort;
  await writeSettings({ originChatReasoningEfforts });
}

/**
 * Replace the full list of named OpenAI-compatible endpoints.
 * Scrubs orphaned api keys / default models / grants via getSettings().
 * @param {unknown} endpoints
 * @returns {Promise<CompatEndpoint[]>}
 */
export async function saveCompatEndpoints(endpoints) {
  const normalized = compatEndpointsForBrowser(normalizeCompatEndpoints(endpoints));
  await writeSettings({ compatEndpoints: normalized });
  // Re-read so orphan scrubbing (keys, models, grants, defaultProviderId) runs.
  const settings = await getSettings();
  return settings.compatEndpoints;
}

/**
 * Atomically merge or replace settings from a decrypted backup payload.
 * Runs under the shared Web Lock via storage.js.
 * @param {unknown} payload
 * @param {{
 *   mode?: "merge" | "replace",
 *   includeApiKeys?: boolean,
 *   includeCompat?: boolean,
 *   includeDefaults?: boolean,
 *   includeSiteAccess?: boolean,
 *   permittedCompatIds?: Set<string>,
 * }} [options]
 */
export async function importSettingsBackup(payload, options = {}) {
  const current = await getSettings();
  const { patch, imported, skipped } = computeSettingsImportPatch(
    current,
    payload,
    options,
    {
      defaultProviderId: DEFAULTS.defaultProviderId,
      defaultModels: DEFAULTS.defaultModels,
      isCompatProviderId,
      isPlausibleModelForProvider,
      isUnavailableBuiltInProviderId,
      normalizeProviderId,
      hasStoredApiKey,
      normalizeCompatEndpoints,
      compatEndpointsForBrowser,
    },
  );
  if (Object.keys(patch).length > 0) {
    await writeSettings(patch);
  }
  const settings = await getSettings();
  return { settings, imported, skipped };
}

/** One locked write copies saved settings and removes the old endpoint.
 * Existing approvals are revoked rather than widened to a new provider.
 * The reviewed source/destination must still match when the user confirms. */
export async function transferPPQCompatEndpoint(endpointId, { expected, replaceExisting = false } = {}) {
  const current = await getSettings();
  const preview = ppqTransferPreview(current, endpointId);
  if (!expected || JSON.stringify(preview) !== JSON.stringify(expected)) {
    throw new Error("Settings changed. Close and reopen the transfer preview, then try again.");
  }
  if (!preview.source.apiKey) {
    throw new Error("Save an API key for this server before transferring it.");
  }
  if (preview.hasConflict && !replaceExisting) {
    throw new Error("Choose whether to replace the existing PayPerQ key and model before transferring.");
  }
  if (/^~?typesafe\/jev(?:-|$)/i.test(preview.model)) {
    throw new Error("Choose a chat model for this server before transferring it.");
  }

  const apiKeys = { ...current.apiKeys, ppq: preview.source.apiKey };
  const defaultModels = { ...current.defaultModels, ppq: preview.model };
  delete apiKeys[endpointId];
  delete defaultModels[endpointId];
  const allowedOrigins = { ...current.allowedOrigins };
  const originLastUsed = { ...current.originLastUsed };
  const now = Date.now();
  for (const [origin, grant] of Object.entries(allowedOrigins)) {
    if (grant.providerId !== endpointId) continue;
    delete allowedOrigins[origin];
    // Keep a useful prefill, without granting the new provider any access.
    if (!originLastUsed[origin] || originLastUsed[origin].providerId === endpointId) {
      originLastUsed[origin] = { providerId: "ppq", model: ppqTransferModel(grant.model || preview.model), usedAt: now };
    }
  }
  for (const [origin, route] of Object.entries(originLastUsed)) {
    if (route.providerId === endpointId) {
      originLastUsed[origin] = { ...route, providerId: "ppq", model: ppqTransferModel(route.model || preview.model) };
    }
  }
  // Compat methods are unsupported, but clean any legacy operation references
  // to the removed ID without granting PPQ decisions or speech permissions.
  const operationDefaults = { ...current.operationDefaults };
  for (const [operation, route] of Object.entries(operationDefaults)) {
    if (route.providerId === endpointId) delete operationDefaults[operation];
  }
  const cleanOperationMap = (map) => Object.fromEntries(Object.entries(map).flatMap(([origin, routes]) => {
    const remaining = Object.fromEntries(Object.entries(routes).filter(([, route]) => route.providerId !== endpointId));
    return Object.keys(remaining).length ? [[origin, remaining]] : [];
  }));
  await writeSettings({
    apiKeys, defaultModels, allowedOrigins, originLastUsed, operationDefaults,
    operationGrants: cleanOperationMap(current.operationGrants),
    operationLastUsed: cleanOperationMap(current.operationLastUsed),
    defaultProviderId: current.defaultProviderId === endpointId ? "ppq" : current.defaultProviderId,
    compatEndpoints: current.compatEndpoints.filter((endpoint) => endpoint.id !== endpointId),
  });
}

/**
 * @param {string} origin
 * @returns {Promise<OriginGrant | null>}
 */
export async function getOriginGrant(origin) {
  if (!isPersistableOriginKey(origin)) return null;
  const { allowedOrigins } = await getSettings();
  return allowedOrigins[origin] ?? null;
}

/**
 * @param {string} origin
 * @returns {Promise<boolean>}
 */
export async function isOriginBlocked(origin) {
  if (!isPersistableOriginKey(origin)) return false;
  const { blockedOrigins } = await getSettings();
  return Boolean(blockedOrigins[origin]);
}

/**
 * Build the exact chat/tool/image scope shared by both grant paths.
 * @param {{ providerId: string, model: string, toolFingerprint?: string,
 *   toolChoiceNone?: boolean, imageInput?: boolean, imageOutput?: boolean }} options
 * @returns {OriginGrant}
 */
function createOriginGrant({ providerId, model, toolFingerprint, toolChoiceNone, imageInput, imageOutput }) {
  const fp =
    typeof toolFingerprint === "string" && toolFingerprint.trim()
      ? toolFingerprint.trim()
      : "";
  /** @type {OriginGrant} */
  const grant = {
    allowedAt: Date.now(),
    providerId: normalizeProviderId(providerId),
    model: typeof model === "string" && model.trim() ? model.trim() : undefined,
  };
  // Plain-chat Always-allow must clear any prior tools fingerprint so tools
  // cannot stay unlocked after a non-tools re-grant.
  if (fp) {
    grant.toolFingerprint = fp;
    // Only persist when true so a later auto/required Always-allow (or a
    // tools-less re-grant) drops the none-only scope.
    if (toolChoiceNone === true) {
      grant.toolChoiceNone = true;
    }
  }
  if (imageInput === true) grant.imageInput = true;
  if (imageOutput === true) grant.imageOutput = true;
  return grant;
}

/**
 * Save all choices from one Allow action in one write, so a later cache or
 * preference failure cannot leave a newly persisted grant behind.
 * @param {string} origin
 * @param {{ always: boolean, operation?: ExperimentalOperation,
 *   providerId: string, model: string, voice?: string,
 *   chatReasoningEffort?: import("./chat-options.js").SiteChatReasoningEffort,
 *   toolFingerprint?: string, toolChoiceNone?: boolean,
 *   imageInput?: boolean, imageOutput?: boolean }} choice
 */
export async function saveApprovalChoice(origin, choice) {
  if (!isPersistableOriginKey(origin)) return;
  const settings = await getSettings();
  /** @type {Record<string, unknown>} */
  const patch = {};
  if (choice.operation) {
    const route = normalizeOperationRoute(choice, choice.operation);
    if (!route) throw new Error("The selected operation route is incomplete.");
    const { operationLastUsed, operationGrants } = settings;
    operationLastUsed[origin] = {
      ...operationLastUsed[origin],
      [choice.operation]: { ...route, usedAt: Date.now() },
    };
    pruneLastUsed(operationLastUsed, true);
    patch.operationLastUsed = operationLastUsed;
    if (choice.always) {
      operationGrants[origin] = {
        ...operationGrants[origin],
        [choice.operation]: { ...route, allowedAt: Date.now() },
      };
      patch.operationGrants = operationGrants;
    }
  } else {
    const { originLastUsed, allowedOrigins, originChatReasoningEfforts } = settings;
    originLastUsed[origin] = {
      providerId: normalizeProviderId(choice.providerId),
      model: choice.model,
      usedAt: Date.now(),
    };
    pruneLastUsed(originLastUsed);
    patch.originLastUsed = originLastUsed;
    if (choice.always) {
      allowedOrigins[origin] = createOriginGrant(choice);
      patch.allowedOrigins = allowedOrigins;
    }
    if (choice.chatReasoningEffort !== undefined) {
      const effort = normalizeSiteChatReasoningEffort(choice.chatReasoningEffort);
      if (effort === "global") delete originChatReasoningEfforts[origin];
      else originChatReasoningEfforts[origin] = effort;
      patch.originChatReasoningEfforts = originChatReasoningEfforts;
    }
  }
  if (choice.always) {
    delete settings.blockedOrigins[origin];
    patch.blockedOrigins = settings.blockedOrigins;
  }
  await writeSettings(patch);
}

/**
 * @param {string} origin
 * @param {{
 *   providerId: string,
 *   model: string,
 *   toolFingerprint?: string,
 *   toolChoiceNone?: boolean,
 *   imageInput?: boolean,
 *   imageOutput?: boolean,
 * }} options
 */
export async function grantOriginAlways(
  origin,
  { providerId, model, toolFingerprint, toolChoiceNone, imageInput, imageOutput }
) {
  if (!isPersistableOriginKey(origin)) return;
  const { allowedOrigins, blockedOrigins } = await getSettings();
  delete blockedOrigins[origin];
  const grant = createOriginGrant({ providerId, model, toolFingerprint, toolChoiceNone, imageInput, imageOutput });
  allowedOrigins[origin] = grant;
  await writeSettings({ allowedOrigins, blockedOrigins });
}

/**
 * @param {string} origin
 * @param {ExperimentalOperation} operation
 * @returns {Promise<OperationGrant | null>}
 */
export async function getOriginOperationGrant(origin, operation) {
  if (!isPersistableOriginKey(origin) || !isExperimentalOperation(operation)) {
    return null;
  }
  const { operationGrants } = await getSettings();
  return operationGrants[origin]?.[operation] ?? null;
}

/**
 * Persist an operation-specific Always-allow binding. Chat grants remain in
 * allowedOrigins and can neither authorize nor be overwritten by this call.
 * @param {string} origin
 * @param {ExperimentalOperation} operation
 * @param {OperationRoute} options
 * @returns {Promise<boolean>}
 */
export async function grantOriginOperationAlways(origin, operation, options) {
  if (!isPersistableOriginKey(origin) || !isExperimentalOperation(operation)) {
    return false;
  }
  const route = normalizeOperationRoute(options, operation);
  if (!route) return false;
  const { operationGrants, blockedOrigins } = await getSettings();
  delete blockedOrigins[origin];
  operationGrants[origin] = {
    ...(operationGrants[origin] || {}),
    [operation]: { ...route, allowedAt: Date.now() },
  };
  await writeSettings({ operationGrants, blockedOrigins });
  return true;
}

/**
 * @param {string} origin
 * @param {ExperimentalOperation} operation
 * @returns {Promise<OperationLastUsed | null>}
 */
export async function getOriginOperationLastUsed(origin, operation) {
  if (!isPersistableOriginKey(origin) || !isExperimentalOperation(operation)) {
    return null;
  }
  const { operationLastUsed } = await getSettings();
  return operationLastUsed[origin]?.[operation] ?? null;
}

/**
 * @param {string} origin
 * @param {ExperimentalOperation} operation
 * @param {OperationRoute} options
 * @returns {Promise<boolean>}
 */
export async function setOriginOperationLastUsed(origin, operation, options) {
  if (!isPersistableOriginKey(origin) || !isExperimentalOperation(operation)) {
    return false;
  }
  const route = normalizeOperationRoute(options, operation);
  if (!route) return false;
  const { operationLastUsed } = await getSettings();
  operationLastUsed[origin] = {
    ...(operationLastUsed[origin] || {}),
    [operation]: { ...route, usedAt: Date.now() },
  };
  pruneLastUsed(operationLastUsed, true);
  await writeSettings({ operationLastUsed });
  return true;
}

/**
 * @param {string} origin
 * @param {ExperimentalOperation} operation
 * @returns {Promise<boolean>}
 */
export async function revokeOriginOperation(origin, operation) {
  if (!isPersistableOriginKey(origin) || !isExperimentalOperation(operation)) {
    return false;
  }
  const { operationGrants } = await getSettings();
  if (!operationGrants[origin]?.[operation]) return false;
  delete operationGrants[origin][operation];
  if (Object.keys(operationGrants[origin]).length === 0) {
    delete operationGrants[origin];
  }
  await writeSettings({ operationGrants });
  return true;
}

/**
 * Update an existing operation grant while preserving when it was approved.
 * Changing provider/model/voice changes the exact binding checked by the
 * permission layer; it never falls back to a chat route.
 * @param {string} origin
 * @param {ExperimentalOperation} operation
 * @param {OperationRoute} options
 * @returns {Promise<boolean>}
 */
export async function setOriginOperationRoute(origin, operation, options) {
  if (!isPersistableOriginKey(origin) || !isExperimentalOperation(operation)) {
    return false;
  }
  const route = normalizeOperationRoute(options, operation);
  if (!route) return false;
  const { operationGrants } = await getSettings();
  const grant = operationGrants[origin]?.[operation];
  if (!grant) return false;
  operationGrants[origin][operation] = {
    ...route,
    allowedAt: grant.allowedAt,
  };
  await writeSettings({ operationGrants });
  return true;
}

/**
 * Persist a never-allow decision for an origin.
 * @param {string} origin
 */
export async function blockOrigin(origin) {
  if (!isPersistableOriginKey(origin)) return;
  const {
    allowedOrigins,
    blockedOrigins,
    originLastUsed,
    operationGrants,
    operationLastUsed,
  } = await getSettings();
  delete allowedOrigins[origin];
  delete originLastUsed[origin];
  delete operationGrants[origin];
  delete operationLastUsed[origin];
  blockedOrigins[origin] = { blockedAt: Date.now() };
  await writeSettings({
    allowedOrigins,
    blockedOrigins,
    originLastUsed,
    operationGrants,
    operationLastUsed,
  });
}

/**
 * Last provider/model chosen for an origin in the approval UI (does not grant access).
 * @param {string} origin
 * @returns {Promise<OriginLastUsed | null>}
 */
export async function getOriginLastUsed(origin) {
  if (!isPersistableOriginKey(origin)) return null;
  const { originLastUsed } = await getSettings();
  return originLastUsed[origin] ?? null;
}

/**
 * Remember the last approval choice so later prompts can prefill provider/model.
 * @param {string} origin
 * @param {{ providerId: string, model: string }} options
 */
export async function setOriginLastUsed(origin, { providerId, model }) {
  if (!isPersistableOriginKey(origin)) return;
  const { originLastUsed } = await getSettings();
  const nextModel = typeof model === "string" && model.trim() ? model.trim() : undefined;
  originLastUsed[origin] = {
    providerId: normalizeProviderId(providerId),
    model: nextModel,
    usedAt: Date.now(),
  };
  pruneLastUsed(originLastUsed);
  await writeSettings({ originLastUsed });
}

/**
 * @param {string} origin
 */
export async function unblockOrigin(origin) {
  if (!isPersistableOriginKey(origin)) return;
  const { blockedOrigins } = await getSettings();
  delete blockedOrigins[origin];
  await writeSettings({ blockedOrigins });
}

/**
 * Update the saved provider/model for an existing always-allow grant.
 * Tools and image scopes stay until the user revokes them explicitly;
 * changing the route is not a revoke.
 * @param {string} origin
 * @param {{ providerId: string, model: string }} options
 * @returns {Promise<boolean>} false if the origin is not granted
 */
export async function setOriginProviderModel(origin, { providerId, model }) {
  if (!isPersistableOriginKey(origin)) return false;
  const { allowedOrigins } = await getSettings();
  const grant = allowedOrigins[origin];
  if (!grant) return false;
  const nextModel = typeof model === "string" ? model.trim() : "";
  if (!nextModel) return false;
  /** @type {OriginGrant} */
  const next = {
    allowedAt: grant.allowedAt,
    providerId: normalizeProviderId(providerId),
    model: nextModel,
  };
  if (
    typeof grant.toolFingerprint === "string" &&
    grant.toolFingerprint.trim()
  ) {
    next.toolFingerprint = grant.toolFingerprint.trim();
    if (grant.toolChoiceNone === true) next.toolChoiceNone = true;
  }
  if (grant.imageInput === true) next.imageInput = true;
  if (grant.imageOutput === true) next.imageOutput = true;
  allowedOrigins[origin] = next;
  await writeSettings({ allowedOrigins });
  return true;
}

/**
 * @deprecated Prefer setOriginProviderModel — kept for call-site migration.
 * @param {string} origin
 * @param {string} model
 * @returns {Promise<boolean>}
 */
export async function setOriginModel(origin, model) {
  if (!isPersistableOriginKey(origin)) return false;
  const { allowedOrigins } = await getSettings();
  const grant = allowedOrigins[origin];
  if (!grant) return false;
  return setOriginProviderModel(origin, {
    providerId: normalizeProviderId(grant.providerId),
    model,
  });
}

/**
 * @param {string} origin
 */
export async function revokeOrigin(origin) {
  if (!isPersistableOriginKey(origin)) return;
  const { allowedOrigins } = await getSettings();
  delete allowedOrigins[origin];
  await writeSettings({ allowedOrigins });
}

/**
 * Remove every persistent grant for an exact origin in one write. Chat scopes
 * live inside the chat grant. Remembered routes/preferences are not grants and
 * remain available for the next approval; blocks are unchanged.
 * @param {string} origin
 * @returns {Promise<boolean>}
 */
export async function revokeAllOriginAccess(origin) {
  if (!isPersistableOriginKey(origin)) return false;
  const { allowedOrigins, operationGrants } = await getSettings();
  delete allowedOrigins[origin];
  delete operationGrants[origin];
  await writeSettings({ allowedOrigins, operationGrants });
  return true;
}

/**
 * Drop tools Always-allow scope while keeping chat (and image) grants.
 * @param {string} origin
 * @returns {Promise<boolean>} false if the origin is not granted
 */
export async function clearOriginToolsScope(origin) {
  if (!isPersistableOriginKey(origin)) return false;
  const { allowedOrigins } = await getSettings();
  const grant = allowedOrigins[origin];
  if (!grant) return false;
  if (!grant.toolFingerprint && grant.toolChoiceNone !== true) return true;
  /** @type {OriginGrant} */
  const next = {
    allowedAt: grant.allowedAt,
    providerId: normalizeProviderId(grant.providerId),
    model: grant.model,
  };
  if (grant.imageInput === true) next.imageInput = true;
  if (grant.imageOutput === true) next.imageOutput = true;
  allowedOrigins[origin] = next;
  await writeSettings({ allowedOrigins });
  return true;
}

/**
 * Drop image Always-allow flags while keeping chat (and tools) grants.
 * @param {string} origin
 * @returns {Promise<boolean>} false if the origin is not granted
 */
export async function clearOriginImageScope(origin) {
  if (!isPersistableOriginKey(origin)) return false;
  const { allowedOrigins } = await getSettings();
  const grant = allowedOrigins[origin];
  if (!grant) return false;
  if (grant.imageInput !== true && grant.imageOutput !== true) return true;
  /** @type {OriginGrant} */
  const next = {
    allowedAt: grant.allowedAt,
    providerId: normalizeProviderId(grant.providerId),
    model: grant.model,
  };
  if (
    typeof grant.toolFingerprint === "string" &&
    grant.toolFingerprint.trim()
  ) {
    next.toolFingerprint = grant.toolFingerprint.trim();
    if (grant.toolChoiceNone === true) next.toolChoiceNone = true;
  }
  allowedOrigins[origin] = next;
  await writeSettings({ allowedOrigins });
  return true;
}

/**
 * @returns {Promise<Array<{
 *   origin: string,
 *   providerId: string,
 *   model?: string,
 *   allowedAt: number,
 *   toolFingerprint?: string,
 *   toolChoiceNone?: boolean,
 *   imageInput?: boolean,
 *   imageOutput?: boolean,
 * }>>}
 */
export async function listAllowedOrigins() {
  const { allowedOrigins } = await getSettings();
  return Object.entries(allowedOrigins)
    .map(([origin, grant]) => {
      /** @type {{
       *   origin: string,
       *   providerId: string,
       *   model?: string,
       *   allowedAt: number,
       *   toolFingerprint?: string,
       *   toolChoiceNone?: boolean,
       *   imageInput?: boolean,
       *   imageOutput?: boolean,
       * }} */
      const row = {
        origin,
        providerId: normalizeProviderId(grant?.providerId),
        model: grant?.model,
        allowedAt: grant?.allowedAt ?? 0,
      };
      if (
        typeof grant?.toolFingerprint === "string" &&
        grant.toolFingerprint.trim()
      ) {
        row.toolFingerprint = grant.toolFingerprint.trim();
        if (grant.toolChoiceNone === true) row.toolChoiceNone = true;
      }
      if (grant?.imageInput === true) row.imageInput = true;
      if (grant?.imageOutput === true) row.imageOutput = true;
      return row;
    })
    .sort((a, b) => a.origin.localeCompare(b.origin));
}

/**
 * @returns {Promise<Array<OperationGrant & {
 *   origin: string,
 *   operation: ExperimentalOperation,
 * }>>}
 */
export async function listOriginOperationGrants() {
  const { operationGrants } = await getSettings();
  const rows = [];
  for (const [origin, operations] of Object.entries(operationGrants)) {
    for (const operation of /** @type {const} */ ([
      "decide",
      "transcribe",
      "synthesize",
    ])) {
      const grant = operations[operation];
      if (!grant) continue;
      rows.push({ origin, operation, ...grant });
    }
  }
  return rows.sort(
    (a, b) =>
      a.origin.localeCompare(b.origin) ||
      a.operation.localeCompare(b.operation)
  );
}

/**
 * @returns {Promise<Array<{ origin: string, blockedAt: number }>>}
 */
export async function listBlockedOrigins() {
  const { blockedOrigins } = await getSettings();
  return Object.entries(blockedOrigins)
    .map(([origin, block]) => ({
      origin,
      blockedAt: block?.blockedAt ?? 0,
    }))
    .sort((a, b) => a.origin.localeCompare(b.origin));
}
