import { beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeMock } from "./helpers/chrome-mock.js";
import {
  hasBuiltInHostPermission,
  missingHostAccessMessage,
  normalizeCompatBaseUrl,
  originPatternFromBaseUrl,
  requestBuiltInHostPermission,
  revokedHostAccessMessage,
  revokedHostAccessRestoreHint,
} from "../src/host-permissions.js";

const chromeMock = installChromeMock();
beforeEach(() => chromeMock.reset());

describe("normalizeCompatBaseUrl", () => {
  it("trims, strips trailing slash, and keeps an existing /v1 path", () => {
    expect(normalizeCompatBaseUrl("  http://127.0.0.1:1234/v1/  ")).toBe(
      "http://127.0.0.1:1234/v1"
    );
  });

  it("appends /v1 when the user enters an origin only", () => {
    expect(normalizeCompatBaseUrl("http://localhost:1234")).toBe(
      "http://localhost:1234/v1"
    );
    expect(normalizeCompatBaseUrl("https://llm.example.com")).toBe(
      "https://llm.example.com/v1"
    );
  });

  it("preserves a deeper /v1 path prefix", () => {
    expect(normalizeCompatBaseUrl("http://127.0.0.1:8080/openai/v1")).toBe(
      "http://127.0.0.1:8080/openai/v1"
    );
  });

  it("truncates pasted /v1 endpoint paths to the /v1 base", () => {
    expect(normalizeCompatBaseUrl("http://127.0.0.1:1234/v1/models")).toBe(
      "http://127.0.0.1:1234/v1"
    );
    expect(
      normalizeCompatBaseUrl("https://api.example.com/v1/chat/completions")
    ).toBe("https://api.example.com/v1");
    expect(
      normalizeCompatBaseUrl("http://127.0.0.1:8080/openai/v1/models")
    ).toBe("http://127.0.0.1:8080/openai/v1");
  });

  it("rejects blank, non-http(s), and invalid URLs", () => {
    expect(normalizeCompatBaseUrl("")).toBeNull();
    expect(normalizeCompatBaseUrl("   ")).toBeNull();
    expect(normalizeCompatBaseUrl("ftp://127.0.0.1:1234")).toBeNull();
    expect(normalizeCompatBaseUrl("not a url")).toBeNull();
    expect(normalizeCompatBaseUrl("http://")).toBeNull();
  });
});

describe("originPatternFromBaseUrl", () => {
  it("returns scheme://host:port/* for the normalized base URL", () => {
    expect(originPatternFromBaseUrl("http://127.0.0.1:1234/v1")).toBe(
      "http://127.0.0.1:1234/*"
    );
    expect(originPatternFromBaseUrl("https://llm.example.com/v1")).toBe(
      "https://llm.example.com/*"
    );
    expect(originPatternFromBaseUrl("http://localhost:8080/v1")).toBe(
      "http://localhost:8080/*"
    );
  });

  it("includes the default port only when non-default was explicit", () => {
    expect(originPatternFromBaseUrl("https://api.example.com/v1")).toBe(
      "https://api.example.com/*"
    );
  });

  it("returns null for invalid base URLs", () => {
    expect(originPatternFromBaseUrl("")).toBeNull();
    expect(originPatternFromBaseUrl("not-a-url")).toBeNull();
  });

  it("uses portless host patterns in Firefox and rejects remote HTTP", () => {
    const firefox = { firefox: true };
    expect(originPatternFromBaseUrl("http://127.0.0.1:1234/v1", firefox)).toBe(
      "http://127.0.0.1/*"
    );
    expect(originPatternFromBaseUrl("http://localhost:8080/v1", firefox)).toBe(
      "http://localhost/*"
    );
    expect(originPatternFromBaseUrl("http://[::1]:8080/v1", firefox)).toBe(
      "http://[::1]/*"
    );
    expect(originPatternFromBaseUrl("https://llm.example.com:8443/v1", firefox)).toBe(
      "https://llm.example.com/*"
    );
    expect(originPatternFromBaseUrl("http://192.168.1.3:1234/v1", firefox)).toBeNull();
    expect(originPatternFromBaseUrl("http://remote.example:1234/v1", firefox)).toBeNull();
  });

  it("uses portless HTTPS host patterns in Safari and rejects HTTP", () => {
    chromeMock.setManifest({
      browser_specific_settings: { safari: {} },
      optional_host_permissions: ["https://*/*"],
    });
    expect(originPatternFromBaseUrl("https://llm.example.com:8443/v1")).toBe(
      "https://llm.example.com/*"
    );
    expect(originPatternFromBaseUrl("http://127.0.0.1:1234/v1")).toBeNull();
    expect(originPatternFromBaseUrl("http://localhost:8080/v1")).toBeNull();
    expect(originPatternFromBaseUrl("http://192.168.1.3:1234/v1")).toBeNull();
  });
});

describe("revoked host access copy", () => {
  it("points Safari and Firefox users at their own settings", () => {
    chromeMock.setManifest({ browser_specific_settings: { safari: {} } });
    expect(revokedHostAccessRestoreHint()).toBe("Safari extension settings");
    expect(revokedHostAccessMessage("Gemini")).toBe(
      "Host access for Gemini was revoked. Restore it in Safari extension settings."
    );

    chromeMock.setManifest({ browser_specific_settings: { gecko: {} } });
    expect(revokedHostAccessRestoreHint()).toBe("Firefox add-on settings");
    expect(revokedHostAccessMessage("Gemini")).toBe(
      "Host access for Gemini was revoked. Restore it in Firefox add-on settings."
    );

    chromeMock.setManifest({});
    expect(revokedHostAccessRestoreHint()).toBe("extension settings");
  });

  it("distinguishes initial missing host access copy from runtime revocation", () => {
    chromeMock.setManifest({ browser_specific_settings: { safari: {} } });
    expect(missingHostAccessMessage("Ollama (local server)")).toBe(
      "Safari has not granted host access for Ollama (local server) yet. Click Grant host access or allow it in Safari extension settings."
    );

    chromeMock.setManifest({ browser_specific_settings: { gecko: {} } });
    expect(missingHostAccessMessage("Ollama (local server)")).toBe(
      "Host access for Ollama (local server) is not granted. Click Grant host access or restore it in Firefox add-on settings."
    );

    chromeMock.setManifest({});
    expect(missingHostAccessMessage("Ollama (local server)")).toBe(
      "Host access for Ollama (local server) was revoked. Restore it in extension settings."
    );
  });
});

describe.each([
  ["Firefox", { gecko: {} }],
  ["Safari", { safari: {} }],
])("%s built-in host grants", (_label, browserSpecific) => {
  it("checks the selected provider host and fails when revoked", async () => {
    chromeMock.setManifest({ browser_specific_settings: browserSpecific });
    const contains = vi.fn(async () => false);
    globalThis.chrome.permissions = { contains };
    expect(await hasBuiltInHostPermission("openai")).toBe(false);
    expect(contains).toHaveBeenCalledWith({ origins: ["https://api.openai.com/*"] });
    expect(await hasBuiltInHostPermission("gemini")).toBe(false);
    expect(contains).toHaveBeenCalledWith({ origins: ["https://generativelanguage.googleapis.com/*"] });
    expect(await hasBuiltInHostPermission("ppq")).toBe(false);
    expect(contains).toHaveBeenCalledWith({ origins: ["https://api.ppq.ai/*"] });
    expect(await hasBuiltInHostPermission("ollama-cloud")).toBe(false);
    expect(contains).toHaveBeenCalledWith({ origins: ["https://ollama.com/*"] });
    expect(await hasBuiltInHostPermission("ollama")).toBe(false);
    expect(contains).toHaveBeenCalledWith({ origins: ["http://localhost/*"] });
  });

  it("requests built-in provider host access and handles denials or errors", async () => {
    chromeMock.setManifest({ browser_specific_settings: browserSpecific });
    const request = vi.fn(async () => true);
    globalThis.chrome.permissions = { request };
    expect(await requestBuiltInHostPermission("ollama")).toBe(true);
    expect(request).toHaveBeenCalledWith({ origins: ["http://localhost/*"] });
    expect(await requestBuiltInHostPermission("openai")).toBe(true);
    expect(request).toHaveBeenCalledWith({ origins: ["https://api.openai.com/*"] });

    request.mockResolvedValueOnce(false);
    expect(await requestBuiltInHostPermission("ollama")).toBe(false);

    request.mockRejectedValueOnce(new Error("User cancelled"));
    expect(await requestBuiltInHostPermission("ollama")).toBe(false);

    globalThis.chrome.permissions = {};
    expect(await requestBuiltInHostPermission("ollama")).toBe(false);
  });
});

describe("Chrome built-in host grants", () => {
  it("does not block Chrome built-ins or custom endpoints", async () => {
    const request = vi.fn(async () => true);
    globalThis.chrome.permissions = { request };
    expect(await hasBuiltInHostPermission("openai")).toBe(true);
    expect(await requestBuiltInHostPermission("ollama")).toBe(true);
    expect(request).not.toHaveBeenCalled();
    chromeMock.setManifest({ browser_specific_settings: { gecko: {} } });
    expect(await hasBuiltInHostPermission("compat:local")).toBe(true);
  });
});
