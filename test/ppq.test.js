import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOpenAICompatProvider } from "../src/providers/openai-compat.js";

let provider, listModels;
beforeEach(async () => {
  vi.resetModules();
  const ppq = await import("../src/providers/ppq.js");
  provider = ppq.ppqProvider;
  listModels = ppq.listPPQModels;
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const fn = { type: "function", function: { name: "weather", parameters: { type: "object" } } };
const search = { type: "web_search" };
const args = (extra = {}) => ({
  apiKey: "private-ppq-key", model: "auto", messages: [{ role: "user", content: "Hello" }],
  signal: new AbortController().signal, onDelta: vi.fn(), ...extra,
});
const sse = (...events) => new Response(events.map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`).join("") + "data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
const chatResponse = () => sse({ model: "resolved-model", choices: [{ delta: { content: "Hello", reasoning_content: "Thinking" } }], usage: { prompt_tokens: 2, completion_tokens: 3 } });

describe("PPQ chat catalog", () => {
  it("uses public discovery, sorts/deduplicates aliases, scopes image-output models, and keeps non-chat methods separate", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [
      { id: "z/model", type: "chat", name: "Z model", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } },
      { id: "auto", type: "chat", name: "Auto" }, { id: "auto", name: "Auto" },
      { id: "typesafe/jev-1.13", type: "decisions" }, { id: "~typesafe/jev-latest" },
      { id: "nova-3", type: "transcription" }, { id: "deepgram_aura_2", type: "tts" },
      { id: "google/gemini-nano-banana-3", type: "chat", name: "Nano Banana 3", architecture: { input_modalities: ["image", "text"], output_modalities: ["image", "text"] } },
      { id: "router/latest", type: "chat", name: "Router Latest", architecture: { tokenizer: "Router", input_modalities: ["text", "image"], output_modalities: ["text", "image"] } },
      { id: "image-only", architecture: { output_modalities: ["image"] } },
      { id: "model:online" }, { id: "" }, {}, null,
    ] })));
    const signal = new AbortController().signal;
    expect(await listModels({ signal, apiKey: "must-not-send" })).toEqual([
      { id: "auto", label: "Auto" },
      { id: "router/latest", label: "Router Latest", inputModalities: ["text", "image"], outputModalities: ["text", "image"] },
      { id: "z/model", label: "Z model", inputModalities: ["text", "image"], outputModalities: ["text"] },
    ]);
    expect(fetch).toHaveBeenCalledExactlyOnceWith("https://api.ppq.ai/v1/models", { signal });
    expect(await listModels({ signal, imageOutput: true })).toEqual([
      { id: "google/gemini-nano-banana-3", label: "Nano Banana 3", inputModalities: ["image", "text"], outputModalities: ["image", "text"] },
      { id: "image-only", outputModalities: ["image"] },
      { id: "router/latest", label: "Router Latest", inputModalities: ["text", "image"], outputModalities: ["text", "image"] },
    ]);
    expect(await provider.getModelCapabilities({ model: "z/model" })).toEqual({ imageInput: true, imageOutput: false });
    expect(await provider.getModelCapabilities({ model: "auto" })).toEqual({ imageInput: null, imageOutput: null });
    expect(await provider.getModelCapabilities({ model: "google/gemini-nano-banana-3" })).toEqual({ imageInput: true, imageOutput: true });
    expect(await provider.getModelCapabilities({ model: "image-only" })).toEqual({ imageInput: null, imageOutput: true });
  });

  it.each([
    [() => { throw new TypeError("network"); }, "unavailable"],
    [() => new Response("no", { status: 503 }), "unavailable"],
    [() => new Response("no", { status: 401 }), "provider_error"],
    [() => new Response("invalid-json"), "provider_error"],
    [() => Response.json({ models: [] }), "provider_error"],
  ])("reports failed discovery without disabling manual text chat", async (response, code) => {
    vi.stubGlobal("fetch", vi.fn(response));
    await expect(listModels()).rejects.toMatchObject({ name: "InferenceError", code });
    fetch.mockImplementation(chatResponse);
    expect((await provider.streamChat(args({ model: "manual-alias" }))).message.content).toBe("Hello");
  });

  it("expires vision and image-output proof and fails closed after a failed refresh", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: [{ id: "vision", architecture: { input_modalities: ["image"], output_modalities: ["image", "text"] } }] })));
    const now = Date.now();
    const date = vi.spyOn(Date, "now").mockReturnValue(now);
    expect(await provider.getModelCapabilities({ model: "vision" })).toEqual({ imageInput: true, imageOutput: true });
    date.mockReturnValue(now + 60_001);
    fetch.mockRejectedValue(new TypeError("network"));
    await expect(provider.getModelCapabilities({ model: "vision" })).rejects.toMatchObject({ code: "unavailable" });
    fetch.mockResolvedValue(Response.json({ data: [] }));
    expect(await provider.getModelCapabilities({ model: "vision" })).toEqual({ imageInput: null, imageOutput: null });
  });

  it("aborts before discovery and while reading catalog JSON", async () => {
    const controller = new AbortController();
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => { controller.abort(); return { data: [] }; } })));
    await expect(listModels({ signal: controller.signal })).rejects.toMatchObject({ code: "aborted" });
    fetch.mockClear();
    await expect(listModels({ signal: controller.signal })).rejects.toMatchObject({ code: "aborted" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("PPQ chat transport and tools", () => {
  it.each([
    [undefined, undefined, undefined],
    [[search], "auto", [search]],
    [[search], "none", undefined],
    [[fn, search], "auto", [fn, search]],
    [[fn, search], "none", [fn]],
    [[fn], { type: "function", function: { name: "weather" } }, [fn]],
  ])("preserves approved tools and suppresses search with none (%j, %j)", async (tools, toolChoice, expected) => {
    vi.stubGlobal("fetch", vi.fn(chatResponse));
    const onDelta = vi.fn(), onReasoningDelta = vi.fn();
    const input = args({ tools, toolChoice, onDelta, onReasoningDelta, options: { temperature: 0.5 } });
    const result = await provider.streamChat(input);
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("https://api.ppq.ai/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer private-ppq-key");
    expect(init.signal).toBe(input.signal);
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: "auto", messages: input.messages, stream: true, temperature: 0.5 });
    expect(body.tools).toEqual(expected);
    expect(body.tool_choice).toEqual(expected ? toolChoice : undefined);
    expect(body.plugins).toBeUndefined();
    expect(result).toMatchObject({ model: "resolved-model", message: { content: "Hello", reasoning: "Thinking" }, usage: { inputTokens: 2, outputTokens: 3 } });
    expect(onDelta).toHaveBeenCalledWith("Hello");
    expect(onReasoningDelta).toHaveBeenCalledWith("Thinking");
  });

  it("assembles declared streamed function calls mixed with hosted search and round-trips tool results", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sse(
      { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "weather", arguments: '{"city":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"Austin"}' } }] } }] },
    )));
    const first = await provider.streamChat(args({ tools: [search, fn] }));
    expect(first.message.toolCalls).toEqual([{ id: "call_1", type: "function", function: { name: "weather", arguments: '{"city":"Austin"}' } }]);
    fetch.mockImplementation(chatResponse);
    await provider.streamChat(args({ tools: [search, fn], messages: [
      first.message, { role: "tool", toolCallId: "call_1", content: "Sunny" },
    ] }));
    const body = JSON.parse(fetch.mock.calls[1][1].body);
    expect(body.messages[0].tool_calls).toEqual(first.message.toolCalls);
    expect(body.messages[1]).toEqual({ role: "tool", tool_call_id: "call_1", content: "Sunny" });
  });

  it("rejects a server search incorrectly returned as a page-executable function", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sse({ choices: [{ delta: { tool_calls: [{ index: 0, id: "search_1", function: { name: "web_search", arguments: "{}" } }] } }] })));
    await expect(provider.streamChat(args({ tools: [search, fn] }))).rejects.toMatchObject({ code: "provider_error", message: expect.stringContaining("server-side") });
  });

  it.each(["model:online", "model:ONLINE", "model:online:nitro", "model:nitro:online", "typesafe/jev-1.13", "~typesafe/jev-latest", ""])("rejects inappropriate chat model %s before network I/O", async (model) => {
    vi.stubGlobal("fetch", vi.fn());
    expect(() => provider.preflightChat({ model })).toThrow();
    await expect(provider.streamChat(args({ model, toolChoice: "none" }))).rejects.toHaveProperty("code");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("requires an explicit key before any network call and rejects unverified image output before chat", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      data: [
        { id: "auto", type: "chat" },
        { id: "text-only", type: "chat", architecture: { input_modalities: ["text"], output_modalities: ["text"] } },
      ],
    })));
    await expect(provider.streamChat(args({ apiKey: undefined }))).rejects.toMatchObject({ code: "unavailable" });
    expect(fetch).not.toHaveBeenCalled();
    await expect(provider.streamChat(args({ model: "auto", output: { images: true } }))).rejects.toMatchObject({ code: "unavailable" });
    await expect(provider.streamChat(args({ model: "text-only", output: { images: true } }))).rejects.toMatchObject({ code: "unavailable" });
    await expect(provider.streamChat(args({ model: "unknown", output: { images: true } }))).rejects.toMatchObject({ code: "unavailable" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe("https://api.ppq.ai/v1/models");
  });

  it("sends modalities, extracts streamed images, and replays assistant images on follow-up turns", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const dataUrl = `data:image/png;base64,${png}`;
    const fetchMock = vi.fn(async (url) => {
      if (String(url).endsWith("/models")) {
        return Response.json({
          data: [
            {
              id: "google/gemini-nano-banana-3",
              type: "chat",
              architecture: { input_modalities: ["image", "text"], output_modalities: ["image", "text"] },
            },
          ],
        });
      }
      return sse(
        { model: "google/gemini-nano-banana-3", choices: [{ delta: { content: "Here it is" } }] },
        { choices: [{ delta: { images: [{ type: "image_url", image_url: { url: dataUrl } }] } }] },
        { choices: [{ message: { images: [{ type: "image_url", image_url: { url: dataUrl } }] } }] },
      );
    });
    vi.stubGlobal("fetch", fetchMock);
    const onDelta = vi.fn();
    const first = await provider.streamChat(args({
      model: "google/gemini-nano-banana-3",
      output: { images: true },
      onDelta,
    }));
    const [chatUrl, firstInit] = fetchMock.mock.calls[1];
    expect(chatUrl).toBe("https://api.ppq.ai/chat/completions");
    expect(JSON.parse(firstInit.body).modalities).toEqual(["image", "text"]);
    expect(onDelta).toHaveBeenCalledWith("Here it is");
    expect(first.message.content).toEqual([
      { type: "text", text: "Here it is" },
      { type: "image", mediaType: "image/png", data: png },
    ]);

    await provider.streamChat(args({
      model: "google/gemini-nano-banana-3",
      output: { images: true },
      messages: [
        { role: "user", content: "Draw a red dot" },
        first.message,
        { role: "user", content: "Make it blue" },
      ],
    }));
    const followUpBody = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(followUpBody.modalities).toEqual(["image", "text"]);
    expect(followUpBody.messages[1]).toEqual({ role: "assistant", content: "Here it is" });
    expect(followUpBody.messages[2].role).toBe("user");
    expect(followUpBody.messages[2].content).toEqual([
      { type: "text", text: "Generated image from the previous assistant turn:\n" },
      { type: "image_url", image_url: { url: dataUrl } },
      { type: "text", text: "Make it blue" },
    ]);
  });

  it("sends image-only modalities, omits modalities for plain chat, and enforces combined image input/output", async () => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const dataUrl = `data:image/png;base64,${png}`;
    const fetchMock = vi.fn(async (url) => {
      if (String(url).endsWith("/models")) {
        return Response.json({
          data: [
            {
              id: "image-only",
              type: "chat",
              architecture: { input_modalities: ["text"], output_modalities: ["image"] },
            },
          ],
        });
      }
      return sse(
        { choices: [{ delta: { content: "Hi" } }] },
        { choices: [{ delta: { images: [{ type: "image_url", image_url: { url: dataUrl } }] } }] },
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const imageResult = await provider.streamChat(args({ model: "image-only", output: { images: true } }));
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).modalities).toEqual(["image"]);
    expect(imageResult.message.content).toEqual([
      { type: "text", text: "Hi" },
      { type: "image", mediaType: "image/png", data: png },
    ]);

    const plainResult = await provider.streamChat(args({ model: "image-only" }));
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).not.toHaveProperty("modalities");
    expect(plainResult.message.content).toBe("Hi");

    await expect(provider.streamChat(args({
      model: "image-only",
      messages: [{ role: "user", content: [{ type: "image", mediaType: "image/png", data: png }] }],
      output: { images: true },
    }))).rejects.toMatchObject({ code: "unavailable" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("fails closed for image output when catalog discovery fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("network"); }));
    await expect(provider.streamChat(args({ model: "google/gemini-nano-banana-3", output: { images: true } }))).rejects.toMatchObject({ code: "unavailable" });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe("https://api.ppq.ai/v1/models");
  });

  it("maps verified vision input and blocks unknown vision models", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url) => url.endsWith("/models")
      ? Response.json({ data: [{ id: "vision", architecture: { input_modalities: ["image"] } }] }) : chatResponse()));
    const messages = [{ role: "user", content: [{ type: "image", mediaType: "image/png", data: "YQ==" }] }];
    await provider.streamChat(args({ model: "vision", messages }));
    expect(JSON.parse(fetch.mock.calls[1][1].body).messages[0].content).toEqual([{ type: "image_url", image_url: { url: "data:image/png;base64,YQ==" } }]);
    await expect(provider.streamChat(args({ model: "unknown", messages }))).rejects.toMatchObject({ code: "unavailable" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([401, 402, 422, 429, 503])("sanitizes actionable HTTP %s errors without retrying or dropping search", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "denied private-ppq-key", debug: "hidden" } }, { status })));
    await expect(provider.streamChat(args({ tools: [search] }))).rejects.toMatchObject({
      code: status >= 500 ? "unavailable" : "provider_error",
      message: expect.stringContaining("[redacted]"),
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetch.mock.calls[0][1].body).tools).toEqual([search]);
  });

  it("keeps generic PPQ compat endpoints fail-closed for hosted search", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const compat = createOpenAICompatProvider({ id: "compat:ppq", name: "Old PPQ", baseUrl: "https://api.ppq.ai/v1" });
    await expect(compat.streamChat(args({ tools: [search] }))).rejects.toMatchObject({ code: "unavailable" });
    expect(fetch).not.toHaveBeenCalled();
  });
});
