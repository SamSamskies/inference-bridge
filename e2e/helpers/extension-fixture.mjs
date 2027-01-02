import { test as base, expect, chromium } from "@playwright/test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startMockProviderServer, startTestAppServer } from "./mock-server.mjs";

const EXTENSION_PATH = path.resolve("build/chrome");

/**
 * Playwright fixture that boots a fresh unpacked build/chrome/ MV3 extension
 * per test alongside ephemeral mock provider and test-app HTTP servers.
 */
export const test = base.extend({
  mockServer: async ({}, use) => {
    const server = await startMockProviderServer();
    try {
      await use(server);
    } finally {
      await server.close();
    }
  },

  appServer: async ({}, use) => {
    const server = await startTestAppServer();
    try {
      await use(server);
    } finally {
      await server.close();
    }
  },

  context: async ({ mockServer, appServer: _appServer }, use) => {
    if (!existsSync(path.join(EXTENSION_PATH, "manifest.json"))) {
      throw new Error(
        `Missing staged Chrome extension at ${EXTENSION_PATH}. Run "npm run package" first.`
      );
    }

    const userDataDir = await mkdtemp(path.join(os.tmpdir(), "inference-bridge-e2e-"));
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: "chromium",
      headless: process.env.HEADED !== "1",
      args: [
        `--disable-extensions-except=${EXTENSION_PATH}`,
        `--load-extension=${EXTENSION_PATH}`,
        `--proxy-server=http://127.0.0.1:${mockServer.port}`,
        "--proxy-bypass-list=<-loopback>;127.0.0.1",
      ],
    });

    try {
      await use(context);
    } finally {
      await context.close();
      await rm(userDataDir, { recursive: true, force: true });
    }
  },

  serviceWorker: async ({ context }, use) => {
    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent("serviceworker");
    }
    await use(serviceWorker);
  },

  extensionId: async ({ serviceWorker }, use) => {
    const extensionId = new URL(serviceWorker.url()).host;
    await use(extensionId);
  },

  seedSettings: async ({ serviceWorker }, use) => {
    await use(async (patch) => {
      await serviceWorker.evaluate(async (settingsPatch) => {
        await chrome.storage.local.set(settingsPatch);
      }, patch);
    });
  },

  openExtensionPage: async ({ context, extensionId }, use) => {
    await use(async (relPath) => {
      const normalized = relPath.replace(/^\/+/, "");
      const page = await context.newPage();
      await page.goto(`chrome-extension://${extensionId}/${normalized}`);
      return page;
    });
  },

  waitForApprovalPopup: async ({ context, extensionId }, use) => {
    const approvalPrefix = `chrome-extension://${extensionId}/ui/approval.html`;
    await use(async (seenPages = new Set()) => {
      const existing = context
        .pages()
        .find((p) => !seenPages.has(p) && p.url().startsWith(approvalPrefix));
      if (existing) {
        await existing.waitForLoadState("domcontentloaded");
        return existing;
      }

      return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          context.off("page", onPage);
          reject(new Error(`Timed out waiting for approval popup (${approvalPrefix})`));
        }, 15_000);

        function finish(page) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          context.off("page", onPage);
          page.waitForLoadState("domcontentloaded").then(
            () => resolve(page),
            reject
          );
        }

        function onPage(page) {
          if (seenPages.has(page)) return;
          if (page.url().startsWith(approvalPrefix)) {
            finish(page);
            return;
          }
          page
            .waitForURL((url) => url.href.startsWith(approvalPrefix), {
              timeout: 15_000,
            })
            .then(() => finish(page))
            .catch(() => {
              // Not an approval popup (or closed before navigating there).
            });
        }

        context.on("page", onPage);
      });
    });
  },
});

export { expect };
