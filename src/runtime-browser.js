/** Browser-specific behavior is keyed to the installed manifest, not a UA string. */
export function isFirefoxBuild() {
  return Boolean(
    typeof chrome !== "undefined" &&
      chrome.runtime?.getManifest?.().browser_specific_settings?.gecko
  );
}

export function isSafariBuild() {
  return Boolean(
    typeof chrome !== "undefined" &&
      chrome.runtime?.getManifest?.().browser_specific_settings?.safari
  );
}

/**
 * Local loopback Ollama (`http://localhost:11434`) is enabled when the build
 * declares a localhost host permission (Chrome, Firefox, and macOS Safari).
 * iOS Safari omits localhost host grants and DNR.
 */
export function supportsLocalOllamaBuild() {
  if (!isSafariBuild()) return true;
  const hosts = chrome.runtime?.getManifest?.().host_permissions;
  return Array.isArray(hosts) && hosts.some((pattern) =>
    typeof pattern === "string" && /^http:\/\/localhost(?::\d+)?\//.test(pattern)
  );
}

const LOOPBACK_OPTIONAL_PATTERNS = new Set([
  "http://*/*",
  "http://localhost/*",
  "http://127.0.0.1/*",
  "http://[::1]/*",
]);

/**
 * HTTP loopback OpenAI-compatible servers are enabled on macOS Safari via
 * optional loopback host permissions, while iOS Safari remains HTTPS-only.
 */
export function supportsLoopbackHttpCompatBuild() {
  if (!isSafariBuild()) return true;
  const optionalHosts = chrome.runtime?.getManifest?.().optional_host_permissions;
  return Array.isArray(optionalHosts) && optionalHosts.some((pattern) =>
    typeof pattern === "string" && LOOPBACK_OPTIONAL_PATTERNS.has(pattern)
  );
}

/**
 * Desktop browsers (including macOS Safari) open approval prompts in popup
 * windows when `chrome.windows.create` is available; iOS Safari falls back to
 * an approval tab.
 */
export function supportsApprovalPopupWindow() {
  if (!isSafariBuild()) return true;
  return typeof chrome !== "undefined" && typeof chrome.windows?.create === "function";
}
