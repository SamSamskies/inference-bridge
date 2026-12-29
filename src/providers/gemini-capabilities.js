/**
 * Verified optional Interactions capabilities, separate from live discovery.
 * Unknown models can chat, but never inherit tool/media/thinking privileges
 * from a name prefix. Update exact IDs against Google's model cards or live
 * API checks that confirm the relevant native tool steps and output.
 * https://ai.google.dev/gemini-api/docs/google-search#supported_models
 * https://ai.google.dev/gemini-api/docs/models/gemini-3.8-flash
 */
const PROFILES = new Map([
  [
    "gemma-4-26b-a4b-it",
    // Live Interactions checks, 2026-10-23: search steps/citations and correct
    // identification of a randomized PNG with store:false. Other tools unverified.
    { image: true, search: true },
  ],
  [
    "gemini-3.1-flash-lite",
    // Live app checks, 2026-10-23: hosted search and image input both passed.
    { image: true, search: true },
  ],
  [
    "gemini-4-carbon",
    {
      image: true,
      functions: true,
      search: true,
      mixed: true,
      thinking: ["low", "medium", "high"],
    },
  ],
  [
    "gemini-4-neon",
    // https://aistudio.google.com/docs/whats-new-gemini-4-neon
    // https://aistudio.google.com/docs/function-calling#native-tools
    {
      image: true,
      functions: true,
      search: true,
      mixed: true,
      thinking: ["low", "medium", "high", "xhigh"],
      temperature: false,
    },
  ],
  [
    "gemini-4-hydrogen",
    // https://aistudio.google.com/docs/whats-new-gemini-4-hydrogen
    // https://aistudio.google.com/docs/function-calling#native-tools
    // https://aistudio.google.com/docs/thinking#thinking-levels
    {
      image: true,
      functions: true,
      search: true,
      mixed: true,
      thinking: ["low", "medium", "high", "xhigh"],
    },
  ],
  [
    "gemini-helium",
    // https://aistudio.google.com/docs/models/gemini-helium
    // https://aistudio.google.com/docs/function-calling#native-tools
    // https://aistudio.google.com/docs/thinking#thinking-levels
    {
      image: true,
      functions: true,
      search: true,
      mixed: true,
      thinking: ["minimal", "low", "medium", "high", "xhigh"],
      temperature: false,
    },
  ],
  [
    "gemini-3.8-flash",
    {
      image: true,
      functions: true,
      search: true,
      mixed: true,
      thinking: ["low", "medium", "high"],
    },
  ],
  [
    "gemini-3.6-flash",
    {
      image: true,
      functions: true,
      search: true,
      mixed: true,
      thinking: ["minimal", "low", "medium", "high"],
    },
  ],
  [
    "gemini-3.5-flash-lite",
    {
      image: true,
      functions: true,
      search: true,
      mixed: true,
      thinking: ["minimal", "low", "medium", "high"],
    },
  ],
  [
    "gemini-3.1-pro-preview",
    {
      image: true,
      functions: true,
      search: true,
      mixed: false,
      thinking: ["low", "medium", "high"],
    },
  ],
  [
    "gemini-3-flash-preview",
    { image: true, functions: true, search: true, mixed: true },
  ],
  [
    "gemini-nano-banana-3",
    // https://aistudio.google.com/docs/models/gemini-nano-banana-3
    {
      image: true,
      imageOutput: true,
      search: true,
      thinking: ["minimal", "medium", "high"],
      temperature: false,
    },
  ],
]);

export function geminiCapabilities(model) {
  return PROFILES.get(model) || {};
}

export function geminiModelCapabilities(model) {
  return {
    imageInput: geminiCapabilities(model).image === true ? true : null,
    imageOutput: geminiCapabilities(model).imageOutput === true,
  };
}

export function geminiModelNote(model) {
  return model === "gemini-3.1-pro-preview"
    ? "Gemini 3.1 Pro is currently a preview model."
    : "";
}

/** IPA preferences are best effort; `none` minimizes mandatory thinking. */
export function mapGeminiReasoningEffort(model, effort) {
  if (!effort || effort === "auto") return undefined;
  const levels = geminiCapabilities(model).thinking;
  if (effort === "none") return levels?.[0];
  return levels?.includes(effort) ? effort : undefined;
}

/** Empty string means this request is supported by the verified profile. */
export function geminiRequestWarning(model, request = {}) {
  const caps = geminiCapabilities(model);
  const activeTools = request.toolChoice === "none" ? [] : request.tools || [];
  const search = activeTools.some((tool) => tool.type === "web_search");
  const functions = activeTools.some((tool) => tool.type === "function");
  const choose = "Choose a model with verified support in Inference Bridge.";
  if (request.imageOutput && geminiModelCapabilities(model).imageOutput !== true)
    return `Image generation is not supported for ${model}. ${choose}`;
  if (!request.imageOutput && geminiCapabilities(model).imageOutput === true)
    return `${model} is an image generation model and cannot be used for plain text chat. ${choose}`;
  if (request.imageInput && geminiModelCapabilities(model).imageInput !== true)
    return `Image input is not verified for ${model}. ${choose}`;
  if (search && !caps.search)
    return `Google Search grounding is not verified for ${model}. ${choose}`;
  if (functions && !caps.functions)
    return `Function tools are not verified for ${model}. ${choose}`;
  if (search && functions && !caps.mixed)
    return `${model} cannot combine Google Search and function tools. Use separate requests or a supported Gemini 3 model.`;
  return "";
}
