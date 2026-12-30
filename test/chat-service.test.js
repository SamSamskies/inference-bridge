import { beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";

let storage, service, provider;
const request = () => ({ providerId: "openai", model: "gpt-5-nano", messages: [{ role: "user", content: "Hi" }], signal: new AbortController().signal, onDelta: vi.fn(), onReasoningDelta: vi.fn() });
beforeEach(async () => {
  vi.resetModules(); installChromeMock();
  chrome.permissions = { contains: vi.fn(async () => true) };
  storage = await import("../src/storage.js");
  ({ streamConfiguredChat: service } = await import("../src/chat-service.js"));
  ({ openaiProvider: provider } = await import("../src/providers/openai.js"));
  provider.streamChat = vi.fn(async (args) => { args.onDelta("ok"); return { model: args.model, message: { role: "assistant", content: "ok" } }; });
  await storage.saveSettings({ apiKeys: { openai: "private-test-key" }, chatReasoningEffort: "high" });
});

describe("configured chat service", () => {
  it("reuses saved credentials, reasoning settings, and hosted search without website grants", async () => {
    const args = request(); await service({ ...args, webSearch: true });
    expect(provider.streamChat).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "private-test-key", model: args.model, tools: [{ type: "web_search" }], options: { reasoningEffort: "high" } }));
    expect(args.onDelta).toHaveBeenCalledWith("ok");
    expect((await storage.getSettings()).allowedOrigins).toEqual({});
    expect((await storage.getSettings()).originLastUsed).toEqual({});
  });
  it("preserves image parts and checks model capabilities", async () => {
    const args = request(); args.messages[0].content = [{ type: "text", text: "Look" }, { type: "image", mediaType: "image/png", data: "aGVsbG8=" }];
    await service(args);
    expect(provider.streamChat.mock.calls[0][0].messages).toEqual(args.messages);
    const probe = vi.spyOn(provider, "getModelCapabilities").mockResolvedValue({ imageInput: false, imageOutput: false });
    await expect(service(args)).rejects.toThrow("Image input");
    probe.mockRestore();
  });
  it("fails on missing keys, unknown providers, invalid input, and missing models", async () => {
    await storage.saveSettings({ apiKeys: { openai: "" } });
    await expect(service(request())).rejects.toThrow("API key");
    await expect(service({ ...request(), providerId: "removed" })).rejects.toThrow("removed");
    await expect(service({ ...request(), messages: [] })).rejects.toThrow("non-empty");
    await expect(service({ ...request(), model: "" })).rejects.toThrow("Choose a model");
    expect(provider.streamChat).not.toHaveBeenCalled();
  });
  it("checks compatibility endpoint host access before sending any messages", async () => {
    await storage.saveCompatEndpoints([{ id: "compat:test", name: "Local", baseUrl: "http://localhost:8080/v1" }]);
    chrome.permissions.contains.mockResolvedValue(false);
    await expect(service({ ...request(), providerId: "compat:test" })).rejects.toThrow("Restore host access");
    expect(provider.streamChat).not.toHaveBeenCalled();
  });
  it("does not silently ignore hosted search for incompatible providers", async () => {
    await storage.saveCompatEndpoints([{ id: "compat:test", name: "Local", baseUrl: "http://localhost:8080/v1" }]);
    await expect(service({ ...request(), providerId: "compat:test", webSearch: true })).rejects.toThrow(/search/i);
    expect(provider.streamChat).not.toHaveBeenCalled();
  });
  it("forwards output.images when the selected model supports image output", async () => {
    const args = request();
    args.messages[0].content = [{ type: "text", text: "Edit this" }, { type: "image", mediaType: "image/png", data: "aGVsbG8=" }];
    const probe = vi.spyOn(provider, "getModelCapabilities").mockResolvedValue({ imageInput: true, imageOutput: true });
    await service({ ...args, webSearch: true, imageOutput: true });
    expect(provider.streamChat).toHaveBeenCalledWith(expect.objectContaining({
      model: args.model,
      tools: [{ type: "web_search" }],
      output: { images: true },
      messages: args.messages,
    }));
    probe.mockRestore();
  });
  it.each([false, null])("rejects imageOutput when model capability is %s", async (imageOutput) => {
    const probe = vi.spyOn(provider, "getModelCapabilities").mockResolvedValue({ imageInput: true, imageOutput });
    await expect(service({ ...request(), imageOutput: true })).rejects.toThrow("Image output");
    expect(provider.streamChat).not.toHaveBeenCalled();
    probe.mockRestore();
  });
  it("uses global chatReasoningEffort when per-chat reasoningEffort is omitted or global", async () => {
    await service(request());
    expect(provider.streamChat.mock.calls[0][0].options).toEqual({ reasoningEffort: "high" });
    await service({ ...request(), reasoningEffort: "global" });
    expect(provider.streamChat.mock.calls[1][0].options).toEqual({ reasoningEffort: "high" });
    await storage.saveSettings({ chatReasoningEffort: "page" });
    await service({ ...request(), reasoningEffort: "global" });
    expect(provider.streamChat.mock.calls[2][0].options).toBeUndefined();
  });
  it.each(["auto", "none", "low", "medium", "high", "xhigh"])("overrides global reasoning setting with per-chat reasoningEffort %s", async (reasoningEffort) => {
    await service({ ...request(), reasoningEffort });
    expect(provider.streamChat).toHaveBeenCalledWith(expect.objectContaining({
      options: { reasoningEffort },
    }));
  });
  it.each(["extreme", "page", "", null])("rejects invalid per-chat reasoningEffort %j", async (reasoningEffort) => {
    await expect(service({ ...request(), reasoningEffort })).rejects.toThrow(/reasoningEffort/);
    expect(provider.streamChat).not.toHaveBeenCalled();
  });
  it("keeps provider reasoningEffort mapping and auto omission consistent", async () => {
    const fetchMock = vi.fn(async () => new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ model: "gpt-5", choices: [{ delta: { content: "ok" } }] })}\n\n`));
          controller.close();
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } }
    ));
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
    installChromeMock();
    chrome.permissions = { contains: vi.fn(async () => true) };
    storage = await import("../src/storage.js");
    ({ streamConfiguredChat: service } = await import("../src/chat-service.js"));
    await storage.saveSettings({ apiKeys: { openai: "private-test-key" }, chatReasoningEffort: "high" });
    await service({ ...request(), model: "gpt-5", reasoningEffort: "none" });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reasoning_effort).toBe("minimal");
    await service({ ...request(), model: "gpt-5", reasoningEffort: "auto" });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).not.toHaveProperty("reasoning_effort");
    vi.unstubAllGlobals();
  });
});

describe("configured chat service assistant image replay", () => {
  const imageHistory = [
    { role: "user", content: "Draw a lighthouse" },
    {
      role: "assistant",
      content: [
        { type: "text", text: "Here it is." },
        { type: "image", mediaType: "image/png", data: "aGVsbG8=" },
      ],
    },
    { role: "user", content: "Describe the image" },
  ];

  function sse(events) {
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")));
          controller.close();
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } }
    );
  }

  beforeEach(async () => {
    vi.resetModules();
    installChromeMock();
    chrome.permissions = { contains: vi.fn(async () => true) };
    storage = await import("../src/storage.js");
    ({ streamConfiguredChat: service } = await import("../src/chat-service.js"));
    await storage.saveSettings({
      apiKeys: {
        openai: "private-openai-key",
        anthropic: "private-anthropic-key",
        gemini: "private-gemini-key",
      },
    });
  });

  it("replays assistant images on user turns for OpenAI Responses (imageOutput: true)", async () => {
    const fetchMock = vi.fn(async () =>
      sse([
        { type: "response.output_text.delta", delta: "A lighthouse." },
        { type: "response.completed", response: { model: "gpt-6-luna" } },
      ])
    );
    vi.stubGlobal("fetch", fetchMock);
    await service({
      providerId: "openai",
      model: "gpt-6-luna",
      messages: imageHistory,
      imageOutput: true,
      signal: new AbortController().signal,
      onDelta: vi.fn(),
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    const body = JSON.parse(init.body);
    expect(body.input).toEqual([
      { role: "user", content: "Draw a lighthouse" },
      { role: "assistant", content: "Here it is." },
      {
        role: "user",
        content: [
          { type: "input_text", text: "Generated image from the previous assistant turn:\n" },
          { type: "input_image", image_url: "data:image/png;base64,aGVsbG8=" },
          { type: "input_text", text: "Describe the image" },
        ],
      },
    ]);
    vi.unstubAllGlobals();
  });

  it("replays assistant images on user turns for OpenAI Chat Completions (imageOutput: false)", async () => {
    const fetchMock = vi.fn(async () =>
      sse([{ model: "gpt-6-luna", choices: [{ delta: { content: "A lighthouse." } }] }])
    );
    vi.stubGlobal("fetch", fetchMock);
    await service({
      providerId: "openai",
      model: "gpt-6-luna",
      messages: imageHistory,
      imageOutput: false,
      signal: new AbortController().signal,
      onDelta: vi.fn(),
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body.messages).toEqual([
      { role: "user", content: "Draw a lighthouse" },
      { role: "assistant", content: "Here it is." },
      {
        role: "user",
        content: [
          { type: "text", text: "Generated image from the previous assistant turn:\n" },
          { type: "image_url", image_url: { url: "data:image/png;base64,aGVsbG8=" } },
          { type: "text", text: "Describe the image" },
        ],
      },
    ]);
    vi.unstubAllGlobals();
  });

  it("replays assistant images on user turns when switching the chat to Anthropic", async () => {
    const fetchMock = vi.fn(async () =>
      sse([
        { type: "message_start", message: { model: "claude-sonnet-5-6" } },
        { type: "content_block_delta", delta: { type: "text_delta", text: "A lighthouse." } },
        { type: "message_stop" },
      ])
    );
    vi.stubGlobal("fetch", fetchMock);
    await service({
      providerId: "anthropic",
      model: "claude-sonnet-5-6",
      messages: imageHistory,
      imageOutput: false,
      signal: new AbortController().signal,
      onDelta: vi.fn(),
    });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const body = JSON.parse(init.body);
    expect(body.messages).toEqual([
      { role: "user", content: "Draw a lighthouse" },
      { role: "assistant", content: "Here it is." },
      {
        role: "user",
        content: [
          { type: "text", text: "Generated image from the previous assistant turn:\n" },
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: "aGVsbG8=" },
          },
          { type: "text", text: "Describe the image" },
        ],
      },
    ]);
    vi.unstubAllGlobals();
  });

  it("replays uncached assistant images on user_input turns for Gemini image generation", async () => {
    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes("/v1beta/models/")) {
        return Response.json({
          name: "models/gemini-nano-banana-3",
          supportedGenerationMethods: ["generateContent"],
        });
      }
      return sse([
        { event_type: "step.start", index: 0, step: { type: "model_output" } },
        { event_type: "step.delta", index: 0, delta: { type: "text", text: "Updated." } },
        {
          event_type: "interaction.completed",
          interaction: { status: "completed", model: "gemini-nano-banana-3" },
        },
      ]);
    });
    vi.stubGlobal("fetch", fetchMock);
    await service({
      providerId: "gemini",
      model: "gemini-nano-banana-3",
      messages: imageHistory,
      imageOutput: true,
      signal: new AbortController().signal,
      onDelta: vi.fn(),
    });
    const interactionCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/v1beta/interactions")
    );
    expect(interactionCall).toBeDefined();
    const body = JSON.parse(interactionCall[1].body);
    expect(body.input).toEqual([
      { type: "user_input", content: [{ type: "text", text: "Draw a lighthouse" }] },
      { type: "model_output", content: [{ type: "text", text: "Here it is." }] },
      {
        type: "user_input",
        content: [
          { type: "text", text: "Generated image from the previous assistant turn:\n" },
          { type: "image", data: "aGVsbG8=", mime_type: "image/png" },
          { type: "text", text: "Describe the image" },
        ],
      },
    ]);
    vi.unstubAllGlobals();
  });
});
