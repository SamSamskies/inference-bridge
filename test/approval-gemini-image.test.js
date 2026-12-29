// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";

const $ = (id) => document.getElementById(id);

async function mountApproval({
  tools,
  toolChoice,
  output = { images: true },
  providerId = "gemini",
  model = "gemini-nano-banana-3",
} = {}) {
  vi.resetModules();
  document.documentElement.innerHTML = readFileSync("ui/approval.html", "utf8");
  Object.defineProperty(window, "location", {
    configurable: true,
    value: new URL("chrome-extension://test/ui/approval.html?requestId=req-1"),
  });

  installChromeMock();
  chrome.runtime.getManifest = vi.fn(() => ({ manifest_version: 3 }));
  chrome.runtime.connect = vi.fn(() => ({
    onDisconnect: { addListener: vi.fn() },
    postMessage: vi.fn(),
  }));
  chrome.tabs = { getCurrent: vi.fn(async () => ({ id: 1 })), remove: vi.fn(async () => {}) };
  chrome.runtime.sendMessage = vi.fn(async (message) => {
    if (message.type === "get-approval") {
      return {
        request: {
          requestId: "req-1",
          origin: "https://images.example",
          method: "chat",
          providerId,
          model,
          messages: [{ role: "user", content: "Draw a red panda" }],
          ...(tools ? { tools } : {}),
          ...(toolChoice !== undefined ? { toolChoice } : {}),
          ...(output ? { output } : {}),
          globalChatReasoningEffort: "auto",
          chatReasoningEffort: "global",
        },
      };
    }
    if (message.type === "list-providers") {
      return {
        providers: [
          {
            id: "gemini",
            label: "Google Gemini",
            requiresApiKey: true,
            hasApiKey: true,
            defaultModel: "gemini-helium",
            supportsFunctionTools: true,
            hostedTools: ["web_search"],
            models: [{ id: "gemini-helium", label: "Gemini Helium" }],
          },
        ],
      };
    }
    if (message.type === "list-models") {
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
        models: [{ id: "gemini-helium", label: "Gemini Helium" }],
      };
    }
    if (message.type === "model-capabilities") {
      return {
        ok: true,
        capabilities:
          message.model === "gemini-nano-banana-3"
            ? { imageInput: true, imageOutput: true }
            : { imageInput: true, imageOutput: false },
      };
    }
    if (message.type === "on-device-status") {
      return { availability: "unavailable" };
    }
    return { ok: true };
  });

  await import("../ui/approval.js");
  await vi.waitFor(() => {
    expect($("modelSelect").disabled).toBe(false);
    expect($("modelSelect").value).toBe("gemini-nano-banana-3");
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Approval UI for Gemini image generation", () => {
  it("enables Allow and shows no plain-chat warning for gemini-nano-banana-3 when output.images is true", async () => {
    await mountApproval();
    await vi.waitFor(() => {
      expect($("allow").disabled).toBe(false);
    });
    expect($("capabilityWarning").hidden).toBe(true);
    expect($("capabilityWarning").textContent).toBe("");
  });

  it("still disables Allow and warns when an unsupported function tool is requested alongside output.images", async () => {
    await mountApproval({
      tools: [{ type: "function", function: { name: "weather" } }],
    });
    await vi.waitFor(() => {
      expect($("capabilityWarning").hidden).toBe(false);
    });
    expect($("allow").disabled).toBe(true);
    expect($("capabilityWarning").textContent).toMatch(/Function tools are not verified/);
  });
});
