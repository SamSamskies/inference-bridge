import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isOpenRouterBatchModel,
  listOpenRouterModels,
  openrouterModelModalities,
  openrouterProvider,
  resetOpenRouterModalitiesCache,
} from "../src/providers/openrouter.js";
import { resolveProviderModels } from "../src/providers/registry.js";

/**
 * @param {string} text
 * @param {number} [status]
 * @param {Record<string, string>} [headers]
 */
function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

/**
 * @param {string} text
 * @param {number} [status]
 */
function sseResponse(text, status = 200) {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

afterEach(() => {
  resetOpenRouterModalitiesCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("listOpenRouterModels", () => {
  it("maps id and name, sorts by id, and includes router entries", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          data: [
            { id: "openrouter/pareto-code", name: "Pareto Code Router" },
            { id: "anthropic/claude-opus-5", name: "Anthropic: Claude Opus 5" },
            { id: "openrouter/free", name: "Free Models Router" },
            { id: "z-last/model" },
          ],
        })
      )
    );

    const models = await listOpenRouterModels();
    expect(models.map((m) => m.id)).toEqual([
      "anthropic/claude-opus-5",
      "openrouter/free",
      "openrouter/pareto-code",
      "z-last/model",
    ]);
    expect(models).toContainEqual({
      id: "openrouter/free",
      label: "Free Models Router",
    });
    expect(models).toContainEqual({
      id: "openrouter/pareto-code",
      label: "Pareto Code Router",
    });
    expect(models.find((m) => m.id === "z-last/model")).toEqual({
      id: "z-last/model",
    });
  });

  it("omits :batch catalog entries (Batch API-only)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          data: [
            { id: "openai/gpt-5.6-luna", name: "OpenAI: GPT-5.6 Luna" },
            {
              id: "openai/gpt-5.6-luna:batch",
              name: "OpenAI: GPT-5.6 Luna (batch)",
            },
            { id: "openrouter/free", name: "Free Models Router" },
          ],
        })
      )
    );

    const models = await listOpenRouterModels();
    expect(models.map((m) => m.id)).toEqual([
      "openai/gpt-5.6-luna",
      "openrouter/free",
    ]);
  });

  it("throws unavailable on network failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );
    await expect(listOpenRouterModels()).rejects.toMatchObject({
      name: "InferenceError",
      code: "unavailable",
    });
  });

  it("throws provider_error on invalid JSON", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not-json", { status: 200 }))
    );
    await expect(listOpenRouterModels()).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
    });
  });

  it("throws unavailable on 5xx listing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: { message: "down" } }, 503))
    );
    await expect(listOpenRouterModels()).rejects.toMatchObject({
      name: "InferenceError",
      code: "unavailable",
    });
  });
});

describe("isOpenRouterBatchModel", () => {
  it("detects :batch suffix only", () => {
    expect(isOpenRouterBatchModel("openai/gpt-5.6-luna:batch")).toBe(true);
    expect(isOpenRouterBatchModel("openai/gpt-5.6-luna")).toBe(false);
    expect(isOpenRouterBatchModel("openai/gpt-4:free")).toBe(false);
    expect(isOpenRouterBatchModel("")).toBe(false);
  });
});

describe("openrouterProvider.streamChat", () => {
  it("rejects :batch models before calling chat completions", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      openrouterProvider.streamChat({
        apiKey: "sk-or-test",
        model: "openai/gpt-5.6-luna:batch",
        messages: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "invalid_request",
      message: expect.stringContaining("openai/gpt-5.6-luna"),
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("streams deltas, ignores keep-alive comments, and maps usage", async () => {
    const sse = [
      ": OPENROUTER PROCESSING",
      "",
      'data: {"id":"1","model":"openrouter/free","choices":[{"delta":{"content":"Hi"}}]}',
      ": OPENROUTER PROCESSING",
      'data: {"id":"1","model":"anthropic/claude-opus-5","choices":[{"delta":{"content":" there"}}]}',
      'data: {"id":"1","model":"anthropic/claude-opus-5","choices":[{"delta":{}}],"usage":{"prompt_tokens":3,"completion_tokens":2}}',
      "data: [DONE]",
      "",
    ].join("\n");

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => sseResponse(sse))
    );

    /** @type {string[]} */
    const deltas = [];
    const result = await openrouterProvider.streamChat({
      apiKey: "sk-or-test",
      model: "openrouter/free",
      messages: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onDelta: (c) => deltas.push(c),
    });

    expect(deltas).toEqual(["Hi", " there"]);
    // Router slug resolves to the underlying model reported in later chunks.
    expect(result.model).toBe("anthropic/claude-opus-5");
    expect(result.message).toEqual({ role: "assistant", content: "Hi there" });
    expect(result.usage).toEqual({ inputTokens: 3, outputTokens: 2 });
  });

  it("throws provider_error on mid-stream error chunks", async () => {
    const sse = [
      'data: {"id":"1","choices":[{"delta":{"content":"partial"}}]}',
      'data: {"id":"1","error":{"code":"server_error","message":"Provider disconnected unexpectedly"},"choices":[{"delta":{"content":""},"finish_reason":"error"}]}',
      "",
    ].join("\n");

    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    await expect(
      openrouterProvider.streamChat({
        apiKey: "sk-or-test",
        model: "openrouter/free",
        messages: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "Provider disconnected unexpectedly",
    });
  });

  it("includes OpenRouter metadata.raw detail in HTTP provider errors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          {
            error: {
              message: "Provider returned error",
              code: 400,
              metadata: {
                provider_name: "Nex AGI",
                raw: JSON.stringify({
                  error: { message: "Failed to extract 1 image(s)" },
                }),
              },
            },
          },
          400
        )
      )
    );

    await expect(
      openrouterProvider.streamChat({
        apiKey: "sk-or-test",
        model: "openrouter/free",
        messages: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message:
        "Provider returned error (Nex AGI): Failed to extract 1 image(s)",
    });
  });

  it("maps 401 and 402 to provider_error", async () => {
    for (const status of [401, 402]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse({ error: { message: `status ${status}` } }, status)
        )
      );
      await expect(
        openrouterProvider.streamChat({
          apiKey: "bad",
          model: "openrouter/free",
          messages: [{ role: "user", content: "hi" }],
          signal: new AbortController().signal,
          onDelta: () => {},
        })
      ).rejects.toMatchObject({
        name: "InferenceError",
        code: "provider_error",
      });
    }
  });

  it("maps 503 to unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ error: { message: "no providers" } }, 503)
      )
    );
    await expect(
      openrouterProvider.streamChat({
        apiKey: "sk-or-test",
        model: "openrouter/free",
        messages: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "unavailable",
      message: "no providers",
    });
  });

  it("maps abort to aborted", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        // Mimic fetch abort when the signal is already aborted.
        if (init?.signal?.aborted) throw err;
        throw err;
      })
    );
    controller.abort();
    await expect(
      openrouterProvider.streamChat({
        apiKey: "sk-or-test",
        model: "openrouter/free",
        messages: [{ role: "user", content: "hi" }],
        signal: controller.signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "aborted",
    });
  });

  it("forwards function tools and maps hosted web_search to openrouter:web_search", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":"{}"}}]}}]}',
          "data: [DONE]",
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await openrouterProvider.streamChat({
      apiKey: "sk-or-test",
      model: "openrouter/auto",
      messages: [{ role: "user", content: "weather?" }],
      tools: [
        { type: "web_search" },
        {
          type: "function",
          function: { name: "get_weather", parameters: { type: "object" } },
        },
      ],
      toolChoice: "auto",
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://openrouter.ai/api/v1/chat/completions"
    );
    expect(body.tools).toEqual([
      { type: "openrouter:web_search" },
      {
        type: "function",
        function: { name: "get_weather", parameters: { type: "object" } },
      },
    ]);
    expect(body.tool_choice).toBe("auto");
    expect(result.message.toolCalls).toEqual([
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: "{}" },
      },
    ]);
  });

  it("sends openrouter:web_search when it is the only tool", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          'data: {"choices":[{"delta":{"content":"ok"}}]}',
          "data: [DONE]",
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await openrouterProvider.streamChat({
      apiKey: "sk-or-test",
      model: "openrouter/auto",
      messages: [{ role: "user", content: "news?" }],
      tools: [{ type: "web_search" }],
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toEqual([{ type: "openrouter:web_search" }]);
    expect(body.tool_choice).toBe("auto");
  });

  it("omits hosted web_search when toolChoice is none", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          'data: {"choices":[{"delta":{"content":"ok"}}]}',
          "data: [DONE]",
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await openrouterProvider.streamChat({
      apiKey: "sk-or-test",
      model: "openrouter/auto",
      messages: [{ role: "user", content: "news?" }],
      tools: [{ type: "web_search" }],
      toolChoice: "none",
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
  });

  it("round-trips assistant toolCalls and tool follow-up messages", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse('data: {"choices":[{"delta":{"content":"72F"}}]}\ndata: [DONE]\n')
    );
    vi.stubGlobal("fetch", fetchMock);

    await openrouterProvider.streamChat({
      apiKey: "sk-or-test",
      model: "openrouter/auto",
      messages: [
        { role: "user", content: "weather in Austin?" },
        {
          role: "assistant",
          content: null,
          toolCalls: [
            {
              id: "call_1",
              type: "function",
              function: {
                name: "get_weather",
                arguments: '{"city":"Austin"}',
              },
            },
          ],
        },
        {
          role: "tool",
          toolCallId: "call_1",
          content: JSON.stringify({ tempF: 72 }),
        },
      ],
      tools: [{ type: "function", function: { name: "get_weather" } }],
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).messages).toEqual([
      { role: "user", content: "weather in Austin?" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: {
              name: "get_weather",
              arguments: '{"city":"Austin"}',
            },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call_1",
        content: '{"tempF":72}',
      },
    ]);
  });

  it("maps options.reasoningEffort to reasoning_effort", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          'data: {"choices":[{"delta":{"content":"ok"}}]}',
          "data: [DONE]",
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await openrouterProvider.streamChat({
      apiKey: "sk-or-test",
      model: "openrouter/auto",
      messages: [{ role: "user", content: "hi" }],
      options: { reasoningEffort: "low" },
      signal: new AbortController().signal,
      onDelta: () => {},
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reasoning_effort).toBe(
      "low"
    );
  });

  it("retries without none when an endpoint requires reasoning", async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.reasoning_effort === "none") {
        return jsonResponse(
          {
            error: {
              message: "Provider returned error",
              metadata: {
                raw: JSON.stringify({
                  error: {
                    message:
                      "Reasoning is mandatory for this endpoint and cannot be disabled.",
                  },
                }),
              },
            },
          },
          400
        );
      }
      return sseResponse(
        [
          'data: {"choices":[{"delta":{"content":"ok"}}]}',
          "data: [DONE]",
          "",
        ].join("\n")
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await openrouterProvider.streamChat({
      apiKey: "sk-or-test",
      model: "example/mandatory-reasoning-model",
      messages: [{ role: "user", content: "hi" }],
      options: { reasoningEffort: "none" },
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    expect(result.message.content).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reasoning_effort).toBe(
      "none"
    );
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).not.toHaveProperty(
      "reasoning_effort"
    );
  });

  it("maps options.temperature to temperature", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          'data: {"choices":[{"delta":{"content":"ok"}}]}',
          "data: [DONE]",
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await openrouterProvider.streamChat({
      apiKey: "sk-or-test",
      model: "openrouter/auto",
      messages: [{ role: "user", content: "hi" }],
      options: { temperature: 1.5 },
      signal: new AbortController().signal,
      onDelta: () => {},
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).temperature).toBe(1.5);
  });

  it("records input/output modalities from the catalog", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          data: [
            {
              id: "google/gemini-2.5-flash-image",
              name: "Gemini 2.5 Flash Image",
              architecture: {
                input_modalities: ["text", "image"],
                output_modalities: ["text", "image"],
              },
            },
            { id: "anthropic/claude-sonnet-4.6" },
          ],
        })
      )
    );
    const models = await listOpenRouterModels();
    expect(models).toEqual([{ id: "anthropic/claude-sonnet-4.6" }]);
    const imageModels = await listOpenRouterModels({ imageOutput: true });
    expect(imageModels).toEqual([
      {
        id: "google/gemini-2.5-flash-image",
        label: "Gemini 2.5 Flash Image",
        inputModalities: ["text", "image"],
        outputModalities: ["text", "image"],
      },
    ]);
  });

  it("sends modalities and returns ImageParts when output.images is set", async () => {
    const png =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const fetchMock = vi.fn(async (url) => {
      if (String(url).includes("/models")) {
        return jsonResponse({
          data: [
            {
              id: "google/gemini-2.5-flash-image",
              architecture: {
                input_modalities: ["text", "image"],
                output_modalities: ["text", "image"],
              },
            },
          ],
        });
      }
      return sseResponse(
        [
          'data: {"choices":[{"delta":{"content":"here"}}]}',
          `data: {"choices":[{"delta":{"images":[{"type":"image_url","image_url":{"url":"${png}"}}]}}]}`,
          "data: [DONE]",
          "",
        ].join("\n")
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await openrouterProvider.streamChat({
      apiKey: "sk-or-test",
      model: "google/gemini-2.5-flash-image",
      messages: [{ role: "user", content: "a red square" }],
      output: { images: true },
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const chatBody = JSON.parse(
      fetchMock.mock.calls.find((c) => String(c[0]).includes("/chat/completions"))[1]
        .body
    );
    expect(chatBody.modalities).toEqual(["image", "text"]);
    expect(result.message.content).toEqual([
      { type: "text", text: "here" },
      {
        type: "image",
        mediaType: "image/png",
        data: png.slice("data:image/png;base64,".length),
      },
    ]);
  });

  it("fail-closes output.images when the catalog model cannot generate images", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        if (String(url).includes("/models")) {
          return jsonResponse({
            data: [
              {
                id: "anthropic/claude-sonnet-4.6",
                architecture: {
                  input_modalities: ["text"],
                  output_modalities: ["text"],
                },
              },
            ],
          });
        }
        throw new Error("chat should not run");
      })
    );
    await expect(
      openrouterProvider.streamChat({
        apiKey: "sk-or-test",
        model: "anthropic/claude-sonnet-4.6",
        messages: [{ role: "user", content: "a red square" }],
        output: { images: true },
        signal: new AbortController().signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "unavailable",
    });
  });

  it("hides image-output models from normal chat lists while still caching their modalities", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          data: [
            {
              id: "black-forest-labs/flux.2-pro",
              architecture: {
                input_modalities: ["text"],
                output_modalities: ["image"],
              },
            },
            {
              id: "google/gemini-2.5-flash-image",
              architecture: {
                input_modalities: ["text", "image"],
                output_modalities: ["text", "image"],
              },
            },
            {
              id: "anthropic/claude-sonnet-4.6",
              architecture: {
                input_modalities: ["text", "image"],
                output_modalities: ["text"],
              },
            },
            {
              id: "openrouter/auto",
              architecture: {
                tokenizer: "Router",
                input_modalities: ["text", "image"],
                output_modalities: ["text", "image"],
              },
            },
            {
              id: "openrouter/auto-beta",
              architecture: {
                tokenizer: "Router",
                input_modalities: ["text", "image"],
                output_modalities: ["text", "image"],
              },
            },
          ],
        })
      )
    );

    const models = await listOpenRouterModels();
    expect(models.map((m) => m.id)).toEqual([
      "anthropic/claude-sonnet-4.6",
      "openrouter/auto",
      "openrouter/auto-beta",
    ]);

    expect(
      await openrouterModelModalities("black-forest-labs/flux.2-pro")
    ).toEqual({
      inputImage: false,
      outputImage: true,
      outputText: false,
    });
    expect(
      await openrouterModelModalities("google/gemini-2.5-flash-image")
    ).toEqual({
      inputImage: true,
      outputImage: true,
      outputText: true,
    });
    expect(
      await openrouterProvider.getModelCapabilities({
        model: "black-forest-labs/flux.2-pro",
      })
    ).toEqual({
      imageInput: false,
      imageOutput: true,
    });
    expect(
      await openrouterProvider.getModelCapabilities({
        model: "google/gemini-2.5-flash-image",
      })
    ).toEqual({
      imageInput: true,
      imageOutput: true,
    });
  });

  it("filters OpenRouter catalog to image-output models when imageOutput is requested", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          data: [
            {
              id: "black-forest-labs/flux.2-pro",
              architecture: {
                input_modalities: ["text"],
                output_modalities: ["image"],
              },
            },
            {
              id: "google/gemini-2.5-flash-image",
              architecture: {
                input_modalities: ["text", "image"],
                output_modalities: ["text", "image"],
              },
            },
            {
              id: "anthropic/claude-sonnet-4.6",
              architecture: {
                input_modalities: ["text", "image"],
                output_modalities: ["text"],
              },
            },
            {
              id: "openrouter/auto",
              architecture: {
                tokenizer: "Router",
                input_modalities: ["text", "image"],
                output_modalities: ["text", "image"],
              },
            },
          ],
        })
      )
    );

    const direct = await listOpenRouterModels({ imageOutput: true });
    expect(direct.map((m) => m.id)).toEqual([
      "black-forest-labs/flux.2-pro",
      "google/gemini-2.5-flash-image",
      "openrouter/auto",
    ]);

    const viaRegistry = await resolveProviderModels(openrouterProvider, {
      imageOutput: true,
    });
    expect(viaRegistry.map((m) => m.id)).toEqual([
      "black-forest-labs/flux.2-pro",
      "google/gemini-2.5-flash-image",
      "openrouter/auto",
    ]);
  });
});
