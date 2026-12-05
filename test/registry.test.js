import { beforeEach, describe, expect, it } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import {
  filterProvidersForMethod,
  getDefaultProvider,
  getProvider,
  getProviderAsync,
  listAllProviders,
  listProviders,
  providerSupportsMethod,
  resolveProviderModels,
  resolveProviderVoices,
  resolveTranscriptionMediaTypes,
} from "../src/providers/registry.js";
import { saveCompatEndpoints } from "../src/storage.js";

const chromeMock = installChromeMock();

beforeEach(() => {
  chromeMock.reset();
});

describe("provider registry", () => {
  it("registers the built-in providers", () => {
    const ids = listProviders().map((p) => p.id).sort();
    expect(ids).toEqual([
      "anthropic",
      "gemini",
      "ollama",
      "ollama-cloud",
      "on-device",
      "openai",
      "openrouter",
      "ppq",
    ]);
    expect(getDefaultProvider().id).toBe("openai");
    expect(getProvider("missing")).toBeUndefined();
  });

  it.each([
    ["Firefox", { gecko: {} }],
    ["Safari", { safari: {} }],
  ])("omits the Chrome On-device provider from %s", async (_label, browserSpecific) => {
    chromeMock.setManifest({ browser_specific_settings: browserSpecific });
    expect(listProviders().map((provider) => provider.id)).not.toContain("on-device");
    expect(getProvider("on-device")).toBeUndefined();
    expect(await getProviderAsync("on-device")).toBeUndefined();
  });

  it("omits local Ollama from Safari while keeping Ollama Cloud", async () => {
    chromeMock.setManifest({ browser_specific_settings: { safari: {} } });
    const ids = listProviders().map((provider) => provider.id);
    expect(ids).not.toContain("ollama");
    expect(ids).toContain("ollama-cloud");
    expect(getProvider("ollama")).toBeUndefined();
    expect(await getProviderAsync("ollama")).toBeUndefined();
    expect(await getProviderAsync("ollama-cloud")).toMatchObject({ id: "ollama-cloud" });
  });

  it("includes local Ollama and Ollama Cloud on macOS Safari while omitting On-device", async () => {
    chromeMock.setManifest({
      browser_specific_settings: { safari: {} },
      host_permissions: ["http://localhost/*"],
      optional_host_permissions: ["http://localhost/*", "https://*/*"],
    });
    const ids = listProviders().map((provider) => provider.id);
    expect(ids).toContain("ollama");
    expect(ids).toContain("ollama-cloud");
    expect(ids).not.toContain("on-device");
    expect(getProvider("ollama")).toMatchObject({ id: "ollama" });
    expect(await getProviderAsync("ollama")).toMatchObject({ id: "ollama" });
    expect(getProvider("on-device")).toBeUndefined();
  });

  it("merges saved compat endpoints into listAllProviders", async () => {
    await saveCompatEndpoints([
      {
        id: "compat:lm",
        name: "LM Studio",
        baseUrl: "http://127.0.0.1:1234/v1",
      },
    ]);
    const all = await listAllProviders();
    const ids = all.map((p) => p.id);
    expect(ids).toContain("openai");
    expect(ids).toContain("compat:lm");
    const compat = await getProviderAsync("compat:lm");
    expect(compat?.label).toContain("LM Studio");
    expect(getProvider("compat:lm")).toBeUndefined();
  });

  it("still returns built-ins when settings fail to load", async () => {
    const originalGet = globalThis.chrome.storage.local.get;
    globalThis.chrome.storage.local.get = async () => {
      throw new Error("storage unavailable");
    };
    try {
      const all = await listAllProviders();
      expect(all.map((p) => p.id).sort()).toEqual([
        "anthropic",
        "gemini",
        "ollama",
        "ollama-cloud",
        "on-device",
        "openai",
        "openrouter",
        "ppq",
      ]);
    } finally {
      globalThis.chrome.storage.local.get = originalGet;
    }
  });

  it("resolves static OpenAI models as ModelInfo entries", async () => {
    const openai = getProvider("openai");
    expect(openai).toBeDefined();
    expect(openai.defaultModel).toBe("gpt-6-luna");
    const models = await resolveProviderModels(openai);
    expect(models).toEqual([
      { id: "gpt-6.2-astra" },
      { id: "gpt-6.2-sol" },
      { id: "gpt-6-astra" },
      { id: "gpt-6.1-sol" },
      { id: "gpt-6.1-terra" },
      { id: "gpt-6-luna" },
      { id: "gpt-5-nano" },
    ]);
    expect(models).toEqual(openai.models.map((id) => ({ id })));
  });

  it("exposes OpenRouter with listModels and requiresApiKey", () => {
    const openrouter = getProvider("openrouter");
    expect(openrouter).toBeDefined();
    expect(openrouter.requiresApiKey).toBe(true);
    expect(openrouter.label).toBe("OpenRouter");
    expect(typeof openrouter.listModels).toBe("function");
    expect(openrouter.defaultModel).toBe("openrouter/auto");
  });

  it("registers PPQ with chat/search, decisions, transcription, and MP3 synthesis", () => {
    const ppq = getProvider("ppq");
    expect(ppq).toMatchObject({ id: "ppq", label: "PayPerQ", requiresApiKey: true, defaultModel: "auto", supportsFunctionTools: true, hostedTools: ["web_search"] });
    expect(typeof ppq.listModels).toBe("function");
    expect(providerSupportsMethod(ppq, "decide")).toBe(true);
    expect(ppq.decisions.defaultModel).toBe("typesafe/jev-1.13");
    expect(providerSupportsMethod(ppq, "transcribe")).toBe(true);
    expect(providerSupportsMethod(ppq, "synthesize", { mediaType: "audio/mpeg" })).toBe(true);
    expect(providerSupportsMethod(ppq, "synthesize", { mediaType: "audio/wav" })).toBe(false);
  });

  it("marks OpenAI, OpenRouter, Ollama, Anthropic, and compat endpoints as supporting function tools", async () => {
    expect(getProvider("openai")?.supportsFunctionTools).toBe(true);
    expect(getProvider("openrouter")?.supportsFunctionTools).toBe(true);
    expect(getProvider("ollama")?.supportsFunctionTools).toBe(true);
    expect(getProvider("anthropic")?.supportsFunctionTools).toBe(true);
    expect(getProvider("on-device")?.supportsFunctionTools).toBe(true);
    expect(getProvider("openai")?.hostedTools).toEqual(["web_search"]);
    expect(getProvider("openrouter")?.hostedTools).toEqual(["web_search"]);
    expect(getProvider("ollama")?.hostedTools).toEqual(["web_search"]);
    expect(getProvider("ollama")?.optionalApiKey).toBe(true);
    expect(getProvider("anthropic")?.hostedTools).toEqual(["web_search"]);
    expect(getProvider("on-device")?.hostedTools).toEqual([]);

    await saveCompatEndpoints([
      {
        id: "compat:lm",
        name: "LM Studio",
        baseUrl: "http://127.0.0.1:1234/v1",
      },
    ]);
    const compat = await getProviderAsync("compat:lm");
    expect(compat?.supportsFunctionTools).toBe(true);
    expect(compat?.hostedTools).toEqual([]);
  });

  it("exposes Anthropic with curated models and requiresApiKey", async () => {
    const anthropic = getProvider("anthropic");
    expect(anthropic).toBeDefined();
    expect(anthropic.requiresApiKey).toBe(true);
    expect(anthropic.label).toBe("Anthropic");
    expect(anthropic.defaultModel).toBe("claude-sonnet-5-5");
    expect(typeof anthropic.listModels).toBe("undefined");
    const models = await resolveProviderModels(anthropic);
    expect(models).toEqual([
      { id: "claude-fable-5-2" },
      { id: "claude-fable-5-1" },
      { id: "claude-fable-5" },
      { id: "claude-opus-5-5" },
      { id: "claude-opus-5" },
      { id: "claude-sonnet-5-5" },
      { id: "claude-sonnet-5" },
      { id: "claude-haiku-5-5" },
    ]);
  });
});

describe("operation-scoped provider capabilities", () => {
  const streamChat = async () => ({
    model: "chat-model",
    message: { role: "assistant", content: "" },
  });
  const transcribe = async () => ({
    model: "stt-model",
    transcript: { text: "" },
  });
  const synthesize = async () => ({
    model: "tts-model",
    audio: { mediaType: "audio/mpeg", byteLength: 1 },
  });

  it("does not advertise partial or chat-only speech adapters", () => {
    const chatOnly = { id: "chat", streamChat };
    const descriptorOnly = {
      id: "descriptor",
      streamChat,
      transcription: {
        defaultModel: "stt-model",
        acceptedMediaTypes: ["audio/wav"],
      },
    };
    const methodOnly = { id: "method", streamChat, transcribe };

    expect(providerSupportsMethod(chatOnly, "chat")).toBe(true);
    expect(providerSupportsMethod(chatOnly, "transcribe")).toBe(false);
    expect(providerSupportsMethod(descriptorOnly, "transcribe")).toBe(false);
    expect(providerSupportsMethod(methodOnly, "transcribe")).toBe(false);
    expect(
      filterProvidersForMethod(listProviders(), "transcribe").map(
        (provider) => provider.id
      )
    ).toEqual(["openai", "gemini", "openrouter", "ppq", "ollama", "ollama-cloud"]);
    expect(
      filterProvidersForMethod(listProviders(), "synthesize").map(
        (provider) => provider.id
      )
    ).toEqual(["openai", "gemini", "openrouter", "ppq", "ollama", "ollama-cloud"]);
  });

  it("filters synthesis routes by exact output type without assuming MP3 on WAV-only providers", () => {
    const all = listProviders();
    expect(filterProvidersForMethod(all, "synthesize", { mediaType: "audio/wav" }).map((p) => p.id))
      .toEqual(["openai", "gemini", "ollama", "ollama-cloud"]);
    expect(filterProvidersForMethod(all, "synthesize", { mediaType: "audio/mpeg" }).map((p) => p.id))
      .toEqual(["openai", "openrouter", "ppq"]);
    expect(filterProvidersForMethod(all, "synthesize", { mediaType: "audio/wave" })).toEqual([]);
    expect(providerSupportsMethod({ synthesis: { outputMediaTypes: [] }, synthesize }, "synthesize"))
      .toBe(false);
  });

  it("filters transcription providers by normalized declared media type", () => {
    const wav = {
      id: "wav",
      streamChat,
      transcribe,
      transcription: {
        defaultModel: "stt-model",
        models: ["stt-model"],
        acceptedMediaTypes: ["audio/x-wav", "video/mp4"],
      },
    };
    const mp3 = {
      id: "mp3",
      streamChat,
      transcribe,
      transcription: {
        defaultModel: "stt-model",
        models: ["stt-model"],
        acceptedMediaTypes: ["audio/mpeg"],
      },
    };

    expect(
      filterProvidersForMethod([wav, mp3], "transcribe", {
        mediaType: "audio/wav; codecs=1",
      }).map((provider) => provider.id)
    ).toEqual(["wav"]);
    expect(
      filterProvidersForMethod([wav, mp3], "transcribe", {
        mediaType: "video/mp4",
      }).map((provider) => provider.id)
    ).toEqual(["wav"]);
    expect(
      filterProvidersForMethod([wav, mp3], "transcribe", {
        mediaType: "audio/ogg",
      })
    ).toEqual([]);
  });

  it("resolves operation models and synthesis voices independently", async () => {
    const provider = {
      id: "speech",
      streamChat,
      models: ["chat-model"],
      transcribe,
      transcription: {
        defaultModel: "stt-default",
        models: [{ id: "stt-model", label: "Transcriber" }],
        acceptedMediaTypes: ["audio/wav"],
      },
      synthesize,
      synthesis: {
        defaultModel: "tts-default",
        defaultVoice: "alloy",
        models: ["tts-model"],
        voices: ["alloy", { id: "coral", label: "Coral" }],
        outputMediaTypes: ["audio/mpeg"],
      },
    };

    expect(await resolveProviderModels(provider)).toEqual([
      { id: "chat-model" },
    ]);
    expect(
      await resolveProviderModels(provider, { method: "transcribe" })
    ).toEqual([{ id: "stt-model", label: "Transcriber" }]);
    expect(
      await resolveProviderModels(provider, { method: "synthesize" })
    ).toEqual([{ id: "tts-model" }]);
    expect(await resolveProviderVoices(provider)).toEqual([
      { id: "alloy" },
      { id: "coral", label: "Coral" },
    ]);
    expect(
      providerSupportsMethod(provider, "synthesize", {
        mediaType: "audio/mpeg",
      })
    ).toBe(true);
  });

  it("intersects model-probed transcription MIME types with the descriptor", async () => {
    const provider = {
      id: "probed",
      streamChat,
      transcribe,
      transcription: {
        defaultModel: "stt-model",
        acceptedMediaTypes: ["audio/wav", "video/mp4"],
        async listAcceptedMediaTypesForModel() {
          return ["audio/x-wav", "audio/mpeg"];
        },
      },
    };

    expect(
      await resolveTranscriptionMediaTypes(provider, { model: "stt-model" })
    ).toEqual(["audio/wav"]);
  });

  it("filters transcription model catalogs by the requested media type", async () => {
    const provider = {
      id: "model-gated",
      streamChat,
      transcribe,
      transcription: {
        defaultModel: "wav-only",
        models: ["wav-only", "wav-and-mp3"],
        acceptedMediaTypes: ["audio/wav", "audio/mpeg"],
        async listAcceptedMediaTypesForModel({ model }) {
          return model === "wav-and-mp3"
            ? ["audio/wav", "audio/mpeg"]
            : ["audio/wav"];
        },
      },
    };

    expect(
      await resolveProviderModels(provider, {
        method: "transcribe",
        mediaType: "audio/mp3",
      })
    ).toEqual([{ id: "wav-and-mp3" }]);
    expect(
      await resolveProviderModels(provider, {
        method: "transcribe",
        mediaType: "audio/x-wav",
      })
    ).toEqual([{ id: "wav-only" }, { id: "wav-and-mp3" }]);
  });
});
