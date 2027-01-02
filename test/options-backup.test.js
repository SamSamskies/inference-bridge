// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import { getSettings } from "../src/storage.js";
import { normalizeCompatEndpoints } from "../src/storage-local.js";
import {
  BACKUP_PAYLOAD_FORMAT,
  BACKUP_VERSION,
  MIN_KDF_ITERATIONS,
  buildSettingsBackupPayload,
  decryptSettingsBackup,
  encryptSettingsBackup,
  serializeSettingsBackup,
} from "../src/settings-backup.js";

const $ = (id) => document.getElementById(id);

let chromeMock;

function ensureWebCrypto() {
  if (!globalThis.crypto?.subtle) {
    Object.defineProperty(globalThis, "crypto", {
      configurable: true,
      value: webcrypto,
    });
  }
}

async function mountOptions({ safari = false, permissions = {} } = {}) {
  vi.resetModules();
  ensureWebCrypto();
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
    ...permissions,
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
          {
            id: "openrouter",
            label: "OpenRouter",
            requiresApiKey: true,
            defaultModel: "openrouter/auto",
            models: [{ id: "openrouter/auto" }],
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
  $("backup-tab").click();
}

function setSelectedFile(input, text, name = "backup.json") {
  const file = {
    name,
    size: new TextEncoder().encode(text).byteLength,
    type: "application/json",
    text: async () => text,
  };
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [file],
  });
  input.dispatchEvent(new Event("change"));
}

function submitForm(form) {
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Options Backup tab", () => {
  it("validates export passphrase length and confirmation before exporting", async () => {
    await mountOptions();

    $("exportPassphrase").value = "short";
    $("exportPassphraseConfirm").value = "short";
    submitForm($("exportBackupForm"));

    expect($("exportPassphrase").getAttribute("aria-invalid")).toBe("true");
    expect($("exportBackupStatus").textContent).toContain("at least 8 characters");
    expect(document.activeElement).toBe($("exportPassphrase"));

    $("exportPassphrase").dispatchEvent(new Event("input"));
    expect($("exportPassphrase").getAttribute("aria-invalid")).toBeNull();

    $("exportPassphrase").value = "valid-passphrase";
    $("exportPassphraseConfirm").value = "different-passphrase";
    submitForm($("exportBackupForm"));

    expect($("exportPassphraseConfirm").getAttribute("aria-invalid")).toBe("true");
    expect($("exportBackupStatus").textContent).toContain("do not match");
    expect(document.activeElement).toBe($("exportPassphraseConfirm"));
  });

  it("exports an encrypted backup file, respects config-only toggle, and clears passphrases", async () => {
    await mountOptions();
    chromeMock.store.set("apiKeys", { openai: "sk-secret-value" });
    chromeMock.store.set("defaultProviderId", "openrouter");

    let capturedBlob = null;
    const createObjectURL = vi.fn((blob) => {
      capturedBlob = blob;
      return "blob:test-backup";
    });
    const revokeObjectURL = vi.fn();
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    $("exportIncludeApiKeys").checked = false;
    $("exportPassphrase").value = "export-pass-123";
    $("exportPassphraseConfirm").value = "export-pass-123";
    submitForm($("exportBackupForm"));

    await vi.waitFor(() =>
      expect($("exportBackupStatus").classList.contains("ok")).toBe(true),
    );
    expect($("exportBackupStatus").textContent).toContain("config-only");
    expect($("exportPassphrase").value).toBe("");
    expect($("exportPassphraseConfirm").value).toBe("");
    expect(capturedBlob).toBeTruthy();

    const json = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(capturedBlob);
    });
    expect(json).not.toContain("sk-secret-value");
    const decrypted = await decryptSettingsBackup(json, "export-pass-123");
    expect(decrypted.includes.apiKeys).toBe(false);
    expect("apiKeys" in decrypted.settings).toBe(false);
    expect(decrypted.settings.defaultProviderId).toBe("openrouter");
  });

  it("shows clear errors on malformed JSON and wrong passphrase during unlock", async () => {
    await mountOptions();

    setSelectedFile($("importBackupFile"), "{not-valid-json");
    $("importPassphrase").value = "any-pass";
    submitForm($("importUnlockForm"));

    await vi.waitFor(() =>
      expect($("importBackupStatus").classList.contains("err")).toBe(true),
    );
    expect($("importBackupStatus").textContent).toMatch(/not valid JSON/i);
    expect($("importBackupFile").getAttribute("aria-invalid")).toBe("true");
    expect($("importApplyForm").hidden).toBe(true);

    const payload = buildSettingsBackupPayload(
      { defaultProviderId: "openai", apiKeys: { openai: "sk-x" } },
      { includeApiKeys: true },
    );
    const envelope = await encryptSettingsBackup(payload, "right-pass-123", {
      iterations: MIN_KDF_ITERATIONS,
    });
    setSelectedFile($("importBackupFile"), serializeSettingsBackup(envelope));
    $("importPassphrase").value = "wrong-pass-123";
    submitForm($("importUnlockForm"));

    await vi.waitFor(() =>
      expect($("importBackupStatus").textContent).toMatch(/Incorrect passphrase/i),
    );
    expect($("importPassphrase").getAttribute("aria-invalid")).toBe("true");
    expect($("importApplyForm").hidden).toBe(true);
  });

  it("unlocks, previews, requests host permissions, installs loopback DNR bypass, and imports settings", async () => {
    const grantedOrigins = new Set();
    const requestMock = vi.fn(async ({ origins }) => {
      for (const origin of origins) grantedOrigins.add(origin);
      return true;
    });
    const containsMock = vi.fn(async ({ origins }) =>
      origins.every((origin) => grantedOrigins.has(origin)),
    );

    await mountOptions({
      permissions: { contains: containsMock, request: requestMock },
    });
    const dnrSpy = vi.spyOn(chrome.declarativeNetRequest, "updateDynamicRules");

    const payload = {
      format: BACKUP_PAYLOAD_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2027-01-01T12:00:00.000Z",
      includes: { apiKeys: true, siteAccess: true },
      settings: {
        defaultProviderId: "openrouter",
        chatReasoningEffort: "high",
        apiKeys: {
          openrouter: "sk-or-imported",
          "compat:local": "sk-local",
        },
        defaultModels: { openrouter: "openrouter/auto" },
        compatEndpoints: [
          {
            id: "compat:local",
            name: "LM Studio",
            baseUrl: "http://127.0.0.1:1234/v1",
          },
        ],
        operationDefaults: {},
        allowedOrigins: {
          "https://imported.example": {
            providerId: "openrouter",
            model: "openrouter/auto",
            allowedAt: 123,
          },
        },
        blockedOrigins: {},
        operationGrants: {},
        originChatReasoningEfforts: {},
      },
    };
    const envelope = await encryptSettingsBackup(payload, "import-pass-123", {
      iterations: MIN_KDF_ITERATIONS,
    });

    setSelectedFile($("importBackupFile"), serializeSettingsBackup(envelope));
    $("importPassphrase").value = "import-pass-123";
    submitForm($("importUnlockForm"));

    await vi.waitFor(() => expect($("importApplyForm").hidden).toBe(false));
    expect($("importPassphrase").value).toBe("");
    expect(document.activeElement).toBe($("importPreviewHeading"));
    expect($("importPreviewSummary").textContent).toContain("Provider API keys: 2 (LM Studio, OpenRouter)");
    expect($("importPreviewSummary").textContent).not.toContain("compat:local");
    expect($("importPreviewSummary").textContent).toContain("Defaults: OpenRouter");
    expect($("importPermissionNotice").hidden).toBe(false);
    expect($("importPermissionNotice").textContent).toContain("1 custom server origin");

    submitForm($("importApplyForm"));
    await vi.waitFor(() =>
      expect($("importBackupStatus").classList.contains("ok")).toBe(true),
    );
    expect(requestMock).toHaveBeenCalledWith({
      origins: ["http://127.0.0.1:1234/*"],
    });
    expect(dnrSpy).toHaveBeenCalled();

    const settings = await getSettings();
    expect(settings.apiKeys).toEqual({
      openrouter: "sk-or-imported",
      "compat:local": "sk-local",
    });
    expect(settings.defaultProviderId).toBe("openrouter");
    expect(settings.chatReasoningEffort).toBe("high");
    expect(settings.compatEndpoints).toHaveLength(1);
    expect(settings.allowedOrigins["https://imported.example"]).toBeDefined();
    expect($("importApplyForm").hidden).toBe(true);
    expect($("compatEndpoints").textContent).toContain("LM Studio");
  });

  it("skips denied custom servers when host permission is refused", async () => {
    await mountOptions({
      permissions: {
        contains: vi.fn(async () => false),
        request: vi.fn(async () => false),
      },
    });

    const payload = {
      format: BACKUP_PAYLOAD_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2027-01-01T12:00:00.000Z",
      includes: { apiKeys: true, siteAccess: false },
      settings: {
        defaultProviderId: "openai",
        chatReasoningEffort: "page",
        apiKeys: { openai: "sk-ok", "compat:denied": "sk-skip" },
        defaultModels: {},
        compatEndpoints: [
          {
            id: "compat:denied",
            name: "Denied Server",
            baseUrl: "https://denied.example/v1",
          },
        ],
        operationDefaults: {},
      },
    };
    const envelope = await encryptSettingsBackup(payload, "deny-pass-123", {
      iterations: MIN_KDF_ITERATIONS,
    });

    setSelectedFile($("importBackupFile"), serializeSettingsBackup(envelope));
    $("importPassphrase").value = "deny-pass-123";
    submitForm($("importUnlockForm"));

    await vi.waitFor(() => expect($("importApplyForm").hidden).toBe(false));
    submitForm($("importApplyForm"));
    await vi.waitFor(() =>
      expect($("importBackupStatus").classList.contains("ok")).toBe(true),
    );
    expect($("importBackupStatus").textContent).toContain("without host permission");

    const settings = await getSettings();
    expect(settings.compatEndpoints).toEqual([]);
    expect(settings.apiKeys).toEqual({ openai: "sk-ok" });
  });

  it("warns about and skips HTTP custom servers on Safari builds", async () => {
    await mountOptions({ safari: true });

    const payload = {
      format: BACKUP_PAYLOAD_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2027-01-01T12:00:00.000Z",
      includes: { apiKeys: true, siteAccess: false },
      settings: {
        defaultProviderId: "openai",
        chatReasoningEffort: "page",
        apiKeys: { "compat:https": "sk-https", "compat:http": "sk-http" },
        defaultModels: {},
        compatEndpoints: [
          { id: "compat:https", name: "Cloud HTTPS", baseUrl: "https://cloud.example/v1" },
          { id: "compat:http", name: "Local HTTP", baseUrl: "http://127.0.0.1:1234/v1" },
        ],
        operationDefaults: {},
      },
    };
    const envelope = await encryptSettingsBackup(payload, "safari-pass-123", {
      iterations: MIN_KDF_ITERATIONS,
    });

    setSelectedFile($("importBackupFile"), serializeSettingsBackup(envelope));
    $("importPassphrase").value = "safari-pass-123";
    submitForm($("importUnlockForm"));

    await vi.waitFor(() => expect($("importApplyForm").hidden).toBe(false));
    expect($("importPermissionNotice").textContent).toContain("Local HTTP");

    submitForm($("importApplyForm"));
    await vi.waitFor(() =>
      expect($("importBackupStatus").classList.contains("ok")).toBe(true),
    );
    expect($("importBackupStatus").textContent).toContain("1 unsupported custom server");

    const settings = await getSettings();
    expect(settings.compatEndpoints.map((e) => e.id)).toEqual(["compat:https"]);
    expect(settings.apiKeys).toEqual({ "compat:https": "sk-https" });
  });
});
