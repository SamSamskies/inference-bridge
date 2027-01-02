/**
 * Pure local passphrase-encrypted settings backup helpers.
 * Uses WebCrypto (PBKDF2 + AES-GCM) with a versioned JSON envelope and AAD
 * bound to the outer envelope metadata.
 *
 * Keep this module free of storage.js / storage-local.js imports so the
 * dependency graph stays acyclic.
 */

import {
  normalizeCompatBaseUrl,
  originPatternFromBaseUrl,
} from "./host-permissions.js";
import {
  normalizeChatReasoningEffort,
  normalizeSiteChatReasoningEffort,
} from "./chat-options.js";
import { normalizeCompatWebSearch } from "./providers/hosted-tools.js";
import { isFirefoxBuild, isSafariBuild } from "./runtime-browser.js";

export const BACKUP_FORMAT = "inference-bridge-settings";
export const BACKUP_PAYLOAD_FORMAT = "inference-bridge-settings-payload";
export const BACKUP_VERSION = 1;
export const KDF_NAME = "PBKDF2";
export const KDF_HASH = "SHA-256";
export const DEFAULT_KDF_ITERATIONS = 600_000;
export const MIN_KDF_ITERATIONS = 100_000;
export const MAX_KDF_ITERATIONS = 2_000_000;
export const CIPHER_NAME = "AES-GCM";
export const SALT_BYTES = 16;
export const IV_BYTES = 12;
export const GCM_TAG_BYTES = 16;
export const MIN_PASSPHRASE_LENGTH = 8;
export const MAX_BACKUP_BYTES = 2 * 1024 * 1024;

export const KNOWN_BUILTIN_PROVIDER_IDS = new Set([
  "openai",
  "anthropic",
  "gemini",
  "openrouter",
  "ppq",
  "ollama",
  "ollama-cloud",
  "on-device",
]);

const BUILTIN_PROVIDER_LABELS = Object.freeze({
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
  openrouter: "OpenRouter",
  ppq: "PayPerQ",
  ollama: "Ollama (local)",
  "ollama-cloud": "Ollama Cloud",
  "on-device": "On-device",
});

/**
 * @param {string} providerId
 * @param {Map<string, { name: string }>} compatById
 * @returns {string}
 */
function providerDisplayName(providerId, compatById) {
  return (
    BUILTIN_PROVIDER_LABELS[providerId] ||
    compatById.get(providerId)?.name ||
    providerId
  );
}

/**
 * @param {string} providerId
 * @param {Set<string>} compatIds
 * @param {{ allowOnDevice?: boolean }} [options]
 * @returns {boolean}
 */
function isExportableProviderId(
  providerId,
  compatIds,
  { allowOnDevice = true } = {},
) {
  if (typeof providerId !== "string" || !providerId) return false;
  if (compatIds.has(providerId)) return true;
  if (!KNOWN_BUILTIN_PROVIDER_IDS.has(providerId)) return false;
  return allowOnDevice || providerId !== "on-device";
}

/**
 * @template T
 * @param {Record<string, T>} map
 * @param {(key: string, value: T) => boolean} predicate
 * @returns {Record<string, T>}
 */
function filterObjectEntries(map, predicate) {
  /** @type {Record<string, T>} */
  const out = {};
  for (const [key, value] of Object.entries(map)) {
    if (predicate(key, value)) {
      out[key] = value;
    }
  }
  return out;
}

const EXPERIMENTAL_OPERATIONS = /** @type {const} */ ([
  "decide",
  "transcribe",
  "synthesize",
]);
const DECISION_IMAGE_MEDIA_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const BASE64_CHUNK_SIZE = 8192;
const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export class SettingsBackupError extends Error {
  /**
   * @param {"invalid_passphrase" | "malformed_file" | "unsupported_version" | "wrong_passphrase"} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "SettingsBackupError";
    this.code = code;
  }
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Iterate own enumerable entries while skipping prototype-pollution keys.
 * @param {Record<string, unknown>} obj
 * @returns {Array<[string, unknown]>}
 */
function safeEntries(obj) {
  return Object.entries(obj).filter(([key]) => !FORBIDDEN_KEYS.has(key));
}

/**
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(i, i + BASE64_CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * Strict base64 decoder: rejects non-strings, whitespace, invalid chars, and
 * malformed padding.
 * @param {unknown} value
 * @param {string} fieldName
 * @returns {Uint8Array}
 */
function base64ToBytes(value, fieldName) {
  if (typeof value !== "string" || value.length === 0) {
    throw new SettingsBackupError(
      "malformed_file",
      `Backup file is malformed (invalid ${fieldName}).`,
    );
  }
  if (!BASE64_PATTERN.test(value)) {
    throw new SettingsBackupError(
      "malformed_file",
      `Backup file is malformed (invalid ${fieldName} encoding).`,
    );
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new SettingsBackupError(
      "malformed_file",
      `Backup file is malformed (invalid ${fieldName} encoding).`,
    );
  }
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * @param {unknown} origin
 * @returns {boolean}
 */
function isImportableOriginKey(origin) {
  if (
    typeof origin !== "string" ||
    origin.length === 0 ||
    origin === "null" ||
    origin.startsWith("file:") ||
    FORBIDDEN_KEYS.has(origin)
  ) {
    return false;
  }
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    return parsed.origin === origin;
  } catch {
    return false;
  }
}

/**
 * @param {unknown} value
 * @returns {Record<string, string>}
 */
function sanitizeStringMap(value) {
  if (!isPlainObject(value)) return {};
  /** @type {Record<string, string>} */
  const out = {};
  for (const [key, entry] of safeEntries(value)) {
    if (typeof entry === "string" && entry.trim().length > 0) {
      out[key] = entry.trim();
    }
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {Array<{ id: string, name: string, baseUrl: string, webSearch?: import("./providers/hosted-tools.js").CompatWebSearchConfig }>}
 */
function sanitizeCompatEndpoints(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of value) {
    if (!isPlainObject(entry)) continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!id.startsWith("compat:") || !name || seen.has(id)) continue;
    const baseUrl = normalizeCompatBaseUrl(entry.baseUrl);
    if (!baseUrl) continue;
    seen.add(id);
    const webSearch = normalizeCompatWebSearch(entry.webSearch);
    out.push(webSearch ? { id, name, baseUrl, webSearch } : { id, name, baseUrl });
  }
  return out;
}

/**
 * @param {unknown} value
 * @param {"decide" | "transcribe" | "synthesize"} operation
 */
function sanitizeOperationRoute(value, operation) {
  if (!isPlainObject(value)) return null;
  const providerId =
    typeof value.providerId === "string" ? value.providerId.trim() : "";
  const model = typeof value.model === "string" ? value.model.trim() : "";
  const voice = typeof value.voice === "string" ? value.voice.trim() : "";
  if (!providerId || !model || (operation === "synthesize" && !voice)) {
    return null;
  }
  const hasValidImageMediaTypes =
    operation === "decide" &&
    Array.isArray(value.imageMediaTypes) &&
    value.imageMediaTypes.length > 0 &&
    value.imageMediaTypes.length <= 3 &&
    value.imageMediaTypes.every((type) => DECISION_IMAGE_MEDIA_TYPES.has(type));

  return {
    providerId,
    model,
    ...(operation === "synthesize" ? { voice } : {}),
    ...(hasValidImageMediaTypes
      ? { imageMediaTypes: [...new Set(value.imageMediaTypes)].sort() }
      : {}),
  };
}

/**
 * @param {unknown} value
 */
function sanitizeOperationDefaults(value) {
  if (!isPlainObject(value)) return {};
  /** @type {Record<string, ReturnType<typeof sanitizeOperationRoute>>} */
  const out = {};
  for (const operation of EXPERIMENTAL_OPERATIONS) {
    const route = sanitizeOperationRoute(value[operation], operation);
    if (route) out[operation] = route;
  }
  return out;
}

/**
 * @param {unknown} value
 */
function sanitizeTimestamp(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
}

/**
 * @param {unknown} value
 */
function sanitizeAllowedOrigins(value) {
  if (!isPlainObject(value)) return {};
  /** @type {Record<string, Record<string, unknown>>} */
  const out = {};
  for (const [origin, entry] of safeEntries(value)) {
    if (!isImportableOriginKey(origin) || !isPlainObject(entry)) continue;
    const providerId =
      typeof entry.providerId === "string" && entry.providerId.trim()
        ? entry.providerId.trim()
        : "openai";
    const model =
      typeof entry.model === "string" && entry.model.trim()
        ? entry.model.trim()
        : undefined;
    /** @type {Record<string, unknown>} */
    const grant = {
      allowedAt: sanitizeTimestamp(entry.allowedAt),
      providerId,
      ...(model !== undefined ? { model } : {}),
    };
    const fp =
      typeof entry.toolFingerprint === "string" && entry.toolFingerprint.trim()
        ? entry.toolFingerprint.trim()
        : "";
    if (fp) {
      grant.toolFingerprint = fp;
      if (entry.toolChoiceNone === true) {
        grant.toolChoiceNone = true;
      }
    }
    if (entry.imageInput === true) grant.imageInput = true;
    if (entry.imageOutput === true) grant.imageOutput = true;
    out[origin] = grant;
  }
  return out;
}

/**
 * @param {unknown} value
 */
function sanitizeBlockedOrigins(value) {
  if (!isPlainObject(value)) return {};
  /** @type {Record<string, { blockedAt: number }>} */
  const out = {};
  for (const [origin, entry] of safeEntries(value)) {
    if (!isImportableOriginKey(origin) || !isPlainObject(entry)) continue;
    out[origin] = { blockedAt: sanitizeTimestamp(entry.blockedAt) };
  }
  return out;
}

/**
 * @param {unknown} value
 */
function sanitizeOperationGrants(value) {
  if (!isPlainObject(value)) return {};
  /** @type {Record<string, Record<string, unknown>>} */
  const out = {};
  for (const [origin, ops] of safeEntries(value)) {
    if (!isImportableOriginKey(origin) || !isPlainObject(ops)) continue;
    /** @type {Record<string, unknown>} */
    const normalized = {};
    for (const operation of EXPERIMENTAL_OPERATIONS) {
      const raw = ops[operation];
      const route = sanitizeOperationRoute(raw, operation);
      if (!route || !isPlainObject(raw)) continue;
      normalized[operation] = {
        ...route,
        allowedAt: sanitizeTimestamp(raw.allowedAt),
      };
    }
    if (Object.keys(normalized).length > 0) {
      out[origin] = normalized;
    }
  }
  return out;
}

/**
 * @param {unknown} value
 */
function sanitizeOriginChatReasoningEfforts(value) {
  if (!isPlainObject(value)) return {};
  /** @type {Record<string, import("./chat-options.js").ChatReasoningEffort>} */
  const out = {};
  for (const [origin, raw] of safeEntries(value)) {
    if (!isImportableOriginKey(origin)) continue;
    const effort = normalizeSiteChatReasoningEffort(raw);
    if (effort !== "global") out[origin] = effort;
  }
  return out;
}

/**
 * Canonical AAD binding the outer envelope metadata to the AES-GCM tag.
 * @param {{ format: string, version: number, kdf: { name: string, hash: string, iterations: number }, cipher: { name: string } }} envelope
 * @returns {Uint8Array}
 */
function encodeEnvelopeAad({ format, version, kdf, cipher }) {
  return textEncoder.encode(
    `${format}:v${version}:${kdf.name}:${kdf.hash}:${kdf.iterations}:${cipher.name}`,
  );
}

/**
 * @returns {SubtleCrypto}
 */
function getSubtleCrypto() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto API is unavailable in this browser.");
  }
  return subtle;
}

/**
 * @param {string} passphrase
 * @param {Uint8Array} salt
 * @param {number} iterations
 * @param {KeyUsage[]} usages
 * @returns {Promise<CryptoKey>}
 */
async function deriveAesKey(passphrase, salt, iterations, usages) {
  const subtle = getSubtleCrypto();
  const keyMaterial = await subtle.importKey(
    "raw",
    textEncoder.encode(passphrase),
    { name: KDF_NAME },
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    {
      name: KDF_NAME,
      salt,
      iterations,
      hash: KDF_HASH,
    },
    keyMaterial,
    { name: CIPHER_NAME, length: 256 },
    false,
    usages,
  );
}

/**
 * Build a sanitized, versioned backup payload from settings.
 * `originLastUsed` and `operationLastUsed` are never exported.
 * @param {Record<string, unknown>} settings
 * @param {{ includeApiKeys?: boolean, includeSiteAccess?: boolean, exportedAt?: string }} [options]
 */
export function buildSettingsBackupPayload(
  settings,
  {
    includeApiKeys = true,
    includeSiteAccess = false,
    exportedAt = new Date().toISOString(),
  } = {},
) {
  const withApiKeys = Boolean(includeApiKeys);
  const withSiteAccess = Boolean(includeSiteAccess);
  const src = isPlainObject(settings) ? settings : {};
  const compatEndpoints = sanitizeCompatEndpoints(src.compatEndpoints);
  const compatIds = new Set(compatEndpoints.map((endpoint) => endpoint.id));
  const rawDefaultModels = sanitizeStringMap(src.defaultModels);
  const rawOperationDefaults = sanitizeOperationDefaults(src.operationDefaults);

  /** @type {Record<string, unknown>} */
  const exportedSettings = {
    defaultProviderId:
      typeof src.defaultProviderId === "string" && src.defaultProviderId.trim()
        ? src.defaultProviderId.trim()
        : "openai",
    chatReasoningEffort: normalizeChatReasoningEffort(src.chatReasoningEffort),
    defaultModels: filterObjectEntries(rawDefaultModels, (pid) =>
      isExportableProviderId(pid, compatIds),
    ),
    compatEndpoints,
    operationDefaults: filterObjectEntries(rawOperationDefaults, (_op, route) =>
      Boolean(route && isExportableProviderId(route.providerId, compatIds)),
    ),
  };

  if (withApiKeys) {
    exportedSettings.apiKeys = filterObjectEntries(
      sanitizeStringMap(src.apiKeys),
      (pid) => isExportableProviderId(pid, compatIds, { allowOnDevice: false }),
    );
  }
  if (withSiteAccess) {
    exportedSettings.allowedOrigins = filterObjectEntries(
      sanitizeAllowedOrigins(src.allowedOrigins),
      (_origin, grant) =>
        isExportableProviderId(
          /** @type {string} */ (grant.providerId),
          compatIds,
        ),
    );
    exportedSettings.blockedOrigins = sanitizeBlockedOrigins(src.blockedOrigins);
    const rawOperationGrants = sanitizeOperationGrants(src.operationGrants);
    /** @type {Record<string, Record<string, unknown>>} */
    const filteredOperationGrants = {};
    for (const [origin, ops] of Object.entries(rawOperationGrants)) {
      const kept = filterObjectEntries(ops, (_op, grant) =>
        isExportableProviderId(
          /** @type {{ providerId: string }} */ (grant).providerId,
          compatIds,
        ),
      );
      if (Object.keys(kept).length > 0) {
        filteredOperationGrants[origin] = kept;
      }
    }
    exportedSettings.operationGrants = filteredOperationGrants;
    exportedSettings.originChatReasoningEfforts =
      sanitizeOriginChatReasoningEfforts(src.originChatReasoningEfforts);
  }

  return {
    format: BACKUP_PAYLOAD_FORMAT,
    version: BACKUP_VERSION,
    exportedAt:
      typeof exportedAt === "string" && exportedAt
        ? exportedAt
        : new Date().toISOString(),
    includes: {
      apiKeys: withApiKeys,
      siteAccess: withSiteAccess,
    },
    settings: exportedSettings,
  };
}

/**
 * Validate and sanitize a decrypted backup payload.
 * @param {unknown} raw
 */
export function validateBackupPayload(raw) {
  if (!isPlainObject(raw)) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup data is malformed.",
    );
  }
  if (raw.format !== BACKUP_PAYLOAD_FORMAT) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup data format is unrecognized.",
    );
  }
  if (!Number.isInteger(raw.version)) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup data version is missing or invalid.",
    );
  }
  if (raw.version !== BACKUP_VERSION) {
    throw new SettingsBackupError(
      "unsupported_version",
      `This backup uses format version ${raw.version}, which is not supported by this version of Inference Bridge. Update the extension and try again.`,
    );
  }
  if (!isPlainObject(raw.includes) || !isPlainObject(raw.settings)) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup data is missing required sections.",
    );
  }

  const includesApiKeys = Boolean(raw.includes.apiKeys);
  const includesSiteAccess = Boolean(raw.includes.siteAccess);
  const src = raw.settings;

  /** @type {Record<string, unknown>} */
  const settings = {
    defaultProviderId:
      typeof src.defaultProviderId === "string" && src.defaultProviderId.trim()
        ? src.defaultProviderId.trim()
        : "openai",
    chatReasoningEffort: normalizeChatReasoningEffort(src.chatReasoningEffort),
    defaultModels: sanitizeStringMap(src.defaultModels),
    compatEndpoints: sanitizeCompatEndpoints(src.compatEndpoints),
    operationDefaults: sanitizeOperationDefaults(src.operationDefaults),
  };

  if (includesApiKeys) {
    settings.apiKeys = sanitizeStringMap(src.apiKeys);
  }
  if (includesSiteAccess) {
    settings.allowedOrigins = sanitizeAllowedOrigins(src.allowedOrigins);
    settings.blockedOrigins = sanitizeBlockedOrigins(src.blockedOrigins);
    settings.operationGrants = sanitizeOperationGrants(src.operationGrants);
    settings.originChatReasoningEfforts = sanitizeOriginChatReasoningEfforts(
      src.originChatReasoningEfforts,
    );
  }

  return {
    format: BACKUP_PAYLOAD_FORMAT,
    version: BACKUP_VERSION,
    exportedAt:
      typeof raw.exportedAt === "string" && raw.exportedAt
        ? raw.exportedAt
        : "",
    includes: {
      apiKeys: includesApiKeys,
      siteAccess: includesSiteAccess,
    },
    settings,
  };
}

/**
 * Encrypt a backup payload into a versioned JSON envelope using PBKDF2 + AES-GCM.
 * Passphrase bytes are never trimmed.
 * @param {unknown} payload
 * @param {string} passphrase
 * @param {{ iterations?: number }} [options]
 */
export async function encryptSettingsBackup(
  payload,
  passphrase,
  { iterations = DEFAULT_KDF_ITERATIONS } = {},
) {
  if (
    typeof passphrase !== "string" ||
    passphrase.length < MIN_PASSPHRASE_LENGTH ||
    passphrase.trim().length === 0
  ) {
    throw new SettingsBackupError(
      "invalid_passphrase",
      `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`,
    );
  }
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_KDF_ITERATIONS ||
    iterations > MAX_KDF_ITERATIONS
  ) {
    throw new RangeError(
      `KDF iterations must be an integer between ${MIN_KDF_ITERATIONS} and ${MAX_KDF_ITERATIONS}.`,
    );
  }

  const normalized = validateBackupPayload(payload);
  const subtle = getSubtleCrypto();
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveAesKey(passphrase, salt, iterations, ["encrypt"]);

  const envelopeHeader = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    kdf: {
      name: KDF_NAME,
      hash: KDF_HASH,
      iterations,
    },
    cipher: {
      name: CIPHER_NAME,
    },
  };
  const additionalData = encodeEnvelopeAad(envelopeHeader);
  const plaintext = textEncoder.encode(JSON.stringify(normalized));
  const encrypted = await subtle.encrypt(
    { name: CIPHER_NAME, iv, additionalData },
    key,
    plaintext,
  );

  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    kdf: {
      name: KDF_NAME,
      hash: KDF_HASH,
      iterations,
      salt: bytesToBase64(salt),
    },
    cipher: {
      name: CIPHER_NAME,
      iv: bytesToBase64(iv),
    },
    ciphertext: bytesToBase64(new Uint8Array(encrypted)),
  };
}

/**
 * Serialize an encrypted envelope as formatted JSON.
 * @param {object} envelope
 * @returns {string}
 */
export function serializeSettingsBackup(envelope) {
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

/**
 * Generate a safe export filename for the backup JSON file.
 * @param {{ includeApiKeys?: boolean, now?: Date }} [options]
 * @returns {string}
 */
export function backupFilename({ includeApiKeys = true, now = new Date() } = {}) {
  const year = String(now.getUTCFullYear()).padStart(4, "0");
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const day = String(now.getUTCDate()).padStart(2, "0");
  const kind = includeApiKeys ? "settings" : "config";
  return `inference-bridge-${kind}-${year}-${month}-${day}.json`;
}

/**
 * Parse and validate an encrypted backup JSON envelope.
 * @param {string | unknown} input
 */
export function parseBackupEnvelope(input) {
  let raw = input;
  if (typeof input === "string") {
    if (textEncoder.encode(input).byteLength > MAX_BACKUP_BYTES) {
      throw new SettingsBackupError(
        "malformed_file",
        "Backup file is too large (maximum 2 MB).",
      );
    }
    try {
      raw = JSON.parse(input);
    } catch {
      throw new SettingsBackupError(
        "malformed_file",
        "Backup file is not valid JSON.",
      );
    }
  }

  if (!isPlainObject(raw) || raw.format !== BACKUP_FORMAT) {
    throw new SettingsBackupError(
      "malformed_file",
      "This file is not an Inference Bridge encrypted settings backup.",
    );
  }
  if (!Number.isInteger(raw.version)) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup file version is missing or invalid.",
    );
  }
  if (raw.version !== BACKUP_VERSION) {
    throw new SettingsBackupError(
      "unsupported_version",
      `This backup uses format version ${raw.version}, which is not supported by this version of Inference Bridge. Update the extension and try again.`,
    );
  }

  if (!isPlainObject(raw.kdf) || !isPlainObject(raw.cipher)) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup file is missing encryption metadata.",
    );
  }

  const { kdf, cipher } = raw;
  if (
    kdf.name !== KDF_NAME ||
    kdf.hash !== KDF_HASH ||
    !Number.isInteger(kdf.iterations) ||
    kdf.iterations < MIN_KDF_ITERATIONS ||
    kdf.iterations > MAX_KDF_ITERATIONS
  ) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup file uses unsupported or invalid key derivation parameters.",
    );
  }

  const salt = base64ToBytes(kdf.salt, "salt");
  if (salt.length !== SALT_BYTES) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup file is malformed (invalid salt length).",
    );
  }

  if (cipher.name !== CIPHER_NAME) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup file uses an unsupported cipher.",
    );
  }

  const iv = base64ToBytes(cipher.iv, "IV");
  if (iv.length !== IV_BYTES) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup file is malformed (invalid IV length).",
    );
  }

  const ciphertext = base64ToBytes(raw.ciphertext, "ciphertext");
  if (ciphertext.length < GCM_TAG_BYTES) {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup file is truncated or corrupted.",
    );
  }

  return {
    envelope: {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      kdf: {
        name: KDF_NAME,
        hash: KDF_HASH,
        iterations: kdf.iterations,
        salt: kdf.salt,
      },
      cipher: {
        name: CIPHER_NAME,
        iv: cipher.iv,
      },
      ciphertext: raw.ciphertext,
    },
    salt,
    iv,
    ciphertext,
  };
}

/**
 * Decrypt and validate an encrypted settings backup.
 * @param {string | unknown} input
 * @param {string} passphrase
 */
export async function decryptSettingsBackup(input, passphrase) {
  if (typeof passphrase !== "string" || passphrase.length === 0) {
    throw new SettingsBackupError(
      "invalid_passphrase",
      "Enter the backup passphrase.",
    );
  }

  const { envelope, salt, iv, ciphertext } = parseBackupEnvelope(input);
  const subtle = getSubtleCrypto();
  const key = await deriveAesKey(passphrase, salt, envelope.kdf.iterations, [
    "decrypt",
  ]);
  const additionalData = encodeEnvelopeAad(envelope);

  let decrypted;
  try {
    decrypted = await subtle.decrypt(
      { name: CIPHER_NAME, iv, additionalData },
      key,
      ciphertext,
    );
  } catch {
    throw new SettingsBackupError(
      "wrong_passphrase",
      "Incorrect passphrase or corrupted backup file.",
    );
  }

  let parsed;
  try {
    const json = textDecoder.decode(decrypted);
    parsed = JSON.parse(json);
  } catch {
    throw new SettingsBackupError(
      "malformed_file",
      "Backup data is malformed.",
    );
  }

  return validateBackupPayload(parsed);
}

/**
 * @param {string} providerId
 * @param {{ firefox?: boolean, safari?: boolean }} options
 */
function isUnavailableBuiltInForOptions(providerId, options) {
  const firefox = options.firefox ?? isFirefoxBuild();
  const safari = options.safari ?? isSafariBuild();
  if (providerId === "on-device") return firefox || safari;
  if (providerId === "ollama") return safari;
  return false;
}

/**
 * Inspect a decrypted backup payload for the Options review UI.
 * @param {unknown} rawPayload
 * @param {{ firefox?: boolean, safari?: boolean, existingHostPermissions?: Set<string> }} [options]
 */
export function inspectSettingsBackup(rawPayload, options = {}) {
  const payload = validateBackupPayload(rawPayload);
  const { settings, includes } = payload;
  const existingHostPermissions = options.existingHostPermissions;

  /** @type {Array<{ endpoint: any, originPattern: string, hasPermission: boolean }>} */
  const supportedCompat = [];
  /** @type {Array<{ endpoint: any, reason: "unsupported_browser" }>} */
  const unsupportedCompat = [];
  const missingPermissionSet = new Set();

  for (const endpoint of /** @type {any[]} */ (settings.compatEndpoints)) {
    const originPattern = originPatternFromBaseUrl(endpoint.baseUrl, {
      firefox: options.firefox,
      safari: options.safari,
    });
    if (!originPattern) {
      unsupportedCompat.push({ endpoint, reason: "unsupported_browser" });
      continue;
    }
    const hasPermission = Boolean(existingHostPermissions?.has(originPattern));
    supportedCompat.push({ endpoint, originPattern, hasPermission });
    if (!hasPermission) missingPermissionSet.add(originPattern);
  }

  const unavailableBuiltIns = new Set();
  const checkProvider = (pid) => {
    if (
      typeof pid === "string" &&
      KNOWN_BUILTIN_PROVIDER_IDS.has(pid) &&
      isUnavailableBuiltInForOptions(pid, options)
    ) {
      unavailableBuiltIns.add(pid);
    }
  };

  checkProvider(settings.defaultProviderId);
  for (const pid of Object.keys(/** @type {Record<string, unknown>} */ (settings.defaultModels))) {
    checkProvider(pid);
  }
  if (includes.apiKeys) {
    for (const pid of Object.keys(/** @type {Record<string, unknown>} */ (settings.apiKeys || {}))) {
      checkProvider(pid);
    }
  }
  for (const route of Object.values(/** @type {Record<string, any>} */ (settings.operationDefaults))) {
    checkProvider(route?.providerId);
  }
  if (includes.siteAccess) {
    for (const grant of Object.values(/** @type {Record<string, any>} */ (settings.allowedOrigins || {}))) {
      checkProvider(grant?.providerId);
    }
    for (const ops of Object.values(/** @type {Record<string, any>} */ (settings.operationGrants || {}))) {
      for (const grant of Object.values(ops || {})) {
        checkProvider(grant?.providerId);
      }
    }
  }

  const compatById = new Map(
    /** @type {Array<{ id: string, name: string }>} */ (
      settings.compatEndpoints
    ).map((endpoint) => [endpoint.id, endpoint]),
  );
  const compatIds = new Set(compatById.keys());

  const apiKeyEntries = includes.apiKeys
    ? Object.keys(/** @type {Record<string, string>} */ (settings.apiKeys || {}))
    : [];
  const recognizedApiKeyIds = [];
  const ignoredApiKeyProviderIds = [];
  for (const pid of apiKeyEntries) {
    if (isExportableProviderId(pid, compatIds, { allowOnDevice: false })) {
      recognizedApiKeyIds.push(pid);
    } else {
      ignoredApiKeyProviderIds.push(pid);
    }
  }
  recognizedApiKeyIds.sort((a, b) =>
    providerDisplayName(a, compatById).localeCompare(
      providerDisplayName(b, compatById),
    ),
  );
  ignoredApiKeyProviderIds.sort();

  const apiKeyLabels = recognizedApiKeyIds.map((pid) =>
    providerDisplayName(pid, compatById),
  );
  const defaultProviderId = /** @type {string} */ (settings.defaultProviderId);
  const sortedUnavailableBuiltIns = [...unavailableBuiltIns].sort();

  let operationGrantCount = 0;
  if (includes.siteAccess) {
    for (const ops of Object.values(/** @type {Record<string, any>} */ (settings.operationGrants || {}))) {
      operationGrantCount += Object.keys(ops || {}).length;
    }
  }

  return {
    exportedAt: payload.exportedAt,
    version: payload.version,
    includes,
    supportedCompat,
    unsupportedCompat,
    missingPermissionPatterns: [...missingPermissionSet],
    apiKeyProviderIds: recognizedApiKeyIds,
    apiKeyLabels,
    ignoredApiKeyProviderIds,
    defaultProviderId,
    defaultProviderLabel: providerDisplayName(defaultProviderId, compatById),
    chatReasoningEffort: /** @type {string} */ (settings.chatReasoningEffort),
    hasOperationDefaults:
      Object.keys(/** @type {Record<string, unknown>} */ (settings.operationDefaults)).length > 0,
    siteCounts: {
      allowed: includes.siteAccess
        ? Object.keys(/** @type {Record<string, unknown>} */ (settings.allowedOrigins || {})).length
        : 0,
      operationGrants: operationGrantCount,
      blocked: includes.siteAccess
        ? Object.keys(/** @type {Record<string, unknown>} */ (settings.blockedOrigins || {})).length
        : 0,
      reasoning: includes.siteAccess
        ? Object.keys(/** @type {Record<string, unknown>} */ (settings.originChatReasoningEfforts || {})).length
        : 0,
    },
    unavailableBuiltIns: sortedUnavailableBuiltIns,
    unavailableBuiltInLabels: sortedUnavailableBuiltIns.map((pid) =>
      providerDisplayName(pid, compatById),
    ),
  };
}

/**
 * Pure merge/replace planner used by storage-local.js inside the Web Lock.
 * @param {any} current
 * @param {unknown} rawPayload
 * @param {{
 *   mode?: "merge" | "replace",
 *   includeApiKeys?: boolean,
 *   includeCompat?: boolean,
 *   includeDefaults?: boolean,
 *   includeSiteAccess?: boolean,
 *   permittedCompatIds?: Set<string>,
 * }} options
 * @param {{
 *   defaultProviderId: string,
 *   defaultModels: Readonly<Record<string, string>>,
 *   isCompatProviderId: (id: string) => boolean,
 *   isPlausibleModelForProvider: (providerId: string, model: string) => boolean,
 *   isUnavailableBuiltInProviderId: (providerId: string) => boolean,
 *   normalizeProviderId: (providerId: string | undefined) => string,
 *   hasStoredApiKey: (value: unknown) => boolean,
 *   normalizeCompatEndpoints: (value: unknown) => any[],
 *   compatEndpointsForBrowser: (endpoints: any[]) => any[],
 * }} storageHelpers
 */
export function computeSettingsImportPatch(
  current,
  rawPayload,
  options,
  storageHelpers,
) {
  const payload = validateBackupPayload(rawPayload);
  const {
    mode = "merge",
    includeApiKeys = true,
    includeCompat = true,
    includeDefaults = true,
    includeSiteAccess = true,
    permittedCompatIds,
  } = options || {};

  if (mode !== "merge" && mode !== "replace") {
    throw new RangeError(`Invalid import mode: ${String(mode)}`);
  }

  const {
    defaultProviderId: fallbackDefaultProviderId,
    defaultModels: fallbackDefaultModels,
    isCompatProviderId,
    isPlausibleModelForProvider,
    isUnavailableBuiltInProviderId,
    normalizeProviderId,
    hasStoredApiKey,
    normalizeCompatEndpoints,
    compatEndpointsForBrowser,
  } = storageHelpers;

  const isKnownUsableProvider = (pid, validCompatIds) => {
    if (typeof pid !== "string" || !pid) return false;
    if (isCompatProviderId(pid)) return validCompatIds.has(pid);
    return (
      KNOWN_BUILTIN_PROVIDER_IDS.has(pid) &&
      !isUnavailableBuiltInProviderId(pid)
    );
  };

  const imported = {
    compatEndpoints: 0,
    apiKeys: 0,
    defaultModels: 0,
    operationDefaults: 0,
    allowedOrigins: 0,
    operationGrants: 0,
    blockedOrigins: 0,
    originChatReasoningEfforts: 0,
    defaultProvider: false,
  };

  /** @type {{
   *   compatEndpoints: Array<{ id: string, name: string, baseUrl: string, reason: "unsupported_browser" | "permission_denied" }>,
   *   apiKeys: string[],
   *   defaultProviderId: string | null,
   *   defaultModels: string[],
   *   operationDefaults: string[],
   *   allowedOrigins: number,
   *   operationGrants: number,
   * }} */
  const skipped = {
    compatEndpoints: [],
    apiKeys: [],
    defaultProviderId: null,
    defaultModels: [],
    operationDefaults: [],
    allowedOrigins: 0,
    operationGrants: 0,
  };

  const src = payload.settings;
  /** @type {Record<string, unknown>} */
  const patch = {};

  // Step A: Custom OpenAI-compatible endpoints
  let nextCompatEndpoints = current.compatEndpoints.map((e) => ({ ...e }));
  if (includeCompat) {
    const acceptedCompat = [];
    for (const endpoint of /** @type {any[]} */ (src.compatEndpoints)) {
      if (!originPatternFromBaseUrl(endpoint.baseUrl)) {
        skipped.compatEndpoints.push({
          id: endpoint.id,
          name: endpoint.name,
          baseUrl: endpoint.baseUrl,
          reason: "unsupported_browser",
        });
        continue;
      }
      if (permittedCompatIds && !permittedCompatIds.has(endpoint.id)) {
        skipped.compatEndpoints.push({
          id: endpoint.id,
          name: endpoint.name,
          baseUrl: endpoint.baseUrl,
          reason: "permission_denied",
        });
        continue;
      }
      acceptedCompat.push({ ...endpoint });
    }
    imported.compatEndpoints = acceptedCompat.length;

    if (mode === "replace") {
      nextCompatEndpoints = acceptedCompat;
    } else {
      const merged = current.compatEndpoints.map((e) => ({ ...e }));
      const indexById = new Map(merged.map((e, index) => [e.id, index]));
      for (const endpoint of acceptedCompat) {
        const existingIndex = indexById.get(endpoint.id);
        if (existingIndex !== undefined) {
          merged[existingIndex] = endpoint;
        } else {
          indexById.set(endpoint.id, merged.length);
          merged.push(endpoint);
        }
      }
      nextCompatEndpoints = merged;
    }

    nextCompatEndpoints = compatEndpointsForBrowser(
      normalizeCompatEndpoints(nextCompatEndpoints),
    );
    patch.compatEndpoints = nextCompatEndpoints;
  }

  const validCompatIds = new Set(nextCompatEndpoints.map((e) => e.id));

  // Step B: API keys (preserve surviving existing keys when excluded or config-only)
  /** @type {Record<string, string>} */
  let nextApiKeys = { ...current.apiKeys };
  const applyingApiKeys = Boolean(includeApiKeys && payload.includes.apiKeys);
  if (applyingApiKeys) {
    if (mode === "replace") nextApiKeys = {};
    for (const [pid, key] of safeEntries(
      /** @type {Record<string, unknown>} */ (src.apiKeys || {}),
    )) {
      if (
        isKnownUsableProvider(pid, validCompatIds) &&
        hasStoredApiKey(key)
      ) {
        nextApiKeys[pid] = /** @type {string} */ (key).trim();
        imported.apiKeys += 1;
      } else {
        skipped.apiKeys.push(pid);
      }
    }
  }
  for (const pid of Object.keys(nextApiKeys)) {
    if (
      (isCompatProviderId(pid) && !validCompatIds.has(pid)) ||
      isUnavailableBuiltInProviderId(pid)
    ) {
      delete nextApiKeys[pid];
    }
  }
  if (applyingApiKeys || includeCompat) {
    patch.apiKeys = nextApiKeys;
  }

  // Step C: Default provider, models, chat reasoning effort, operation defaults
  let nextDefaultProviderId = current.defaultProviderId;
  /** @type {Record<string, string>} */
  let nextDefaultModels = { ...current.defaultModels };
  /** @type {Record<string, any>} */
  let nextOperationDefaults = { ...current.operationDefaults };

  if (includeDefaults) {
    patch.chatReasoningEffort = normalizeChatReasoningEffort(
      src.chatReasoningEffort,
    );

    if (mode === "replace") nextDefaultModels = {};
    for (const [pid, model] of safeEntries(
      /** @type {Record<string, unknown>} */ (src.defaultModels || {}),
    )) {
      if (
        typeof model === "string" &&
        isKnownUsableProvider(pid, validCompatIds) &&
        isPlausibleModelForProvider(pid, model)
      ) {
        nextDefaultModels[pid] = model.trim();
        imported.defaultModels += 1;
      } else {
        skipped.defaultModels.push(pid);
      }
    }
    if (Object.keys(nextDefaultModels).length === 0) {
      nextDefaultModels = { ...fallbackDefaultModels };
    }

    const candidateDefault = /** @type {string} */ (src.defaultProviderId);
    if (isKnownUsableProvider(candidateDefault, validCompatIds)) {
      nextDefaultProviderId = candidateDefault;
      imported.defaultProvider = true;
    } else {
      skipped.defaultProviderId = candidateDefault;
      if (mode === "replace") {
        nextDefaultProviderId = fallbackDefaultProviderId;
      } else if (!isKnownUsableProvider(nextDefaultProviderId, validCompatIds)) {
        nextDefaultProviderId = fallbackDefaultProviderId;
      }
    }

    if (mode === "replace") nextOperationDefaults = {};
    for (const operation of EXPERIMENTAL_OPERATIONS) {
      const route = /** @type {Record<string, any>} */ (src.operationDefaults)[
        operation
      ];
      if (!route) continue;
      if (isKnownUsableProvider(route.providerId, validCompatIds)) {
        nextOperationDefaults[operation] = { ...route };
        imported.operationDefaults += 1;
      } else {
        skipped.operationDefaults.push(operation);
      }
    }
  }

  // Scrub orphaned compat / unavailable built-in references in defaults
  for (const pid of Object.keys(nextDefaultModels)) {
    if (
      (isCompatProviderId(pid) && !validCompatIds.has(pid)) ||
      isUnavailableBuiltInProviderId(pid)
    ) {
      delete nextDefaultModels[pid];
    }
  }
  if (Object.keys(nextDefaultModels).length === 0) {
    nextDefaultModels = { ...fallbackDefaultModels };
  }
  if (
    (isCompatProviderId(nextDefaultProviderId) &&
      !validCompatIds.has(nextDefaultProviderId)) ||
    isUnavailableBuiltInProviderId(nextDefaultProviderId)
  ) {
    nextDefaultProviderId = fallbackDefaultProviderId;
  }
  for (const operation of EXPERIMENTAL_OPERATIONS) {
    const route = nextOperationDefaults[operation];
    if (
      route &&
      ((isCompatProviderId(route.providerId) &&
        !validCompatIds.has(route.providerId)) ||
        isUnavailableBuiltInProviderId(route.providerId))
    ) {
      delete nextOperationDefaults[operation];
    }
  }
  if (includeDefaults || includeCompat) {
    patch.defaultProviderId = nextDefaultProviderId;
    patch.defaultModels = nextDefaultModels;
    patch.operationDefaults = nextOperationDefaults;
  }

  // Step D: Site grants, blocks, and per-origin reasoning overrides
  let nextAllowed = { ...current.allowedOrigins };
  let nextBlocked = { ...current.blockedOrigins };
  let nextOpGrants = structuredClone(current.operationGrants);
  let nextOriginReasoning = { ...current.originChatReasoningEfforts };
  const nextOriginLastUsed = { ...current.originLastUsed };
  const nextOpLastUsed = structuredClone(current.operationLastUsed);
  let lastUsedChanged = false;

  const applyingSiteAccess = Boolean(
    includeSiteAccess && payload.includes.siteAccess,
  );
  if (applyingSiteAccess) {
    if (mode === "replace") {
      nextAllowed = {};
      nextBlocked = {};
      nextOpGrants = {};
      nextOriginReasoning = {};
    }

    const importedBlockedSet = new Set();
    for (const [origin, block] of safeEntries(
      /** @type {Record<string, any>} */ (src.blockedOrigins || {}),
    )) {
      importedBlockedSet.add(origin);
      nextBlocked[origin] = { blockedAt: sanitizeTimestamp(block?.blockedAt) };
      delete nextAllowed[origin];
      delete nextOpGrants[origin];
      if (origin in nextOriginLastUsed) {
        delete nextOriginLastUsed[origin];
        lastUsedChanged = true;
      }
      if (origin in nextOpLastUsed) {
        delete nextOpLastUsed[origin];
        lastUsedChanged = true;
      }
      imported.blockedOrigins += 1;
    }

    for (const [origin, grant] of safeEntries(
      /** @type {Record<string, any>} */ (src.allowedOrigins || {}),
    )) {
      if (importedBlockedSet.has(origin)) {
        skipped.allowedOrigins += 1;
        continue;
      }
      const pid = normalizeProviderId(grant?.providerId);
      const model =
        typeof grant?.model === "string" && grant.model.trim()
          ? grant.model.trim()
          : undefined;
      if (
        !isKnownUsableProvider(pid, validCompatIds) ||
        (model !== undefined && !isPlausibleModelForProvider(pid, model))
      ) {
        skipped.allowedOrigins += 1;
        continue;
      }
      nextAllowed[origin] = { ...grant, providerId: pid };
      delete nextBlocked[origin];
      imported.allowedOrigins += 1;
    }

    for (const [origin, ops] of safeEntries(
      /** @type {Record<string, any>} */ (src.operationGrants || {}),
    )) {
      if (!isPlainObject(ops)) continue;
      for (const operation of EXPERIMENTAL_OPERATIONS) {
        const grant = ops[operation];
        if (!grant) continue;
        if (
          importedBlockedSet.has(origin) ||
          !isKnownUsableProvider(grant.providerId, validCompatIds)
        ) {
          skipped.operationGrants += 1;
          continue;
        }
        nextOpGrants[origin] = {
          ...(nextOpGrants[origin] || {}),
          [operation]: { ...grant },
        };
        delete nextBlocked[origin];
        imported.operationGrants += 1;
      }
    }

    for (const [origin, rawEffort] of safeEntries(
      /** @type {Record<string, unknown>} */ (src.originChatReasoningEfforts || {}),
    )) {
      const effort = normalizeSiteChatReasoningEffort(rawEffort);
      if (effort !== "global") {
        nextOriginReasoning[origin] = effort;
        imported.originChatReasoningEfforts += 1;
      }
    }
  }

  // Scrub orphaned compat references from site grants if compat endpoints changed
  if (includeCompat || applyingSiteAccess) {
    for (const [origin, grant] of Object.entries(nextAllowed)) {
      const pid = normalizeProviderId(grant?.providerId);
      if (
        (isCompatProviderId(pid) && !validCompatIds.has(pid)) ||
        isUnavailableBuiltInProviderId(pid)
      ) {
        delete nextAllowed[origin];
      }
    }
    for (const [origin, ops] of Object.entries(nextOpGrants)) {
      for (const operation of EXPERIMENTAL_OPERATIONS) {
        const route = ops[operation];
        if (
          route &&
          ((isCompatProviderId(route.providerId) &&
            !validCompatIds.has(route.providerId)) ||
            isUnavailableBuiltInProviderId(route.providerId))
        ) {
          delete ops[operation];
        }
      }
      if (Object.keys(ops).length === 0) {
        delete nextOpGrants[origin];
      }
    }
    for (const [origin, entry] of Object.entries(nextOriginLastUsed)) {
      if (
        (isCompatProviderId(entry.providerId) &&
          !validCompatIds.has(entry.providerId)) ||
        isUnavailableBuiltInProviderId(entry.providerId)
      ) {
        delete nextOriginLastUsed[origin];
        lastUsedChanged = true;
      }
    }
    for (const [origin, ops] of Object.entries(nextOpLastUsed)) {
      for (const operation of EXPERIMENTAL_OPERATIONS) {
        const route = ops[operation];
        if (
          route &&
          ((isCompatProviderId(route.providerId) &&
            !validCompatIds.has(route.providerId)) ||
            isUnavailableBuiltInProviderId(route.providerId))
        ) {
          delete ops[operation];
          lastUsedChanged = true;
        }
      }
      if (Object.keys(ops).length === 0) {
        delete nextOpLastUsed[origin];
        lastUsedChanged = true;
      }
    }
  }

  if (applyingSiteAccess || includeCompat) {
    patch.allowedOrigins = nextAllowed;
    patch.blockedOrigins = nextBlocked;
    patch.operationGrants = nextOpGrants;
  }
  if (applyingSiteAccess) {
    patch.originChatReasoningEfforts = nextOriginReasoning;
  }
  if (lastUsedChanged) {
    patch.originLastUsed = nextOriginLastUsed;
    patch.operationLastUsed = nextOpLastUsed;
  }

  return { patch, imported, skipped };
}
