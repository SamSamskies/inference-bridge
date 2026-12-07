// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import { getSettings } from "../src/storage.js";
import { normalizeCompatEndpoints } from "../src/storage-local.js";

const $ = (id) => document.getElementById(id);

let chromeMock;

async function mountOptions() {
  vi.resetModules();
  document.documentElement.innerHTML = readFileSync("ui/options.html", "utf8");

  chromeMock = installChromeMock();
  chrome.windows.getCurrent = vi.fn(async () => ({ id: 1 }));
  chrome.permissions = {
    contains: vi.fn(async () => true),
    request: vi.fn(async () => true),
    onAdded: { addListener: vi.fn(), removeListener: vi.fn() },
    onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
  };
  chrome.runtime.sendMessage = vi.fn(async (message) => {
    if (message.type === "list-providers") {
      const storedCompat = normalizeCompatEndpoints(
        chromeMock.store.get("compatEndpoints")
      );
      return {
        providers: [
          {
            id: "openai",
            label: "OpenAI",
            requiresApiKey: true,
            defaultModel: "gpt-6-luna",
            models: [{ id: "gpt-6-luna" }],
          },
          ...storedCompat.map((endpoint) => ({
            id: endpoint.id,
            label: endpoint.name,
            requiresApiKey: false,
            optionalApiKey: true,
            baseUrl: endpoint.baseUrl,
            defaultModel: "",
          })),
        ],
      };
    }
    if (message.type === "list-models") {
      return { ok: true, models: [{ id: "gpt-6-luna" }] };
    }
    if (message.type === "list-speech-providers") {
      return { transcribe: [], synthesize: [] };
    }
    if (message.type === "list-decision-providers") {
      return { providers: [] };
    }
    if (message.type === "ollama-status") {
      return { running: false };
    }
    if (message.type === "on-device-status") {
      return { available: "unavailable" };
    }
    return {};
  });

  await import("../ui/options.js");
  await vi.waitFor(() =>
    expect($("chatReasoningEffort").disabled).toBe(false)
  );
}

beforeEach(async () => {
  await mountOptions();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Options OpenAI-compatible hosted web search", () => {
  it("defaults to Off with the tool type field and hint hidden", () => {
    expect($("compatWebSearchMode").value).toBe("off");
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
    expect($("compatWebSearchToolTypeHint").hidden).toBe(true);
  });

  it("toggles tool type field visibility based on the selected mode", () => {
    $("compatWebSearchMode").value = "responses";
    $("compatWebSearchMode").dispatchEvent(new Event("change"));
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
    expect($("compatWebSearchToolTypeHint").hidden).toBe(true);

    $("compatWebSearchToolType").value = "";
    $("compatWebSearchMode").value = "chat_completions";
    $("compatWebSearchMode").dispatchEvent(new Event("change"));
    expect($("compatWebSearchToolTypeField").hidden).toBe(false);
    expect($("compatWebSearchToolTypeHint").hidden).toBe(false);
    expect($("compatWebSearchToolType").value).toBe("web_search");

    $("compatWebSearchMode").value = "off";
    $("compatWebSearchMode").dispatchEvent(new Event("change"));
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
    expect($("compatWebSearchToolTypeHint").hidden).toBe(true);
  });

  it("rejects an empty tool type in Chat Completions mode without requesting permissions", async () => {
    $("compatName").value = "Proxy";
    $("compatBaseUrl").value = "https://proxy.example/v1";
    $("compatWebSearchMode").value = "chat_completions";
    $("compatWebSearchMode").dispatchEvent(new Event("change"));
    $("compatWebSearchToolType").value = "   ";

    $("compatSave").click();
    await vi.waitFor(() =>
      expect($("compatStatus").textContent).toMatch(/tool type/i)
    );
    expect($("compatStatus").className).toContain("err");
    expect($("compatWebSearchToolType").getAttribute("aria-invalid")).toBe(
      "true"
    );
    expect(chrome.permissions.request).not.toHaveBeenCalled();
    expect((await getSettings()).compatEndpoints).toEqual([]);
  });

  it("saves a Responses API server, displays it, and resets the form", async () => {
    $("compatName").value = "xAI";
    $("compatBaseUrl").value = "https://api.x.ai";
    $("compatWebSearchMode").value = "responses";
    $("compatWebSearchMode").dispatchEvent(new Event("change"));

    $("compatSave").click();
    await vi.waitFor(() =>
      expect($("compatStatus").textContent).toBe("Saved xAI.")
    );

    const { compatEndpoints } = await getSettings();
    expect(compatEndpoints).toHaveLength(1);
    expect(compatEndpoints[0]).toMatchObject({
      name: "xAI",
      baseUrl: "https://api.x.ai/v1",
      webSearch: { mode: "responses" },
    });
    expect($("compatEndpoints").textContent).toContain(
      "Hosted web search: Responses API (/responses)"
    );
    expect($("compatWebSearchMode").value).toBe("off");
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
  });

  it("saves a Chat Completions tool server with trimmed toolType and resets", async () => {
    $("compatName").value = "OpenRouter Proxy";
    $("compatBaseUrl").value = "https://proxy.example/v1";
    $("compatWebSearchMode").value = "chat_completions";
    $("compatWebSearchMode").dispatchEvent(new Event("change"));
    $("compatWebSearchToolType").value = "  openrouter:web_search  ";

    $("compatSave").click();
    await vi.waitFor(() =>
      expect($("compatStatus").textContent).toBe("Saved OpenRouter Proxy.")
    );

    const { compatEndpoints } = await getSettings();
    expect(compatEndpoints).toHaveLength(1);
    expect(compatEndpoints[0]).toMatchObject({
      name: "OpenRouter Proxy",
      baseUrl: "https://proxy.example/v1",
      webSearch: {
        mode: "chat_completions",
        toolType: "openrouter:web_search",
      },
    });
    expect($("compatEndpoints").textContent).toContain(
      "Hosted web search: Chat Completions tool (openrouter:web_search)"
    );
    expect($("compatWebSearchMode").value).toBe("off");
    expect($("compatWebSearchToolType").value).toBe("web_search");
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
  });

  it("restores webSearch on edit, clears cleanly on cancel, and omits webSearch when switched Off", async () => {
    $("compatName").value = "Custom";
    $("compatBaseUrl").value = "https://custom.example/v1";
    $("compatWebSearchMode").value = "chat_completions";
    $("compatWebSearchMode").dispatchEvent(new Event("change"));
    $("compatWebSearchToolType").value = "custom_search";
    $("compatSave").click();
    await vi.waitFor(() =>
      expect($("compatStatus").textContent).toBe("Saved Custom.")
    );

    const editButton = Array.from(
      $("compatEndpoints").querySelectorAll("button")
    ).find((btn) => btn.textContent === "Edit");
    expect(editButton).toBeDefined();
    editButton.click();

    expect($("compatWebSearchMode").value).toBe("chat_completions");
    expect($("compatWebSearchToolType").value).toBe("custom_search");
    expect($("compatWebSearchToolTypeField").hidden).toBe(false);

    $("compatCancel").click();
    expect($("compatWebSearchMode").value).toBe("off");
    expect($("compatWebSearchToolType").value).toBe("web_search");
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);

    editButton.click();
    $("compatWebSearchMode").value = "off";
    $("compatWebSearchMode").dispatchEvent(new Event("change"));
    $("compatSave").click();
    await vi.waitFor(() =>
      expect($("compatStatus").textContent).toBe("Saved Custom.")
    );

    const { compatEndpoints } = await getSettings();
    expect(compatEndpoints).toHaveLength(1);
    expect("webSearch" in compatEndpoints[0]).toBe(false);
    expect($("compatEndpoints").textContent).not.toContain(
      "Hosted web search:"
    );
  });
});
