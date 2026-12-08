/**
 * Static one-click presets for OpenAI-compatible servers in Options.
 * Presets only prefill the custom server form; saving still goes through the
 * existing per-origin optional_host_permissions and compat:<uuid> flow.
 */

/**
 * @typedef {{
 *   href: string,
 *   label: string,
 * }} CompatPresetLink
 *
 * @typedef {{
 *   id: string,
 *   name: string,
 *   baseUrl: string,
 *   category: "cloud" | "local",
 *   requiresApiKey: boolean,
 *   webSearch?: import("../src/providers/hosted-tools.js").CompatWebSearchConfig,
 *   hint?: string,
 *   setupLink?: CompatPresetLink,
 * }} CompatPreset
 */

/**
 * @param {CompatPreset} preset
 * @returns {CompatPreset}
 */
function freezePreset(preset) {
  return Object.freeze({
    ...preset,
    ...(preset.webSearch
      ? { webSearch: Object.freeze({ ...preset.webSearch }) }
      : {}),
    ...(preset.setupLink
      ? { setupLink: Object.freeze({ ...preset.setupLink }) }
      : {}),
  });
}

/** @type {readonly CompatPreset[]} */
export const COMPAT_PRESETS = Object.freeze([
  freezePreset({
    id: "vercel-ai-gateway",
    name: "Vercel AI Gateway",
    baseUrl: "https://ai-gateway.vercel.sh/v1",
    category: "cloud",
    requiresApiKey: true,
    webSearch: {
      mode: "chat_completions",
      toolType: "vercel:perplexity_search",
    },
    hint: "API key required. Hosted web search defaults to vercel:perplexity_search (editable, e.g. vercel:exa_search or vercel:parallel_search).",
    setupLink: {
      href: "https://vercel.com/docs/ai-gateway/authentication",
      label: "Get a Vercel AI Gateway API key",
    },
  }),
  freezePreset({
    id: "xai-grok",
    name: "xAI / Grok",
    baseUrl: "https://api.x.ai/v1",
    category: "cloud",
    requiresApiKey: true,
    webSearch: { mode: "responses" },
    hint: "API key required. Hosted web search uses the Responses API (/responses).",
    setupLink: {
      href: "https://console.x.ai/",
      label: "Get an xAI API key",
    },
  }),
  freezePreset({
    id: "deepseek",
    name: "DeepSeek",
    baseUrl: "https://api.deepseek.com/v1",
    category: "cloud",
    requiresApiKey: true,
    hint: "API key required.",
    setupLink: {
      href: "https://platform.deepseek.com/api_keys",
      label: "Get a DeepSeek API key",
    },
  }),
  freezePreset({
    id: "groq",
    name: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    category: "cloud",
    requiresApiKey: true,
    hint: "API key required.",
    setupLink: {
      href: "https://console.groq.com/keys",
      label: "Get a Groq API key",
    },
  }),
  freezePreset({
    id: "mistral",
    name: "Mistral",
    baseUrl: "https://api.mistral.ai/v1",
    category: "cloud",
    requiresApiKey: true,
    hint: "API key required.",
    setupLink: {
      href: "https://console.mistral.ai/api-keys",
      label: "Get a Mistral API key",
    },
  }),
  freezePreset({
    id: "venice-ai",
    name: "Venice AI",
    baseUrl: "https://api.venice.ai/api/v1",
    category: "cloud",
    requiresApiKey: true,
    webSearch: { mode: "responses" },
    hint: "API key required. Hosted web search uses the Responses API (/responses).",
    setupLink: {
      href: "https://venice.ai/settings/api",
      label: "Get a Venice AI API key",
    },
  }),
  freezePreset({
    id: "lm-studio",
    name: "LM Studio",
    baseUrl: "http://127.0.0.1:1234",
    category: "local",
    requiresApiKey: false,
    hint: "Local server — API key is optional.",
    setupLink: {
      href: "https://lmstudio.ai/docs/developer/openai-compat",
      label: "LM Studio OpenAI-compatibility docs",
    },
  }),
  freezePreset({
    id: "llama-cpp",
    name: "llama.cpp",
    baseUrl: "http://127.0.0.1:8080",
    category: "local",
    requiresApiKey: false,
    hint: "Local server — API key is optional.",
    setupLink: {
      href: "https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md",
      label: "llama.cpp server docs",
    },
  }),
  freezePreset({
    id: "vllm",
    name: "vLLM",
    baseUrl: "http://127.0.0.1:8000",
    category: "local",
    requiresApiKey: false,
    hint: "Local server — API key is optional.",
    setupLink: {
      href: "https://docs.vllm.ai/en/latest/serving/openai_compatible_server.html",
      label: "vLLM OpenAI-compatible server docs",
    },
  }),
  freezePreset({
    id: "maple-ai",
    name: "Maple AI (Proxy)",
    baseUrl: "http://127.0.0.1:8080",
    category: "local",
    requiresApiKey: true,
    hint: "Requires the local Maple proxy running on port 8080 (Maple desktop app or maple-proxy) and a Maple API key.",
    setupLink: {
      href: "https://trymaple.ai/",
      label: "Get a Maple API key",
    },
  }),
  freezePreset({
    id: "routstrd",
    name: "routstrd",
    baseUrl: "http://127.0.0.1:8009",
    category: "local",
    requiresApiKey: false,
    hint: "Local Routstr daemon on port 8009 — no API key needed (use port 8008 with a key for routstrd-auth).",
    setupLink: {
      href: "https://github.com/Routstr/routstrd",
      label: "routstrd docs",
    },
  }),
]);

/**
 * Return presets supported on the current browser build.
 * Safari builds only allow HTTPS origins for custom servers.
 * @param {{ safari?: boolean }} [options]
 * @returns {CompatPreset[]}
 */
export function getCompatPresets({ safari = false } = {}) {
  if (!safari) return [...COMPAT_PRESETS];
  return COMPAT_PRESETS.filter((preset) => {
    if (preset.category === "local") return false;
    try {
      return new URL(preset.baseUrl).protocol === "https:";
    } catch {
      return false;
    }
  });
}

/**
 * Look up a preset by id, respecting browser filtering.
 * @param {string} id
 * @param {{ safari?: boolean }} [options]
 * @returns {CompatPreset | undefined}
 */
export function findCompatPreset(id, options = {}) {
  if (typeof id !== "string" || !id) return undefined;
  return getCompatPresets(options).find((preset) => preset.id === id);
}
