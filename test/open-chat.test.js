import { beforeEach, describe, expect, it, vi } from "vitest";
import { openChat } from "../src/open-chat.js";
import { openChat as openFirefoxChat } from "../firefox/open-chat.js";

beforeEach(() => {
  vi.stubGlobal("chrome", { sidePanel: { open: vi.fn(async () => {}) } });
  vi.stubGlobal("browser", undefined);
});
describe("chat entry point", () => {
  it("opens the global panel synchronously with a real browser window id", async () => {
    const result = openChat(42);
    expect(chrome.sidePanel.open).toHaveBeenCalledWith({ windowId: 42 });
    await result;
  });
  it("does not pass windows API sentinels to the side panel API", async () => {
    await expect(openChat(-2)).rejects.toThrow("not ready");
    expect(chrome.sidePanel.open).not.toHaveBeenCalled();
  });
  it("uses the Firefox sidebar when sidePanel is unavailable", async () => {
    chrome.sidePanel = undefined;
    vi.stubGlobal("browser", { sidebarAction: { open: vi.fn(async () => {}) } });
    await openChat();
    expect(browser.sidebarAction.open).toHaveBeenCalledOnce();
  });
  it("opens a foreground chat tab in Firefox for Android when sidebarAction is unavailable", async () => {
    chrome.sidePanel = undefined;
    chrome.runtime = {
      getManifest: () => ({ browser_specific_settings: { gecko: {}, gecko_android: { strict_min_version: "142.0" } } }),
      getURL: (path) => `moz-extension://test/${path}`,
    };
    chrome.tabs = { create: vi.fn(async () => ({ id: 1 })) };
    await openChat();
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: "moz-extension://test/ui/chat.html",
      active: true,
    });
  });
  it("opens a foreground chat tab in Safari without a browser window id", async () => {
    chrome.runtime = {
      getManifest: () => ({ browser_specific_settings: { safari: {} } }),
      getURL: (path) => `safari-web-extension://test/${path}`,
    };
    chrome.tabs = { create: vi.fn(async () => ({ id: 1 })) };
    await openChat();
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: "safari-web-extension://test/ui/chat.html",
      active: true,
    });
    expect(chrome.sidePanel.open).not.toHaveBeenCalled();
  });
});

describe("firefox openChat module", () => {
  it("opens the native sidebar when sidebarAction.open is available", async () => {
    vi.stubGlobal("browser", { sidebarAction: { open: vi.fn(async () => {}) } });
    await openFirefoxChat();
    expect(browser.sidebarAction.open).toHaveBeenCalledOnce();
  });
  it("falls back to a foreground chat tab when sidebarAction is unavailable", async () => {
    chrome.runtime = {
      getURL: (path) => `moz-extension://test/${path}`,
    };
    chrome.tabs = { create: vi.fn(async () => ({ id: 1 })) };
    await openFirefoxChat();
    expect(chrome.tabs.create).toHaveBeenCalledWith({
      url: "moz-extension://test/ui/chat.html",
      active: true,
    });
  });
});
