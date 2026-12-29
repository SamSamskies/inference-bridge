import { describe, expect, it } from "vitest";
import { createGeminiCallState } from "../src/providers/gemini-call-state.js";

const scope = {
  origin: "https://charts.example",
  model: "gemini-3.8-flash",
  apiKey: "local-test-key",
};
const call = {
  type: "function_call",
  id: "call-1",
  name: "add",
  arguments: { a: 2, b: 3 },
  signature: "private-signature",
};
function turn(id = call.id) {
  return {
    steps: [{ ...call, id }],
    message: {
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id,
          type: "function",
          function: {
            name: call.name,
            arguments: JSON.stringify(call.arguments),
          },
        },
      ],
    },
  };
}

describe("private Gemini function state", () => {
  it("isolates credentials, origins and models and returns an independent copy", async () => {
    const cache = createGeminiCallState();
    const bundle = turn();
    await cache.remember(scope, bundle);
    const replay = await cache.replay(scope, bundle.message);
    expect(replay).toEqual(bundle.steps);
    replay[0].signature = "changed";
    expect(await cache.replay(scope, bundle.message)).toEqual(bundle.steps);
    for (const other of [
      { ...scope, origin: "https://other.example" },
      { ...scope, model: "gemini-4-carbon" },
      { ...scope, apiKey: "other-key" },
    ])
      await expect(cache.replay(other, bundle.message)).rejects.toMatchObject({
        code: "unavailable",
      });
    const changed = turn();
    changed.message.toolCalls[0].function.name = "different";
    await expect(cache.replay(scope, changed.message)).rejects.toMatchObject({
      code: "invalid_request",
    });
  });
  it("expires old state and bounds both entries and bytes", async () => {
    let clock = 0;
    const cache = createGeminiCallState({
      maxEntries: 1,
      ttlMs: 100,
      now: () => clock,
    });
    const bundle = turn();
    await cache.remember(scope, bundle);
    clock = 100;
    await expect(cache.replay(scope, bundle.message)).rejects.toMatchObject({
      code: "unavailable",
    });
    await cache.remember(scope, bundle);
    const second = turn("call-2");
    await cache.remember(scope, second);
    await expect(cache.replay(scope, bundle.message)).rejects.toMatchObject({
      code: "unavailable",
    });
    expect(await cache.replay(scope, second.message)).toEqual(second.steps);
    const byteCache = createGeminiCallState({
      maxBytes: 300,
    });
    await byteCache.remember(scope, bundle);
    await byteCache.remember(scope, second);
    await expect(byteCache.replay(scope, bundle.message)).rejects.toMatchObject(
      {
        code: "unavailable",
      }
    );
    await expect(
      byteCache.remember(scope, {
        ...bundle,
        steps: [{ ...call, signature: "x".repeat(1000) }],
      })
    ).rejects.toMatchObject({ code: "provider_error" });
  });

  it("retains and rehydrates native image steps without storing multi-megabyte pixels twice", async () => {
    let clock = 0;
    const cache = createGeminiCallState({
      imageMaxEntries: 2,
      imageMaxBytes: 2_000,
      ttlMs: 100,
      now: () => clock,
    });
    const imageScope = { ...scope, model: "gemini-nano-banana-3" };
    const bigBase64 = "A".repeat(2_500_000);
    const message = {
      role: "assistant",
      reasoning: "Planning composition",
      content: [
        { type: "text", text: "Generated." },
        { type: "image", mediaType: "image/png", data: bigBase64 },
      ],
    };
    const steps = [
      {
        type: "thought",
        signature: "opaque-thought-sig",
        summary: [{ type: "text", text: "Planning composition" }],
      },
      {
        type: "model_output",
        content: [
          { type: "text", text: "Generated." },
          {
            type: "image",
            mime_type: "image/png",
            data: bigBase64,
            signature: "opaque-image-sig",
          },
        ],
      },
    ];

    await cache.rememberImageTurn(imageScope, { message, steps });

    // Replays with full message or stripped reasoning.
    expect(await cache.replayImageTurn(imageScope, message)).toEqual(steps);
    expect(
      await cache.replayImageTurn(imageScope, {
        role: "assistant",
        content: structuredClone(message.content),
      })
    ).toEqual(steps);

    // Enforces scope isolation and tampering checks.
    for (const other of [
      { ...imageScope, origin: "https://other.example" },
      { ...imageScope, model: "gemini-helium" },
      { ...imageScope, apiKey: "other-key" },
    ]) {
      expect(await cache.replayImageTurn(other, message)).toBeNull();
    }
    expect(
      await cache.replayImageTurn(imageScope, {
        role: "assistant",
        content: [
          { type: "text", text: "Edited text" },
          { type: "image", mediaType: "image/png", data: bigBase64 },
        ],
      })
    ).toBeNull();

    // Expires on TTL and clears on clear().
    clock = 100;
    expect(await cache.replayImageTurn(imageScope, message)).toBeNull();
    await cache.rememberImageTurn(imageScope, { message, steps });
    expect(await cache.replayImageTurn(imageScope, message)).toEqual(steps);
    cache.clear();
    expect(await cache.replayImageTurn(imageScope, message)).toBeNull();
  });

  it("uses a multi-megabyte default budget for image thought signatures independent of tool maxBytes", async () => {
    const cache = createGeminiCallState({
      maxEntries: 1,
      maxBytes: 128,
    });
    const imageScope = {
      model: "gemini-nano-banana-3",
      apiKey: "k1",
      baseUrl: "https://example.invalid",
    };
    const bigSignature = "sig-".repeat(750_000); // 3 MB thought signature (> 2 MB tool cap)
    const message = {
      role: "assistant",
      content: [
        { type: "text", text: "Generated." },
        { type: "image", data: "PIXEL_DATA", mime_type: "image/png" },
      ],
    };

    await cache.rememberImageTurn(imageScope, {
      message,
      steps: [
        { type: "thought", signature: bigSignature },
        {
          type: "model_output",
          content: [
            { type: "text", text: "Generated." },
            {
              type: "image",
              data: "PIXEL_DATA",
              mime_type: "image/png",
              signature: "part-sig",
            },
          ],
        },
      ],
    });

    const replayed = await cache.replayImageTurn(imageScope, message);
    expect(replayed).toHaveLength(2);
    expect(replayed[0].signature).toBe(bigSignature);
    expect(replayed[1].content[1].data).toBe("PIXEL_DATA");
  });
});
