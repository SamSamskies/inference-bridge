import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OPENAI_RESPONSES_URL,
  mapMessagesForOpenAIResponses,
  mapToolChoiceForOpenAIResponses,
  mapToolsForOpenAIResponses,
  streamOpenAIResponsesChat,
} from "../src/providers/openai-responses.js";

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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("mapToolsForOpenAIResponses / mapToolChoiceForOpenAIResponses", () => {
  it("maps hosted search and flattens function tools", () => {
    expect(
      mapToolsForOpenAIResponses([
        { type: "web_search" },
        {
          type: "function",
          function: {
            name: "get_weather",
            description: "Weather lookup",
            parameters: { type: "object", properties: { city: { type: "string" } } },
          },
        },
      ])
    ).toEqual([
      { type: "web_search" },
      {
        type: "function",
        name: "get_weather",
        description: "Weather lookup",
        parameters: { type: "object", properties: { city: { type: "string" } } },
      },
    ]);
  });

  it("maps toolChoice including named function", () => {
    expect(mapToolChoiceForOpenAIResponses(undefined)).toBe("auto");
    expect(mapToolChoiceForOpenAIResponses("required")).toBe("required");
    expect(
      mapToolChoiceForOpenAIResponses({
        type: "function",
        function: { name: "get_weather" },
      })
    ).toEqual({ type: "function", name: "get_weather" });
  });
});

describe("mapMessagesForOpenAIResponses", () => {
  it("maps image parts to input_image data URLs", () => {
    expect(
      mapMessagesForOpenAIResponses([
        {
          role: "user",
          content: [
            { type: "text", text: "what is this?" },
            { type: "image", mediaType: "image/png", data: "abc" },
          ],
        },
      ])
    ).toEqual([
      {
        role: "user",
        content: [
          { type: "input_text", text: "what is this?" },
          { type: "input_image", image_url: "data:image/png;base64,abc" },
        ],
      },
    ]);
  });

  it("maps function-call follow-ups to Responses items", () => {
    expect(
      mapMessagesForOpenAIResponses([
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
          content: '{"tempC":22}',
        },
      ])
    ).toEqual([
      { role: "user", content: "weather in Austin?" },
      {
        type: "function_call",
        call_id: "call_1",
        name: "get_weather",
        arguments: '{"city":"Austin"}',
      },
      {
        type: "function_call_output",
        call_id: "call_1",
        output: '{"tempC":22}',
      },
    ]);
  });

  it("replays assistant-generated images on the following user turn with plain string assistant content", () => {
    expect(
      mapMessagesForOpenAIResponses([
        { role: "user", content: "Draw a lighthouse" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Here is your lighthouse." },
            { type: "image", mediaType: "image/png", data: "aW1n" },
          ],
        },
        { role: "user", content: "Describe it" },
      ])
    ).toEqual([
      { role: "user", content: "Draw a lighthouse" },
      { role: "assistant", content: "Here is your lighthouse." },
      {
        role: "user",
        content: [
          { type: "input_text", text: "Generated image from the previous assistant turn:\n" },
          { type: "input_image", image_url: "data:image/png;base64,aW1n" },
          { type: "input_text", text: "Describe it" },
        ],
      },
    ]);

    expect(
      mapMessagesForOpenAIResponses([
        { role: "user", content: "Draw a lighthouse" },
        {
          role: "assistant",
          content: [{ type: "image", mediaType: "image/webp", data: "d2VicA==" }],
        },
        { role: "user", content: "Make it night" },
      ])
    ).toEqual([
      { role: "user", content: "Draw a lighthouse" },
      { role: "assistant", content: "[Generated image]" },
      {
        role: "user",
        content: [
          { type: "input_text", text: "Generated image from the previous assistant turn:\n" },
          { type: "input_image", image_url: "data:image/webp;base64,d2VicA==" },
          { type: "input_text", text: "Make it night" },
        ],
      },
    ]);
  });
});

describe("streamOpenAIResponsesChat", () => {
  it("POSTs /v1/responses with mapped tools and streams text", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          "event: response.output_text.delta",
          'data: {"type":"response.output_text.delta","delta":"Hello"}',
          "",
          "event: response.completed",
          'data: {"type":"response.completed","response":{"model":"gpt-resolved","usage":{"input_tokens":4,"output_tokens":2}}}',
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    /** @type {string[]} */
    const deltas = [];
    const result = await streamOpenAIResponsesChat({
      apiKey: "sk-test",
      model: "gpt-5.6-luna",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "web_search" }],
      signal: new AbortController().signal,
      onDelta: (c) => deltas.push(c),
    });

    expect(fetchMock.mock.calls[0][0]).toBe(OPENAI_RESPONSES_URL);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.stream).toBe(true);
    expect(body.tools).toEqual([{ type: "web_search" }]);
    expect(body.tool_choice).toBe("auto");
    expect(body.input).toEqual([{ role: "user", content: "hi" }]);
    expect(deltas).toEqual(["Hello"]);
    expect(result).toEqual({
      model: "gpt-resolved",
      message: { role: "assistant", content: "Hello" },
      usage: { inputTokens: 4, outputTokens: 2 },
    });
  });

  it("collects image_generation_call results onto done content when includeAssistantImages is set", async () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          "event: response.output_text.delta",
          'data: {"type":"response.output_text.delta","delta":"ok"}',
          "",
          "event: response.image_generation_call.partial_image",
          'data: {"type":"response.image_generation_call.partial_image","partial_image_b64":"ignore-me"}',
          "",
          "event: response.completed",
          `data: {"type":"response.completed","response":{"output":[{"type":"image_generation_call","result":"${png}"}]}}`,
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await streamOpenAIResponsesChat({
      apiKey: "sk-test",
      model: "gpt-5.6-luna",
      messages: [{ role: "user", content: "draw" }],
      includeAssistantImages: true,
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toEqual([{ type: "image_generation" }]);
    expect(result.message.content).toEqual([
      { type: "text", text: "ok" },
      { type: "image", mediaType: "image/png", data: png },
    ]);
  });

  it("accumulates function_call items and ignores hosted web_search_call", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          "event: response.output_item.added",
          'data: {"type":"response.output_item.added","item":{"id":"ws_1","type":"web_search_call"}}',
          "",
          "event: response.output_item.added",
          'data: {"type":"response.output_item.added","item":{"id":"fc_1","type":"function_call","call_id":"call_1","name":"get_weather","arguments":""}}',
          "",
          "event: response.function_call_arguments.delta",
          'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"{\\"city\\":"}',
          "",
          "event: response.function_call_arguments.delta",
          'data: {"type":"response.function_call_arguments.delta","item_id":"fc_1","delta":"\\"Austin\\"}"}',
          "",
          "event: response.function_call_arguments.done",
          'data: {"type":"response.function_call_arguments.done","item_id":"fc_1","arguments":"{\\"city\\":\\"Austin\\"}"}',
          "",
          "event: response.output_text.delta",
          'data: {"type":"response.output_text.delta","delta":"looking"}',
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await streamOpenAIResponsesChat({
      apiKey: "sk-test",
      model: "gpt-5.6-luna",
      messages: [{ role: "user", content: "weather?" }],
      tools: [
        { type: "web_search" },
        { type: "function", function: { name: "get_weather" } },
      ],
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    expect(result.message.content).toBe("looking");
    expect(result.message.toolCalls).toEqual([
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Austin"}' },
      },
    ]);
  });

  it("uses function_call_arguments.done when argument deltas are missing", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          "event: response.output_item.added",
          'data: {"type":"response.output_item.added","item":{"id":"fc_1","type":"function_call","call_id":"call_1","name":"get_weather","arguments":""}}',
          "",
          "event: response.function_call_arguments.done",
          'data: {"type":"response.function_call_arguments.done","item_id":"fc_1","arguments":"{\\"city\\":\\"Austin\\"}"}',
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await streamOpenAIResponsesChat({
      apiKey: "sk-test",
      model: "gpt-5.6-luna",
      messages: [{ role: "user", content: "weather?" }],
      tools: [
        { type: "web_search" },
        { type: "function", function: { name: "get_weather" } },
      ],
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    expect(result.message.toolCalls).toEqual([
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Austin"}' },
      },
    ]);
  });

  it("maps reasoningEffort and temperature", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          "event: response.output_text.delta",
          'data: {"type":"response.output_text.delta","delta":"ok"}',
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await streamOpenAIResponsesChat({
      apiKey: "sk-test",
      model: "gpt-5.6-luna",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "web_search" }],
      options: { reasoningEffort: "low", temperature: 0.2 },
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.reasoning).toEqual({ effort: "low" });
    expect(body.temperature).toBe(0.2);
  });

  it("retries Responses reasoning.effort none → minimal after a model 400", async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (body.reasoning?.effort === "none") {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Unsupported value: 'none' is not supported with the 'gpt-5-nano' model. Supported values are: 'minimal', 'low', 'medium', and 'high'.",
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      return sseResponse(
        [
          "event: response.output_text.delta",
          'data: {"type":"response.output_text.delta","delta":"ok"}',
          "",
        ].join("\n")
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await streamOpenAIResponsesChat({
      apiKey: "sk-test",
      model: "gpt-test",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "web_search" }],
      options: { reasoningEffort: "none" },
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    expect(result.message.content).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reasoning).toEqual({
      effort: "none",
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).reasoning).toEqual({
      effort: "minimal",
    });
  });

  it("retries Responses without temperature after a model 400", async () => {
    const fetchMock = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (Object.prototype.hasOwnProperty.call(body, "temperature")) {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Unsupported value: 'temperature' does not support 0 with this model. Only the default (1) value is supported.",
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      return sseResponse(
        [
          "event: response.output_text.delta",
          'data: {"type":"response.output_text.delta","delta":"ok"}',
          "",
        ].join("\n")
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await streamOpenAIResponsesChat({
      apiKey: "sk-test",
      model: "gpt-5-nano",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "web_search" }],
      options: { temperature: 0 },
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    expect(result.message.content).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).temperature).toBe(0);
    expect(
      JSON.parse(fetchMock.mock.calls[1][1].body)
    ).not.toHaveProperty("temperature");
  });

  it("throws provider_error on response.failed stream events", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse(
          [
            "event: response.output_text.delta",
            'data: {"type":"response.output_text.delta","delta":"partial"}',
            "",
            "event: response.failed",
            'data: {"type":"response.failed","response":{"status":"failed","error":{"code":"server_error","message":"backend failed"}}}',
            "",
          ].join("\n")
        )
      )
    );

    await expect(
      streamOpenAIResponsesChat({
        apiKey: "sk-test",
        model: "gpt-5.6-luna",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "web_search" }],
        signal: new AbortController().signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "backend failed",
    });
  });

  it("completes with accumulated text on response.incomplete (e.g. max_output_tokens)", async () => {
    /** @type {string[]} */
    const deltas = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse(
          [
            "event: response.output_text.delta",
            'data: {"type":"response.output_text.delta","delta":"partial"}',
            "",
            "event: response.incomplete",
            'data: {"type":"response.incomplete","response":{"model":"gpt-resolved","status":"incomplete","error":null,"incomplete_details":{"reason":"max_output_tokens"},"usage":{"input_tokens":4,"output_tokens":2}}}',
            "",
          ].join("\n")
        )
      )
    );

    const result = await streamOpenAIResponsesChat({
      apiKey: "sk-test",
      model: "gpt-5.6-luna",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "web_search" }],
      signal: new AbortController().signal,
      onDelta: (c) => deltas.push(c),
    });

    expect(deltas).toEqual(["partial"]);
    expect(result).toEqual({
      model: "gpt-resolved",
      message: { role: "assistant", content: "partial" },
      usage: { inputTokens: 4, outputTokens: 2 },
    });
  });

  it("throws provider_error on HTTP 401", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { message: "bad key" } }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })
      )
    );

    await expect(
      streamOpenAIResponsesChat({
        apiKey: "sk-bad",
        model: "gpt-5.6-luna",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "web_search" }],
        signal: new AbortController().signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "bad key",
    });
  });

  it("supports custom url and label for initial, retry, and error paths", async () => {
    const customUrl = "https://api.x.ai/v1/responses";
    const fetchMock = vi.fn(async (_url, init) => {
      const body = JSON.parse(init.body);
      if (Object.prototype.hasOwnProperty.call(body, "temperature")) {
        return new Response(
          JSON.stringify({
            error: {
              message:
                "Unsupported value: 'temperature' does not support 0 with this model.",
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      }
      return sseResponse(
        [
          "event: response.output_text.delta",
          'data: {"type":"response.output_text.delta","delta":"from-xai"}',
          "",
        ].join("\n")
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await streamOpenAIResponsesChat({
      url: customUrl,
      label: "xAI",
      apiKey: "xai-key",
      model: "grok-4",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "web_search" }],
      options: { temperature: 0 },
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    expect(result.message.content).toBe("from-xai");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toBe(customUrl);
    expect(fetchMock.mock.calls[1][0]).toBe(customUrl);

    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 404 }))
    );
    await expect(
      streamOpenAIResponsesChat({
        url: customUrl,
        label: "xAI",
        apiKey: "xai-key",
        model: "grok-4",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "web_search" }],
        signal: new AbortController().signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "xAI HTTP 404",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        sseResponse(
          [
            "event: response.failed",
            'data: {"type":"response.failed","response":{"status":"failed"}}',
            "",
          ].join("\n")
        )
      )
    );
    await expect(
      streamOpenAIResponsesChat({
        url: customUrl,
        label: "xAI",
        apiKey: "xai-key",
        model: "grok-4",
        messages: [{ role: "user", content: "hi" }],
        tools: [{ type: "web_search" }],
        signal: new AbortController().signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({
      name: "InferenceError",
      code: "provider_error",
      message: "xAI response failed",
    });
  });
});
