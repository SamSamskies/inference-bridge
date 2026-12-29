import { geminiError } from "./gemini-api.js";
import { rawImageBase64 } from "../image-parts.js";

/**
 * Native signatures cannot round-trip through IPA's portable ToolCall or
 * ImagePart shapes. Keep native response step bundles in bounded worker memory,
 * scoped to the trusted caller origin, selected model, and credential. Never
 * send this state to a page or persist it. A worker restart requires a fresh
 * conversation.
 */
export function createGeminiCallState({
  maxEntries = 128,
  maxBytes = 2_000_000,
  imageMaxEntries = 16,
  imageMaxBytes = 64_000_000,
  ttlMs = 30 * 60_000,
  now = Date.now,
} = {}) {
  const entries = new Map();
  let bytes = 0;
  const imageEntries = new Map();
  let imageBytes = 0;
  function remove(key) {
    bytes -= entries.get(key).size;
    entries.delete(key);
  }
  function removeImage(key) {
    imageBytes -= imageEntries.get(key).size;
    imageEntries.delete(key);
  }
  function prune() {
    const current = now();
    for (const [key, entry] of entries) if (entry.expires <= current) remove(key);
    for (const [key, entry] of imageEntries)
      if (entry.expires <= current) removeImage(key);
  }
  async function keyFor({ origin = "", model, apiKey }, id) {
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify([origin, model, apiKey, id]))
    );
    return Array.from(new Uint8Array(digest), (b) =>
      b.toString(16).padStart(2, "0")
    ).join("");
  }
  function portableTurn(message) {
    return JSON.stringify({
      content: message.content ?? "",
      calls: (message.toolCalls || []).map((call) => ({
        id: call.id,
        name: call.function.name,
        arguments: JSON.parse(call.function.arguments),
      })),
    });
  }
  function messageImageData(message) {
    if (!Array.isArray(message?.content)) return [];
    return message.content
      .filter((part) => part?.type === "image" && typeof part.data === "string")
      .map((part) => rawImageBase64(part.data));
  }
  function portableImageTurn(message) {
    const content = message?.content;
    if (typeof content === "string") return JSON.stringify(content);
    if (!Array.isArray(content)) return JSON.stringify(content ?? "");
    return JSON.stringify(
      content.map((part) =>
        part?.type === "image"
          ? {
              type: "image",
              mediaType: part.mediaType,
              data: rawImageBase64(part.data),
            }
          : { type: "text", text: part?.text ?? "" }
      )
    );
  }
  function dehydrateImageSteps(steps, msgImages) {
    const cloned = structuredClone(steps);
    for (const step of cloned) {
      if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
      for (const part of step.content) {
        if (part?.type !== "image" || typeof part.data !== "string") continue;
        const idx = msgImages.indexOf(rawImageBase64(part.data));
        if (idx !== -1) {
          delete part.data;
          part.__bridgeImageIndex = idx;
        }
      }
    }
    return cloned;
  }
  function rehydrateImageSteps(steps, msgImages) {
    const cloned = structuredClone(steps);
    for (const step of cloned) {
      if (step?.type !== "model_output" || !Array.isArray(step.content)) continue;
      for (const part of step.content) {
        if (!part || typeof part.__bridgeImageIndex !== "number") continue;
        const idx = part.__bridgeImageIndex;
        delete part.__bridgeImageIndex;
        if (idx < 0 || idx >= msgImages.length) return null;
        part.data = msgImages[idx];
      }
    }
    return cloned;
  }
  return {
    clear() {
      entries.clear();
      bytes = 0;
      imageEntries.clear();
      imageBytes = 0;
    },
    async remember(scope, { message, steps }) {
      prune();
      const serialized = JSON.stringify(steps);
      const portable = portableTurn(message);
      const size = new TextEncoder().encode(serialized + portable).byteLength;
      if (size > maxBytes)
        throw geminiError(
          "provider_error",
          "Gemini function-call state exceeds the local limit"
        );
      const key = await keyFor(scope, message.toolCalls[0].id);
      if (entries.has(key)) remove(key);
      while (entries.size >= maxEntries || bytes + size > maxBytes)
        remove(entries.keys().next().value);
      entries.set(key, {
        steps: JSON.parse(serialized),
        portable,
        size,
        expires: now() + ttlMs,
      });
      bytes += size;
    },
    async replay(scope, message) {
      prune();
      const entry = entries.get(await keyFor(scope, message.toolCalls[0].id));
      if (!entry)
        throw geminiError(
          "unavailable",
          "Gemini function-call state expired or is unavailable. Start a new conversation and retry."
        );
      if (entry.portable !== portableTurn(message))
        throw geminiError(
          "invalid_request",
          "Gemini function calls must be replayed unchanged"
        );
      return structuredClone(entry.steps);
    },
    async rememberImageTurn(scope, { message, steps }) {
      prune();
      const msgImages = messageImageData(message);
      const dehydrated = dehydrateImageSteps(steps, msgImages);
      const serialized = JSON.stringify(dehydrated);
      const size = new TextEncoder().encode(serialized).byteLength;
      if (size > imageMaxBytes) return;
      const key = await keyFor(scope, portableImageTurn(message));
      if (imageEntries.has(key)) removeImage(key);
      while (
        imageEntries.size >= imageMaxEntries ||
        imageBytes + size > imageMaxBytes
      )
        removeImage(imageEntries.keys().next().value);
      imageEntries.set(key, {
        steps: JSON.parse(serialized),
        size,
        expires: now() + ttlMs,
      });
      imageBytes += size;
    },
    async replayImageTurn(scope, message) {
      if (imageEntries.size === 0) return null;
      prune();
      const entry = imageEntries.get(
        await keyFor(scope, portableImageTurn(message))
      );
      if (!entry) return null;
      return rehydrateImageSteps(entry.steps, messageImageData(message));
    },
  };
}

export const geminiCallState = createGeminiCallState();
