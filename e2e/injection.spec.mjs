import { test, expect } from "./helpers/extension-fixture.mjs";

test.describe("window.inference injection boundaries", () => {
  test("injects synchronously at document_start on eligible pages and skips iframes", async ({
    context,
    appServer,
    mockServer,
  }) => {
    const page = await context.newPage();
    await page.goto(appServer.url, { waitUntil: "load" });

    const topFrameCheck = await page.evaluate(() => ({
      atDocumentStart: window.__inferenceAtDocumentStart,
      hasInference: typeof window.inference === "object" && window.inference !== null,
      features: window.inference?.getFeatures(),
    }));

    expect(topFrameCheck.atDocumentStart).toBe(true);
    expect(topFrameCheck.hasInference).toBe(true);
    expect(topFrameCheck.features).toEqual({
      methods: {
        decide: true,
        transcribe: {
          acceptedMedia: [
            { mediaType: "audio/mpeg" },
            { mediaType: "audio/mp4" },
            { mediaType: "audio/wav" },
            { mediaType: "audio/webm" },
            { mediaType: "video/mp4" },
            { mediaType: "video/webm" },
          ],
        },
        synthesize: {
          outputMediaTypes: ["audio/mpeg", "audio/wav"],
        },
      },
      decisionMedia: { imageMediaTypes: ["image/jpeg", "image/png", "image/webp"] },
      toolCalling: true,
      webSearch: true,
      imageInput: true,
      imageOutput: true,
      options: { reasoningEffort: true, temperature: true },
    });

    // Synchronous feature discovery must not perform any provider network I/O.
    expect(mockServer.tagRequests).toHaveLength(0);
    expect(mockServer.chatRequests).toHaveLength(0);

    // Same-origin iframe must not receive window.inference (all_frames: false).
    const sameOriginFrame = page.frame({ url: /\/iframe$/ });
    expect(sameOriginFrame).not.toBeNull();
    const sameOriginCheck = await sameOriginFrame.evaluate(() => ({
      hasAtStart: window.__hasInference,
      typeofInference: typeof window.inference,
    }));
    expect(sameOriginCheck).toEqual({
      hasAtStart: false,
      typeofInference: "undefined",
    });

    // srcdoc iframe must not receive window.inference.
    const srcdocFrame = page.frames().find((frame) => frame.url() === "about:srcdoc");
    expect(srcdocFrame).toBeDefined();
    const srcdocCheck = await srcdocFrame.evaluate(() => ({
      hasAtStart: window.__hasInference,
      typeofInference: typeof window.inference,
    }));
    expect(srcdocCheck).toEqual({
      hasAtStart: false,
      typeofInference: "undefined",
    });
  });

  test("does not inject in about:blank, data:, or extension pages", async ({
    context,
    openExtensionPage,
  }) => {
    const blankPage = await context.newPage();
    await blankPage.goto("about:blank");
    expect(await blankPage.evaluate(() => typeof window.inference)).toBe("undefined");

    const dataPage = await context.newPage();
    await dataPage.goto("data:text/html,<title>Data</title><script>window.__hasInference = 'inference' in window;</script>");
    expect(
      await dataPage.evaluate(() => ({
        hasAtStart: window.__hasInference,
        typeofInference: typeof window.inference,
      }))
    ).toEqual({
      hasAtStart: false,
      typeofInference: "undefined",
    });

    const optionsPage = await openExtensionPage("ui/options.html");
    expect(await optionsPage.evaluate(() => typeof window.inference)).toBe("undefined");
  });

  test("rejects requests on insecure non-loopback HTTP pages without prompting or calling provider", async ({
    context,
    extensionId,
    mockServer,
  }) => {
    const approvalPrefix = `chrome-extension://${extensionId}/ui/approval.html`;
    const approvalPages = [];
    context.on("page", (p) => {
      if (p.url().startsWith(approvalPrefix)) approvalPages.push(p);
    });

    const page = await context.newPage();
    await page.goto("http://insecure.test/", { waitUntil: "domcontentloaded" });

    const result = await page.evaluate(async () => {
      const isSecureContext = window.isSecureContext;
      if (typeof window.inference === "undefined") {
        return { isSecureContext, injected: false };
      }
      try {
        for await (const _chunk of window.inference.request({
          method: "chat",
          messages: [{ role: "user", content: "hi" }],
        })) {
          // should never yield
        }
        return { isSecureContext, injected: true, threw: false };
      } catch (err) {
        return {
          isSecureContext,
          injected: true,
          threw: true,
          name: err?.name,
          code: err?.code,
          message: err?.message,
        };
      }
    });

    expect(result.isSecureContext).toBe(false);
    expect(result.injected).toBe(true);
    expect(result.threw).toBe(true);
    expect(result.name).toBe("InferenceError");
    expect(result.code).toBe("unavailable");
    expect(result.message).toMatch(/secure context/i);
    expect(approvalPages).toHaveLength(0);
    expect(mockServer.chatRequests).toHaveLength(0);
  });
});
