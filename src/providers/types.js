/**
 * Shared provider contract. Adapters and the registry import this typedef so
 * the shape cannot drift between openai.js / ollama.js / openrouter.js.
 */

/**
 * null is unknown (missing model metadata or failed discovery). Only adapters
 * whose native protocol already forwards unverified image input may opt into
 * imageInputPassthrough; this does not claim that the model supports vision.
 * Discovered/catalog-gated adapters must fail closed on unknown results.
 * @typedef {{
 *   imageInput: boolean | null,
 *   imageOutput: boolean | null,
 *   imageInputPassthrough?: boolean,
 *   imageInputNote?: string,
 * }} ModelCapabilities
 */

/**
 * @typedef {{
 *   id: string,
 *   label?: string,
 *   inputModalities?: string[],
 *   outputModalities?: string[],
 * }} ModelInfo
 */

/**
 * @typedef {{
 *   id: string,
 *   label?: string,
 * }} VoiceInfo
 */

/**
 * Operation-scoped catalogs deliberately do not reuse the provider's chat
 * defaultModel/models fields.
 * @typedef {{
 *   defaultModel: string,
 *   models?: readonly (string | ModelInfo)[],
 *   listModels?: (args?: { signal?: AbortSignal, apiKey?: string, imageOutput?: boolean }) => Promise<ModelInfo[]>,
 *   acceptedMediaTypes: readonly string[],
 *   maxInputBytes?: number,
 *   validateLanguageHint?: (language: string) => void,
 *   listAcceptedMediaTypesForModel?: (args: {
 *     model: string,
 *     signal?: AbortSignal,
 *     apiKey?: string,
 *   }) => Promise<string[]>,
 * }} TranscriptionDescriptor
 *
 * @typedef {{
 *   defaultModel: string,
 *   defaultVoice: string,
 *   models?: readonly (string | ModelInfo)[],
 *   listModels?: (args?: { signal?: AbortSignal, apiKey?: string, imageOutput?: boolean }) => Promise<ModelInfo[]>,
 *   voices?: readonly (string | VoiceInfo)[],
 *   listVoices?: (args?: {
 *     model?: string,
 *     signal?: AbortSignal,
 *     apiKey?: string,
 *   }) => Promise<VoiceInfo[]>,
 *   outputMediaTypes: readonly string[],
 *   maxTextCodePoints?: number,
 *   maxOutputBytes?: number,
 * }} SynthesisDescriptor
 */

/**
 * OpenAI-style function tool call (arguments are a JSON string).
 * @typedef {{
 *   id: string,
 *   type: "function",
 *   function: { name: string, arguments: string },
 * }} ToolCall
 */

/**
 * Bridge-experimental tool definition. Hosted `{ type: "web_search" }` is
 * forwarded on OpenAI (Responses), Anthropic (Messages server tool), and
 * OpenRouter and PayPerQ (Chat Completions). Ollama maps it to function tools and
 * Inference Bridge executes `https://ollama.com/api/web_search` (and
 * `web_fetch`) when an Ollama account API key is configured.
 * `toolChoice: "none"` omits hosted search (including the Ollama loop).
 * Adapters that do not honor hosted search fail closed with `unavailable`.
 * @typedef {{
 *   type: "function",
 *   function: {
 *     name: string,
 *     description?: string,
 *     parameters?: object,
 *   },
 * } | { type: "web_search" }} Tool
 */

/**
 * @typedef {"auto" | "none" | "required" | { type: "function", function: { name: string } }} ToolChoice
 */

/**
 * IPA generation preferences.
 * @typedef {"auto" | "none" | "low" | "medium" | "high" | "xhigh"} ReasoningEffort
 * @typedef {{
 *   reasoningEffort?: ReasoningEffort,
 *   temperature?: number,
 * }} InferenceOptions
 */

/**
 * @typedef {{ type: "text", text: string }} TextPart
 * Wire image part after the page injector. Page-facing `request` also accepts
 * `{ type: "image", url }` and `{ data: Blob }`; inject.js resolves those here.
 * @typedef {{
 *   type: "image",
 *   mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif",
 *   data: string,
 * }} ImagePart
 * @typedef {TextPart | ImagePart} ContentPart
 *
 * @typedef {{
 *   role: string,
 *   content: string | ContentPart[] | null,
 *   reasoning?: string,
 *   toolCalls?: ToolCall[],
 *   toolCallId?: string,
 * }} ChatMessage
 */

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   requiresApiKey: boolean,
 *   optionalApiKey?: boolean,
 *   defaultModel: string,
 *   defaultImageOutputModel?: string,
 *   supportsFunctionTools?: boolean,
 *   getModelCapabilities?: (args: { model: string, apiKey?: string, signal?: AbortSignal }) => ModelCapabilities | Promise<ModelCapabilities>,
 *   hostedTools?: readonly string[],
 *   models?: readonly (string | ModelInfo)[],
 *   imageOutputModels?: readonly (string | ModelInfo)[],
 *   imageOutputCatalog?: boolean,
 *   listModels?: (args?: { signal?: AbortSignal, apiKey?: string, imageOutput?: boolean }) => Promise<ModelInfo[]>,
 *   decisions?: {
 *     maxQuestions?: number,
 *     maxBodyBytes?: number,
 *     imageMediaTypes?: readonly string[],
 *     maxImageBytes?: number,
 *     maxImagePixels?: number,
 *     maxTotalImageBytes?: number,
 *     maxMediaBodyBytes?: number,
 *     imageInputRequiresModelCapability?: boolean,
 *     defaultModel: string,
 *     models?: readonly (string | ModelInfo)[],
 *     listModels?: (args?: { signal?: AbortSignal, apiKey?: string }) => Promise<ModelInfo[]>,
 *   },
 *   decide?: (args: {
 *     apiKey?: string,
 *     model: string,
 *     state: string | Record<string, unknown> | unknown[],
 *     attachments?: Array<{ type: "image", mediaType: string, data: string }>,
 *     questions: Record<string, DecideQuestion>,
 *     signal: AbortSignal,
 *   }) => Promise<{
 *     model: string,
 *     answers: Record<string, DecideAnswer>,
 *     usage?: { inputTokens?: number, outputTokens?: number },
 *   }>,
 *   transcription?: TranscriptionDescriptor,
 *   synthesis?: SynthesisDescriptor,
 *   preflightMessages?: (messages: ChatMessage[]) => void,
 *   preflightDecide?: (args: { model: string, state: string | Record<string, unknown> | unknown[], questions: Record<string, DecideQuestion>, attachments?: Array<{ type: "image", mediaType: string, data: string }>, signal: AbortSignal }) => unknown | Promise<unknown>,
 *   preflightChat?: (args: { model: string, messages: ChatMessage[], apiKey?: string, signal?: AbortSignal, origin?: string, tools?: Tool[], toolChoice?: ToolChoice, options?: InferenceOptions, output?: { images?: boolean } }) => void | Promise<void>,
 *   transcribe?: (args: {
 *     apiKey?: string,
 *     model: string,
 *     audio: {
 *       data: Blob,
 *       mediaType: string,
 *       byteLength: number,
 *     },
 *     language?: string,
 *     signal: AbortSignal,
 *     onDelta: (content: string) => void | Promise<void>,
 *   }) => Promise<{
 *     model: string,
 *     transcript: { text: string, language?: string },
 *     usage?: { inputSeconds?: number },
 *   }>,
 *   synthesize?: (args: {
 *     apiKey?: string,
 *     model: string,
 *     voice: string,
 *     text: string,
 *     mediaType: "audio/mpeg" | "audio/wav",
 *     signal: AbortSignal,
 *     onAudioDelta: (data: Uint8Array) => void | Promise<void>,
 *   }) => Promise<{
 *     model: string,
 *     audio: {
 *       mediaType: "audio/mpeg" | "audio/wav",
 *       byteLength: number,
 *     },
 *     usage?: { inputCharacters?: number, outputSeconds?: number },
 *   }>,
 *   streamChat: (args: {
 *     apiKey?: string,
 *     origin?: string,
 *     model: string,
 *     messages: ChatMessage[],
 *     tools?: Tool[],
 *     toolChoice?: ToolChoice,
 *     options?: InferenceOptions,
 *     output?: { images?: boolean },
 *     signal: AbortSignal,
 *     onDelta: (content: string) => void,
 *     onReasoningDelta?: (content: string) => void,
 *   }) => Promise<{
 *     model: string,
 *     message: {
 *       role: "assistant",
 *       content: string | ContentPart[],
 *       reasoning?: string,
 *       toolCalls?: ToolCall[],
 *     },
 *     usage?: { inputTokens?: number, outputTokens?: number },
 *   }>
 * }} Provider
 */

/**
 * Bridge-experimental, not normative IPA. No page-owned provider/model fields.
 * @typedef {{ type: "noul", instructions: string, criteria?: { true?: string, false?: string } } |
 *   { type: "choice", instructions: string, criteria: Record<string, string | null> } |
 *   { type: "score", instructions: string, criteria: string[] }} DecideQuestion
 * @typedef {{ type: "noul", noul: number } |
 *   { type: "choice", choice: string, confidence: number, probabilities: Record<string, number> } |
 *   { type: "score", score: number, confidence: number, probabilities: Record<string, number>, legend: Record<string, string> } |
 *   { type: "refusal" }} DecideAnswer
 */
export {};
