import { afterEach, describe, expect, it, vi } from "vitest";
import { openaiProvider } from "../src/providers/openai.js";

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

describe("openaiProvider.streamChat", () => {
  it("uses Chat Completions when only function tools are present", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":"{\\"city\\":\\"Austin\\"}"}}]}}]}',
          "data: [DONE]",
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "weather?" }],
      tools: [{ type: "function", function: { name: "get_weather" } }],
      toolChoice: { type: "function", function: { name: "get_weather" } },
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body.tools).toEqual([
      { type: "function", function: { name: "get_weather" } },
    ]);
    expect(body.tool_choice).toEqual({
      type: "function",
      function: { name: "get_weather" },
    });
    expect(result.message.toolCalls).toEqual([
      {
        id: "call_1",
        type: "function",
        function: { name: "get_weather", arguments: '{"city":"Austin"}' },
      },
    ]);
  });

  it.each([
    ["gpt-6.3-astra", "low", 0.5],
    ["gpt-6.2-astra", "low", 0.5],
    ["gpt-6.2-sol", "low", 0.5],
    ["gpt-6-astra", "low", undefined],
    ["gpt-6.1-sol", "low", undefined],
    ["gpt-6.1-terra", "none", undefined],
    ["gpt-6-sol", "none", undefined],
    ["gpt-6-luna", "none", undefined],
  ])(
    "uses Responses for %s when only function tools are present",
    async (model, expectedEffort, temperature) => {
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

      const result = await openaiProvider.streamChat({
        apiKey: "sk-test",
        model,
        messages: [{ role: "user", content: "weather?" }],
        tools: [{ type: "function", function: { name: "get_weather" } }],
        toolChoice: { type: "function", function: { name: "get_weather" } },
        options: { reasoningEffort: "none", temperature },
        signal: new AbortController().signal,
        onDelta: () => {},
      });

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://api.openai.com/v1/responses");
      const body = JSON.parse(init.body);
      expect(body.model).toBe(model);
      expect(body.reasoning.effort).toBe(expectedEffort);
      expect(body).not.toHaveProperty("temperature");
      expect(body.tools).toEqual([
        {
          type: "function",
          name: "get_weather",
          parameters: { type: "object", properties: {} },
        },
      ]);
      expect(body.tool_choice).toEqual({
        type: "function",
        name: "get_weather",
      });
      expect(result.message.toolCalls).toEqual([
        {
          id: "call_1",
          type: "function",
          function: { name: "get_weather", arguments: '{"city":"Austin"}' },
        },
      ]);
    }
  );

  it.each([
    ["gpt-6.3-astra", 0.5],
    ["gpt-6.2-astra", 0.5],
    ["gpt-6.2-sol", 0],
    ["gpt-6-astra", undefined],
    ["gpt-6.1-sol", undefined],
  ])(
    "keeps %s on Chat Completions without function tools",
    async (model, temperature) => {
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

      await openaiProvider.streamChat({
        apiKey: "sk-test",
        model,
        messages: [{ role: "user", content: "hi" }],
        options: { reasoningEffort: "none", temperature },
        signal: new AbortController().signal,
        onDelta: () => {},
      });

      expect(fetchMock.mock.calls[0][0]).toBe(
        "https://api.openai.com/v1/chat/completions"
      );
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body).toMatchObject({
        model,
        reasoning_effort: "low",
      });
      expect(body).not.toHaveProperty("temperature");
    }
  );

  it("uses Responses when hosted web_search is requested", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          "event: response.output_text.delta",
          'data: {"type":"response.output_text.delta","delta":"news"}',
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-5.6-luna",
      messages: [{ role: "user", content: "latest?" }],
      tools: [
        { type: "web_search" },
        { type: "function", function: { name: "get_weather" } },
      ],
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    const body = JSON.parse(init.body);
    expect(body.tools).toEqual([
      { type: "web_search" },
      {
        type: "function",
        name: "get_weather",
        parameters: { type: "object", properties: {} },
      },
    ]);
  });

  it("does not use Responses when toolChoice is none", async () => {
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

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "web_search" }],
      toolChoice: "none",
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    const body = JSON.parse(init.body);
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
  });

  it("defaults tool_choice to auto when tools are present and toolChoice is omitted", async () => {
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

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-4o-mini",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ type: "function", function: { name: "get_weather" } }],
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tool_choice).toBe("auto");
  });

  it("round-trips assistant toolCalls and tool follow-up messages", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse('data: {"choices":[{"delta":{"content":"72F"}}]}\ndata: [DONE]\n')
    );
    vi.stubGlobal("fetch", fetchMock);

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-4o-mini",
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
          content: '{"tempC":22}',
        },
      ],
      tools: [{ type: "function", function: { name: "get_weather" } }],
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages).toEqual([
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
        content: '{"tempC":22}',
      },
    ]);
  });

  it("maps options.reasoningEffort to reasoning_effort and omits auto", async () => {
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

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-5.4",
      messages: [{ role: "user", content: "hi" }],
      options: { reasoningEffort: "none" },
      signal: new AbortController().signal,
      onDelta: () => {},
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).reasoning_effort).toBe(
      "none"
    );

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-5-nano",
      messages: [{ role: "user", content: "hi" }],
      options: { reasoningEffort: "none" },
      signal: new AbortController().signal,
      onDelta: () => {},
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).reasoning_effort).toBe(
      "minimal"
    );

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-5.4",
      messages: [{ role: "user", content: "hi" }],
      options: { reasoningEffort: "auto" },
      signal: new AbortController().signal,
      onDelta: () => {},
    });
    expect(
      JSON.parse(fetchMock.mock.calls[2][1].body)
    ).not.toHaveProperty("reasoning_effort");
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

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-5.4",
      messages: [{ role: "user", content: "hi" }],
      options: { temperature: 0.2 },
      signal: new AbortController().signal,
      onDelta: () => {},
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).temperature).toBe(0.2);

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-5.4",
      messages: [{ role: "user", content: "hi" }],
      options: { temperature: 0 },
      signal: new AbortController().signal,
      onDelta: () => {},
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).temperature).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-5.4",
      messages: [{ role: "user", content: "hi" }],
      signal: new AbortController().signal,
      onDelta: () => {},
    });
    expect(
      JSON.parse(fetchMock.mock.calls[2][1].body)
    ).not.toHaveProperty("temperature");
  });

  it("retries gpt-5-nano without temperature after the model rejects 0", async () => {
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
          'data: {"choices":[{"delta":{"content":"ok"}}]}',
          "data: [DONE]",
          "",
        ].join("\n")
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-5-nano",
      messages: [{ role: "user", content: "hi" }],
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

  it("maps image parts onto Chat Completions image_url data URLs", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          'data: {"choices":[{"delta":{"content":"a cat"}}]}',
          "data: [DONE]",
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-4o",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "what is this?" },
            { type: "image", mediaType: "image/png", data: "abc" },
          ],
        },
      ],
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.messages[0].content).toEqual([
      { type: "text", text: "what is this?" },
      {
        type: "image_url",
        image_url: { url: "data:image/png;base64,abc" },
      },
    ]);
  });

  it("routes output.images onto Responses with an internal image_generation tool", async () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const fetchMock = vi.fn(async () =>
      sseResponse(
        [
          "event: response.output_text.delta",
          'data: {"type":"response.output_text.delta","delta":"here"}',
          "",
          "event: response.completed",
          `data: {"type":"response.completed","response":{"model":"gpt-4o","output":[{"type":"image_generation_call","result":"${png}"}]}}`,
          "",
        ].join("\n")
      )
    );
    vi.stubGlobal("fetch", fetchMock);

    const result = await openaiProvider.streamChat({
      apiKey: "sk-test",
      model: "gpt-4o",
      messages: [{ role: "user", content: "draw a cat" }],
      output: { images: true },
      signal: new AbortController().signal,
      onDelta: () => {},
    });

    expect(fetchMock.mock.calls[0][0]).toBe(
      "https://api.openai.com/v1/responses"
    );
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.tools).toEqual([{ type: "image_generation" }]);
    expect(result.message.content).toEqual([
      { type: "text", text: "here" },
      { type: "image", mediaType: "image/png", data: png },
    ]);
  });

  it("fail-closes output.images on models that cannot call image_generation", async () => {
    await expect(
      openaiProvider.streamChat({
        apiKey: "sk-test",
        model: "gpt-3.5-turbo",
        messages: [{ role: "user", content: "draw a cat" }],
        output: { images: true },
        signal: new AbortController().signal,
        onDelta: () => {},
      })
    ).rejects.toMatchObject({ code: "unavailable" });
  });
});
