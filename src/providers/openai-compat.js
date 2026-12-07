/**
 * Factory for user-configured OpenAI-compatible endpoints
 * (LM Studio, llama.cpp, vLLM, LocalAI, proxies, etc.).
 */

import { withChatErrorBoundary } from "./chat-errors.js";
import { resolveModelCapabilities } from "./model-capabilities.js";
import { assertImagesSupported } from "../image-parts.js";
import {
  HOSTED_WEB_SEARCH,
  assertHostedWebSearchSupported,
  hostedWebSearchActive,
  mapToolsForCompatWebSearch,
  normalizeCompatWebSearch,
  omitHostedWebSearchIfNone,
} from "./hosted-tools.js";
import {
  filterFunctionTools,
  streamOpenAICompatChat,
} from "./openai-compat-stream.js";
import { streamOpenAIResponsesChat } from "./openai-responses.js";
import {
  hasHostPermissionForBaseUrl,
} from "../host-permissions.js";
import { ensureLoopbackOriginBypassForBaseUrl } from "../loopback-origin-bypass.js";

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
 * @param {string} baseUrl
 * @param {string} label
 * @returns {Promise<void>}
 */
async function ensureReady(baseUrl, label) {
  const allowed = await hasHostPermissionForBaseUrl(baseUrl);
  if (!allowed) {
    throwInference(
      "unavailable",
      `Host permission not granted for ${label}. Re-save the endpoint in extension Options to allow access.`
    );
  }
  try {
    await ensureLoopbackOriginBypassForBaseUrl(baseUrl);
  } catch (err) {
    console.warn("Failed to install loopback Origin bypass", err);
  }
}

/**
 * @param {{ id: string, name: string, baseUrl: string, webSearch?: import("./hosted-tools.js").CompatWebSearchConfig }} endpoint
 * @returns {import("./types.js").Provider & { optionalApiKey: true, baseUrl: string }}
 */
export function createOpenAICompatProvider(endpoint) {
  const { id, name, baseUrl } = endpoint;
  const webSearch = normalizeCompatWebSearch(endpoint.webSearch);
  const label = name;
  const modelsUrl = `${baseUrl}/models`;
  const chatUrl = `${baseUrl}/chat/completions`;
  const responsesUrl = `${baseUrl}/responses`;

  return {
    id,
    label,
    requiresApiKey: false,
    optionalApiKey: true,
    baseUrl,
    defaultModel: "",
    supportsFunctionTools: true,
    getModelCapabilities() {
      return {
        imageInput: null,
        imageOutput: false,
        imageInputPassthrough: true,
        imageInputNote: "Image parts are forwarded as Chat Completions image_url. The selected model must support vision.",
      };
    },
    hostedTools: Object.freeze(webSearch ? [HOSTED_WEB_SEARCH] : []),

    async listModels({ signal, apiKey } = {}) {
      // Host-permission failures must propagate: swallowing them as [] makes the
      // UI offer free-text entry while streamChat still fails on ensureReady.
      await ensureReady(baseUrl, label);

      /** @type {Record<string, string>} */
      const headers = {};
      if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
      }

      let response;
      try {
        response = await fetch(modelsUrl, { headers, signal });
      } catch {
        return [];
      }

      if (!response.ok) return [];

      let body;
      try {
        body = await response.json();
      } catch {
        return [];
      }

      const entries = Array.isArray(body?.data) ? body.data : [];
      /** @type {import("./types.js").ModelInfo[]} */
      const models = [];
      for (const entry of entries) {
        const modelId = typeof entry?.id === "string" ? entry.id : "";
        if (!modelId) continue;
        const modelLabel =
          typeof entry?.name === "string" && entry.name ? entry.name : undefined;
        models.push(modelLabel ? { id: modelId, label: modelLabel } : { id: modelId });
      }
      models.sort((a, b) => a.id.localeCompare(b.id));
      return models;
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
      assertImagesSupported(this, messages, output, await resolveModelCapabilities(this, { model, apiKey, signal }));
      if (!model) {
        throwInference(
          "unavailable",
          `No model selected for ${label}. Choose a model in the extension Options or approval dialog.`
        );
      }

      await ensureReady(baseUrl, label);

      assertHostedWebSearchSupported(this, tools, toolChoice);
      const toolsForRequest = omitHostedWebSearchIfNone(tools, toolChoice);
      if (
        webSearch?.mode === "responses" &&
        hostedWebSearchActive(toolsForRequest, toolChoice)
      ) {
        return streamOpenAIResponsesChat({
          url: responsesUrl,
          label,
          apiKey,
          model,
          messages,
          tools: toolsForRequest,
          toolChoice,
          ...(options ? { options } : {}),
          signal,
          onDelta,
          onReasoningDelta,
        });
      }

      if (
        webSearch?.mode === "chat_completions" &&
        hostedWebSearchActive(toolsForRequest, toolChoice)
      ) {
        const mappedTools = mapToolsForCompatWebSearch(
          toolsForRequest,
          webSearch.toolType
        );
        const result = await streamOpenAICompatChat({
          url: chatUrl,
          apiKey,
          model,
          messages,
          ...(mappedTools
            ? {
                tools: mappedTools,
                ...(toolChoice !== undefined ? { toolChoice } : {}),
              }
            : {}),
          ...(options ? { options } : {}),
          signal,
          onDelta,
          onReasoningDelta,
          label,
        });
        // Hosted search must run server-side; never expose an undeclared tool
        // call to page code if the custom server treats it as a client call.
        const declared = new Set(
          (toolsForRequest || [])
            .filter((t) => t?.type === "function" && t.function?.name)
            .map((t) => t.function.name)
        );
        if (
          result.message.toolCalls?.some(
            (call) => !declared.has(call.function.name)
          )
        ) {
          throwInference(
            "provider_error",
            `${label} returned an undeclared function call. Hosted web search must run server-side; check the server's web search configuration or try another model.`
          );
        }
        return result;
      }

      const functionTools = filterFunctionTools(toolsForRequest);
      return streamOpenAICompatChat({
        url: chatUrl,
        apiKey,
        model,
        messages,
        ...(functionTools
          ? {
              tools: functionTools,
              ...(toolChoice !== undefined ? { toolChoice } : {}),
            }
          : {}),
        ...(options ? { options } : {}),
        signal,
        onDelta,
        onReasoningDelta,
        label,
      });
    }),
  };
}
