import { beforeEach, describe, expect, it } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import {
  getSettings,
  grantOriginAlways,
  grantOriginOperationAlways,
  importSettingsBackup,
  saveCompatEndpoints,
  saveSettings,
  setOriginChatReasoningEffort,
  setOriginLastUsed,
  setOriginOperationLastUsed,
  blockOrigin,
} from "../src/storage.js";
import {
  BACKUP_FORMAT,
  BACKUP_PAYLOAD_FORMAT,
  BACKUP_VERSION,
  DEFAULT_KDF_ITERATIONS,
  KDF_HASH,
  KDF_NAME,
  MAX_BACKUP_BYTES,
  MIN_KDF_ITERATIONS,
  SettingsBackupError,
  backupFilename,
  buildSettingsBackupPayload,
  decryptSettingsBackup,
  encryptSettingsBackup,
  inspectSettingsBackup,
  parseBackupEnvelope,
  serializeSettingsBackup,
} from "../src/settings-backup.js";

const chromeMock = installChromeMock();

// Use minimum valid iterations in tests so unit runs stay fast while still
// exercising the real PBKDF2 + AES-GCM path.
const TEST_ITERATIONS = MIN_KDF_ITERATIONS;

async function populateFullSettings() {
  await saveCompatEndpoints([
    {
      id: "compat:cloud",
      name: "Cloud Proxy",
      baseUrl: "https://proxy.example/v1",
      webSearch: { mode: "chat_completions", toolType: "web_search" },
    },
    {
      id: "compat:local",
      name: "LM Studio",
      baseUrl: "http://127.0.0.1:1234/v1",
    },
  ]);
  await saveSettings({
    apiKeys: {
      openai: "sk-openai-test",
      openrouter: "sk-or-test",
      "compat:cloud": "sk-cloud-compat",
      ollama: "ollama-key",
    },
    defaultProviderId: "openrouter",
    chatReasoningEffort: "high",
    defaultModels: {
      openai: "gpt-6-luna",
      openrouter: "anthropic/claude-sonnet-4",
      "compat:cloud": "proxy-model",
    },
    operationDefaults: {
      transcribe: { providerId: "openai", model: "whisper-1" },
      synthesize: { providerId: "openai", model: "tts-1", voice: "alloy" },
      decide: {
        providerId: "openrouter",
        model: "typesafe/jev",
        imageMediaTypes: ["image/png", "image/jpeg"],
      },
    },
  });
  await grantOriginAlways("https://app.example", {
    providerId: "compat:cloud",
    model: "proxy-model",
    toolFingerprint: "fn:search",
    toolChoiceNone: true,
    imageInput: true,
    imageOutput: true,
  });
  await grantOriginAlways("https://local.example", {
    providerId: "compat:local",
    model: "local-model",
  });
  await grantOriginOperationAlways("https://app.example", "decide", {
    providerId: "openrouter",
    model: "typesafe/jev",
    imageMediaTypes: ["image/webp"],
  });
  await grantOriginOperationAlways("https://app.example", "synthesize", {
    providerId: "openai",
    model: "tts-1",
    voice: "nova",
  });
  await setOriginChatReasoningEffort("https://app.example", "low");
  await blockOrigin("https://blocked.example");
  await setOriginLastUsed("https://transient.example", {
    providerId: "openai",
    model: "gpt-6-luna",
  });
  await setOriginOperationLastUsed("https://transient.example", "transcribe", {
    providerId: "openai",
    model: "whisper-1",
  });
}

beforeEach(() => {
  chromeMock.reset();
});

describe("settings-backup crypto and envelope", () => {
  it("round-trips a full backup including API keys, compat servers, defaults, and site access", async () => {
    await populateFullSettings();
    const original = await getSettings();
    const payload = buildSettingsBackupPayload(original, {
      includeApiKeys: true,
      includeSiteAccess: true,
      exportedAt: "2027-01-01T12:00:00.000Z",
    });

    const envelope = await encryptSettingsBackup(payload, "correct horse battery", {
      iterations: TEST_ITERATIONS,
    });
    expect(envelope).toMatchObject({
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      kdf: {
        name: KDF_NAME,
        hash: KDF_HASH,
        iterations: TEST_ITERATIONS,
      },
      cipher: { name: "AES-GCM" },
    });
    expect(typeof envelope.kdf.salt).toBe("string");
    expect(typeof envelope.cipher.iv).toBe("string");
    expect(typeof envelope.ciphertext).toBe("string");

    const serialized = serializeSettingsBackup(envelope);
    expect(serialized).not.toContain("sk-openai-test");
    expect(serialized).not.toContain("sk-cloud-compat");

    const decrypted = await decryptSettingsBackup(
      serialized,
      "correct horse battery",
    );
    expect(decrypted.format).toBe(BACKUP_PAYLOAD_FORMAT);
    expect(decrypted.version).toBe(BACKUP_VERSION);
    expect(decrypted.exportedAt).toBe("2027-01-01T12:00:00.000Z");
    expect(decrypted.includes).toEqual({ apiKeys: true, siteAccess: true });
    expect(decrypted.settings.apiKeys).toEqual(original.apiKeys);
    expect(decrypted.settings.compatEndpoints).toEqual(original.compatEndpoints);
    expect(decrypted.settings.defaultProviderId).toBe("openrouter");
    expect(decrypted.settings.chatReasoningEffort).toBe("high");
    expect(decrypted.settings.defaultModels).toEqual(original.defaultModels);
    expect(decrypted.settings.operationDefaults).toEqual({
      transcribe: { providerId: "openai", model: "whisper-1" },
      synthesize: { providerId: "openai", model: "tts-1", voice: "alloy" },
      decide: {
        providerId: "openrouter",
        model: "typesafe/jev",
        imageMediaTypes: ["image/jpeg", "image/png"],
      },
    });
    expect(decrypted.settings.allowedOrigins["https://app.example"]).toMatchObject({
      providerId: "compat:cloud",
      model: "proxy-model",
      toolFingerprint: "fn:search",
      toolChoiceNone: true,
      imageInput: true,
      imageOutput: true,
    });
    expect(decrypted.settings.operationGrants["https://app.example"]).toMatchObject({
      decide: {
        providerId: "openrouter",
        model: "typesafe/jev",
        imageMediaTypes: ["image/webp"],
      },
      synthesize: {
        providerId: "openai",
        model: "tts-1",
        voice: "nova",
      },
    });
    expect(decrypted.settings.originChatReasoningEfforts).toEqual({
      "https://app.example": "low",
    });
    expect(decrypted.settings.blockedOrigins["https://blocked.example"]).toMatchObject({
      blockedAt: expect.any(Number),
    });
    expect(decrypted.settings.originLastUsed).toBeUndefined();
    expect(decrypted.settings.operationLastUsed).toBeUndefined();
  });

  it("omits apiKeys on config-only export and never includes last-used caches", async () => {
    await populateFullSettings();
    const original = await getSettings();
    const payload = buildSettingsBackupPayload(original, {
      includeApiKeys: false,
      includeSiteAccess: false,
    });

    expect(payload.includes).toEqual({ apiKeys: false, siteAccess: false });
    expect("apiKeys" in payload.settings).toBe(false);
    expect("allowedOrigins" in payload.settings).toBe(false);
    expect("originLastUsed" in payload.settings).toBe(false);
    expect("operationLastUsed" in payload.settings).toBe(false);

    const envelope = await encryptSettingsBackup(payload, "config-pass-123", {
      iterations: TEST_ITERATIONS,
    });
    const decrypted = await decryptSettingsBackup(envelope, "config-pass-123");
    expect(decrypted.includes).toEqual({ apiKeys: false, siteAccess: false });
    expect("apiKeys" in decrypted.settings).toBe(false);
  });

  it("uses default 600,000 PBKDF2 iterations and unique salt/IV per encryption", async () => {
    const payload = buildSettingsBackupPayload(await getSettings(), {
      includeApiKeys: false,
    });
    expect(DEFAULT_KDF_ITERATIONS).toBe(600_000);

    const first = await encryptSettingsBackup(payload, "same-passphrase", {
      iterations: TEST_ITERATIONS,
    });
    const second = await encryptSettingsBackup(payload, "same-passphrase", {
      iterations: TEST_ITERATIONS,
    });
    expect(first.kdf.salt).not.toBe(second.kdf.salt);
    expect(first.cipher.iv).not.toBe(second.cipher.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
  });

  it("preserves exact leading/trailing spaces and Unicode characters in passphrases", async () => {
    const passphrase = "  café-密码-🔐  ";
    const payload = buildSettingsBackupPayload(await getSettings(), {
      includeApiKeys: true,
    });
    const envelope = await encryptSettingsBackup(payload, passphrase, {
      iterations: TEST_ITERATIONS,
    });
    await expect(
      decryptSettingsBackup(envelope, passphrase.trim()),
    ).rejects.toMatchObject({ code: "wrong_passphrase" });
    const decrypted = await decryptSettingsBackup(envelope, passphrase);
    expect(decrypted.version).toBe(BACKUP_VERSION);
  });

  it("fails authentication if outer envelope metadata or ciphertext is tampered with", async () => {
    const payload = buildSettingsBackupPayload(await getSettings(), {
      includeApiKeys: false,
    });
    const envelope = await encryptSettingsBackup(payload, "tamper-test-pass", {
      iterations: TEST_ITERATIONS,
    });

    const badIterations = {
      ...envelope,
      kdf: { ...envelope.kdf, iterations: TEST_ITERATIONS + 1 },
    };
    await expect(
      decryptSettingsBackup(badIterations, "tamper-test-pass"),
    ).rejects.toMatchObject({ code: "wrong_passphrase" });

    const rawBytes = Uint8Array.from(atob(envelope.ciphertext), (c) => c.charCodeAt(0));
    rawBytes[0] ^= 0xff;
    const badCiphertext = {
      ...envelope,
      ciphertext: btoa(String.fromCharCode(...rawBytes)),
    };
    await expect(
      decryptSettingsBackup(badCiphertext, "tamper-test-pass"),
    ).rejects.toMatchObject({ code: "wrong_passphrase" });

    const badIv = {
      ...envelope,
      cipher: { ...envelope.cipher, iv: btoa("123456789012") },
    };
    await expect(
      decryptSettingsBackup(badIv, "tamper-test-pass"),
    ).rejects.toMatchObject({ code: "wrong_passphrase" });
  });

  it("returns clear validation errors for bad passphrases, malformed files, and unsupported versions", async () => {
    const payload = buildSettingsBackupPayload(await getSettings(), {
      includeApiKeys: false,
    });

    await expect(encryptSettingsBackup(payload, "short")).rejects.toMatchObject({
      name: "SettingsBackupError",
      code: "invalid_passphrase",
    });
    await expect(encryptSettingsBackup(payload, "        ")).rejects.toMatchObject({
      name: "SettingsBackupError",
      code: "invalid_passphrase",
    });

    const envelope = await encryptSettingsBackup(payload, "valid-passphrase", {
      iterations: TEST_ITERATIONS,
    });
    await expect(decryptSettingsBackup(envelope, "")).rejects.toMatchObject({
      code: "invalid_passphrase",
    });
    await expect(
      decryptSettingsBackup(envelope, "wrong-passphrase"),
    ).rejects.toMatchObject({ code: "wrong_passphrase" });

    expect(() => parseBackupEnvelope("{not-json")).toThrow(SettingsBackupError);
    expect(() => parseBackupEnvelope("{not-json")).toThrow(/not valid JSON/i);

    expect(() =>
      parseBackupEnvelope(JSON.stringify({ ...envelope, version: 2 })),
    ).toThrow(/version 2/i);
    try {
      parseBackupEnvelope(JSON.stringify({ ...envelope, version: 2 }));
    } catch (err) {
      expect(err.code).toBe("unsupported_version");
    }

    expect(() =>
      parseBackupEnvelope(JSON.stringify({ ...envelope, format: "other" })),
    ).toThrow(/not an Inference Bridge/i);

    expect(() =>
      parseBackupEnvelope(
        JSON.stringify({
          ...envelope,
          kdf: { ...envelope.kdf, iterations: 10 },
        }),
      ),
    ).toThrow(/key derivation/i);

    expect(() =>
      parseBackupEnvelope(
        JSON.stringify({
          ...envelope,
          kdf: { ...envelope.kdf, salt: "not!base64!" },
        }),
      ),
    ).toThrow(/encoding/i);

    expect(() =>
      parseBackupEnvelope("x".repeat(MAX_BACKUP_BYTES + 1)),
    ).toThrow(/too large/i);

    // Malformed inner payload (wrong inner format)
    const subtle = globalThis.crypto.subtle;
    const salt = new Uint8Array(16).fill(1);
    const iv = new Uint8Array(12).fill(2);
    const km = await subtle.importKey(
      "raw",
      new TextEncoder().encode("inner-pass-123"),
      "PBKDF2",
      false,
      ["deriveKey"],
    );
    const key = await subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: TEST_ITERATIONS, hash: "SHA-256" },
      km,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt"],
    );
    const aad = new TextEncoder().encode(
      `${BACKUP_FORMAT}:v${BACKUP_VERSION}:${KDF_NAME}:${KDF_HASH}:${TEST_ITERATIONS}:AES-GCM`,
    );
    const ct = await subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      key,
      new TextEncoder().encode(JSON.stringify({ format: "bad", version: 1 })),
    );
    const badInner = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      kdf: {
        name: KDF_NAME,
        hash: KDF_HASH,
        iterations: TEST_ITERATIONS,
        salt: btoa(String.fromCharCode(...salt)),
      },
      cipher: {
        name: "AES-GCM",
        iv: btoa(String.fromCharCode(...iv)),
      },
      ciphertext: btoa(String.fromCharCode(...new Uint8Array(ct))),
    };
    await expect(
      decryptSettingsBackup(badInner, "inner-pass-123"),
    ).rejects.toMatchObject({ code: "malformed_file" });
  });

  it("ignores prototype-pollution keys in JSON maps", async () => {
    const rawPayload = JSON.parse(
      `{
        "format": "${BACKUP_PAYLOAD_FORMAT}",
        "version": 1,
        "exportedAt": "2027-01-01T00:00:00.000Z",
        "includes": { "apiKeys": true, "siteAccess": true },
        "settings": {
          "defaultProviderId": "openai",
          "chatReasoningEffort": "page",
          "apiKeys": { "__proto__": "evil", "constructor": "evil", "openai": "sk-ok" },
          "defaultModels": { "__proto__": "evil", "openai": "gpt-6-luna" },
          "compatEndpoints": [],
          "operationDefaults": {},
          "allowedOrigins": { "__proto__": { "providerId": "openai" }, "https://ok.example": { "providerId": "openai", "model": "gpt-6-luna", "allowedAt": 1 } },
          "blockedOrigins": { "constructor": { "blockedAt": 1 } },
          "operationGrants": {},
          "originChatReasoningEfforts": { "__proto__": "high", "https://ok.example": "medium" }
        }
      }`,
    );

    const envelope = await encryptSettingsBackup(rawPayload, "safe-pass-123", {
      iterations: TEST_ITERATIONS,
    });
    const decrypted = await decryptSettingsBackup(envelope, "safe-pass-123");
    expect(Object.keys(decrypted.settings.apiKeys)).toEqual(["openai"]);
    expect(Object.keys(decrypted.settings.defaultModels)).toEqual(["openai"]);
    expect(Object.keys(decrypted.settings.allowedOrigins)).toEqual([
      "https://ok.example",
    ]);
    expect(Object.keys(decrypted.settings.blockedOrigins)).toEqual([]);
    expect(decrypted.settings.originChatReasoningEfforts).toEqual({
      "https://ok.example": "medium",
    });
  });

  it("generates dated export filenames for full and config-only exports", () => {
    const now = new Date("2027-03-04T15:00:00.000Z");
    expect(backupFilename({ includeApiKeys: true, now })).toBe(
      "inference-bridge-settings-2027-03-04.json",
    );
    expect(backupFilename({ includeApiKeys: false, now })).toBe(
      "inference-bridge-config-2027-03-04.json",
    );
  });
});

describe("importSettingsBackup through storage.js", () => {
  it("merges imported settings with existing unrelated keys, servers, and grants", async () => {
    await saveCompatEndpoints([
      { id: "compat:existing", name: "Existing", baseUrl: "https://existing.example/v1" },
    ]);
    await saveSettings({
      apiKeys: { anthropic: "sk-ant-existing", "compat:existing": "sk-ex" },
      defaultProviderId: "anthropic",
      defaultModels: { anthropic: "claude-sonnet-5-6" },
    });
    await grantOriginAlways("https://existing-site.example", {
      providerId: "anthropic",
      model: "claude-sonnet-5-6",
    });

    const sourcePayload = {
      format: BACKUP_PAYLOAD_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2027-01-01T00:00:00.000Z",
      includes: { apiKeys: true, siteAccess: true },
      settings: {
        defaultProviderId: "openai",
        chatReasoningEffort: "medium",
        apiKeys: { openai: "sk-new-openai", "compat:new": "sk-new-compat" },
        defaultModels: { openai: "gpt-6-luna" },
        compatEndpoints: [
          { id: "compat:new", name: "New", baseUrl: "https://new.example/v1" },
        ],
        operationDefaults: {
          transcribe: { providerId: "openai", model: "whisper-1" },
        },
        allowedOrigins: {
          "https://new-site.example": {
            providerId: "compat:new",
            model: "custom-m",
            allowedAt: 100,
          },
        },
        blockedOrigins: {},
        operationGrants: {},
        originChatReasoningEfforts: { "https://new-site.example": "high" },
      },
    };

    const { settings, imported, skipped } = await importSettingsBackup(
      sourcePayload,
      { mode: "merge" },
    );

    expect(imported.compatEndpoints).toBe(1);
    expect(imported.apiKeys).toBe(2);
    expect(imported.allowedOrigins).toBe(1);
    expect(skipped.compatEndpoints).toEqual([]);

    expect(settings.compatEndpoints.map((e) => e.id).sort()).toEqual([
      "compat:existing",
      "compat:new",
    ]);
    expect(settings.apiKeys).toEqual({
      anthropic: "sk-ant-existing",
      "compat:existing": "sk-ex",
      openai: "sk-new-openai",
      "compat:new": "sk-new-compat",
    });
    expect(settings.defaultProviderId).toBe("openai");
    expect(settings.chatReasoningEffort).toBe("medium");
    expect(settings.allowedOrigins["https://existing-site.example"]).toBeDefined();
    expect(settings.allowedOrigins["https://new-site.example"]).toBeDefined();
    expect(settings.originChatReasoningEfforts).toEqual({
      "https://new-site.example": "high",
    });
  });

  it("preserves existing API keys in replace mode when importing a config-only backup", async () => {
    await saveSettings({
      apiKeys: { openai: "sk-keep-me", openrouter: "sk-or-keep" },
      defaultProviderId: "openai",
      chatReasoningEffort: "low",
    });

    const configOnlyPayload = {
      format: BACKUP_PAYLOAD_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2027-01-01T00:00:00.000Z",
      includes: { apiKeys: false, siteAccess: false },
      settings: {
        defaultProviderId: "openrouter",
        chatReasoningEffort: "high",
        defaultModels: { openrouter: "openai/gpt-5" },
        compatEndpoints: [],
        operationDefaults: {},
      },
    };

    const { settings } = await importSettingsBackup(configOnlyPayload, {
      mode: "replace",
      includeApiKeys: true,
      includeCompat: true,
      includeDefaults: true,
      includeSiteAccess: false,
    });

    expect(settings.apiKeys).toEqual({
      openai: "sk-keep-me",
      openrouter: "sk-or-keep",
    });
    expect(settings.defaultProviderId).toBe("openrouter");
    expect(settings.chatReasoningEffort).toBe("high");
  });

  it("skips denied custom servers and their keys/grants via permittedCompatIds", async () => {
    const payload = {
      format: BACKUP_PAYLOAD_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2027-01-01T00:00:00.000Z",
      includes: { apiKeys: true, siteAccess: true },
      settings: {
        defaultProviderId: "compat:denied",
        chatReasoningEffort: "page",
        apiKeys: {
          "compat:allowed": "sk-allowed",
          "compat:denied": "sk-denied",
        },
        defaultModels: {
          "compat:allowed": "m1",
          "compat:denied": "m2",
        },
        compatEndpoints: [
          { id: "compat:allowed", name: "Allowed", baseUrl: "https://allowed.example/v1" },
          { id: "compat:denied", name: "Denied", baseUrl: "https://denied.example/v1" },
        ],
        operationDefaults: {},
        allowedOrigins: {
          "https://a.example": { providerId: "compat:allowed", model: "m1", allowedAt: 1 },
          "https://d.example": { providerId: "compat:denied", model: "m2", allowedAt: 2 },
        },
        blockedOrigins: {},
        operationGrants: {},
        originChatReasoningEfforts: {},
      },
    };

    const { settings, skipped } = await importSettingsBackup(payload, {
      mode: "replace",
      permittedCompatIds: new Set(["compat:allowed"]),
    });

    expect(settings.compatEndpoints.map((e) => e.id)).toEqual(["compat:allowed"]);
    expect(settings.apiKeys).toEqual({ "compat:allowed": "sk-allowed" });
    expect(settings.defaultProviderId).toBe("openai");
    expect(Object.keys(settings.allowedOrigins)).toEqual(["https://a.example"]);
    expect(skipped.compatEndpoints).toEqual([
      expect.objectContaining({ id: "compat:denied", reason: "permission_denied" }),
    ]);
    expect(skipped.defaultProviderId).toBe("compat:denied");
    expect(skipped.allowedOrigins).toBe(1);
  });

  it("enforces fail-closed conflicts (blocked wins) and drops non-persistable origins and PPQ :online grants", async () => {
    await setOriginLastUsed("https://conflict.example", {
      providerId: "openai",
      model: "gpt-6-luna",
    });

    const payload = {
      format: BACKUP_PAYLOAD_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2027-01-01T00:00:00.000Z",
      includes: { apiKeys: false, siteAccess: true },
      settings: {
        defaultProviderId: "openai",
        chatReasoningEffort: "page",
        defaultModels: {},
        compatEndpoints: [],
        operationDefaults: {},
        allowedOrigins: {
          "https://conflict.example": { providerId: "openai", model: "gpt-6-luna", allowedAt: 10 },
          "https://ppq-bad.example": { providerId: "ppq", model: "auto:online", allowedAt: 11 },
          null: { providerId: "openai", model: "gpt-6-luna", allowedAt: 12 },
          "file:///tmp/a.html": { providerId: "openai", model: "gpt-6-luna", allowedAt: 13 },
          "https://good.example": { providerId: "openai", model: "gpt-6-luna", allowedAt: 14 },
        },
        blockedOrigins: {
          "https://conflict.example": { blockedAt: 20 },
        },
        operationGrants: {
          "https://conflict.example": {
            decide: { providerId: "openai", model: "gpt-6-luna", allowedAt: 10 },
          },
        },
        originChatReasoningEfforts: {},
      },
    };

    const { settings, skipped } = await importSettingsBackup(payload, {
      mode: "merge",
    });

    expect(settings.blockedOrigins["https://conflict.example"]).toEqual({
      blockedAt: 20,
    });
    expect(settings.allowedOrigins["https://conflict.example"]).toBeUndefined();
    expect(settings.operationGrants["https://conflict.example"]).toBeUndefined();
    expect(settings.originLastUsed["https://conflict.example"]).toBeUndefined();
    expect(settings.allowedOrigins["https://ppq-bad.example"]).toBeUndefined();
    expect(Object.keys(settings.allowedOrigins)).toEqual(["https://good.example"]);
    expect(skipped.allowedOrigins).toBe(2);
    expect(skipped.operationGrants).toBe(1);
  });

  it("skips HTTP/loopback compat endpoints, ollama, and on-device on Safari without retargeting grants", async () => {
    chromeMock.setManifest({
      browser_specific_settings: { safari: { strict_min_version: "18.0" } },
    });

    const payload = {
      format: BACKUP_PAYLOAD_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2027-01-01T00:00:00.000Z",
      includes: { apiKeys: true, siteAccess: true },
      settings: {
        defaultProviderId: "ollama",
        chatReasoningEffort: "page",
        apiKeys: {
          openai: "sk-openai",
          ollama: "ollama-key",
          "compat:https": "sk-https",
          "compat:http": "sk-http",
        },
        defaultModels: {
          openai: "gpt-6-luna",
          ollama: "gemma4",
        },
        compatEndpoints: [
          { id: "compat:https", name: "HTTPS", baseUrl: "https://remote.example/v1" },
          { id: "compat:http", name: "Local HTTP", baseUrl: "http://127.0.0.1:1234/v1" },
        ],
        operationDefaults: {
          decide: { providerId: "on-device", model: "on-device" },
        },
        allowedOrigins: {
          "https://ollama-site.example": { providerId: "ollama", model: "gemma4", allowedAt: 1 },
          "https://https-site.example": { providerId: "compat:https", model: "m", allowedAt: 2 },
        },
        blockedOrigins: {},
        operationGrants: {},
        originChatReasoningEfforts: {},
      },
    };

    const inspection = inspectSettingsBackup(payload, {
      safari: true,
      firefox: false,
    });
    expect(inspection.supportedCompat.map((item) => item.endpoint.id)).toEqual([
      "compat:https",
    ]);
    expect(inspection.unsupportedCompat.map((item) => item.endpoint.id)).toEqual([
      "compat:http",
    ]);
    expect(inspection.unavailableBuiltIns).toEqual(["ollama", "on-device"]);

    const { settings, skipped } = await importSettingsBackup(payload, {
      mode: "replace",
    });

    expect(settings.compatEndpoints.map((e) => e.id)).toEqual(["compat:https"]);
    expect(settings.apiKeys).toEqual({
      openai: "sk-openai",
      "compat:https": "sk-https",
    });
    expect(settings.defaultProviderId).toBe("openai");
    expect(settings.operationDefaults).toEqual({});
    expect(Object.keys(settings.allowedOrigins)).toEqual([
      "https://https-site.example",
    ]);
    expect(skipped.compatEndpoints).toEqual([
      expect.objectContaining({ id: "compat:http", reason: "unsupported_browser" }),
    ]);
  });

  it("skips on-device and non-loopback HTTP compat endpoints on Firefox while keeping loopback HTTP", async () => {
    chromeMock.setManifest({
      browser_specific_settings: { gecko: { strict_min_version: "140.0" } },
    });

    const payload = {
      format: BACKUP_PAYLOAD_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2027-01-01T00:00:00.000Z",
      includes: { apiKeys: true, siteAccess: true },
      settings: {
        defaultProviderId: "on-device",
        chatReasoningEffort: "page",
        apiKeys: { openai: "sk-openai" },
        defaultModels: {},
        compatEndpoints: [
          { id: "compat:loopback", name: "Local", baseUrl: "http://127.0.0.1:1234/v1" },
          { id: "compat:lan", name: "LAN", baseUrl: "http://192.168.1.50:8080/v1" },
          { id: "compat:https", name: "HTTPS", baseUrl: "https://remote.example/v1" },
        ],
        operationDefaults: {},
        allowedOrigins: {
          "https://od.example": { providerId: "on-device", model: "on-device", allowedAt: 1 },
        },
        blockedOrigins: {},
        operationGrants: {},
        originChatReasoningEfforts: {},
      },
    };

    const { settings, skipped } = await importSettingsBackup(payload, {
      mode: "replace",
    });
    expect(settings.compatEndpoints.map((e) => e.id).sort()).toEqual([
      "compat:https",
      "compat:loopback",
    ]);
    expect(settings.defaultProviderId).toBe("openai");
    expect(settings.allowedOrigins).toEqual({});
    expect(skipped.compatEndpoints).toEqual([
      expect.objectContaining({ id: "compat:lan", reason: "unsupported_browser" }),
    ]);
  });

  it("excludes stale/unregistered provider keys on export without mutating storage", () => {
    const rawSettings = {
      defaultProviderId: "gemini",
      chatReasoningEffort: "page",
      apiKeys: {
        gemini: "sk-gemini",
        google: "sk-stale-google",
        vercel: "sk-stale-vercel",
        "compat:active": "sk-active",
        "compat:deleted": "sk-deleted",
        "on-device": "should-not-export",
      },
      defaultModels: {
        gemini: "gemini-helium",
        google: "old-model",
        "compat:active": "m1",
        "compat:deleted": "m2",
      },
      compatEndpoints: [
        { id: "compat:active", name: "Cloud Proxy", baseUrl: "https://proxy.example/v1" },
      ],
      operationDefaults: {
        decide: { providerId: "google", model: "old-decision" },
        transcribe: { providerId: "gemini", model: "gemini-transcribe-1" },
      },
      allowedOrigins: {
        "https://keep.example": { providerId: "compat:active", model: "m1", allowedAt: 1 },
        "https://drop.example": { providerId: "vercel", model: "v1", allowedAt: 2 },
      },
      blockedOrigins: {},
      operationGrants: {
        "https://keep.example": {
          decide: { providerId: "google", model: "old", allowedAt: 1 },
          transcribe: { providerId: "gemini", model: "gemini-transcribe-1", allowedAt: 2 },
        },
      },
      originChatReasoningEfforts: {},
    };
    chromeMock.store.set("apiKeys", { ...rawSettings.apiKeys });

    const payload = buildSettingsBackupPayload(rawSettings, {
      includeApiKeys: true,
      includeSiteAccess: true,
    });

    expect(payload.settings.apiKeys).toEqual({
      gemini: "sk-gemini",
      "compat:active": "sk-active",
    });
    expect(payload.settings.defaultModels).toEqual({
      gemini: "gemini-helium",
      "compat:active": "m1",
    });
    expect(payload.settings.operationDefaults).toEqual({
      transcribe: { providerId: "gemini", model: "gemini-transcribe-1" },
    });
    expect(Object.keys(payload.settings.allowedOrigins)).toEqual([
      "https://keep.example",
    ]);
    expect(Object.keys(payload.settings.operationGrants["https://keep.example"])).toEqual([
      "transcribe",
    ]);
    // Export is strictly read-only.
    expect(chromeMock.store.get("apiKeys")).toEqual(rawSettings.apiKeys);
  });

  it("ignores unrecognized legacy keys in inspectSettingsBackup and returns friendly labels", () => {
    const legacyPayload = {
      format: BACKUP_PAYLOAD_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2027-01-01T12:00:00.000Z",
      includes: { apiKeys: true, siteAccess: false },
      settings: {
        defaultProviderId: "gemini",
        chatReasoningEffort: "page",
        apiKeys: {
          gemini: "sk-gemini",
          google: "sk-stale-google",
          vercel: "sk-stale-vercel",
          "compat:cloud": "sk-cloud",
        },
        defaultModels: { gemini: "gemini-helium" },
        compatEndpoints: [
          { id: "compat:cloud", name: "Cloud Proxy", baseUrl: "https://proxy.example/v1" },
        ],
        operationDefaults: {},
      },
    };

    const inspection = inspectSettingsBackup(legacyPayload, {
      firefox: false,
      safari: false,
    });

    expect(inspection.apiKeyProviderIds).toEqual(["compat:cloud", "gemini"]);
    expect(inspection.apiKeyLabels).toEqual(["Cloud Proxy", "Google Gemini"]);
    expect(inspection.ignoredApiKeyProviderIds).toEqual(["google", "vercel"]);
    expect(inspection.defaultProviderLabel).toBe("Google Gemini");
    expect(inspection.unavailableBuiltInLabels).toEqual([]);
  });
});
