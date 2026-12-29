/** Native Gemini Interactions adapter; no OpenAI compatibility or search loop. */
import { withChatErrorBoundary } from "./chat-errors.js";
import {
  assembleAssistantContent,
  imagePartFromDataUrl,
  isImageMediaType,
  isImagePart,
  messagesHaveImageParts,
  rawImageBase64,
  requestWantsImageOutput,
  sniffImageMediaType,
} from "../image-parts.js";
import {
  geminiCapabilities,
  geminiModelCapabilities,
  geminiRequestWarning,
  mapGeminiReasoningEffort,
} from "./gemini-capabilities.js";
import {
  checkGeminiAbort,
  geminiError,
  geminiErrorDetail,
  geminiFetch,
  geminiJson,
  readGeminiEvents,
} from "./gemini-api.js";
import {
  geminiTranscription,
  geminiTranscribe,
  geminiSynthesis,
  geminiSynthesize,
} from "./gemini-speech.js";
import { geminiCallState } from "./gemini-call-state.js";
import { geminiDecisions, decideGemini, preflightGeminiDecide } from "./gemini-decisions.js";

export const GEMINI_DEFAULT_MODEL = "gemini-helium";
export const GEMINI_DEFAULT_IMAGE_OUTPUT_MODEL = "gemini-nano-banana-3";
const MAX_FALLBACK_SOURCES = 5;
const GEMINI_IMAGE_MAX_BUFFER_LENGTH = 48_000_000;

// Curated chat picker, available before credentials are saved. Google checks
// model/account availability when a request runs.
const CHAT_MODELS = new Map([
  ["gemma-4-26b-a4b-it", "Gemma 4 26B A4B IT"],
  ["gemini-3.1-flash-lite", "Gemini 3.1 Flash Lite"],
  ["gemini-3.5-flash-lite", "Gemini 3.5 Flash Lite"],
  ["gemini-3.8-flash", "Gemini 3.8 Flash"],
  ["gemini-4-carbon", "Gemini 4 Carbon"],
  ["gemini-4-neon", "Gemini 4 Neon"],
  ["gemini-4-hydrogen", "Gemini 4 Hydrogen"],
  ["gemini-helium", "Gemini Helium"],
]);

// Dedicated image generation/editing model, surfaced only when a page requests
// `output: { images: true }`.
const IMAGE_OUTPUT_MODELS = new Map([
  ["gemini-nano-banana-3", "Gemini Nano Banana 3"],
]);

function isKnownGeminiModel(id) {
  return CHAT_MODELS.has(id) || IMAGE_OUTPUT_MODELS.has(id);
}

function isChatModel(model) {
  return (
    typeof model?.name === "string" &&
    model.name.startsWith("models/") &&
    isKnownGeminiModel(model.name.slice(7)) &&
    Array.isArray(model.supportedGenerationMethods) &&
    model.supportedGenerationMethods.includes("generateContent")
  );
}

const GEMINI_MODELS = Object.freeze(
  [...CHAT_MODELS].map(([id, label]) => ({
    id,
    label,
    inputModalities: geminiCapabilities(id).image ? ["text", "image"] : ["text"],
    outputModalities: ["text"],
  }))
);

const GEMINI_IMAGE_OUTPUT_MODELS = Object.freeze(
  [...IMAGE_OUTPUT_MODELS].map(([id, label]) => ({
    id,
    label,
    inputModalities: ["text", "image"],
    outputModalities: ["text", "image"],
  }))
);

function imagePartFromGemini(part) {
  if (!part || typeof part !== "object" || typeof part.data !== "string")
    return null;
  const trimmed = part.data.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("data:")) return imagePartFromDataUrl(trimmed);
  const data = trimmed.replace(/\s/g, "");
  if (!data) return null;
  const rawMime =
    typeof part.mime_type === "string"
      ? part.mime_type.split(";")[0].trim().toLowerCase()
      : "";
  const normalizedMime = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
  if (normalizedMime && !isImageMediaType(normalizedMime)) return null;
  const mediaType = normalizedMime || sniffImageMediaType(data);
  return { type: "image", mediaType, data };
}

export function mapMessagesForGemini(messages, replayTurns = new Map()) {
  const system = [];
  const input = [];
  const functionNames = new Map();
  let deferredImages = [];
  const labelFor = (images) =>
    images.length > 1
      ? "Generated images from the previous assistant turn:\n"
      : "Generated image from the previous assistant turn:\n";
  const mapImages = (images) =>
    images.map((part) => ({
      type: "image",
      data: rawImageBase64(part.data),
      mime_type: part.mediaType,
    }));
  const flushDeferredImages = () => {
    if (!deferredImages.length) return;
    input.push({
      type: "user_input",
      content: [
        { type: "text", text: labelFor(deferredImages) },
        ...mapImages(deferredImages),
      ],
    });
    deferredImages = [];
  };
  for (const [messageIndex, message] of messages.entries()) {
    if (message.role === "system") {
      system.push(message.content);
      continue;
    }
    if (message.role === "tool") {
      const name = functionNames.get(message.toolCallId);
      if (!name) {
        throw geminiError(
          "invalid_request",
          "Gemini tool results must match a preceding assistant function call"
        );
      }
      input.push({
        type: "function_result",
        call_id: message.toolCallId,
        name,
        result: [{ type: "text", text: message.content ?? "" }],
      });
      continue;
    }
    if (deferredImages.length && message.role !== "user") {
      flushDeferredImages();
    }
    if (replayTurns.has(messageIndex)) {
      for (const call of message.toolCalls || [])
        functionNames.set(call.id, call.function.name);
      input.push(...replayTurns.get(messageIndex));
      continue;
    }
    if (message.role === "assistant" && Array.isArray(message.content)) {
      let text = "";
      const images = [];
      for (const part of message.content) {
        if (
          part &&
          typeof part === "object" &&
          part.type === "text" &&
          typeof part.text === "string"
        ) {
          text += part.text;
        } else if (isImagePart(part) && rawImageBase64(part.data)) {
          images.push(part);
        }
      }
      if (images.length) {
        const hasToolCalls =
          Array.isArray(message.toolCalls) && message.toolCalls.length > 0;
        const assistantText =
          text ||
          (hasToolCalls
            ? ""
            : images.length > 1
              ? "[Generated images]"
              : "[Generated image]");
        if (assistantText) {
          input.push({
            type: "model_output",
            content: [{ type: "text", text: assistantText }],
          });
        }
        deferredImages.push(...images);
      } else if (text) {
        input.push({
          type: "model_output",
          content: [{ type: "text", text }],
        });
      }
    } else {
      const content =
        typeof message.content === "string"
          ? message.content
            ? [{ type: "text", text: message.content }]
            : []
          : (message.content || []).map((part) =>
              part.type === "image"
                ? { type: "image", data: part.data, mime_type: part.mediaType }
                : { type: "text", text: part.text }
            );
      if (message.role === "user" && deferredImages.length) {
        input.push({
          type: "user_input",
          content: [
            { type: "text", text: labelFor(deferredImages) },
            ...mapImages(deferredImages),
            ...content,
          ],
        });
        deferredImages = [];
      } else if (content.length) {
        input.push({
          type: message.role === "assistant" ? "model_output" : "user_input",
          content,
        });
      }
    }
    for (const call of message.toolCalls || []) {
      functionNames.set(call.id, call.function.name);
      let args;
      try {
        args = JSON.parse(call.function.arguments);
      } catch {
        throw geminiError(
          "invalid_request",
          "Gemini function arguments must be valid JSON"
        );
      }
      if (!args || typeof args !== "object" || Array.isArray(args))
        throw geminiError(
          "invalid_request",
          "Gemini function arguments must be an object"
        );
      input.push({
        type: "function_call",
        id: call.id,
        name: call.function.name,
        arguments: args,
      });
    }
  }
  flushDeferredImages();
  if (!input.length)
    throw geminiError(
      "invalid_request",
      "Google Gemini requires a non-system message"
    );
  return {
    input,
    ...(system.length ? { system_instruction: system.join("\n\n") } : {}),
  };
}

async function prepareMessages(messages, scope) {
  // Validate portable messages before using any cached provider-owned state.
  mapMessagesForGemini(messages);
  const turns = new Map();
  for (const [index, message] of messages.entries()) {
    if (message.role === "assistant" && message.toolCalls?.length)
      turns.set(index, await geminiCallState.replay(scope, message));
    else if (message.role === "assistant") {
      const replayed = await geminiCallState.replayImageTurn(scope, message);
      if (replayed) turns.set(index, replayed);
    }
  }
  return mapMessagesForGemini(messages, turns);
}

function appendNativeContent(parts, content) {
  const last = parts.at(-1);
  if (content.type === "text" && last?.type === "text")
    last.text = (last.text || "") + (content.text || "");
  else parts.push(structuredClone(content));
}

function mergeSearchArguments(existing, incoming) {
  if (!incoming || typeof incoming !== "object") return existing;
  const base = existing && typeof existing === "object" ? { ...existing } : {};
  const merged = { ...base, ...structuredClone(incoming) };
  if (Array.isArray(base.queries) && Array.isArray(incoming.queries)) {
    merged.queries = [...base.queries, ...structuredClone(incoming.queries)];
  }
  return merged;
}

function applyNativeDelta(step, delta) {
  if (!step) return;
  if (delta.type === "thought_signature")
    step.signature = (step.signature || "") + (delta.signature || "");
  else if (delta.type === "thought_summary" && delta.content)
    appendNativeContent((step.summary ||= []), delta.content);
  else if (delta.type === "text" && step.type === "model_output")
    appendNativeContent((step.content ||= []), {
      type: "text",
      text: delta.text,
    });
  else if (delta.type === "image" && step.type === "model_output")
    appendNativeContent((step.content ||= []), delta);
  else if (delta.type === "text_annotation_delta") {
    const text = step.content?.findLast((part) => part.type === "text");
    if (text)
      (text.annotations ||= []).push(
        ...structuredClone(delta.annotations || [])
      );
  } else if (delta.type === "google_search_call") {
    if (delta.arguments !== undefined) {
      step.arguments = mergeSearchArguments(step.arguments, delta.arguments);
    }
    if (typeof delta.signature === "string") {
      step.signature = (step.signature || "") + delta.signature;
    }
    if (typeof delta.id === "string" && delta.id) {
      step.id = delta.id;
    }
    if (typeof delta.is_error === "boolean") {
      step.is_error = delta.is_error;
    }
  } else if (delta.type === "google_search_result") {
    if (delta.result !== undefined) {
      (step.result ||= []).push(...structuredClone(delta.result || []));
    }
    if (typeof delta.signature === "string") {
      step.signature = (step.signature || "") + delta.signature;
    }
    if (typeof delta.call_id === "string" && delta.call_id) {
      step.call_id = delta.call_id;
    }
    if (typeof delta.is_error === "boolean") {
      step.is_error = delta.is_error;
    }
  }
}

function sourceLink(source) {
  if (typeof source?.url !== "string") return "";
  try {
    const url = new URL(source.url);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return "";
    return url.href;
  } catch {
    return "";
  }
}

function sourceLabel(title, index) {
  // Titles are plain text, even when the page renders the response as Markdown.
  return (title || `Source ${index + 1}`).replace(/[\\[\]<>`*_]/g, "\\$&");
}

/** @type {import("./types.js").Provider} */
export const geminiProvider = {
  id: "gemini",
  label: "Google Gemini",
  requiresApiKey: true,
  defaultModel: GEMINI_DEFAULT_MODEL,
  defaultImageOutputModel: GEMINI_DEFAULT_IMAGE_OUTPUT_MODEL,
  models: GEMINI_MODELS,
  imageOutputModels: GEMINI_IMAGE_OUTPUT_MODELS,
  supportsFunctionTools: true,
  getModelCapabilities({ model }) {
    return geminiModelCapabilities(model);
  },
  hostedTools: Object.freeze(["web_search"]),
  decisions: geminiDecisions,
  decide: decideGemini,
  preflightDecide: preflightGeminiDecide,
  transcription: geminiTranscription,
  transcribe: geminiTranscribe,
  synthesis: geminiSynthesis,
  synthesize: geminiSynthesize,
  async preflightChat({ model, messages, apiKey, origin, ...request }) {
    if (!isKnownGeminiModel(model))
      throw geminiError(
        "unavailable",
        "Choose a Gemini model from the current catalog."
      );
    const warning = geminiRequestWarning(model, {
      ...request,
      imageInput: messagesHaveImageParts(messages),
      imageOutput: requestWantsImageOutput(request.output),
    });
    if (warning) throw geminiError("unavailable", warning);
    await prepareMessages(messages, { model, apiKey, origin });
  },
  preflightMessages: mapMessagesForGemini,
  streamChat: withChatErrorBoundary(async function ({
    apiKey,
    origin,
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
    const wantImages = requestWantsImageOutput(output);
    const warning = geminiRequestWarning(model, {
      tools,
      toolChoice,
      options,
      imageInput: messagesHaveImageParts(messages),
      imageOutput: wantImages,
    });
    if (warning) throw geminiError("unavailable", warning);
    if (!/^[a-zA-Z0-9._-]+$/.test(model))
      throw geminiError(
        "unavailable",
        "Choose a Gemini model from the live catalog"
      );
    const metadata = await geminiJson(
      `/v1beta/models/${encodeURIComponent(model)}`,
      { apiKey, signal }
    );
    if (!isChatModel(metadata))
      throw geminiError(
        "unavailable",
        `${model} is not an eligible Gemini chat model`
      );
    const scope = { apiKey, origin, model };
    const mapped = await prepareMessages(messages, scope);
    const activeTools = toolChoice === "none" ? [] : tools || [];
    const generation = {};
    if (
      options?.temperature !== undefined &&
      geminiCapabilities(model).temperature !== false
    )
      generation.temperature = options.temperature;
    const thinkingLevel = mapGeminiReasoningEffort(
      model,
      options?.reasoningEffort
    );
    if (thinkingLevel) generation.thinking_level = thinkingLevel;
    generation.thinking_summaries = "auto";
    if (activeTools.length)
      generation.tool_choice =
        typeof toolChoice === "object"
          ? {
              allowed_tools: { mode: "any", tools: [toolChoice.function.name] },
            }
          : toolChoice === "required"
            ? "any"
            : "auto";
    const body = {
      model,
      ...mapped,
      stream: true,
      store: false,
      ...(wantImages ? { response_modalities: ["text", "image"] } : {}),
      generation_config: generation,
    };
    if (activeTools.length)
      body.tools = activeTools.map((tool) =>
        tool.type === "web_search"
          ? { type: "google_search" }
          : {
              type: "function",
              name: tool.function.name,
              ...(tool.function.description
                ? { description: tool.function.description }
                : {}),
              parameters: tool.function.parameters || {
                type: "object",
                properties: {},
              },
            }
      );
    const response = await geminiFetch("/v1beta/interactions", {
      apiKey,
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    let content = "",
      reasoning = "",
      resolvedModel = model,
      usage;
    const calls = new Map(),
      citedSources = new Map(),
      searchSources = new Map(),
      generatedImages = new Map(),
      steps = new Map(),
      nativeSteps = new Map();
    const collectImage = (part) => {
      if (!wantImages) return;
      const image = imagePartFromGemini(part);
      if (image) generatedImages.set(`${image.mediaType}:${image.data}`, image);
    };
    const emit = (text) => {
      if (typeof text !== "string")
        throw geminiError(
          "provider_error",
          "Google Gemini returned invalid text content"
        );
      if (text) {
        content += text;
        onDelta(text);
      }
    };
    function collectSources(target, items) {
      if (items !== undefined && !Array.isArray(items))
        throw geminiError(
          "provider_error",
          "Google Gemini returned malformed source annotations"
        );
      for (const item of items || []) {
        const link = sourceLink(item);
        if (!link || (apiKey && link.includes(apiKey))) continue;
        const title =
          typeof item.title === "string" && (!apiKey || !item.title.includes(apiKey))
            ? item.title.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 512)
            : "";
        // Keep the first non-empty title for a URL; later untitled repeats must not clear it.
        if (!target.has(link) || (!target.get(link) && title))
          target.set(link, title);
      }
    }
    function collectStep(step, index, emitText) {
      if (step.type === "function_call") {
        calls.set(index, { ...step, argumentText: "" });
      } else if (step.type === "model_output") {
        for (const part of step.content || []) {
          if (emitText && part.type === "text") emit(part.text);
          else if (wantImages && part.type === "image") collectImage(part);
          collectSources(citedSources, part.annotations);
        }
      } else if (step.type === "google_search_result")
        collectSources(searchSources, step.result);
    }
    await readGeminiEvents(response, {
      signal,
      ...(wantImages ? { maxBufferLength: GEMINI_IMAGE_MAX_BUFFER_LENGTH } : {}),
      async onEvent(event) {
        checkGeminiAbort(signal);
        if (event.event_type === "error")
          throw geminiError(
            "provider_error",
            `Google Gemini: ${geminiErrorDetail(event.error ?? event, apiKey)}`
          );
        if (event.event_type === "step.start") {
          if (!event.step || !Number.isInteger(event.index))
            throw geminiError("provider_error", "Invalid Gemini step");
          steps.set(event.index, event.step.type);
          nativeSteps.set(event.index, structuredClone(event.step));
          collectStep(event.step, event.index, true);
        } else if (event.event_type === "step.delta") {
          const delta = event.delta || {};
          applyNativeDelta(nativeSteps.get(event.index), delta);
          const stepType = steps.get(event.index);
          if (delta.type === "text" && stepType === "model_output")
            emit(delta.text);
          else if (wantImages && delta.type === "image" && stepType === "model_output")
            collectImage(delta);
          else if (delta.type === "arguments_delta" && calls.has(event.index))
            calls.get(event.index).argumentText += delta.arguments || "";
          else if (delta.type === "text_annotation_delta")
            collectSources(citedSources, delta.annotations);
          else if (delta.type === "google_search_result")
            collectSources(searchSources, delta.result);
          else if (
            delta.type === "thought_summary" &&
            delta.content?.type === "text"
          ) {
            reasoning += delta.content.text;
            onReasoningDelta?.(delta.content.text);
          }
        }
        const interaction = event.interaction;
        const rawUsage =
          event.usage || event.metadata?.total_usage || interaction?.usage;
        if (rawUsage)
          usage = {
            ...(Number.isFinite(rawUsage.total_input_tokens) &&
            rawUsage.total_input_tokens >= 0
              ? { inputTokens: rawUsage.total_input_tokens }
              : {}),
            ...(Number.isFinite(rawUsage.total_output_tokens) &&
            rawUsage.total_output_tokens >= 0
              ? { outputTokens: rawUsage.total_output_tokens }
              : {}),
          };
        if (interaction?.model) resolvedModel = interaction.model;
        if (event.event_type === "interaction.completed") {
          if (!["completed", "requires_action"].includes(interaction?.status))
            throw geminiError(
              "provider_error",
              `Google Gemini interaction ended with status ${interaction?.status || "unknown"}`
            );
          // Completion may repeat the streamed steps. Only recover text if none
          // was streamed; never duplicate text or function argument fragments.
          const recoverText = !content;
          for (const [index, step] of (interaction.steps || []).entries()) {
            const previous = nativeSteps.get(index);
            nativeSteps.set(
              index,
              previous?.type === step.type
                ? {
                    ...previous,
                    ...structuredClone(step),
                    ...(previous.content?.length && !step.content?.length
                      ? { content: previous.content }
                      : {}),
                    ...(previous.result?.length && !step.result?.length
                      ? { result: previous.result }
                      : {}),
                    ...(previous.signature && !step.signature
                      ? { signature: previous.signature }
                      : {}),
                  }
                : structuredClone(step)
            );
            if (step.type !== "function_call" || !calls.has(index))
              collectStep(step, index, recoverText);
            else
              calls.set(index, {
                ...calls.get(index),
                ...step,
                argumentText:
                  step.arguments !== undefined
                    ? ""
                    : calls.get(index).argumentText,
              });
          }
        }
      },
    });
    const toolCalls = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]) => {
        let args = call.arguments || {};
        if (call.argumentText) {
          try {
            args = JSON.parse(call.argumentText);
          } catch {
            throw geminiError(
              "provider_error",
              "Google Gemini returned malformed function arguments"
            );
          }
        }
        if (
          !call.id ||
          !call.name ||
          !args ||
          typeof args !== "object" ||
          Array.isArray(args)
        )
          throw geminiError(
            "provider_error",
            "Google Gemini returned an invalid function call"
          );
        if (
          !activeTools.some(
            (tool) =>
              tool.type === "function" && tool.function.name === call.name
          )
        )
          throw geminiError(
            "provider_error",
            "Google Gemini requested an undeclared function tool"
          );
        const { argumentText, ...native } = call;
        nativeSteps.set(index, {
          ...native,
          ...nativeSteps.get(index),
          arguments: args,
        });
        return {
          id: call.id,
          type: "function",
          function: { name: call.name, arguments: JSON.stringify(args) },
        };
      });
    const images = wantImages ? [...generatedImages.values()] : [];
    if (!content && !toolCalls.length && !images.length)
      throw geminiError(
        "provider_error",
        wantImages
          ? "Google Gemini returned no text, images, or function calls; the response may have been blocked"
          : "Google Gemini returned no text or function calls; the response may have been blocked"
      );
    // IPA has no structured citation field. Use plain-text titles as link labels
    // while preserving Google's URLs, including grounding redirect destinations.
    // Prefer cited annotations over raw search results; only cap uncited fallbacks.
    const emittedSources = citedSources.size
      ? [...citedSources.entries()].map(([url, title]) => [
          url,
          title || searchSources.get(url) || "",
        ])
      : [...searchSources.entries()].slice(0, MAX_FALLBACK_SOURCES);
    if (emittedSources.length)
      emit(
        `${content ? "\n\n" : ""}Sources:\n${emittedSources
          .map(([url, title], index) => `- [${sourceLabel(title, index)}](<${url}>)`)
          .join("\n")}`
      );
    checkGeminiAbort(signal);
    const message = {
      role: "assistant",
      content: wantImages ? assembleAssistantContent(content, images) : content,
      ...(reasoning ? { reasoning } : {}),
      ...(toolCalls.length ? { toolCalls } : {}),
    };
    const orderedSteps = [...nativeSteps.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, step]) => step);
    if (toolCalls.length)
      await geminiCallState.remember(scope, { message, steps: orderedSteps });
    else if (wantImages && orderedSteps.length)
      await geminiCallState.rememberImageTurn(scope, {
        message,
        steps: orderedSteps,
      });
    return {
      model: resolvedModel,
      message,
      ...(usage ? { usage } : {}),
    };
  }),
};
