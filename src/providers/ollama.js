/**
 * Ollama chat streaming adapter (local http://localhost:11434).
 * Models are discovered via GET /api/tags — no hardcoded catalog.
 */

import { assertDecisionMediaSupported } from "../decision-media.js";
import { DECISION_LIMITS, assertDecisionQuestionLimit } from "./decision-limits.js";
import { LOCAL_OLLAMA_ENDPOINT, ollamaHttpErrorCode } from "./ollama-endpoint.js";
import { withChatErrorBoundary } from "./chat-errors.js";
import { requestSystemOne, preflightSystemOne } from "./system-one.js";
import { ensureOllamaOriginBypass } from "../ollama-origin-bypass.js";
import { hostedWebSearchActive } from "./hosted-tools.js";
import {
  hasOllamaWebSearchApiKey,
  missingOllamaWebSearchKeyMessage,
  runOllamaHostedSearchLoop,
} from "./ollama-web-search.js";
import {
  assertImagesSupported,
  mapContentForOllama,
  messagesHaveImageParts,
  replayAssistantImagesAsUserMessages,
} from "../image-parts.js";
import { filterFunctionTools } from "./openai-compat-stream.js";
import { mapReasoningEffortForOllama } from "./reasoning-effort.js";
import { parseOllamaThinking } from "./ollama-thinking.js";
import { mapTemperatureForOllama } from "./temperature.js";
import {
  OLLAMA_SYNTHESIS_DEFAULT_MODEL,
  OLLAMA_SYNTHESIS_DEFAULT_VOICE,
  OLLAMA_SYNTHESIS_MEDIA_TYPES,
  OLLAMA_TRANSCRIPTION_MEDIA_TYPES,
  isOllamaSpeechModel,
  listOllamaSynthesisVoices,
  ollamaModelSupportsSynthesis,
  ollamaModelSupportsTranscription,
  ollamaTranscriptionMediaTypesForModel,
  rememberOllamaSpeechModel,
  synthesizeOllama,
  transcribeOllama,
} from "./ollama-speech.js";
import {
  SYNTHESIS_OUTPUT_MAX_BYTES,
  SYNTHESIS_TEXT_MAX_CODE_POINTS,
  TRANSCRIPTION_INPUT_MAX_BYTES,
} from "../speech.js";

export const OLLAMA_BASE_URL = LOCAL_OLLAMA_ENDPOINT.baseUrl;

/**
 * Probe fresh for each route/request; no cached controls survive a model update.
 * Older servers and failed probes leave the provider default intact. A short
 * timeout prevents optional metadata from blocking chat or popup guidance.
 * @returns {Promise<import("./ollama-thinking.js").OllamaThinking | undefined>}
 */
export async function getOllamaThinking(model, { signal } = {}, endpoint = LOCAL_OLLAMA_ENDPOINT) {
  if (!model) return undefined;
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timeout = setTimeout(abort, 3000);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  try {
    await endpoint.prepare();
    const response = await fetch(`${endpoint.baseUrl}/api/show`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...endpoint.headers },
      body: JSON.stringify({ model }),
      signal: controller.signal,
    });
    if (!response.ok || controller.signal.aborted) return undefined;
    return parseOllamaThinking(await response.json());
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
    if (signal?.aborted) throwInference("aborted", "Request aborted");
  }
}

const decisionModelIds = new Set();

/** Known families plus custom names discovered through /api/show. */
export function isOllamaDecisionModel(model) {
  return (
    typeof model === "string" &&
    (decisionModelIds.has(model) ||
      /^(?:library\/)?(?:nimble|tev1|clef|clef-flash)(?::[a-zA-Z0-9._-]+)?$/.test(
        model
      ))
  );
}

const decisionImageModelIds = new Set();

/** A fresh capability probe supports installed aliases and future model families. */
export async function ollamaModelHasDecision(model, { signal } = {}) {
  if (!model || /:(?:[^:]*-)?cloud(?:-[^:]*)?$/i.test(model)) return false;
  await ensureOllamaOriginBypass();
  try {
    const response = await fetch(`${OLLAMA_BASE_URL}/api/show`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model }),
      signal,
    });
    if (signal?.aborted) throwInference("aborted", "Request aborted");
    if (!response.ok) return false;
    const payload = await response.json();
    if (signal?.aborted) throwInference("aborted", "Request aborted");
    if (
      !Array.isArray(payload?.capabilities) ||
      !payload.capabilities.includes("decision")
    ) {
      decisionModelIds.delete(model);
      return false;
    }
    decisionModelIds.add(model);
    if (payload.capabilities.includes("vision")) decisionImageModelIds.add(model);
    else decisionImageModelIds.delete(model);
    // Ollama supports GGUF and MLX/Safetensors System One models. The
    // decision capability, rather than the model family/name, is authoritative.
    return (
      ["gguf", "safetensors"].includes(payload?.details?.format) &&
      !payload.remote_host
    );
  } catch (err) {
    if (
      signal?.aborted ||
      err?.name === "AbortError" ||
      err?.code === "aborted"
    )
      throwInference("aborted", "Request aborted");
    return false;
  }
}

async function filterOllamaDecisionModels(models, args) {
  const checks = await Promise.all(
    models.map(async (model) => ({
      model,
      supported: await ollamaModelHasDecision(model.id, args),
    }))
  );
  return checks.filter(({ supported }) => supported).map(({ model }) => decisionImageModelIds.has(model.id) ? { ...model, inputModalities: ["text", "image"] } : model);
}

export async function listOllamaDecisionModels(args = {}) {
  return filterOllamaDecisionModels(await listOllamaModels(args), args);
}

/** @typedef {import("./types.js").ChatMessage} ChatMessage */
/** @typedef {import("./types.js").Tool} Tool */
/** @typedef {import("./types.js").ToolCall} ToolCall */
/** @typedef {import("./types.js").ToolChoice} ToolChoice */

/**
 * @param {string} code
 * @param {string} message
 * @returns {never}
 */
function throwInference(code, message) {
  const error = new Error(message);
  error.name = "InferenceError";
  /** @type {any} */ (error).code = code;
  throw error;
}

/**
 * @param {unknown} err
 * @param {AbortSignal} signal
 * @returns {never}
 */
function rethrowNetwork(err, signal, endpoint = LOCAL_OLLAMA_ENDPOINT) {
  if (signal.aborted || (err && /** @type {Error} */ (err).name === "AbortError")) {
    throwInference("aborted", "Request aborted");
  }
  throwInference(
    "unavailable",
    err instanceof Error
      ? err.message
      : endpoint.cloud
        ? "Network error contacting Ollama Cloud. Retry later."
        : "Network error contacting Ollama. Is it running on localhost:11434?"
  );
}

/**
 * Parse IPA JSON-string arguments into an object for Ollama's native shape.
 * @param {unknown} args
 * @returns {Record<string, unknown>}
 */
export function parseArgumentsForOllama(args) {
  if (typeof args === "string") {
    try {
      const parsed = JSON.parse(args);
      if (parsed != null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return /** @type {Record<string, unknown>} */ (parsed);
      }
    } catch {
      // fall through
    }
    return {};
  }
  if (args != null && typeof args === "object" && !Array.isArray(args)) {
    return /** @type {Record<string, unknown>} */ (args);
  }
  return {};
}

/**
 * List locally installed Ollama tag entries with optional capabilities from `/api/tags`.
 * @param {{ signal?: AbortSignal }} [args]
 * @returns {Promise<Array<{ id: string, capabilities: string[] | null }>>}
 */
async function listOllamaTagEntries({ signal } = {}) {
  await ensureOllamaOriginBypass();

  let response;
  try {
    response = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal });
  } catch (err) {
    if (signal?.aborted || (err && /** @type {Error} */ (err).name === "AbortError")) {
      throwInference("aborted", "Request aborted");
    }
    throwInference(
      "unavailable",
      err instanceof Error
        ? err.message
        : "Network error contacting Ollama. Is it running on localhost:11434?"
    );
  }

  if (!response.ok) {
    throwInference(
      response.status >= 500 ? "unavailable" : "provider_error",
      `Ollama HTTP ${response.status} listing models`
    );
  }

  let body;
  try {
    body = await response.json();
  } catch {
    throwInference("provider_error", "Ollama returned invalid JSON for /api/tags");
  }

  const models = Array.isArray(body?.models) ? body.models : [];
  /** @type {Array<{ id: string, capabilities: string[] | null }>} */
  const entries = [];
  for (const entry of models) {
    const name =
      typeof entry?.name === "string"
        ? entry.name
        : typeof entry?.model === "string"
          ? entry.model
          : "";
    if (!name) continue;
    const capabilities = Array.isArray(entry?.capabilities)
      ? entry.capabilities.filter((cap) => typeof cap === "string")
      : null;
    entries.push({ id: name, capabilities });
  }
  entries.sort((a, b) => a.id.localeCompare(b.id));
  return entries;
}

/**
 * List locally installed Ollama models.
 * @param {{ signal?: AbortSignal }} [args]
 * @returns {Promise<import("./types.js").ModelInfo[]>}
 */
export async function listOllamaModels({ signal } = {}) {
  return (await listOllamaTagEntries({ signal })).map(({ id }) => ({ id }));
}

/**
 * Probe `/api/show` for capabilities when `/api/tags` omits them.
 * @param {string} model
 * @param {{ signal?: AbortSignal }} [args]
 * @returns {Promise<string[] | null>}
 */
async function probeOllamaCapabilities(model, { signal } = {}) {
  if (!model) return null;
  await ensureOllamaOriginBypass();
  try {
    const response = await fetch(`${OLLAMA_BASE_URL}/api/show`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, name: model }),
      signal,
    });
    if (signal?.aborted) throwInference("aborted", "Request aborted");
    if (!response.ok) return null;
    const payload = await response.json();
    if (signal?.aborted) throwInference("aborted", "Request aborted");
    return Array.isArray(payload?.capabilities)
      ? payload.capabilities.filter((cap) => typeof cap === "string")
      : null;
  } catch (err) {
    if (
      signal?.aborted ||
      err?.name === "AbortError" ||
      err?.code === "aborted"
    ) {
      throwInference("aborted", "Request aborted");
    }
    return null;
  }
}

/**
 * @param {string[]} capabilities
 * @returns {boolean}
 */
function isOllamaChatCapabilities(capabilities) {
  return (
    capabilities.includes("completion") &&
    !capabilities.includes("decision") &&
    !capabilities.includes("speech")
  );
}

/**
 * List only installed models whose fresh `/api/show` response advertises the
 * `audio` and `completion` capabilities. Audio embedding models cannot
 * transcribe speech and must not appear in this catalog.
 * @param {{ signal?: AbortSignal }} [args]
 */
export async function listOllamaTranscriptionModels({ signal } = {}) {
  const installed = await listOllamaModels({ signal });
  const support = await Promise.all(
    installed.map(async (model) => ({
      model,
      supported: await ollamaModelSupportsTranscription(model.id, { signal }),
    }))
  );
  return support
    .filter((entry) => entry.supported)
    .map((entry) => entry.model);
}

/**
 * List only installed models whose fresh `/api/show` response advertises the
 * `speech` capability. Gemma and other audio-input models cannot synthesize
 * speech and must not appear in this catalog.
 * @param {{ signal?: AbortSignal }} [args]
 */
export async function listOllamaSynthesisModels({ signal } = {}) {
  const installed = await listOllamaModels({ signal });
  const support = await Promise.all(
    installed.map(async (model) => ({
      model,
      supported: await ollamaModelSupportsSynthesis(model.id, { signal }),
    }))
  );
  return support
    .filter((entry) => entry.supported)
    .map((entry) => entry.model);
}

/** @type {Map<string, boolean>} */
const visionByModel = new Map();

/**
 * True/false when `/api/show` supplies capabilities; null on missing metadata or errors.
 * Successful lookups are cached; network failures are not.
 * @param {string} model
 * @param {{ signal?: AbortSignal }} [args]
 * @returns {Promise<boolean | null>}
 */
async function probeOllamaVision(model, { signal } = {}, endpoint = LOCAL_OLLAMA_ENDPOINT) {
  if (!model) return null;
  const cached = !endpoint.cloud ? visionByModel.get(model) : undefined;
  if (cached !== undefined) return cached;
  await endpoint.prepare();
  let response;
  try {
    response = await fetch(`${endpoint.baseUrl}/api/show`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...endpoint.headers },
      body: JSON.stringify({ model, name: model }),
      signal,
    });
  } catch {
    return null;
  }
  if (!response.ok) return null;
  try {
    const body = await response.json();
    const caps = body?.capabilities;
    if (!Array.isArray(caps)) return null;
    const vision = caps.includes("vision");
    if (!endpoint.cloud) visionByModel.set(model, vision);
    return vision;
  } catch {
    return null;
  }
}

async function ollamaModelCapabilities({ model, signal }, endpoint = LOCAL_OLLAMA_ENDPOINT) {
  return { imageInput: await probeOllamaVision(model, { signal }, endpoint), imageOutput: false };
}

/**
 * Map IPA / experimental messages to Ollama chat messages.
 * Round-trips reasoning as `thinking`, assistant `toolCalls` (object args on
 * the wire as `tool_calls`), and `role: "tool"` results via `tool_name`
 * (Ollama has no tool_call_id; Bridge `toolCallId` maps via name).
 * @param {ChatMessage[]} messages
 * @returns {Array<Record<string, unknown>>}
 */
export function mapMessagesForOllama(messages) {
  const normalized = replayAssistantImagesAsUserMessages(messages);
  /** @type {Map<string, string>} */
  const toolCallIdToName = new Map();
  for (const m of normalized) {
    if (m.role !== "assistant" || !Array.isArray(m.toolCalls)) continue;
    for (const c of m.toolCalls) {
      if (typeof c?.id === "string" && c.id && typeof c.function?.name === "string") {
        toolCallIdToName.set(c.id, c.function.name);
      }
    }
  }

  return normalized.map((m) => {
    const mapped = mapContentForOllama(m.content);
    /** @type {Record<string, unknown>} */
    const out = {
      role: m.role,
      // Ollama requires string content; IPA may use null when only toolCalls.
      content: mapped.content,
    };
    if (mapped.images) {
      out.images = mapped.images;
    }
    if (typeof m.reasoning === "string" && m.reasoning) {
      out.thinking = m.reasoning;
    }
    if (
      m.role === "assistant" &&
      Array.isArray(m.toolCalls) &&
      m.toolCalls.length > 0
    ) {
      out.tool_calls = m.toolCalls.map((c) => ({
        type: "function",
        function: {
          name: c.function.name,
          arguments: parseArgumentsForOllama(c.function.arguments),
        },
      }));
    }
    if (m.role === "tool") {
      const name =
        typeof m.toolCallId === "string" && m.toolCallId
          ? toolCallIdToName.get(m.toolCallId)
          : undefined;
      if (name) {
        out.tool_name = name;
      }
    }
    return out;
  });
}

/**
 * Next free map key at or above `start` (avoids colliding with sparse indices).
 * @param {Map<number, unknown>} toolCallsByIndex
 * @param {number} start
 * @returns {number}
 */
function nextFreeToolCallIndex(toolCallsByIndex, start) {
  let index = start;
  while (toolCallsByIndex.has(index)) index += 1;
  return index;
}

/**
 * True when this chunk is a distinct tool call reusing an occupied index
 * (Ollama quirk: parallel calls often all stream as index 0).
 * @param {{ id: string, name: string, arguments: string }} entry
 * @param {Record<string, unknown>} call
 * @param {Record<string, unknown> | null} fn
 * @returns {boolean}
 */
function isDistinctToolCallAtIndex(entry, call, fn) {
  const incomingId = typeof call.id === "string" && call.id ? call.id : "";
  if (incomingId && entry.id && incomingId !== entry.id) return true;

  const incomingName = typeof fn?.name === "string" && fn.name ? fn.name : "";
  if (incomingName && entry.name && incomingName !== entry.name) return true;

  // Native Ollama: a second complete object-args call at the same index.
  if (
    entry.name &&
    entry.arguments &&
    incomingName &&
    fn?.arguments != null &&
    typeof fn.arguments === "object"
  ) {
    return true;
  }

  return false;
}

/**
 * Normalize streamed Ollama tool_calls into IPA ToolCall entries.
 * Accumulates by index (tc.index or function.index); missing index defaults
 * to 0 so argument deltas continue the in-progress call (OpenAI-compat style).
 * When a chunk reuses an index for a distinct call (different id/name, or a
 * second native object-args payload), allocates the next free index instead
 * of overwriting — Ollama sometimes emits every parallel call as index 0.
 * Arguments may arrive as objects (native) or JSON strings (compat-ish streams).
 * Synthetic ids (`ollama_call_${index}`) are assigned when Ollama omits them.
 * @param {Map<number, { id: string, name: string, arguments: string }>} toolCallsByIndex
 * @param {unknown[]} rawCalls
 */
export function accumulateOllamaToolCalls(toolCallsByIndex, rawCalls) {
  for (const tc of rawCalls) {
    if (!tc || typeof tc !== "object") continue;
    const call = /** @type {Record<string, unknown>} */ (tc);
    const fn =
      call.function && typeof call.function === "object"
        ? /** @type {Record<string, unknown>} */ (call.function)
        : null;
    let index =
      typeof call.index === "number"
        ? call.index
        : typeof fn?.index === "number"
          ? /** @type {number} */ (fn.index)
          : 0;

    let entry = toolCallsByIndex.get(index);
    if (entry && isDistinctToolCallAtIndex(entry, call, fn)) {
      index = nextFreeToolCallIndex(toolCallsByIndex, toolCallsByIndex.size);
      entry = undefined;
    }
    if (!entry) {
      entry = { id: "", name: "", arguments: "" };
      toolCallsByIndex.set(index, entry);
    }

    if (typeof call.id === "string" && call.id) {
      entry.id = call.id;
    }

    if (!fn) continue;

    if (typeof fn.name === "string" && fn.name) {
      entry.name = fn.name;
    }

    if (typeof fn.arguments === "string") {
      entry.arguments += fn.arguments;
    } else if (fn.arguments != null && typeof fn.arguments === "object") {
      // Native Ollama sends a complete arguments object (often once per index).
      entry.arguments = JSON.stringify(fn.arguments);
    }
  }
}

/**
 * @param {Map<number, { id: string, name: string, arguments: string }>} toolCallsByIndex
 * @returns {ToolCall[]}
 */
export function finalizeOllamaToolCalls(toolCallsByIndex) {
  return [...toolCallsByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, entry]) => ({
      id: entry.id || `ollama_call_${index}`,
      type: /** @type {"function"} */ ("function"),
      function: {
        name: entry.name,
        arguments: entry.arguments || "{}",
      },
    }))
    .filter((c) => c.function.name);
}

/**
 * Stream a single Ollama `/api/chat` turn. Hosted web_search looping lives in
 * `runOllamaHostedSearchLoop`; the endpoint is selected by the extension-owned provider adapter.
 *
 * @param {{
 *   model: string,
 *   messages: ChatMessage[],
 *   tools?: Tool[],
 *   toolChoice?: ToolChoice,
 *   options?: import("./types.js").InferenceOptions,
 *   output?: { images?: boolean },
 *   signal: AbortSignal,
 *   onDelta: (content: string) => void,
 *   onReasoningDelta?: (content: string) => void,
 * }} args
 * @returns {Promise<{
 *   model: string,
 *   message: {
 *     role: "assistant",
 *     content: string,
 *     reasoning?: string,
 *     toolCalls?: ToolCall[],
 *   },
 *   usage?: { inputTokens?: number, outputTokens?: number },
 * }>}
 */
export async function streamOllamaChatTurn({
  model,
  messages,
  tools,
  toolChoice,
  options,
  output,
  signal,
  onDelta,
  onReasoningDelta,
}, endpoint = LOCAL_OLLAMA_ENDPOINT) {
    if (!model) {
      throwInference(
        "unavailable",
        endpoint.cloud
          ? "Choose an Ollama Cloud model in the extension."
          : "No Ollama model selected. Pull a model (e.g. ollama pull gemma4) and choose it in the extension."
      );
    }

    await endpoint.prepare();
    assertImagesSupported({ label: "Ollama" }, [], output, { imageOutput: false });
    if (messagesHaveImageParts(messages)) {
      const caps = await ollamaModelCapabilities({ model, signal }, endpoint);
      if (signal.aborted) throwInference("aborted", "Request aborted");
      if (caps.imageInput !== true) {
        throwInference(
          "unavailable",
          `Ollama model "${model}" does not support image input. Choose a vision model.`
        );
      }
    }

    let response;
    try {
      /** @type {Record<string, unknown>} */
      const body = {
        model,
        messages: mapMessagesForOllama(messages),
        stream: true,
      };
      if (tools && tools.length > 0) {
        body.tools = tools;
        // Default matches validateInferenceRequest when tools present.
        body.tool_choice = toolChoice !== undefined ? toolChoice : "auto";
      }
      const effort = options?.reasoningEffort;
      const thinking = effort && effort !== "auto"
        ? await getOllamaThinking(model, { signal }, endpoint)
        : undefined;
      const think = mapReasoningEffortForOllama(effort, thinking);
      if (think !== undefined) {
        body.think = think;
      }
      const temperature = mapTemperatureForOllama(options?.temperature);
      if (temperature !== undefined) {
        body.options = { temperature };
      }

      response = await fetch(`${endpoint.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...endpoint.headers },
        // Omit think for Auto or when supported controls cannot be verified.
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      rethrowNetwork(err, signal, endpoint);
    }

    if (!response.ok) {
      let detail = `Ollama HTTP ${response.status}`;
      try {
        const body = await response.json();
        if (typeof body?.error === "string" && body.error) detail = body.error;
      } catch {
        // ignore parse failure
      }
      if (response.status === 403 && !endpoint.cloud) {
        detail =
          "Ollama rejected the request (HTTP 403). Chrome extensions send a chrome-extension:// Origin that Ollama blocks by default. Reload this extension (so it can strip that header), or restart Ollama with OLLAMA_ORIGINS=chrome-extension://*";
      }
      const code = endpoint.cloud ? ollamaHttpErrorCode(response.status) :
        response.status === 403
          ? "unavailable"
          : response.status === 404
            ? "provider_error"
            : response.status >= 500
              ? "unavailable"
              : "provider_error";
      throwInference(code, detail);
    }

    if (!response.body) {
      throwInference("provider_error", "Ollama response had no body");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let reasoning = "";
    let resolvedModel = model;
    /** @type {{ inputTokens?: number, outputTokens?: number } | undefined} */
    let usage;
    /** @type {Map<number, { id: string, name: string, arguments: string }>} */
    const toolCallsByIndex = new Map();

    /**
     * @param {string} line
     */
    function handleLine(line) {
      const trimmed = line.trim();
      if (!trimmed) return;

      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        return;
      }

      if (typeof parsed.error === "string" && parsed.error) {
        throwInference("provider_error", parsed.error);
      }

      if (typeof parsed.model === "string" && parsed.model) {
        resolvedModel = parsed.model;
      }

      const thinking = parsed.message?.thinking;
      if (typeof thinking === "string" && thinking.length > 0) {
        reasoning += thinking;
        onReasoningDelta?.(thinking);
      }

      const delta = parsed.message?.content;
      if (typeof delta === "string" && delta.length > 0) {
        content += delta;
        onDelta(delta);
      }

      if (Array.isArray(parsed.message?.tool_calls) && parsed.message.tool_calls.length > 0) {
        accumulateOllamaToolCalls(toolCallsByIndex, parsed.message.tool_calls);
      }

      if (parsed.done) {
        const input =
          typeof parsed.prompt_eval_count === "number"
            ? parsed.prompt_eval_count
            : undefined;
        const output =
          typeof parsed.eval_count === "number" ? parsed.eval_count : undefined;
        if (input != null || output != null) {
          usage = { inputTokens: input, outputTokens: output };
        }
      }
    }

    /**
     * @param {boolean} flushRemainder
     */
    function drainBuffer(flushRemainder) {
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        handleLine(line);
      }
      if (flushRemainder && buffer.length > 0) {
        const line = buffer;
        buffer = "";
        handleLine(line);
      }
    }

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (value) {
          buffer += decoder.decode(value, { stream: true });
          drainBuffer(false);
        }
        if (done) {
          buffer += decoder.decode();
          drainBuffer(true);
          break;
        }
      }
    } catch (err) {
      if (/** @type {any} */ (err)?.code) throw err;
      if (signal.aborted || (err && /** @type {Error} */ (err).name === "AbortError")) {
        throwInference("aborted", "Request aborted");
      }
      throw err;
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore
      }
    }

    /** @type {{ role: "assistant", content: string, reasoning?: string, toolCalls?: ToolCall[] }} */
    const message = { role: "assistant", content };
    if (reasoning) {
      message.reasoning = reasoning;
    }
    const toolCalls = finalizeOllamaToolCalls(toolCallsByIndex);
    if (toolCalls.length > 0) {
      message.toolCalls = toolCalls;
    }

    return {
      model: resolvedModel,
      message,
      usage,
    };
}

/** @typedef {import("./types.js").Provider} Provider */

/** @type {Provider} */
export const ollamaProvider = {
  id: "ollama",
  label: "Ollama (local server)",
  getModelCapabilities: ollamaModelCapabilities,
  requiresApiKey: false,
  optionalApiKey: true,
  // Placeholder until /api/tags is queried; never used as a hardcoded catalog.
  defaultModel: "",
  supportsFunctionTools: true,
  hostedTools: Object.freeze(["web_search"]),
  transcription: {
    defaultModel: "lfm3-audio:latest",
    listModels: listOllamaTranscriptionModels,
    acceptedMediaTypes: OLLAMA_TRANSCRIPTION_MEDIA_TYPES,
    maxInputBytes: TRANSCRIPTION_INPUT_MAX_BYTES,
    async listAcceptedMediaTypesForModel({ model, signal }) {
      return (await ollamaModelSupportsTranscription(model, { signal }))
        ? ollamaTranscriptionMediaTypesForModel(model)
        : [];
    },
  },
  transcribe: transcribeOllama,
  synthesis: {
    defaultModel: OLLAMA_SYNTHESIS_DEFAULT_MODEL,
    defaultVoice: OLLAMA_SYNTHESIS_DEFAULT_VOICE,
    listModels: listOllamaSynthesisModels,
    listVoices: listOllamaSynthesisVoices,
    outputMediaTypes: OLLAMA_SYNTHESIS_MEDIA_TYPES,
    maxTextCodePoints: SYNTHESIS_TEXT_MAX_CODE_POINTS,
    maxOutputBytes: SYNTHESIS_OUTPUT_MAX_BYTES,
  },
  synthesize: synthesizeOllama,

  async listModels(args = {}) {
    const entries = await listOllamaTagEntries(args);
    const resolved = await Promise.all(
      entries.map(async (entry) => ({
        entry,
        capabilities:
          entry.capabilities ?? (await probeOllamaCapabilities(entry.id, args)),
      }))
    );
    for (const { entry, capabilities } of resolved) {
      if (!Array.isArray(capabilities)) continue;
      if (capabilities.includes("decision")) decisionModelIds.add(entry.id);
      else decisionModelIds.delete(entry.id);
      rememberOllamaSpeechModel(entry.id, capabilities.includes("speech"));
    }
    return resolved
      .filter(
        ({ entry, capabilities }) =>
          !isOllamaDecisionModel(entry.id) &&
          !isOllamaSpeechModel(entry.id) &&
          (capabilities === null || isOllamaChatCapabilities(capabilities))
      )
      .map(({ entry }) => ({ id: entry.id }));
  },
  decisions: { ...DECISION_LIMITS["ollama"], defaultModel: "nimble", listModels: listOllamaDecisionModels },
  preflightDecide: (args) => preflightSystemOne({ ...args, providerId: "ollama", label: "Ollama" }),
  async decide(args) {
    assertDecisionQuestionLimit("Ollama", DECISION_LIMITS["ollama"].maxQuestions, args.questions);
    if (!(await ollamaModelHasDecision(args.model, { signal: args.signal })))
      throwInference(
        "unavailable",
        "Select an installed local model with Ollama's decision capability."
      );
    assertDecisionMediaSupported({ label: "Ollama", decisions: DECISION_LIMITS["ollama"] }, args.attachments, { inputModalities: decisionImageModelIds.has(args.model) ? ["text", "image"] : ["text"] });
    await ensureOllamaOriginBypass();
    return requestSystemOne({
      ...args,
      providerId: "ollama",
      apiKey: undefined,
      label: "Ollama",
      url: `${OLLAMA_BASE_URL}/v1/systemone`,
    });
  },

  streamChat: withChatErrorBoundary(async function ({
    apiKey,
    model,
    messages,
    tools,
    toolChoice,
    options,
    output,
    signal,
    onDelta,
    onReasoningDelta,
  }) {
    if (isOllamaDecisionModel(model)) {
      throwInference(
        "unavailable",
        "Decision models require method decide, not chat."
      );
    }
    if (isOllamaSpeechModel(model)) {
      throwInference(
        "unavailable",
        "Speech models require method synthesize, not chat."
      );
    }
    if (hostedWebSearchActive(tools, toolChoice)) {
      if (!hasOllamaWebSearchApiKey(apiKey)) {
        throwInference("unavailable", missingOllamaWebSearchKeyMessage());
      }
      let content = "";
      let reasoning = "";
      const result = await runOllamaHostedSearchLoop({
        apiKey: /** @type {string} */ (apiKey),
        tools,
        messages,
        signal,
        streamTurn: ({ messages: turnMessages, tools: turnTools }) =>
          streamOllamaChatTurn({
            model,
            messages: turnMessages,
            tools: turnTools,
            toolChoice,
            options,
            output,
            signal,
            onDelta: (delta) => {
              content += delta;
              onDelta(delta);
            },
            onReasoningDelta: onReasoningDelta
              ? (delta) => {
                  reasoning += delta;
                  onReasoningDelta(delta);
                }
              : undefined,
          }),
      });
      /** @type {{ role: "assistant", content: string, reasoning?: string, toolCalls?: ToolCall[] }} */
      const message = {
        role: "assistant",
        content,
        ...(result.message.toolCalls
          ? { toolCalls: result.message.toolCalls }
          : {}),
      };
      if (reasoning) {
        message.reasoning = reasoning;
      }
      return {
        ...result,
        message,
      };
    }

    return streamOllamaChatTurn({
      model,
      messages,
      tools: filterFunctionTools(tools),
      toolChoice,
      options,
      output,
      signal,
      onDelta,
      onReasoningDelta,
    });
  }),
};
