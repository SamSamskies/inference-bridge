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
let activityLog;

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
  activityLog = await import("../src/activity-log.js");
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

describe("activity tracking and toolbar badge routing", () => {
  it("resets the toolbar badge on startup and stays idle during approval", async () => {
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenCalledWith({ text: "" }));
    expect(chrome.action.setTitle).toHaveBeenCalledWith({ title: DEFAULT_ACTION_TITLE });

    const port = startRequest({
      method: "chat",
      messages: [{ role: "user", content: "secret approval prompt" }],
    });
    await vi.waitFor(() => expect(permissions.getPendingApproval(port.streamId)).not.toBeNull());

    // Only startup reset should have occurred — awaiting_permission must not light the badge.
    expect(chrome.action.setBadgeText).toHaveBeenCalledTimes(1);

    await permissions.resolveApproval(port.streamId, { decision: "deny", ...chatRoute });
    await waitForDone(port);
    await vi.waitFor(async () => expect(await activityLog.getActivityLog()).toHaveLength(1));
    const [entry] = await activityLog.getActivityLog();
    expect(entry).toMatchObject({
      origin,
      method: "chat",
      outcome: "denied",
      errorCode: "permission_denied",
    });
    expect(JSON.stringify(entry)).not.toContain("secret approval prompt");
  });

  it("tracks 0 -> 1 -> 2 -> 1 -> 0 badge transitions and logs usage without bodies", async () => {
    await storage.grantOriginAlways(origin, chatRoute);
    const resolvers = [];
    vi.stubGlobal("fetch", vi.fn((_url, init) => {
      return new Promise((resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        resolvers.push(() =>
          resolve(new Response(
            'data: {"model":"gpt-5-nano-2026","choices":[{"delta":{"content":"secret answer"}}]}\n\ndata: {"model":"gpt-5-nano-2026","choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7}}\n\ndata: [DONE]\n\n',
            { headers: { "Content-Type": "text/event-stream" } },
          )),
        );
      });
    }));

    const p1 = startRequest({ method: "chat", messages: [{ role: "user", content: "secret prompt 1" }] }, { tabId: 1 });
    await vi.waitFor(() => expect(resolvers).toHaveLength(1));
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" }));

    const p2 = startRequest({ method: "chat", messages: [{ role: "user", content: "secret prompt 2" }] }, { tabId: 2 });
    await vi.waitFor(() => expect(resolvers).toHaveLength(2));
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "2" }));

    // Clicking the toolbar icon always opens Options directly.
    chrome.action.onClicked.emit();
    expect(chrome.runtime.openOptionsPage).toHaveBeenCalledTimes(1);

    // Finish first request -> badge returns to single active pulse.
    resolvers[0]();
    await waitForDone(p1);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" }));

    // Finish second request -> badge clears.
    resolvers[1]();
    await waitForDone(p2);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));

    await vi.waitFor(async () => expect(await activityLog.getActivityLog()).toHaveLength(2));
    const entries = await activityLog.getActivityLog();
    expect(entries[0]).toMatchObject({
      origin,
      method: "chat",
      providerId: "openai",
      providerLabel: "OpenAI",
      model: "gpt-5-nano-2026",
      usage: { inputTokens: 11, outputTokens: 7 },
      outcome: "ok",
    });
    expect(JSON.stringify(entries)).not.toContain("secret prompt");
    expect(JSON.stringify(entries)).not.toContain("secret answer");
  });

  it("clears badge and logs aborted once on page abort", async () => {
    await storage.grantOriginAlways(origin, chatRoute);
    let aborted = false;
    vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => {
        aborted = true;
        reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
      });
    })));

    const port = startRequest({ method: "chat", messages: [{ role: "user", content: "hi" }] });
    await vi.waitFor(() => expect(port.streamId).toBeTruthy());
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" }));

    port.onMessage.emit({ type: "abort", streamId: port.streamId });
    await waitForDone(port);
    expect(aborted).toBe(true);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));
    await vi.waitFor(async () => expect(await activityLog.getActivityLog()).toHaveLength(1));

    const entries = await activityLog.getActivityLog();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ outcome: "aborted", errorCode: "aborted" });
  });

  it("clears badge and logs errors or aborts on provider error, tab close, and tab navigation", async () => {
    await storage.grantOriginAlways(origin, chatRoute);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("secret key sk-bad leaked", { status: 401 })));
    const errPort = startRequest({ method: "chat", messages: [{ role: "user", content: "hi" }] }, { tabId: 10 });
    await waitForDone(errPort);
    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));

    vi.stubGlobal("fetch", vi.fn((_url, init) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    })));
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

    await vi.waitFor(async () => expect(await activityLog.getActivityLog()).toHaveLength(3));
    const entries = await activityLog.getActivityLog();
    expect(entries.some((e) => e.outcome === "error")).toBe(true);
    expect(entries.filter((e) => e.outcome === "aborted")).toHaveLength(2);
    expect(JSON.stringify(entries)).not.toContain("sk-bad");
  });

  it("logs decide, transcribe, and synthesize metadata and usage", async () => {
    await storage.grantOriginOperationAlways(origin, "decide", decideRoute);
    await storage.grantOriginOperationAlways(origin, "transcribe", speechRoutes.transcribe);
    await storage.grantOriginOperationAlways(origin, "synthesize", speechRoutes.synthesize);

    vi.stubGlobal("fetch", vi.fn(async (url) => {
      if (url.endsWith("/decisions")) {
        return Response.json({
          model: "gpt-6-luna",
          answers: [{ type: "predicate", name: "ok", probability: 0.8 }],
          usage: { input_tokens: 9, output_tokens: 2 },
        });
      }
      if (url.endsWith("/audio/transcriptions")) {
        return Response.json({ text: "secret transcript", usage: { seconds: 3.2 } });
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
      state: "secret state",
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
      text: "secret speech text",
    });
    await waitForDone(synthesizePort);

    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));
    await vi.waitFor(async () => expect(await activityLog.getActivityLog()).toHaveLength(3));
    const entries = await activityLog.getActivityLog();
    const methods = new Set(entries.map((e) => e.method));
    expect(methods).toEqual(new Set(["decide", "transcribe", "synthesize"]));
    for (const entry of entries) {
      expect(entry.outcome).toBe("ok");
    }
    expect(JSON.stringify(entries)).not.toContain("secret state");
    expect(JSON.stringify(entries)).not.toContain("secret transcript");
    expect(JSON.stringify(entries)).not.toContain("secret speech text");
  });

  it("clears badge and logs aborted on Firefox host revocation", async () => {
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
    await vi.waitFor(async () => expect(await activityLog.getActivityLog()).toHaveLength(1));
    expect((await activityLog.getActivityLog())[0]).toMatchObject({
      outcome: "aborted",
      errorCode: "aborted",
    });
  });

  it("logs aborted (not provider_error) when port.postMessage throws synchronously on disconnect", async () => {
    await storage.grantOriginAlways(origin, chatRoute);
    await storage.grantOriginOperationAlways(origin, "decide", decideRoute);
    await storage.grantOriginOperationAlways(origin, "transcribe", speechRoutes.transcribe);

    vi.stubGlobal("fetch", vi.fn(async (url) => {
      if (url.endsWith("/chat/completions")) {
        return new Response(
          'data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n',
          { headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.endsWith("/decisions")) {
        return Response.json({
          model: "gpt-6-luna",
          answers: [{ type: "predicate", name: "ok", probability: 0.8 }],
        });
      }
      if (url.endsWith("/audio/transcriptions")) {
        return Response.json({ text: "hello" });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    function startThrowingOnDone(request) {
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
        },
      };
      ports.push(port);
      chrome.runtime.onConnect.emit(port);
      port.onMessage.emit({
        type: "start",
        origin,
        pageUrl: `${origin}/`,
        request,
      });
      return { port, didThrow: () => threw };
    }

    const cases = [
      { method: "chat", messages: [{ role: "user", content: "hi" }] },
      { method: "decide", state: "s", questions: { ok: { type: "noul", instructions: "ok?" } } },
      { method: "transcribe", media: { sourceId: "a1", mediaType: "audio/wav", byteLength: 3 } },
    ];

    for (const [index, req] of cases.entries()) {
      const { port, didThrow } = startThrowingOnDone(req);
      await vi.waitFor(() => expect(didThrow(), JSON.stringify(port.messages)).toBe(true));
      port.onDisconnect.emit();
      await vi.waitFor(async () => expect(await activityLog.getActivityLog()).toHaveLength(index + 1));
    }

    await vi.waitFor(() => expect(chrome.action.setBadgeText).toHaveBeenLastCalledWith({ text: "" }));
    const entries = await activityLog.getActivityLog();
    expect(entries).toHaveLength(3);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        outcome: "aborted",
        errorCode: "aborted",
      });
    }
    expect(new Set(entries.map((e) => e.method))).toEqual(new Set(["chat", "decide", "transcribe"]));
  });
});
