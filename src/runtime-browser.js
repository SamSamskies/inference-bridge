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
 * windows when `chrome.windows.create` is available; iOS Safari and Firefox
 * for Android fall back to an approval tab.
 */
export function supportsApprovalPopupWindow() {
  return typeof chrome !== "undefined" && typeof chrome.windows?.create === "function";
}

/**
 * Firefox for Android runs the Firefox manifest without `chrome.windows.create`
 * (or desktop sidebar).
 */
export function isFirefoxAndroid() {
  return isFirefoxBuild() && !supportsApprovalPopupWindow();
}
