// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import { getSettings } from "../src/storage.js";
import { normalizeCompatEndpoints } from "../src/storage-local.js";
import {
  normalizeCompatBaseUrl,
  originPatternFromBaseUrl,
} from "../src/host-permissions.js";
import {
  COMPAT_PRESETS,
  findCompatPreset,
  getCompatPresets,
} from "../ui/compat-presets.js";

const $ = (id) => document.getElementById(id);

let chromeMock;

async function mountOptions({ safari = false } = {}) {
  vi.resetModules();
  document.documentElement.innerHTML = readFileSync("ui/options.html", "utf8");

  chromeMock = installChromeMock();
  chrome.runtime.getManifest = vi.fn(() =>
    safari
      ? { browser_specific_settings: { safari: { strict_min_version: "18.0" } } }
      : { manifest_version: 3 },
  );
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
        chromeMock.store.get("compatEndpoints"),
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
    expect($("chatReasoningEffort").disabled).toBe(false),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("compat-presets catalog", () => {
  it("defines all cloud HTTPS and local HTTP presets with expected web search defaults", () => {
    const byId = Object.fromEntries(COMPAT_PRESETS.map((p) => [p.id, p]));
    expect(Object.keys(byId)).toEqual([
      "vercel-ai-gateway",
      "xai-grok",
      "deepseek",
      "groq",
      "mistral",
      "venice-ai",
      "lm-studio",
      "llama-cpp",
      "vllm",
      "maple-ai",
      "routstrd",
    ]);

    expect(byId["vercel-ai-gateway"]).toMatchObject({
      name: "Vercel AI Gateway",
      baseUrl: "https://ai-gateway.vercel.sh/v1",
      category: "cloud",
      requiresApiKey: true,
      webSearch: {
        mode: "chat_completions",
        toolType: "vercel:perplexity_search",
      },
    });
    expect(byId["xai-grok"]).toMatchObject({
      name: "xAI / Grok",
      baseUrl: "https://api.x.ai/v1",
      category: "cloud",
      requiresApiKey: true,
      webSearch: { mode: "responses" },
    });
    expect(byId.deepseek.baseUrl).toBe("https://api.deepseek.com/v1");
    expect(byId.deepseek.webSearch).toBeUndefined();
    expect(byId.groq.baseUrl).toBe("https://api.groq.com/openai/v1");
    expect(byId.groq.webSearch).toBeUndefined();
    expect(byId.mistral.baseUrl).toBe("https://api.mistral.ai/v1");
    expect(byId.mistral.webSearch).toBeUndefined();
    expect(byId["venice-ai"]).toMatchObject({
      name: "Venice AI",
      baseUrl: "https://api.venice.ai/api/v1",
      category: "cloud",
      requiresApiKey: true,
      webSearch: { mode: "responses" },
    });

    expect(byId["lm-studio"]).toMatchObject({
      baseUrl: "http://127.0.0.1:1234",
      category: "local",
      requiresApiKey: false,
    });
    expect(byId["llama-cpp"]).toMatchObject({
      baseUrl: "http://127.0.0.1:8080",
      category: "local",
      requiresApiKey: false,
    });
    expect(byId.vllm).toMatchObject({
      baseUrl: "http://127.0.0.1:8000",
      category: "local",
      requiresApiKey: false,
    });
    expect(byId["maple-ai"]).toMatchObject({
      name: "Maple AI (Proxy)",
      baseUrl: "http://127.0.0.1:8080",
      category: "local",
      requiresApiKey: true,
    });
    expect(byId["maple-ai"].webSearch).toBeUndefined();
    expect(byId.routstrd).toMatchObject({
      name: "routstrd",
      baseUrl: "http://127.0.0.1:8009",
      category: "local",
      requiresApiKey: false,
    });
    expect(byId.routstrd.webSearch).toBeUndefined();

    for (const preset of COMPAT_PRESETS) {
      expect(preset.setupLink?.href).toMatch(/^https:\/\//);
      expect(preset.setupLink?.label).toBeTruthy();
      expect(Object.isFrozen(preset.setupLink)).toBe(true);
    }
  });

  it("uses base URLs accepted by normalizeCompatBaseUrl and originPatternFromBaseUrl", () => {
    for (const preset of COMPAT_PRESETS) {
      const normalized = normalizeCompatBaseUrl(preset.baseUrl);
      expect(normalized).toBeTruthy();
      expect(
        originPatternFromBaseUrl(normalized, { firefox: false, safari: false }),
      ).toBeTruthy();
      expect(
        originPatternFromBaseUrl(normalized, { firefox: true, safari: false }),
      ).toBeTruthy();
      if (preset.category === "cloud") {
        expect(
          originPatternFromBaseUrl(normalized, { firefox: false, safari: true }),
        ).toBeTruthy();
      }
    }
  });

  it("filters out local HTTP presets on Safari builds", () => {
    const all = getCompatPresets({ safari: false });
    expect(all).toHaveLength(11);

    const safariOnly = getCompatPresets({ safari: true });
    expect(safariOnly).toHaveLength(6);
    expect(safariOnly.every((preset) => preset.category === "cloud")).toBe(
      true,
    );
    expect(
      safariOnly.every((preset) => preset.baseUrl.startsWith("https://")),
    ).toBe(true);
    expect(findCompatPreset("lm-studio", { safari: true })).toBeUndefined();
    expect(findCompatPreset("maple-ai", { safari: true })).toBeUndefined();
    expect(findCompatPreset("routstrd", { safari: true })).toBeUndefined();
    expect(
      findCompatPreset("vercel-ai-gateway", { safari: true })?.name,
    ).toBe("Vercel AI Gateway");
    expect(
      findCompatPreset("venice-ai", { safari: true })?.name,
    ).toBe("Venice AI");
  });
});

describe("Options OpenAI-compatible preset picker", () => {
  const presetButton = (id) =>
    $("compatPresets").querySelector(`button[data-preset-id="${id}"]`);

  it("renders accessible fieldset, legend, and native preset buttons", async () => {
    await mountOptions();

    const fieldset = $("compatPresets");
    expect(fieldset.tagName).toBe("FIELDSET");
    expect(fieldset.firstElementChild?.tagName).toBe("LEGEND");
    expect(fieldset.firstElementChild?.textContent).toBe("Presets");
    expect($("compatLocalPresetsGroup").hidden).toBe(false);

    const buttons = Array.from(fieldset.querySelectorAll("button[data-preset-id]"));
    expect(buttons).toHaveLength(11);
    for (const button of buttons) {
      expect(button.type).toBe("button");
      expect(button.getAttribute("aria-pressed")).toBe("false");
    }
  });

  it("prefills cloud presets including hosted web search defaults and tool-type visibility", async () => {
    await mountOptions();

    presetButton("vercel-ai-gateway").click();
    expect($("compatName").value).toBe("Vercel AI Gateway");
    expect($("compatBaseUrl").value).toBe("https://ai-gateway.vercel.sh/v1");
    expect($("compatWebSearchMode").value).toBe("chat_completions");
    expect($("compatWebSearchToolType").value).toBe("vercel:perplexity_search");
    expect($("compatWebSearchToolTypeField").hidden).toBe(false);
    expect($("compatWebSearchToolTypeHint").hidden).toBe(false);
    expect(presetButton("vercel-ai-gateway").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect($("compatApiKeyLabel").textContent).toBe("API key");
    expect($("compatPresetHint").hidden).toBe(false);
    expect($("compatPresetHint").textContent).toContain("Vercel AI Gateway");
    const vercelLink = $("compatPresetHint").querySelector("a");
    expect(vercelLink?.href).toBe(
      "https://vercel.com/docs/ai-gateway/authentication",
    );
    expect(vercelLink?.target).toBe("_blank");
    expect(vercelLink?.rel).toBe("noopener noreferrer");
    expect(vercelLink?.textContent).toBe("Get a Vercel AI Gateway API key");
    expect($("compatCancel").hidden).toBe(false);
    expect($("compatCancel").textContent).toBe("Clear");
    expect(document.activeElement).toBe($("compatApiKey"));

    presetButton("xai-grok").click();
    expect($("compatName").value).toBe("xAI / Grok");
    expect($("compatBaseUrl").value).toBe("https://api.x.ai/v1");
    expect($("compatWebSearchMode").value).toBe("responses");
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
    expect($("compatWebSearchToolTypeHint").hidden).toBe(true);
    expect($("compatWebSearchToolType").value).toBe("web_search");
    expect(presetButton("vercel-ai-gateway").getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(presetButton("xai-grok").getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe($("compatApiKey"));

    for (const [id, name, url] of [
      ["deepseek", "DeepSeek", "https://api.deepseek.com/v1"],
      ["groq", "Groq", "https://api.groq.com/openai/v1"],
      ["mistral", "Mistral", "https://api.mistral.ai/v1"],
    ]) {
      presetButton(id).click();
      expect($("compatName").value).toBe(name);
      expect($("compatBaseUrl").value).toBe(url);
      expect($("compatWebSearchMode").value).toBe("off");
      expect($("compatWebSearchToolTypeField").hidden).toBe(true);
      expect($("compatWebSearchToolTypeHint").hidden).toBe(true);
    }

    presetButton("venice-ai").click();
    expect($("compatName").value).toBe("Venice AI");
    expect($("compatBaseUrl").value).toBe("https://api.venice.ai/api/v1");
    expect($("compatWebSearchMode").value).toBe("responses");
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
    expect($("compatWebSearchToolTypeHint").hidden).toBe(true);
    expect($("compatApiKeyLabel").textContent).toBe("API key");
    expect(document.activeElement).toBe($("compatApiKey"));
  });

  it("prefills local HTTP presets without stealing focus to API key", async () => {
    await mountOptions();

    presetButton("vercel-ai-gateway").click();
    expect($("compatWebSearchToolTypeField").hidden).toBe(false);

    const lmStudioBtn = presetButton("lm-studio");
    lmStudioBtn.focus();
    lmStudioBtn.click();

    expect($("compatName").value).toBe("LM Studio");
    expect($("compatBaseUrl").value).toBe("http://127.0.0.1:1234");
    expect($("compatWebSearchMode").value).toBe("off");
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
    expect($("compatWebSearchToolTypeHint").hidden).toBe(true);
    expect($("compatApiKeyLabel").textContent).toBe("API key (optional)");
    expect($("compatPresetHint").querySelector("a")?.href).toBe(
      "https://lmstudio.ai/docs/developer/openai-compat",
    );
    expect(document.activeElement).not.toBe($("compatApiKey"));

    presetButton("llama-cpp").click();
    expect($("compatName").value).toBe("llama.cpp");
    expect($("compatBaseUrl").value).toBe("http://127.0.0.1:8080");
    expect($("compatPresetHint").querySelector("a")?.href).toBe(
      "https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md",
    );

    presetButton("vllm").click();
    expect($("compatName").value).toBe("vLLM");
    expect($("compatBaseUrl").value).toBe("http://127.0.0.1:8000");
    expect($("compatPresetHint").querySelector("a")?.href).toBe(
      "https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html",
    );

    presetButton("maple-ai").click();
    expect($("compatName").value).toBe("Maple AI (Proxy)");
    expect($("compatBaseUrl").value).toBe("http://127.0.0.1:8080");
    expect($("compatWebSearchMode").value).toBe("off");
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
    expect($("compatWebSearchToolTypeHint").hidden).toBe(true);
    expect($("compatApiKeyLabel").textContent).toBe("API key");
    expect($("compatPresetHint").querySelector("a")?.href).toBe(
      "https://trymaple.ai/",
    );
    expect(document.activeElement).toBe($("compatApiKey"));

    const routstrdBtn = presetButton("routstrd");
    routstrdBtn.focus();
    routstrdBtn.click();
    expect($("compatName").value).toBe("routstrd");
    expect($("compatBaseUrl").value).toBe("http://127.0.0.1:8009");
    expect($("compatWebSearchMode").value).toBe("off");
    expect($("compatApiKeyLabel").textContent).toBe("API key (optional)");
    expect($("compatPresetHint").querySelector("a")?.href).toBe(
      "https://github.com/Routstr/routstrd",
    );
    expect(document.activeElement).not.toBe($("compatApiKey"));
  });

  it("preserves a typed API key across preset switches and resets cleanly on Clear", async () => {
    await mountOptions();

    $("compatApiKey").value = "sk-user-pasted";
    presetButton("deepseek").click();
    expect($("compatApiKey").value).toBe("sk-user-pasted");

    presetButton("xai-grok").click();
    expect($("compatApiKey").value).toBe("sk-user-pasted");

    $("compatCancel").click();
    expect($("compatName").value).toBe("");
    expect($("compatBaseUrl").value).toBe("");
    expect($("compatApiKey").value).toBe("");
    expect($("compatWebSearchMode").value).toBe("off");
    expect($("compatWebSearchToolType").value).toBe("web_search");
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
    expect($("compatWebSearchToolTypeHint").hidden).toBe(true);
    expect(presetButton("xai-grok").getAttribute("aria-pressed")).toBe("false");
    expect($("compatPresetHint").hidden).toBe(true);
    expect($("compatPresetHint").textContent).toBe("");
    expect($("compatPresetHint").querySelector("a")).toBeNull();
    expect($("compatApiKeyLabel").textContent).toBe("API key (optional)");
    expect($("compatCancel").hidden).toBe(true);
    expect($("compatCancel").textContent).toBe("Cancel edit");
  });

  it("keeps fields editable and saves via the existing optional_host_permissions flow", async () => {
    await mountOptions();

    presetButton("vercel-ai-gateway").click();
    $("compatName").value = "Vercel (Work)";
    $("compatWebSearchToolType").value = "vercel:exa_search";
    $("compatApiKey").value = "vck_test_123";

    $("compatSave").click();
    await vi.waitFor(() =>
      expect($("compatStatus").textContent).toBe("Saved Vercel (Work)."),
    );

    expect(chrome.permissions.request).toHaveBeenCalledWith({
      origins: ["https://ai-gateway.vercel.sh/*"],
    });

    const settings = await getSettings();
    expect(settings.compatEndpoints).toHaveLength(1);
    const saved = settings.compatEndpoints[0];
    expect(saved.id).toMatch(/^compat:/);
    expect(saved).toMatchObject({
      name: "Vercel (Work)",
      baseUrl: "https://ai-gateway.vercel.sh/v1",
      webSearch: {
        mode: "chat_completions",
        toolType: "vercel:exa_search",
      },
    });
    expect(settings.apiKeys[saved.id]).toBe("vck_test_123");

    expect($("compatName").value).toBe("");
    expect($("compatBaseUrl").value).toBe("");
    expect($("compatApiKey").value).toBe("");
    expect($("compatWebSearchMode").value).toBe("off");
    expect($("compatWebSearchToolTypeField").hidden).toBe(true);
    expect(presetButton("vercel-ai-gateway").getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect($("compatPresetHint").hidden).toBe(true);
    expect($("compatCancel").hidden).toBe(true);
  });

  it("clears selected preset when editing an existing server and restores Cancel edit", async () => {
    await mountOptions();

    $("compatName").value = "Existing";
    $("compatBaseUrl").value = "https://existing.example/v1";
    $("compatSave").click();
    await vi.waitFor(() =>
      expect($("compatStatus").textContent).toBe("Saved Existing."),
    );

    presetButton("xai-grok").click();
    expect(presetButton("xai-grok").getAttribute("aria-pressed")).toBe("true");
    expect($("compatCancel").textContent).toBe("Clear");

    const editButton = Array.from(
      $("compatEndpoints").querySelectorAll("button"),
    ).find((btn) => btn.textContent === "Edit");
    editButton.click();

    expect($("compatName").value).toBe("Existing");
    expect($("compatBaseUrl").value).toBe("https://existing.example/v1");
    expect(presetButton("xai-grok").getAttribute("aria-pressed")).toBe("false");
    expect($("compatPresetHint").hidden).toBe(true);
    expect($("compatCancel").textContent).toBe("Cancel edit");
    expect($("compatCancel").hidden).toBe(false);

    presetButton("deepseek").click();
    expect($("compatCancel").textContent).toBe("Cancel edit");
    $("compatCancel").click();
    expect(presetButton("deepseek").getAttribute("aria-pressed")).toBe("false");
    expect($("compatCancel").hidden).toBe(true);
  });

  it("hides local HTTP presets on Safari builds while keeping cloud HTTPS presets", async () => {
    await mountOptions({ safari: true });

    expect($("compatLocalPresetsGroup").hidden).toBe(true);
    expect($("compatLocalPresets").querySelectorAll("button")).toHaveLength(0);

    const buttons = Array.from(
      $("compatPresets").querySelectorAll("button[data-preset-id]"),
    );
    expect(buttons.map((b) => b.dataset.presetId)).toEqual([
      "vercel-ai-gateway",
      "xai-grok",
      "deepseek",
      "groq",
      "mistral",
      "venice-ai",
    ]);

    presetButton("vercel-ai-gateway").click();
    expect($("compatBaseUrl").value).toBe("https://ai-gateway.vercel.sh/v1");
    expect($("compatWebSearchMode").value).toBe("chat_completions");
    expect($("compatWebSearchToolType").value).toBe("vercel:perplexity_search");
  });
});
