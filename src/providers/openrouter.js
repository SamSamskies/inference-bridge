/**
 * OpenRouter chat Completions streaming adapter.
 * Models are discovered via the public GET /api/v1/models catalog.
 */

import { assertDecisionMediaSupported } from "../decision-media.js";
import { DECISION_LIMITS, assertDecisionQuestionLimit } from "./decision-limits.js";
import { withChatErrorBoundary } from "./chat-errors.js";
import { requestSystemOne, preflightSystemOne } from "./system-one.js";
import {
  assertImagesSupported,
  messagesHaveImageParts,
  requestWantsImageOutput,
} from "../image-parts.js";
import {
  mapToolsForOpenRouter,
  omitHostedWebSearchIfNone,
} from "./hosted-tools.js";
import { streamOpenAICompatChat } from "./openai-compat-stream.js";
import {
  OPENROUTER_DEFAULT_SYNTHESIS_MODEL,
  OPENROUTER_DEFAULT_SYNTHESIS_VOICE,
  OPENROUTER_DEFAULT_TRANSCRIPTION_MODEL,
  OPENROUTER_TRANSCRIPTION_MEDIA_TYPES,
  listOpenRouterSynthesisModels,
  listOpenRouterTranscriptionModels,
  openRouterMediaTypesForModel,
  openRouterLanguageHint,
  openRouterVoicesForModel,
  synthesizeOpenRouter,
  transcribeOpenRouter,
} from "./openrouter-speech.js";
import {
  SYNTHESIS_OUTPUT_MAX_BYTES,
  SYNTHESIS_TEXT_MAX_CODE_POINTS,
  TRANSCRIPTION_INPUT_MAX_BYTES,
} from "../speech.js";

export const OPENROUTER_DEFAULT_DECISION_MODEL = "typesafe/jev-1.13";
const decisionsOnlyModelIds = new Set([OPENROUTER_DEFAULT_DECISION_MODEL]);
let decisionCatalog = null;
let decisionCatalogListedAt = 0;
const DECISION_CATALOG_MAX_AGE_MS = 60_000;

export function isOpenRouterDecisionModel(model) {
  return (
    typeof model === "string" &&
    (decisionsOnlyModelIds.has(model) ||
      /^~?typesafe\/jev(?:-(?:\d|latest|preview)|$)/i.test(model))
  );
}

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const OPENROUTER_CHAT_URL = `${OPENROUTER_BASE_URL}/chat/completions`;
const OPENROUTER_MODELS_URL = `${OPENROUTER_BASE_URL}/models`;
const OPENROUTER_DECISION_MODELS_URL = `${OPENROUTER_MODELS_URL}?output_modalities=decisions`;

/** @type {Map<string, { inputImage: boolean | null, outputImage: boolean | null, outputText: boolean }>} */
const modalitiesByModel = new Map();

/**
 * @param {unknown} value
 * @returns {string[]}
 */
function stringList(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((v) => typeof v === "string");
}

/**
 * @param {string} id
 * @param {unknown} architecture
 */
function rememberModalities(id, architecture) {
  const arch =
    architecture && typeof architecture === "object" && !Array.isArray(architecture)
      ? /** @type {Record<string, unknown>} */ (architecture)
      : {};
  const input = stringList(arch.input_modalities);
  const output = stringList(arch.output_modalities);
  modalitiesByModel.set(id, {
    inputImage: Array.isArray(arch.input_modalities) ? input.includes("image") : null,
    outputImage: Array.isArray(arch.output_modalities) ? output.includes("image") : null,
    outputText: output.length === 0 || output.includes("text"),
  });
}

/**
 * Catalog lookup used by streamChat and Always-allow skip. Lists models if needed.
 * @param {string} model
 * @param {{ signal?: AbortSignal }} [args]
 * @returns {Promise<{ inputImage: boolean | null, outputImage: boolean | null, outputText: boolean }>}
 */
export async function openrouterModelModalities(model, { signal } = {}) {
  if (!model) return { inputImage: null, outputImage: null, outputText: true };
  const cached = modalitiesByModel.get(model);
  if (cached) return cached;
  await listOpenRouterModels({ signal });
  return (
    modalitiesByModel.get(model) || {
      inputImage: null,
      outputImage: null,
      outputText: true,
    }
  );
}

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
 * @param {number} status
 * @param {string} detail
 * @returns {{ code: string, message: string }}
 */
function mapOpenRouterStatus(status, detail) {
  if (status === 401 || status === 403) {
    return { code: "provider_error", message: detail };
  }
  if (status === 402) {
    return {
      code: "provider_error",
      message: detail || "OpenRouter account has insufficient credits.",
    };
  }
  if (status === 429) {
    return { code: "provider_error", message: detail };
  }
  if (status === 503 || status >= 500) {
    return { code: "unavailable", message: detail };
  }
  return { code: "provider_error", message: detail };
}

export function resetOpenRouterModalitiesCache() {
  modalitiesByModel.clear();
}

export function resetOpenRouterDecisionCatalog() {
  decisionCatalog = null;
  decisionCatalogListedAt = 0;
  decisionsOnlyModelIds.clear();
  decisionsOnlyModelIds.add(OPENROUTER_DEFAULT_DECISION_MODEL);
}

/**
 * OpenRouter `:batch` slugs are Async Batch API-only (POST /api/beta/batches).
 * They cannot be used with interactive chat completions / streaming.
 * @param {string} model
 * @returns {boolean}
 */
export function isOpenRouterBatchModel(model) {
  return typeof model === "string" && model.endsWith(":batch");
}

/**
 * @param {string} model
 * @returns {string}
 */
function openRouterBatchModelMessage(model) {
  const syncTwin = model.slice(0, -":batch".length);
  const hint = syncTwin
    ? ` Use "${syncTwin}" for interactive chat, or pick a non-batch model.`
    : " Pick a non-batch model for interactive chat.";
  return `OpenRouter model "${model}" is Batch API-only and cannot be used for interactive chat.${hint}`;
}

/**
 * Read a public model catalog without sending the stored API key.
 * @param {string} url
 * @param {{ signal?: AbortSignal }} [args]
 * @returns {Promise<Array<Record<string, any>>>}
 */
async function fetchOpenRouterModelEntries(url, { signal } = {}) {
  let response;
  try {
    response = await fetch(url, { signal });
  } catch (err) {
    if (
      signal?.aborted ||
      (err && /** @type {Error} */ (err).name === "AbortError")
    ) {
      throwInference("aborted", "Request aborted");
    }
    throwInference(
      "unavailable",
      err instanceof Error
        ? err.message
        : "Network error contacting OpenRouter while listing models"
    );
  }

  if (!response.ok) {
    throwInference(
      response.status >= 500 ? "unavailable" : "provider_error",
      `OpenRouter HTTP ${response.status} listing models`
    );
  }

  let body;
  try {
    body = await response.json();
  } catch (err) {
    if (signal?.aborted || err?.name === "AbortError")
      throwInference("aborted", "Request aborted");
    throwInference(
      "provider_error",
      "OpenRouter returned invalid JSON for /api/v1/models"
    );
  }
  if (signal?.aborted) throwInference("aborted", "Request aborted");

  return Array.isArray(body?.data) ? body.data : [];
}

/** The public models endpoint defaults to text output; decisions need a filter. */
export async function listOpenRouterDecisionModels(args = {}) {
  const entries = await fetchOpenRouterModelEntries(
    OPENROUTER_DECISION_MODELS_URL,
    args
  );
  const models = new Map();
  for (const entry of entries) {
    const id = typeof entry?.id === "string" ? entry.id.trim() : "";
    if (
      !id ||
      isOpenRouterBatchModel(id) ||
      !stringList(entry?.architecture?.output_modalities).includes("decisions")
    )
      continue;
    decisionsOnlyModelIds.add(id);
    models.set(id, {
      id,
      ...(typeof entry.name === "string" && entry.name
        ? { label: entry.name }
        : {}),
      inputModalities: stringList(entry.architecture.input_modalities),
      outputModalities: ["decisions"],
    });
  }
  decisionCatalog = [...models.values()].sort((a, b) =>
    a.id.localeCompare(b.id)
  );
  decisionCatalogListedAt = Date.now();
  return decisionCatalog.map((model) => ({ ...model }));
}

/** List interactive chat models, excluding batch and known decision models. */
export async function listOpenRouterModels(args = {}) {
  const entries = await fetchOpenRouterModelEntries(
    OPENROUTER_MODELS_URL,
    args
  );
  /** @type {import("./types.js").ModelInfo[]} */
  const models = [];
  for (const entry of entries) {
    const id = typeof entry?.id === "string" ? entry.id : "";
    if (
      id &&
      stringList(entry?.architecture?.output_modalities).includes("decisions")
    ) {
      decisionsOnlyModelIds.add(id);
    }
    if (!id || isOpenRouterBatchModel(id) || isOpenRouterDecisionModel(id))
      continue;
    rememberModalities(id, entry?.architecture);
    const input = stringList(entry?.architecture?.input_modalities);
    const output = stringList(entry?.architecture?.output_modalities);
    const isRouter = entry?.architecture?.tokenizer === "Router";
    if (args.imageOutput === true) {
      if (!output.includes("image")) continue;
    } else if (
      !isRouter &&
      (output.includes("image") || (output.length > 0 && !output.includes("text")))
    ) {
      continue;
    }
    const label =
      typeof entry?.name === "string" && entry.name ? entry.name : undefined;
    /** @type {import("./types.js").ModelInfo} */
    const info = { id };
    if (label) info.label = label;
    if (input.length) info.inputModalities = input;
    if (output.length) info.outputModalities = output;
    models.push(info);
  }
  models.sort((a, b) => a.id.localeCompare(b.id));
  return models;
}

/** @typedef {import("./types.js").Provider} Provider */

/** @type {Provider} */
export const openrouterProvider = {
  id: "openrouter",
  label: "OpenRouter",
  requiresApiKey: true,
  // Placeholder until /api/v1/models is queried; Auto Router is a safe starter.
  defaultModel: "openrouter/auto",
  supportsFunctionTools: true,
  hostedTools: Object.freeze(["web_search"]),
  decisions: {
    ...DECISION_LIMITS["openrouter"],
    defaultModel: OPENROUTER_DEFAULT_DECISION_MODEL,
    listModels: listOpenRouterDecisionModels,
  },
  preflightDecide: (args) => preflightSystemOne({ ...args, providerId: "openrouter", label: "OpenRouter" }),
  async decide(args) {
    assertDecisionQuestionLimit("OpenRouter", DECISION_LIMITS["openrouter"].maxQuestions, args.questions);
    if (!args.apiKey?.trim())
      throwInference("unavailable", "OpenRouter API key not configured.");
    if (
      !decisionCatalog ||
      Date.now() - decisionCatalogListedAt >= DECISION_CATALOG_MAX_AGE_MS
    ) {
      await listOpenRouterDecisionModels({ signal: args.signal });
    }
    if (!decisionCatalog.some((entry) => entry.id === args.model)) {
      throwInference(
        "unavailable",
        `Unknown OpenRouter Decisions model: ${args.model}.`
      );
    }
    assertDecisionMediaSupported({ label: "OpenRouter", decisions: DECISION_LIMITS["openrouter"] }, args.attachments, decisionCatalog.find((entry) => entry.id === args.model));
    return requestSystemOne({
      ...args,
      providerId: "openrouter",
      label: "OpenRouter",
      url: "https://openrouter.ai/api/alpha/decisions",
    });
  },
  transcription: {
    defaultModel: OPENROUTER_DEFAULT_TRANSCRIPTION_MODEL,
    listModels: listOpenRouterTranscriptionModels,
    acceptedMediaTypes: OPENROUTER_TRANSCRIPTION_MEDIA_TYPES,
    maxInputBytes: TRANSCRIPTION_INPUT_MAX_BYTES,
    listAcceptedMediaTypesForModel: openRouterMediaTypesForModel,
    validateLanguageHint: openRouterLanguageHint,
  },
  synthesis: {
    defaultModel: OPENROUTER_DEFAULT_SYNTHESIS_MODEL,
    defaultVoice: OPENROUTER_DEFAULT_SYNTHESIS_VOICE,
    listModels: listOpenRouterSynthesisModels,
    async listVoices({ model, signal } = {}) {
      return openRouterVoicesForModel(
        model || OPENROUTER_DEFAULT_SYNTHESIS_MODEL,
        signal ? { signal } : {}
      );
    },
    outputMediaTypes: Object.freeze(["audio/mpeg"]),
    maxTextCodePoints: SYNTHESIS_TEXT_MAX_CODE_POINTS,
    maxOutputBytes: SYNTHESIS_OUTPUT_MAX_BYTES,
  },
  transcribe: transcribeOpenRouter,
  synthesize: synthesizeOpenRouter,

  listModels: listOpenRouterModels,
  imageOutputCatalog: true,
  async getModelCapabilities({ model, signal }) {
    const caps = await openrouterModelModalities(model, { signal });
    return { imageInput: caps.inputImage, imageOutput: caps.outputImage };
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
    if (isOpenRouterDecisionModel(model)) {
      throwInference(
        "unavailable",
        "Decision models require method decide, not chat."
      );
    }
    if (!model) {
      throwInference(
        "unavailable",
        "No OpenRouter model selected. Choose a model in the extension Options or approval dialog."
      );
    }
    if (isOpenRouterBatchModel(model)) {
      throwInference("invalid_request", openRouterBatchModelMessage(model));
    }

    const wantImages = requestWantsImageOutput(output);
    const wantImageInput = messagesHaveImageParts(messages);
    /** @type {{ inputImage: boolean | null, outputImage: boolean | null, outputText: boolean }} */
    let caps = { inputImage: false, outputImage: false, outputText: true };
    if (wantImages || wantImageInput) {
      caps = await openrouterModelModalities(model, { signal });
    }
    if (wantImages && !caps.outputImage) {
      throwInference(
        "unavailable",
        `OpenRouter model "${model}" does not generate images. Choose a model whose output modalities include image.`
      );
    }
    if (wantImageInput && !caps.inputImage) {
      throwInference(
        "unavailable",
        `OpenRouter model "${model}" does not accept image input. Choose a vision-capable model.`
      );
    }
    assertImagesSupported(this, messages, output, {
      imageInput: caps.inputImage,
      imageOutput: caps.outputImage,
    });

    const mappedTools = mapToolsForOpenRouter(
      omitHostedWebSearchIfNone(tools, toolChoice)
    );
    /** @type {Record<string, unknown>} */
    const extraBody = {};
    if (wantImages) {
      extraBody.modalities = caps.outputText ? ["image", "text"] : ["image"];
    }
    return streamOpenAICompatChat({
      url: OPENROUTER_CHAT_URL,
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
      ...(Object.keys(extraBody).length > 0 ? { extraBody } : {}),
      includeAssistantImages: wantImages,
      signal,
      onDelta,
      onReasoningDelta,
      label: "OpenRouter",
      mapStatus: mapOpenRouterStatus,
    });
  }),
};
