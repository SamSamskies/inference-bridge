import { createModelCapabilityCheck } from "./model-capability-check.js";
import { formatBytes } from "../src/format-bytes.js";
import { UNKNOWN_MODEL_CAPABILITIES } from "../src/providers/model-capabilities.js";
import {
  allowsUnknownChatModel,
  isModelValid,
  populateModelInput,
  populateModelSelect,
  OPERATION_MODEL_SELECT_MAX,
  usesModelAutosuggest,
} from "./model-input.js";
import {
  approvalProviderSetupHint,
  isApprovalProviderReady,
} from "../src/provider-ready.js";
import {
  blocksAllowForImages,
  imageCapabilityNotes,
  imageCapabilityWarnings,
  messagesHaveImageParts,
  requestWantsImageOutput,
} from "../src/image-parts.js";
import {
  blocksAllowForRequestTools,
  capabilityWarnings,
  hostedToolDescription,
  hostedToolLabel,
  summarizeToolsForPreview,
} from "../src/tool-approval.js";
import {
  ON_DEVICE_MODEL_ID,
  ON_DEVICE_PROVIDER_ID,
} from "../src/prompt-api-core.js";
import { geminiModelNote, geminiRequestWarning } from "../src/providers/gemini-capabilities.js";
import { normalizeChatReasoningEffort, normalizeSiteChatReasoningEffort } from "../src/chat-options.js";
import { isPlausibleModelForProvider } from "../src/storage-local.js";
import { assertDecisionMediaSupported } from "../src/decision-media.js";
import { decisionQuestionLimitMessage } from "../src/providers/decision-limits.js";
import { createThinkingGuidance } from "./ollama-thinking-guidance.js";
import {
  fetchPendingApprovalRequest,
  resolveApprovalRequestId,
} from "../src/approval-session.js";
import {
  isFirefoxAndroid,
  isFirefoxBuild,
  isSafariBuild,
  supportsApprovalPopupWindow,
} from "../src/runtime-browser.js";

// Persist across reloads that drop ?requestId= so tab approvals stay usable.
const requestId = resolveApprovalRequestId(location.search);
const safari = isSafariBuild();
const firefox = isFirefoxBuild();
const approvalTabFallback = !supportsApprovalPopupWindow();
/** Set once the decision finished or a terminal error is shown, so keep-alive
 * disconnect from a worker tab close does not flash a false “expired” error. */
let approvalSettled = false;
/** True after a non-retryable failure; blocks re-enabling Allow/Deny. */
let terminalError = false;

async function closeApproval() {
  if (safari || approvalTabFallback) {
    const tab = await chrome.tabs?.getCurrent?.();
    if (tab?.id != null) {
      await chrome.tabs.remove(tab.id);
      return;
    }
  }
  window.close();
}

// Keep the MV3 service worker alive while this popup is open. Opening a port
// alone no longer resets Chrome's idle timer — periodic messages do.
const APPROVAL_KEEPALIVE_MS = 20_000;
try {
  const keepAlivePort = chrome.runtime.connect({ name: "ipa-approval" });
  keepAlivePort.onDisconnect.addListener(() => {
    if (approvalSettled) return;
    // Firefox event pages can unload while an approval is open. Their
    // in-memory request is then gone; close this orphaned popup. The page
    // relay rebinds and settles its iterator as aborted/unavailable.
    void closeApproval().catch(() => {
      showError("This permission request expired. Close the tab and retry from the website.");
    });
  });
  const ping = () => {
    try {
      keepAlivePort.postMessage({ type: "ping" });
    } catch {
      // Port gone — worker likely died; load()/decide() will surface errors.
    }
  };
  ping();
  setInterval(ping, APPROVAL_KEEPALIVE_MS);
} catch {
  // If connect fails, load()/decide() will surface errors via sendMessage.
}

const originEl = document.getElementById("origin");
const requestDescription = document.getElementById("requestDescription");
const providerSelect = document.getElementById("provider");
const providerHint = document.getElementById("providerHint");
const providerHintMessage = document.getElementById("providerHintMessage");
const providerApiKeyLink = document.getElementById("providerApiKeyLink");
const modelField = document.getElementById("modelField");
const modelSelect = document.getElementById("modelSelect");
const modelInputRow = document.getElementById("modelInputRow");
const modelInput = document.getElementById("modelInput");
const clearModelButton = document.getElementById("clearModel");
const modelList = document.getElementById("modelList");
const modelHint = document.getElementById("modelHint");
const voiceField = document.getElementById("voiceField");
const voiceSelect = document.getElementById("voice");
const voiceHint = document.getElementById("voiceHint");
const advancedOptions = document.getElementById("advancedOptions");
const advancedOptionsSummary = document.getElementById("advancedOptionsSummary");
const chatReasoningEffortSelect = document.getElementById("chatReasoningEffort");
const ollamaThinkingHint = document.getElementById("ollamaThinkingHint");
const renderThinkingGuidance = createThinkingGuidance(
  ollamaThinkingHint, (message) => chrome.runtime.sendMessage(message)
);

function refreshThinkingGuidance() {
  return renderThinkingGuidance({
    method: requestMethod, providerId: providerSelect.value,
    model: readModelValue(providerSelect.value), ready: modelsReady,
  });
}
const capabilityWarningEl = document.getElementById("capabilityWarning");
const toolsPanel = document.getElementById("toolsPanel");
const toolsList = document.getElementById("toolsList");
const imagesPanel = document.getElementById("imagesPanel");
const imagesList = document.getElementById("imagesList");
const decisionMediaSummary = document.getElementById("decisionMediaSummary");
const decisionAttachmentsList = document.getElementById("decisionAttachmentsList");
const previewEl = document.getElementById("preview");
const errorEl = document.getElementById("error");
const rememberInput = document.getElementById("remember");
const rememberHint = document.getElementById("rememberHint");
const allowBtn = document.getElementById("allow");
const denyBtn = document.getElementById("deny");

/** @type {Array<{
 *   id: string,
 *   label: string,
 *   defaultModel: string,
 *   requiresApiKey?: boolean,
 *   optionalApiKey?: boolean,
 *   hasApiKey?: boolean,
 *   supportsFunctionTools?: boolean,
 *   hostedTools?: string[],
 * }>} */
let providers = [];
/** @type {"chat" | "decide" | "transcribe" | "synthesize"} */
let requestMethod = "chat";
let requestMediaType = "";
/** Number of typed questions in a pending decide request. */
let requestQuestionCount = 0;
let requestAttachmentSummaries = [];
let voicesReady = true;
let requestPreferredProviderId = "";
let requestPreferredVoice = "";
let voicesLoadId = 0;

/** Whether the current provider has a usable model selection. */
let modelsReady = false;

/** Models currently backing the model control (for validation). */
/** @type {Array<{ id: string, label?: string, inputModalities?: string[], outputModalities?: string[] }>} */
let currentModels = [];

/** Bumped on each model load so a slower earlier fetch cannot repaint. */
let modelsLoadId = 0;

/** Tools from the pending approval request. */
/** @type {import("../src/providers/types.js").Tool[] | undefined} */
let requestTools;
/** @type {import("../src/providers/types.js").ToolChoice | undefined} */
let requestToolChoice;
let requestImageInput = false;
let requestImageOutput = false;
let selectedModelCapabilities = { ...UNKNOWN_MODEL_CAPABILITIES };

// Keep Allow disabled until loadModelsForProvider finishes (HTML also starts disabled).
allowBtn.disabled = true;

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

/**
 * @type {{
 *   available: boolean,
 *   availability: string,
 *   message: string,
 * }}
 */
let onDeviceStatus = {
  available: false,
  availability: "missing",
  message: "",
};

function showError(message) {
  errorEl.hidden = false;
  errorEl.textContent = message;
  allowBtn.disabled = true;
  denyBtn.disabled = true;
  rememberInput.disabled = true;
}

/**
 * Persist/save failed but the pending request is still live — keep controls
 * usable so the user can retry without restarting from the site.
 * @param {string} message
 */
function showRetryableError(message) {
  terminalError = false;
  errorEl.hidden = false;
  errorEl.textContent = message;
  rememberInput.disabled = false;
  denyBtn.disabled = false;
  chatReasoningEffortSelect.disabled = false;
  updateAllowEnabled();
}

/**
 * Terminal failure: show copy, then close a tab-based approval (iOS Safari or
 * Firefox for Android) so it does not linger after the pending request is gone
 * or unusable. Desktop popups stay open so the user can read the message and
 * dismiss the window.
 * @param {string} message
 */
async function showTerminalError(message) {
  terminalError = true;
  showError(message);
  if (!safari && !approvalTabFallback) return;
  approvalSettled = true;
  await new Promise((resolve) => setTimeout(resolve, 2000));
  await closeApproval().catch(() => {});
}

function setModelHint(message) {
  message = decisionLimitWarning() || decisionMediaWarning() || message;
  if (!message) {
    modelHint.hidden = true;
    modelHint.textContent = "";
    return;
  }
  modelHint.hidden = false;
  modelHint.textContent = message;
}

function updateProviderHint(providerId = providerSelect.value) {
  const provider = providers.find((p) => p.id === providerId);
  const hint = provider
    ? approvalProviderSetupHint(provider, {
        ollamaAvailable: ollamaStatus.available,
        ollamaMessage: ollamaStatus.message,
        onDeviceAvailable: onDeviceStatus.available,
        onDeviceMessage: onDeviceStatus.message,
      })
    : null;
  providerHint.hidden = !hint;
  providerHintMessage.textContent = hint?.message ?? "";
  providerApiKeyLink.hidden = !hint?.needsApiKey;
}

function updateCapabilityWarning(providerId = providerSelect.value) {
  const provider = providers.find((p) => p.id === providerId);
  const request = {
    imageInput: requestImageInput,
    imageOutput: requestImageOutput,
  };
  const warnings = [
    ...capabilityWarnings(provider, requestTools, requestToolChoice),
    ...imageCapabilityWarnings(provider, request, selectedModelCapabilities),
    ...(geminiApprovalWarning() ? [geminiApprovalWarning()] : []),
    ...(decisionMediaWarning() ? [decisionMediaWarning()] : []),
  ];
  const notes = imageCapabilityNotes(request, selectedModelCapabilities);
  if (warnings.length === 0 && notes.length === 0) {
    capabilityWarningEl.hidden = true;
    capabilityWarningEl.textContent = "";
    capabilityWarningEl.classList.remove("is-note");
    return;
  }
  capabilityWarningEl.hidden = false;
  capabilityWarningEl.classList.toggle("is-note", warnings.length === 0);
  capabilityWarningEl.textContent = [...warnings, ...notes].join(" ");
}

function geminiApprovalWarning() {
  if (providerSelect.value !== "gemini" || requestMethod !== "chat") return "";
  return geminiRequestWarning(readModelValue("gemini"), {
    tools: requestTools,
    toolChoice: requestToolChoice,
    imageOutput: requestImageOutput,
  });
}

function renderImages() {
  imagesList.replaceChildren();
  decisionAttachmentsList.replaceChildren();
  decisionMediaSummary.hidden = true;
  decisionAttachmentsList.hidden = true;
  imagesList.hidden = false;
  if (requestMethod === "decide" && requestAttachmentSummaries.length) {
    imagesPanel.hidden = false;
    decisionMediaSummary.hidden = false;
    decisionAttachmentsList.hidden = false;
    imagesList.hidden = true;
    const total = requestAttachmentSummaries.reduce((sum, image) => sum + image.byteLength, 0);
    decisionMediaSummary.textContent = `Native decision image input: ${requestAttachmentSummaries.length} attachments, ${formatBytes(total)} total. Every image will be sent to the selected provider and shared by all questions.`;
    for (const image of requestAttachmentSummaries) {
      const item = document.createElement("li");
      item.textContent = `Attachment ${image.index} · ${image.mediaType} · ${formatBytes(image.byteLength)}`;
      decisionAttachmentsList.append(item);
    }
    return;
  }
  if (!requestImageInput && !requestImageOutput) {
    imagesPanel.hidden = true;
    return;
  }
  imagesPanel.hidden = false;
  if (requestImageInput) {
    const li = document.createElement("li");
    const name = document.createElement("div");
    name.className = "tool-name";
    name.textContent = "Image input";
    const desc = document.createElement("p");
    desc.className = "tool-desc";
    desc.textContent =
      "This request includes photos or screenshots. If allowed, those bytes go to the selected provider.";
    li.append(name, desc);
    imagesList.append(li);
  }
  if (requestImageOutput) {
    const li = document.createElement("li");
    const name = document.createElement("div");
    name.className = "tool-name";
    name.textContent = "Image output";
    const desc = document.createElement("p");
    desc.className = "tool-desc";
    desc.textContent =
      "This request asks the model to generate images. If allowed, those pixels are returned to this page.";
    li.append(name, desc);
    imagesList.append(li);
  }
}

function imagesBlockAllow() {
  return blocksAllowForImages(selectedModelCapabilities, {
    imageInput: requestImageInput,
    imageOutput: requestImageOutput,
  });
}

const checkModelCapabilities = createModelCapabilityCheck(
  (message) => chrome.runtime.sendMessage(message),
  (capabilities) => {
    selectedModelCapabilities = capabilities;
    updateCapabilityWarning();
    updateAllowEnabled();
  }
);

function refreshVisionCapability() {
  return checkModelCapabilities({
    providerId: providerSelect.value,
    model: readModelValue(providerSelect.value),
    enabled: modelsReady && requestMethod === "chat" && (requestImageInput || requestImageOutput),
  });
}

/**
 * @param {import("../src/providers/types.js").Tool[] | undefined} tools
 * @param {string} [providerId]
 */
function renderTools(tools, providerId = providerSelect.value) {
  toolsList.replaceChildren();
  const summary = summarizeToolsForPreview(tools);
  if (summary.functions.length === 0 && summary.hosted.length === 0) {
    toolsPanel.hidden = true;
    return;
  }

  toolsPanel.hidden = false;
  const provider = providers.find((p) => p.id === providerId);
  for (const fn of summary.functions) {
    const li = document.createElement("li");
    const name = document.createElement("div");
    name.className = "tool-name";
    name.textContent = fn.name;
    li.append(name);
    if (fn.description) {
      const desc = document.createElement("p");
      desc.className = "tool-desc";
      desc.textContent = fn.description;
      li.append(desc);
    }
    toolsList.append(li);
  }
  for (const hosted of summary.hosted) {
    const li = document.createElement("li");
    const name = document.createElement("div");
    name.className = "tool-name";
    name.textContent = hostedToolLabel(hosted, provider);
    li.append(name);
    const hostedDesc = hostedToolDescription(hosted, provider);
    if (hostedDesc) {
      const desc = document.createElement("p");
      desc.className = "tool-desc";
      desc.textContent = hostedDesc;
      li.append(desc);
    }
    toolsList.append(li);
  }
}

/**
 * @param {string} providerId
 * @returns {boolean}
 */
function allowUnknownFor(providerId) {
  return requestMethod === "chat" && allowsUnknownChatModel(providerId);
}

/**
 * @param {string} providerId
 * @param {Array<{ id: string, label?: string }>} [models]
 * @returns {boolean}
 */
function usesApprovalModelAutosuggest(providerId, models) {
  // Speech/decisions catalogs are tens of models, not hundreds — keep a
  // <select> until they grow past OPERATION_MODEL_SELECT_MAX.
  if (
    requestMethod !== "chat" &&
    Array.isArray(models) &&
    models.length <= OPERATION_MODEL_SELECT_MAX
  ) {
    return false;
  }
  return usesModelAutosuggest(providerId, models);
}

/**
 * @param {string} providerId
 * @param {Array<{ id: string, label?: string }>} [models]
 */
function setModelControlMode(providerId, models) {
  const autosuggest = usesApprovalModelAutosuggest(providerId, models);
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
function readModelValue(providerId) {
  if (providerId === ON_DEVICE_PROVIDER_ID) return ON_DEVICE_MODEL_ID;
  if (usesApprovalModelAutosuggest(providerId, currentModels)) {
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
function populateModelControl(providerId, models, selected, opts = {}) {
  const allowUnknown = opts.allowUnknown !== false;
  const disabled = Boolean(opts.disabled);
  setModelControlMode(providerId, models);

  if (usesApprovalModelAutosuggest(providerId, models)) {
    populateModelInput(modelInput, modelList, models, selected, { allowUnknown });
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

function decisionMediaWarning() {
  if (requestMethod !== "decide" || !requestAttachmentSummaries.length) return "";
  const provider = providers.find((p) => p.id === providerSelect.value);
  try {
    assertDecisionMediaSupported({ label: provider?.label, decisions: provider || {} }, requestAttachmentSummaries,
      currentModels.find((model) => model.id === readModelValue(providerSelect.value)) || {});
    return "";
  } catch (error) { return error.message; }
}

function decisionLimitWarning() {
  if (requestMethod !== "decide") return "";
  const provider = providers.find((p) => p.id === providerSelect.value);
  return decisionQuestionLimitMessage(provider?.label || "Provider", provider?.maxQuestions, requestQuestionCount);
}

function updateAllowEnabled() {
  if (terminalError) {
    // Hard page error already disables controls.
    return;
  }
  updateCapabilityWarning();
  const providerId = providerSelect.value;
  const provider = providers.find((p) => p.id === providerId);
  const providerReady = provider
    ? isApprovalProviderReady(provider, {
        ollamaAvailable: ollamaStatus.available,
        onDeviceAvailable: onDeviceStatus.available,
      })
    : false;
  const modelValue = readModelValue(providerId);
  const valid =
    isModelValid(modelValue, currentModels, {
      allowUnknown: allowUnknownFor(providerId),
    }) &&
    // PPQ :online would always fail at preflight; don't let it become a grant.
    (providerId !== "ppq" || isPlausibleModelForProvider(providerId, modelValue));
  const toolsBlocked = blocksAllowForRequestTools(
    provider,
    requestTools,
    requestToolChoice
  );
  allowBtn.disabled =
    !providerReady ||
    Boolean(decisionLimitWarning()) ||
    Boolean(decisionMediaWarning()) ||
    !modelsReady ||
    !voicesReady ||
    (requestMethod === "synthesize" && !voiceSelect.value) ||
    !valid ||
    Boolean(geminiApprovalWarning()) ||
    toolsBlocked ||
    imagesBlockAllow();
}

/**
 * @param {unknown} models
 * @returns {Array<{ id: string, label?: string, inputModalities?: string[], outputModalities?: string[] }>}
 */
function normalizeModels(models) {
  if (!Array.isArray(models)) return [];
  /** @type {Array<{ id: string, label?: string, inputModalities?: string[], outputModalities?: string[] }>} */
  const out = [];
  for (const entry of models) {
    if (typeof entry === "string" && entry) {
      out.push({ id: entry });
      continue;
    }
    if (entry && typeof entry === "object" && typeof entry.id === "string" && entry.id) {
      out.push({
        id: entry.id,
        ...(typeof entry.label === "string" && entry.label
          ? { label: entry.label }
          : {}),
        ...(Array.isArray(entry.inputModalities)
          ? {
              inputModalities: entry.inputModalities.filter(
                (v) => typeof v === "string"
              ),
            }
          : {}),
        ...(Array.isArray(entry.outputModalities)
          ? {
              outputModalities: entry.outputModalities.filter(
                (v) => typeof v === "string"
              ),
            }
          : {}),
      });
    }
  }
  return out;
}

async function refreshOllamaStatus() {
  // Safari packaging omits localhost host grants and DNR; local Ollama cannot
  // be used. Avoid probing localhost and pointing users at http://localhost.
  if (safari) {
    ollamaStatus = {
      available: false,
      models: [],
      message:
        "Local Ollama is not available in Safari. Choose Ollama Cloud or another hosted provider.",
    };
    return ollamaStatus;
  }

  const response = await chrome.runtime.sendMessage({
    type: "list-models",
    providerId: "ollama",
    ...(requestMethod === "decide" ? { method: "decide" } : {}),
  });

  if (!response?.ok) {
    ollamaStatus = {
      available: false,
      models: [],
      message: isFirefoxAndroid()
        ? "Local Ollama is unavailable at http://localhost:11434. On Android, this requires a local server (for example via Termux or port forwarding); otherwise choose Ollama Cloud or another hosted provider."
        : "Ollama is unavailable at http://localhost:11434. Install and start Ollama (and pull a model) to use it.",
    };
    return ollamaStatus;
  }

  const models = normalizeModels(response.models);
  if (models.length === 0) {
    ollamaStatus = {
      available: false,
      models: [],
      message:
        requestMethod === "decide"
        ? "No installed decision models. Use Ollama 0.35+ and run ollama pull nimble; Clef requires 0.35.1+."
        : "Ollama is running but has no models installed. Run ollama pull gemma4, then try again.",
    };
    return ollamaStatus;
  }

  ollamaStatus = {
    available: true,
    models,
    message: "Using local Ollama at http://localhost:11434.",
  };
  return ollamaStatus;
}

async function refreshOnDeviceStatus() {
  // On-device is omitted from Safari/Firefox provider lists; skip Chrome-only
  // Decisions/Prompt API copy and the unused status probe.
  if (safari || firefox) {
    onDeviceStatus = {
      availability: "missing",
      available: false,
      message: "On-device AI is not available in this browser.",
    };
    return onDeviceStatus;
  }

  try {
    const response = await chrome.runtime.sendMessage({
      type: "on-device-status",
      method: requestMethod,
    });
    const availability =
      typeof response?.availability === "string"
        ? response.availability
        : "missing";
    onDeviceStatus = {
      availability,
      available: availability === "available",
      message:
        availability === "available"
          ? ""
          : availability === "missing" || availability === "unavailable"
            ? requestMethod === "decide"
              ? "Chrome Decisions API (DecisionModel) is not available. Enable it in Chrome and relaunch."
              : "On-device AI is not available in this browser."
            : requestMethod === "decide"
              ? "Install the on-device decision model in Options → Decisions before allowing this site."
              : "Install the on-device model in Options before allowing this site.",
    };
  } catch {
    onDeviceStatus = {
      availability: "missing",
      available: false,
      message: "On-device AI is not available in this browser.",
    };
  }
  return onDeviceStatus;
}

/**
 * @returns {boolean}
 */
function isOnDeviceOffered() {
  return (
    onDeviceStatus.availability !== "missing" &&
    onDeviceStatus.availability !== "unavailable"
  );
}

/**
 * Prefer the requested provider when it exists (even if not ready for Allow),
 * so the setup hint can explain a missing key / Ollama downtime. Unknown ids
 * fall back to a ready provider when possible.
 * @param {string} selectedId
 * @returns {string}
 */
function resolveSelectableProviderId(selectedId) {
  if (providers.some((p) => p.id === selectedId)) {
    return selectedId;
  }
  const status = {
    ollamaAvailable: ollamaStatus.available,
    onDeviceAvailable: onDeviceStatus.available,
  };
  return (
    providers.find(
      (p) => p.id === "openai" && isApprovalProviderReady(p, status)
    )?.id ||
    providers.find((p) => isApprovalProviderReady(p, status))?.id ||
    providers[0]?.id ||
    ""
  );
}

/**
 * @param {string} selectedId
 * @returns {string}
 */
function fillProviders(selectedId) {
  providerSelect.replaceChildren();
  const effectiveId = resolveSelectableProviderId(selectedId);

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
    // Keep unready providers selectable so the hint can explain why Allow is off.
    option.textContent = provider.label;
    if (provider.id === effectiveId) option.selected = true;
    providerSelect.append(option);
  }
  return effectiveId;
}

/**
 * @param {string} providerId
 * @param {string | undefined} preferredModel
 */
async function loadModelsForProvider(providerId, preferredModel) {
  const loadId = ++modelsLoadId;
  modelsReady = false;
  void refreshThinkingGuidance();
  currentModels = [];
  void checkModelCapabilities({ enabled: false });
  modelField.hidden = providerId === ON_DEVICE_PROVIDER_ID;
  updateAllowEnabled();
  updateProviderHint(providerId);
  updateCapabilityWarning(providerId);
  renderTools(requestTools, providerId);
  setModelHint("Loading models…");
  populateModelControl(providerId, [], preferredModel, {
    allowUnknown: true,
    disabled: true,
  });

  /**
   * @returns {boolean}
   */
  function isCurrentLoad() {
    return loadId === modelsLoadId && providerSelect.value === providerId;
  }

  try {
    if (requestMethod === "chat" && providerId === "ollama") {
      if (!isCurrentLoad()) return;
      if (!ollamaStatus.available) {
        setModelHint("");
        currentModels = [];
        populateModelControl(providerId, [], undefined, { disabled: true });
        modelsReady = false;
        updateAllowEnabled();
        return;
      }
      currentModels = ollamaStatus.models;
      populateModelControl(providerId, ollamaStatus.models, preferredModel, {
        allowUnknown: false,
        disabled: ollamaStatus.models.length === 0,
      });
      setModelHint("");
      modelsReady = ollamaStatus.models.length > 0;
      updateAllowEnabled();
      return;
    }

    if (
      (requestMethod === "chat" || requestMethod === "decide") &&
      providerId === ON_DEVICE_PROVIDER_ID
    ) {
      if (!isCurrentLoad()) return;
      modelField.hidden = true;
      currentModels = [
        { id: ON_DEVICE_MODEL_ID, label: "Browser-chosen on-device model" },
      ];
      populateModelControl(providerId, currentModels, ON_DEVICE_MODEL_ID, {
        allowUnknown: false,
        disabled: true,
      });
      setModelHint("");
      modelsReady = onDeviceStatus.available;
      updateAllowEnabled();
      return;
    }

    modelField.hidden = providerId === ON_DEVICE_PROVIDER_ID;

    const response = await chrome.runtime.sendMessage({
      type: "list-models",
      providerId,
      method: requestMethod,
      ...(requestMethod === "chat" && requestImageOutput
        ? { imageOutput: true }
        : {}),
      ...(requestMethod === "transcribe" && requestMediaType
        ? { mediaType: requestMediaType }
        : {}),
    });

    // Ignore stale responses after the user switches providers mid-flight.
    if (!isCurrentLoad()) return;

    if (!response?.ok) {
      setModelHint(response?.error?.message || "Failed to list models.");
      currentModels = [];
      // OpenAI / OpenRouter still accept free-typed slugs when the catalog
      // request fails — same as an empty successful catalog.
      const allowUnknown = allowUnknownFor(providerId);
      populateModelControl(providerId, [], preferredModel, {
        allowUnknown,
        disabled: !allowUnknown,
      });
      modelsReady = allowUnknown;
      updateAllowEnabled();
      return;
    }

    const models = normalizeModels(response.models);
    currentModels = models;
    const allowUnknown = allowUnknownFor(providerId);
    const selectedModel =
      preferredModel &&
      (models.some((m) => m.id === preferredModel) || allowUnknown)
        ? preferredModel
        : typeof response.defaultModel === "string" &&
            models.some((m) => m.id === response.defaultModel)
          ? response.defaultModel
          : preferredModel;
    populateModelControl(providerId, models, selectedModel, {
      allowUnknown,
      disabled: models.length === 0 && !allowUnknown,
    });

    if (models.length === 0) {
      setModelHint(
        providerId === "ollama-cloud"
          ? `Ollama Cloud currently lists no models for ${requestMethod}. Choose another provider or retry discovery later.`
          : providerId === "ollama" &&
          requestMethod === "transcribe" &&
          requestMediaType === "audio/mpeg"
          ? "No installed Ollama audio model has verified MP3 support. WAV is more compatible."
          : providerId === "ollama" && requestMethod === "decide"
          ? "No installed decision models. Upgrade to Ollama 0.35+ and run ollama pull nimble; Clef requires 0.35.1+."
          : providerId === "ollama" && requestMethod === "synthesize"
          ? "No installed speech models. Upgrade to Ollama 0.40.9+ and run ollama pull phonon."
          : providerId.startsWith("compat:")
          ? "Could not list models from /v1/models. Type a model id manually."
          : "No models available for this provider."
      );
      modelsReady = allowUnknown;
    } else {
      setModelHint(
        providerId === "ollama" &&
          requestMethod === "transcribe" &&
          requestMediaType === "audio/mpeg"
          ? "Ollama MP3 support is model-specific. WAV is more compatible."
          : providerId === "gemini" ? geminiModelNote(readModelValue(providerId)) : ""
      );
      modelsReady = true;
    }
    updateAllowEnabled();
  } finally {
    // Ollama / on-device return before the catalog path. Changing the model
    // control does not fire `change`, so re-check vision after every load.
    if (isCurrentLoad()) {
      void refreshThinkingGuidance();
      void refreshVisionCapability();
      void loadVoicesForProvider(providerId);
    }
  }
}

async function loadVoicesForProvider(providerId, preferredVoice) {
  const loadId = ++voicesLoadId;
  if (requestMethod !== "synthesize") {
    voiceField.hidden = true;
    voicesReady = true;
    updateAllowEnabled();
    return;
  }
  voiceField.hidden = false;
  voiceSelect.replaceChildren();
  voiceSelect.disabled = true;
  voiceHint.hidden = false;
  voiceHint.textContent = "Loading voices…";
  voicesReady = false;
  updateAllowEnabled();
  try {
    const response = await chrome.runtime.sendMessage({
      type: "list-voices",
      providerId,
      model: readModelValue(providerId),
    });
    if (loadId !== voicesLoadId || providerSelect.value !== providerId) return;
    if (!response?.ok || !Array.isArray(response.voices)) {
      voiceHint.textContent =
        response?.error?.message || "Failed to list voices.";
      return;
    }
    const selected =
      preferredVoice ||
      (providerId === requestPreferredProviderId
        ? requestPreferredVoice
        : "") ||
      providers.find((provider) => provider.id === providerId)?.defaultVoice ||
      response.defaultVoice;
    for (const entry of response.voices) {
      const id =
        typeof entry === "string"
          ? entry
          : entry && typeof entry.id === "string"
            ? entry.id
            : "";
      if (!id) continue;
      const option = document.createElement("option");
      option.value = id;
      option.textContent =
        entry && typeof entry === "object" && typeof entry.label === "string"
          ? entry.label
          : id;
      if (id === selected) option.selected = true;
      voiceSelect.append(option);
    }
    voicesReady = voiceSelect.options.length > 0;
    voiceSelect.disabled = !voicesReady;
    voiceHint.hidden = voicesReady;
    voiceHint.textContent = voicesReady ? "" : "No voices available.";
  } catch (err) {
    if (loadId !== voicesLoadId || providerSelect.value !== providerId) return;
    voiceHint.textContent =
      err instanceof Error ? err.message : "Failed to list voices.";
  } finally {
    updateAllowEnabled();
  }
}

/**
 * @param {{ role: string, content: string }} message
 */
function createPreviewMessage(message) {
  const el = document.createElement("div");
  el.className = "preview-msg";

  const role = document.createElement("div");
  role.className = "preview-role";
  role.textContent = message.role;

  const body = document.createElement("div");
  body.className = "preview-content";
  const preview = previewFromContent(message.content);
  body.textContent = preview.text;
  if (preview.images.length > 0) {
    const thumbs = document.createElement("div");
    thumbs.className = "preview-thumbs";
    for (const image of preview.images) {
      const img = document.createElement("img");
      img.className = "preview-thumb";
      img.alt = "";
      img.src = `data:${image.mediaType};base64,${image.data}`;
      thumbs.append(img);
    }
    body.append(thumbs);
  }

  el.append(role, body);
  return el;
}

/**
 * @param {unknown} content
 * @returns {{ text: string, images: Array<{ mediaType: string, data: string }> }}
 */
function previewFromContent(content) {
  if (typeof content === "string") return { text: content, images: [] };
  if (!Array.isArray(content)) {
    return { text: content == null ? "" : String(content), images: [] };
  }
  let text = "";
  /** @type {Array<{ mediaType: string, data: string }>} */
  const images = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" && typeof part.text === "string") {
      text += part.text;
    } else if (
      part.type === "image" &&
      typeof part.data === "string" &&
      part.data
    ) {
      images.push({
        mediaType:
          typeof part.mediaType === "string" ? part.mediaType : "image/png",
        data: part.data,
      });
    }
  }
  return { text, images };
}

/**
 * Collapse system messages by default so the preview highlights the user turn.
 * @param {Array<{ role: string, content: string }>} messages
 */
function renderPreview(messages) {
  previewEl.replaceChildren();

  const context = [];
  const visible = [];
  for (const message of messages) {
    if (message.role === "system") {
      context.push(message);
    } else {
      visible.push(message);
    }
  }

  // Only collapse when there is something else to show; otherwise leave system open.
  const collapseContext = context.length > 0 && visible.length > 0;

  if (context.length === 0) {
    for (const message of visible) {
      previewEl.append(createPreviewMessage(message));
    }
    return;
  }

  if (!collapseContext) {
    for (const message of context) {
      previewEl.append(createPreviewMessage(message));
    }
    return;
  }

  // Put the disclosure above the user turn so it stays visible in the
  // constrained approval popup without scrolling past the message.
  const details = document.createElement("details");
  details.className = "preview-context";

  const summary = document.createElement("summary");
  const n = context.length;
  summary.textContent = `Context (${n} hidden part${n === 1 ? "" : "s"}) — expand to see system instructions`;

  const body = document.createElement("div");
  body.className = "preview-context-body";
  for (const message of context) {
    body.append(createPreviewMessage(message));
  }

  details.append(summary, body);
  previewEl.append(details);

  for (const message of visible) {
    previewEl.append(createPreviewMessage(message));
  }
}

function updateRememberHint() {
  rememberHint.textContent = rememberInput.checked
    ? "Allow always, or never allow this site again."
    : "Allow once, or deny only this request.";
}

const CHAT_REASONING_LABELS = {
  page: "Page preference", auto: "Auto", none: "None",
  low: "Low", medium: "Medium", high: "High", xhigh: "Extra high",
};

function updateGlobalReasoningEffortLabel(value) {
  chatReasoningEffortSelect.querySelector('[value="global"]').textContent =
    `Use global setting (${CHAT_REASONING_LABELS[normalizeChatReasoningEffort(value)]})`;
}

function updateAdvancedOptionsSummary() {
  const effort = normalizeSiteChatReasoningEffort(chatReasoningEffortSelect.value);
  advancedOptionsSummary.textContent = effort === "global"
    ? "Advanced options"
    : `Advanced options · Reasoning: ${CHAT_REASONING_LABELS[effort]}`;
}

/**
 * @param {"allow" | "deny"} action
 */
async function decide(action) {
  // Read before disabling — some browsers can odd-path disabled controls.
  const remember = Boolean(rememberInput.checked);
  const providerId = providerSelect.value;
  const model = readModelValue(providerId);
  const voice = requestMethod === "synthesize" ? voiceSelect.value : "";

  if (action === "allow") {
    const provider = providers.find((p) => p.id === providerId);
    if (
      !provider ||
      !isApprovalProviderReady(provider, {
        ollamaAvailable: ollamaStatus.available,
        onDeviceAvailable: onDeviceStatus.available,
      }) ||
      blocksAllowForRequestTools(provider, requestTools, requestToolChoice) ||
      Boolean(geminiApprovalWarning()) ||
      imagesBlockAllow() ||
      Boolean(decisionLimitWarning()) || Boolean(decisionMediaWarning())
    ) {
      updateProviderHint(providerId);
      updateCapabilityWarning(providerId);
      updateAllowEnabled();
      return;
    }
    if (requestMethod === "synthesize" && (!voicesReady || !voice)) {
      voiceHint.hidden = false;
      voiceHint.textContent = "Choose a voice before allowing.";
      updateAllowEnabled();
      return;
    }
    if (
      !isModelValid(model, currentModels, {
        allowUnknown: allowUnknownFor(providerId),
      })
    ) {
      setModelHint("Choose a valid model before allowing.");
      updateAllowEnabled();
      return;
    }
  }

  allowBtn.disabled = true;
  denyBtn.disabled = true;
  rememberInput.disabled = true;
  chatReasoningEffortSelect.disabled = true;
  // Clear a prior retryable save error once the user submits again.
  if (!terminalError) {
    errorEl.hidden = true;
    errorEl.textContent = "";
  }

  /** @type {"allow_once" | "always" | "deny" | "never"} */
  const decision =
    action === "allow"
      ? remember
        ? "always"
        : "allow_once"
      : remember
        ? "never"
        : "deny";

  try {
    const response = await chrome.runtime.sendMessage({
      type: "resolve-approval",
      requestId,
      decision,
      providerId,
      model,
      ...(voice ? { voice } : {}),
      ...(requestMethod === "chat"
        ? { chatReasoningEffort: chatReasoningEffortSelect.value }
        : {}),
    });
    if (!response?.ok) {
      if (response?.error) {
        // Storage/save failed; pending approval remains — retry in this UI.
        showRetryableError(response.error);
        return;
      }
      await showTerminalError("This permission request is no longer active.");
      return;
    }
    approvalSettled = true;
    // Tab-based approvals (iOS Safari, Firefox for Android) are closed by the
    // worker after a successful resolve. Calling tabs.remove here races that
    // close and can flash “decision was recorded” when getCurrent/remove fails
    // on a gone tab.
    if (safari || approvalTabFallback) return;
    await closeApproval().catch(() => {
      showError("The decision was recorded. Return to the requesting website.");
    });
  } catch (err) {
    await showTerminalError(
      err instanceof Error ? err.message : "Failed to send decision",
    );
  }
}

/**
 * Re-fetch provider list so hasApiKey stays current if Options saves a key
 * while this popup remains open.
 * @returns {Promise<boolean>} true when at least one provider was loaded
 */
async function refreshProviders() {
  const providersResponse = await chrome.runtime.sendMessage({
    type: "list-providers",
    method: requestMethod,
    ...(requestMediaType ? { mediaType: requestMediaType } : {}),
  });
  const next = Array.isArray(providersResponse?.providers)
    ? providersResponse.providers
    : [];
  if (next.length === 0) return false;
  providers = next;
  return true;
}

async function load() {
  if (!requestId) {
    await showTerminalError("Missing request id.");
    return;
  }

  // Safari may open this document before tabs.create assigns entry.tabId;
  // poll for the full approval prompt window so a slow bind is not “expired”.
  const request = await fetchPendingApprovalRequest(
    requestId,
    (message) => chrome.runtime.sendMessage(message),
  );
  if (!request) {
    await showTerminalError(
      "This permission request expired or was cancelled. If the tab just opened, wait a moment and reload."
    );
    return;
  }

  requestMethod =
    request.method === "decide" ||
    request.method === "transcribe" ||
    request.method === "synthesize"
      ? request.method
      : "chat";
  requestMediaType =
    typeof request.mediaType === "string" ? request.mediaType : "";
  requestAttachmentSummaries = requestMethod === "decide" && Array.isArray(request.attachmentSummaries) ? request.attachmentSummaries : [];
  requestQuestionCount =
    requestMethod === "decide" && Array.isArray(request.questionSummaries)
      ? request.questionSummaries.length
      : 0;
  requestPreferredProviderId =
    typeof request.providerId === "string" ? request.providerId : "";
  requestPreferredVoice =
    typeof request.voice === "string" ? request.voice : "";
  advancedOptions.hidden = requestMethod !== "chat";
  if (requestMethod === "chat") {
    chatReasoningEffortSelect.value = normalizeSiteChatReasoningEffort(request.chatReasoningEffort);
    updateGlobalReasoningEffortLabel(request.globalChatReasoningEffort);
    updateAdvancedOptionsSummary();
  }

  if (!(await refreshProviders())) {
    await showTerminalError(
      requestMethod === "chat"
        ? "No inference providers are available."
        : `No provider can ${requestMethod} this request.`
    );
    return;
  }

  if (requestMethod === "chat") {
    await Promise.all([refreshOllamaStatus(), refreshOnDeviceStatus()]);
  } else if (requestMethod === "decide") {
    await refreshOnDeviceStatus();
    // Cloud decisions remain usable while a local Ollama probe is pending.
    void refreshOllamaStatus()
      .then(() => {
        updateProviderHint();
        updateAllowEnabled();
      })
      .catch(() => updateAllowEnabled());
  } else if (providers.some((provider) => provider.id === "ollama")) {
    await refreshOllamaStatus();
  }

  originEl.textContent = request.origin;
  originEl.title = request.origin;
  requestDescription.textContent =
    requestMethod === "decide"
      ? "This site wants to send state and typed questions to a decision model. Cloud providers may charge separately."
      : requestMethod === "transcribe"
        ? "This site wants to send a complete media file to a provider for transcription."
        : requestMethod === "synthesize"
          ? `This site wants a provider to generate ${requestMediaType === "audio/wav" ? "WAV" : "MP3"} synthetic speech from text. This may incur provider charges.`
          : "This site wants to send a chat request through Inference Bridge.";
  const requestedId =
    typeof request.providerId === "string" &&
    providers.some((p) => p.id === request.providerId)
      ? request.providerId
      : providers[0].id;
  const providerId = fillProviders(requestedId);
  updateProviderHint(providerId);
  requestTools =
    requestMethod === "chat" && Array.isArray(request.tools)
      ? request.tools
      : undefined;
  requestToolChoice =
    request.toolChoice !== undefined ? request.toolChoice : undefined;
  requestImageInput =
    requestMethod === "chat" && messagesHaveImageParts(request.messages);
  requestImageOutput =
    requestMethod === "chat" && requestWantsImageOutput(request.output);
  renderTools(requestTools);
  renderImages();
  updateCapabilityWarning(providerId);
  if (requestMethod === "chat") {
    renderPreview(request.messages || []);
  } else {
    previewEl.replaceChildren();
    const preview = document.createElement("div");
    preview.className = "preview-msg";
    if (requestMethod === "decide") {
      preview.textContent = request.stateSummary || "";
      const questions = document.createElement("ul");
      for (const question of request.questionSummaries || []) {
        const item = document.createElement("li");
        item.textContent = `${question.id} · ${question.type}`;
        questions.append(item);
      }
      previewEl.append(questions);
    } else if (requestMethod === "transcribe") {
      const size =
        Number.isSafeInteger(request.byteLength) && request.byteLength > 0
          ? `${request.byteLength.toLocaleString()} bytes`
          : "unknown size";
      preview.textContent = `${request.mediaType || "Media file"} · ${size}. The complete file will be uploaded; video containers may include visual bytes that the provider ignores.`;
    } else {
      preview.textContent =
        typeof request.text === "string" ? request.text : "";
    }
    previewEl.append(preview);
  }
  updateRememberHint();

  // Prefer the pending request's model (global default, last-used, or preferred)
  // even when it is a free-typed slug that fails the stricter plausibility check.
  const requestModel =
    typeof request.model === "string" && request.model.trim()
      ? request.model.trim()
      : "";
  const preferredModel =
    providerId === requestedId && requestModel
      ? requestModel
      : providers.find((p) => p.id === providerId)?.defaultModel || undefined;
  await loadModelsForProvider(providerId, preferredModel);
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === "local" && changes.chatReasoningEffort) {
    updateGlobalReasoningEffortLabel(changes.chatReasoningEffort.newValue);
  }
  if (areaName !== "local" || !changes.apiKeys) return;
  void refreshProviders().then((ok) => {
    if (!ok) return;
    updateProviderHint();
    void refreshVisionCapability();
    updateCapabilityWarning();
    renderTools(requestTools);
    updateAllowEnabled();
  });
});

providerSelect.addEventListener("change", () => {
  const provider = providers.find((p) => p.id === providerSelect.value);
  updateCapabilityWarning(providerSelect.value);
  renderTools(requestTools, providerSelect.value);
  void loadModelsForProvider(
    providerSelect.value,
    provider?.defaultModel || undefined
  );
});

modelSelect.addEventListener("change", () => {
  void refreshThinkingGuidance();
  if (providerSelect.value === "gemini") setModelHint(geminiModelNote(readModelValue("gemini")));
  updateAllowEnabled();
  void refreshVisionCapability();
  if (requestMethod === "synthesize") {
    void loadVoicesForProvider(providerSelect.value);
  }
});
modelInput.addEventListener("input", () => {
  void refreshThinkingGuidance();
  updateClearModelButton();
  updateAllowEnabled();
  void refreshVisionCapability();
  if (requestMethod === "synthesize") {
    const model = readModelValue(providerSelect.value);
    if (currentModels.some((candidate) => candidate.id === model)) {
      void loadVoicesForProvider(providerSelect.value);
    } else {
      // Invalidate the prior model's voice while the searchable model value
      // is incomplete or unknown. A stale voice must never enable Allow.
      voicesLoadId += 1;
      voicesReady = false;
      voiceSelect.replaceChildren();
      voiceSelect.disabled = true;
      voiceHint.hidden = false;
      voiceHint.textContent = "Choose a listed model to load its voices.";
      updateAllowEnabled();
    }
  }
});
voiceSelect.addEventListener("change", updateAllowEnabled);
clearModelButton.addEventListener("click", () => {
  modelInput.value = "";
  void refreshThinkingGuidance();
  updateClearModelButton();
  updateAllowEnabled();
  modelInput.focus();
  void refreshVisionCapability();
  if (requestMethod === "synthesize") {
    voicesLoadId += 1;
    voicesReady = false;
    voiceSelect.replaceChildren();
    voiceSelect.disabled = true;
    voiceHint.hidden = false;
    voiceHint.textContent = "Choose a listed model to load its voices.";
  }
});

chatReasoningEffortSelect.addEventListener("change", updateAdvancedOptionsSummary);
rememberInput.addEventListener("change", updateRememberHint);
allowBtn.addEventListener("click", () => decide("allow"));
denyBtn.addEventListener("click", () => decide("deny"));

void load().catch((error) => {
  void showTerminalError(
    error instanceof Error ? error.message : "Permission request unavailable.",
  );
});
