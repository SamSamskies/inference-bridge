// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";

const $ = (id) => document.getElementById(id);

async function mountFirefoxAndroidOptions() {
  vi.resetModules();
  document.documentElement.innerHTML = readFileSync("ui/options.html", "utf8");

  const chromeMock = installChromeMock();
  chromeMock.setManifest({
    browser_specific_settings: {
      gecko: { strict_min_version: "140.0" },
      gecko_android: { strict_min_version: "142.0" },
    },
  });
  delete chrome.windows;
  chrome.runtime.getURL = (path) => `moz-extension://test/${path}`;
  chrome.tabs = {
    create: vi.fn(async () => ({ id: 1 })),
  };
  chrome.permissions = {
    contains: vi.fn(async () => true),
    request: vi.fn(async () => true),
    onAdded: { addListener: vi.fn(), removeListener: vi.fn() },
    onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
  };
  chrome.runtime.sendMessage = vi.fn(async (message) => {
    if (message.type === "list-providers") {
      return {
        providers: [
          {
            id: "openai",
            label: "OpenAI",
            requiresApiKey: true,
            defaultModel: "gpt-6-luna",
            models: [{ id: "gpt-6-luna" }],
          },
          {
            id: "ollama",
            label: "Ollama (local)",
            requiresApiKey: false,
            optionalApiKey: true,
            defaultModel: "",
          },
        ],
      };
    }
    if (message.type === "list-models") {
      if (message.providerId === "ollama") {
        return {
          ok: false,
          error: {
            code: "unavailable",
            message: "Network error contacting Ollama. Is it running on localhost:11434?",
          },
        };
      }
      return { ok: true, models: [{ id: "gpt-6-luna" }] };
    }
    return {};
  });

  await import("../ui/options.js");
  await vi.waitFor(() =>
    expect($("chatReasoningEffort").disabled).toBe(false),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Firefox for Android Options UI", () => {
  it("loads without chrome.windows and opens chat in a tab from Open Chat", async () => {
    await mountFirefoxAndroidOptions();

    const openChatBtn = $("openChat");
    expect(openChatBtn.disabled).toBe(false);
    openChatBtn.click();

    await vi.waitFor(() =>
      expect(chrome.tabs.create).toHaveBeenCalledWith({
        url: "moz-extension://test/ui/chat.html",
        active: true,
      }),
    );
  });

  it("shows an Android-specific hint when local Ollama is unreachable", async () => {
    await mountFirefoxAndroidOptions();

    const providerSelect = $("provider");
    providerSelect.value = "ollama";
    providerSelect.dispatchEvent(new Event("change"));

    await vi.waitFor(() => {
      const hint = $("providerStatusHint");
      expect(hint.hidden).toBe(false);
      expect(hint.textContent).toContain("On Android, this requires a local server");
      expect(hint.textContent).toContain("Ollama Cloud");
    });
  });
});
