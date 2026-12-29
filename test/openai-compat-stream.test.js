import { afterEach, describe, expect, it, vi } from "vitest";
import {
  extractOpenAICompatReasoningDelta,
  filterFunctionTools,
  mapMessagesForOpenAICompat,
  streamOpenAICompatChat,
} from "../src/providers/openai-compat-stream.js";

/**
 * @param {unknown} body
 * @param {number} [status]
 */
function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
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

/**
 * SSE body delivered across multiple reader chunks (tests buffer spanning).
 * @param {string[]} chunks
 * @param {number} [status]
 */
function chunkedSseResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  let i = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(encoder.encode(chunks[i++]));
      } else {
        controller.close();
      }
    },
  });
  return new Response(stream, {
    status,
    headers: { "Content-Type": "text/event-stream" },
  });
}

/**
 * @param {Partial<Parameters<typeof streamOpenAICompatChat>[0]>} [overrides]
 */
function baseArgs(overrides = {}) {
  return {
    url: "https://api.example.com/v1/chat/completions",
    apiKey: "sk-test",
    model: "gpt-test",
    messages: [{ role: "user", content: "hi" }],
    signal: new AbortController().signal,
    onDelta: () => {},
    label: "Example",
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("streamOpenAICompatChat", () => {
  it("streams deltas, resolves model, maps usage, and sends auth + stream_options", async () => {
    const sse = [
      'data: {"id":"1","model":"gpt-resolved","choices":[{"delta":{"content":"Hello"}}]}',
      'data: {"id":"1","choices":[{"delta":{"content":"!"}}]}',
      'data: {"id":"1","choices":[{"delta":{}}],"usage":{"prompt_tokens":4,"completion_tokens":2}}',
      "data: [DONE]",
      "",
    ].join("\n");

    const fetchMock = vi.fn(async () => sseResponse(sse));
    vi.stubGlobal("fetch", fetchMock);

    /** @type {string[]} */
    const deltas = [];
    const result = await streamOpenAICompatChat(
      baseArgs({ onDelta: (c) => deltas.push(c) })
    );

    expect(deltas).toEqual(["Hello", "!"]);
    expect(result).toEqual({
      model: "gpt-resolved",
      message: { role: "assistant", content: "Hello!" },
      usage: { inputTokens: 4, outputTokens: 2 },
    });
    expect(result.message).not.toHaveProperty("reasoning");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe("Bearer sk-test");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body)).toEqual({
      model: "gpt-test",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
      stream_options: { include_usage: true },
    });
  });

  it("streams reasoning_content and content separately; omits reasoning when absent", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"reasoning_content":"Let me "}}]}',
      'data: {"choices":[{"delta":{"reasoning_content":"think."}}]}',
      'data: {"choices":[{"delta":{"content":"42"}}]}',
      "data: [DONE]",
      "",
    ].join("\n");
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    /** @type {string[]} */
    const deltas = [];
    /** @type {string[]} */
    const reasoningDeltas = [];
    const result = await streamOpenAICompatChat(
      baseArgs({
        onDelta: (c) => deltas.push(c),
        onReasoningDelta: (c) => reasoningDeltas.push(c),
      })
    );

    expect(reasoningDeltas).toEqual(["Let me ", "think."]);
    expect(deltas).toEqual(["42"]);
    expect(result.message).toEqual({
      role: "assistant",
      content: "42",
      reasoning: "Let me think.",
    });
  });

  it("maps OpenRouter-style delta.reasoning when reasoning_content is absent", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"reasoning":"step1"}}]}',
      'data: {"choices":[{"delta":{"content":"ans"}}]}',
      "data: [DONE]",
      "",
    ].join("\n");
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    /** @type {string[]} */
    const reasoningDeltas = [];
    const result = await streamOpenAICompatChat(
      baseArgs({ onReasoningDelta: (c) => reasoningDeltas.push(c) })
    );

    expect(reasoningDeltas).toEqual(["step1"]);
    expect(result.message.reasoning).toBe("step1");
    expect(result.message.content).toBe("ans");
  });

  it("maps OpenRouter delta.reasoning_details text into reasoning_delta", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","format":"unknown","index":0}]}}]}',
      'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"Let me ","index":0}]}}]}',
      'data: {"choices":[{"delta":{"reasoning_details":[{"type":"reasoning.text","text":"think.","index":0}]}}]}',
      'data: {"choices":[{"delta":{"content":"42"}}]}',
      "data: [DONE]",
      "",
    ].join("\n");
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    /** @type {string[]} */
    const reasoningDeltas = [];
    const result = await streamOpenAICompatChat(
      baseArgs({ onReasoningDelta: (c) => reasoningDeltas.push(c) })
    );

    expect(reasoningDeltas).toEqual(["Let me ", "think."]);
    expect(result.message).toEqual({
      role: "assistant",
      content: "42",
      reasoning: "Let me think.",
    });
  });

  it("prefers reasoning_content over reasoning when both are present", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"reasoning_content":"a","reasoning":"b"}}]}',
      "data: [DONE]",
      "",
    ].join("\n");
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    /** @type {string[]} */
    const reasoningDeltas = [];
    await streamOpenAICompatChat(
      baseArgs({ onReasoningDelta: (c) => reasoningDeltas.push(c) })
    );
    expect(reasoningDeltas).toEqual(["a"]);
  });

  it("strips prior message.reasoning from outbound OpenAI-compat messages", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse('data: {"choices":[{"delta":{"content":"ok"}}]}\ndata: [DONE]\n')
    );
    vi.stubGlobal("fetch", fetchMock);

    await streamOpenAICompatChat(
      baseArgs({
        messages: [
          { role: "user", content: "hi" },
          {
            role: "assistant",
            content: "hello",
            reasoning: "prior thought",
          },
        ],
      })
    );

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).messages).toEqual([
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ]);
  });

  it("omits Authorization when apiKey is absent and merges extraHeaders", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse('data: {"choices":[{"delta":{"content":"x"}}]}\ndata: [DONE]\n')
    );
    vi.stubGlobal("fetch", fetchMock);

    await streamOpenAICompatChat(
      baseArgs({
        apiKey: undefined,
        extraHeaders: { "HTTP-Referer": "https://example.com" },
      })
    );

    const headers = fetchMock.mock.calls[0][1].headers;
    expect(headers.Authorization).toBeUndefined();
    expect(headers["HTTP-Referer"]).toBe("https://example.com");
  });

  it("ignores SSE comments, blank lines, [DONE], and malformed JSON", async () => {
    const sse = [
      ": keep-alive",
      "",
      "data: not-json",
      "data: [DONE]",
      'data: {"choices":[{"delta":{"content":"ok"}}]}',
      "data:",
      "data: [DONE]",
      "",
    ].join("\n");

    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    /** @type {string[]} */
    const deltas = [];
    const result = await streamOpenAICompatChat(
      baseArgs({ onDelta: (c) => deltas.push(c) })
    );

    expect(deltas).toEqual(["ok"]);
    expect(result.message.content).toBe("ok");
  });

  it("reassembles SSE lines split across reader chunks and flushes a final line without newline", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        chunkedSseResponse([
          'data: {"choices":[{"delta":{"content":"par',
          't"}}]}\ndata: {"choices":[{"delta":{"content":"ial"}}]}',
        ])
      )
    );

    /** @type {string[]} */
    const deltas = [];
    const result = await streamOpenAICompatChat(
      baseArgs({ onDelta: (c) => deltas.push(c) })
    );

    expect(deltas).toEqual(["part", "ial"]);
    expect(result.message.content).toBe("partial");
  });

  it("strips trailing CR from SSE lines", async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"cr"}}]}\r\ndata: [DONE]\r\n';
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    /** @type {string[]} */
    const deltas = [];
    await streamOpenAICompatChat(baseArgs({ onDelta: (c) => deltas.push(c) }));
    expect(deltas).toEqual(["cr"]);
  });

  it("throws provider_error on mid-stream error object", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"partial"}}]}',
      'data: {"error":{"message":"upstream failed"}}',
      "",
    ].join("\n");
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    await expect(streamOpenAICompatChat(baseArgs())).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "upstream failed",
    });
  });

  it("includes nested OpenRouter metadata in mid-stream errors", async () => {
    const sse = [
      'data: {"error":{"message":"Provider returned error","metadata":{"provider_name":"Nex AGI","raw":"{\\"error\\":{\\"message\\":\\"image too large\\"}}"}}}',
      "",
    ].join("\n");
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    await expect(streamOpenAICompatChat(baseArgs())).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "Provider returned error (Nex AGI): image too large",
    });
  });

  it("throws provider_error on mid-stream string error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse('data: {"error":"plain failure"}\n')
      )
    );

    await expect(streamOpenAICompatChat(baseArgs())).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "plain failure",
    });
  });

  it("maps HTTP error statuses with defaultMapStatus", async () => {
    const cases = [
      { status: 401, code: "provider_error" },
      { status: 403, code: "provider_error" },
      { status: 429, code: "provider_error" },
      { status: 400, code: "provider_error" },
      { status: 503, code: "unavailable" },
    ];

    for (const { status, code } of cases) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse({ error: { message: `status ${status}` } }, status)
        )
      );
      await expect(streamOpenAICompatChat(baseArgs())).rejects.toMatchObject({
        name: "InferenceError",
        code,
        message: `status ${status}`,
      });
    }
  });

  it("retries once with minimal when the model rejects reasoning_effort none", async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.reasoning_effort === "none") {
        return jsonResponse(
          {
            error: {
              message:
                "Unsupported value: 'none' is not supported with the 'gpt-5-nano' model. Supported values are: 'minimal', 'low', 'medium', and 'high'.",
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

    const result = await streamOpenAICompatChat(
      baseArgs({ options: { reasoningEffort: "none" } })
    );

    expect(result.message.content).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reasoning_effort).toBe(
      "none"
    );
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).reasoning_effort).toBe(
      "minimal"
    );
  });

  it("retries without temperature when the model rejects a non-default value", async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (Object.prototype.hasOwnProperty.call(body, "temperature")) {
        return jsonResponse(
          {
            error: {
              message:
                "Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported.",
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

    const result = await streamOpenAICompatChat(
      baseArgs({ model: "gpt-5-nano", options: { temperature: 0 } })
    );

    expect(result.message.content).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).temperature).toBe(0);
    expect(
      JSON.parse(fetchMock.mock.calls[1][1].body)
    ).not.toHaveProperty("temperature");
  });

  it("does not retry temperature on an unrelated 400", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ error: { message: "status 400" } }, 400)
      )
    );

    await expect(
      streamOpenAICompatChat(
        baseArgs({ model: "gpt-5-nano", options: { temperature: 0 } })
      )
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "status 400",
    });
  });

  it("fixes temperature and reasoning_effort in one retry when both are rejected", async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (
        Object.prototype.hasOwnProperty.call(body, "temperature") ||
        Object.prototype.hasOwnProperty.call(body, "reasoning_effort")
      ) {
        return jsonResponse(
          {
            error: {
              message:
                "Unsupported: temperature is not supported and reasoning_effort is not supported with this model.",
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

    const result = await streamOpenAICompatChat(
      baseArgs({
        options: { reasoningEffort: "none", temperature: 0 },
      })
    );

    expect(result.message.content).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(retryBody).not.toHaveProperty("temperature");
    expect(retryBody).not.toHaveProperty("reasoning_effort");
  });

  it("steps reasoning_effort down more than once", async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.reasoning_effort === "none") {
        return jsonResponse(
          {
            error: {
              message:
                "Unsupported value: 'none' is not supported. Supported values are: 'minimal', 'low', and 'high'.",
            },
          },
          400
        );
      }
      if (body.reasoning_effort === "minimal") {
        return jsonResponse(
          {
            error: {
              message:
                "Unsupported value: 'minimal' is not supported. Supported values are: 'low' and 'high'.",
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

    const result = await streamOpenAICompatChat(
      baseArgs({ options: { reasoningEffort: "none" } })
    );

    expect(result.message.content).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(fetchMock.mock.calls[2][1].body).reasoning_effort).toBe(
      "low"
    );
  });

  it("retries without reasoning_effort when the 400 cannot be parsed", async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (Object.prototype.hasOwnProperty.call(body, "reasoning_effort")) {
        return jsonResponse(
          {
            error: {
              message: "Unsupported value: reasoning_effort is not supported",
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

    await streamOpenAICompatChat(
      baseArgs({ options: { reasoningEffort: "none" } })
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(fetchMock.mock.calls[1][1].body)
    ).not.toHaveProperty("reasoning_effort");
  });

  it("uses custom mapStatus when provided", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ error: { message: "pay up" } }, 402))
    );

    await expect(
      streamOpenAICompatChat(
        baseArgs({
          mapStatus: (status, detail) =>
            status === 402
              ? { code: "provider_error", message: detail }
              : { code: "unavailable", message: detail },
        })
      )
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "pay up",
    });
  });

  it("falls back to label HTTP status when error JSON is missing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 418 }))
    );

    await expect(streamOpenAICompatChat(baseArgs())).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "Example HTTP 418",
    });
  });

  it("maps network failure to unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      })
    );

    await expect(streamOpenAICompatChat(baseArgs())).rejects.toMatchObject({
      name: "InferenceError",
      code: "unavailable",
      message: "Failed to fetch",
    });
  });

  it("maps abort to aborted", async () => {
    const controller = new AbortController();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      })
    );
    controller.abort();

    await expect(
      streamOpenAICompatChat(baseArgs({ signal: controller.signal }))
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "aborted",
    });
  });

  it("throws provider_error when response has no body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 200 }))
    );

    await expect(streamOpenAICompatChat(baseArgs())).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "Example response had no body",
    });
  });
});

describe("extractOpenAICompatReasoningDelta", () => {
  it("reads reasoning_content and reasoning string fields", () => {
    expect(extractOpenAICompatReasoningDelta({ reasoning_content: "a" })).toBe("a");
    expect(extractOpenAICompatReasoningDelta({ reasoning: "b" })).toBe("b");
    expect(extractOpenAICompatReasoningDelta({})).toBe("");
    expect(extractOpenAICompatReasoningDelta(undefined)).toBe("");
  });

  it("reads OpenRouter reasoning_details text and summary; skips empty/encrypted", () => {
    expect(
      extractOpenAICompatReasoningDelta({
        reasoning_details: [
          { type: "reasoning.text", format: "x", index: 0 },
          { type: "reasoning.text", text: "a", index: 0 },
          { type: "reasoning.summary", summary: "b", index: 1 },
          { type: "reasoning.encrypted", data: "secret", index: 2 },
        ],
      })
    ).toBe("ab");
    expect(
      extractOpenAICompatReasoningDelta({
        reasoning_content: "prefer",
        reasoning_details: [{ type: "reasoning.text", text: "ignored" }],
      })
    ).toBe("prefer");
  });
});

describe("mapMessagesForOpenAICompat", () => {
  it("maps role/content and drops reasoning", () => {
    expect(
      mapMessagesForOpenAICompat([
        { role: "assistant", content: "hi", reasoning: "why" },
        { role: "user", content: "ok" },
      ])
    ).toEqual([
      { role: "assistant", content: "hi" },
      { role: "user", content: "ok" },
    ]);
  });

  it("round-trips assistant toolCalls and tool results", () => {
    expect(
      mapMessagesForOpenAICompat([
        {
          role: "assistant",
          content: null,
          toolCalls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "get_weather", arguments: '{"city":"NYC"}' },
            },
          ],
        },
        { role: "tool", toolCallId: "call_1", content: "20" },
      ])
    ).toEqual([
      {
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "get_weather", arguments: '{"city":"NYC"}' },
          },
        ],
      },
      { role: "tool", content: "20", tool_call_id: "call_1" },
    ]);
  });

  it("omits toolCallId from tool messages when absent", () => {
    expect(mapMessagesForOpenAICompat([{ role: "tool", content: "20" }])).toEqual([
      { role: "tool", content: "20" },
    ]);
  });

  it("replays assistant-generated images on the following user turn with plain string assistant content", () => {
    expect(
      mapMessagesForOpenAICompat([
        { role: "user", content: "Draw a cat" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Here it is." },
            { type: "image", mediaType: "image/png", data: "Y2F0" },
          ],
        },
        { role: "user", content: "Describe it" },
      ])
    ).toEqual([
      { role: "user", content: "Draw a cat" },
      { role: "assistant", content: "Here it is." },
      {
        role: "user",
        content: [
          { type: "text", text: "Generated image from the previous assistant turn:\n" },
          { type: "image_url", image_url: { url: "data:image/png;base64,Y2F0" } },
          { type: "text", text: "Describe it" },
        ],
      },
    ]);

    expect(
      mapMessagesForOpenAICompat([
        { role: "user", content: "Draw a cat" },
        {
          role: "assistant",
          content: [{ type: "image", mediaType: "image/png", data: "Y2F0" }],
        },
        { role: "user", content: "Make it orange" },
      ])
    ).toEqual([
      { role: "user", content: "Draw a cat" },
      { role: "assistant", content: "[Generated image]" },
      {
        role: "user",
        content: [
          { type: "text", text: "Generated image from the previous assistant turn:\n" },
          { type: "image_url", image_url: { url: "data:image/png;base64,Y2F0" } },
          { type: "text", text: "Make it orange" },
        ],
      },
    ]);
  });

  it("defers assistant image replay past tool results before merging into the next user turn", () => {
    expect(
      mapMessagesForOpenAICompat([
        { role: "user", content: "Draw and tag" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Generated." },
            { type: "image", mediaType: "image/png", data: "Y2F0" },
          ],
          toolCalls: [
            {
              id: "call_1",
              type: "function",
              function: { name: "tag", arguments: "{}" },
            },
          ],
        },
        { role: "tool", toolCallId: "call_1", content: "ok" },
        { role: "user", content: "What now?" },
      ])
    ).toEqual([
      { role: "user", content: "Draw and tag" },
      {
        role: "assistant",
        content: "Generated.",
        tool_calls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "tag", arguments: "{}" },
          },
        ],
      },
      { role: "tool", content: "ok", tool_call_id: "call_1" },
      {
        role: "user",
        content: [
          { type: "text", text: "Generated image from the previous assistant turn:\n" },
          { type: "image_url", image_url: { url: "data:image/png;base64,Y2F0" } },
          { type: "text", text: "What now?" },
        ],
      },
    ]);
  });
});

describe("filterFunctionTools", () => {
  it("keeps function tools and drops hosted web_search", () => {
    expect(
      filterFunctionTools([
        { type: "web_search" },
        {
          type: "function",
          function: { name: "get_weather", description: "Weather" },
        },
      ])
    ).toEqual([
      {
        type: "function",
        function: { name: "get_weather", description: "Weather" },
      },
    ]);
  });

  it("returns undefined when no function tools remain", () => {
    expect(filterFunctionTools([{ type: "web_search" }])).toBeUndefined();
    expect(filterFunctionTools([])).toBeUndefined();
    expect(filterFunctionTools(undefined)).toBeUndefined();
  });
});

describe("streamOpenAICompatChat tool calling", () => {
  it("sends tools and tool_choice in the request body", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"ok"}}]}',
      "data: [DONE]",
      "",
    ].join("\n");
    const fetchMock = vi.fn(async () => sseResponse(sse));
    vi.stubGlobal("fetch", fetchMock);

    await streamOpenAICompatChat(
      baseArgs({
        tools: [
          {
            type: "function",
            function: {
              name: "get_weather",
              description: "Weather lookup",
              parameters: { type: "object" },
            },
          },
        ],
        toolChoice: "auto",
      })
    );

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      tools: [
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Weather lookup",
            parameters: { type: "object" },
          },
        },
      ],
      tool_choice: "auto",
    });
  });

  it("defaults tool_choice to auto when tools are present and toolChoice is omitted", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"content":"ok"}}]}',
      "data: [DONE]",
      "",
    ].join("\n");
    const fetchMock = vi.fn(async () => sseResponse(sse));
    vi.stubGlobal("fetch", fetchMock);

    await streamOpenAICompatChat(
      baseArgs({
        tools: [
          {
            type: "function",
            function: { name: "get_weather" },
          },
        ],
      })
    );

    expect(JSON.parse(fetchMock.mock.calls[0][1].body).tool_choice).toBe(
      "auto"
    );
  });

  it("omits tool_choice when tools are absent", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse('data: {"choices":[{"delta":{"content":"x"}}]}\ndata: [DONE]\n')
    );
    vi.stubGlobal("fetch", fetchMock);

    await streamOpenAICompatChat(
      baseArgs({ toolChoice: "none" })
    );

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
  });

  it("accumulates streamed toolCalls by index into done.message.toolCalls", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":"{\\"city\\":"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"NYC\\"}"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_2","type":"function","function":{"name":"get_time","arguments":"{}"}}]}}]}',
      'data: {"choices":[{"delta":{}}],"usage":{"prompt_tokens":5,"completion_tokens":1}}',
      "data: [DONE]",
      "",
    ].join("\n");
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    /** @type {string[]} */
    const deltas = [];
    const result = await streamOpenAICompatChat(
      baseArgs({
        onDelta: (c) => deltas.push(c),
        tools: [
          { type: "function", function: { name: "get_weather" } },
          { type: "function", function: { name: "get_time" } },
        ],
      })
    );

    expect(deltas).toEqual([]);
    expect(result.message.content).toBe("");
    expect(result.message.toolCalls).toEqual([
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"NYC"}' },
      },
      {
        id: "call_2",
        type: "function",
        function: { name: "get_time", arguments: "{}" },
      },
    ]);
    expect(result.usage).toEqual({ inputTokens: 5, outputTokens: 1 });
  });

  it("drops incomplete toolCalls missing id or name", async () => {
    const sse = [
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]}}]}',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_ok","type":"function","function":{"name":"ok","arguments":"{}"}}]}}]}',
      "data: [DONE]",
      "",
    ].join("\n");
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse(sse)));

    const result = await streamOpenAICompatChat(baseArgs());
    expect(result.message.toolCalls).toEqual([
      {
        id: "call_ok",
        type: "function",
        function: { name: "ok", arguments: "{}" },
      },
    ]);
  });

  it("reassembles tool_call argument fragments split across reader chunks", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        chunkedSseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"echo","arguments":"{\\"x\\":"}}]}}]}\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"1}"}}]}}]}\ndata: [DONE]\n',
        ])
      )
    );

    const result = await streamOpenAICompatChat(baseArgs());
    expect(result.message.toolCalls).toEqual([
      {
        id: "c1",
        type: "function",
        function: { name: "echo", arguments: '{"x":1}' },
      },
    ]);
  });
});
