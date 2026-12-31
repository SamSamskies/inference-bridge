import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import { DEFAULT_ACTION_TITLE } from "../src/action-badge.js";

const origin = "https://app.example";
const chatRoute = { providerId: "openai", model: "gpt-5-nano" };
const decideRoute = { providerId: "openai", model: "gpt-6-luna" };
const speechRoutes = {
  transcribe: { providerId: "openai", model: "gpt-4o-mini-transcribe" },
  synthesize: { providerId: "openai", model: "tts-1", voice: "alloy" },
};

function event() {
  const listeners = [];
  return {
    addListener: (fn) => listeners.push(fn),
    removeListener: (fn) => {
      const idx = listeners.indexOf(fn);
      if (idx >= 0) listeners.splice(idx, 1);
    },
    emit: (...args) => listeners.forEach((fn) => fn(...args)),
  };
}

let mock;
let ports;
let storage;
let permissions;

async function setup({ firefox = false } = {}) {
  vi.resetModules();
  mock = installChromeMock();
  if (firefox) mock.setManifest({ browser_specific_settings: { gecko: {} } });
  else chrome.storage.local.setAccessLevel = vi.fn(async () => {});

  chrome.runtime.id = "test-id";
  chrome.runtime.onConnect = event();
  chrome.runtime.onMessage = event();
  chrome.runtime.onInstalled = event();
  chrome.runtime.openOptionsPage = vi.fn();
  chrome.contextMenus = { removeAll: vi.fn(async () => {}), create: vi.fn(), onClicked: event() };
  chrome.permissions = { contains: vi.fn(async () => true), onRemoved: event() };
  chrome.windows.onRemoved = event();
  chrome.tabs = {
    onRemoved: event(),
    onUpdated: event(),
    remove: vi.fn(async () => {}),
  };
  chrome.action = {
    onClicked: event(),
    setBadgeText: vi.fn(async () => {}),
    setBadgeBackgroundColor: vi.fn(async () => {}),
    setBadgeTextColor: vi.fn(async () => {}),
    setTitle: vi.fn(async () => {}),
  };

  ports = [];
  storage = await import("../src/storage.js");
  permissions = await import("../src/permissions.js");
  await import("../background/service-worker.js");

  await storage.saveSettings({
    apiKeys: { openai: "test-key" },
    defaultProviderId: chatRoute.providerId,
    defaultModel: chatRoute.model,
    operationDefaults: {
      decide: decideRoute,
      transcribe: speechRoutes.transcribe,
      synthesize: speechRoutes.synthesize,
    },
  });
}

function startRequest(request, { tabId = 1, requestOrigin = origin, transfer = true } = {}) {
  const port = {
    name: "ipa-inference",
    sender: { tab: { id: tabId } },
    onMessage: event(),
    onDisconnect: event(),
    messages: [],
    postMessage(message) {
      this.messages.push(message);
      if (message.type === "started") {
        this.streamId = message.streamId;
        this.onMessage.emit({ type: "started-ack", streamId: this.streamId });
      }
      if (!transfer) return;
      if (message.type === "binary-pull") {
        this.onMessage.emit({
          type: "binary-chunk",
          streamId: this.streamId,
          sequence: message.sequence,
          byteLength: 3,
          done: true,
          data: btoa(String.fromCharCode(4, 5, 6)),
        });
      }
      if (message.type === "binary-data") {
        this.onMessage.emit({ type: "binary-ack", streamId: this.streamId, sequence: message.sequence });
      }
    },
  };
  ports.push(port);
  chrome.runtime.onConnect.emit(port);
  port.onMessage.emit({
    type: "start",
    origin: requestOrigin,
    pageUrl: `${requestOrigin}/`,
    request,
  });
  return port;
}

async function waitForDone(port) {
  await vi.waitFor(() =>
    expect(port.messages.some((m) => m.type === "error" || m.chunk?.type === "done")).toBe(true),
  );
}

beforeEach(async () => {
  await setup();
});

afterEach(() => {
  for (const port of ports) port.onDisconnect.emit();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("toolbar active-request badge routing", () => {
  it("resets the toolbar badge on startup and stays idle during approval", async () => {
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ text: "" }));
    expect(chrome.action.setTitle).toHaveBeenCalledWith({ title: DEFAULT_ACTION_TITLE });

    const port = startRequest({
      method: "chat",
      messages: [{ role: "user", content: "hello" }],
    });
    await vi.waitFor(() => expect(permissions.getPendingApproval(port.streamId)).not.toBeNull());
    expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(1);

    await permissions.resolveApproval(port.streamId, { decision: "deny", ...chatRoute });
    await waitForDone(port);
    expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(1);
  });

  it("tracks 0 -> · -> 2 -> · -> '' badge transitions for concurrent requests", async () => {
    await storage.grantOriginAlways(origin, chatRoute);
    const resolvers = [];
    vi.stubGlobal("fetch", vi.fn((_url, init) => {
      return new Promise((resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        resolvers.push(() =>
          resolve(new Response(
            'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n',
            { headers: { "Content-Type": "text/event-stream" } },
          )),
        );
      });
    }));

    const p1 = startRequest({ method: "chat", messages: [{ role: "user", content: "one" }] }, { tabId: 1 });
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" }));

    const p2 = startRequest({ method: "chat", messages: [{ role: "user", content: "two" }] }, { tabId: 2 });
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "2" }));

    chrome.action.onClicked.emit();
    expect(chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1);

    resolvers[0]();
    await waitForDone(p1);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" }));

    resolvers[1]();
    await waitForDone(p2);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));
  });

  it("clears the badge on page abort, provider error, tab close, and tab navigation", async () => {
    await storage.grantOriginAlways(origin, chatRoute);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("unauthorized", { status: 401 })));
    const errPort = startRequest({ method: "chat", messages: [{ role: "user", content: "hi" }] }, { tabId: 10 });
    await waitForDone(errPort);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));

    vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })));

    const abortPort = startRequest({ method: "chat", messages: [{ role: "user", content: "hi" }] }, { tabId: 15 });
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" }));
    abortPort.onMessage.emit({ type: "abort", streamId: abortPort.streamId });
    await waitForDone(abortPort);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));

    const closePort = startRequest({ method: "chat", messages: [{ role: "user", content: "hi" }] }, { tabId: 20 });
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" }));
    chrome.tabs.onRemoved.emit(20);
    await waitForDone(closePort);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));

    const navPort = startRequest({ method: "chat", messages: [{ role: "user", content: "hi" }] }, { tabId: 30 });
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" }));
    chrome.tabs.onUpdated.emit(30, { status: "loading" });
    await waitForDone(navPort);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));
  });

  it("clears the badge after decide, transcribe, synthesize, and Firefox host revocation", async () => {
    await storage.grantOriginOperationAlways(origin, "decide", decideRoute);
    await storage.grantOriginOperationAlways(origin, "transcribe", speechRoutes.transcribe);
    await storage.grantOriginOperationAlways(origin, "synthesize", speechRoutes.synthesize);

    vi.stubGlobal("fetch", vi.fn(async (url) => {
      if (url.endsWith("/decisions")) {
        return Response.json({
          model: "gpt-6-luna",
          answers: [{ type: "predicate", name: "ok", probability: 0.8 }],
        });
      }
      if (url.endsWith("/audio/transcriptions")) {
        return Response.json({ text: "hello" });
      }
      if (url.endsWith("/audio/speech")) {
        return new Response(Uint8Array.from([1, 2, 3]), {
          headers: { "Content-Type": "audio/mpeg" },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    const decidePort = startRequest({
      method: "decide",
      state: "s",
      questions: { ok: { type: "noul", instructions: "ok?" } },
    });
    await waitForDone(decidePort);

    const transcribePort = startRequest({
      method: "transcribe",
      media: { sourceId: "audio-1", mediaType: "audio/wav", byteLength: 3 },
    });
    await waitForDone(transcribePort);

    const synthesizePort = startRequest({
      method: "synthesize",
      text: "hello",
    });
    await waitForDone(synthesizePort);

    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));

    await setup({ firefox: true });
    await storage.grantOriginAlways(origin, chatRoute);
    vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })));

    const port = startRequest({ method: "chat", messages: [{ role: "user", content: "hi" }] });
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" }));
    chrome.permissions.onRemoved.emit({ origins: ["https://api.openai.com/*"] });
    await waitForDone(port);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));
  });

  it("clears the badge cleanly when port.postMessage throws synchronously on disconnect", async () => {
    await storage.grantOriginAlways(origin, chatRoute);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n',
      { headers: { "Content-Type": "text/event-stream" } },
    )));

    let threw = false;
    const port = {
      name: "ipa-inference",
      sender: { tab: { id: 50 } },
      onMessage: event(),
      onDisconnect: event(),
      messages: [],
      postMessage(message) {
        if (message.type === "chunk" && message.chunk?.type === "done") {
          threw = true;
          throw new Error("Attempting to use a disconnected port object");
        }
        this.messages.push(message);
        if (message.type === "started") {
          this.streamId = message.streamId;
          this.onMessage.emit({ type: "started-ack", streamId: this.streamId });
        }
      },
    };
    ports.push(port);
    chrome.runtime.onConnect.emit(port);
    port.onMessage.emit({
      type: "start",
      origin,
      pageUrl: `${origin}/`,
      request: { method: "chat", messages: [{ role: "user", content: "hi" }] },
    });

    await vi.waitFor(() => expect(threw).toBe(true));
    port.onDisconnect.emit();
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));
  });
});
