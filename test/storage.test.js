import { beforeEach, describe, expect, it } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import {
  getSettings,
  setOriginChatReasoningEffort,
  grantOriginAlways,
  isPlausibleModelForProvider,
  normalizeProviderId,
  saveCompatEndpoints,
  saveSettings,
  setOriginLastUsed,
  getOriginLastUsed,
  blockOrigin,
  hasStoredApiKey,
  listAllowedOrigins,
  clearOriginToolsScope,
  clearOriginImageScope,
  setOriginProviderModel,
  getOriginOperationGrant,
  getOriginOperationLastUsed,
  grantOriginOperationAlways,
  listOriginOperationGrants,
  revokeOriginOperation,
  setOriginOperationRoute,
  setOriginOperationLastUsed,
} from "../src/storage.js";

const chromeMock = installChromeMock();

beforeEach(() => {
  chromeMock.reset();
});

describe("normalizeProviderId", () => {
  it("trims valid ids and defaults blanks to openai", () => {
    expect(normalizeProviderId("ollama")).toBe("ollama");
    expect(normalizeProviderId("  openai  ")).toBe("openai");
    expect(normalizeProviderId("openrouter")).toBe("openrouter");
    expect(normalizeProviderId("")).toBe("openai");
    expect(normalizeProviderId("   ")).toBe("openai");
    expect(normalizeProviderId(undefined)).toBe("openai");
  });
});

describe("chat reasoning effort settings", () => {
  it("stores site preferences separately and removes overrides when inheriting global", async () => {
    const before = await getSettings();
    await setOriginChatReasoningEffort("https://app.example", "page");
    expect((await getSettings()).originChatReasoningEfforts).toEqual({
      "https://app.example": "page",
    });
    expect((await getSettings()).allowedOrigins).toEqual(before.allowedOrigins);
    await setOriginChatReasoningEffort("https://app.example", "global");
    expect((await getSettings()).originChatReasoningEfforts).toEqual({});
  });

  it("preserves choices from concurrent approvals for different origins", async () => {
    await Promise.all([
      setOriginChatReasoningEffort("https://first.example", "high"),
      setOriginChatReasoningEffort("https://second.example", "low"),
    ]);
    expect((await getSettings()).originChatReasoningEfforts).toEqual({
      "https://first.example": "high", "https://second.example": "low",
    });
  });

  it("ignores malformed preferences and nonpersistable origins on read", async () => {
    chromeMock.store.set("originChatReasoningEfforts", {
      "https://valid.example": "high", "https://invalid.example": "extreme",
      "https://inherit.example": "global", null: "high", "file:///tmp/a": "low",
    });
    expect((await getSettings()).originChatReasoningEfforts).toEqual({
      "https://valid.example": "high",
    });
  });

  it.each(["page", "auto", "none", "low", "medium", "high"])(
    "persists %s across unrelated saves without changing permissions",
    async (chatReasoningEffort) => {
      await grantOriginAlways("https://app.example", {
        providerId: "openai", model: "gpt-5-nano", imageInput: true,
      });
      const before = await getSettings();
      await saveSettings({ chatReasoningEffort });
      await saveSettings({ defaultProviderId: "ollama" });
      const after = await getSettings();
      expect(after.chatReasoningEffort).toBe(chatReasoningEffort);
      expect(after.allowedOrigins).toEqual(before.allowedOrigins);
      expect(after.originLastUsed).toEqual(before.originLastUsed);
      expect(after.operationGrants).toEqual(before.operationGrants);
    }
  );

  it.each([null, "extreme", 4, {}, ["high"]])(
    "falls back to page preferences for invalid stored values (%j)",
    async (value) => {
      chromeMock.store.set("chatReasoningEffort", value);
      expect((await getSettings()).chatReasoningEffort).toBe("page");
    }
  );

  it("can reset an override to page preference", async () => {
    await saveSettings({ chatReasoningEffort: "high" });
    await saveSettings({ chatReasoningEffort: "page" });
    expect((await getSettings()).chatReasoningEffort).toBe("page");
  });
});

describe("hasStoredApiKey", () => {
  it("rejects blank and whitespace-only keys", () => {
    expect(hasStoredApiKey(undefined)).toBe(false);
    expect(hasStoredApiKey(null)).toBe(false);
    expect(hasStoredApiKey("")).toBe(false);
    expect(hasStoredApiKey("  ")).toBe(false);
    expect(hasStoredApiKey("sk-real")).toBe(true);
  });
});

describe("getSettings", () => {
  it.each([false, true])("removes the retired speech toggle (%s) without changing grants or defaults", async (legacyEnabled) => {
    const route = { providerId: "openai", model: "gpt-4o-mini-transcribe" };
    await saveSettings({ operationDefaults: { transcribe: route } });
    await grantOriginOperationAlways("https://app.example", "transcribe", route);
    const before = await getSettings();
    chromeMock.store.set("experimentalSpeechEnabled", legacyEnabled);
    expect(await getSettings()).toEqual(before);
    expect(chromeMock.store.has("experimentalSpeechEnabled")).toBe(false);
    expect(await getSettings()).toEqual(before);
  });

  it("returns defaults when storage is empty", async () => {
    await expect(getSettings()).resolves.toMatchObject({
      apiKeys: {},
      defaultProviderId: "openai",
      chatReasoningEffort: "page",
      originChatReasoningEfforts: {},
      defaultModel: "gpt-6-luna",
      defaultModels: {
        openai: "gpt-6-luna",
        anthropic: "claude-sonnet-5-5",
        openrouter: "openrouter/auto",
      },
      compatEndpoints: [],
      allowedOrigins: {},
      blockedOrigins: {},
      originLastUsed: {},
      operationDefaults: {},
      operationGrants: {},
      operationLastUsed: {},
    });
  });

  it("migrates a legacy openaiApiKey into apiKeys.openai", async () => {
    chromeMock.store.set("openaiApiKey", " sk-legacy ");

    const settings = await getSettings();
    expect(settings.apiKeys).toEqual({ openai: "sk-legacy" });
    expect(chromeMock.store.get("apiKeys")).toEqual({ openai: "sk-legacy" });
    expect(chromeMock.store.has("openaiApiKey")).toBe(false);

    // Idempotent: a later read does not overwrite a user-updated key, and still
    // removes any leftover legacy credential.
    chromeMock.store.set("apiKeys", { openai: "sk-new" });
    chromeMock.store.set("openaiApiKey", "sk-stale");
    const again = await getSettings();
    expect(again.apiKeys.openai).toBe("sk-new");
    expect(chromeMock.store.has("openaiApiKey")).toBe(false);
  });

  it("migrates a flat defaultModel into defaultModels and removes the legacy key", async () => {
    chromeMock.store.set("defaultProviderId", "openai");
    chromeMock.store.set("defaultModel", "gpt-4.1-nano");

    const settings = await getSettings();
    expect(settings.defaultModels).toEqual({ openai: "gpt-4.1-nano" });
    expect(settings.defaultModel).toBe("gpt-4.1-nano");
    expect(chromeMock.store.has("defaultModel")).toBe(false);
  });

  it("scrubs an OpenAI model stored under openrouter", async () => {
    chromeMock.store.set("defaultProviderId", "openrouter");
    chromeMock.store.set("defaultModels", {
      openai: "gpt-5.6-luna",
      openrouter: "gpt-5.6-luna",
    });

    const settings = await getSettings();
    expect(settings.defaultModels.openrouter).toBeUndefined();
    expect(settings.defaultModels.openai).toBe("gpt-5.6-luna");
    expect(settings.defaultModel).toBe("openrouter/auto");
  });

  it("does not migrate a flat OpenAI model onto openrouter", async () => {
    chromeMock.store.set("defaultProviderId", "openrouter");
    chromeMock.store.set("defaultModel", "gpt-5.6-luna");

    const settings = await getSettings();
    expect(settings.defaultModels.openrouter).not.toBe("gpt-5.6-luna");
    expect(settings.defaultModel).toBe("openrouter/auto");
  });

  it("scrubs an OpenAI model stored under ollama", async () => {
    chromeMock.store.set("defaultProviderId", "ollama");
    chromeMock.store.set("defaultModels", {
      openai: "gpt-5.6-luna",
      ollama: "gpt-5.6-luna",
    });

    const settings = await getSettings();
    expect(settings.defaultModels.ollama).toBeUndefined();
    expect(settings.defaultModels.openai).toBe("gpt-5.6-luna");
    expect(settings.defaultModel).toBe("");
  });

  it("does not migrate a flat OpenAI model onto ollama", async () => {
    chromeMock.store.set("defaultProviderId", "ollama");
    chromeMock.store.set("defaultModel", "gpt-5.6-luna");

    const settings = await getSettings();
    expect(settings.defaultModels.ollama).not.toBe("gpt-5.6-luna");
    expect(settings.defaultModel).toBe("");
  });

  it("does not fall back to the OpenAI default when ollama has no model", async () => {
    chromeMock.store.set("defaultProviderId", "ollama");
    chromeMock.store.set("defaultModels", {
      openai: "gpt-5.6-luna",
      openrouter: "openrouter/auto",
    });

    const settings = await getSettings();
    expect(settings.defaultModel).toBe("");
    expect(settings.defaultModels.ollama).toBeUndefined();
  });

  it("scrubs opaque and file origins from stored grants/blocks", async () => {
    chromeMock.store.set("allowedOrigins", {
      "https://ok.example": { allowedAt: 1, providerId: "openai", model: "gpt-4o-mini" },
      null: { allowedAt: 2, providerId: "openai", model: "gpt-4o-mini" },
      "file://": { allowedAt: 3 },
      "file:///tmp/x": { allowedAt: 4 },
    });
    chromeMock.store.set("blockedOrigins", {
      "https://blocked.example": { blockedAt: 5 },
      null: { blockedAt: 6 },
    });
    chromeMock.store.set("originLastUsed", {
      "https://ok.example": {
        providerId: "openai",
        model: "gpt-4o-mini",
        usedAt: 7,
      },
      null: { providerId: "openai", model: "gpt-4o", usedAt: 8 },
      "file:///tmp/x": { providerId: "ollama", model: "gemma4", usedAt: 9 },
    });

    const settings = await getSettings();
    expect(Object.keys(settings.allowedOrigins)).toEqual(["https://ok.example"]);
    expect(Object.keys(settings.blockedOrigins)).toEqual([
      "https://blocked.example",
    ]);
    expect(Object.keys(settings.originLastUsed)).toEqual(["https://ok.example"]);
    expect(chromeMock.store.get("allowedOrigins")).toEqual({
      "https://ok.example": {
        allowedAt: 1,
        providerId: "openai",
        model: "gpt-4o-mini",
      },
    });
    expect(chromeMock.store.get("originLastUsed")).toEqual({
      "https://ok.example": {
        providerId: "openai",
        model: "gpt-4o-mini",
        usedAt: 7,
      },
    });
  });
});

describe("operation-scoped speech storage", () => {
  it("keeps legacy and existing origin grants chat-only", async () => {
    chromeMock.store.set("allowedOrigins", {
      "https://app.example": {
        allowedAt: 1,
        providerId: "openai",
        model: "gpt-5.6-luna",
      },
    });

    const settings = await getSettings();
    expect(settings.allowedOrigins["https://app.example"]).toBeDefined();
    expect(settings.operationGrants).toEqual({});
    expect(
      await getOriginOperationGrant("https://app.example", "transcribe")
    ).toBeNull();
  });

  it("saves independent speech operation defaults", async () => {
    await saveSettings({
      operationDefaults: {
        transcribe: {
          providerId: "openai",
          model: "gpt-4o-transcribe",
        },
        synthesize: {
          providerId: "openai",
          model: "gpt-4o-mini-tts",
          voice: "coral",
        },
      },
    });

    const settings = await getSettings();
    expect(settings.operationDefaults).toEqual({
      transcribe: {
        providerId: "openai",
        model: "gpt-4o-transcribe",
      },
      synthesize: {
        providerId: "openai",
        model: "gpt-4o-mini-tts",
        voice: "coral",
      },
    });
  });

  it("requires synthesis voices and permits clearing one default", async () => {
    await saveSettings({
      operationDefaults: {
        transcribe: { providerId: "openai", model: "stt" },
        synthesize: {
          providerId: "openai",
          model: "tts",
          voice: "alloy",
        },
      },
    });
    await saveSettings({
      operationDefaults: {
        transcribe: null,
        synthesize: { providerId: "openai", model: "tts", voice: " " },
      },
    });

    expect((await getSettings()).operationDefaults).toEqual({
      synthesize: {
        providerId: "openai",
        model: "tts",
        voice: "alloy",
      },
    });
  });

  it("isolates transcribe and synthesize grants and last-used routes", async () => {
    await grantOriginAlways("https://app.example", {
      providerId: "anthropic",
      model: "claude-sonnet-5",
    });
    expect(
      await grantOriginOperationAlways(
        "https://app.example",
        "transcribe",
        { providerId: "openai", model: "stt" }
      )
    ).toBe(true);
    expect(
      await grantOriginOperationAlways(
        "https://app.example",
        "synthesize",
        { providerId: "openrouter", model: "tts", voice: "nova" }
      )
    ).toBe(true);
    await setOriginOperationLastUsed("https://app.example", "synthesize", {
      providerId: "openai",
      model: "tts-2",
      voice: "coral",
    });

    const settings = await getSettings();
    expect(settings.allowedOrigins["https://app.example"].providerId).toBe(
      "anthropic"
    );
    expect(
      await getOriginOperationGrant("https://app.example", "transcribe")
    ).toMatchObject({ providerId: "openai", model: "stt" });
    expect(
      await getOriginOperationGrant("https://app.example", "synthesize")
    ).toMatchObject({
      providerId: "openrouter",
      model: "tts",
      voice: "nova",
    });
    expect(
      await getOriginOperationLastUsed("https://app.example", "synthesize")
    ).toMatchObject({
      providerId: "openai",
      model: "tts-2",
      voice: "coral",
    });
    expect(await listOriginOperationGrants()).toEqual([
      expect.objectContaining({
        origin: "https://app.example",
        operation: "synthesize",
        providerId: "openrouter",
        voice: "nova",
      }),
      expect.objectContaining({
        origin: "https://app.example",
        operation: "transcribe",
        providerId: "openai",
      }),
    ]);
  });

  it("updates only an existing exact operation binding", async () => {
    await grantOriginOperationAlways("https://app.example", "synthesize", {
      providerId: "openai",
      model: "tts",
      voice: "alloy",
    });
    const before = await getOriginOperationGrant(
      "https://app.example",
      "synthesize"
    );

    expect(
      await setOriginOperationRoute("https://app.example", "synthesize", {
        providerId: "openrouter",
        model: "tts-2",
        voice: "coral",
      })
    ).toBe(true);
    expect(
      await setOriginOperationRoute("https://missing.example", "transcribe", {
        providerId: "openai",
        model: "stt",
      })
    ).toBe(false);
    expect(
      await getOriginOperationGrant("https://app.example", "synthesize")
    ).toEqual({
      providerId: "openrouter",
      model: "tts-2",
      voice: "coral",
      allowedAt: before.allowedAt,
    });
  });

  it("revokes one operation without affecting chat or the other operation", async () => {
    await grantOriginAlways("https://app.example", {
      providerId: "openai",
      model: "gpt-5.6-luna",
    });
    await grantOriginOperationAlways("https://app.example", "transcribe", {
      providerId: "openai",
      model: "stt",
    });
    await grantOriginOperationAlways("https://app.example", "synthesize", {
      providerId: "openai",
      model: "tts",
      voice: "alloy",
    });

    expect(
      await revokeOriginOperation("https://app.example", "transcribe")
    ).toBe(true);
    const settings = await getSettings();
    expect(settings.allowedOrigins["https://app.example"]).toBeDefined();
    expect(settings.operationGrants["https://app.example"].transcribe).toBeUndefined();
    expect(settings.operationGrants["https://app.example"].synthesize).toBeDefined();
  });

  it("treats blocked origins as all-method blocks", async () => {
    await grantOriginOperationAlways("https://app.example", "transcribe", {
      providerId: "openai",
      model: "stt",
    });
    await setOriginOperationLastUsed("https://app.example", "transcribe", {
      providerId: "openai",
      model: "stt",
    });

    await blockOrigin("https://app.example");
    const settings = await getSettings();
    expect(settings.blockedOrigins["https://app.example"]).toBeDefined();
    expect(settings.operationGrants["https://app.example"]).toBeUndefined();
    expect(settings.operationLastUsed["https://app.example"]).toBeUndefined();
  });

  it("scrubs malformed operation state without widening access", async () => {
    chromeMock.store.set("experimentalSpeechEnabled", "yes");
    chromeMock.store.set("operationGrants", {
      "https://ok.example": {
        transcribe: {
          providerId: " openai ",
          model: " stt ",
          allowedAt: 3,
          voice: "ignored",
        },
        synthesize: {
          providerId: "openai",
          model: "tts",
          allowedAt: 4,
        },
        chat: {
          providerId: "openai",
          model: "chat",
          allowedAt: 5,
        },
      },
      null: {
        transcribe: {
          providerId: "openai",
          model: "stt",
          allowedAt: 6,
        },
      },
    });

    const settings = await getSettings();
    expect(settings).not.toHaveProperty("experimentalSpeechEnabled");
    expect(chromeMock.store.has("experimentalSpeechEnabled")).toBe(false);
    expect(settings.operationGrants).toEqual({
      "https://ok.example": {
        transcribe: {
          providerId: "openai",
          model: "stt",
          allowedAt: 3,
        },
      },
    });
    expect(chromeMock.store.get("operationGrants")).toEqual(
      settings.operationGrants
    );
  });
});

describe("saveSettings apiKeys and defaultModels", () => {
  it("merges per-provider keys and clears blanks", async () => {
    await saveSettings({
      apiKeys: { openai: " sk-oai ", openrouter: "sk-or" },
      defaultProviderId: "openrouter",
      defaultModel: "openrouter/free",
    });
    let settings = await getSettings();
    expect(settings).toMatchObject({
      defaultProviderId: "openrouter",
      defaultModel: "openrouter/free",
      defaultModels: { openrouter: "openrouter/free" },
      apiKeys: { openai: "sk-oai", openrouter: "sk-or" },
    });

    await saveSettings({ apiKeys: { openrouter: "  " } });
    settings = await getSettings();
    expect(settings.apiKeys).toEqual({ openai: "sk-oai" });
  });

  it("keeps per-provider default models when switching the active provider", async () => {
    await saveSettings({
      defaultProviderId: "openai",
      defaultModel: "gpt-4.1-nano",
      defaultModels: { openai: "gpt-4.1-nano" },
    });
    await saveSettings({
      defaultProviderId: "openrouter",
      defaultModel: "openrouter/free",
      defaultModels: {
        openai: "gpt-4.1-nano",
        openrouter: "openrouter/free",
      },
    });
    const settings = await getSettings();
    expect(settings.defaultProviderId).toBe("openrouter");
    expect(settings.defaultModel).toBe("openrouter/free");
    expect(settings.defaultModels).toEqual({
      openai: "gpt-4.1-nano",
      anthropic: "claude-sonnet-5-5",
      gemini: "gemini-3.8-flash",
      openrouter: "openrouter/free",
      ppq: "auto",
    });
  });

  it("does not overwrite defaultModel with blank saveSettings patches", async () => {
    await saveSettings({
      defaultProviderId: "ollama",
      defaultModel: "gemma4",
      apiKeys: { openai: " sk-test " },
    });
    let settings = await getSettings();
    expect(settings).toMatchObject({
      defaultProviderId: "ollama",
      defaultModel: "gemma4",
      defaultModels: { ollama: "gemma4" },
      apiKeys: { openai: "sk-test" },
    });

    await saveSettings({ defaultModel: "   " });
    settings = await getSettings();
    expect(settings.defaultModel).toBe("gemma4");
  });

  it("does not wipe a saved model when an implausible defaultModel is patched", async () => {
    await saveSettings({
      defaultProviderId: "openrouter",
      defaultModel: "openrouter/free",
    });

    await saveSettings({
      defaultProviderId: "openrouter",
      defaultModel: "gpt-5.6-luna",
      defaultModels: { openrouter: "gpt-5.6-luna" },
    });

    const settings = await getSettings();
    expect(settings.defaultModels.openrouter).toBe("openrouter/free");
    expect(settings.defaultModel).toBe("openrouter/free");
  });
});

describe("isPlausibleModelForProvider", () => {
  it("accepts any non-empty model for compat:* providers", () => {
    expect(isPlausibleModelForProvider("compat:abc", "local-model")).toBe(true);
    expect(isPlausibleModelForProvider("compat:abc", "org/model")).toBe(true);
    expect(isPlausibleModelForProvider("compat:abc", "")).toBe(false);
  });

  it("accepts Claude ids for Anthropic and rejects slash or OpenAI ids", () => {
    expect(isPlausibleModelForProvider("anthropic", "claude-sonnet-5")).toBe(
      true
    );
    expect(
      isPlausibleModelForProvider("anthropic", "claude-opus-4-20250514")
    ).toBe(true);
    expect(
      isPlausibleModelForProvider("anthropic", "anthropic/claude-sonnet-5")
    ).toBe(false);
    expect(isPlausibleModelForProvider("anthropic", "gpt-5.6-luna")).toBe(
      false
    );
    expect(isPlausibleModelForProvider("anthropic", "")).toBe(false);
  });

  it("rejects PayPerQ :online models but allows other PPQ slugs", () => {
    expect(isPlausibleModelForProvider("ppq", "auto")).toBe(true);
    expect(isPlausibleModelForProvider("ppq", "gpt-5:thinking")).toBe(true);
    expect(isPlausibleModelForProvider("ppq", "gpt-5:online")).toBe(false);
    expect(isPlausibleModelForProvider("ppq", "gpt-5:ONLINE")).toBe(false);
    expect(isPlausibleModelForProvider("compat:abc", "foo:online")).toBe(true);
  });

  it("accepts only the on-device sentinel model id", () => {
    expect(isPlausibleModelForProvider("on-device", "on-device")).toBe(true);
    expect(isPlausibleModelForProvider("on-device", "gemini-nano")).toBe(false);
    expect(isPlausibleModelForProvider("on-device", "")).toBe(false);
  });
});

describe("compatEndpoints", () => {
  it("normalizes base URLs and persists named endpoints", async () => {
    await saveCompatEndpoints([
      {
        id: "compat:one",
        name: "  LM Studio ",
        baseUrl: "http://127.0.0.1:1234",
      },
    ]);
    const settings = await getSettings();
    expect(settings.compatEndpoints).toEqual([
      {
        id: "compat:one",
        name: "LM Studio",
        baseUrl: "http://127.0.0.1:1234/v1",
      },
    ]);
  });

  it("scrubs orphaned apiKeys, defaultModels, and resets default provider", async () => {
    await saveCompatEndpoints([
      { id: "compat:keep", name: "Keep", baseUrl: "http://127.0.0.1:1111/v1" },
      { id: "compat:drop", name: "Drop", baseUrl: "http://127.0.0.1:2222/v1" },
    ]);
    await saveSettings({
      apiKeys: {
        openai: "sk-oai",
        "compat:keep": "key-keep",
        "compat:drop": "key-drop",
      },
      defaultProviderId: "compat:drop",
      defaultModels: {
        "compat:keep": "a",
        "compat:drop": "b",
      },
      operationDefaults: {
        transcribe: { providerId: "compat:drop", model: "stt" },
      },
    });
    await grantOriginAlways("https://app.example", {
      providerId: "compat:drop",
      model: "b",
    });
    await setOriginLastUsed("https://other.example", {
      providerId: "compat:drop",
      model: "b",
    });
    await grantOriginOperationAlways(
      "https://speech.example",
      "transcribe",
      { providerId: "compat:drop", model: "stt" }
    );
    await setOriginOperationLastUsed(
      "https://speech.example",
      "transcribe",
      { providerId: "compat:drop", model: "stt" }
    );

    await saveCompatEndpoints([
      { id: "compat:keep", name: "Keep", baseUrl: "http://127.0.0.1:1111/v1" },
    ]);

    const settings = await getSettings();
    expect(settings.compatEndpoints).toHaveLength(1);
    expect(settings.apiKeys["compat:drop"]).toBeUndefined();
    expect(settings.apiKeys["compat:keep"]).toBe("key-keep");
    expect(settings.defaultModels["compat:drop"]).toBeUndefined();
    expect(settings.defaultProviderId).toBe("openai");
    expect(settings.allowedOrigins["https://app.example"]).toBeUndefined();
    expect(settings.originLastUsed["https://other.example"]).toBeUndefined();
    expect(settings.operationDefaults.transcribe).toBeUndefined();
    expect(settings.operationGrants["https://speech.example"]).toBeUndefined();
    expect(
      settings.operationLastUsed["https://speech.example"]
    ).toBeUndefined();
  });

  it("drops invalid endpoint entries on read", async () => {
    chromeMock.store.set("compatEndpoints", [
      { id: "compat:ok", name: "Ok", baseUrl: "http://127.0.0.1:1/v1" },
      { id: "bad", name: "No", baseUrl: "http://127.0.0.1:2/v1" },
      { id: "compat:x", name: "", baseUrl: "http://127.0.0.1:3/v1" },
      { id: "compat:y", name: "Y", baseUrl: "ftp://127.0.0.1:4" },
    ]);
    const settings = await getSettings();
    expect(settings.compatEndpoints).toEqual([
      { id: "compat:ok", name: "Ok", baseUrl: "http://127.0.0.1:1/v1" },
    ]);
  });

  it("scrubs HTTP compat endpoints on Safari reads", async () => {
    chromeMock.setManifest({ browser_specific_settings: { safari: {} } });
    chromeMock.store.set("compatEndpoints", [
      { id: "compat:local", name: "Local", baseUrl: "http://127.0.0.1:1234/v1" },
      { id: "compat:remote", name: "Remote", baseUrl: "https://llm.example.com/v1" },
    ]);
    chromeMock.store.set("apiKeys", {
      "compat:local": "local-key",
      "compat:remote": "remote-key",
    });
    chromeMock.store.set("defaultProviderId", "compat:local");
    chromeMock.store.set("defaultModels", {
      "compat:local": "local-model",
      "compat:remote": "remote-model",
    });

    const settings = await getSettings();
    expect(settings.compatEndpoints).toEqual([
      { id: "compat:remote", name: "Remote", baseUrl: "https://llm.example.com/v1" },
    ]);
    expect(settings.apiKeys["compat:local"]).toBeUndefined();
    expect(settings.apiKeys["compat:remote"]).toBe("remote-key");
    expect(settings.defaultModels["compat:local"]).toBeUndefined();
    expect(settings.defaultProviderId).toBe("openai");
    expect(chromeMock.store.get("compatEndpoints")).toEqual([
      { id: "compat:remote", name: "Remote", baseUrl: "https://llm.example.com/v1" },
    ]);
  });

  it("scrubs unavailable built-in grants on Safari reads", async () => {
    chromeMock.setManifest({ browser_specific_settings: { safari: {} } });
    chromeMock.store.set("defaultProviderId", "ollama");
    chromeMock.store.set("defaultModels", {
      ollama: "gemma4",
      openai: "gpt-6-luna",
      "on-device": "on-device",
    });
    chromeMock.store.set("apiKeys", { ollama: "ollama-key", openai: "sk-oai" });
    chromeMock.store.set("allowedOrigins", {
      "https://app.example": {
        allowedAt: 1,
        providerId: "ollama",
        model: "gemma4",
      },
      "https://other.example": {
        allowedAt: 1,
        providerId: "on-device",
        model: "on-device",
      },
      "https://ok.example": {
        allowedAt: 1,
        providerId: "openai",
        model: "gpt-6-luna",
      },
    });
    chromeMock.store.set("originLastUsed", {
      "https://app.example": { providerId: "ollama", model: "gemma4", usedAt: 1 },
    });
    chromeMock.store.set("operationDefaults", {
      decide: { providerId: "on-device", model: "on-device" },
    });
    chromeMock.store.set("operationGrants", {
      "https://speech.example": {
        transcribe: { providerId: "ollama", model: "whisper", allowedAt: 1 },
      },
    });

    const settings = await getSettings();
    expect(settings.defaultProviderId).toBe("openai");
    expect(settings.defaultModels.ollama).toBeUndefined();
    expect(settings.defaultModels["on-device"]).toBeUndefined();
    expect(settings.apiKeys.ollama).toBeUndefined();
    expect(settings.allowedOrigins["https://app.example"]).toBeUndefined();
    expect(settings.allowedOrigins["https://other.example"]).toBeUndefined();
    expect(settings.allowedOrigins["https://ok.example"]).toMatchObject({
      providerId: "openai",
    });
    expect(settings.originLastUsed["https://app.example"]).toBeUndefined();
    expect(settings.operationDefaults.decide).toBeUndefined();
    expect(settings.operationGrants["https://speech.example"]).toBeUndefined();
    expect(chromeMock.store.get("allowedOrigins")["https://app.example"]).toBeUndefined();
  });

  it("preserves local Ollama and loopback HTTP compat endpoints on macOS Safari", async () => {
    chromeMock.setManifest({
      browser_specific_settings: { safari: {} },
      host_permissions: ["http://localhost/*"],
      optional_host_permissions: [
        "http://localhost/*",
        "http://127.0.0.1/*",
        "http://[::1]/*",
        "https://*/*",
      ],
    });
    chromeMock.store.set("compatEndpoints", [
      { id: "compat:loop1", name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1" },
      { id: "compat:loop2", name: "Localhost", baseUrl: "http://localhost:8080/v1" },
      { id: "compat:loop3", name: "IPv6", baseUrl: "http://[::1]:8080/v1" },
      { id: "compat:remote-http", name: "Insecure", baseUrl: "http://192.168.1.20:1234/v1" },
      { id: "compat:remote-https", name: "HTTPS", baseUrl: "https://llm.example.com/v1" },
    ]);
    chromeMock.store.set("defaultProviderId", "ollama");
    chromeMock.store.set("defaultModels", {
      ollama: "gemma4",
      "on-device": "on-device",
      "compat:loop1": "local-model",
      "compat:remote-http": "bad-model",
    });
    chromeMock.store.set("allowedOrigins", {
      "https://app.example": { allowedAt: 1, providerId: "ollama", model: "gemma4" },
      "https://ondevice.example": { allowedAt: 1, providerId: "on-device", model: "on-device" },
    });

    const settings = await getSettings();
    expect(settings.defaultProviderId).toBe("ollama");
    expect(settings.defaultModels.ollama).toBe("gemma4");
    expect(settings.defaultModels["on-device"]).toBeUndefined();
    expect(settings.defaultModels["compat:loop1"]).toBe("local-model");
    expect(settings.defaultModels["compat:remote-http"]).toBeUndefined();
    expect(settings.compatEndpoints.map((e) => e.id)).toEqual([
      "compat:loop1",
      "compat:loop2",
      "compat:loop3",
      "compat:remote-https",
    ]);
    expect(settings.allowedOrigins["https://app.example"]).toMatchObject({
      providerId: "ollama",
      model: "gemma4",
    });
    expect(settings.allowedOrigins["https://ondevice.example"]).toBeUndefined();
  });
});

describe("origin grants still work with openrouter", () => {
  it("grants an openrouter origin", async () => {
    await grantOriginAlways("https://app.example", {
      providerId: "openrouter",
      model: "openrouter/free",
    });
    const settings = await getSettings();
    expect(settings.allowedOrigins["https://app.example"]).toMatchObject({
      providerId: "openrouter",
      model: "openrouter/free",
    });
  });
});

describe("grantOriginAlways toolChoiceNone", () => {
  it("persists toolChoiceNone only for tools grants approved with none", async () => {
    await grantOriginAlways("https://app.example", {
      providerId: "openai",
      model: "gpt-4o-mini",
      toolFingerprint: "hosted:web_search",
      toolChoiceNone: true,
    });
    expect(
      (await getSettings()).allowedOrigins["https://app.example"]
    ).toMatchObject({
      toolFingerprint: "hosted:web_search",
      toolChoiceNone: true,
    });

    await grantOriginAlways("https://app.example", {
      providerId: "openai",
      model: "gpt-4o-mini",
      toolFingerprint: "hosted:web_search",
    });
    expect(
      (await getSettings()).allowedOrigins["https://app.example"]
    ).toEqual({
      allowedAt: expect.any(Number),
      providerId: "openai",
      model: "gpt-4o-mini",
      toolFingerprint: "hosted:web_search",
    });

    await grantOriginAlways("https://app.example", {
      providerId: "openai",
      model: "gpt-4o-mini",
    });
    expect(
      (await getSettings()).allowedOrigins["https://app.example"]
    ).toEqual({
      allowedAt: expect.any(Number),
      providerId: "openai",
      model: "gpt-4o-mini",
    });
  });

  it("persists imageInput / imageOutput only when granted", async () => {
    await grantOriginAlways("https://app.example", {
      providerId: "ollama",
      model: "llava",
      imageInput: true,
    });
    expect(
      (await getSettings()).allowedOrigins["https://app.example"]
    ).toMatchObject({
      imageInput: true,
    });
    expect(
      (await getSettings()).allowedOrigins["https://app.example"]
    ).not.toHaveProperty("imageOutput");

    await grantOriginAlways("https://app.example", {
      providerId: "ollama",
      model: "llava",
    });
    expect(
      (await getSettings()).allowedOrigins["https://app.example"]
    ).toEqual({
      allowedAt: expect.any(Number),
      providerId: "ollama",
      model: "llava",
    });
  });
});

describe("listAllowedOrigins / clear scope", () => {
  it("surfaces tools and image scope on listed grants", async () => {
    await grantOriginAlways("https://tools.example", {
      providerId: "openai",
      model: "gpt-4o-mini",
      toolFingerprint: "fn:get_weather|hosted:web_search",
      toolChoiceNone: true,
      imageInput: true,
      imageOutput: true,
    });
    await grantOriginAlways("https://chat.example", {
      providerId: "openai",
      model: "gpt-4o-mini",
    });

    await expect(listAllowedOrigins()).resolves.toEqual([
      {
        origin: "https://chat.example",
        providerId: "openai",
        model: "gpt-4o-mini",
        allowedAt: expect.any(Number),
      },
      {
        origin: "https://tools.example",
        providerId: "openai",
        model: "gpt-4o-mini",
        allowedAt: expect.any(Number),
        toolFingerprint: "fn:get_weather|hosted:web_search",
        toolChoiceNone: true,
        imageInput: true,
        imageOutput: true,
      },
    ]);
  });

  it("clears tools scope while keeping chat and image grants", async () => {
    await grantOriginAlways("https://app.example", {
      providerId: "openai",
      model: "gpt-4o-mini",
      toolFingerprint: "hosted:web_search",
      toolChoiceNone: true,
      imageInput: true,
    });

    await expect(clearOriginToolsScope("https://app.example")).resolves.toBe(
      true
    );
    expect(
      (await getSettings()).allowedOrigins["https://app.example"]
    ).toEqual({
      allowedAt: expect.any(Number),
      providerId: "openai",
      model: "gpt-4o-mini",
      imageInput: true,
    });
    await expect(listAllowedOrigins()).resolves.toEqual([
      {
        origin: "https://app.example",
        providerId: "openai",
        model: "gpt-4o-mini",
        allowedAt: expect.any(Number),
        imageInput: true,
      },
    ]);
  });

  it("clears image scope while keeping chat and tools grants", async () => {
    await grantOriginAlways("https://app.example", {
      providerId: "ollama",
      model: "llava",
      toolFingerprint: "fn:get_weather",
      imageInput: true,
      imageOutput: true,
    });

    await expect(clearOriginImageScope("https://app.example")).resolves.toBe(
      true
    );
    expect(
      (await getSettings()).allowedOrigins["https://app.example"]
    ).toEqual({
      allowedAt: expect.any(Number),
      providerId: "ollama",
      model: "llava",
      toolFingerprint: "fn:get_weather",
    });
  });

  it("returns false when clearing scope for an unknown origin", async () => {
    await expect(clearOriginToolsScope("https://missing.example")).resolves.toBe(
      false
    );
    await expect(clearOriginImageScope("https://missing.example")).resolves.toBe(
      false
    );
  });
});

describe("setOriginProviderModel", () => {
  it("keeps tools and image scopes when only the model changes", async () => {
    await grantOriginAlways("https://app.example", {
      providerId: "openai",
      model: "gpt-4o-mini",
      toolFingerprint: "hosted:web_search",
      toolChoiceNone: true,
      imageInput: true,
      imageOutput: true,
    });

    await expect(
      setOriginProviderModel("https://app.example", {
        providerId: "openai",
        model: "gpt-5.6-luna",
      })
    ).resolves.toBe(true);
    expect(
      (await getSettings()).allowedOrigins["https://app.example"]
    ).toEqual({
      allowedAt: expect.any(Number),
      providerId: "openai",
      model: "gpt-5.6-luna",
      toolFingerprint: "hosted:web_search",
      toolChoiceNone: true,
      imageInput: true,
      imageOutput: true,
    });
  });

  it("keeps tools and image scopes when the provider changes", async () => {
    await grantOriginAlways("https://app.example", {
      providerId: "openai",
      model: "gpt-4o-mini",
      toolFingerprint: "hosted:web_search",
      toolChoiceNone: true,
      imageInput: true,
      imageOutput: true,
    });

    await expect(
      setOriginProviderModel("https://app.example", {
        providerId: "anthropic",
        model: "claude-sonnet-5-5",
      })
    ).resolves.toBe(true);
    expect(
      (await getSettings()).allowedOrigins["https://app.example"]
    ).toEqual({
      allowedAt: expect.any(Number),
      providerId: "anthropic",
      model: "claude-sonnet-5-5",
      toolFingerprint: "hosted:web_search",
      toolChoiceNone: true,
      imageInput: true,
      imageOutput: true,
    });
  });
});

describe("originLastUsed", () => {
  it("stores and reads the last approval choice without granting access", async () => {
    await setOriginLastUsed("https://app.example", {
      providerId: "openrouter",
      model: "openrouter/free",
    });

    await expect(getOriginLastUsed("https://app.example")).resolves.toMatchObject({
      providerId: "openrouter",
      model: "openrouter/free",
    });
    const settings = await getSettings();
    expect(settings.allowedOrigins["https://app.example"]).toBeUndefined();
    expect(settings.originLastUsed["https://app.example"]).toMatchObject({
      providerId: "openrouter",
      model: "openrouter/free",
    });
  });

  it("clears last-used when the origin is blocked", async () => {
    await setOriginLastUsed("https://app.example", {
      providerId: "openai",
      model: "gpt-4o-mini",
    });
    await blockOrigin("https://app.example");

    await expect(getOriginLastUsed("https://app.example")).resolves.toBeNull();
  });
});
