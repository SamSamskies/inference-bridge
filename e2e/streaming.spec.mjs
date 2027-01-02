import { test, expect } from "./helpers/extension-fixture.mjs";

test.describe("request() streaming, cancellation, and error propagation", () => {
  test.beforeEach(async ({ seedSettings, appServer }) => {
    await seedSettings({
      defaultProviderId: "ollama",
      defaultModels: { ollama: "mock-chat:latest" },
      allowedOrigins: {
        [appServer.origin]: {
          allowedAt: Date.now(),
          providerId: "ollama",
          model: "mock-chat:latest",
        },
      },
    });
  });

  test("streams accepted, reasoning_delta, deltas, and done and strips Origin header", async ({
    context,
    appServer,
    mockServer,
  }) => {
    mockServer.queueChatResponse({
      model: "mock-chat:latest",
      reasoning: ["Planning... "],
      deltas: ["Hello ", "world!"],
      usage: { inputTokens: 11, outputTokens: 7 },
    });

    const page = await context.newPage();
    await page.goto(appServer.url, { waitUntil: "domcontentloaded" });

    const chunks = await page.evaluate(async () => {
      const collected = [];
      for await (const chunk of window.inference.request({
        method: "chat",
        messages: [{ role: "user", content: "Greet me" }],
      })) {
        collected.push(chunk);
      }
      return collected;
    });

    expect(chunks.map((c) => c.type)).toEqual([
      "accepted",
      "reasoning_delta",
      "delta",
      "delta",
      "done",
    ]);

    expect(chunks[1]).toEqual({ type: "reasoning_delta", content: "Planning... " });
    expect(chunks[2]).toEqual({ type: "delta", content: "Hello " });
    expect(chunks[3]).toEqual({ type: "delta", content: "world!" });
    expect(chunks[4]).toEqual({
      type: "done",
      model: "mock-chat:latest",
      message: {
        role: "assistant",
        content: "Hello world!",
        reasoning: "Planning... ",
      },
      usage: {
        inputTokens: 11,
        outputTokens: 7,
      },
    });

    expect(mockServer.chatRequests).toHaveLength(1);
    expect(mockServer.chatRequests[0].headers.origin).toBeUndefined();
    expect(mockServer.chatRequests[0].body.model).toBe("mock-chat:latest");
  });

  test("cancels an in-flight stream via AbortController and aborts upstream request", async ({
    context,
    appServer,
    mockServer,
  }) => {
    const paused = mockServer.queuePausedChat({ firstChunk: "Partial " });

    const page = await context.newPage();
    await page.goto(appServer.url, { waitUntil: "domcontentloaded" });

    const result = await page.evaluate(async () => {
      const controller = new AbortController();
      const chunks = [];
      try {
        for await (const chunk of window.inference.request({
          method: "chat",
          messages: [{ role: "user", content: "Write slowly" }],
          signal: controller.signal,
        })) {
          chunks.push(chunk);
          if (chunk.type === "delta") {
            controller.abort();
          }
        }
        return { chunks, threw: false };
      } catch (err) {
        return {
          chunks,
          threw: true,
          name: err?.name,
          code: err?.code,
          message: err?.message,
        };
      }
    });

    await paused.firstChunkSent;
    await mockServer.waitForAbort();

    expect(result.chunks.map((c) => c.type)).toEqual(["accepted", "delta"]);
    expect(result.chunks[1].content).toBe("Partial ");
    expect(result.chunks.some((c) => c.type === "done")).toBe(false);
    expect(result.threw).toBe(true);
    expect(result.name).toBe("InferenceError");
    expect(result.code).toBe("aborted");
  });

  test("propagates HTTP 500, HTTP 400, and mid-stream NDJSON errors", async ({
    context,
    appServer,
    mockServer,
  }) => {
    const page = await context.newPage();
    await page.goto(appServer.url, { waitUntil: "domcontentloaded" });

    // HTTP 500 → unavailable
    mockServer.queueChatResponse({
      kind: "http_error",
      status: 500,
      error: "Mock upstream down",
    });
    const err500 = await page.evaluate(async () => {
      try {
        for await (const _chunk of window.inference.request({
          method: "chat",
          messages: [{ role: "user", content: "Trigger 500" }],
        })) {
          // wait
        }
        return { threw: false };
      } catch (err) {
        return { threw: true, name: err?.name, code: err?.code, message: err?.message };
      }
    });
    expect(err500.threw).toBe(true);
    expect(err500.name).toBe("InferenceError");
    expect(err500.code).toBe("unavailable");
    expect(err500.message).toMatch(/Mock upstream down/);

    // HTTP 400 → provider_error
    mockServer.queueChatResponse({
      kind: "http_error",
      status: 400,
      error: "Mock bad request",
    });
    const err400 = await page.evaluate(async () => {
      try {
        for await (const _chunk of window.inference.request({
          method: "chat",
          messages: [{ role: "user", content: "Trigger 400" }],
        })) {
          // wait
        }
        return { threw: false };
      } catch (err) {
        return { threw: true, name: err?.name, code: err?.code, message: err?.message };
      }
    });
    expect(err400.threw).toBe(true);
    expect(err400.name).toBe("InferenceError");
    expect(err400.code).toBe("provider_error");
    expect(err400.message).toMatch(/Mock bad request/);

    // Mid-stream NDJSON error after initial delta → provider_error
    mockServer.queueChatResponse({
      kind: "stream_error",
      initialDelta: "Before boom ",
      error: "Mock stream failure",
    });
    const midErr = await page.evaluate(async () => {
      const chunks = [];
      try {
        for await (const chunk of window.inference.request({
          method: "chat",
          messages: [{ role: "user", content: "Trigger stream error" }],
        })) {
          chunks.push(chunk);
        }
        return { chunks, threw: false };
      } catch (err) {
        return {
          chunks,
          threw: true,
          name: err?.name,
          code: err?.code,
          message: err?.message,
        };
      }
    });
    expect(midErr.chunks.map((c) => c.type)).toEqual(["accepted", "delta"]);
    expect(midErr.chunks[1].content).toBe("Before boom ");
    expect(midErr.threw).toBe(true);
    expect(midErr.name).toBe("InferenceError");
    expect(midErr.code).toBe("provider_error");
    expect(midErr.message).toMatch(/Mock stream failure/);
  });
});
