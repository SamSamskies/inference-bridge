/** Firefox desktop uses the native sidebar; Firefox for Android opens a tab. */
export function openChat() {
  const sidebar = globalThis.browser?.sidebarAction || chrome.sidebarAction;
  if (typeof sidebar?.open === "function") {
    return sidebar.open();
  }
  return chrome.tabs.create({
    url: chrome.runtime.getURL("ui/chat.html"),
    active: true,
  });
}
