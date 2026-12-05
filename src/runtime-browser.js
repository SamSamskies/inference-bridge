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
 * Desktop browsers (including macOS Safari) open approval prompts in popup
 * windows when `chrome.windows.create` is available; iOS Safari falls back to
 * an approval tab.
 */
export function supportsApprovalPopupWindow() {
  if (!isSafariBuild()) return true;
  return typeof chrome !== "undefined" && typeof chrome.windows?.create === "function";
}
