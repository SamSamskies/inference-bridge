import {
  getSettings,
  saveSettings,
  saveCompatEndpoints,
  importSettingsBackup,
  transferPPQCompatEndpoint,
  listBlockedOrigins,
  revokeOrigin,
  revokeAllOriginAccess,
  revokeOriginOperation,
  setOriginOperationRoute,
  clearOriginToolsScope,
  clearOriginImageScope,
  setOriginProviderModel,
  unblockOrigin,
  isPlausibleModelForProvider,
} from "../src/storage.js";
import {
  hasBuiltInHostPermission,
  hasHostPermissionForBaseUrl,
  missingHostAccessMessage,
  normalizeCompatBaseUrl,
  originPatternFromBaseUrl,
  requestBuiltInHostPermission,
  requestHostPermissionForBaseUrl,
  revokedHostAccessMessage,
  revokedHostAccessRestoreHint,
} from "../src/host-permissions.js";
import { ensureLoopbackOriginBypassForBaseUrl } from "../src/loopback-origin-bypass.js";
import { summarizeToolFingerprintLabels } from "../src/tool-approval.js";
import {
  isModelValid,
  populateModelInput,
  populateModelSelect,
  usesModelAutosuggest,
} from "./model-input.js";
import {
  ON_DEVICE_MODEL_ID,
  ON_DEVICE_PROVIDER_ID,
  installLanguageModel,
  probeLanguageModelAvailability,
} from "../src/prompt-api-core.js";
import { installDecisionModel } from "../src/decision-api-core.js";
import { isFirefoxAndroid, isFirefoxBuild, isSafariBuild } from "../src/runtime-browser.js";
import { geminiModelNote } from "../src/providers/gemini-capabilities.js";
import { groupAllowedSites } from "./allowed-sites.js";
import { isPPQCompatEndpoint, ppqTransferPreview } from "../src/ppq-transfer.js";
import { openChat } from "../src/open-chat.js";
import {
  DEFAULT_COMPAT_WEB_SEARCH_TOOL_TYPE,
  normalizeCompatWebSearch,
} from "../src/providers/hosted-tools.js";
import { findCompatPreset, getCompatPresets } from "./compat-presets.js";
import {
  MAX_BACKUP_BYTES,
  MIN_PASSPHRASE_LENGTH,
  backupFilename,
  buildSettingsBackupPayload,
  decryptSettingsBackup,
  encryptSettingsBackup,
  inspectSettingsBackup,
  serializeSettingsBackup,
} from "../src/settings-backup.js";

const openChatButton = document.getElementById("openChat");
const openChatStatus = document.getElementById("openChatStatus");
let chatWindowId;
// Resolve before the user clicks so sidePanel.open runs synchronously within
// the gesture, with an actual window id rather than the windows API sentinel.
if (!isSafariBuild() && !isFirefoxBuild() && typeof chrome.windows?.getCurrent === "function") {
  openChatButton.disabled = true;
  void chrome.windows.getCurrent().then((window) => {
    chatWindowId = window.id;
    openChatButton.disabled = false;
  }).catch(() => {
    openChatStatus.textContent = "Could not find this browser window. Reopen settings to try again.";
  });
}
openChatButton.addEventListener("click", () => {
  openChatStatus.textContent = "";
  void openChat(chatWindowId).catch((error) => {
    openChatStatus.textContent = error.message;
  });
});

const providerSelect = document.getElementById("provider");
const apiKeyField = document.getElementById("apiKeyField");
const apiKeyLabel = document.getElementById("apiKeyLabel");
const apiKeyInput = document.getElementById("apiKey");
const apiKeyHint = document.getElementById("apiKeyHint");
const toggleApiKeyButton = document.getElementById("toggleApiKey");
const providerStatusHint = document.getElementById("providerStatusHint");
const providerAccessActions = document.getElementById("providerAccessActions");
const grantProviderHostAccessButton = document.getElementById("grantProviderHostAccess");
const onDevicePanel = document.getElementById("onDevicePanel");
const onDeviceHint = document.getElementById("onDeviceHint");
const onDeviceInstallButton = document.getElementById("onDeviceInstall");
const onDeviceCancelButton = document.getElementById("onDeviceCancel");
const onDeviceProgress = document.getElementById("onDeviceProgress");
const onDeviceInstallDialog = document.getElementById("onDeviceInstallDialog");
const modelField = document.getElementById("modelField");
const modelSelect = document.getElementById("modelSelect");
const modelInputRow = document.getElementById("modelInputRow");
const modelInput = document.getElementById("modelInput");
const clearModelButton = document.getElementById("clearModel");
const modelList = document.getElementById("modelList");
const modelHint = document.getElementById("modelHint");
const saveButton = document.getElementById("save");
const statusEl = document.getElementById("status");
const chatReasoningEffortSelect = document.getElementById("chatReasoningEffort");
const chatReasoningStatus = document.getElementById("chatReasoningStatus");
let savedChatReasoningEffort = "page";
const siteAccessStatusEl = document.getElementById("siteAccessStatus");
const speechStatus = document.getElementById(
  "speechStatus",
);
const decisionsStatus = document.getElementById("decisionsStatus");
const decisionsProviderSelect = document.getElementById("decisionsProvider");
const decisionsModelSelect = document.getElementById("decisionsModel");
const decisionsModelField = document.getElementById("decisionsModelField");
const decisionsModelHint = document.getElementById("decisionsModelHint");
const decisionOnDeviceControls = document.getElementById("decisionOnDeviceControls");
const decisionOnDeviceInstall = document.getElementById("decisionOnDeviceInstall");
const decisionOnDeviceCancel = document.getElementById("decisionOnDeviceCancel");
let decisionInstallController = null;
/** Web Lock name shared by all Options tabs for decision-model installs. */
const DECISION_INSTALL_LOCK = "inference-bridge-decision-model-install";
const transcriptionProviderSelect = document.getElementById(
  "transcriptionProvider",
);
const transcriptionModelSelect = document.getElementById("transcriptionModel");
const synthesisProviderSelect = document.getElementById("synthesisProvider");
const synthesisModelSelect = document.getElementById("synthesisModel");
const synthesisVoiceSelect = document.getElementById("synthesisVoice");
const allowedSitesEl = document.getElementById("allowedSites");
const allowedSitesEmpty = document.getElementById("allowedSitesEmpty");
const allowedSitesHeading = document.getElementById("allowed-sites-heading");
const blockedEl = document.getElementById("blocked");
const blockedEmpty = document.getElementById("blockedEmpty");
const compatEndpointsEl = document.getElementById("compatEndpoints");
const compatEndpointsEmpty = document.getElementById("compatEndpointsEmpty");
const compatServersHint = document.getElementById("compatServersHint");
const compatPresetsEl = document.getElementById("compatPresets");
const compatCloudPresetsEl = document.getElementById("compatCloudPresets");
const compatLocalPresetsGroup = document.getElementById(
  "compatLocalPresetsGroup",
);
const compatLocalPresetsEl = document.getElementById("compatLocalPresets");
const compatPresetHint = document.getElementById("compatPresetHint");
const compatNameInput = document.getElementById("compatName");
const compatBaseUrlInput = document.getElementById("compatBaseUrl");
const compatApiKeyLabel = document.getElementById("compatApiKeyLabel");
const compatApiKeyInput = document.getElementById("compatApiKey");
const compatWebSearchModeSelect = document.getElementById("compatWebSearchMode");
const compatWebSearchToolTypeField = document.getElementById(
  "compatWebSearchToolTypeField",
);
const compatWebSearchToolTypeInput = document.getElementById(
  "compatWebSearchToolType",
);
const compatWebSearchToolTypeHint = document.getElementById(
  "compatWebSearchToolTypeHint",
);
const compatSaveButton = document.getElementById("compatSave");
const compatCancelButton = document.getElementById("compatCancel");
const compatStatusEl = document.getElementById("compatStatus");

if (isSafariBuild() && compatServersHint && compatBaseUrlInput) {
  compatServersHint.replaceChildren(
    document.createTextNode(
      "Add remote OpenAI-compatible servers over HTTPS. Safari only grants optional host access for ",
    ),
    Object.assign(document.createElement("code"), { textContent: "https://*/*" }),
    document.createTextNode(
      " — HTTP and loopback URLs cannot be saved. Enter the host (e.g. ",
    ),
    Object.assign(document.createElement("code"), {
      textContent: "https://llm.example.com",
    }),
    document.createTextNode(
      ") — ",
    ),
    Object.assign(document.createElement("code"), { textContent: "/v1" }),
    document.createTextNode(
      " is added automatically if omitted. Safari asks for host access when you save each server (that origin only).",
    ),
  );
  compatBaseUrlInput.placeholder = "https://llm.example.com";
  if (compatNameInput) compatNameInput.placeholder = "Vercel AI Gateway";
}
const ppqTransferDialog = document.getElementById("ppqTransferDialog");
const ppqTransferForm = document.getElementById("ppqTransferForm");
const ppqTransferSummary = document.getElementById("ppqTransferSummary");
const ppqTransferModelNote = document.getElementById("ppqTransferModelNote");
const ppqTransferReplaceField = document.getElementById("ppqTransferReplaceField");
const ppqTransferReplace = document.getElementById("ppqTransferReplace");
const ppqTransferStatus = document.getElementById("ppqTransferStatus");
const ppqTransferConfirm = document.getElementById("ppqTransferConfirm");
const ppqTransferCancel = document.getElementById("ppqTransferCancel");
let ppqTransferReview = null;
let ppqTransferBusy = false;
const settingsTabs = Array.from(
  document.querySelectorAll('[role="tab"][aria-controls]'),
);

/**
 * @param {Element} tab
 * @param {{ focus?: boolean, updateHash?: boolean }} [opts]
 */
function activateSettingsTab(tab, opts = {}) {
  const panelId = tab.getAttribute("aria-controls");
  if (!panelId) return;

  for (const candidate of settingsTabs) {
    const selected = candidate === tab;
    candidate.setAttribute("aria-selected", String(selected));
    candidate.setAttribute("tabindex", selected ? "0" : "-1");
    const panel = document.getElementById(
      candidate.getAttribute("aria-controls") || "",
    );
    if (panel) panel.hidden = !selected;
  }

  if (opts.updateHash && location.hash !== `#${panelId}`) {
    history.replaceState(null, "", `#${panelId}`);
  }
  if (opts.focus && tab instanceof HTMLElement) tab.focus();
}

function tabForCurrentHash() {
  const panelId = location.hash.slice(1);
  return settingsTabs.find(
    (tab) => !tab.hidden && tab.getAttribute("aria-controls") === panelId,
  );
}

for (const tab of settingsTabs) {
  tab.addEventListener("click", () => {
    activateSettingsTab(tab, { updateHash: true });
  });
  tab.addEventListener("keydown", (event) => {
    const availableTabs = settingsTabs.filter((candidate) => !candidate.hidden);
    const index = availableTabs.indexOf(tab);
    let nextIndex;
    if (event.key === "ArrowRight") {
      nextIndex = (index + 1) % availableTabs.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (index - 1 + availableTabs.length) % availableTabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = availableTabs.length - 1;
    } else {
      return;
    }
    event.preventDefault();
    activateSettingsTab(availableTabs[nextIndex], {
      focus: true,
      updateHash: true,
    });
  });
}

activateSettingsTab(tabForCurrentHash() || settingsTabs[0]);
window.addEventListener("hashchange", () => {
  const tab = tabForCurrentHash();
  if (tab) activateSettingsTab(tab);
});

/** @type {Array<{ id: string, label: string, requiresApiKey: boolean, optionalApiKey?: boolean, defaultModel: string, models?: Array<{ id: string, label?: string }> }>} */
let providers = [];
/** @type {Record<"transcribe" | "synthesize", any[]>} */
let speechProviders = { transcribe: [], synthesize: [] };
let decisionsProviders = [];
let decisionsModelsLoadId = 0;

/** @type {Array<{ id: string, name: string, baseUrl: string, webSearch?: import("../src/providers/hosted-tools.js").CompatWebSearchConfig }>} */
let compatEndpoints = [];

/** Endpoint id being edited, or "" when adding. */
let compatEditingId = "";

/** Preset id currently selected in the custom server form, or "". */
let selectedCompatPresetId = "";

/** @type {Map<string, { models: Array<{ id: string, label?: string }>, defaultModel?: string, error?: string }>} */
const modelCache = new Map();

/**
 * Clear both normal chat and image-output cached catalogs for a provider.
 * @param {string} providerId
 */
function clearCachedModels(providerId) {
  modelCache.delete(providerId);
  modelCache.delete(`${providerId}:imageOutput`);
}

/**
 * In-memory drafts for every key-capable provider. Survives provider
 * switches in the UI so typing an OpenAI key, flipping to OpenRouter, then
 * back does not lose the unsaved value. Persisted only on Save.
 * @type {Record<string, string>}
 */
let apiKeyDrafts = {};

/** Provider id currently bound to the visible API key input, if any. */
let apiKeyBoundProviderId = "";

/**
 * @type {{
 *   available: boolean,
 *   models: Array<{ id: string, label?: string }>,
 *   message: string,
 * }}
 */
let ollamaStatus = {
  available: false,
  models: [],
  message: "",
};

/** Provider IDs whose Firefox host access is currently missing. */
const providersWithRevokedHostAccess = new Set();

/**
 * @type {{
 *   availability: import("../src/prompt-api-core.js").OnDeviceAvailability,
 *   message: string,
 * }}
 */
let onDeviceStatus = {
  availability: "missing",
  message: "",
};

/** @type {AbortController | null} */
let onDeviceInstallController = null;

/**
 * Poll timer while Prompt API reports "downloading" but this Options tab did
 * not start Install (no AbortController / progress). Cleared when availability
 * leaves that state or the on-device panel is hidden.
 * @type {number}
 */
let onDeviceDownloadPollTimer = 0;

/** Clears success feedback after a short delay; errors stay until replaced. */
let statusClearTimer = 0;

/** Clears Site access success feedback after a short delay. */
let siteAccessStatusClearTimer = 0;

function stopOnDeviceDownloadPoll() {
  if (onDeviceDownloadPollTimer) {
    clearTimeout(onDeviceDownloadPollTimer);
    onDeviceDownloadPollTimer = 0;
  }
}

/**
 * Re-probe availability until the browser leaves "downloading". Only used for
 * downloads started elsewhere (or after Options was closed mid-install).
 */
function scheduleOnDeviceDownloadPoll() {
  if (onDeviceDownloadPollTimer) return;
  onDeviceDownloadPollTimer = window.setTimeout(async () => {
    onDeviceDownloadPollTimer = 0;
    await refreshOnDeviceStatus();
    updateOnDevicePanel();
  }, 2000);
}

function setStatus(message, kind) {
  if (statusClearTimer) {
    clearTimeout(statusClearTimer);
    statusClearTimer = 0;
  }
  statusEl.textContent = message;
  statusEl.className = `status status-end${kind ? ` ${kind}` : ""}`;
  if (kind === "ok" && message) {
    // Keep install/save success visible longer — fast downloads finish before
    // users notice the progress bar, so the status line is the main cue.
    const clearAfterMs = /installed and ready/i.test(message) ? 8000 : 2500;
    statusClearTimer = window.setTimeout(() => {
      statusClearTimer = 0;
      if (statusEl.classList.contains("ok")) {
        statusEl.textContent = "";
        statusEl.className = "status status-end";
      }
    }, clearAfterMs);
  }
}

function setSiteAccessStatus(message, kind) {
  if (siteAccessStatusClearTimer) {
    clearTimeout(siteAccessStatusClearTimer);
    siteAccessStatusClearTimer = 0;
  }
  siteAccessStatusEl.textContent = message;
  siteAccessStatusEl.className = `status status-end${kind ? ` ${kind}` : ""}`;
  if (kind === "ok" && message) {
    siteAccessStatusClearTimer = window.setTimeout(() => {
      siteAccessStatusClearTimer = 0;
      if (siteAccessStatusEl.classList.contains("ok")) {
        siteAccessStatusEl.textContent = "";
        siteAccessStatusEl.className = "status status-end";
      }
    }, 2500);
  }
}

/**
 * @param {unknown} models
 * @returns {Array<{ id: string, label?: string }>}
 */
function normalizeModels(models) {
  if (!Array.isArray(models)) return [];
  /** @type {Array<{ id: string, label?: string }>} */
  const out = [];
  for (const entry of models) {
    if (typeof entry === "string" && entry) {
      out.push({ id: entry });
      continue;
    }
    if (
      entry &&
      typeof entry === "object" &&
      typeof entry.id === "string" &&
      entry.id
    ) {
      out.push({
        id: entry.id,
        ...(typeof entry.label === "string" && entry.label
          ? { label: entry.label }
          : {}),
      });
    }
  }
  return out;
}

/**
 * Probe local Ollama. Unavailable or empty installs keep the option disabled.
 */
async function refreshOllamaStatus() {
  // Safari packaging omits localhost host grants and DNR; local Ollama cannot
  // be used. Avoid probing localhost and pointing users at http://localhost.
  if (isSafariBuild()) {
    ollamaStatus = {
      available: false,
      models: [],
      message:
        "Local Ollama is not available in Safari. Choose Ollama Cloud or another hosted provider.",
    };
    clearCachedModels("ollama");
    return ollamaStatus;
  }

  const response = await chrome.runtime.sendMessage({
    type: "list-models",
    providerId: "ollama",
  });

  if (!response?.ok) {
    const androidHint =
      !providersWithRevokedHostAccess.has("ollama") && isFirefoxAndroid()
        ? "Local Ollama is unavailable at http://localhost:11434. On Android, this requires a local server (for example via Termux or port forwarding); otherwise choose Ollama Cloud or another hosted provider."
        : "";
    ollamaStatus = {
      available: false,
      models: [],
      message:
        androidHint ||
        response?.error?.message ||
        "Ollama is unavailable at http://localhost:11434, so this option is disabled. Install and start Ollama, then refresh these settings.",
    };
    clearCachedModels("ollama");
    return ollamaStatus;
  }

  const models = normalizeModels(response.models);
  if (models.length === 0) {
    ollamaStatus = {
      available: false,
      models: [],
      message:
        "Ollama is running but has no models installed, so this option is disabled. Run ollama pull gemma4, then refresh these settings.",
    };
    clearCachedModels("ollama");
    return ollamaStatus;
  }

  ollamaStatus = {
    available: true,
    models,
    message:
      "Ollama is available at http://localhost:11434. Models are listed from your local install.",
  };
  clearCachedModels("ollama");
  return ollamaStatus;
}

/**
 * @returns {boolean}
 */
function isOnDeviceOffered() {
  if (isFirefoxBuild() || isSafariBuild()) return false;
  return (
    onDeviceStatus.availability !== "missing" &&
    onDeviceStatus.availability !== "unavailable"
  );
}

/**
 * Ready for default provider / origin grants.
 * @returns {boolean}
 */
function isOnDeviceReady() {
  return onDeviceStatus.availability === "available";
}

/**
 * Probe Prompt API for Options. Chat/approval use the offscreen host, so Ready
 * requires that path. In-page LanguageModel still drives Install UX
 * (downloadable / downloading) because create() needs a user gesture here.
 */
async function refreshOnDeviceStatus() {
  if (isFirefoxBuild() || isSafariBuild()) {
    onDeviceStatus = { availability: "missing", message: "" };
    return onDeviceStatus;
  }
  const local = await probeLanguageModelAvailability();

  /** @type {import("../src/prompt-api-core.js").OnDeviceAvailability} */
  let remote = "missing";
  let remoteError = "";
  try {
    const response = await chrome.runtime.sendMessage({
      type: "on-device-status",
    });
    remote =
      typeof response?.availability === "string"
        ? response.availability
        : "missing";
    remoteError = response?.error || "";
  } catch {
    remote = "missing";
    remoteError = "";
  }

  // Inference path — only offscreen "available" means Ready for default / grants.
  if (remote === "available") {
    onDeviceStatus = { availability: "available", message: "" };
    return onDeviceStatus;
  }

  // In-page ready but offscreen is not: never claim Ready.
  if (local === "available") {
    onDeviceStatus = {
      availability:
        remote === "downloadable" || remote === "downloading"
          ? remote
          : "unavailable",
      message:
        remoteError ||
        "On-device AI is installed, but the extension host is not ready.",
    };
    return onDeviceStatus;
  }

  // Prefer in-page for Install / download progress when the API exists here.
  if (local !== "missing") {
    onDeviceStatus = { availability: local, message: "" };
    return onDeviceStatus;
  }

  onDeviceStatus = { availability: remote, message: remoteError };
  return onDeviceStatus;
}

/**
 * Official Chrome help for turning On-device AI off (deletes local model files).
 * Prompt API has no LanguageModel.delete() — Chrome owns the weights.
 */
const ON_DEVICE_MANAGE_HELP_URL =
  "https://support.google.com/chrome/answer/16961953";

/** Chrome page that shows which on-device model the browser selected. */
const ON_DEVICE_INTERNALS_URL = "chrome://on-device-internals";

/**
 * @param {string} text
 * @param {{ manageLink?: boolean, internalsLink?: boolean }} [opts]
 */
function setOnDeviceHint(text, opts = {}) {
  onDeviceHint.replaceChildren();
  onDeviceHint.append(document.createTextNode(text));

  if (opts.internalsLink) {
    onDeviceHint.append(document.createTextNode(" (see "));
    const internalsLink = document.createElement("a");
    internalsLink.href = ON_DEVICE_INTERNALS_URL;
    internalsLink.textContent = "chrome://on-device-internals";
    // chrome:// URLs cannot navigate from <a href>; open via tabs API.
    internalsLink.addEventListener("click", (event) => {
      event.preventDefault();
      void chrome.tabs.create({ url: ON_DEVICE_INTERNALS_URL });
    });
    onDeviceHint.append(internalsLink);
    onDeviceHint.append(document.createTextNode(")."));
  }

  if (!opts.manageLink) return;

  onDeviceHint.append(document.createTextNode(" "));
  const link = document.createElement("a");
  link.href = ON_DEVICE_MANAGE_HELP_URL;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.textContent =
    "To free disk space, turn off On-device AI in Chrome Settings → System";
  onDeviceHint.append(link);
  onDeviceHint.append(document.createTextNode("."));
}

/**
 * Paint Install / progress for the on-device provider.
 */
function updateOnDevicePanel() {
  const selected = providerSelect.value === ON_DEVICE_PROVIDER_ID;
  onDevicePanel.hidden = !selected || !isOnDeviceOffered();
  modelField.hidden = selected && isOnDeviceOffered();

  if (!selected || !isOnDeviceOffered()) {
    stopOnDeviceDownloadPoll();
    onDeviceInstallButton.hidden = true;
    onDeviceCancelButton.hidden = true;
    onDeviceProgress.hidden = true;
    saveButton.hidden = false;
    return;
  }

  const installing = Boolean(onDeviceInstallController);

  if (onDeviceStatus.availability === "available") {
    stopOnDeviceDownloadPoll();
    const isDefault = savedDefaultProviderId === ON_DEVICE_PROVIDER_ID;
    setOnDeviceHint(
      isDefault
        ? "Installed and ready to use. Runs Chrome's Gemini Nano on this device — Chrome chooses the exact build"
        : "Installed and ready. Click Save to make On-device your default. Runs Chrome's Gemini Nano on this device — Chrome chooses the exact build",
      { internalsLink: true, manageLink: true },
    );
    onDeviceInstallButton.hidden = true;
    onDeviceCancelButton.hidden = true;
    onDeviceProgress.hidden = true;
    saveButton.hidden = false;
    return;
  }

  // Only this page's Install can abort or auto-save the default. A browser-
  // reported "downloading" state (e.g. started elsewhere) has neither.
  if (installing) {
    stopOnDeviceDownloadPoll();
    setOnDeviceHint(
      "Downloading the on-device model… This can take a while and the file may be large. When it finishes, On-device is saved as your default.",
    );
    onDeviceInstallButton.hidden = true;
    onDeviceCancelButton.hidden = false;
    onDeviceProgress.hidden = false;
    saveButton.hidden = true;
    return;
  }

  if (onDeviceStatus.availability === "downloading") {
    // Keep re-probing so Save appears when a download started elsewhere finishes
    // (or after Options was closed mid-install).
    scheduleOnDeviceDownloadPoll();
    setOnDeviceHint(
      "Downloading the on-device model… This can take a while and the file may be large. When it finishes, you can save On-device as your default.",
    );
    onDeviceInstallButton.hidden = true;
    onDeviceCancelButton.hidden = true;
    onDeviceProgress.hidden = true;
    saveButton.hidden = true;
    return;
  }

  stopOnDeviceDownloadPoll();

  // downloadable — Install must call LanguageModel.create in this page so the
  // click keeps user activation; the SW/offscreen path cannot.
  const canInstallInPage =
    typeof globalThis.LanguageModel?.create === "function";
  if (!canInstallInPage) {
    setOnDeviceHint(
      "On-device model is downloadable, but Install needs the Prompt API in this Options page (for the required user gesture). It is not available here.",
    );
    onDeviceInstallButton.hidden = true;
    onDeviceCancelButton.hidden = true;
    onDeviceProgress.hidden = true;
    saveButton.hidden = false;
    return;
  }

  setOnDeviceHint(
    "Browser-chosen on-device model. Install may download a large file and take a while, then saves On-device as your default. The browser picks which model",
    { internalsLink: true },
  );
  onDeviceInstallButton.hidden = false;
  onDeviceInstallButton.disabled = false;
  onDeviceCancelButton.hidden = true;
  onDeviceProgress.hidden = true;
  onDeviceProgress.value = 0;
  saveButton.hidden = true;
}

/**
 * Stash the visible API key input into drafts before switching providers.
 */
function syncApiKeyDraftFromInput() {
  if (!apiKeyBoundProviderId) return;
  apiKeyDrafts[apiKeyBoundProviderId] = apiKeyInput.value;
}

const API_KEY_SETUP_LINKS = Object.freeze({
  ppq: {
    href: "https://ppq.ai/api-keys",
    label: "Get a PayPerQ API key",
  },
  openai: {
    href: "https://platform.openai.com/api-keys",
    label: "Get an OpenAI API key",
  },
  anthropic: {
    href: "https://platform.claude.com/settings/keys",
    label: "Get an Anthropic API key",
  },
  openrouter: {
    href: "https://openrouter.ai/keys",
    label: "Get an OpenRouter API key",
  },
  gemini: {
    href: "https://aistudio.google.com/apikey",
    label: "Create a key in Google AI Studio",
  },
  ollama: {
    href: "https://ollama.com/settings/keys",
    label: "Get an Ollama API key",
    detail: ". Used for hosted web search via ollama.com.",
  },
  "ollama-cloud": {
    href: "https://ollama.com/settings/keys",
    label: "Get an Ollama API key",
    detail: ". Required for direct cloud inference. No local Ollama installation needed.",
  },
});

/**
 * Show the API key field for providers that require a key or accept an optional one.
 * @param {string} providerId
 */
function updateApiKeyField(providerId) {
  syncApiKeyDraftFromInput();

  const provider = providers.find((p) => p.id === providerId);
  const needsKey = Boolean(
    provider?.requiresApiKey || provider?.optionalApiKey,
  );
  apiKeyField.hidden = !needsKey;

  if (!needsKey || !provider) {
    apiKeyBoundProviderId = "";
    if (apiKeyHint) {
      apiKeyHint.hidden = true;
      apiKeyHint.textContent = "";
    }
    return;
  }

  apiKeyBoundProviderId = provider.id;
  if (provider.id === "ollama") {
    apiKeyLabel.textContent = "Ollama API key (optional)";
    apiKeyInput.placeholder = "Ollama account API key";
  } else if (provider.id === "ollama-cloud") {
    apiKeyLabel.textContent = "Ollama Cloud API key (required)";
    apiKeyInput.placeholder = "Ollama account API key";
  } else if (provider.id === "gemini") {
    apiKeyLabel.textContent = "Google Gemini API key";
    apiKeyInput.placeholder = "Google AI Studio API key";
  } else {
    apiKeyLabel.textContent = provider.optionalApiKey
      ? `${provider.label} API key (optional)`
      : `${provider.label} API key`;
    apiKeyInput.placeholder =
      provider.id === "openrouter"
        ? "sk-or-..."
        : provider.id === "anthropic"
          ? "sk-ant-..."
          : provider.optionalApiKey
            ? "Leave blank if not required"
            : "sk-...";
  }
  if (apiKeyHint) {
    const setup = API_KEY_SETUP_LINKS[provider.id];
    apiKeyHint.hidden = !setup;
    apiKeyHint.replaceChildren();
    if (setup) {
      const link = document.createElement("a");
      link.href = setup.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = setup.label;
      apiKeyHint.replaceChildren(link, document.createTextNode(setup.detail || ""));
    }
  }
  apiKeyInput.value = apiKeyDrafts[provider.id] || "";
  apiKeyInput.type = "password";
  toggleApiKeyButton.textContent = "Show";
  toggleApiKeyButton.setAttribute("aria-pressed", "false");
}

/**
 * @param {string} providerId
 */
function updateProviderChrome(providerId) {
  updateApiKeyField(providerId);

  const accessError = providerAccessError(providerId);
  const message =
    accessError ||
    (providerId === "ollama" && !ollamaStatus.available
      ? ollamaStatus.message ||
        "Ollama is unavailable at http://localhost:11434, so this option is disabled."
      : providerId === "ollama-cloud"
        ? "Inference runs on ollama.com. No local Ollama server is needed."
        : "");
  providerStatusHint.hidden = !message;
  providerStatusHint.textContent = message;
  providerStatusHint.classList.toggle("error", Boolean(accessError));
  if (providerAccessActions) {
    providerAccessActions.hidden = !(Boolean(accessError) && canRequestProviderHostAccess(providerId));
  }

  updateOnDevicePanel();
}

/**
 * @param {string} providerId
 * @returns {string}
 */
function providerAccessError(providerId) {
  if (!providersWithRevokedHostAccess.has(providerId)) return "";
  const provider = providers.find((candidate) => candidate.id === providerId);
  const label = provider?.label || providerId;
  return missingHostAccessMessage(label);
}

/**
 * @param {string} providerId
 * @returns {boolean}
 */
function canRequestProviderHostAccess(providerId) {
  if (typeof chrome === "undefined" || typeof chrome.permissions?.request !== "function") {
    return false;
  }
  if (!providerId || providerId === ON_DEVICE_PROVIDER_ID) return false;
  if (providerId.startsWith("compat:")) {
    return compatEndpoints.some((endpoint) => endpoint.id === providerId);
  }
  return true;
}

/**
 * Invoke directly from a click handler so Safari/Firefox preserve the user gesture.
 * @param {string} providerId
 * @returns {Promise<boolean>}
 */
function requestProviderHostAccess(providerId) {
  if (providerId.startsWith("compat:")) {
    const endpoint = compatEndpoints.find((item) => item.id === providerId);
    return endpoint ? requestHostPermissionForBaseUrl(endpoint.baseUrl) : Promise.resolve(false);
  }
  return requestBuiltInHostPermission(providerId);
}

/**
 * Re-probe host grants, Ollama, default models, and operation defaults after
 * permissions change (either via Grant host access or Safari/Firefox settings).
 * @param {string} preferredProviderId
 */
async function reconcileHostPermissionsAfterChange(preferredProviderId) {
  await refreshProviderHostAccess();
  modelCache.clear();
  if (!isSafariBuild()) {
    await refreshOllamaStatus();
  }
  const activeProvider = populateProviderSelect(providerSelect, preferredProviderId);
  modelBoundProviderId = activeProvider;
  updateProviderChrome(activeProvider);
  await refreshDefaultModels(activeProvider, preferredDefaultModel(activeProvider));
  const settings = await getSettings();
  await loadSpeechDefaultControls(settings);
  await loadDecisionDefaultControls(settings);
}

/**
 * @param {string} providerId
 * @returns {boolean}
 */
function allowUnknownFor(providerId) {
  return providerId !== "gemini" && providerId !== "ollama" && providerId !== "ollama-cloud" && providerId !== ON_DEVICE_PROVIDER_ID;
}

/**
 * @param {string} providerId
 * @returns {Promise<{ models: Array<{ id: string, label?: string }>, error?: string }>}
 */
async function fetchModels(providerId, { imageOutput = false } = {}) {
  if (providerId === "ollama") {
    if (!ollamaStatus.available) {
      return { models: [], error: ollamaStatus.message };
    }
    return { models: ollamaStatus.models };
  }

  const cacheKey = imageOutput ? `${providerId}:imageOutput` : providerId;
  const cached = modelCache.get(cacheKey);
  if (cached) return cached;

  const response = await chrome.runtime.sendMessage({
    type: "list-models",
    providerId,
    ...(imageOutput ? { imageOutput: true } : {}),
  });

  if (!response?.ok) {
    // Do not cache failures — a transient API/network error should retry on
    // the next provider switch or settings page refresh.
    return {
      models: /** @type {Array<{ id: string, label?: string }>} */ ([]),
      error: response?.error?.message || "Failed to list models",
    };
  }

  const result = {
    models: normalizeModels(response.models),
    ...(typeof response.defaultModel === "string"
      ? { defaultModel: response.defaultModel }
      : {}),
  };
  modelCache.set(cacheKey, result);
  return result;
}

/**
 * Populate the default-provider select. Keeps the stored selection even when
 * that provider is unavailable (e.g. Ollama down) so Save cannot silently
 * persist a UI fallback onto another provider. Unknown ids are listed as
 * "(unknown)" — same fail-closed pattern as origin grants.
 * @param {HTMLSelectElement} select
 * @param {string} selectedId
 * @returns {string} the provider id actually selected
 */
function populateProviderSelect(select, selectedId) {
  select.replaceChildren();
  const known = providers.some((p) => p.id === selectedId);

  if (!known && selectedId) {
    const unknownOpt = document.createElement("option");
    unknownOpt.value = selectedId;
    unknownOpt.textContent = `${selectedId} (unknown)`;
    unknownOpt.selected = true;
    select.append(unknownOpt);
  }

  const fallback =
    providers.find((p) => p.id === "openai")?.id || providers[0]?.id || "";
  // Empty selectedId (fresh install) falls back; a known/unknown id is kept
  // even when that provider is currently unavailable.
  const effectiveId = selectedId || fallback;

  for (const provider of providers) {
    // Hide on-device entirely when Prompt API is missing/unavailable, unless it
    // is already the saved default (keep visible + disabled like Ollama down).
    if (
      provider.id === ON_DEVICE_PROVIDER_ID &&
      !isOnDeviceOffered() &&
      effectiveId !== ON_DEVICE_PROVIDER_ID
    ) {
      continue;
    }

    const option = document.createElement("option");
    option.value = provider.id;
    const ollamaDown = provider.id === "ollama" && !ollamaStatus.available;
    const hostAccessRevoked = providersWithRevokedHostAccess.has(provider.id);
    const onDeviceGone =
      provider.id === ON_DEVICE_PROVIDER_ID && !isOnDeviceOffered();
    // Keep unavailable choices selectable so their provider-level explanation
    // is reachable; Save validates unavailable selections below.
    option.disabled = false;
    if (onDeviceGone) {
      option.textContent = `${provider.label} (unavailable)`;
    } else if (provider.id === ON_DEVICE_PROVIDER_ID && !isOnDeviceReady()) {
      option.textContent = `${provider.label} (install required)`;
    } else if (hostAccessRevoked) {
      option.textContent = `${provider.label} (access required)`;
    } else if (ollamaDown) {
      option.textContent = `${provider.label} (unavailable)`;
    } else {
      option.textContent = provider.label;
    }
    if ((known || !selectedId) && provider.id === effectiveId) {
      option.selected = true;
    }
    select.append(option);
  }
  return effectiveId;
}

/** Bumped on each default-model load so a slower earlier fetch cannot repaint. */
let defaultModelsLoadId = 0;

/** Models currently backing the default model input (for validation). */
/** @type {Array<{ id: string, label?: string }>} */
let defaultModels = [];

/**
 * Show select for short catalogs; searchable input for OpenRouter or empty compat catalogs.
 * @param {string} providerId
 * @param {Array<{ id: string, label?: string }>} [models]
 */
function setDefaultModelControlMode(providerId, models) {
  const autosuggest = usesModelAutosuggest(providerId, models);
  modelSelect.hidden = autosuggest;
  modelInputRow.hidden = !autosuggest;
  updateClearModelButton();
}

function updateClearModelButton() {
  const visible =
    !modelInputRow.hidden &&
    !modelInput.disabled &&
    modelInput.value.trim().length > 0;
  clearModelButton.hidden = !visible;
}

/**
 * @param {string} providerId
 * @returns {string}
 */
function readDefaultModelValue(providerId) {
  if (providerId === ON_DEVICE_PROVIDER_ID) return ON_DEVICE_MODEL_ID;
  if (usesModelAutosuggest(providerId, defaultModels)) {
    return modelInput.value.trim();
  }
  return modelSelect.value;
}

/**
 * @param {string} providerId
 * @param {Array<{ id: string, label?: string }>} models
 * @param {string | undefined} selected
 * @param {{ allowUnknown?: boolean, disabled?: boolean }} [opts]
 */
function populateDefaultModelControl(providerId, models, selected, opts = {}) {
  const allowUnknown = opts.allowUnknown !== false;
  const disabled = Boolean(opts.disabled);
  setDefaultModelControlMode(providerId, models);

  if (usesModelAutosuggest(providerId, models)) {
    populateModelInput(modelInput, modelList, models, selected, {
      allowUnknown,
    });
    modelInput.disabled = disabled;
    modelSelect.disabled = true;
    updateClearModelButton();
    return;
  }

  populateModelSelect(modelSelect, models, selected, { allowUnknown });
  modelSelect.disabled = disabled;
  modelInput.disabled = true;
  updateClearModelButton();
}

/**
 * @param {string} providerId
 * @param {string | undefined} preferredModel
 */
async function refreshDefaultModels(providerId, preferredModel) {
  const loadId = ++defaultModelsLoadId;
  modelHint.hidden = true;
  modelHint.textContent = "";

  if (providerId === ON_DEVICE_PROVIDER_ID) {
    defaultModels = [
      { id: ON_DEVICE_MODEL_ID, label: "Browser-chosen on-device model" },
    ];
    populateDefaultModelControl(providerId, defaultModels, ON_DEVICE_MODEL_ID, {
      allowUnknown: false,
      disabled: true,
    });
    updateOnDevicePanel();
    return;
  }

  populateDefaultModelControl(providerId, [], preferredModel, {
    allowUnknown: true,
    disabled: true,
  });

  const { models, error } = await fetchModels(providerId);
  // Ignore stale responses after the user switches providers mid-flight.
  if (loadId !== defaultModelsLoadId || providerSelect.value !== providerId) {
    return;
  }

  const hostAccessRevoked =
    providerId !== "ollama" &&
    typeof error === "string" &&
    /^Host access for .+ was revoked\./.test(error);
  if (hostAccessRevoked) {
    providersWithRevokedHostAccess.add(providerId);
  }
  updateProviderChrome(providerId);
  populateProviderSelect(providerSelect, providerId);

  if (hostAccessRevoked) {
    modelHint.hidden = true;
    modelHint.textContent = "";
  }

  // Keep the saved Ollama model visible (read-only) while Ollama is down so
  // the UI reflects the persisted default rather than an empty remapped catalog.
  if (providerId === "ollama" && !ollamaStatus.available) {
    defaultModels = preferredModel ? [{ id: preferredModel }] : [];
    populateDefaultModelControl(
      providerId,
      preferredModel ? [{ id: preferredModel }] : [],
      preferredModel,
      { allowUnknown: true, disabled: true },
    );
    return;
  }

  defaultModels = models;
  const allowUnknown = allowUnknownFor(providerId);
  populateDefaultModelControl(providerId, models, preferredModel, {
    allowUnknown,
    disabled: models.length === 0 && !allowUnknown,
  });

  if (!hostAccessRevoked) {
    if (error && providerId !== "ollama") {
      modelHint.hidden = false;
      modelHint.textContent = error;
    } else if (models.length === 0 && providerId !== "ollama") {
      modelHint.hidden = false;
      modelHint.textContent = providerId.startsWith("compat:")
        ? "Could not list models from /v1/models. Type a model id manually."
        : "No models available for this provider.";
    } else if (
      preferredModel &&
      allowUnknown &&
      !models.some((m) => m.id === preferredModel) &&
      readDefaultModelValue(providerId) === preferredModel
    ) {
      modelHint.hidden = false;
      modelHint.textContent =
        "Saved model is not in the current catalog; it will still be used.";
    }
  }
  if (providerId === "gemini" && !error && models.length) {
    modelHint.textContent = geminiModelNote(readDefaultModelValue(providerId));
    modelHint.hidden = !modelHint.textContent;
  }
}

/** Last saved default provider — also used by on-device install flows. */
let savedDefaultProviderId = "openai";

/** Per-provider model drafts — survives switching before Save, persisted as defaultModels. */
/** @type {Record<string, string>} */
let modelDrafts = {};

/** Provider id currently shown in the default model control. */
let modelBoundProviderId = "";

/**
 * Stash the visible model control into drafts before switching providers.
 */
function syncModelDraftFromControl() {
  if (!modelBoundProviderId) return;
  const value = readDefaultModelValue(modelBoundProviderId);
  if (value && isPlausibleModelForProvider(modelBoundProviderId, value)) {
    modelDrafts[modelBoundProviderId] = value;
  } else if (value) {
    // Drop a cross-contaminated value instead of persisting it.
    delete modelDrafts[modelBoundProviderId];
  }
}

/**
 * @param {string} providerId
 * @returns {string | undefined}
 */
function preferredDefaultModel(providerId) {
  if (providerId === ON_DEVICE_PROVIDER_ID) return ON_DEVICE_MODEL_ID;
  const draft = modelDrafts[providerId];
  if (draft && isPlausibleModelForProvider(providerId, draft)) return draft;
  return providers.find((p) => p.id === providerId)?.defaultModel || undefined;
}

toggleApiKeyButton.addEventListener("click", () => {
  const showing = apiKeyInput.type === "text";
  apiKeyInput.type = showing ? "password" : "text";
  toggleApiKeyButton.textContent = showing ? "Show" : "Hide";
  toggleApiKeyButton.setAttribute("aria-pressed", showing ? "false" : "true");
});

providerSelect.addEventListener("change", async () => {
  syncModelDraftFromControl();
  const providerId = providerSelect.value;
  modelBoundProviderId = providerId;
  updateProviderChrome(providerId);
  await refreshDefaultModels(providerId, preferredDefaultModel(providerId));
});

modelSelect.addEventListener("change", () => {
  if (providerSelect.value === "gemini") {
    modelHint.textContent = geminiModelNote(modelSelect.value);
    modelHint.hidden = !modelHint.textContent;
  }
});

modelInput.addEventListener("input", () => {
  updateClearModelButton();
  const providerId = providerSelect.value;
  if (!usesModelAutosuggest(providerId, defaultModels)) return;
  if (!allowUnknownFor(providerId)) {
    const valid = isModelValid(modelInput.value, defaultModels, {
      allowUnknown: false,
    });
    if (modelInput.value.trim() && !valid) {
      modelHint.hidden = false;
      modelHint.textContent = providerId === "gemini"
        ? "Choose a model from the Google Gemini catalog."
        : providerId === "ollama-cloud"
          ? "Choose a model from the Ollama Cloud catalog."
        : "Choose a model from the installed Ollama tags.";
    } else if (!modelHint.textContent.startsWith("Ollama is")) {
      modelHint.hidden = true;
      modelHint.textContent = "";
    }
  }
});

clearModelButton.addEventListener("click", () => {
  modelInput.value = "";
  if (modelBoundProviderId) {
    delete modelDrafts[modelBoundProviderId];
  }
  updateClearModelButton();
  modelInput.focus();
  modelInput.dispatchEvent(new Event("input"));
});

/**
 * Start the on-device download + default save. Call from a user-gesture handler
 * (dialog Install) so LanguageModel.create keeps activation. Do not delegate to
 * the service worker / offscreen host — that path cannot carry the gesture.
 */
async function beginOnDeviceInstall() {
  if (onDeviceInstallController) return;
  if (typeof globalThis.LanguageModel?.create !== "function") {
    setStatus(
      "Prompt API is not available in this page, so Install cannot run with the required user gesture.",
      "err",
    );
    return;
  }
  onDeviceInstallController = new AbortController();
  onDeviceProgress.value = 0;
  updateOnDevicePanel();
  setStatus("Installing on-device model…", "");
  try {
    await installLanguageModel({
      LanguageModel: globalThis.LanguageModel,
      signal: onDeviceInstallController.signal,
      onProgress: (loaded) => {
        onDeviceProgress.hidden = false;
        onDeviceProgress.value = Math.min(1, Math.max(0, loaded));
      },
    });
    await refreshOnDeviceStatus();
    const nextId = populateProviderSelect(
      providerSelect,
      ON_DEVICE_PROVIDER_ID,
    );
    modelBoundProviderId = nextId;
    modelDrafts[ON_DEVICE_PROVIDER_ID] = ON_DEVICE_MODEL_ID;
    updateProviderChrome(nextId);
    await refreshDefaultModels(nextId, preferredDefaultModel(nextId));
    // Persist only when the offscreen inference path is Ready — not merely
    // because in-page LanguageModel.create succeeded.
    if (!isOnDeviceReady()) {
      setStatus(
        onDeviceStatus.message ||
          "Model installed, but the on-device host is not ready. Reload the extension, then Save.",
        "err",
      );
      return;
    }
    await persistDefaultSettings(ON_DEVICE_PROVIDER_ID, ON_DEVICE_MODEL_ID);
    onDeviceProgress.value = 1;
    setStatus(
      "Success — on-device model installed and ready to use. Saved as your default.",
      "ok",
    );
  } catch (err) {
    if (
      onDeviceInstallController?.signal.aborted ||
      (err && /** @type {any} */ (err).code === "aborted")
    ) {
      setStatus("Install canceled.", "");
    } else {
      setStatus(err instanceof Error ? err.message : "Install failed", "err");
    }
    await refreshOnDeviceStatus();
    updateOnDevicePanel();
  } finally {
    onDeviceInstallController = null;
    updateOnDevicePanel();
  }
}

onDeviceInstallButton.addEventListener("click", () => {
  if (onDeviceInstallController) return;
  onDeviceInstallDialog.returnValue = "";
  onDeviceInstallDialog.showModal();
});

document
  .getElementById("onDeviceInstallConfirm")
  .addEventListener("click", () => {
    // Same gesture as dialog Install — do not await the dialog close first.
    void beginOnDeviceInstall();
  });

onDeviceCancelButton.addEventListener("click", () => {
  onDeviceInstallController?.abort();
});

/**
 * Commit callbacks for in-progress OpenRouter origin model inputs.
 * Text <input> only fires `change` after blur; flushing on page hide covers
 * closing the Options tab while the field is still focused.
 * @type {Array<() => void>}
 */
let originModelCommitters = [];

function flushOriginModelEdits() {
  for (const commit of originModelCommitters) {
    commit();
  }
}

window.addEventListener("pagehide", flushOriginModelEdits);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushOriginModelEdits();
});

const SITE_REASONING_CHOICES = [
  ["page", "Use page preference"],
  ["auto", "Auto — provider/model default"],
  ["none", "None"], ["low", "Low"], ["medium", "Medium"], ["high", "High"],
  ["xhigh", "Extra high"],
];

/** Catch autosave/revoke failures at the UI boundary and keep them visible. */
async function runSiteAccessAction(action, control) {
  const hadFocus = control && document.activeElement === control;
  if (control) control.disabled = true;
  setSiteAccessStatus("Saving…");
  try {
    await action();
  } catch (error) {
    setSiteAccessStatus(error instanceof Error ? error.message : "Could not save this site permission. Retry the change.", "err");
  } finally {
    if (control) control.disabled = false;
    if (hadFocus && control.isConnected && document.activeElement === document.body) {
      control.focus();
    }
  }
}

function globalReasoningLabel() {
  const labels = {
    page: "Page preference", auto: "Auto", none: "None",
    low: "Low", medium: "Medium", high: "High", xhigh: "Extra high",
  };
  return `Use global setting (${labels[savedChatReasoningEffort] || "Page preference"})`;
}

function createSiteReasoningControl(origin, preference) {
  const label = document.createElement("label");
  label.className = "origin-model";
  const caption = document.createElement("span");
  caption.textContent = "Reasoning effort";
  const select = document.createElement("select");
  select.dataset.originReasoning = origin;
  select.setAttribute("aria-label", `Reasoning effort for ${origin}`);
  for (const [value, text] of [["global", globalReasoningLabel()], ...SITE_REASONING_CHOICES]) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    select.append(option);
  }
  let savedPreference = preference || "global";
  select.value = savedPreference;
  select.addEventListener("change", async () => {
    const next = select.value;
    select.disabled = true;
    try {
      const response = await chrome.runtime.sendMessage({
        type: "set-origin-chat-reasoning-effort", origin, chatReasoningEffort: next,
      });
      if (!response?.ok) throw new Error(response?.error || "Failed to save reasoning effort.");
      savedPreference = next;
      setSiteAccessStatus(`Saved reasoning effort for ${origin}. Applies to the next chat request.`, "ok");
    } catch (err) {
      select.value = savedPreference;
      setSiteAccessStatus(err instanceof Error ? err.message : "Failed to save reasoning effort.", "err");
    } finally {
      select.disabled = false;
    }
  });
  label.append(caption, select);
  return label;
}

async function renderAllowedSites(focusOrigin) {
  const previousCards = [...allowedSitesEl.querySelectorAll("details[data-origin]")];
  const expanded = new Set(previousCards.filter((card) => card.open).map((card) => card.dataset.origin));
  const focusedIndex = previousCards.findIndex((card) => focusOrigin ? card.dataset.origin === focusOrigin : card.contains(document.activeElement));
  const focusedOrigin = previousCards[focusedIndex]?.dataset.origin;
  const settings = await getSettings();
  const sites = groupAllowedSites(settings);
  originModelCommitters = [];
  const fragment = document.createDocumentFragment();

  for (const site of sites) {
    const li = document.createElement("li");
    const card = document.createElement("details");
    card.className = "allowed-site";
    card.dataset.origin = site.origin;
    card.open = expanded.has(site.origin);
    const summary = document.createElement("summary");
    const origin = document.createElement("code");
    origin.textContent = site.origin;
    const capabilities = document.createElement("span");
    capabilities.className = "site-capabilities";
    capabilities.textContent = site.capabilities.join(" · ");
    summary.append(origin, capabilities);
    card.append(summary);

    if (site.chat) {
      card.append(createChatGrantControl(site.chat, settings.originChatReasoningEfforts));
    }
    for (const grant of site.operations) {
      card.append(createOperationGrantControl(grant));
    }

    if (site.capabilities.length > 1) {
      const actions = document.createElement("div");
      actions.className = "site-actions";
      const revokeAll = document.createElement("button");
      revokeAll.type = "button";
      revokeAll.className = "danger";
      revokeAll.textContent = "Revoke all access";
      revokeAll.setAttribute("aria-label", `Revoke all access for ${site.origin}`);
      revokeAll.addEventListener("click", () => {
        void runSiteAccessAction(async () => {
          await revokeAllOriginAccess(site.origin);
          await renderAllowedSites(site.origin);
          setSiteAccessStatus(`Revoked all access for ${site.origin}. Future requests require approval.`, "ok");
        }, revokeAll);
      });
      actions.append(revokeAll);
      card.append(actions);
    }
    li.append(card);
    fragment.append(li);
  }

  allowedSitesEl.replaceChildren(fragment);
  allowedSitesEmpty.hidden = sites.length > 0;
  if (focusedOrigin) {
    const cards = [...allowedSitesEl.querySelectorAll("details[data-origin]")];
    const target = cards.find((card) => card.dataset.origin === focusedOrigin)
      || cards[Math.min(focusedIndex, cards.length - 1)];
    (target?.querySelector("summary") || allowedSitesHeading).focus();
  }
}

function createChatGrantControl(grant, originChatReasoningEfforts) {
  const section = document.createElement("section");
  section.className = "site-capability";
  section.setAttribute("aria-label", `Chat for ${grant.origin}`);

  const meta = document.createElement("div");
  meta.className = "origin-meta";

  const heading = document.createElement("h4");
  heading.textContent = "Chat";
  meta.append(heading);

  const providerLabel = document.createElement("label");
  providerLabel.className = "origin-model";
  const providerCaption = document.createElement("span");
  providerCaption.textContent = "Provider";
  const originProviderSelect = document.createElement("select");
  originProviderSelect.setAttribute(
    "aria-label",
    `Provider for ${grant.origin}`,
  );
  // Keep an already-granted Ollama selection visible even if currently unavailable.
  // Unknown providerIds stay selected as "(unknown)" — never remapped to a
  // registered provider (that would silently overwrite the fail-closed grant).
  const { providerId: originProviderId, known: providerKnown } =
    populateOriginProviderSelect(originProviderSelect, grant.providerId);
  providerLabel.append(providerCaption, originProviderSelect);
  meta.append(providerLabel);

  const modelLabel = document.createElement("label");
  modelLabel.className = "origin-model";
  const modelCaption = document.createElement("span");
  modelCaption.textContent = "Model";
  const originModelSelect = document.createElement("select");
  originModelSelect.setAttribute("aria-label", `Model for ${grant.origin}`);
  const originModelInput = document.createElement("input");
  originModelInput.type = "text";
  originModelInput.autocomplete = "off";
  originModelInput.spellcheck = false;
  originModelInput.placeholder = "Type to search models…";
  originModelInput.hidden = true;
  const datalistId = `origin-models-${encodeURIComponent(grant.origin)}`;
  originModelInput.setAttribute("list", datalistId);
  originModelInput.setAttribute("aria-label", `Model for ${grant.origin}`);
  const originModelList = document.createElement("datalist");
  originModelList.id = datalistId;
  modelLabel.append(
    modelCaption,
    originModelSelect,
    originModelInput,
    originModelList,
  );
  meta.append(modelLabel);

  const modelStatus = document.createElement("p");
  modelStatus.className = "hint origin-model-hint";
  meta.append(modelStatus);
  meta.append(createSiteReasoningControl(grant.origin, originChatReasoningEfforts[grant.origin]));

  const toolLabels = summarizeToolFingerprintLabels(
    grant.toolFingerprint,
    { id: grant.providerId },
    { toolChoiceNone: grant.toolChoiceNone === true },
  );
  /** @type {string[]} */
  const imageLabels = [];
  if (grant.imageInput === true) imageLabels.push("Image input");
  if (grant.imageOutput === true) imageLabels.push("Image output");

  /**
   * @param {string} caption
   * @param {string[]} labels
   * @param {{ ariaLabel: string, onClick: () => Promise<void> }} revoke
   */
  function appendScopeRow(caption, labels, revoke) {
    if (labels.length === 0) return;
    const scope = document.createElement("div");
    scope.className = "origin-scope";
    const scopeCaption = document.createElement("span");
    scopeCaption.textContent = caption;
    const row = document.createElement("div");
    row.className = "origin-scope-row";
    const scopeText = document.createElement("p");
    scopeText.className = "origin-scope-labels";
    scopeText.textContent = labels.join(" · ");
    const revokeBtn = document.createElement("button");
    revokeBtn.type = "button";
    revokeBtn.className = "linkish";
    revokeBtn.textContent = "Revoke";
    revokeBtn.setAttribute("aria-label", revoke.ariaLabel);
    revokeBtn.addEventListener("click", () => {
      void runSiteAccessAction(revoke.onClick, revokeBtn);
    });
    row.append(scopeText, revokeBtn);
    scope.append(scopeCaption, row);
    meta.append(scope);
  }

  appendScopeRow("Tools", toolLabels, {
    ariaLabel: `Revoke tools for ${grant.origin}`,
    onClick: async () => {
      const ok = await clearOriginToolsScope(grant.origin);
      await renderAllowedSites(grant.origin);
      setSiteAccessStatus(
        ok
          ? `Revoked tools for ${grant.origin}`
          : `Could not revoke tools for ${grant.origin}`,
        ok ? "ok" : "err",
      );
    },
  });
  appendScopeRow("Images", imageLabels, {
    ariaLabel: `Revoke images for ${grant.origin}`,
    onClick: async () => {
      const ok = await clearOriginImageScope(grant.origin);
      await renderAllowedSites(grant.origin);
      setSiteAccessStatus(
        ok
          ? `Revoked images for ${grant.origin}`
          : `Could not revoke images for ${grant.origin}`,
        ok ? "ok" : "err",
      );
    },
  });

  /** Bumped on each model load for this grant so slower fetches cannot repaint. */
  let originModelsLoadId = 0;
  /** @type {Array<{ id: string, label?: string }>} */
  let originModels = [];

  /**
   * @param {string} providerId
   * @returns {string}
   */
  function readOriginModelValue(providerId) {
    if (providerId === ON_DEVICE_PROVIDER_ID) return ON_DEVICE_MODEL_ID;
    if (usesModelAutosuggest(providerId, originModels)) {
      return originModelInput.value.trim();
    }
    return originModelSelect.value;
  }

  /**
   * @param {string} providerId
   * @param {Array<{ id: string, label?: string }>} models
   * @param {string | undefined} selected
   * @param {{ allowUnknown?: boolean, disabled?: boolean }} [opts]
   */
  function populateOriginModelControl(
    providerId,
    models,
    selected,
    opts = {},
  ) {
    const allowUnknown = opts.allowUnknown !== false;
    const disabled = Boolean(opts.disabled);
    const autosuggest = usesModelAutosuggest(providerId, models);
    originModelSelect.hidden = autosuggest;
    originModelInput.hidden = !autosuggest;

    if (autosuggest) {
      populateModelInput(
        originModelInput,
        originModelList,
        models,
        selected,
        {
          allowUnknown,
        },
      );
      originModelInput.disabled = disabled;
      originModelSelect.disabled = true;
      return;
    }

    populateModelSelect(originModelSelect, models, selected, {
      allowUnknown,
    });
    originModelSelect.disabled = disabled;
    originModelInput.disabled = true;
  }

  /** Last provider/model written for this row — skip no-op rewrites. */
  let persistedProviderId = grant.providerId;
  let persistedModel =
    typeof grant.model === "string" ? grant.model.trim() : "";

  /**
   * @param {string} providerId
   * @param {string | undefined} selectedModel
   * @returns {Promise<boolean>} true when this load still matches the select
   */
  async function loadOriginModels(providerId, selectedModel) {
    const loadId = ++originModelsLoadId;

    if (providerId === ON_DEVICE_PROVIDER_ID) {
      originModels = [
        { id: ON_DEVICE_MODEL_ID, label: "Browser-chosen on-device model" },
      ];
      populateOriginModelControl(
        providerId,
        originModels,
        ON_DEVICE_MODEL_ID,
        {
          allowUnknown: false,
          disabled: true,
        },
      );
      if (!isOnDeviceOffered()) {
        modelStatus.textContent =
          "On-device AI is not available in this browser.";
        return false;
      }
      if (!isOnDeviceReady()) {
        modelStatus.textContent =
          "Install the on-device model on the Providers tab before using it for this site.";
        return false;
      }
      modelStatus.textContent = "Browser-chosen on-device model.";
      return true;
    }

    populateOriginModelControl(providerId, [], selectedModel, {
      allowUnknown: true,
      disabled: true,
    });
    modelStatus.textContent = "Loading models…";
    const { models, defaultModel, error } = await fetchModels(providerId, {
      imageOutput: grant.imageOutput === true,
    });
    // Ignore stale responses after the user switches providers mid-flight.
    if (
      loadId !== originModelsLoadId ||
      originProviderSelect.value !== providerId
    ) {
      return false;
    }

    // Keep the saved Ollama grant model visible (read-only) while Ollama is
    // down — same pattern as refreshDefaultModels / unknown-provider grants.
    if (providerId === "ollama" && !ollamaStatus.available) {
      originModels = selectedModel ? [{ id: selectedModel }] : [];
      populateOriginModelControl(
        providerId,
        selectedModel ? [{ id: selectedModel }] : [],
        selectedModel,
        { allowUnknown: true, disabled: true },
      );
      modelStatus.textContent =
        error ||
        "Ollama is unavailable. The saved model is shown read-only until it is running again.";
      return true;
    }

    originModels = models;
    const allowUnknown = allowUnknownFor(providerId);
    const trimmedSelected =
      typeof selectedModel === "string" ? selectedModel.trim() : "";
    const isMissingPersisted =
      !allowUnknown &&
      models.length > 0 &&
      Boolean(trimmedSelected) &&
      providerId === persistedProviderId &&
      trimmedSelected === persistedModel &&
      !models.some((m) => m.id === trimmedSelected);
    const displayModels = isMissingPersisted
      ? [
          {
            id: trimmedSelected,
            label: `${trimmedSelected} (unavailable for chat)`,
          },
          ...models,
        ]
      : models;
    const effectiveSelected =
      !allowUnknown &&
      trimmedSelected &&
      !models.some((m) => m.id === trimmedSelected) &&
      !isMissingPersisted &&
      defaultModel &&
      models.some((m) => m.id === defaultModel)
        ? defaultModel
        : selectedModel;
    populateOriginModelControl(providerId, displayModels, effectiveSelected, {
      allowUnknown,
      disabled: models.length === 0 && !allowUnknown,
    });
    if (error) {
      modelStatus.textContent = error;
    } else if (models.length === 0) {
      modelStatus.textContent = "No models available.";
    } else if (isMissingPersisted) {
      modelStatus.textContent =
        "Saved model is not available for plain chat. Choose a model from the list.";
    } else {
      modelStatus.textContent = "";
    }
    return true;
  }

  /**
   * @returns {Promise<boolean>}
   */
  async function persistGrant() {
    const providerId = originProviderSelect.value;
    // Refuse to rewrite an unknown grant via the model control (or any path
    // that still has the stale id selected). Only an explicit switch to a
    // registered provider may update storage.
    if (!providers.some((p) => p.id === providerId)) {
      setSiteAccessStatus(
        `Choose a registered provider for ${grant.origin} before updating.`,
        "err",
      );
      return false;
    }
    const model = readOriginModelValue(providerId);
    if (
      !isModelValid(model, originModels, {
        allowUnknown: allowUnknownFor(providerId),
      })
    ) {
      setSiteAccessStatus(
        `Choose a valid model for ${grant.origin}`,
        "err",
      );
      return false;
    }
    if (providerId === persistedProviderId && model === persistedModel) {
      return true;
    }
    // Same gate as default-provider Save: do not write site grants for a
    // provider whose optional host access was revoked (Firefox built-in or
    // compat endpoint). Provider change and model edits both go through here.
    if (providersWithRevokedHostAccess.has(providerId)) {
      setSiteAccessStatus(
        providerAccessError(providerId) ||
          "Provider host access was revoked.",
        "err",
      );
      await renderAllowedSites();
      return false;
    }
    try {
      setSiteAccessStatus(`Saving ${grant.origin}…`);
      const ok = await setOriginProviderModel(grant.origin, {
        providerId,
        model,
      });
      if (ok) {
        persistedProviderId = providerId;
        persistedModel = model;
        if (
          !allowUnknownFor(providerId) &&
          originModelSelect.options.length !== originModels.length
        ) {
          populateOriginModelControl(providerId, originModels, model, {
            allowUnknown: false,
            disabled: originModels.length === 0,
          });
          modelStatus.textContent = "";
        }
        setSiteAccessStatus(`Updated ${grant.origin}`, "ok");
        return true;
      }
      setSiteAccessStatus(`Could not update ${grant.origin}`, "err");
      await renderAllowedSites();
      return false;
    } catch (error) {
      await renderAllowedSites().catch(() => {});
      setSiteAccessStatus(error instanceof Error ? error.message : "Could not save this site's route. Retry the change.", "err");
      return false;
    }
  }

  originProviderSelect.addEventListener("change", async () => {
    originProviderSelect.disabled = true;
    const providerId = originProviderSelect.value;
    try {
      if (!providers.some((p) => p.id === providerId)) {
        // User re-selected the unknown placeholder; keep the grant untouched.
        return;
      }

      // Prefer the provider default (e.g. openrouter/auto). OpenRouter uses an
      // autosuggest input that stays blank when selected is omitted, unlike
      // <select> which auto-picks the first catalog entry.
      const preferredModel =
        providerId === ON_DEVICE_PROVIDER_ID
          ? ON_DEVICE_MODEL_ID
          : providers.find((p) => p.id === providerId)?.defaultModel ||
            undefined;
      const applied = await loadOriginModels(providerId, preferredModel);
      if (!applied || originProviderSelect.value !== providerId) {
        return;
      }

      if (
        !isModelValid(readOriginModelValue(providerId), originModels, {
          allowUnknown: allowUnknownFor(providerId),
        })
      ) {
        // The select changes before dynamic model discovery completes.
        // Restore the persisted grant when the new provider cannot supply a
        // model so the UI never implies an unpersisted provider is active.
        await renderAllowedSites();
        setSiteAccessStatus(
          `Could not switch ${grant.origin}: no models are available.`,
          "err",
        );
        return;
      }

      const saved = await persistGrant();
      // Drop the "(unknown)" option after a successful recovery.
      if (saved && !providerKnown) {
        await renderAllowedSites();
      }
    } catch (error) {
      await renderAllowedSites().catch(() => {});
      setSiteAccessStatus(error instanceof Error ? error.message : "Could not update this site's provider.", "err");
    } finally {
      originProviderSelect.disabled = false;
    }
  });

  originModelSelect.addEventListener("change", () => {
    void persistGrant();
  });
  // Autosuggest <input>: `change` alone waits for blur, so also commit on
  // blur and when the Options page is hidden (see flushOriginModelEdits).
  const commitOriginModelInput = () => {
    void persistGrant();
  };
  originModelInput.addEventListener("change", commitOriginModelInput);
  originModelInput.addEventListener("blur", commitOriginModelInput);
  originModelCommitters.push(() => {
    // Blur already commits when focus moves within the page; only flush here
    // when the field is still focused (e.g. Options tab closed mid-edit).
    if (document.activeElement !== originModelInput) return;
    commitOriginModelInput();
  });

  const actions = document.createElement("div");
  actions.className = "actions";

  const button = document.createElement("button");
  button.type = "button";
  button.className = "danger";
  button.textContent = "Revoke chat";
  button.setAttribute("aria-label", `Revoke chat for ${grant.origin}`);
  button.addEventListener("click", async () => {
    await runSiteAccessAction(async () => {
      await revokeOrigin(grant.origin);
      await renderAllowedSites(grant.origin);
      setSiteAccessStatus(`Revoked chat for ${grant.origin}`, "ok");
    }, button);
  });
  actions.append(button);

  section.append(meta, actions);

  if (!providerKnown) {
    // Show the saved model read-only; do not load another provider's catalog.
    originModels = grant.model ? [{ id: grant.model }] : [];
    populateOriginModelControl(
      grant.providerId,
      grant.model ? [{ id: grant.model }] : [],
      grant.model,
      { allowUnknown: true, disabled: true },
    );
    modelStatus.textContent = `Unknown provider "${grant.providerId}". Choose a registered provider to update this grant. Requests for this origin fail until then.`;
  } else {
    void loadOriginModels(originProviderId, grant.model);
  }
  return section;
}

function createOperationGrantControl(grant) {
  const section = document.createElement("section");
  section.className = "site-capability";
  section.setAttribute("aria-label", `${grant.label} for ${grant.origin}`);
  const meta = document.createElement("div");
  meta.className = "origin-meta";
  const heading = document.createElement("h4");
  heading.textContent = grant.label;
  const provider =
    providers.find((candidate) => candidate.id === grant.providerId)?.label ||
    grant.providerId;
  const details = document.createElement("p");
  details.className = "origin-scope-labels";
  details.textContent = [
    provider,
    grant.model,
    ...(grant.voice ? [`Voice: ${grant.voice}`] : []),
    ...(grant.operation === "decide" && grant.imageMediaTypes?.length ? [`Decision images: ${grant.imageMediaTypes.join(", ")}`] : []),
  ].join(" · ");
  meta.append(heading, details);

  const button = document.createElement("button");
  button.type = "button";
  button.className = "danger";
  button.textContent = `Revoke ${grant.label.toLowerCase()}`;
  button.setAttribute("aria-label", `Revoke ${grant.label.toLowerCase()} for ${grant.origin}`);
  button.addEventListener("click", () => {
    void runSiteAccessAction(async () => {
      const ok = await revokeOriginOperation(grant.origin, grant.operation);
      await renderAllowedSites(grant.origin);
      setSiteAccessStatus(
        ok
          ? `Revoked ${grant.label.toLowerCase()} for ${grant.origin}`
          : `Could not revoke ${grant.label.toLowerCase()} for ${grant.origin}`,
        ok ? "ok" : "err",
      );
    }, button);
  });
  section.append(meta, button);
  if (grant.operation === "decide" && grant.imageMediaTypes?.length) {
    const revokeMedia = document.createElement("button");
    revokeMedia.type = "button";
    revokeMedia.className = "danger";
    revokeMedia.textContent = "Revoke decision images";
    revokeMedia.setAttribute("aria-label", `Revoke decision images for ${grant.origin}`);
    revokeMedia.addEventListener("click", () => {
      void runSiteAccessAction(async () => {
        await setOriginOperationRoute(grant.origin, "decide", { providerId: grant.providerId, model: grant.model });
        await renderAllowedSites(grant.origin);
        setSiteAccessStatus(`Revoked decision images for ${grant.origin}. Text decisions remain allowed.`, "ok");
      }, revokeMedia);
    });
    section.append(revokeMedia);
  }
  return section;
}

function fillSimpleSelect(select, entries, preferred) {
  select.replaceChildren();
  for (const entry of entries) {
    const option = document.createElement("option");
    option.value = entry.id;
    option.textContent = entry.label || entry.id;
    if (entry.id === preferred) option.selected = true;
    select.append(option);
  }
  select.disabled = entries.length === 0;
  return select.value;
}

async function loadSpeechModels(operation, providerId, preferredModel) {
  const modelSelect =
    operation === "transcribe"
      ? transcriptionModelSelect
      : synthesisModelSelect;
  modelSelect.disabled = true;
  const response = await chrome.runtime.sendMessage({
    type: "list-models",
    providerId,
    method: operation,
  });
  const models = response?.ok ? normalizeModels(response.models) : [];
  const hint = document.getElementById(`${operation === "transcribe" ? "transcription" : "synthesis"}ModelHint`);
  hint.textContent = response?.error?.message || (providerId === "ollama-cloud" && models.length === 0
    ? `Ollama Cloud currently lists no ${operation === "transcribe" ? "transcription" : "speech synthesis"} models. Choose another provider or retry later.`
    : "");
  hint.hidden = !hint.textContent;
  return fillSimpleSelect(modelSelect, models, preferredModel);
}

let decisionDownloadPollTimer = 0;

function stopDecisionDownloadPoll() {
  if (decisionDownloadPollTimer) {
    clearTimeout(decisionDownloadPollTimer);
    decisionDownloadPollTimer = 0;
  }
}

async function loadDecisionModels(providerId, preferredModel) {
  stopDecisionDownloadPoll();
  const loadId = ++decisionsModelsLoadId;
  decisionsModelSelect.replaceChildren();
  decisionsModelSelect.disabled = true;
  decisionsModelField.hidden = providerId === ON_DEVICE_PROVIDER_ID;
  decisionOnDeviceControls.hidden = providerId !== ON_DEVICE_PROVIDER_ID;
  const response = await chrome.runtime.sendMessage({
    type: "list-models",
    method: "decide",
    providerId,
  });
  if (loadId !== decisionsModelsLoadId) return;
  const models = response?.ok ? normalizeModels(response.models) : [];
  fillSimpleSelect(decisionsModelSelect, models, preferredModel);
  if (providerId === ON_DEVICE_PROVIDER_ID) {
    const status = await chrome.runtime.sendMessage({ type: "on-device-status", method: "decide" });
    if (loadId !== decisionsModelsLoadId) return;
    const available = status?.ok && status.availability === "available";
    const installable = status?.ok && ["available", "downloadable", "downloading"].includes(status.availability);
    decisionsModelSelect.disabled = !available || models.length === 0;
    const downloading = status?.ok && status.availability === "downloading";
    // A browser-reported download (started elsewhere) must not be doubled up by
    // a second install session from this page.
    // Install must call DecisionModel.create in this page so the click keeps
    // user activation; the SW/offscreen path cannot provide it.
    const canInstallInPage =
      typeof globalThis.DecisionModel?.create === "function";
    decisionOnDeviceInstall.disabled =
      !installable || !canInstallInPage || available || downloading || Boolean(decisionInstallController);
    // Nothing to install once the model is ready; keep the panel clean.
    decisionOnDeviceInstall.hidden = Boolean(available) || !canInstallInPage;
    decisionOnDeviceControls.hidden =
      (Boolean(available) || !canInstallInPage) && !decisionInstallController;
    if (downloading && !decisionInstallController) {
      // Re-probe so the panel updates when a download started elsewhere finishes.
      decisionDownloadPollTimer = window.setTimeout(() => {
        decisionDownloadPollTimer = 0;
        if (decisionsProviderSelect.value !== ON_DEVICE_PROVIDER_ID) return;
        void loadDecisionModels(
          ON_DEVICE_PROVIDER_ID,
          decisionsModelSelect.value || preferredModel
        ).catch(() => {});
      }, 2000);
    }
    decisionsModelHint.textContent = available
      ? "Chrome's browser-chosen decision model is ready. No API key needed; decisions stay on this device. Supports up to 16 questions per request."
      : downloading
        ? "Chrome is downloading the decision model. This can take a while; this panel updates when it finishes."
        : installable && !canInstallInPage
          ? "The decision model is downloadable, but Install needs the Decisions API in this Options page (for the required user gesture). It is not available here."
          : installable
        ? "Install Chrome's decision model here before using On-device decisions. This is separate from the chat model."
        : "Chrome Decisions API (DecisionModel) is unavailable. Enable the Decisions API in Chrome and relaunch, then reopen Options.";
    return;
  }
  decisionsModelHint.textContent = models.length
    ? providerId === "openai"
      ? "Uses your saved OpenAI API key and the Decisions beta service with gpt-6-luna."
      : providerId === "openrouter"
        ? "Uses your saved OpenRouter API key and the Decisions alpha service."
        : providerId === "ppq"
          ? "Uses your saved PayPerQ API key and its separate System One Decisions API."
          : providerId === "ollama-cloud"
            ? "Uses your saved Ollama Cloud API key. Cloud decisions require a paid plan or usage credits; no local server needed."
          : providerId === "gemini"
            ? "Uses your saved Google Gemini API key and the Gemini Decisions API."
          : "Uses installed local decision models on Ollama 0.35+ (Clef: 0.35.1+; MLX: 0.40+)."
    : response?.error?.message ||
      (providerId === "openai"
        ? "No OpenAI decision models are available."
        : providerId === "openrouter"
          ? "No decision models are currently listed by OpenRouter."
          : providerId === "ppq"
            ? "No decision models are currently listed by PayPerQ. Retry discovery."
            : providerId === "ollama-cloud"
              ? "No decision models are currently listed by Ollama Cloud. Retry discovery."
            : providerId === "gemini"
              ? "No Gemini decision models are available."
            : "No installed decision models. Run ollama pull nimble. GGUF requires Ollama 0.35+ (Clef: 0.35.1+); MLX requires 0.40+.");
}

async function loadDecisionDefaultControls(settings) {
  const response = await chrome.runtime.sendMessage({
    type: "list-providers",
    method: "decide",
  });
  decisionsProviders = Array.isArray(response?.providers)
    ? response.providers
    : [];
  const stored = settings.operationDefaults.decide;
  const providerId = fillSimpleSelect(
    decisionsProviderSelect,
    decisionsProviders,
    stored?.providerId || "openrouter"
  );
  const provider = decisionsProviders.find((entry) => entry.id === providerId);
  await loadDecisionModels(
    providerId,
    stored?.providerId === providerId ? stored.model : provider?.defaultModel
  );
}

async function persistDecisionDefault() {
  const providerId = decisionsProviderSelect.value;
  const model = decisionsModelSelect.value;
  if (!providerId) return;
  if (!model || decisionsModelSelect.disabled) {
    decisionsStatus.textContent =
      providerId === ON_DEVICE_PROVIDER_ID
        ? "Install the on-device decision model before saving it as the default. The previous decisions default is still active."
        : "No models available for this provider. The previous decisions default is still active.";
    decisionsStatus.className = "status err";
    return;
  }
  decisionsStatus.textContent = "Saving decisions default…";
  decisionsStatus.className = "status";
  await saveSettings({ operationDefaults: { decide: { providerId, model } } });
  decisionsStatus.textContent = "Decisions default saved.";
  decisionsStatus.className = "status ok";
}

async function loadSynthesisVoices(providerId, model, preferredVoice) {
  synthesisVoiceSelect.disabled = true;
  const response = await chrome.runtime.sendMessage({
    type: "list-voices",
    providerId,
    model,
  });
  const voices = response?.ok ? normalizeModels(response.voices) : [];
  return fillSimpleSelect(synthesisVoiceSelect, voices, preferredVoice);
}

async function persistSpeechDefault(operation) {
  const providerId =
    operation === "transcribe"
      ? transcriptionProviderSelect.value
      : synthesisProviderSelect.value;
  const model =
    operation === "transcribe"
      ? transcriptionModelSelect.value
      : synthesisModelSelect.value;
  const voice =
    operation === "synthesize" ? synthesisVoiceSelect.value : undefined;
  if (!providerId || !model || (operation === "synthesize" && !voice)) return;
  await saveSettings({
    operationDefaults: {
      [operation]: {
        providerId,
        model,
        ...(voice ? { voice } : {}),
      },
    },
  });
  speechStatus.textContent = `${operation === "transcribe" ? "Transcription" : "Synthesis"} default saved.`;
  speechStatus.className = "status ok";
}

async function loadSpeechDefaultControls(settings) {
  for (const operation of /** @type {const} */ (["transcribe", "synthesize"])) {
    const response = await chrome.runtime.sendMessage({
      type: "list-providers",
      method: operation,
    });
    speechProviders[operation] = Array.isArray(response?.providers)
      ? response.providers
      : [];
    const providerSelect =
      operation === "transcribe"
        ? transcriptionProviderSelect
        : synthesisProviderSelect;
    const stored = settings.operationDefaults[operation];
    const providerId = fillSimpleSelect(
      providerSelect,
      speechProviders[operation],
      stored?.providerId,
    );
    const provider = speechProviders[operation].find(
      (candidate) => candidate.id === providerId,
    );
    const model = await loadSpeechModels(
      operation,
      providerId,
      stored?.providerId === providerId ? stored.model : provider?.defaultModel,
    );
    if (operation === "synthesize") {
      await loadSynthesisVoices(
        providerId,
        model,
        stored?.providerId === providerId
          ? stored.voice
          : provider?.defaultVoice,
      );
    }
  }
}

/**
 * Populate a per-origin provider select. Same availability rules as
 * populateProviderSelect. Unknown provider ids are listed as "(unknown)" so Options
 * never silently remaps a fail-closed grant onto the first registered provider.
 * @param {HTMLSelectElement} select
 * @param {string} selectedId
 * @returns {{ providerId: string, known: boolean }}
 */
function populateOriginProviderSelect(select, selectedId) {
  select.replaceChildren();
  const known = providers.some((p) => p.id === selectedId);

  if (!known && selectedId) {
    const unknownOpt = document.createElement("option");
    unknownOpt.value = selectedId;
    unknownOpt.textContent = `${selectedId} (unknown)`;
    unknownOpt.selected = true;
    select.append(unknownOpt);
  }

  for (const provider of providers) {
    if (
      provider.id === ON_DEVICE_PROVIDER_ID &&
      !isOnDeviceOffered() &&
      selectedId !== ON_DEVICE_PROVIDER_ID
    ) {
      continue;
    }

    const option = document.createElement("option");
    option.value = provider.id;
    const ollamaDown = provider.id === "ollama" && !ollamaStatus.available;
    const hostAccessRevoked = providersWithRevokedHostAccess.has(provider.id);
    const onDeviceGone =
      provider.id === ON_DEVICE_PROVIDER_ID && !isOnDeviceOffered();
    const onDeviceNeedsInstall =
      provider.id === ON_DEVICE_PROVIDER_ID &&
      isOnDeviceOffered() &&
      !isOnDeviceReady();
    // Keep unavailable providers selectable so their status can be inspected.
    // An uninstalled on-device model remains blocked when it is not this grant.
    option.disabled = onDeviceNeedsInstall && selectedId !== provider.id;
    if (onDeviceGone) {
      option.textContent = `${provider.label} (unavailable)`;
    } else if (onDeviceNeedsInstall) {
      option.textContent = `${provider.label} (install required)`;
      // Still allow selecting current grant; block switching *to* until installed.
      option.disabled = selectedId !== ON_DEVICE_PROVIDER_ID;
    } else if (ollamaDown || hostAccessRevoked) {
      option.textContent = `${provider.label} (unavailable)`;
    } else {
      option.textContent = provider.label;
    }
    if (known && provider.id === selectedId) option.selected = true;
    select.append(option);
  }
  return { providerId: selectedId, known };
}

async function renderBlocked() {
  const blocks = await listBlockedOrigins();
  blockedEl.replaceChildren();
  blockedEmpty.hidden = blocks.length > 0;

  for (const block of blocks) {
    const li = document.createElement("li");
    const code = document.createElement("code");
    code.textContent = block.origin;

    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Unblock";
    button.addEventListener("click", async () => {
      await runSiteAccessAction(async () => {
        await unblockOrigin(block.origin);
        await renderBlocked();
        setSiteAccessStatus(`Unblocked ${block.origin}`, "ok");
      }, button);
    });

    li.append(code, button);
    blockedEl.append(li);
  }
}

async function loadProviders() {
  const response = await chrome.runtime.sendMessage({ type: "list-providers" });
  providers = Array.isArray(response?.providers) ? response.providers : [];
  await refreshProviderHostAccess();
}

/** Reconcile optional Firefox host grants so every provider uses the same status. */
async function refreshProviderHostAccess() {
  const revoked = await Promise.all(
    providers.map(async (provider) => {
      if (provider.id === ON_DEVICE_PROVIDER_ID) return "";

      let granted;
      if (provider.id.startsWith("compat:")) {
        const endpoint = compatEndpoints.find((item) => item.id === provider.id);
        if (!endpoint) return "";
        granted = await hasHostPermissionForBaseUrl(endpoint.baseUrl);
      } else {
        granted = await hasBuiltInHostPermission(provider.id);
      }
      return granted ? "" : provider.id;
    }),
  );

  providersWithRevokedHostAccess.clear();
  for (const providerId of revoked) {
    if (providerId) providersWithRevokedHostAccess.add(providerId);
  }
}

/**
 * @param {string} message
 * @param {"ok" | "err" | ""} [kind]
 */
function setCompatStatus(message, kind = "") {
  compatStatusEl.textContent = message;
  compatStatusEl.className = `status${kind ? ` ${kind}` : ""}`;
}

function updateCompatWebSearchFields() {
  const showToolType =
    compatWebSearchModeSelect.value === "chat_completions";
  compatWebSearchToolTypeField.hidden = !showToolType;
  compatWebSearchToolTypeHint.hidden = !showToolType;
  if (!showToolType) {
    compatWebSearchToolTypeInput.removeAttribute("aria-invalid");
  }
}

compatWebSearchModeSelect.addEventListener("change", () => {
  if (
    compatWebSearchModeSelect.value === "chat_completions" &&
    !compatWebSearchToolTypeInput.value.trim()
  ) {
    compatWebSearchToolTypeInput.value = DEFAULT_COMPAT_WEB_SEARCH_TOOL_TYPE;
  }
  updateCompatWebSearchFields();
});

compatWebSearchToolTypeInput.addEventListener("input", () => {
  if (compatWebSearchToolTypeInput.value.trim()) {
    compatWebSearchToolTypeInput.removeAttribute("aria-invalid");
  }
});

updateCompatWebSearchFields();

function syncCompatPresetButtons() {
  if (!compatPresetsEl) return;
  for (const button of compatPresetsEl.querySelectorAll("button[data-preset-id]")) {
    button.setAttribute(
      "aria-pressed",
      String(button.dataset.presetId === selectedCompatPresetId),
    );
  }
}

function resetCompatPresetChrome() {
  selectedCompatPresetId = "";
  syncCompatPresetButtons();
  if (compatPresetHint) {
    compatPresetHint.replaceChildren();
    compatPresetHint.hidden = true;
  }
  if (compatApiKeyLabel) {
    compatApiKeyLabel.textContent = "API key (optional)";
  }
  compatApiKeyInput.placeholder = "Leave blank if the server does not need one";
}

/**
 * Prefill the OpenAI-compatible server form from a static preset while keeping
 * every field editable and preserving any already-entered API key.
 * @param {string} presetId
 */
function applyCompatPreset(presetId) {
  const preset = findCompatPreset(presetId, { safari: isSafariBuild() });
  if (!preset) return;

  selectedCompatPresetId = preset.id;
  syncCompatPresetButtons();

  compatNameInput.value = preset.name;
  compatBaseUrlInput.value = preset.baseUrl;

  const webSearch = normalizeCompatWebSearch(preset.webSearch);
  compatWebSearchModeSelect.value = webSearch ? webSearch.mode : "off";
  compatWebSearchToolTypeInput.value =
    webSearch?.mode === "chat_completions"
      ? webSearch.toolType
      : DEFAULT_COMPAT_WEB_SEARCH_TOOL_TYPE;
  compatWebSearchToolTypeInput.removeAttribute("aria-invalid");
  updateCompatWebSearchFields();

  if (compatApiKeyLabel) {
    compatApiKeyLabel.textContent = preset.requiresApiKey
      ? "API key"
      : "API key (optional)";
  }
  compatApiKeyInput.placeholder = preset.requiresApiKey
    ? "Paste your API key"
    : "Leave blank if the server does not need one";

  if (compatPresetHint) {
    const text = preset.hint
      ? `Prefilled ${preset.name}. ${preset.hint}`
      : `Prefilled ${preset.name}.`;
    compatPresetHint.replaceChildren(document.createTextNode(text));
    if (preset.setupLink?.href && preset.setupLink?.label) {
      const link = document.createElement("a");
      link.href = preset.setupLink.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = preset.setupLink.label;
      compatPresetHint.append(
        document.createTextNode(" "),
        link,
        document.createTextNode("."),
      );
    }
    compatPresetHint.hidden = false;
  }

  if (!compatEditingId) {
    compatCancelButton.textContent = "Clear";
    compatCancelButton.hidden = false;
  }

  setCompatStatus("");
  if (preset.requiresApiKey) {
    compatApiKeyInput.focus();
  }
}

function renderCompatPresets() {
  if (!compatCloudPresetsEl || !compatLocalPresetsEl) return;
  compatCloudPresetsEl.replaceChildren();
  compatLocalPresetsEl.replaceChildren();

  const presets = getCompatPresets({ safari: isSafariBuild() });
  const cloudPresets = presets.filter((preset) => preset.category === "cloud");
  const localPresets = presets.filter((preset) => preset.category === "local");

  const makeButton = (preset) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "preset-chip";
    button.dataset.presetId = preset.id;
    button.setAttribute("aria-pressed", "false");
    button.textContent = preset.name;
    button.addEventListener("click", () => applyCompatPreset(preset.id));
    return button;
  };

  for (const preset of cloudPresets) {
    compatCloudPresetsEl.append(makeButton(preset));
  }
  for (const preset of localPresets) {
    compatLocalPresetsEl.append(makeButton(preset));
  }
  if (compatLocalPresetsGroup) {
    compatLocalPresetsGroup.hidden = localPresets.length === 0;
  }
  syncCompatPresetButtons();
}

renderCompatPresets();

function resetCompatForm() {
  compatEditingId = "";
  compatNameInput.value = "";
  compatBaseUrlInput.value = "";
  compatApiKeyInput.value = "";
  compatWebSearchModeSelect.value = "off";
  compatWebSearchToolTypeInput.value = DEFAULT_COMPAT_WEB_SEARCH_TOOL_TYPE;
  compatWebSearchToolTypeInput.removeAttribute("aria-invalid");
  updateCompatWebSearchFields();
  resetCompatPresetChrome();
  compatSaveButton.textContent = "Add server";
  compatCancelButton.textContent = "Cancel edit";
  compatCancelButton.hidden = true;
}

async function previewPPQTransfer(endpointId) {
  try {
    const settings = await getSettings();
    ppqTransferReview = ppqTransferPreview(settings, endpointId);
    const { source, model, hasConflict, removedOnlineSuffix } = ppqTransferReview;
    ppqTransferSummary.textContent = `From ${source.name} (${source.baseUrl}). Chat model: ${model}. API key: ${source.apiKey ? "saved" : "missing"}.`;
    ppqTransferModelNote.hidden = !removedOnlineSuffix;
    ppqTransferReplaceField.hidden = !hasConflict;
    ppqTransferReplace.checked = false;
    ppqTransferStatus.textContent = source.apiKey ? "" : "Save an API key for this server before transferring it.";
    ppqTransferStatus.className = "status";
    ppqTransferConfirm.disabled = !source.apiKey || hasConflict;
    ppqTransferDialog.showModal();
  } catch (error) {
    setCompatStatus(error instanceof Error ? error.message : "Could not preview the transfer.", "err");
  }
}

ppqTransferReplace.addEventListener("change", () => {
  ppqTransferConfirm.disabled = ppqTransferBusy || !ppqTransferReview?.source.apiKey ||
    (ppqTransferReview.hasConflict && !ppqTransferReplace.checked);
});
ppqTransferDialog.addEventListener("cancel", (event) => {
  if (ppqTransferBusy) event.preventDefault();
});
ppqTransferDialog.addEventListener("close", () => { ppqTransferReview = null; });
ppqTransferForm.addEventListener("submit", async (event) => {
  if (event.submitter?.value !== "confirm") return;
  event.preventDefault();
  if (!ppqTransferReview || ppqTransferBusy) return;
  const review = ppqTransferReview;
  ppqTransferBusy = true;
  ppqTransferConfirm.disabled = true;
  ppqTransferCancel.disabled = true;
  ppqTransferReplace.disabled = true;
  ppqTransferStatus.textContent = "Transferring saved settings…";
  let transferred = false;
  try {
    if (!(await hasBuiltInHostPermission("ppq"))) {
      throw new Error(`Host access for PayPerQ was revoked. Restore it in ${revokedHostAccessRestoreHint()} before transferring.`);
    }
    await transferPPQCompatEndpoint(review.source.id, {
      expected: review, replaceExisting: ppqTransferReplace.checked,
    });
    transferred = true;
    ppqTransferDialog.close();
    syncApiKeyDraftFromInput();
    syncModelDraftFromControl();
    const settings = await getSettings();
    apiKeyDrafts.ppq = settings.apiKeys.ppq;
    modelDrafts.ppq = settings.defaultModels.ppq;
    delete apiKeyDrafts[review.source.id];
    delete modelDrafts[review.source.id];
    apiKeyBoundProviderId = "";
    clearCachedModels(review.source.id);
    clearCachedModels("ppq");
    if (compatEditingId === review.source.id) resetCompatForm();
    compatEndpoints = settings.compatEndpoints;
    savedDefaultProviderId = settings.defaultProviderId;
    const selected = providerSelect.value === review.source.id ? "ppq" : providerSelect.value;
    await loadProviders();
    await refreshProviderHostAccess();
    const nextProvider = populateProviderSelect(providerSelect, selected || settings.defaultProviderId);
    modelBoundProviderId = nextProvider;
    updateProviderChrome(nextProvider);
    await refreshDefaultModels(nextProvider, preferredDefaultModel(nextProvider));
    renderCompatEndpoints();
    await renderAllowedSites();
    setCompatStatus("Transferred to PayPerQ and removed the custom server. Affected sites will ask for approval again.", "ok");
    setStatus("PayPerQ settings transferred.", "ok");
  } catch (error) {
    if (transferred) {
      setCompatStatus("Transfer saved. Reload Options to refresh the display.", "ok");
    } else {
      ppqTransferStatus.textContent = error instanceof Error ? error.message : "Could not transfer settings. The custom server was kept.";
      ppqTransferStatus.className = "status err";
    }
  } finally {
    ppqTransferBusy = false;
    ppqTransferCancel.disabled = false;
    ppqTransferReplace.disabled = false;
    ppqTransferConfirm.disabled = !ppqTransferReview?.source.apiKey ||
      (ppqTransferReview.hasConflict && !ppqTransferReplace.checked);
  }
});

function renderCompatEndpoints() {
  compatEndpointsEl.replaceChildren();
  const hasEndpoints = compatEndpoints.length > 0;
  compatEndpointsEl.hidden = !hasEndpoints;
  compatEndpointsEmpty.hidden = hasEndpoints;

  for (const endpoint of compatEndpoints) {
    const li = document.createElement("li");
    const meta = document.createElement("div");
    meta.className = "origin-meta";

    const title = document.createElement("strong");
    title.textContent = endpoint.name;
    const url = document.createElement("code");
    url.textContent = endpoint.baseUrl;
    meta.append(title, url);

    const webSearch = normalizeCompatWebSearch(endpoint.webSearch);
    if (webSearch) {
      const searchHint = document.createElement("p");
      searchHint.className = "hint";
      if (webSearch.mode === "responses") {
        const pathCode = document.createElement("code");
        pathCode.textContent = "/responses";
        searchHint.append(
          document.createTextNode("Hosted web search: Responses API ("),
          pathCode,
          document.createTextNode(")"),
        );
      } else {
        const typeCode = document.createElement("code");
        typeCode.textContent = webSearch.toolType;
        searchHint.append(
          document.createTextNode("Hosted web search: Chat Completions tool ("),
          typeCode,
          document.createTextNode(")"),
        );
      }
      meta.append(searchHint);
    }

    if (isPPQCompatEndpoint(endpoint)) {
      const hint = document.createElement("p");
      hint.className = "hint";
      hint.textContent = "Move your saved key and model to the built-in PayPerQ provider.";
      meta.append(hint);
    }

    const actions = document.createElement("div");
    actions.className = "actions";

    if (isPPQCompatEndpoint(endpoint)) {
      const transferBtn = document.createElement("button");
      transferBtn.type = "button";
      transferBtn.textContent = "Transfer settings";
      transferBtn.addEventListener("click", () => previewPPQTransfer(endpoint.id));
      actions.append(transferBtn);
    }

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => {
      compatEditingId = endpoint.id;
      compatNameInput.value = endpoint.name;
      compatBaseUrlInput.value = endpoint.baseUrl;
      compatApiKeyInput.value = apiKeyDrafts[endpoint.id] || "";
      const webSearch = normalizeCompatWebSearch(endpoint.webSearch);
      compatWebSearchModeSelect.value = webSearch ? webSearch.mode : "off";
      compatWebSearchToolTypeInput.value =
        webSearch?.mode === "chat_completions"
          ? webSearch.toolType
          : DEFAULT_COMPAT_WEB_SEARCH_TOOL_TYPE;
      compatWebSearchToolTypeInput.removeAttribute("aria-invalid");
      updateCompatWebSearchFields();
      resetCompatPresetChrome();
      compatSaveButton.textContent = "Save changes";
      compatCancelButton.textContent = "Cancel edit";
      compatCancelButton.hidden = false;
      setCompatStatus("");
      compatNameInput.focus();
    });

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "danger";
    removeBtn.textContent = "Remove";
    removeBtn.addEventListener("click", async () => {
      removeBtn.disabled = true;
      setCompatStatus("Removing server…");
      try {
        const next = compatEndpoints.filter((e) => e.id !== endpoint.id);
        await saveCompatEndpoints(next);
        delete apiKeyDrafts[endpoint.id];
        await saveSettings({ apiKeys: { [endpoint.id]: "" } });
        clearCachedModels(endpoint.id);
        if (compatEditingId === endpoint.id) resetCompatForm();
        const settings = await getSettings();
        compatEndpoints = settings.compatEndpoints;
        await loadProviders();
        savedDefaultProviderId = settings.defaultProviderId;
        const nextProvider = populateProviderSelect(
          providerSelect,
          settings.defaultProviderId,
        );
        modelBoundProviderId = nextProvider;
        updateProviderChrome(nextProvider);
        await refreshDefaultModels(
          nextProvider,
          preferredDefaultModel(nextProvider),
        );
        await renderAllowedSites();
        renderCompatEndpoints();
        setCompatStatus(`Removed ${endpoint.name}.`, "ok");
        setStatus(`Removed ${endpoint.name}.`, "ok");
      } catch (error) {
        setCompatStatus(error instanceof Error ? error.message : "Could not remove server. Retry the change.", "err");
      } finally {
        removeBtn.disabled = false;
      }
    });

    actions.append(editBtn, removeBtn);
    li.append(meta, actions);
    compatEndpointsEl.append(li);
  }
}

compatCancelButton.addEventListener("click", () => {
  resetCompatForm();
  setCompatStatus("");
});

compatSaveButton.addEventListener("click", async () => {
  compatSaveButton.disabled = true;
  setCompatStatus("Saving server…");
  try {
    const name = compatNameInput.value.trim();
    const baseUrl = normalizeCompatBaseUrl(compatBaseUrlInput.value);
    if (!name) {
      setCompatStatus("Enter a name for this server.", "err");
      return;
    }
    if (!baseUrl) {
      setCompatStatus(
        "Enter a valid http(s) URL (e.g. http://127.0.0.1:1234).",
        "err",
      );
      return;
    }
    if (isSafariBuild() && new URL(baseUrl).protocol === "http:") {
      setCompatStatus(
        "Safari requires HTTPS for custom servers. HTTP and loopback URLs are not available in this build.",
        "err",
      );
      return;
    }
    if (isFirefoxBuild() && new URL(baseUrl).protocol === "http:" &&
        !originPatternFromBaseUrl(baseUrl)) {
      setCompatStatus("Firefox requires HTTPS for non-loopback servers. Use HTTPS or a localhost/127.0.0.1/[::1] address.", "err");
      return;
    }

    const webSearchMode = compatWebSearchModeSelect.value;
    /** @type {import("../src/providers/hosted-tools.js").CompatWebSearchConfig | undefined} */
    let webSearch;
    if (webSearchMode === "responses") {
      webSearch = { mode: "responses" };
    } else if (webSearchMode === "chat_completions") {
      const toolType = compatWebSearchToolTypeInput.value.trim();
      if (!toolType) {
        compatWebSearchToolTypeInput.setAttribute("aria-invalid", "true");
        setCompatStatus(
          "Enter a tool type for Chat Completions web search (e.g. web_search).",
          "err",
        );
        compatWebSearchToolTypeInput.focus();
        return;
      }
      compatWebSearchToolTypeInput.removeAttribute("aria-invalid");
      webSearch = { mode: "chat_completions", toolType };
    }

    const granted = await requestHostPermissionForBaseUrl(baseUrl);
    if (!granted) {
      setCompatStatus(
        "Host permission was not granted. Allow access to this server before saving it.",
        "err",
      );
      return;
    }

    try {
      await ensureLoopbackOriginBypassForBaseUrl(baseUrl);
    } catch (err) {
      console.warn("Failed to install loopback Origin bypass", err);
    }

    const id = compatEditingId || `compat:${crypto.randomUUID()}`;
    const next = compatEndpoints.filter((e) => e.id !== id);
    next.push(webSearch ? { id, name, baseUrl, webSearch } : { id, name, baseUrl });
    await saveCompatEndpoints(next);

    const key = compatApiKeyInput.value.trim();
    apiKeyDrafts[id] = key;
    await saveSettings({ apiKeys: { [id]: key } });

    clearCachedModels(id);
    const settings = await getSettings();
    compatEndpoints = settings.compatEndpoints;
    await loadProviders();
    renderCompatEndpoints();
    resetCompatForm();

    const currentProvider = populateProviderSelect(
      providerSelect,
      providerSelect.value || settings.defaultProviderId,
    );
    modelBoundProviderId = currentProvider;
    updateProviderChrome(currentProvider);
    await refreshDefaultModels(
      currentProvider,
      preferredDefaultModel(currentProvider),
    );
    await renderAllowedSites();
    setCompatStatus(`Saved ${name}.`, "ok");
    setStatus(`Saved OpenAI-compatible server ${name}.`, "ok");
  } catch (err) {
    setCompatStatus(
      err instanceof Error ? err.message : "Failed to save server",
      "err",
    );
  } finally {
    compatSaveButton.disabled = false;
  }
});

async function load() {
  await loadProviders();
  await Promise.all([refreshOllamaStatus(), refreshOnDeviceStatus()]);
  const settings = await getSettings();
  savedChatReasoningEffort = settings.chatReasoningEffort;
  chatReasoningEffortSelect.value = savedChatReasoningEffort;
  chatReasoningEffortSelect.disabled = false;
  compatEndpoints = settings.compatEndpoints;
  await refreshProviderHostAccess();
  savedDefaultProviderId = settings.defaultProviderId;
  modelDrafts = { ...settings.defaultModels };
  for (const [providerId, model] of Object.entries(modelDrafts)) {
    if (!isPlausibleModelForProvider(providerId, model)) {
      delete modelDrafts[providerId];
    }
  }
  if (
    settings.defaultProviderId &&
    settings.defaultModel &&
    isPlausibleModelForProvider(
      settings.defaultProviderId,
      settings.defaultModel,
    )
  ) {
    modelDrafts[settings.defaultProviderId] = settings.defaultModel;
  }
  if (settings.defaultProviderId === ON_DEVICE_PROVIDER_ID) {
    modelDrafts[ON_DEVICE_PROVIDER_ID] = ON_DEVICE_MODEL_ID;
  }
  apiKeyDrafts = { ...settings.apiKeys };
  apiKeyBoundProviderId = "";
  const effectiveProvider = populateProviderSelect(
    providerSelect,
    settings.defaultProviderId,
  );
  modelBoundProviderId = effectiveProvider;
  updateProviderChrome(effectiveProvider);
  await refreshDefaultModels(
    effectiveProvider,
    preferredDefaultModel(effectiveProvider),
  );
  await loadSpeechDefaultControls(settings);
  await loadDecisionDefaultControls(settings);
  renderCompatEndpoints();
  await renderAllowedSites();
  await renderBlocked();
}

/**
 * Persist default provider + model + API key drafts (shared by Save and Install).
 * @param {string} providerId
 * @param {string} model
 */
async function persistDefaultSettings(providerId, model) {
  syncApiKeyDraftFromInput();
  syncModelDraftFromControl();
  modelDrafts[providerId] = model;

  /** @type {Record<string, string>} */
  const apiKeys = {};
  for (const provider of providers) {
    if (!provider.requiresApiKey && !provider.optionalApiKey) continue;
    apiKeys[provider.id] = apiKeyDrafts[provider.id] || "";
  }

  const previousSettings = await getSettings();
  let refreshModelsAfterKeyChange = false;
  for (const provider of providers) {
    if (!provider.requiresApiKey && !provider.optionalApiKey) continue;
    const prev = (previousSettings.apiKeys[provider.id] || "").trim();
    const next = (apiKeys[provider.id] || "").trim();
    if (prev === next) continue;
    clearCachedModels(provider.id);
    if (provider.id === providerId) refreshModelsAfterKeyChange = true;
  }

  await saveSettings({
    apiKeys,
    defaultProviderId: providerId,
    defaultModel: model,
    defaultModels: modelDrafts,
  });
  savedDefaultProviderId = providerId;
  if (refreshModelsAfterKeyChange) {
    await refreshDefaultModels(providerId, model);
  }
}

chatReasoningEffortSelect.addEventListener("change", async () => {
  chatReasoningEffortSelect.disabled = true;
  chatReasoningStatus.textContent = "Saving reasoning effort…";
  chatReasoningStatus.className = "status";
  try {
    await saveSettings({ chatReasoningEffort: chatReasoningEffortSelect.value });
    savedChatReasoningEffort = chatReasoningEffortSelect.value;
    for (const option of document.querySelectorAll('select[data-origin-reasoning] option[value="global"]')) {
      option.textContent = globalReasoningLabel();
    }
    chatReasoningStatus.textContent = "Saved. Applies to the next chat request on sites using the global setting.";
    chatReasoningStatus.className = "status ok";
  } catch (err) {
    chatReasoningEffortSelect.value = savedChatReasoningEffort;
    chatReasoningStatus.textContent =
      err instanceof Error ? err.message : "Failed to save reasoning effort.";
    chatReasoningStatus.className = "status err";
  } finally {
    chatReasoningEffortSelect.disabled = false;
  }
});

async function updateSpeechControl(operation, update) {
  speechStatus.textContent = "Saving speech default…";
  speechStatus.className = "status";
  try {
    await update();
    await persistSpeechDefault(operation);
  } catch (err) {
    speechStatus.textContent =
      err instanceof Error ? err.message : "Failed to save speech default.";
    speechStatus.className = "status err";
  }
}

transcriptionProviderSelect.addEventListener("change", () => {
  void updateSpeechControl("transcribe", async () => {
    const providerId = transcriptionProviderSelect.value;
    const provider = speechProviders.transcribe.find(
      (candidate) => candidate.id === providerId,
    );
    await loadSpeechModels("transcribe", providerId, provider?.defaultModel);
  });
});
transcriptionModelSelect.addEventListener("change", () => {
  void updateSpeechControl("transcribe", async () => {});
});
synthesisProviderSelect.addEventListener("change", () => {
  void updateSpeechControl("synthesize", async () => {
    const providerId = synthesisProviderSelect.value;
    const provider = speechProviders.synthesize.find(
      (candidate) => candidate.id === providerId,
    );
    const model = await loadSpeechModels(
      "synthesize",
      providerId,
      provider?.defaultModel,
    );
    await loadSynthesisVoices(providerId, model, provider?.defaultVoice);
  });
});
synthesisModelSelect.addEventListener("change", () => {
  void updateSpeechControl("synthesize", async () => {
    await loadSynthesisVoices(
      synthesisProviderSelect.value,
      synthesisModelSelect.value,
      undefined,
    );
  });
});
synthesisVoiceSelect.addEventListener("change", () => {
  void updateSpeechControl("synthesize", async () => {});
});

decisionOnDeviceInstall.addEventListener("click", async () => {
  if (decisionInstallController) return;
  const controller = new AbortController();
  decisionInstallController = controller;
  stopDecisionDownloadPoll();
  decisionOnDeviceInstall.disabled = true;
  decisionOnDeviceCancel.hidden = false;
  decisionsProviderSelect.disabled = true;
  decisionsStatus.className = "status";
  decisionsStatus.textContent = "Installing on-device decision model…";
  try {
    const runInstall = () =>
      installDecisionModel({ DecisionModel: globalThis.DecisionModel, signal: controller.signal,
        onProgress: (loaded) => {
          if (typeof loaded === "number" && Number.isFinite(loaded))
            decisionsStatus.textContent = `Downloading decision model… ${Math.round(Math.max(0, Math.min(1, loaded)) * 100)}%`;
        } });
    // No slow await before create(): the lock request resolves within the
    // transient user-activation window. The lock is shared across Options tabs
    // so only one page can run a decision-model install at a time.
    if (navigator.locks?.request) {
      const started = await navigator.locks.request(
        DECISION_INSTALL_LOCK,
        { ifAvailable: true },
        async (lock) => {
          if (!lock) return false;
          await runInstall();
          return true;
        }
      );
      if (!started)
        throw new Error("Another Options tab is already installing the decision model. Wait for it to finish, then reload this page.");
    } else {
      await runInstall();
    }
    // The offscreen host can briefly still report "downloading" after the
    // in-page create() resolves, so re-probe for a few seconds before failing.
    for (let attempt = 0; attempt < 6; attempt++) {
      await loadDecisionModels(ON_DEVICE_PROVIDER_ID, ON_DEVICE_MODEL_ID);
      if (!decisionsModelSelect.disabled || controller.signal.aborted) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (controller.signal.aborted) {
      const cancelled = new Error("Decision model download cancelled.");
      /** @type {any} */ (cancelled).code = "aborted";
      throw cancelled;
    }
    if (decisionsModelSelect.disabled) throw new Error("Decision model installed, but the on-device host is not ready. Reload the extension and reopen Options.");
    await persistDecisionDefault();
  } catch (cause) {
    decisionsStatus.textContent = cause?.code === "aborted" ? "Decision model download cancelled."
      : cause instanceof Error ? cause.message : "Could not install decision model.";
    decisionsStatus.className = "status err";
  } finally {
    decisionInstallController = null;
    decisionOnDeviceCancel.hidden = true;
    decisionsProviderSelect.disabled = false;
    await loadDecisionModels(decisionsProviderSelect.value, decisionsModelSelect.value);
  }
});
decisionOnDeviceCancel.addEventListener("click", () => decisionInstallController?.abort());

decisionsProviderSelect.addEventListener("change", async () => {
  const providerId = decisionsProviderSelect.value;
  const provider = decisionsProviders.find((entry) => entry.id === providerId);
  try {
    await loadDecisionModels(providerId, provider?.defaultModel);
    if (providerId === decisionsProviderSelect.value)
      await persistDecisionDefault();
  } catch (err) {
    decisionsStatus.textContent =
      err instanceof Error ? err.message : "Could not save decisions default.";
    decisionsStatus.className = "status err";
  }
});
decisionsModelSelect.addEventListener("change", () => {
  void persistDecisionDefault().catch((err) => {
    decisionsStatus.textContent =
      err instanceof Error ? err.message : "Could not save decisions default.";
    decisionsStatus.className = "status err";
  });
});
saveButton.addEventListener("click", async () => {
  saveButton.disabled = true;
  setStatus("Saving…");
  try {
    const providerId = providerSelect.value;
    if (!providers.some((p) => p.id === providerId)) {
      setStatus("Choose a registered provider before saving.", "err");
      return;
    }
    if (providersWithRevokedHostAccess.has(providerId)) {
      let granted = false;
      if (canRequestProviderHostAccess(providerId)) {
        granted = await requestProviderHostAccess(providerId);
        await reconcileHostPermissionsAfterChange(providerId);
      }
      if (!granted || providersWithRevokedHostAccess.has(providerId)) {
        setStatus(
          providerAccessError(providerId) || "Provider host access was not granted.",
          "err",
        );
        return;
      }
      if (providerId === "ollama" && ollamaStatus.available && !readDefaultModelValue(providerId)) {
        setStatus("Host access granted. Choose a default model and click Save.", "ok");
        return;
      }
    }
    let model = readDefaultModelValue(providerId);
    if (providerId === "ollama" && !ollamaStatus.available) {
      setStatus(
        "Ollama is unavailable. Choose another provider or refresh these settings after starting Ollama.",
        "err",
      );
      return;
    }
    if (providerId === ON_DEVICE_PROVIDER_ID && !isOnDeviceReady()) {
      setStatus(
        "Install the on-device model before saving it as the default provider.",
        "err",
      );
      return;
    }
    if (providerId === "gemini") {
      // Discovery is authenticated. Persist the key independently of a model
      // so first-time setup cannot deadlock, and preserve all existing routes
      // if the key/catalog fails. The key stays in extension-local storage.
      syncApiKeyDraftFromInput();
      await saveSettings({ apiKeys: { gemini: apiKeyDrafts.gemini || "" } });
      clearCachedModels("gemini");
      await refreshDefaultModels("gemini", model || preferredDefaultModel("gemini"));
      // The shared model control is rebound on provider change. Do not re-read
      // it unless this tab is still showing Gemini — otherwise another
      // provider's selection can pass Gemini's id checks and be persisted.
      if (
        providerSelect.value !== "gemini" ||
        modelBoundProviderId !== "gemini"
      ) {
        setStatus(
          "Gemini key saved. Switch back to Google Gemini to choose a model and save the default route.",
          "err",
        );
        return;
      }
      model = readDefaultModelValue("gemini");
      if (!isModelValid(model, defaultModels, { allowUnknown: false })) {
        setStatus("Gemini key saved. Load the catalog and choose an available model to save the default route.", "err");
        return;
      }
    }
    if (
      !isModelValid(model, defaultModels, {
        allowUnknown: allowUnknownFor(providerId),
      })
    ) {
      setStatus("Choose a valid default model before saving.", "err");
      return;
    }
    if (!isPlausibleModelForProvider(providerId, model)) {
      setStatus(
        providerId === "openrouter"
          ? "OpenRouter models must look like org/model (include a /)."
          : providerId === "openai"
            ? "OpenAI model ids should not include a /."
            : providerId === "ppq"
              ? "PayPerQ :online models always enable search. Remove :online and let apps request web_search."
              : "Choose a valid default model before saving.",
        "err",
      );
      return;
    }

    await persistDefaultSettings(providerId, model);
    setStatus("Saved.", "ok");
  } catch (err) {
    setStatus(err instanceof Error ? err.message : "Failed to save", "err");
  } finally {
    saveButton.disabled = false;
  }
});

grantProviderHostAccessButton?.addEventListener("click", async () => {
  const providerId = providerSelect.value;
  if (!canRequestProviderHostAccess(providerId)) return;
  grantProviderHostAccessButton.disabled = true;
  setStatus("Requesting host access…");
  try {
    const granted = await requestProviderHostAccess(providerId);
    await reconcileHostPermissionsAfterChange(providerId);
    if (granted && !providersWithRevokedHostAccess.has(providerId)) {
      setStatus("Host access granted.", "ok");
    } else {
      setStatus(
        providerAccessError(providerId) ||
          `Host access was not granted. Allow it in ${revokedHostAccessRestoreHint()}.`,
        "err",
      );
    }
  } catch (err) {
    setStatus(
      err instanceof Error ? err.message : "Could not request host access.",
      "err",
    );
  } finally {
    grantProviderHostAccessButton.disabled = false;
  }
});

if (typeof chrome !== "undefined") {
  const onPermissionsChanged = () => {
    void reconcileHostPermissionsAfterChange(providerSelect.value).catch(() => {});
  };
  chrome.permissions?.onAdded?.addListener(onPermissionsChanged);
  chrome.permissions?.onRemoved?.addListener(onPermissionsChanged);
}

const exportBackupForm = document.getElementById("exportBackupForm");
const exportIncludeApiKeys = document.getElementById("exportIncludeApiKeys");
const exportIncludeSiteAccess = document.getElementById("exportIncludeSiteAccess");
const exportPassphrase = document.getElementById("exportPassphrase");
const exportPassphraseConfirm = document.getElementById("exportPassphraseConfirm");
const toggleExportPassphrase = document.getElementById("toggleExportPassphrase");
const toggleExportPassphraseConfirm = document.getElementById("toggleExportPassphraseConfirm");
const exportBackupButton = document.getElementById("exportBackupButton");
const exportBackupStatus = document.getElementById("exportBackupStatus");

const importUnlockForm = document.getElementById("importUnlockForm");
const importBackupFile = document.getElementById("importBackupFile");
const importPassphrase = document.getElementById("importPassphrase");
const toggleImportPassphrase = document.getElementById("toggleImportPassphrase");
const importUnlockButton = document.getElementById("importUnlockButton");
const importApplyForm = document.getElementById("importApplyForm");
const importPreviewHeading = document.getElementById("importPreviewHeading");
const importPreviewMeta = document.getElementById("importPreviewMeta");
const importPreviewSummary = document.getElementById("importPreviewSummary");
const importIncludeApiKeysRow = document.getElementById("importIncludeApiKeysRow");
const importIncludeApiKeys = document.getElementById("importIncludeApiKeys");
const importIncludeCompatRow = document.getElementById("importIncludeCompatRow");
const importIncludeCompat = document.getElementById("importIncludeCompat");
const importIncludeDefaultsRow = document.getElementById("importIncludeDefaultsRow");
const importIncludeDefaults = document.getElementById("importIncludeDefaults");
const importIncludeSiteAccessRow = document.getElementById("importIncludeSiteAccessRow");
const importIncludeSiteAccess = document.getElementById("importIncludeSiteAccess");
const importModeMerge = document.getElementById("importModeMerge");
const importPermissionNotice = document.getElementById("importPermissionNotice");
const importCancelButton = document.getElementById("importCancelButton");
const importApplyButton = document.getElementById("importApplyButton");
const importBackupStatus = document.getElementById("importBackupStatus");

/** @type {{ payload: any, inspection: ReturnType<typeof inspectSettingsBackup> } | null} */
let pendingBackupImport = null;

function setBackupStatus(el, message, kind = "") {
  if (!el) return;
  el.textContent = message;
  el.className = `status status-end${kind ? ` ${kind}` : ""}`;
}

function resetPasswordVisibility(input, button) {
  if (!input || !button) return;
  input.type = "password";
  button.textContent = "Show";
  button.setAttribute("aria-pressed", "false");
}

function bindPasswordToggle(input, button) {
  button?.addEventListener("click", () => {
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    button.textContent = showing ? "Show" : "Hide";
    button.setAttribute("aria-pressed", showing ? "false" : "true");
  });
}

bindPasswordToggle(exportPassphrase, toggleExportPassphrase);
bindPasswordToggle(exportPassphraseConfirm, toggleExportPassphraseConfirm);
bindPasswordToggle(importPassphrase, toggleImportPassphrase);

for (const input of [
  exportPassphrase,
  exportPassphraseConfirm,
  importBackupFile,
  importPassphrase,
]) {
  input?.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
  });
  input?.addEventListener("change", () => {
    input.removeAttribute("aria-invalid");
  });
}

function updateImportPermissionNotice() {
  if (!importPermissionNotice || !pendingBackupImport) {
    if (importPermissionNotice) {
      importPermissionNotice.hidden = true;
      importPermissionNotice.textContent = "";
    }
    return;
  }
  const { missingPermissionPatterns, unsupportedCompat } = pendingBackupImport.inspection;
  const parts = [];
  if (importIncludeCompat?.checked && missingPermissionPatterns.length > 0) {
    const noun = missingPermissionPatterns.length === 1 ? "origin" : "origins";
    parts.push(
      `Your browser will ask for host permission for ${missingPermissionPatterns.length} custom server ${noun} when you import.`,
    );
  }
  if (importIncludeCompat?.checked && unsupportedCompat.length > 0) {
    const names = unsupportedCompat.map((item) => item.endpoint.name).join(", ");
    parts.push(
      `Not supported in this browser and will be skipped: ${names}.`,
    );
  }
  importPermissionNotice.textContent = parts.join(" ");
  importPermissionNotice.hidden = parts.length === 0;
}

function resetPendingBackupImport({ clearFile = false } = {}) {
  pendingBackupImport = null;
  if (importApplyForm) importApplyForm.hidden = true;
  if (importPreviewMeta) importPreviewMeta.textContent = "";
  if (importPreviewSummary) importPreviewSummary.replaceChildren();
  if (importPermissionNotice) {
    importPermissionNotice.hidden = true;
    importPermissionNotice.textContent = "";
  }
  if (importPassphrase) importPassphrase.value = "";
  resetPasswordVisibility(importPassphrase, toggleImportPassphrase);
  if (clearFile && importBackupFile) importBackupFile.value = "";
}

function formatBackupExportDate(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString();
}

function renderBackupPreview(inspection) {
  const exportedLabel = formatBackupExportDate(inspection.exportedAt);
  importPreviewMeta.textContent = exportedLabel
    ? `Backup format v${inspection.version} · Exported ${exportedLabel}.`
    : `Backup format v${inspection.version}.`;

  importPreviewSummary.replaceChildren();
  const addItem = (text) => {
    const li = document.createElement("li");
    li.textContent = text;
    importPreviewSummary.append(li);
  };

  if (inspection.includes.apiKeys) {
    const count = inspection.apiKeyLabels.length;
    addItem(
      count > 0
        ? `Provider API keys: ${count} (${inspection.apiKeyLabels.join(", ")})`
        : "Provider API keys: none saved",
    );
  } else {
    addItem("Provider API keys: not included (config-only backup)");
  }

  const totalCompat =
    inspection.supportedCompat.length + inspection.unsupportedCompat.length;
  addItem(
    totalCompat > 0
      ? `Custom servers: ${inspection.supportedCompat.length} supported${inspection.unsupportedCompat.length > 0 ? `, ${inspection.unsupportedCompat.length} unavailable in this browser` : ""}`
      : "Custom servers: none",
  );

  addItem(
    `Defaults: ${inspection.defaultProviderLabel}, chat reasoning (${inspection.chatReasoningEffort})${inspection.hasOperationDefaults ? ", speech/decisions defaults" : ""}`,
  );

  if (inspection.includes.siteAccess) {
    const { allowed, operationGrants, blocked, reasoning } = inspection.siteCounts;
    addItem(
      `Site access: ${allowed} allowed, ${operationGrants} operation grants, ${blocked} blocked, ${reasoning} reasoning overrides`,
    );
  } else {
    addItem("Site access: not included");
  }

  if (inspection.unavailableBuiltInLabels.length > 0) {
    addItem(
      `Unavailable in this browser (will be skipped): ${inspection.unavailableBuiltInLabels.join(", ")}`,
    );
  }

  importIncludeApiKeysRow.hidden = !inspection.includes.apiKeys;
  importIncludeApiKeys.checked = inspection.includes.apiKeys;
  importIncludeCompatRow.hidden = totalCompat === 0;
  importIncludeCompat.checked = inspection.supportedCompat.length > 0;
  importIncludeDefaultsRow.hidden = false;
  importIncludeDefaults.checked = true;
  importIncludeSiteAccessRow.hidden = !inspection.includes.siteAccess;
  importIncludeSiteAccess.checked = inspection.includes.siteAccess;
  if (importModeMerge) importModeMerge.checked = true;

  updateImportPermissionNotice();
}

importIncludeCompat?.addEventListener("change", updateImportPermissionNotice);

importBackupFile?.addEventListener("change", () => {
  if (pendingBackupImport) {
    resetPendingBackupImport({ clearFile: false });
    setBackupStatus(importBackupStatus, "");
  }
});

importCancelButton?.addEventListener("click", () => {
  resetPendingBackupImport({ clearFile: true });
  setBackupStatus(importBackupStatus, "");
  importBackupFile?.focus();
});

exportBackupForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  exportPassphrase.removeAttribute("aria-invalid");
  exportPassphraseConfirm.removeAttribute("aria-invalid");

  const passphrase = exportPassphrase.value;
  const confirmPassphrase = exportPassphraseConfirm.value;
  if (
    passphrase.length < MIN_PASSPHRASE_LENGTH ||
    passphrase.trim().length === 0
  ) {
    exportPassphrase.setAttribute("aria-invalid", "true");
    setBackupStatus(
      exportBackupStatus,
      `Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`,
      "err",
    );
    exportPassphrase.focus();
    return;
  }
  if (passphrase !== confirmPassphrase) {
    exportPassphraseConfirm.setAttribute("aria-invalid", "true");
    setBackupStatus(exportBackupStatus, "Passphrases do not match.", "err");
    exportPassphraseConfirm.focus();
    return;
  }

  exportBackupButton.disabled = true;
  setBackupStatus(exportBackupStatus, "Encrypting backup…");
  try {
    const includeApiKeys = Boolean(exportIncludeApiKeys.checked);
    const includeSiteAccess = Boolean(exportIncludeSiteAccess.checked);
    const settings = await getSettings();
    const payload = buildSettingsBackupPayload(settings, {
      includeApiKeys,
      includeSiteAccess,
    });
    const envelope = await encryptSettingsBackup(payload, passphrase);
    const json = serializeSettingsBackup(envelope);
    const filename = backupFilename({ includeApiKeys });
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);

    exportPassphrase.value = "";
    exportPassphraseConfirm.value = "";
    resetPasswordVisibility(exportPassphrase, toggleExportPassphrase);
    resetPasswordVisibility(exportPassphraseConfirm, toggleExportPassphraseConfirm);

    const included = [
      includeApiKeys ? "API keys" : "no API keys (config-only)",
      ...(includeSiteAccess ? ["site grants and blocks"] : []),
    ];
    setBackupStatus(
      exportBackupStatus,
      `Exported encrypted backup (${filename}) with ${included.join(" and ")}.`,
      "ok",
    );
  } catch (err) {
    setBackupStatus(
      exportBackupStatus,
      err instanceof Error ? err.message : "Could not export settings.",
      "err",
    );
  } finally {
    exportBackupButton.disabled = false;
  }
});

importUnlockForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  importBackupFile.removeAttribute("aria-invalid");
  importPassphrase.removeAttribute("aria-invalid");

  const file = importBackupFile.files?.[0];
  if (!file) {
    importBackupFile.setAttribute("aria-invalid", "true");
    setBackupStatus(
      importBackupStatus,
      "Choose an encrypted backup JSON file.",
      "err",
    );
    importBackupFile.focus();
    return;
  }
  const passphrase = importPassphrase.value;
  if (!passphrase) {
    importPassphrase.setAttribute("aria-invalid", "true");
    setBackupStatus(
      importBackupStatus,
      "Enter the backup passphrase.",
      "err",
    );
    importPassphrase.focus();
    return;
  }
  if (file.size > MAX_BACKUP_BYTES) {
    resetPendingBackupImport({ clearFile: false });
    importBackupFile.setAttribute("aria-invalid", "true");
    setBackupStatus(
      importBackupStatus,
      "Backup file is too large (maximum 2 MB).",
      "err",
    );
    importBackupFile.focus();
    return;
  }

  importUnlockButton.disabled = true;
  setBackupStatus(importBackupStatus, "Decrypting backup…");
  try {
    const text = await file.text();
    const payload = await decryptSettingsBackup(text, passphrase);
    const existingHostPermissions = new Set();
    for (const endpoint of payload.settings.compatEndpoints) {
      const pattern = originPatternFromBaseUrl(endpoint.baseUrl);
      if (!pattern) continue;
      if (await hasHostPermissionForBaseUrl(endpoint.baseUrl)) {
        existingHostPermissions.add(pattern);
      }
    }
    const inspection = inspectSettingsBackup(payload, {
      existingHostPermissions,
    });
    pendingBackupImport = { payload, inspection };
    importPassphrase.value = "";
    resetPasswordVisibility(importPassphrase, toggleImportPassphrase);
    renderBackupPreview(inspection);
    importApplyForm.hidden = false;
    setBackupStatus(importBackupStatus, "");
    importPreviewHeading?.focus();
  } catch (err) {
    resetPendingBackupImport({ clearFile: false });
    const code = /** @type {{ code?: string }} */ (err)?.code;
    if (code === "wrong_passphrase" || code === "invalid_passphrase") {
      importPassphrase.setAttribute("aria-invalid", "true");
      importPassphrase.focus();
    } else {
      importBackupFile.setAttribute("aria-invalid", "true");
      importBackupFile.focus();
    }
    setBackupStatus(
      importBackupStatus,
      err instanceof Error ? err.message : "Could not unlock backup.",
      "err",
    );
  } finally {
    importUnlockButton.disabled = false;
  }
});

importApplyForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pendingBackupImport) return;

  const { payload, inspection } = pendingBackupImport;
  const includeApiKeys =
    !importIncludeApiKeysRow.hidden && Boolean(importIncludeApiKeys.checked);
  const includeCompat =
    !importIncludeCompatRow.hidden && Boolean(importIncludeCompat.checked);
  const includeDefaults = Boolean(importIncludeDefaults.checked);
  const includeSiteAccess =
    !importIncludeSiteAccessRow.hidden && Boolean(importIncludeSiteAccess.checked);

  if (
    !includeApiKeys &&
    !includeCompat &&
    !includeDefaults &&
    !includeSiteAccess
  ) {
    setBackupStatus(
      importBackupStatus,
      "Select at least one section to import.",
      "err",
    );
    return;
  }

  const modeInput = importApplyForm.querySelector(
    'input[name="importMode"]:checked',
  );
  const mode = modeInput?.value === "replace" ? "replace" : "merge";

  importApplyButton.disabled = true;
  importCancelButton.disabled = true;
  setBackupStatus(importBackupStatus, "Importing settings…");
  try {
    // Request missing custom server host permissions immediately inside the
    // user gesture before any unrelated await.
    if (
      includeCompat &&
      inspection.missingPermissionPatterns.length > 0 &&
      typeof chrome !== "undefined" &&
      typeof chrome.permissions?.request === "function"
    ) {
      try {
        await chrome.permissions.request({
          origins: inspection.missingPermissionPatterns,
        });
      } catch {
        // Re-check per endpoint below so denied origins are skipped cleanly.
      }
    }

    /** @type {Set<string> | undefined} */
    let permittedCompatIds;
    if (includeCompat) {
      permittedCompatIds = new Set();
      for (const item of inspection.supportedCompat) {
        const granted = await hasHostPermissionForBaseUrl(item.endpoint.baseUrl);
        if (granted) {
          permittedCompatIds.add(item.endpoint.id);
          try {
            await ensureLoopbackOriginBypassForBaseUrl(item.endpoint.baseUrl);
          } catch (err) {
            console.warn("Failed to install loopback Origin bypass", err);
          }
        }
      }
    }

    const { imported, skipped } = await importSettingsBackup(payload, {
      mode,
      includeApiKeys,
      includeCompat,
      includeDefaults,
      includeSiteAccess,
      permittedCompatIds,
    });

    resetPendingBackupImport({ clearFile: true });
    modelCache.clear();
    resetCompatForm();
    await load();

    const importedParts = [];
    if (includeCompat) importedParts.push(`${imported.compatEndpoints} custom server${imported.compatEndpoints === 1 ? "" : "s"}`);
    if (includeApiKeys) importedParts.push(`${imported.apiKeys} API key${imported.apiKeys === 1 ? "" : "s"}`);
    if (includeDefaults) importedParts.push("defaults");
    if (includeSiteAccess) {
      importedParts.push(
        `${imported.allowedOrigins} allowed site${imported.allowedOrigins === 1 ? "" : "s"}`,
      );
      if (imported.operationGrants > 0) {
        importedParts.push(
          `${imported.operationGrants} operation grant${imported.operationGrants === 1 ? "" : "s"}`,
        );
      }
      if (imported.blockedOrigins > 0) {
        importedParts.push(
          `${imported.blockedOrigins} blocked origin${imported.blockedOrigins === 1 ? "" : "s"}`,
        );
      }
    }

    const skippedParts = [];
    const deniedCompat = skipped.compatEndpoints.filter(
      (item) => item.reason === "permission_denied",
    );
    const unsupportedCompat = skipped.compatEndpoints.filter(
      (item) => item.reason === "unsupported_browser",
    );
    if (deniedCompat.length > 0) {
      skippedParts.push(
        `skipped ${deniedCompat.length} custom server${deniedCompat.length === 1 ? "" : "s"} without host permission`,
      );
    }
    if (unsupportedCompat.length > 0) {
      skippedParts.push(
        `skipped ${unsupportedCompat.length} unsupported custom server${unsupportedCompat.length === 1 ? "" : "s"}`,
      );
    }
    if (skipped.defaultProviderId) {
      skippedParts.push(
        `kept existing default provider (${skipped.defaultProviderId} unavailable)`,
      );
    }
    if (skipped.allowedOrigins > 0 || skipped.operationGrants > 0) {
      skippedParts.push(
        `skipped ${skipped.allowedOrigins + skipped.operationGrants} unavailable site grant${skipped.allowedOrigins + skipped.operationGrants === 1 ? "" : "s"}`,
      );
    }

    const summary = `Imported ${importedParts.join(", ")}.${skippedParts.length > 0 ? ` Note: ${skippedParts.join("; ")}.` : ""}`;
    setBackupStatus(importBackupStatus, summary, "ok");
  } catch (err) {
    setBackupStatus(
      importBackupStatus,
      err instanceof Error ? err.message : "Could not import settings.",
      "err",
    );
  } finally {
    importApplyButton.disabled = false;
    importCancelButton.disabled = false;
  }
});

void load().catch((error) => {
  setStatus(error instanceof Error ? error.message : "Failed to load settings.", "err");
});
