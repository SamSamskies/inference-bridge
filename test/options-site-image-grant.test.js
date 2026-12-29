// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import { getSettings, grantOriginAlways } from "../src/storage.js";

const $ = (id) => document.getElementById(id);

let chromeMock;
/** @type {Array<{ providerId: string, imageOutput?: boolean }>} */
let listModelCalls = [];

async function mountOptions() {
  vi.resetModules();
  listModelCalls = [];
  document.documentElement.innerHTML = readFileSync("ui/options.html", "utf8");

  chromeMock = installChromeMock();
  await grantOriginAlways("https://images.example", {
    providerId: "gemini",
    model: "gemini-nano-banana-3",
    imageOutput: true,
  });

  chrome.runtime.getManifest = vi.fn(() => ({ manifest_version: 3 }));
  chrome.windows.getCurrent = vi.fn(async () => ({ id: 1 }));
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
            id: "gemini",
            label: "Google Gemini",
            requiresApiKey: true,
            defaultModel: "gemini-helium",
            models: [
              { id: "gemma-4-26b-a4b-it", label: "Gemma 4 26B A4B IT" },
              { id: "gemini-helium", label: "Gemini Helium" },
            ],
          },
        ],
      };
    }
    if (message.type === "list-models") {
      listModelCalls.push({
        providerId: message.providerId,
        ...(message.imageOutput ? { imageOutput: true } : {}),
      });
      if (message.providerId === "gemini") {
        if (message.imageOutput) {
          return {
            ok: true,
            defaultModel: "gemini-nano-banana-3",
            models: [{ id: "gemini-nano-banana-3", label: "Gemini Nano Banana 3" }],
          };
        }
        return {
          ok: true,
          defaultModel: "gemini-helium",
          models: [
            { id: "gemma-4-26b-a4b-it", label: "Gemma 4 26B A4B IT" },
            { id: "gemini-helium", label: "Gemini Helium" },
          ],
        };
      }
      return { ok: true, defaultModel: "gpt-6-luna", models: [{ id: "gpt-6-luna" }] };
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
  await vi.waitFor(() => {
    const row = $('allowedSites').querySelector('details[data-origin="https://images.example"]');
    expect(row).not.toBeNull();
    const modelSelect = row.querySelector('select[aria-label="Model for https://images.example"]');
    expect(modelSelect.disabled).toBe(false);
    expect(modelSelect.value).toBe("gemini-nano-banana-3");
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Options per-site image grant editor", () => {
  it("loads imageOutput models for image grants, preserves unavailable saved models after image revocation, and allows switching to chat models", async () => {
    await mountOptions();

    expect(listModelCalls).toContainEqual({
      providerId: "gemini",
      imageOutput: true,
    });

    const getControls = () => {
      const row = $('allowedSites').querySelector('details[data-origin="https://images.example"]');
      const providerSelect = row.querySelector('select[aria-label="Provider for https://images.example"]');
      const modelSelect = row.querySelector('select[aria-label="Model for https://images.example"]');
      return { row, providerSelect, modelSelect };
    };

    // Switch provider to OpenAI and back to Gemini; Nano Banana 3 is re-selected cleanly.
    let { providerSelect, modelSelect } = getControls();
    providerSelect.value = "openai";
    providerSelect.dispatchEvent(new Event("change"));
    await vi.waitFor(async () => {
      const settings = await getSettings();
      expect(settings.allowedOrigins["https://images.example"].providerId).toBe("openai");
    });

    ({ providerSelect, modelSelect } = getControls());
    providerSelect.value = "gemini";
    providerSelect.dispatchEvent(new Event("change"));
    await vi.waitFor(async () => {
      const settings = await getSettings();
      expect(settings.allowedOrigins["https://images.example"]).toMatchObject({
        providerId: "gemini",
        model: "gemini-nano-banana-3",
      });
      expect(modelSelect.value).toBe("gemini-nano-banana-3");
    });

    // Revoke Images scope; the persisted image model remains displayed as unavailable
    // rather than falling back to the first chat model ("gemma-4-26b-a4b-it").
    const revokeImagesBtn = getControls().row.querySelector('button[aria-label="Revoke images for https://images.example"]');
    expect(revokeImagesBtn).not.toBeNull();
    revokeImagesBtn.click();

    await vi.waitFor(() => {
      const { modelSelect: nextSelect, row } = getControls();
      expect(nextSelect.disabled).toBe(false);
      expect(nextSelect.value).toBe("gemini-nano-banana-3");
      expect(row.querySelector(".origin-model-hint").textContent).toMatch(/not available for plain chat/i);
    });

    // Selecting the first normal chat model now fires `change` and persists the switch.
    ({ modelSelect } = getControls());
    modelSelect.value = "gemma-4-26b-a4b-it";
    modelSelect.dispatchEvent(new Event("change"));

    await vi.waitFor(async () => {
      const settings = await getSettings();
      expect(settings.allowedOrigins["https://images.example"].model).toBe("gemma-4-26b-a4b-it");
      expect(getControls().row.querySelector(".origin-model-hint").textContent).toBe("");
      expect(
        Array.from(getControls().modelSelect.options).map((o) => o.value)
      ).toEqual(["gemma-4-26b-a4b-it", "gemini-helium"]);
    });
  });
});
