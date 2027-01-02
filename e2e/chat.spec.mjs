import { test, expect } from "./helpers/extension-fixture.mjs";

test.describe("built-in chat UI", () => {
  test.beforeEach(async ({ seedSettings }) => {
    await seedSettings({
      defaultProviderId: "ollama",
      defaultModels: { ollama: "mock-chat:latest" },
    });
  });

  test("sends, streams, stops mid-stream, and persists local history", async ({
    mockServer,
    openExtensionPage,
  }) => {
    const chatPage = await openExtensionPage("ui/chat.html");
    await expect(chatPage.locator("#provider")).toHaveValue("ollama");
    await expect(chatPage.locator("#model")).toHaveValue("mock-chat:latest");
    await expect(chatPage.locator("#modelStatus")).toHaveText("");

    // 1. Send and stream a complete response
    mockServer.queueChatResponse({
      deltas: ["Hello from ", "built-in chat!"],
    });
    await chatPage.locator("#prompt").fill("Hello built-in chat");
    await chatPage.locator("#send").click();

    await expect(chatPage.locator("#messages .message.user")).toHaveCount(1);
    await expect(chatPage.locator("#messages .message.user .message-body")).toContainText(
      "Hello built-in chat"
    );
    await expect(
      chatPage.locator("#messages .message.assistant .message-body")
    ).toContainText("Hello from built-in chat!");
    await expect(chatPage.locator("#stop")).toBeHidden();
    await expect(chatPage.locator("#send")).toBeVisible();

    // 2. Stop a response mid-stream
    const paused = mockServer.queuePausedChat({ firstChunk: "Partial reply " });
    await chatPage.locator("#prompt").fill("Write something slow");
    await chatPage.locator("#send").click();

    await paused.firstChunkSent;
    const lastAssistant = chatPage.locator("#messages .message.assistant").last();
    await expect(lastAssistant.locator(".message-body")).toContainText("Partial reply");
    await expect(chatPage.locator("#stop")).toBeVisible();

    await chatPage.locator("#stop").click();
    await mockServer.waitForAbort();

    await expect(chatPage.locator("#stop")).toBeHidden();
    await expect(lastAssistant.locator(".message-note")).toContainText("Response stopped.");
    await expect(lastAssistant.locator(".message-body")).toContainText("Partial reply");
    await expect(chatPage.locator("#retry")).toBeVisible();

    // 3. Reopen chat page and verify local IndexedDB history restores
    await chatPage.close();
    const reopened = await openExtensionPage("ui/chat.html");

    await expect(reopened.locator("#messages .message.user")).toHaveCount(2);
    await expect(reopened.locator("#messages .message.user").nth(0)).toContainText(
      "Hello built-in chat"
    );
    await expect(reopened.locator("#messages .message.assistant").nth(0)).toContainText(
      "Hello from built-in chat!"
    );
    await expect(reopened.locator("#messages .message.user").nth(1)).toContainText(
      "Write something slow"
    );
    await expect(reopened.locator("#messages .message.assistant").nth(1)).toContainText(
      "Partial reply"
    );
    await expect(
      reopened.locator("#messages .message.assistant").nth(1).locator(".message-note")
    ).toContainText("Response stopped.");

    // Verify history drawer navigation: New chat → reopen saved chat
    await reopened.locator("#toggleHistory").click();
    await expect(reopened.locator("#chatList .chat-title")).toHaveCount(1);
    await expect(reopened.locator("#chatList .chat-title")).toContainText(
      "Hello built-in chat"
    );

    await reopened.locator("#historyNew").click();
    await expect(reopened.locator("#empty")).toBeVisible();
    await expect(reopened.locator("#messages .message")).toHaveCount(0);

    await reopened.locator("#toggleHistory").click();
    await reopened.locator("#chatList .chat-title").first().click();
    await expect(reopened.locator("#messages .message.user")).toHaveCount(2);
    await expect(reopened.locator("#messages .message.assistant").nth(0)).toContainText(
      "Hello from built-in chat!"
    );
  });
});
