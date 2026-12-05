/**
 * Optional host-permission helpers for user-configured OpenAI-compatible
 * endpoints. Firefox match patterns are host-scoped because ports are invalid
 * there; fetch URLs still retain and enforce the configured port.
 */

import { isLoopbackHostname } from "./loopback-origin-bypass.js";
import { isFirefoxBuild, isSafariBuild } from "./runtime-browser.js";

const BUILTIN_HOST_PATTERNS = Object.freeze({
  openai: "https://api.openai.com/*",
  anthropic: "https://api.anthropic.com/*",
  gemini: "https://generativelanguage.googleapis.com/*",
  openrouter: "https://openrouter.ai/*",
  ppq: "https://api.ppq.ai/*",
  ollama: "http://localhost/*",
  "ollama-cloud": "https://ollama.com/*",
  "ollama-web-search": "https://ollama.com/*",
});

/**
 * Where the user restores revoked optional host access.
 * Built-in host checks apply on Firefox and Safari.
 */
export function revokedHostAccessRestoreHint() {
  if (isSafariBuild()) return "Safari extension settings";
  if (isFirefoxBuild()) return "Firefox add-on settings";
  return "extension settings";
}

/** @param {string} label */
export function revokedHostAccessMessage(label) {
  return `Host access for ${label} was revoked. Restore it in ${revokedHostAccessRestoreHint()}.`;
}

/** @param {string} label */
export function missingHostAccessMessage(label) {
  if (isSafariBuild()) {
    return `Safari has not granted host access for ${label} yet. Click Grant host access or allow it in Safari extension settings.`;
  }
  if (isFirefoxBuild()) {
    return `Host access for ${label} is not granted. Click Grant host access or restore it in Firefox add-on settings.`;
  }
  return revokedHostAccessMessage(label);
}

/**
 * Firefox and Safari users can revoke install-time host grants in extension
 * settings. Chrome keeps those hosts for the installed MV3 package.
 */
export async function hasBuiltInHostPermission(providerId) {
  if (!isFirefoxBuild() && !isSafariBuild()) return true;
  const pattern = BUILTIN_HOST_PATTERNS[providerId];
  if (!pattern) return true;
  if (!chrome.permissions?.contains) return false;
  return chrome.permissions.contains({ origins: [pattern] });
}

/**
 * Request host permission for a built-in provider from a user gesture (e.g.
 * Options button click) in Safari or Firefox.
 * @param {string} providerId
 * @returns {Promise<boolean>}
 */
export async function requestBuiltInHostPermission(providerId) {
  if (!isFirefoxBuild() && !isSafariBuild()) return true;
  const pattern = BUILTIN_HOST_PATTERNS[providerId];
  if (!pattern) return true;
  if (typeof chrome === "undefined" || !chrome.permissions?.request) {
    return false;
  }
  try {
    return Boolean(await chrome.permissions.request({ origins: [pattern] }));
  } catch {
    return false;
  }
}

/**
 * Normalize a user-entered OpenAI-compatible base URL.
 * Trims, requires http(s), strips a trailing slash, and ensures the path ends
 * at a `/v1` segment. Pasted endpoint URLs like `/v1/models` or
 * `/v1/chat/completions` are truncated to the `/v1` base; origins without `/v1`
 * get `/v1` appended.
 *
 * @param {unknown} input
 * @returns {string | null}
 */
export function normalizeCompatBaseUrl(input) {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;

  let url;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname) return null;

  let path = url.pathname.replace(/\/+$/, "");
  const v1Match = path.match(/^(.*?\/v1)(?:\/|$)/);
  if (v1Match) {
    path = v1Match[1];
  } else if (!path || path === "") {
    path = "/v1";
  } else {
    path = `${path}/v1`;
  }

  return `${url.protocol}//${url.host}${path}`;
}

/**
 * Match pattern for chrome.permissions.request / contains.
 * Both Firefox and Safari WebKit reject explicit ports in match patterns, so
 * patterns are host-scoped there while fetch URLs still enforce the saved port.
 * @param {string} baseUrl
 * @param {{ firefox?: boolean, safari?: boolean }} [options]
 * @returns {string | null}
 */
export function originPatternFromBaseUrl(baseUrl, options = {}) {
  if (typeof baseUrl !== "string" || !baseUrl.trim()) return null;
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname) return null;
  const firefox = options.firefox ?? isFirefoxBuild();
  const safari = options.safari ?? isSafariBuild();
  if (firefox && url.protocol === "http:" && !isLoopbackHostname(url.hostname)) {
    return null;
  }
  if (safari && url.protocol === "http:") {
    return null;
  }
  return `${url.protocol}//${firefox || safari ? url.hostname : url.host}/*`;
}

/**
 * @param {string} baseUrl
 * @returns {Promise<boolean>}
 */
export async function hasHostPermissionForBaseUrl(baseUrl) {
  const pattern = originPatternFromBaseUrl(baseUrl);
  if (!pattern) return false;
  if (typeof chrome === "undefined" || !chrome.permissions?.contains) {
    return false;
  }
  return chrome.permissions.contains({ origins: [pattern] });
}

/**
 * Must be called from a user gesture (e.g. Options save click).
 * @param {string} baseUrl
 * @returns {Promise<boolean>}
 */
export async function requestHostPermissionForBaseUrl(baseUrl) {
  const pattern = originPatternFromBaseUrl(baseUrl);
  if (!pattern) return false;
  if (typeof chrome === "undefined" || !chrome.permissions?.request) {
    return false;
  }
  return chrome.permissions.request({ origins: [pattern] });
}
