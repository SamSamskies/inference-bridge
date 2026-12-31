// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import { ACTIVITY_LOG_STORAGE_KEY, appendActivityEntry } from "../src/activity-log.js";
import { formatActivityDateTimeAttr, formatActivityTimestamp } from "../ui/activity.js";

const $ = (id) => document.getElementById(id);

let chromeMock;

async function mountOptions({ entries = [] } = {}) {
  vi.resetModules();
  document.documentElement.innerHTML = readFileSync("ui/options.html", "utf8");
  location.hash = "#activity";

  chromeMock = installChromeMock();
  if (entries.length > 0) {
    chromeMock.store.set(ACTIVITY_LOG_STORAGE_KEY, entries);
  }
  chrome.runtime.id = "test-id";
  chrome.runtime.getManifest = vi.fn(() => ({ manifest_version: 3 }));
  chrome.windows.getCurrent = vi.fn(async () => ({ id: 1 }));
  chrome.permissions = {
    contains: vi.fn(async () => true),
    request: vi.fn(async () => true),
    onAdded: { addListener: vi.fn(), removeListener: vi.fn() },
    onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
  };
  chrome.runtime.sendMessage = vi.fn(async (message) => {
    if (message.type === "list-providers") {
      return {
        providers: [
          {
            id: "openai",
            label: "OpenAI",
            requiresApiKey: true,
            defaultModel: "gpt-6-luna",
            models: [{ id: "gpt-6-luna" }],
          },
        ],
      };
    }
    if (message.type === "list-models") {
      return { ok: true, defaultModel: "gpt-6-luna", models: [{ id: "gpt-6-luna" }] };
    }
    return {};
  });

  await import("../ui/options.js");
  await vi.waitFor(() => expect($("chatReasoningEffort").disabled).toBe(false));
  await vi.waitFor(() => expect($("activity").hidden).toBe(false));
}

afterEach(() => {
  location.hash = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Options Activity tab", () => {
  it("renders recent activity, filters by site, updates on storage changes, and clears log", async () => {
    await mountOptions({
      entries: [
        {
          id: "a1",
          timestamp: Date.now() - 1000,
          origin: "https://alpha.example",
          method: "chat",
          providerId: "openai",
          providerLabel: "OpenAI",
          model: "gpt-6-luna",
          usage: { inputTokens: 120, outputTokens: 45 },
          outcome: "ok",
        },
        {
          id: "a2",
          timestamp: Date.now() - 2000,
          origin: "https://beta.example",
          method: "transcribe",
          providerId: "openai",
          providerLabel: "OpenAI",
          model: "gpt-4o-mini-transcribe",
          usage: { inputSeconds: 4.5 },
          outcome: "error",
          errorCode: "rate_limit",
        },
      ],
    });

    await vi.waitFor(() => {
      expect($("activityLog").querySelectorAll("li")).toHaveLength(2);
      expect($("clearActivity").disabled).toBe(false);
    });
    expect($("activityLog").textContent).toContain("120 in / 45 out tokens");
    expect($("activityLog").textContent).toContain("4.5s input audio");
    expect($("activityLog").textContent).toContain("rate_limit");

    // Filter to a single site.
    $("activityOriginFilter").value = "https://alpha.example";
    $("activityOriginFilter").dispatchEvent(new Event("change"));
    expect($("activityLog").querySelectorAll("li")).toHaveLength(1);
    expect($("activityLog").textContent).toContain("https://alpha.example");

    // Reset filter and append a new entry (triggers storage.onChanged).
    $("activityOriginFilter").value = "";
    $("activityOriginFilter").dispatchEvent(new Event("change"));
    await appendActivityEntry({
      id: "a3",
      timestamp: Date.now(),
      origin: "https://gamma.example",
      method: "synthesize",
      providerLabel: "OpenAI",
      model: "tts-1",
      usage: { inputCharacters: 50, outputSeconds: 2.1 },
      outcome: "ok",
    });
    await vi.waitFor(() => expect($("activityLog").querySelectorAll("li")).toHaveLength(3));
    expect($("activityLog").textContent).toContain("50 chars · 2.1s output audio");

    // Clear activity.
    $("clearActivity").click();
    await vi.waitFor(() => {
      expect($("activityLog").hidden).toBe(true);
      expect($("activityLogEmpty").hidden).toBe(false);
      expect($("clearActivity").disabled).toBe(true);
      expect($("activityStatus").textContent).toBe("Activity cleared.");
    });
  });

  it("handles out-of-range timestamps without breaking Options load", async () => {
    expect(formatActivityDateTimeAttr(1e20)).toBe("");
    expect(formatActivityTimestamp(1e20)).toBe("");

    await mountOptions({
      entries: [
        {
          id: "bad-ts",
          timestamp: 1e20,
          origin: "https://broken.example",
          method: "chat",
          outcome: "ok",
        },
        {
          id: "valid-ts",
          timestamp: Date.now(),
          origin: "https://valid.example",
          method: "chat",
          outcome: "ok",
        },
      ],
    });

    await vi.waitFor(() => {
      expect($("activityLog").querySelectorAll("li")).toHaveLength(1);
    });
    expect($("activityLog").textContent).toContain("https://valid.example");
  });

  it("drops stale overlapping activity log reads so cleared entries do not reappear", async () => {
    vi.resetModules();
    document.documentElement.innerHTML = readFileSync("ui/options.html", "utf8");
    location.hash = "#activity";

    chromeMock = installChromeMock();
    chrome.runtime.id = "test-id";
    chrome.runtime.getManifest = vi.fn(() => ({ manifest_version: 3 }));
    chrome.windows.getCurrent = vi.fn(async () => ({ id: 1 }));
    chrome.permissions = {
      contains: vi.fn(async () => true),
      request: vi.fn(async () => true),
      onAdded: { addListener: vi.fn(), removeListener: vi.fn() },
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
    };
    chrome.runtime.sendMessage = vi.fn(async (message) => {
      if (message.type === "list-providers") {
        return {
          providers: [
            {
              id: "openai",
              label: "OpenAI",
              requiresApiKey: true,
              defaultModel: "gpt-6-luna",
              models: [{ id: "gpt-6-luna" }],
            },
          ],
        };
      }
      if (message.type === "list-models") {
        return { ok: true, defaultModel: "gpt-6-luna", models: [{ id: "gpt-6-luna" }] };
      }
      return {};
    });

    let call = 0;
    let releaseFirst;
    const firstRead = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const staleEntry = {
      id: "stale",
      timestamp: Date.now(),
      origin: "https://stale.example",
      method: "chat",
      outcome: "ok",
    };

    const actualActivityLog = await vi.importActual("../src/activity-log.js");
    vi.doMock("../src/activity-log.js", () => ({
      ...actualActivityLog,
      getActivityLog: vi.fn(() => {
        call += 1;
        if (call === 1) return firstRead;
        return Promise.resolve([]);
      }),
      clearActivityLog: vi.fn(async () => {}),
    }));

    try {
      await import("../ui/options.js");
      await vi.waitFor(() => expect(call).toBe(1));
      await vi.waitFor(() => expect($("chatReasoningEffort").disabled).toBe(false));

      // Clear activity triggers a second read that resolves empty before the first read finishes.
      $("clearActivity").disabled = false;
      $("clearActivity").click();
      await vi.waitFor(() => {
        expect(call).toBe(2);
        expect($("activityLog").hidden).toBe(true);
        expect($("clearActivity").disabled).toBe(true);
      });

      // Releasing the earlier slow read must not restore the stale entry.
      releaseFirst([staleEntry]);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect($("activityLog").hidden).toBe(true);
      expect($("activityLog").querySelectorAll("li")).toHaveLength(0);
      expect($("clearActivity").disabled).toBe(true);
    } finally {
      vi.doUnmock("../src/activity-log.js");
    }
  });

  it("shows an error state and keeps Clear activity enabled when reading activity fails", async () => {
    vi.resetModules();
    document.documentElement.innerHTML = readFileSync("ui/options.html", "utf8");
    location.hash = "#activity";

    chromeMock = installChromeMock();
    chrome.runtime.id = "test-id";
    chrome.runtime.getManifest = vi.fn(() => ({ manifest_version: 3 }));
    chrome.windows.getCurrent = vi.fn(async () => ({ id: 1 }));
    chrome.permissions = {
      contains: vi.fn(async () => true),
      request: vi.fn(async () => true),
      onAdded: { addListener: vi.fn(), removeListener: vi.fn() },
      onRemoved: { addListener: vi.fn(), removeListener: vi.fn() },
    };
    chrome.runtime.sendMessage = vi.fn(async (message) => {
      if (message.type === "list-providers") {
        return {
          providers: [
            {
              id: "openai",
              label: "OpenAI",
              requiresApiKey: true,
              defaultModel: "gpt-6-luna",
              models: [{ id: "gpt-6-luna" }],
            },
          ],
        };
      }
      if (message.type === "list-models") {
        return { ok: true, defaultModel: "gpt-6-luna", models: [{ id: "gpt-6-luna" }] };
      }
      return {};
    });

    const actualActivityLog = await vi.importActual("../src/activity-log.js");
    const getActivityLogMock = vi.fn(async () => {
      throw new Error("storage unavailable");
    });
    const clearActivityLogMock = vi.fn()
      .mockRejectedValueOnce(new Error("Could not clear activity log. Storage may be unavailable; retry the change."))
      .mockResolvedValueOnce(undefined);
    vi.doMock("../src/activity-log.js", () => ({
      ...actualActivityLog,
      getActivityLog: getActivityLogMock,
      clearActivityLog: clearActivityLogMock,
    }));

    try {
      await import("../ui/options.js");
      await vi.waitFor(() => expect($("chatReasoningEffort").disabled).toBe(false));
      await vi.waitFor(() => {
        expect($("activityLogEmpty").textContent).toBe("Could not display recent activity.");
      });
      expect($("activityLogEmpty").hidden).toBe(false);
      expect($("activityLog").hidden).toBe(true);
      expect($("activityOriginFilter").disabled).toBe(true);
      expect($("activityOriginFilter").options).toHaveLength(1);
      expect($("clearActivity").disabled).toBe(false);

      // Changing the filter must not replace the read error with an empty-log message.
      $("activityOriginFilter").dispatchEvent(new Event("change"));
      expect($("activityLogEmpty").textContent).toBe("Could not display recent activity.");

      // Failed clear after failed read must keep Clear activity enabled for retry.
      $("clearActivity").click();
      await vi.waitFor(() => {
        expect($("activityStatus").textContent).toContain("Could not clear activity log");
      });
      expect($("clearActivity").disabled).toBe(false);

      // Retrying when storage recovers clears cleanly.
      getActivityLogMock.mockResolvedValueOnce([]);
      $("clearActivity").click();
      await vi.waitFor(() => {
        expect($("activityStatus").textContent).toBe("Activity cleared.");
        expect($("activityLogEmpty").textContent).toBe("No recent activity yet.");
        expect($("activityOriginFilter").disabled).toBe(false);
        expect($("clearActivity").disabled).toBe(true);
      });
    } finally {
      vi.doUnmock("../src/activity-log.js");
    }
  });
});
