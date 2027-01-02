import { test, expect } from "./helpers/extension-fixture.mjs";

async function startPageRequest(page, promptText) {
  const id = `req_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await page.evaluate(
    ({ requestId, text }) => {
      window.__e2eRequests = window.__e2eRequests || {};
      window.__e2eRequests[requestId] = (async () => {
        const chunks = [];
        try {
          for await (const chunk of window.inference.request({
            method: "chat",
            messages: [{ role: "user", content: text }],
          })) {
            chunks.push(chunk);
          }
          return { ok: true, chunks };
        } catch (err) {
          return {
            ok: false,
            chunks,
            name: err?.name,
            code: err?.code,
            message: err?.message,
          };
        }
      })();
    },
    { requestId: id, text: promptText }
  );
  return () => page.evaluate((requestId) => window.__e2eRequests[requestId], id);
}

test.describe("approval popup lifecycle and Options revocation", () => {
  test("covers Allow once, Deny, close window, Remember, and Revoke in Options", async ({
    context,
    extensionId,
    appServer,
    mockServer,
    openExtensionPage,
    waitForApprovalPopup,
  }) => {
    // Configure Ollama as default provider through the real Options UI.
    const optionsPage = await openExtensionPage("ui/options.html");
    await optionsPage.locator("#provider").selectOption("ollama");
    await expect(optionsPage.locator('#modelSelect option[value="mock-chat:latest"]')).toBeAttached();
    await optionsPage.locator("#modelSelect").selectOption("mock-chat:latest");
    await optionsPage.locator("#save").click();
    await expect(optionsPage.locator("#status")).toHaveClass(/ok/);
    await optionsPage.close();

    expect(mockServer.tagRequests.length).toBeGreaterThan(0);

    const page = await context.newPage();
    await page.goto(appServer.url, { waitUntil: "domcontentloaded" });

    // 1. Allow once
    mockServer.queueChatResponse({ deltas: ["Allowed once!"] });
    let popupPromise = waitForApprovalPopup(new Set(context.pages()));
    let awaitResult = await startPageRequest(page, "Prompt allow once");
    const allowOncePopup = await popupPromise;

    await expect(allowOncePopup.locator("#origin")).toHaveText(appServer.origin);
    await expect(allowOncePopup.locator("#preview")).toContainText("Prompt allow once");
    await expect(allowOncePopup.locator("#remember")).not.toBeChecked();
    await expect(allowOncePopup.locator("#allow")).toBeEnabled();
    await allowOncePopup.locator("#allow").click();

    const allowOnceResult = await awaitResult();
    expect(allowOnceResult.ok).toBe(true);
    expect(allowOnceResult.chunks.at(-1).type).toBe("done");
    expect(allowOnceResult.chunks.at(-1).message.content).toBe("Allowed once!");
    expect(mockServer.chatRequests).toHaveLength(1);

    // 2. Allow once did not persist → Deny yields permission_denied without provider call
    popupPromise = waitForApprovalPopup(new Set(context.pages()));
    awaitResult = await startPageRequest(page, "Prompt deny");
    const denyPopup = await popupPromise;

    await expect(denyPopup.locator("#origin")).toHaveText(appServer.origin);
    await expect(denyPopup.locator("#remember")).not.toBeChecked();
    await denyPopup.locator("#deny").click();

    const denyResult = await awaitResult();
    expect(denyResult.ok).toBe(false);
    expect(denyResult.name).toBe("InferenceError");
    expect(denyResult.code).toBe("permission_denied");
    expect(mockServer.chatRequests).toHaveLength(1);

    // 3. Close approval window → permission_denied without provider call
    popupPromise = waitForApprovalPopup(new Set(context.pages()));
    awaitResult = await startPageRequest(page, "Prompt close window");
    const closePopup = await popupPromise;

    // Wait for get-approval to complete so windowId/tabId are bound in the SW.
    await expect(closePopup.locator("#origin")).toHaveText(appServer.origin);
    await closePopup.close();

    const closeResult = await awaitResult();
    expect(closeResult.ok).toBe(false);
    expect(closeResult.name).toBe("InferenceError");
    expect(closeResult.code).toBe("permission_denied");
    expect(mockServer.chatRequests).toHaveLength(1);

    // 4. Remember + Allow persists and next request succeeds silently without a popup
    mockServer.queueChatResponse({ deltas: ["Remembered first!"] });
    popupPromise = waitForApprovalPopup(new Set(context.pages()));
    awaitResult = await startPageRequest(page, "Prompt remember");
    const rememberPopup = await popupPromise;

    await expect(rememberPopup.locator("#origin")).toHaveText(appServer.origin);
    await rememberPopup.locator("#remember").check();
    await expect(rememberPopup.locator("#allow")).toBeEnabled();
    await rememberPopup.locator("#allow").click();

    const rememberResult = await awaitResult();
    expect(rememberResult.ok).toBe(true);
    expect(rememberResult.chunks.at(-1).message.content).toBe("Remembered first!");
    expect(mockServer.chatRequests).toHaveLength(2);

    const approvalPrefix = `chrome-extension://${extensionId}/ui/approval.html`;
    const unexpectedPopups = [];
    const onPage = (p) => {
      if (p.url().startsWith(approvalPrefix)) unexpectedPopups.push(p);
    };
    context.on("page", onPage);

    mockServer.queueChatResponse({ deltas: ["Silent reuse!"] });
    awaitResult = await startPageRequest(page, "Prompt silent");
    const silentResult = await awaitResult();
    context.off("page", onPage);

    expect(silentResult.ok).toBe(true);
    expect(silentResult.chunks.at(-1).message.content).toBe("Silent reuse!");
    expect(unexpectedPopups).toHaveLength(0);
    expect(mockServer.chatRequests).toHaveLength(3);

    // 5. Revoke in Options → Site access → re-prompts
    const siteAccessOptions = await openExtensionPage("ui/options.html");
    await siteAccessOptions.locator("#site-access-tab").click();
    const siteCard = siteAccessOptions.locator(
      `#allowedSites details[data-origin="${appServer.origin}"]`
    );
    await expect(siteCard).toBeVisible();
    await siteCard.locator("summary").click();
    await siteCard
      .locator(`button[aria-label="Revoke chat for ${appServer.origin}"]`)
      .click();
    await expect(siteAccessOptions.locator("#allowedSitesEmpty")).toBeVisible();
    await siteAccessOptions.close();

    popupPromise = waitForApprovalPopup(new Set(context.pages()));
    awaitResult = await startPageRequest(page, "Prompt after revoke");
    const repromptPopup = await popupPromise;

    await expect(repromptPopup.locator("#origin")).toHaveText(appServer.origin);
    await repromptPopup.locator("#deny").click();

    const repromptResult = await awaitResult();
    expect(repromptResult.ok).toBe(false);
    expect(repromptResult.code).toBe("permission_denied");
    expect(mockServer.chatRequests).toHaveLength(3);
  });
});
