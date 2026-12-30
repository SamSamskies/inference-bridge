/** PPQ chat and provider-executed Auto web search. Catalogs for other methods
 * belong to their own descriptors; /v1/models is only the chat catalog.
 */
import { preflightSystemOne } from "./system-one.js";
import { DECISION_LIMITS } from "./decision-limits.js";
import { withChatErrorBoundary } from "./chat-errors.js";
import { streamOpenAICompatChat } from "./openai-compat-stream.js";
import { omitHostedWebSearchIfNone } from "./hosted-tools.js";
import {
  assertImagesSupported,
  messagesHaveImageParts,
  requestWantsImageOutput,
} from "../image-parts.js";
import {
  PPQ_DEFAULT_DECISION_MODEL,
  decidePPQ,
  isPPQDecisionModel,
  listPPQDecisionModels,
} from "./ppq-decisions.js";
import { ppqTranscription, ppqSynthesis, transcribePPQ, synthesizePPQ } from "./ppq-speech.js";
import { isPPQSpeechModel } from "./ppq-speech-catalog.js";

export const PPQ_BASE_URL = "https://api.ppq.ai";
const CATALOG_MAX_AGE_MS = 60_000;
let catalog = new Map();
let listedAt = 0;

function fail(code, message) {
  throw Object.assign(new Error(message), { name: "InferenceError", code });
}

function checkAbort(signal) {
  if (signal?.aborted) fail("aborted", "Request aborted");
}

function assertChatModel(model) {
  if (!model?.trim()) fail("unavailable", "Choose a PayPerQ chat model in Options or the approval dialog.");
  // :online enables search outside the tools/approval boundary, even with none.
  if (model.split(":").slice(1).some((suffix) => suffix.toLowerCase() === "online")) {
    fail("invalid_request", "PayPerQ :online models always enable search. Remove :online and request the approved web_search tool instead.");
  }
  if (isPPQDecisionModel(model)) {
    fail("unavailable", "PayPerQ decision models require method decide, not chat.");
  }
  if (isPPQSpeechModel(model)) {
    fail("unavailable", "PayPerQ speech models require method transcribe or synthesize, not chat.");
  }
}

/** Public discovery never sends a stored key. Failed refreshes do not reuse
 * stale capability proof; callers can still manually enter a chat model ID. */
export async function listPPQModels({ signal, imageOutput } = {}) {
  checkAbort(signal);
  catalog = new Map();
  listedAt = 0;
  let response;
  try {
    response = await fetch(`${PPQ_BASE_URL}/v1/models`, { signal });
  } catch (cause) {
    checkAbort(signal);
    if (cause?.name === "AbortError") fail("aborted", "Request aborted");
    fail("unavailable", "Could not load PayPerQ models. Retry or enter a model ID manually.");
  }
  checkAbort(signal);
  if (!response.ok) fail(response.status >= 500 ? "unavailable" : "provider_error", `PayPerQ HTTP ${response.status} listing models. Retry or enter a model ID manually.`);
  let body;
  try {
    body = await response.json();
  } catch (cause) {
    checkAbort(signal);
    if (cause?.name === "AbortError") fail("aborted", "Request aborted");
    fail("provider_error", "PayPerQ returned invalid JSON listing models.");
  }
  checkAbort(signal);
  if (!Array.isArray(body?.data)) fail("provider_error", "PayPerQ returned an invalid chat model catalog.");
  const next = new Map();
  for (const entry of body.data) {
    const id = typeof entry?.id === "string" ? entry.id.trim() : "";
    if (!id || (entry.type && entry.type !== "chat")) continue;
    try { assertChatModel(id); } catch { continue; }
    const rawInput = entry.architecture?.input_modalities;
    const rawOutput = entry.architecture?.output_modalities;
    const input = Array.isArray(rawInput) ? rawInput.filter((v) => typeof v === "string") : null;
    const output = Array.isArray(rawOutput) ? rawOutput.filter((v) => typeof v === "string") : null;
    const isRouter = entry.architecture?.tokenizer === "Router";
    const imageInput = input ? input.includes("image") : null;
    const modelImageOutput = output ? output.includes("image") : null;
    const outputText = !output || output.length === 0 || output.includes("text");
    next.set(id, {
      info: {
        id,
        ...(typeof entry.name === "string" && entry.name ? { label: entry.name } : {}),
        ...(input ? { inputModalities: input } : {}),
        ...(output ? { outputModalities: output } : {}),
      },
      imageInput,
      imageOutput: modelImageOutput,
      outputText,
      isRouter,
    });
  }
  catalog = next;
  listedAt = Date.now();
  return [...next.values()]
    .filter((entry) =>
      imageOutput === true
        ? entry.imageOutput === true
        : entry.isRouter || (entry.imageOutput !== true && entry.outputText)
    )
    .map(({ info }) => info)
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** @type {import("./types.js").Provider} */
export const ppqProvider = {
  id: "ppq",
  label: "PayPerQ",
  requiresApiKey: true,
  defaultModel: "auto",
  supportsFunctionTools: true,
  hostedTools: Object.freeze(["web_search"]),
  preflightDecide: (args) => preflightSystemOne({ ...args, providerId: "ppq", label: "PayPerQ" }),
  decisions: {
    ...DECISION_LIMITS.ppq,
    defaultModel: PPQ_DEFAULT_DECISION_MODEL,
    listModels: listPPQDecisionModels,
  },
  decide: decidePPQ,
  transcription: ppqTranscription,
  synthesis: ppqSynthesis,
  transcribe: transcribePPQ,
  synthesize: synthesizePPQ,
  listModels: listPPQModels,
  imageOutputCatalog: true,
  async getModelCapabilities({ model, signal }) {
    if (!listedAt || Date.now() - listedAt >= CATALOG_MAX_AGE_MS) await listPPQModels({ signal });
    const entry = catalog.get(model);
    return {
      imageInput: entry?.imageInput ?? null,
      imageOutput: entry?.imageOutput ?? null,
    };
  },
  preflightChat({ model }) { assertChatModel(model); },
  streamChat: withChatErrorBoundary(async function (args) {
    assertChatModel(args.model);
    if (!args.apiKey?.trim()) fail("unavailable", "PayPerQ API key not configured. Add it in Options.");
    const wantImages = requestWantsImageOutput(args.output);
    const wantImageInput = messagesHaveImageParts(args.messages);
    const caps = wantImages || wantImageInput
      ? await this.getModelCapabilities(args)
      : { imageInput: false, imageOutput: false };
    assertImagesSupported(this, args.messages, args.output, caps);
    const tools = omitHostedWebSearchIfNone(args.tools, args.toolChoice);
    const result = await streamOpenAICompatChat({
      ...args,
      tools,
      ...(wantImages
        ? {
            extraBody: {
              modalities: catalog.get(args.model)?.outputText === false ? ["image"] : ["image", "text"],
            },
          }
        : {}),
      includeAssistantImages: wantImages,
      url: `${PPQ_BASE_URL}/chat/completions`,
      label: "PayPerQ",
      mapStatus(status, detail) {
        const hint = status === 402 ? "Check your PayPerQ balance and API-key spending limit."
          : status === 401 || status === 403 ? "Check your PayPerQ API key in Options."
          : "Check the selected model and its tool support, or try another PayPerQ model.";
        return { code: status >= 500 ? "unavailable" : "provider_error", message: `${detail || `PayPerQ HTTP ${status}`} ${hint}` };
      },
    });
    // Hosted search must be consumed by PPQ, never handed to page code as an
    // undeclared executable function. Ordinary declared function calls survive.
    const declared = new Set((tools || []).filter((t) => t.type === "function").map((t) => t.function.name));
    if (result.message.toolCalls?.some((call) => !declared.has(call.function.name))) {
      fail("provider_error", "PayPerQ returned an undeclared function call. Hosted web search must run server-side; try another model.");
    }
    return result;
  }),
};
