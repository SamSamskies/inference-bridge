import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listProviders, providerSupportsMethod } from "../../src/providers/registry.js";
import { openaiModelSupportsImageOutput } from "../../src/providers/openai-capabilities.js";
import { geminiCapabilities } from "../../src/providers/gemini-capabilities.js";
import { COMPAT_PRESETS, getCompatPresets } from "../../ui/compat-presets.js";
import { renderIcon } from "./icons.mjs";
import { escapeHtml } from "./markdown.mjs";

const LIB_DIR = dirname(fileURLToPath(import.meta.url));
const SITE_DIR = dirname(LIB_DIR);
const REPO_ROOT = dirname(SITE_DIR);

export const STORES = Object.freeze([
  {
    browser: "Chrome",
    platforms: "Desktop",
    url: "https://chromewebstore.google.com/detail/inference-bridge/ekjldffogogadhfhgkibgkfdhhikfamd",
    icon: "chrome.png",
  },
  {
    browser: "Firefox",
    platforms: "Desktop 140+ & Android 142+",
    url: "https://addons.mozilla.org/en-US/firefox/addon/inference-bridge/",
    icon: "firefox.png",
  },
  {
    browser: "Safari",
    platforms: "macOS 15+, iOS & iPadOS 18+",
    url: "https://apps.apple.com/us/app/inference-bridge/id6836825154",
    icon: "safari.png",
  },
]);

export const PRIORITY_PROVIDER_GUIDES = Object.freeze({
  gemini: "/providers/google-ai-studio/",
  ollama: "/providers/ollama/",
  "ollama-cloud": "/providers/ollama-cloud/",
  ppq: "/providers/payperq/",
  "openai-compatible": "/providers/openai-compatible/",
});

const PROVIDER_PRESENTATION = Object.freeze({
  ollama: {
    name: "Ollama",
    kind: "Local",
    logo: "ollama.svg",
    intro: "Run models on your own machine in Chrome or Firefox.",
    browsers: "Chrome, Firefox",
    auth: "None for local inference (optional Ollama key for web search)",
    catalogNote: "Installed local models via /api/tags",
    imageInput: "Model-dependent (/api/show vision)",
    imageOutput: "No",
    pills: ["Chat", "Vision", "Tools", "Web search", "Decisions", "Speech"],
  },
  gemini: {
    name: "Google AI Studio",
    kind: "Cloud",
    logo: "gemini-color.svg",
    intro: "Use Google Gemini models with a Google AI Studio key.",
    browsers: "Chrome, Firefox, Safari",
    auth: "Google AI Studio API key",
    catalogNote: "Curated Gemini & Gemma models",
    imageInput: "Verified models",
    imageOutput: "No",
    pills: ["Chat", "Vision", "Tools", "Web search", "Decisions", "Speech"],
  },
  openai: {
    name: "OpenAI",
    kind: "Cloud",
    logo: "openai.svg",
    intro: "Connect GPT models and dedicated audio endpoints.",
    browsers: "Chrome, Firefox, Safari",
    auth: "OpenAI API key",
    catalogNote: "Curated GPT models",
    imageInput: "Model-dependent (passthrough)",
    imageOutput: "GPT-4o / 4.1 / 5 / 6 / o3",
    pills: ["Chat", "Vision", "Tools", "Image output", "Web search", "Decisions", "Speech"],
    setupNote:
      "Add your OpenAI API key in Options → Providers, pick a GPT model, and save. Audio transcription and synthesis use dedicated OpenAI models configured under Options → Speech.",
    setupLinkHref: "/privacy/#data-sent-to-third-parties",
    setupLinkLabel: "About OpenAI data handling",
  },
  anthropic: {
    name: "Anthropic",
    kind: "Cloud",
    logo: "anthropic.svg",
    intro: "Bring your Anthropic API key to chat with Claude.",
    browsers: "Chrome, Firefox, Safari",
    auth: "Anthropic API key",
    catalogNote: "Curated Claude models",
    imageInput: "Model-dependent (passthrough)",
    imageOutput: "No",
    pills: ["Chat", "Vision", "Tools", "Web search"],
    setupNote:
      "Select Anthropic under Options → Providers, paste a key from the Anthropic Console, and choose a Claude model. Uses the Anthropic Messages API.",
    setupLinkHref: "/privacy/#data-sent-to-third-parties",
    setupLinkLabel: "About Anthropic data handling",
  },
  "on-device": {
    name: "Chrome On-device",
    kind: "Local",
    logo: "chrome.png",
    intro: "Use Chrome’s built-in model on a supported device. No API key.",
    browsers: "Chrome only",
    auth: "None",
    catalogNote: "Browser-chosen Prompt API model",
    imageInput: "Prompt API (device-dependent)",
    imageOutput: "No",
    pills: ["Chat", "Tools (flag)", "Experimental decisions"],
    setupNote:
      "In a supported Chrome installation, choose On-device under Options → Providers and click Install to download the browser-chosen model. Availability depends on hardware and Chrome flags.",
    setupLinkHref: "/privacy/#data-sent-to-third-parties",
    setupLinkLabel: "About on-device processing",
  },
  openrouter: {
    name: "OpenRouter",
    kind: "Cloud",
    logo: "openrouter.svg",
    intro: "Choose from a live catalog of models with one key.",
    browsers: "Chrome, Firefox, Safari",
    auth: "OpenRouter API key",
    catalogNote: "Live /api/v1/models catalog",
    imageInput: "Catalog-gated",
    imageOutput: "Catalog-gated",
    pills: ["Chat", "Vision", "Tools", "Image output", "Web search", "Decisions", "Speech"],
    setupNote:
      "Enter an OpenRouter API key in Options → Providers, then pick any model from the live catalog or keep openrouter/auto.",
    setupLinkHref: "/privacy/#data-sent-to-third-parties",
    setupLinkLabel: "About OpenRouter data handling",
  },
  "ollama-cloud": {
    name: "Ollama Cloud",
    kind: "Cloud",
    logo: "ollama.svg",
    intro: "Connect directly to hosted Ollama models without a local install.",
    browsers: "Chrome, Firefox, Safari",
    auth: "Ollama account API key",
    catalogNote: "Live Ollama Cloud /api/tags catalog",
    imageInput: "Model-dependent (/api/show vision)",
    imageOutput: "No",
    pills: ["Chat", "Vision", "Tools", "Web search", "Decisions", "Speech"],
  },
  ppq: {
    name: "PayPerQ",
    kind: "Cloud",
    logo: "payperq.webp",
    intro: "Use your PPQ key to access a hosted model catalog.",
    browsers: "Chrome, Firefox, Safari",
    auth: "PayPerQ API key",
    catalogNote: "Live /v1/models catalog",
    imageInput: "Catalog-gated",
    imageOutput: "No",
    pills: ["Chat", "Vision", "Tools", "Web search", "Decisions", "Speech"],
  },
  "openai-compatible": {
    name: "OpenAI-compatible",
    kind: "Custom",
    logo: null,
    intro: "Add your own local server or hosted HTTPS endpoint.",
    browsers: "Chrome, Firefox (HTTPS/loopback), Safari (HTTPS only)",
    auth: "Optional API key",
    catalogNote: "/v1/models or manual model ID",
    imageInput: "Model-dependent (passthrough)",
    imageOutput: "No",
    pills: ["Chat", "Vision", "Tools", "Web search (optional)", "Presets"],
  },
});

const DIRECTORY_ORDER = [
  "ollama",
  "gemini",
  "openai",
  "anthropic",
  "on-device",
  "openrouter",
  "ollama-cloud",
  "ppq",
  "openai-compatible",
];

function formatStaticModels(models) {
  if (!Array.isArray(models)) return [];
  return models.map((entry) =>
    typeof entry === "string"
      ? { id: entry, label: entry }
      : { id: entry.id, label: entry.label || entry.id }
  );
}

export function loadExtensionMetadata() {
  const manifest = JSON.parse(readFileSync(join(REPO_ROOT, "manifest.json"), "utf8"));
  const privacyMarkdown = readFileSync(join(REPO_ROOT, "PRIVACY.md"), "utf8");
  const updatedMatch = privacyMarkdown.match(/^\*\*Last updated:\*\*\s*(.+)$/m);
  const privacyUpdated = updatedMatch ? updatedMatch[1].trim() : "";

  const builtInProviders = listProviders();
  const byId = new Map(builtInProviders.map((provider) => [provider.id, provider]));

  const providers = DIRECTORY_ORDER.map((id) => {
    const presentation = PROVIDER_PRESENTATION[id];
    const provider = byId.get(id);
    if (!provider && id !== "openai-compatible") {
      throw new Error(`Missing built-in provider "${id}" in src/providers/registry.js`);
    }

    const staticModels = provider ? formatStaticModels(provider.models) : [];
    const verifiedGeminiImage =
      id === "gemini"
        ? staticModels.some((m) => geminiCapabilities(m.id).image === true)
        : false;
    const verifiedOpenAIImageOut =
      id === "openai"
        ? staticModels.some((m) => openaiModelSupportsImageOutput(m.id))
        : false;

    const capabilities = provider
      ? {
          chat: providerSupportsMethod(provider, "chat"),
          functionTools: Boolean(provider.supportsFunctionTools),
          webSearch:
            Array.isArray(provider.hostedTools) &&
            provider.hostedTools.includes("web_search"),
          decisions: providerSupportsMethod(provider, "decide"),
          transcribe: providerSupportsMethod(provider, "transcribe"),
          synthesize: providerSupportsMethod(provider, "synthesize"),
          imageInput:
            id === "gemini"
              ? verifiedGeminiImage
                ? presentation.imageInput
                : "No"
              : presentation.imageInput,
          imageOutput:
            id === "openai" && verifiedOpenAIImageOut
              ? presentation.imageOutput
              : presentation.imageOutput,
          transcriptionMediaTypes: provider.transcription?.acceptedMediaTypes ?? [],
          synthesisMediaTypes: provider.synthesis?.outputMediaTypes ?? [],
        }
      : {
          chat: true,
          functionTools: true,
          webSearch: false,
          decisions: false,
          transcribe: false,
          synthesize: false,
          imageInput: presentation.imageInput,
          imageOutput: presentation.imageOutput,
          transcriptionMediaTypes: [],
          synthesisMediaTypes: [],
        };

    return {
      id,
      name: presentation.name,
      registryLabel: provider?.label || presentation.name,
      kind: presentation.kind,
      logo: presentation.logo,
      intro: presentation.intro,
      browsers: presentation.browsers,
      auth: presentation.auth,
      defaultModel: provider?.defaultModel || "",
      staticModels,
      liveCatalog: Boolean(provider?.listModels),
      catalogNote: presentation.catalogNote,
      guideRoute: PRIORITY_PROVIDER_GUIDES[id] || null,
      setupNote: presentation.setupNote || null,
      setupLinkHref: presentation.setupLinkHref || null,
      setupLinkLabel: presentation.setupLinkLabel || null,
      pills: presentation.pills,
      capabilities,
    };
  });

  const safariCompatPresetIds = new Set(
    getCompatPresets({ safari: true }).map((preset) => preset.id)
  );

  return {
    version: manifest.version,
    description: manifest.description,
    hostPermissions: manifest.host_permissions,
    privacyMarkdown,
    privacyUpdated,
    providers,
    builtInCount: builtInProviders.length,
    compatPresets: [...COMPAT_PRESETS],
    safariCompatPresetIds,
  };
}

export function renderInstallLinksHtml({ compact = false } = {}) {
  return STORES.map(({ browser, platforms, url, icon }) => {
    const label =
      compact && browser === "Chrome"
        ? `<span class="add">Add to </span>${escapeHtml(browser)}`
        : escapeHtml(browser);
    const suffix = compact
      ? `<small class="sr-only">for ${escapeHtml(platforms)}</small>`
      : `<small>${escapeHtml(platforms)}</small>${renderIcon("external")}`;
    return `<a href="${escapeHtml(url)}"><img src="/assets/${escapeHtml(icon)}" width="25" height="25" alt=""><span>${label}</span>${suffix}</a>`;
  }).join("\n");
}

export function renderProviderCardsHtml(providers) {
  return providers
    .map((provider) => {
      const mark = provider.logo
        ? `<img class="${provider.logo.endsWith(".svg") && !provider.logo.includes("color") ? "mono" : ""}" src="/assets/${escapeHtml(provider.logo)}" alt="" width="36" height="36">`
        : renderIcon("custom");
      const searchText = [
        provider.name,
        provider.registryLabel,
        provider.kind,
        provider.intro,
        provider.browsers,
        provider.setupNote,
        ...provider.pills,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      const action = provider.guideRoute
        ? `<a class="text-link" href="${escapeHtml(provider.guideRoute)}">Setup guide ${renderIcon("arrow")}</a>`
        : [
            `<details class="setup-notes">`,
            `  <summary>Setup notes</summary>`,
            `  <p>${escapeHtml(provider.setupNote || "")}</p>`,
            `  <a class="text-link" href="${escapeHtml(provider.setupLinkHref || "/privacy/")}">${escapeHtml(provider.setupLinkLabel || "Privacy details")} ${renderIcon("arrow")}</a>`,
            `</details>`,
          ].join("\n        ");
      const dataAttrs = [
        `data-provider-id="${escapeHtml(provider.id)}"`,
        `data-registry-label="${escapeHtml(provider.registryLabel)}"`,
        `data-kind="${escapeHtml(provider.kind)}"`,
        `data-search-text="${escapeHtml(searchText)}"`,
        `data-provider-name="${escapeHtml(provider.name)}"`,
      ];
      return [
        `<li ${dataAttrs.join(" ")}>`,
        `  <div class="card-top">`,
        `    <span class="mark">${mark}</span>`,
        `    <span class="kind">${renderIcon(provider.kind.toLowerCase())}${escapeHtml(provider.kind)}</span>`,
        `  </div>`,
        `  <h2>${escapeHtml(provider.name)}</h2>`,
        `  <p>${escapeHtml(provider.intro)}</p>`,
        `  <div class="pills">${provider.pills.map((pill) => `<span>${escapeHtml(pill)}</span>`).join("")}</div>`,
        `  ${action}`,
        `</li>`,
      ].join("\n");
    })
    .join("\n");
}

function yesNo(value) {
  return value ? "Yes" : "—";
}

const DECISION_SUPPORT_LABELS = Object.freeze({
  gemini: "Yes (with images)",
  openai: "Yes (with images)",
  ollama: "Yes (vision models)",
  "ollama-cloud": "Yes (vision models)",
  openrouter: "Yes (catalog vision)",
  ppq: "Yes (text only)",
  "on-device": "Experimental (text only)",
});

const SYNTHESIS_MEDIA_LABELS = Object.freeze({
  "audio/mpeg": "MP3",
  "audio/wav": "WAV",
});

function formatSpeechCell(provider) {
  const { transcribe, synthesize, synthesisMediaTypes } = provider.capabilities;
  if (!transcribe && !synthesize) return "—";
  const parts = [];
  if (transcribe) parts.push("Transcribe");
  if (synthesize) {
    const formats = synthesisMediaTypes
      .map((type) => SYNTHESIS_MEDIA_LABELS[type] || type)
      .filter(Boolean);
    parts.push(formats.length ? `Synthesize (${formats.join(", ")})` : "Synthesize");
  }
  const summary = parts.join(" + ");
  return provider.id === "ollama" || provider.id === "ollama-cloud"
    ? `${summary} — model-dependent`
    : summary;
}

export function renderCapabilityMatrixHtml(providers) {
  const rows = providers
    .map((p) => {
      const nameCell = p.guideRoute
        ? `<a href="${escapeHtml(p.guideRoute)}">${escapeHtml(p.name)}</a>`
        : escapeHtml(p.name);
      const speech = formatSpeechCell(p);
      const decisions = p.capabilities.decisions
        ? DECISION_SUPPORT_LABELS[p.id] || "Yes"
        : "—";
      const searchVal =
        p.id === "openai-compatible" ? "Preset / server config" : yesNo(p.capabilities.webSearch);
      return [
        `<tr>`,
        `  <th scope="row">${nameCell}</th>`,
        `  <td data-label="Type">${escapeHtml(p.kind)}</td>`,
        `  <td data-label="Auth">${escapeHtml(p.auth)}</td>`,
        `  <td data-label="Chat &amp; tools">${p.capabilities.chat && p.capabilities.functionTools ? "Chat + tools" : yesNo(p.capabilities.chat)}</td>`,
        `  <td data-label="Web search">${escapeHtml(searchVal)}</td>`,
        `  <td data-label="Images">${escapeHtml(p.capabilities.imageOutput !== "No" ? `${p.capabilities.imageInput} / Out: ${p.capabilities.imageOutput}` : p.capabilities.imageInput)}</td>`,
        `  <td data-label="Decisions">${escapeHtml(decisions)}</td>`,
        `  <td data-label="Speech">${escapeHtml(speech)}</td>`,
        `  <td data-label="Browsers">${escapeHtml(p.browsers)}</td>`,
        `</tr>`,
      ].join("\n");
    })
    .join("\n");

  return [
    `<div class="table-wrap" role="region" aria-label="Provider capabilities table" tabindex="0">`,
    `  <table>`,
    `    <thead>`,
    `      <tr>`,
    `        <th scope="col">Provider</th>`,
    `        <th scope="col">Type</th>`,
    `        <th scope="col">Auth</th>`,
    `        <th scope="col">Chat &amp; tools</th>`,
    `        <th scope="col">Web search</th>`,
    `        <th scope="col">Images</th>`,
    `        <th scope="col">Decisions</th>`,
    `        <th scope="col">Speech</th>`,
    `        <th scope="col">Browsers</th>`,
    `      </tr>`,
    `    </thead>`,
    `    <tbody>`,
    rows,
    `    </tbody>`,
    `  </table>`,
    `</div>`,
  ].join("\n");
}

export function renderCompatPresetsTableHtml(compatPresets, safariPresetIds) {
  const rows = compatPresets
    .map((preset) => {
      const searchLabel = preset.webSearch
        ? preset.webSearch.mode === "responses"
          ? "Responses API"
          : `Chat Completions (${preset.webSearch.toolType})`
        : "—";
      const safariLabel = safariPresetIds.has(preset.id) ? "Yes (HTTPS)" : "No (local HTTP)";
      const docsLink = preset.setupLink
        ? `<a href="${escapeHtml(preset.setupLink.href)}">${escapeHtml(preset.setupLink.label)}</a>`
        : "—";
      return [
        `<tr>`,
        `  <th scope="row">${escapeHtml(preset.name)}</th>`,
        `  <td data-label="Category">${escapeHtml(preset.category === "local" ? "Local" : "Cloud")}</td>`,
        `  <td data-label="Base URL"><code>${escapeHtml(preset.baseUrl)}</code></td>`,
        `  <td data-label="API key">${preset.requiresApiKey ? "Required" : "Optional"}</td>`,
        `  <td data-label="Web search">${escapeHtml(searchLabel)}</td>`,
        `  <td data-label="Safari">${escapeHtml(safariLabel)}</td>`,
        `  <td data-label="Docs">${docsLink}</td>`,
        `</tr>`,
      ].join("\n");
    })
    .join("\n");

  return [
    `<div class="table-wrap" role="region" aria-label="Built-in OpenAI-compatible presets table" tabindex="0">`,
    `  <table>`,
    `    <thead>`,
    `      <tr>`,
    `        <th scope="col">Preset</th>`,
    `        <th scope="col">Category</th>`,
    `        <th scope="col">Base URL</th>`,
    `        <th scope="col">API key</th>`,
    `        <th scope="col">Web search</th>`,
    `        <th scope="col">Safari</th>`,
    `        <th scope="col">Docs</th>`,
    `      </tr>`,
    `    </thead>`,
    `    <tbody>`,
    rows,
    `    </tbody>`,
    `  </table>`,
    `</div>`,
  ].join("\n");
}

export const PROVIDER_FILTER_THRESHOLD = 12;

export function renderProviderSearchFieldHtml(providers) {
  if (providers.length <= PROVIDER_FILTER_THRESHOLD) return "";
  return `<label class="field" for="filter">${renderIcon("search")}<input id="filter" type="search" aria-label="Find provider or capability" placeholder="Find provider or capability"></label>`;
}

export function renderProviderMetaBlockHtml(provider) {
  const methods = ["Chat"];
  if (provider.capabilities.functionTools) methods.push("Tools");
  if (provider.capabilities.webSearch) methods.push("Web search");
  else if (provider.id === "openai-compatible") methods.push("Web search (optional)");
  if (provider.capabilities.decisions) methods.push("Decisions");
  if (provider.capabilities.transcribe) methods.push("Transcription");
  if (provider.capabilities.synthesize) methods.push("Synthesis");

  const imagesSummary =
    provider.capabilities.imageOutput === "No"
      ? `Input: ${provider.capabilities.imageInput} · Output: Not supported`
      : `Input: ${provider.capabilities.imageInput} · Output: ${provider.capabilities.imageOutput}`;

  return [
    `<dl class="provider-meta-grid">`,
    `  <div><dt>Authentication</dt><dd>${escapeHtml(provider.auth)}</dd></div>`,
    `  <div><dt>Supported methods</dt><dd>${escapeHtml(methods.join(" · "))}</dd></div>`,
    `  <div><dt>Images</dt><dd>${escapeHtml(imagesSummary)}</dd></div>`,
    `  <div><dt>Browsers</dt><dd>${escapeHtml(provider.browsers)}</dd></div>`,
    `</dl>`,
  ].join("\n");
}
