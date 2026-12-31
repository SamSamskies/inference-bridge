/**
 * Service worker: permission gating, provider orchestration, streaming.
 */

import { validateDecisionImages, assertDecisionMediaSupported } from "../src/decision-media.js";
import { assertDecisionQuestionLimit } from "../src/providers/decision-limits.js";
import { decisionApprovalPreview } from "../src/decisions.js";
import { serializeInferenceError } from "../src/errors.js";
import {
  validateExperimentalInferenceRequest,
  validateInferenceRequest,
  isValidOrigin,
} from "../src/validate.js";
import { getSettings, hasStoredApiKey, setOriginChatReasoningEffort } from "../src/storage.js";
import { applyChatReasoningEffort, normalizeSiteChatReasoningEffort } from "../src/chat-options.js";
import {
  ensurePermission,
  ensureSpeechPermission,
  ensureOperationPermission,
  resolveApproval,
  getPendingApproval,
  isTrustedApprovalSender,
  isTrustedApprovalCatalogSender,
  handleApprovalTabClosed,
  handleApprovalTabNavigated,
  handleApprovalWindowClosed,
  cancelApproval,
  onAllowedOriginsStorageChanged,
} from "../src/permissions.js";
import {
  getProviderAsync,
  filterProvidersForMethod,
  listAllProviders,
  listProviders,
  resolveProviderModels,
  resolveModelCapabilities,
  resolveProviderVoices,
  providerSupportsMethod,
  providerMethodCatalog,
  resolveTranscriptionMediaTypes,
} from "../src/providers/registry.js";
import { getOllamaThinking } from "../src/providers/ollama.js";
import { getOllamaCloudThinking } from "../src/providers/ollama-cloud.js";
import { ensureOllamaOriginBypass } from "../src/ollama-origin-bypass.js";
import {
  BinaryChunkReceiver,
  BinaryChunkSender,
  decodeRuntimeBase64,
  encodeRuntimeBase64,
} from "../src/binary-transfer.js";
import {
  SYNTHESIS_OUTPUT_MAX_BYTES,
  TRANSCRIPTION_INPUT_MAX_BYTES,
} from "../src/speech.js";
import {
  getOnDeviceAvailability,
  installOnDeviceModel,
  cancelOnDeviceInstall,
} from "../src/prompt-api-client.js";
import { ON_DEVICE_MODEL_ID } from "../src/prompt-api-core.js";
import { getOnDeviceDecisionAvailability } from "../src/decision-api-client.js";
import {
  BOUNDED_REBIND_TIMEOUT_MS,
  canAcceptRebind,
  canAcceptStartedAck,
  decidePortDisconnect,
} from "../src/stream-rebind.js";
import { isFirefoxBuild, isSafariBuild } from "../src/runtime-browser.js";
import {
  hasBuiltInHostPermission,
  revokedHostAccessMessage,
  revokedHostAccessRestoreHint,
} from "../src/host-permissions.js";
import { ensureTrustedStorageAccess } from "../src/storage-access.js";
import {
  connectChat,
  isChatSender,
  isExtensionPageSender,
  isTrustedProviderCatalogSender,
} from "./chat.js";
import { openChat } from "../src/open-chat.js";
import { createActionBadgeController } from "../src/action-badge.js";
import { appendActivityEntry } from "../src/activity-log.js";

/**
 * Options and chat may read the catalog by page identity. Approval documents
 * must also match the bound approval tabId (same isolation as get-approval).
 * @param {{ id?: string, url?: string, tab?: { id?: number } } | undefined} sender
 */
function mayReadProviderCatalog(sender) {
  if (!isTrustedProviderCatalogSender(sender)) return false;
  if (isExtensionPageSender(sender, "ui/approval.html")) {
    return isTrustedApprovalCatalogSender(sender);
  }
  return true;
}

// Reapply on every worker/event-page start, including browser restart. Keep
// event registration synchronous; settings operations await the same promise.
// Failures resolve false and retry on the next call instead of rejecting here,
// so a missed restriction cannot disable trusted settings while content scripts
// still have default storage access.
void ensureTrustedStorageAccess();

// Drop chrome-extension Origin so local Ollama does not 403 chat requests.
// Provider calls await their own retry; this eager attempt must not create an
// unhandled rejection if Chrome rejects the rule update during worker startup.
void ensureOllamaOriginBypass().catch(() => {});

chrome.storage.onChanged.addListener(onAllowedOriginsStorageChanged);
chrome.permissions.onRemoved.addListener((removed) => {
  // Firefox and Safari can revoke optional host access while a request is
  // waiting for approval or streaming. Abort only when origins were removed —
  // unrelated permission removals must not cancel in-flight work. Chrome keeps
  // install-time hosts and is left alone.
  // Any host-origin revocation aborts every in-flight stream (not filtered by
  // which provider the removed pattern affects) — safer for multi-tab use.
  if (!isFirefoxBuild() && !isSafariBuild()) return;
  if (!Array.isArray(removed?.origins) || removed.origins.length === 0) return;
  for (const id of activeStreams.keys()) {
    abortStream(id, `Host access was revoked. Restore it in ${revokedHostAccessRestoreHint()}.`);
  }
});

/** @typedef {"awaiting_permission" | "streaming"} StreamPhase */

/** @type {Map<string, {
 *   port: chrome.runtime.Port,
 *   controller: AbortController,
 *   streamId: string,
 *   tabId?: number,
 *   phase: StreamPhase,
 *   origin: string,
 *   method: string,
 *   providerId: string,
 *   providerLabel: string,
 *   model: string,
 *   logged: boolean,
 *   portDisconnected?: boolean,
 *   announced?: boolean,
 *   uploadTransfer?: any,
 *   downloadTransfer?: any,
 * }>} */
const activeStreams = new Map();

const KNOWN_ACTIVITY_METHODS = new Set(["chat", "decide", "transcribe", "synthesize"]);
const actionBadge = createActionBadgeController();
// Clear any stale badge left behind by an earlier suspended/crashed worker.
void actionBadge.sync(0, { force: true });

function countStreamingRequests() {
  let count = 0;
  for (const entry of activeStreams.values()) {
    if (entry.phase === "streaming") count += 1;
  }
  return count;
}

/**
 * Infer a valid activity method from raw incoming request metadata.
 * @param {any} request
 * @returns {string}
 */
function inferActivityMethod(request) {
  const method = request?.method;
  if (typeof method === "string" && KNOWN_ACTIVITY_METHODS.has(method)) {
    return method;
  }
  if (method === undefined) return "chat";
  return "";
}

/**
 * Persist a single metadata-only activity entry for a stream, at most once.
 * @param {any} entry
 * @param {{ outcome: "ok" | "error" | "aborted" | "denied", errorCode?: string, model?: string, usage?: any }} details
 */
function recordStreamActivity(entry, { outcome, errorCode, model, usage }) {
  if (!entry || entry.logged || !entry.origin || !entry.method) return;
  entry.logged = true;
  const resolvedModel =
    typeof model === "string" && model.trim() ? model.trim() : entry.model;
  void appendActivityEntry({
    id: entry.streamId,
    timestamp: Date.now(),
    origin: entry.origin,
    method: entry.method,
    ...(entry.providerId ? { providerId: entry.providerId } : {}),
    ...(entry.providerLabel ? { providerLabel: entry.providerLabel } : {}),
    ...(resolvedModel ? { model: resolvedModel } : {}),
    ...(usage ? { usage } : {}),
    outcome,
    ...(outcome !== "ok" ? { errorCode } : {}),
  });
}

/**
 * Transition an approved stream into the active streaming phase and sync the badge.
 * @param {any} entry
 * @param {{ providerId?: string, providerLabel?: string, model?: string }} [meta]
 */
function markStreamStreaming(entry, meta = {}) {
  if (!entry) return;
  entry.phase = "streaming";
  if (typeof meta.providerId === "string" && meta.providerId) {
    entry.providerId = meta.providerId;
  }
  if (typeof meta.providerLabel === "string" && meta.providerLabel) {
    entry.providerLabel = meta.providerLabel;
  }
  if (typeof meta.model === "string" && meta.model) {
    entry.model = meta.model;
  }
  void actionBadge.sync(countStreamingRequests());
}

/**
 * Delete a stream entry and update the badge only if it was present.
 * @param {string} streamId
 */
function removeActiveStream(streamId) {
  if (activeStreams.delete(streamId)) {
    void actionBadge.sync(countStreamingRequests());
  }
}

let streamCounter = 0;

function nextStreamId() {
  streamCounter += 1;
  return `stream_${Date.now()}_${streamCounter}`;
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

chrome.runtime.onConnect.addListener((port) => {
  if (port.name === "bridge-chat") {
    connectChat(port);
    return;
  }
  // Approval popup pings this port so Chrome resets the SW idle timer while the
  // user decides (connect alone is not enough in current Chrome).
  if (port.name === "ipa-approval") {
    port.onMessage.addListener(() => {
      // Receiving the ping is the keepalive; no reply needed.
    });
    return;
  }

  if (port.name !== "ipa-inference") return;

  /** @type {string | null} */
  let boundStreamId = null;

  port.onMessage.addListener((msg) => {
    // Content-script keepalive during approval wait and long generations.
    if (msg.type === "ping") return;
    if (msg.type === "start") {
      void handleStart(port, msg, (id) => {
        boundStreamId = id;
      });
      return;
    }
    if (msg.type === "started-ack") {
      const id = typeof msg.streamId === "string" ? msg.streamId : "";
      const entry = id ? activeStreams.get(id) : undefined;
      if (canAcceptStartedAck(entry, port)) {
        entry.announced = true;
        boundStreamId = id;
      }
      return;
    }
    if (msg.type === "rebind") {
      const id = typeof msg.streamId === "string" ? msg.streamId : "";
      const entry = id ? activeStreams.get(id) : undefined;
      const senderTabId = port.sender?.tab?.id;
      if (canAcceptRebind(entry, senderTabId)) {
        entry.port = port;
        entry.portDisconnected = false;
        // Rebind proves the content script has streamId (started-ack may have
        // been lost on the superseded port). Soft-disconnect needs announced.
        entry.announced = true;
        boundStreamId = id;
        try {
          port.postMessage({ type: "rebind-ok", streamId: id });
        } catch {
          // ignore
        }
      } else {
        try {
          port.postMessage({ type: "rebind-fail", streamId: id });
        } catch {
          // ignore
        }
      }
      return;
    }
    if (msg.type === "abort") {
      const id = typeof msg.streamId === "string" ? msg.streamId : boundStreamId;
      if (id) abortStream(id, "Request aborted");
      return;
    }
    if (msg.type === "binary-chunk") {
      const id = typeof msg.streamId === "string" ? msg.streamId : "";
      const entry = id ? activeStreams.get(id) : undefined;
      if (entry?.port === port) handleBinaryChunk(id, entry, msg);
      return;
    }
    if (msg.type === "binary-ack") {
      const id = typeof msg.streamId === "string" ? msg.streamId : "";
      const entry = id ? activeStreams.get(id) : undefined;
      if (entry?.port === port) handleBinaryAck(entry, msg);
    }
  });

  port.onDisconnect.addListener(() => {
    if (!boundStreamId) return;
    const entry = activeStreams.get(boundStreamId);
    const decision = decidePortDisconnect(entry, port);
    if (decision === "ignore") return;
    if (decision === "soft_hold") {
      entry.portDisconnected = true;
      return;
    }
    abortStream(boundStreamId, "Port disconnected");
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "chat-config") {
    if (!isChatSender(_sender)) return false;
    void getSettings().then((settings) => sendResponse({
      defaultProviderId: settings.defaultProviderId,
      chatReasoningEffort: settings.chatReasoningEffort,
    }))
      .catch(() => sendResponse({ defaultProviderId: "", chatReasoningEffort: "page" }));
    return true;
  }
  // Offscreen Prompt API host + progress fan-out — not handled here.
  if (
    message?.target === "prompt-api-offscreen" ||
    message?.type === "prompt-api-install-progress" ||
    message?.type === "prompt-api-stream-delta"
  ) {
    return false;
  }

  if (message?.type === "set-origin-chat-reasoning-effort") {
    // Keep preference writes in the worker so its queue also serializes edits
    // from Options with choices saved by concurrent approval popups.
    const optionsUrl = chrome.runtime.getURL("ui/options.html");
    if (
      typeof _sender.url !== "string" ||
      _sender.url.split(/[?#]/, 1)[0] !== optionsUrl ||
      !isValidOrigin(message.origin) ||
      message.chatReasoningEffort === undefined ||
      normalizeSiteChatReasoningEffort(message.chatReasoningEffort) !== message.chatReasoningEffort
    ) {
      sendResponse({ ok: false, error: "Invalid site preference update." });
      return false;
    }
    void setOriginChatReasoningEffort(message.origin, message.chatReasoningEffort)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to save reasoning effort.",
      }));
    return true;
  }

  if (message?.type === "get-approval") {
    // Only this request's approval document (and Safari approval tab) can read
    // its preview. Document identity allows interim WebKit URLs without
    // ?requestId=; tabId binding blocks concurrent cross-request access.
    const { requestId } = message;
    const trusted = isTrustedApprovalSender(requestId, _sender);
    sendResponse({ request: trusted ? getPendingApproval(requestId) : null });
    return false;
  }

  if (message?.type === "resolve-approval") {
    if (!isTrustedApprovalSender(message.requestId, _sender)) {
      sendResponse({ ok: false });
      return false;
    }
    void resolveApproval(message.requestId, {
      decision: message.decision,
      providerId: message.providerId,
      model: message.model,
      voice: message.voice,
      chatReasoningEffort: message.chatReasoningEffort,
    }).then(sendResponse).catch((error) => sendResponse({
      ok: false,
      error: error instanceof Error ? error.message : "Could not save the permission decision.",
    }));
    return true;
  }

  if (message?.type === "on-device-status") {
    if (isFirefoxBuild() || isSafariBuild()) {
      const browser = isSafariBuild() ? "Safari" : "Firefox";
      sendResponse({
        ok: false,
        availability: "missing",
        error: `On-device AI is unavailable in ${browser}.`,
      });
      return false;
    }
    void (message.method === "decide" ? getOnDeviceDecisionAvailability() : getOnDeviceAvailability())
      .then((availability) => {
        sendResponse({ ok: true, availability });
      })
      .catch((err) => {
        sendResponse({
          ok: false,
          availability: "missing",
          error: err instanceof Error ? err.message : "status failed",
        });
      });
    return true;
  }

  if (message?.type === "on-device-install") {
    if (isFirefoxBuild() || isSafariBuild()) {
      const browser = isSafariBuild() ? "Safari" : "Firefox";
      sendResponse({
        ok: false,
        code: "unavailable",
        error: `On-device AI is unavailable in ${browser}.`,
      });
      return false;
    }
    void installOnDeviceModel({})
      .then(() => sendResponse({ ok: true }))
      .catch((err) => {
        sendResponse({
          ok: false,
          code: /** @type {any} */ (err)?.code || "provider_error",
          error: err instanceof Error ? err.message : "Install failed",
        });
      });
    return true;
  }

  if (message?.type === "on-device-cancel-install") {
    if (isFirefoxBuild() || isSafariBuild()) {
      const browser = isSafariBuild() ? "Safari" : "Firefox";
      sendResponse({
        ok: false,
        code: "unavailable",
        error: `On-device AI is unavailable in ${browser}.`,
      });
      return false;
    }
    void cancelOnDeviceInstall()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: true }));
    return true;
  }

  if (message?.type === "list-providers") {
    // Catalog metadata (keys, models, voices, capabilities) — only Options,
    // approval (bound tab), and first-party chat may read it.
    if (!mayReadProviderCatalog(_sender)) {
      sendResponse({ providers: [] });
      return false;
    }
    const method =
      message.method === "decide" ||
      message.method === "transcribe" ||
      message.method === "synthesize"
        ? message.method
        : "chat";
    const request =
      typeof message.mediaType === "string"
        ? { mediaType: message.mediaType }
        : {};
    /**
     * @param {import("../src/providers/types.js").Provider[]} all
     * @param {Awaited<ReturnType<typeof getSettings>> | null} [settings]
     *   Omit/null when settings could not load; do not claim hasApiKey: false.
     */
    const serializeProviders = (all, settings = null) =>
      all.map((p) => {
        const catalog = providerMethodCatalog(p, method);
        return {
          operation: method,
          ...(method === "decide" ? {
            maxQuestions: p.decisions?.maxQuestions,
            imageMediaTypes: p.decisions?.imageMediaTypes || [],
            imageInputRequiresModelCapability: p.decisions?.imageInputRequiresModelCapability === true,
            maxImageBytes: p.decisions?.maxImageBytes,
            maxImagePixels: p.decisions?.maxImagePixels,
            maxTotalImageBytes: p.decisions?.maxTotalImageBytes,
            maxMediaBodyBytes: p.decisions?.maxMediaBodyBytes,
          } : {}),
          id: p.id,
          label: p.label,
          requiresApiKey: Boolean(p.requiresApiKey),
          optionalApiKey: Boolean(
            /** @type {{ optionalApiKey?: boolean }} */ (p).optionalApiKey
          ),
          ...(settings ? { hasApiKey: hasStoredApiKey(settings.apiKeys[p.id]) } : {}),
          // Options and approval provider switches need the user's remembered
          // chat model, even when this is not the active global provider.
          // Other methods keep their own catalogs; never reuse a chat model.
          defaultModel: (method === "chat" && settings?.defaultModels[p.id]) || catalog?.defaultModel,
          ...(method === "synthesize" && p.synthesis?.defaultVoice
            ? { defaultVoice: p.synthesis.defaultVoice }
            : {}),
          supportsFunctionTools: Boolean(p.supportsFunctionTools),
          hostedTools: Array.isArray(p.hostedTools) ? [...p.hostedTools] : [],
          hasImageOutputCatalog: Boolean(
            method === "chat" &&
            ((Array.isArray(p.imageOutputModels) && p.imageOutputModels.length > 0) ||
              p.imageOutputCatalog === true)
          ),
          // Static catalogs only; dynamic providers omit models here.
          // Normalize string entries to ModelInfo so the UI always sees { id, label? }.
          models: catalog?.models?.map((entry) =>
            typeof entry === "string" ? { id: entry } : entry
          ),
        };
      });

    void listAllProviders()
      .then(async (all) => {
        let settings = null;
        try {
          settings = await getSettings();
        } catch {
          // Keep listing; omit hasApiKey so Allow is not falsely disabled.
        }
        sendResponse({
          providers: serializeProviders(
            filterProvidersForMethod(all, method, request),
            settings
          ),
        });
      })
      .catch((err) => {
        // Built-ins do not depend on settings/compat; keep them available.
        sendResponse({
          providers: serializeProviders(
            filterProvidersForMethod(listProviders(), method, request)
          ),
          error: {
            code: "unavailable",
            message:
              err instanceof Error ? err.message : "Failed to list providers",
          },
        });
      });
    return true;
  }

  if (message?.type === "list-models") {
    if (!mayReadProviderCatalog(_sender)) {
      sendResponse({ ok: false });
      return false;
    }
    const providerId =
      typeof message.providerId === "string" ? message.providerId : "";

    void getProviderAsync(providerId)
      .then(async (provider) => {
        if (!provider) {
          sendResponse({
            ok: false,
            error: {
              code: "invalid_request",
              message: `Unknown provider: ${providerId}`,
            },
          });
          return;
        }

        if (!(await hasBuiltInHostPermission(provider.id))) {
          sendResponse({
            ok: false,
            error: {
              code: "unavailable",
              message: revokedHostAccessMessage(provider.label),
            },
          });
          return;
        }

        try {
          const settings = await getSettings();
          const method =
            message.method === "decide" ||
            message.method === "transcribe" ||
            message.method === "synthesize"
              ? message.method
              : "chat";
          const imageOutput = method === "chat" && message.imageOutput === true;
          const models = await resolveProviderModels(provider, {
            apiKey: settings.apiKeys[provider.id],
            method,
            ...(imageOutput ? { imageOutput: true } : {}),
            ...(method === "transcribe" &&
            typeof message.mediaType === "string"
              ? { mediaType: message.mediaType }
              : {}),
          });
          sendResponse({
            ok: true,
            providerId: provider.id,
            models,
            defaultModel:
              imageOutput && typeof provider.defaultImageOutputModel === "string"
                ? provider.defaultImageOutputModel
                : providerMethodCatalog(provider, method)?.defaultModel,
          });
        } catch (err) {
          sendResponse({
            ok: false,
            providerId: provider.id,
            error: {
              code: /** @type {any} */ (err)?.code || "unavailable",
              message:
                err instanceof Error
                  ? err.message
                  : "Failed to list models for provider",
            },
          });
        }
      })
      .catch((err) => {
        sendResponse({
          ok: false,
          error: {
            code: "unavailable",
            message:
              err instanceof Error
                ? err.message
                : "Failed to list models for provider",
          },
        });
      });
    return true; // async sendResponse
  }

  if (message?.type === "ollama-thinking") {
    if (!mayReadProviderCatalog(_sender)) {
      sendResponse({ ok: false });
      return false;
    }
    const model = typeof message.model === "string" ? message.model : "";
    const providerId = message.providerId === "ollama-cloud" ? "ollama-cloud" : "ollama";
    void (async () => {
      if (!(await hasBuiltInHostPermission(providerId))) return undefined;
      if (providerId === "ollama") return getOllamaThinking(model);
      const settings = await getSettings();
      return getOllamaCloudThinking(model, { apiKey: settings.apiKeys[providerId] });
    })()
      .then((thinking) => sendResponse({ ok: true, thinking }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message?.type === "model-capabilities") {
    if (!mayReadProviderCatalog(_sender)) {
      sendResponse({ ok: false });
      return false;
    }
    const providerId = typeof message.providerId === "string" ? message.providerId : "";
    const model = typeof message.model === "string" ? message.model : "";
    void (async () => {
      const provider = await getProviderAsync(providerId);
      const settings = await getSettings();
      return resolveModelCapabilities(provider, { model, apiKey: settings.apiKeys[providerId] });
    })().then((capabilities) => sendResponse({ ok: true, capabilities }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message?.type === "list-voices") {
    if (!mayReadProviderCatalog(_sender)) {
      sendResponse({ ok: false });
      return false;
    }
    const providerId =
      typeof message.providerId === "string" ? message.providerId : "";
    void getProviderAsync(providerId)
      .then(async (provider) => {
        if (!provider?.synthesis) {
          sendResponse({
            ok: false,
            error: {
              code: "invalid_request",
              message: `Provider does not support synthesis: ${providerId}`,
            },
          });
          return;
        }
        const settings = await getSettings();
        sendResponse({
          ok: true,
          providerId,
          voices: await resolveProviderVoices(provider, {
            model:
              typeof message.model === "string" ? message.model : undefined,
            apiKey: settings.apiKeys[provider.id],
          }),
          defaultVoice: provider.synthesis.defaultVoice,
        });
      })
      .catch((err) => {
        sendResponse({
          ok: false,
          error: {
            code: /** @type {any} */ (err)?.code || "unavailable",
            message:
              err instanceof Error ? err.message : "Failed to list voices",
          },
        });
      });
    return true;
  }

  return false;
});

chrome.windows?.onRemoved?.addListener((windowId) => {
  handleApprovalWindowClosed(windowId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  handleApprovalTabClosed(tabId);
  for (const [id, entry] of activeStreams.entries()) {
    if (entry.tabId === tabId) {
      abortStream(id, "Tab closed");
    }
  }
});

// Navigation/reload destroys the content script. Soft-disconnect during
// approval leaves the stream waiting for rebind (or abort); without this,
// waitForPortRebind(..., Infinity) never resolves and the stream leaks.
// Safari approvals also open as normal tabs — navigating that tab away from
// the approval document must deny immediately, not wait for the timeout.
// Tradeoff: any status:"loading" on the requesting tab aborts in-flight
// streams (including rare SPA soft navigations that report loading without
// tearing down the content script). Prefer that over leaking streams.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  handleApprovalTabNavigated(tabId, changeInfo);
  if (changeInfo.status !== "loading") return;
  for (const [id, entry] of activeStreams.entries()) {
    if (entry.tabId === tabId) {
      abortStream(id, "Tab navigated");
    }
  }
});

chrome.action?.onClicked?.addListener(() => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onInstalled?.addListener(() => {
  if (typeof chrome.contextMenus?.removeAll !== "function") return;
  try {
    void Promise.resolve(chrome.contextMenus.removeAll()).then(() => {
      // Chrome already supplies Open Side Panel. Clear our earlier duplicate on
      // update/reload; Firefox desktop still needs an explicit sidebar menu entry.
      if (isFirefoxBuild() && typeof chrome.contextMenus?.create === "function") {
        chrome.contextMenus.create({ id: "open-chat", title: "Open Chat", contexts: ["action"] });
      }
    }).catch((error) => console.warn("Could not create chat menu", error));
  } catch (error) {
    console.warn("Could not create chat menu", error);
  }
});
chrome.contextMenus?.onClicked?.addListener((info, tab) => {
  if (info.menuItemId === "open-chat") {
    void openChat(tab?.windowId).catch((error) => console.warn("Could not open chat", error));
  }
});

/**
 * Pull a validated transcription source from the page with one chunk in
 * flight. Called only after approval/provider preflight in speech routing.
 * @param {string} streamId
 * @param {{ byteLength: number, mediaType: string }} metadata
 * @returns {Promise<Blob>}
 */
function receiveTranscriptionBlob(streamId, metadata) {
  const entry = activeStreams.get(streamId);
  if (!entry || entry.controller.signal.aborted) {
    return Promise.reject(inferenceError("aborted", "Request aborted"));
  }
  if (entry.uploadTransfer) {
    return Promise.reject(
      inferenceError("provider_error", "A binary upload is already active.")
    );
  }
  let receiver;
  try {
    receiver = new BinaryChunkReceiver({
      maxBytes: TRANSCRIPTION_INPUT_MAX_BYTES,
      expectedBytes: metadata.byteLength,
    });
  } catch (err) {
    return Promise.reject(
      inferenceError(
        "invalid_request",
        err instanceof Error ? err.message : "Invalid binary upload metadata."
      )
    );
  }

  return new Promise((resolve, reject) => {
    entry.uploadTransfer = {
      receiver,
      chunks: [],
      mediaType: metadata.mediaType,
      resolve,
      reject,
    };
    requestNextUploadChunk(entry);
  });
}

/**
 * @param {any} entry
 */
function requestNextUploadChunk(entry) {
  try {
    const request = entry.uploadTransfer.receiver.requestChunk();
    entry.port.postMessage({
      type: "binary-pull",
      streamId: entry.streamId,
      ...request,
    });
  } catch (err) {
    failUpload(
      entry,
      inferenceError(
        "aborted",
        err instanceof Error ? err.message : "Binary upload failed."
      )
    );
  }
}

/**
 * @param {string} streamId
 * @param {any} entry
 * @param {any} message
 */
function handleBinaryChunk(streamId, entry, message) {
  const transfer = entry.uploadTransfer;
  if (!transfer) {
    abortStream(streamId, "Unexpected binary upload chunk");
    return;
  }
  try {
    const bytes = decodeRuntimeBase64(message.data);
    if (message.byteLength !== bytes.byteLength) {
      throw new Error("Binary upload chunk length does not match its metadata.");
    }
    const state = transfer.receiver.receiveChunk({
      sequence: message.sequence,
      byteLength: bytes.byteLength,
      done: message.done === true,
    });
    transfer.chunks.push(bytes);
    if (state.complete) {
      const blob = new Blob(transfer.chunks, { type: transfer.mediaType });
      const resolve = transfer.resolve;
      transfer.chunks.length = 0;
      delete entry.uploadTransfer;
      resolve(blob);
      return;
    }
    requestNextUploadChunk(entry);
  } catch (err) {
    failUpload(
      entry,
      inferenceError(
        "invalid_request",
        err instanceof Error ? err.message : "Malformed binary upload."
      )
    );
  }
}

/**
 * Initialize flow-controlled worker-to-page audio output.
 * @param {string} streamId
 */
function beginSynthesisTransfer(streamId) {
  const entry = activeStreams.get(streamId);
  if (!entry || entry.controller.signal.aborted) {
    throw inferenceError("aborted", "Request aborted");
  }
  if (entry.downloadTransfer) {
    throw inferenceError(
      "provider_error",
      "A binary download is already active."
    );
  }
  entry.downloadTransfer = {
    sender: new BinaryChunkSender({ maxBytes: SYNTHESIS_OUTPUT_MAX_BYTES }),
    pendingAck: null,
  };
}

/**
 * Send bytes and wait until the page consumes/acknowledges every public
 * audio_delta. Callers mark the final non-empty bytes with done: true.
 * @param {string} streamId
 * @param {Uint8Array} bytes
 * @param {{ done?: boolean }} [options]
 */
async function sendSynthesisBytes(streamId, bytes, options = {}) {
  const entry = activeStreams.get(streamId);
  const transfer = entry?.downloadTransfer;
  if (!entry || !transfer || entry.controller.signal.aborted) {
    throw inferenceError("aborted", "Request aborted");
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    throw inferenceError(
      "provider_error",
      "Synthesis returned an empty binary chunk."
    );
  }

  for (let offset = 0; offset < bytes.byteLength; ) {
    const end = Math.min(
      bytes.byteLength,
      offset + transfer.sender.chunkBytes
    );
    const final = end === bytes.byteLength && options.done === true;
    const part = bytes.subarray(offset, end);
    let packet;
    try {
      packet = transfer.sender.beginChunk(part.byteLength, { done: final });
    } catch (err) {
      throw inferenceError(
        "provider_error",
        err instanceof Error ? err.message : "Binary output limit exceeded."
      );
    }
    await new Promise((resolve, reject) => {
      transfer.pendingAck = {
        sequence: packet.sequence,
        resolve,
        reject,
      };
      try {
        entry.port.postMessage({
          type: "binary-data",
          streamId,
          sequence: packet.sequence,
          data: encodeRuntimeBase64(part),
        });
      } catch {
        transfer.pendingAck = null;
        reject(inferenceError("aborted", "Binary output disconnected."));
      }
    });
    offset = end;
  }
}

/**
 * @param {any} entry
 * @param {any} message
 */
function handleBinaryAck(entry, message) {
  const transfer = entry.downloadTransfer;
  const pending = transfer?.pendingAck;
  if (!transfer || !pending || message.sequence !== pending.sequence) {
    const streamId = entry.streamId;
    if (streamId) abortStream(streamId, "Invalid binary acknowledgement");
    return;
  }
  try {
    transfer.sender.acknowledge(message.sequence);
    transfer.pendingAck = null;
    pending.resolve();
  } catch {
    const streamId = entry.streamId;
    if (streamId) abortStream(streamId, "Invalid binary acknowledgement");
  }
}

/**
 * @param {any} entry
 * @param {Error} error
 */
function failUpload(entry, error) {
  const transfer = entry.uploadTransfer;
  if (!transfer) return;
  transfer.receiver.abort();
  transfer.chunks.length = 0;
  delete entry.uploadTransfer;
  transfer.reject(error);
}

/**
 * @param {any} entry
 * @param {string} reason
 */
function cleanupBinaryTransfers(entry, reason) {
  if (entry.uploadTransfer) {
    failUpload(entry, inferenceError("aborted", reason));
  }
  if (entry.downloadTransfer) {
    const transfer = entry.downloadTransfer;
    transfer.sender.abort();
    const pending = transfer.pendingAck;
    transfer.pendingAck = null;
    delete entry.downloadTransfer;
    pending?.reject(inferenceError("aborted", reason));
  }
}

/**
 * Send a stream message to the page port, translating synchronous disconnect
 * errors into an abort so Activity logs record `aborted` instead of `provider_error`.
 * @param {any} entry
 * @param {any} message
 */
function postStreamMessage(entry, message) {
  if (!entry?.port) {
    throw inferenceError("aborted", "Port disconnected");
  }
  try {
    entry.port.postMessage(message);
  } catch {
    try {
      entry.controller.abort();
    } catch {
      // ignore
    }
    throw inferenceError("aborted", "Port disconnected");
  }
}

/**
 * @param {string} code
 * @param {string} message
 */
function inferenceError(code, message) {
  const error = new Error(message);
  error.name = "InferenceError";
  /** @type {any} */ (error).code = code;
  return error;
}

/** Decision calls have no binary transfer or partial answer stream. */
async function handleDecideStart({
  streamId,
  port,
  origin,
  request,
  controller,
}) {
  let settings = await getSettings();
  const capable = filterProvidersForMethod(await listAllProviders(), "decide");
  const storedDefault = settings.operationDefaults.decide;
  if (
    storedDefault &&
    !capable.some((provider) => provider.id === storedDefault.providerId)
  ) {
    throw inferenceError(
      "unavailable",
      "The selected provider does not support decisions."
    );
  }
  const preferred =
    capable.find((provider) => provider.id === storedDefault?.providerId) ||
    capable.find((provider) => provider.id === "openrouter") ||
    capable[0];
  if (!preferred)
    throw inferenceError("unavailable", "No provider supports decisions.");
  postStreamMessage(activeStreams.get(streamId), { type: "started", streamId });
  const attachmentSummaries = await validateDecisionImages(request.attachments, { signal: controller.signal });
  if (controller.signal.aborted || !activeStreams.has(streamId)) return streamId;
  const permission = await ensureOperationPermission({
    requestId: streamId,
    signal: controller.signal,
    sourceTab: port.sender?.tab,
    origin,
    method: "decide",
    preferredProviderId: preferred.id,
    preferredModel: storedDefault?.model || preferred.decisions.defaultModel,
    ...decisionApprovalPreview(request),
    ...(attachmentSummaries.length ? { attachmentSummaries } : {}),
  });
  let entry = activeStreams.get(streamId);
  if (!entry || controller.signal.aborted) return streamId;
  if (entry.portDisconnected) {
    entry = await waitForPortRebind(streamId, Infinity, {
      abortOnTimeout: permission.allowed,
    });
    if (controller.signal.aborted) return streamId;
    if (!entry) {
      if (!permission.allowed && activeStreams.has(streamId)) {
        throw inferenceError(
          permission.code || "permission_denied",
          permission.message || "Permission denied by user."
        );
      }
      return streamId;
    }
  }
  if (!permission.allowed)
    throw inferenceError(
      permission.code || "permission_denied",
      permission.message || "Permission denied by user."
    );
  markStreamStreaming(entry, {
    providerId: permission.providerId,
    model: permission.model || "",
  });
  settings = await getSettings();
  const provider = await getProviderAsync(permission.providerId);
  if (!providerSupportsMethod(provider, "decide"))
    throw inferenceError(
      "unavailable",
      "The selected provider does not support decisions."
    );
  entry.providerId = provider.id;
  entry.providerLabel = provider.label;
  if (
    provider.requiresApiKey &&
    !hasStoredApiKey(settings.apiKeys[provider.id])
  )
    throw inferenceError(
      "unavailable",
      `${provider.label} API key not configured. Open Inference Bridge Options to add it.`
    );
  if (!(await hasBuiltInHostPermission(provider.id)))
    throw inferenceError(
      "unavailable",
      revokedHostAccessMessage(provider.label)
    );
  assertDecisionQuestionLimit(provider.label, provider.decisions.maxQuestions, request.questions);
  await provider.preflightDecide?.({
    model: permission.model, state: request.state, questions: request.questions,
    ...(request.attachments !== undefined ? { attachments: request.attachments } : {}),
    signal: controller.signal,
  });
  const models = await resolveProviderModels(provider, {
    method: "decide",
    apiKey: settings.apiKeys[provider.id],
    signal: controller.signal,
  });
  if (!models.some((model) => model.id === permission.model)) {
    throw inferenceError(
      "unavailable",
      provider.id === "ollama"
        ? "No matching installed decision model. Use Ollama 0.35+, run ollama pull nimble, then choose it in Options."
        : `Choose a model from the ${provider.label} Decisions catalog.`
    );
  }
  assertDecisionMediaSupported(provider, request.attachments, models.find((model) => model.id === permission.model));
  if (controller.signal.aborted || !activeStreams.has(streamId))
    return streamId;
  postStreamMessage(entry, { type: "chunk", chunk: { type: "accepted" } });
  const result = await provider.decide({
    apiKey: settings.apiKeys[provider.id],
    model: permission.model,
    state: request.state,
    questions: request.questions,
    ...(request.attachments !== undefined ? { attachments: request.attachments } : {}),
    signal: controller.signal,
  });
  if (controller.signal.aborted || !activeStreams.has(streamId))
    return streamId;
  postStreamMessage(entry, { type: "chunk", chunk: { type: "done", ...result } });
  recordStreamActivity(entry, {
    outcome: "ok",
    model: result.model || permission.model,
    usage: result.usage,
  });
  removeActiveStream(streamId);
  return streamId;
}

/**
 * @param {{
 *   streamId: string,
 *   port: chrome.runtime.Port,
 *   origin: string,
 *   request: any,
 *   controller: AbortController,
 * }} args
 */
async function handleSpeechStart({
  streamId,
  port,
  origin,
  request,
  controller,
}) {
  let settings = await getSettings();
  const method = request.method;
  const capabilityRequest =
    method === "transcribe"
      ? { mediaType: request.media.mediaType }
      : { mediaType: request.output.mediaType };
  const capable = filterProvidersForMethod(
    await listAllProviders(),
    method,
    capabilityRequest
  );
  if (capable.length === 0) {
    throw inferenceError(
      "unavailable",
      method === "transcribe"
        ? `No configured provider can transcribe ${request.media.mediaType}.`
        : `No configured provider supports ${request.output.mediaType} speech synthesis.`
    );
  }

  const storedDefault = settings.operationDefaults[method];
  const preferred =
    capable.find((provider) => provider.id === storedDefault?.providerId) ||
    capable[0];
  const descriptor =
    method === "transcribe" ? preferred.transcription : preferred.synthesis;
  const preferredModel =
    storedDefault?.providerId === preferred.id
      ? storedDefault.model
      : descriptor.defaultModel;
  const preferredVoice =
    method === "synthesize"
      ? storedDefault?.providerId === preferred.id
        ? storedDefault.voice
        : descriptor.defaultVoice
      : undefined;

  // Source bytes remain in the page. Announce the stream before opening UI so
  // the injector can bind its source and survive approval-phase rebind.
  postStreamMessage(activeStreams.get(streamId), { type: "started", streamId });
  const permission = await ensureSpeechPermission({
    requestId: streamId,
    signal: controller.signal,
    sourceTab: port.sender?.tab,
    origin,
    method,
    preferredProviderId: preferred.id,
    preferredModel,
    ...(preferredVoice ? { preferredVoice } : {}),
    ...(method === "transcribe"
      ? {
          mediaType: request.media.mediaType,
          byteLength: request.media.byteLength,
        }
      : { text: request.text, mediaType: request.output.mediaType }),
  });

  let entry = activeStreams.get(streamId);
  if (!entry || controller.signal.aborted) return streamId;
  if (entry.portDisconnected) {
    entry = await waitForPortRebind(streamId, Infinity, {
      abortOnTimeout: permission.allowed,
    });
    if (controller.signal.aborted) {
      removeActiveStream(streamId);
      return streamId;
    }
    if (!entry) {
      if (!permission.allowed && activeStreams.has(streamId)) {
        throw inferenceError(
          permission.code || "permission_denied",
          permission.message || "Permission denied by user."
        );
      }
      removeActiveStream(streamId);
      return streamId;
    }
  }
  if (!permission.allowed) {
    throw inferenceError(
      permission.code || "permission_denied",
      permission.message || "Permission denied by user."
    );
  }

  markStreamStreaming(entry, {
    providerId: permission.providerId,
    model: permission.model || "",
  });
  settings = await getSettings();
  const provider = await getProviderAsync(permission.providerId);
  if (
    !provider ||
    !providerSupportsMethod(provider, method, capabilityRequest)
  ) {
    throw inferenceError(
      "unavailable",
      `The selected provider no longer supports ${method}.`
    );
  }
  entry.providerId = provider.id;
  entry.providerLabel = provider.label;
  if (provider.requiresApiKey && !hasStoredApiKey(settings.apiKeys[provider.id])) {
    throw inferenceError(
      "unavailable",
      `${provider.label} API key not configured. Open Inference Bridge Options to add it.`
    );
  }
  if (!(await hasBuiltInHostPermission(provider.id))) {
    throw inferenceError(
      "unavailable",
      revokedHostAccessMessage(provider.label)
    );
  }
  const model = permission.model;
  if (!model) {
    throw inferenceError(
      "unavailable",
      `No model is selected for ${provider.label} ${method}.`
    );
  }
  entry.model = model;
  const operationModels = await resolveProviderModels(provider, {
    method,
    apiKey: settings.apiKeys[provider.id],
    signal: controller.signal,
  });
  if (
    (operationModels.length > 0 || provider.id === "gemini" || provider.id === "ollama-cloud") &&
    !operationModels.some((candidate) => candidate.id === model)
  ) {
    throw inferenceError(
      "unavailable",
      `${provider.label} ${method} model is unavailable: ${model}.`
    );
  }
  if (method === "transcribe") {
    if (request.language !== undefined) {
      provider.transcription.validateLanguageHint?.(request.language);
    }
    const mediaTypes = await resolveTranscriptionMediaTypes(provider, {
      model,
      apiKey: settings.apiKeys[provider.id],
      signal: controller.signal,
    });
    if (!mediaTypes.includes(request.media.mediaType)) {
      throw inferenceError(
        "unavailable",
        `${provider.label} cannot transcribe ${request.media.mediaType} without conversion; choose a compatible provider or file.`
      );
    }
    if (
      provider.transcription.maxInputBytes &&
      request.media.byteLength > provider.transcription.maxInputBytes
    ) {
      throw inferenceError(
        "invalid_request",
        `${provider.label} transcription input exceeds its byte limit.`
      );
    }
  } else {
    const voices = await resolveProviderVoices(provider, {
      model,
      apiKey: settings.apiKeys[provider.id],
      signal: controller.signal,
    });
    if (
      !permission.voice ||
      !provider.synthesis.outputMediaTypes.includes(request.output.mediaType) ||
      !voices.some((candidate) => candidate.id === permission.voice)
    ) {
      throw inferenceError(
        "unavailable",
        `${provider.label} has no compatible synthesis voice or output format.`
      );
    }
  }

  postStreamMessage(entry, {
    type: "chunk",
    chunk: { type: "accepted" },
  });

  let speechResult;
  if (method === "transcribe") {
    const audio = await receiveTranscriptionBlob(streamId, {
      byteLength: request.media.byteLength,
      mediaType: request.media.mediaType,
    });
    let emitted = "";
    let emittedDelta = false;
    const result = await provider.transcribe({
      apiKey: settings.apiKeys[provider.id],
      model,
      audio: {
        data: audio,
        mediaType: request.media.mediaType,
        byteLength: request.media.byteLength,
      },
      ...(request.language ? { language: request.language } : {}),
      signal: controller.signal,
      onDelta: async (content) => {
        if (controller.signal.aborted || typeof content !== "string" || !content) return;
        emittedDelta = true;
        emitted += content;
        postStreamMessage(entry, {
          type: "chunk",
          chunk: { type: "delta", content },
        });
      },
    });
    if (emittedDelta && emitted !== result.transcript.text) {
      throw inferenceError(
        "provider_error",
        `${provider.label} transcription deltas did not match the final transcript.`
      );
    }
    speechResult = result;
    postStreamMessage(entry, {
      type: "chunk",
      chunk: {
        type: "done",
        model: result.model,
        transcript: result.transcript,
        ...(result.usage ? { usage: result.usage } : {}),
      },
    });
  } else {
    beginSynthesisTransfer(streamId);
    let pendingAudio = null;
    let producedBytes = 0;
    const result = await provider.synthesize({
      apiKey: settings.apiKeys[provider.id],
      model,
      voice: permission.voice,
      text: request.text,
      mediaType: request.output.mediaType,
      signal: controller.signal,
      onAudioDelta: async (data) => {
        if (!(data instanceof Uint8Array) || data.byteLength === 0) {
          throw inferenceError(
            "provider_error",
            "Synthesis returned invalid audio bytes."
          );
        }
        producedBytes += data.byteLength;
        if (producedBytes > SYNTHESIS_OUTPUT_MAX_BYTES) {
          throw inferenceError(
            "provider_error",
            "Synthesis exceeds the output byte limit."
          );
        }
        if (pendingAudio) {
          await sendSynthesisBytes(streamId, pendingAudio);
        }
        // Copy because ReadableStream implementations may reuse backing memory.
        pendingAudio = data.slice();
      },
    });
    if (!pendingAudio) {
      throw inferenceError(
        "provider_error",
        `${provider.label} returned no synthesis audio.`
      );
    }
    if (
      result.audio?.mediaType !== request.output.mediaType ||
      !Number.isSafeInteger(result.audio?.byteLength) ||
      result.audio.byteLength !== producedBytes
    ) {
      throw inferenceError(
        "provider_error",
        `${provider.label} synthesis format or byte length did not match the request and streamed audio.`
      );
    }
    await sendSynthesisBytes(streamId, pendingAudio, { done: true });
    const sentBytes = entry.downloadTransfer.sender.totalBytes;
    if (sentBytes !== result.audio.byteLength) {
      throw inferenceError(
        "provider_error",
        `${provider.label} synthesis byte length did not match streamed audio.`
      );
    }
    speechResult = result;
    postStreamMessage(entry, {
      type: "chunk",
      chunk: {
        type: "done",
        model: result.model,
        audio: result.audio,
        ...(result.usage ? { usage: result.usage } : {}),
      },
    });
  }

  recordStreamActivity(entry, {
    outcome: "ok",
    model: speechResult?.model || model,
    usage: speechResult?.usage,
  });
  cleanupBinaryTransfers(entry, "Request finished");
  removeActiveStream(streamId);
  return streamId;
}

/**
 * @param {chrome.runtime.Port} port
 * @param {any} msg
 * @param {(id: string) => void} onStreamId
 * @returns {Promise<string | null>}
 */
async function handleStart(port, msg, onStreamId) {
  const streamId = nextStreamId();
  const controller = new AbortController();
  const tabId = port.sender?.tab?.id;

  const streamEntry = {
    port,
    controller,
    streamId,
    tabId,
    phase: /** @type {StreamPhase} */ ("awaiting_permission"),
    origin: "",
    method: "",
    providerId: "",
    providerLabel: "",
    model: "",
    logged: false,
    announced: false,
  };
  activeStreams.set(streamId, streamEntry);
  onStreamId(streamId);

  /**
   * @param {string} code
   * @param {string} message
   */
  const sendError = (code, message) => {
    const entry = activeStreams.get(streamId);
    const target = entry?.port || port;
    try {
      target.postMessage({
        type: "error",
        error: serializeInferenceError(code, message),
      });
    } catch {
      // ignore
    }
  };

  try {
    const origin = typeof msg.origin === "string" ? msg.origin : "";
    const pageUrl = typeof msg.pageUrl === "string" ? msg.pageUrl : "";
    if (!isValidOrigin(origin)) {
      sendError("invalid_request", "Invalid origin.");
      removeActiveStream(streamId);
      return null;
    }
    streamEntry.origin = origin;

    if (pageUrl && !isPageSecureContext(pageUrl)) {
      streamEntry.method = inferActivityMethod(msg.request);
      recordStreamActivity(streamEntry, {
        outcome: "error",
        errorCode: "unavailable",
      });
      sendError(
        "unavailable",
        "window.inference is only available in a secure context."
      );
      removeActiveStream(streamId);
      return null;
    }

    const validated =
      msg.experimental === true
        ? validateExperimentalInferenceRequest(msg.request)
        : validateInferenceRequest(msg.request);
    if (!validated.ok) {
      streamEntry.method = inferActivityMethod(msg.request);
      recordStreamActivity(streamEntry, {
        outcome: "error",
        errorCode: "invalid_request",
      });
      sendError("invalid_request", validated.message);
      removeActiveStream(streamId);
      return null;
    }
    streamEntry.method = validated.value.method;
    if (validated.value.method === "decide") {
      return await handleDecideStart({
        streamId, port, origin, request: validated.value, controller,
      });
    }
    if (validated.value.method !== "chat") {
      return await handleSpeechStart({
        streamId,
        port,
        origin,
        request: validated.value,
        controller,
      });
    }

    // Acknowledge so the page can attach stream listeners before permission UI.
    // Do not set announced here — wait for started-ack so a disconnect in the
    // delivery gap aborts instead of orphaning an approval the page cannot rebind.
    postStreamMessage(streamEntry, { type: "started", streamId });

    const permission = await ensurePermission({
      signal: controller.signal,
      sourceTab: port.sender?.tab,
      requestId: streamId,
      origin,
      messages: validated.value.messages,
      ...(validated.value.tools ? { tools: validated.value.tools } : {}),
      ...(validated.value.toolChoice !== undefined
        ? { toolChoice: validated.value.toolChoice }
        : {}),
      ...(validated.value.output ? { output: validated.value.output } : {}),
    });

    // Aborted while the permission prompt was open (tab closed / explicit abort).
    let entry = activeStreams.get(streamId);
    if (!entry || controller.signal.aborted) {
      return streamId;
    }

    // Inference port may have dropped briefly; wait for content-script rebind
    // so Approve or Deny deliver on a live port. The content script retries
    // rebind every few seconds while still awaiting an outcome — a short
    // timeout would post permission_denied (or continue after Approve) to a
    // stale port and the page would only see a generic disconnect.
    // After a deny/timeout, do not abort as "did not reconnect" if rebind
    // never comes — prefer permission_denied on the last known port.
    if (entry.portDisconnected) {
      entry = await waitForPortRebind(streamId, Infinity, {
        abortOnTimeout: permission.allowed,
      });
      if (controller.signal.aborted) {
        removeActiveStream(streamId);
        return streamId;
      }
      if (!entry) {
        if (!permission.allowed && activeStreams.has(streamId)) {
          throwInference(
            permission.code || "permission_denied",
            permission.message || "Permission denied by user."
          );
        }
        removeActiveStream(streamId);
        return streamId;
      }
    }

    if (!permission.allowed) {
      // allow_once/always can still fail post-approval (missing compat host
      // access, deleted provider) with an explicit code/message — do not
      // misreport those as a user Deny.
      throwInference(
        permission.code || "permission_denied",
        permission.message || "Permission denied by user."
      );
    }

    markStreamStreaming(entry, {
      providerId: permission.providerId,
      model: permission.model || "",
    });

    const settings = await getSettings();
    const provider = await getProviderAsync(permission.providerId);
    if (!provider) {
      throwInference(
        "unavailable",
        `Unknown provider "${permission.providerId}". Open the Inference Bridge options and update this site's grant.`
      );
    }
    entry.providerId = provider.id;
    entry.providerLabel = provider.label;

    if (provider.requiresApiKey && !hasStoredApiKey(settings.apiKeys[provider.id])) {
      throwInference(
        "unavailable",
        `${provider.label} API key not configured. Open the Inference Bridge options to add your key.`
      );
    }

    if (!(await hasBuiltInHostPermission(provider.id))) {
      throwInference(
        "unavailable",
        revokedHostAccessMessage(provider.label)
      );
    }

    // A saved grant can outlive or differ from the global default provider.
    // Never use settings.defaultModel here: it may name a model belonging to
    // another provider.
    const model =
      permission.model ||
      (provider.id === "on-device" ? ON_DEVICE_MODEL_ID : provider.defaultModel);
    if (!model) {
      if (provider.id === "ollama") {
        throwInference(
          "unavailable",
          "No Ollama model selected. Start Ollama, pull a model (e.g. ollama pull gemma4), then choose it in the extension."
        );
      }
      if (provider.id === "openrouter") {
        throwInference(
          "unavailable",
          "No OpenRouter model selected. Choose a model in the extension Options or approval dialog."
        );
      }
      if (provider.id === "on-device") {
        throwInference(
          "unavailable",
          "Install the on-device model in Inference Bridge Options before using this provider."
        );
      }
      throwInference("unavailable", "No model selected for this provider.");
    }
    entry.model = model;

    // Read after permission so settings changed while approval was open apply
    // to this request too. The override is never part of a permission grant.
    const options = applyChatReasoningEffort(
      validated.value.options,
      settings.chatReasoningEffort,
      settings.originChatReasoningEfforts[origin]
    );
    // Provider-specific message-shape checks (e.g. Anthropic rejects
    // assistant-first threads) must fail here, before `accepted` is sent.
    provider.preflightMessages?.(validated.value.messages);
    await provider.preflightChat?.({
      ...validated.value, options, model, origin, apiKey: settings.apiKeys[provider.id], signal: controller.signal,
    });

    // SPEC: exactly one accepted chunk after permission/preflight, before provider work.
    postStreamMessage(entry, {
      type: "chunk",
      chunk: { type: "accepted" },
    });

    const result = await provider.streamChat({
      apiKey: settings.apiKeys[provider.id],
      origin,
      model,
      messages: validated.value.messages,
      ...(validated.value.tools ? { tools: validated.value.tools } : {}),
      ...(validated.value.toolChoice !== undefined
        ? { toolChoice: validated.value.toolChoice }
        : {}),
      ...(options ? { options } : {}),
      ...(validated.value.output ? { output: validated.value.output } : {}),
      signal: controller.signal,
      onDelta: (content) => {
        if (controller.signal.aborted) return;
        try {
          entry.port.postMessage({
            type: "chunk",
            chunk: { type: "delta", content },
          });
        } catch {
          controller.abort();
        }
      },
      onReasoningDelta: (content) => {
        if (controller.signal.aborted) return;
        try {
          entry.port.postMessage({
            type: "chunk",
            chunk: { type: "reasoning_delta", content },
          });
        } catch {
          controller.abort();
        }
      },
    });

    if (controller.signal.aborted) {
      throwInference("aborted", "Request aborted");
    }

    // Still tracked? Port may have already aborted/cleaned up.
    if (!activeStreams.has(streamId)) {
      return streamId;
    }

    postStreamMessage(entry, {
      type: "chunk",
      chunk: {
        type: "done",
        model: result.model,
        message: result.message,
        usage: result.usage,
      },
    });
    recordStreamActivity(entry, {
      outcome: "ok",
      model: result.model || model,
      usage: result.usage,
    });
    cleanupBinaryTransfers(entry, "Request finished");
    removeActiveStream(streamId);
    return streamId;
  } catch (err) {
    const code =
      /** @type {any} */ (err)?.code ||
      (controller.signal.aborted || err?.name === "AbortError"
        ? "aborted"
        : "provider_error");
    const message = err instanceof Error ? err.message : "Inference failed";
    const outcome =
      code === "permission_denied"
        ? "denied"
        : code === "aborted"
          ? "aborted"
          : "error";
    const entry = activeStreams.get(streamId) || streamEntry;
    recordStreamActivity(entry, { outcome, errorCode: code });
    if (activeStreams.has(streamId)) {
      sendError(code, message);
    }
    cancelApproval(streamId);
    if (activeStreams.has(streamId)) {
      cleanupBinaryTransfers(activeStreams.get(streamId), message);
    }
    removeActiveStream(streamId);
    return streamId;
  } finally {
    removeActiveStream(streamId);
  }
}

/**
 * @param {string} streamId
 * @param {string} reason
 */
function abortStream(streamId, reason) {
  const entry = activeStreams.get(streamId);
  cancelApproval(streamId);
  if (!entry) return;

  recordStreamActivity(entry, { outcome: "aborted", errorCode: "aborted" });
  cleanupBinaryTransfers(entry, reason);
  removeActiveStream(streamId);
  try {
    entry.controller.abort();
  } catch {
    // ignore
  }
  try {
    entry.port.postMessage({
      type: "error",
      error: serializeInferenceError("aborted", reason),
    });
  } catch {
    // ignore
  }
}

/**
 * Wait until the content script rebinds the inference port after a disconnect
 * during the approval wait, or until timeout / stream removal / abort.
 * @param {string} streamId
 * @param {number} timeoutMs Use Infinity to wait until rebind or abort.
 *   Firefox/Safari clamp Infinity to BOUNDED_REBIND_TIMEOUT_MS so a dead
 *   event page cannot orphan the stream forever.
 * @param {{ abortOnTimeout?: boolean }} [options]
 *   When abortOnTimeout is false (deny path), return null without posting
 *   "did not reconnect" so the caller can surface permission_denied instead.
 * @returns {Promise<{
 *   port: chrome.runtime.Port,
 *   controller: AbortController,
 *   tabId?: number,
 *   phase: StreamPhase,
 *   portDisconnected?: boolean,
 *   announced?: boolean,
 * } | null>}
 */
async function waitForPortRebind(streamId, timeoutMs, options = {}) {
  const abortOnTimeout = options.abortOnTimeout !== false;
  if (isFirefoxBuild() || isSafariBuild()) {
    timeoutMs = Math.min(timeoutMs, BOUNDED_REBIND_TIMEOUT_MS);
  }
  const deadline = Number.isFinite(timeoutMs)
    ? Date.now() + timeoutMs
    : Infinity;
  while (Date.now() < deadline) {
    const entry = activeStreams.get(streamId);
    if (!entry || entry.controller.signal.aborted) return null;
    if (!entry.portDisconnected) return entry;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const entry = activeStreams.get(streamId);
  if (!entry || entry.controller.signal.aborted) return null;
  if (entry.portDisconnected) {
    if (abortOnTimeout) {
      abortStream(streamId, "The requesting tab did not reconnect.");
    }
    return null;
  }
  return entry;
}

/**
 * @param {string} pageUrl
 */
function isPageSecureContext(pageUrl) {
  try {
    const url = new URL(pageUrl);
    if (url.protocol === "https:") return true;
    if (url.protocol === "http:") {
      return (
        url.hostname === "localhost" ||
        url.hostname === "127.0.0.1" ||
        url.hostname === "[::1]"
      );
    }
    return false;
  } catch {
    return false;
  }
}
