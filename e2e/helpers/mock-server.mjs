import http from "node:http";

/**
 * Create a deferred promise with explicit resolve/reject handles.
 */
function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Read the full UTF-8 body of an IncomingMessage.
 * @param {http.IncomingMessage} req
 * @returns {Promise<string>}
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * Local mock HTTP proxy + Ollama-compatible provider server.
 *
 * Chromium is configured with:
 *   --proxy-server=http://127.0.0.1:<port>
 *   --proxy-bypass-list=<-loopback>;127.0.0.1
 *
 * This routes http://localhost:11434 (Ollama) and http://insecure.test
 * (non-secure HTTP context) here while keeping 127.0.0.1 test-app traffic direct.
 * CONNECT requests are rejected with 502 so tests stay strictly offline.
 */
export async function startMockProviderServer() {
  /** @type {Array<{ name: string, capabilities?: string[] }>} */
  let models = [{ name: "mock-chat:latest", capabilities: ["completion"] }];

  /** @type {Array<{ method: string, path: string, headers: http.IncomingHttpHeaders }>} */
  const tagRequests = [];
  /** @type {Array<{ method: string, path: string, headers: http.IncomingHttpHeaders, body: any }>} */
  const showRequests = [];
  /** @type {Array<{ method: string, path: string, headers: http.IncomingHttpHeaders, body: any }>} */
  const chatRequests = [];
  let abortedChatRequests = 0;

  /** @type {Array<any>} */
  const chatQueue = [];
  /** @type {((req: http.IncomingMessage, res: http.ServerResponse, body: any) => Promise<void> | void) | null} */
  let customChatHandler = null;
  /** @type {Array<http.ServerResponse>} */
  const openResponses = new Set();

  /** @type {Array<() => void>} */
  let abortWaiters = [];

  function notifyAbort() {
    abortedChatRequests += 1;
    const waiters = abortWaiters;
    abortWaiters = [];
    for (const fn of waiters) fn();
  }

  /**
   * Default NDJSON streaming response for /api/chat.
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   * @param {any} body
   * @param {any} spec
   */
  async function writeChatResponse(req, res, body, spec = {}) {
    const model = spec.model || body?.model || "mock-chat:latest";

    if (spec.kind === "http_error") {
      const status = spec.status ?? 500;
      const payload = JSON.stringify({ error: spec.error || `HTTP ${status}` });
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
      });
      res.end(payload);
      return;
    }

    if (spec.kind === "stream_error") {
      res.writeHead(200, {
        "Content-Type": "application/x-ndjson",
        "Cache-Control": "no-cache",
      });
      res.flushHeaders();
      if (spec.initialDelta) {
        res.write(
          `${JSON.stringify({
            model,
            message: { role: "assistant", content: spec.initialDelta },
            done: false,
          })}\n`
        );
      }
      res.write(
        `${JSON.stringify({
          error: spec.error || "Mock stream failure",
        })}\n`
      );
      res.end();
      return;
    }

    if (spec.kind === "pause") {
      res.writeHead(200, {
        "Content-Type": "application/x-ndjson",
        "Cache-Control": "no-cache",
      });
      res.flushHeaders();
      openResponses.add(res);

      let closed = false;
      const onClose = () => {
        if (closed) return;
        closed = true;
        openResponses.delete(res);
        clearTimeout(safetyTimer);
        if (!res.writableEnded) {
          notifyAbort();
        }
        spec.onClose?.();
      };
      req.once("aborted", onClose);
      req.once("close", onClose);
      res.once("close", onClose);

      const safetyTimer = setTimeout(() => {
        if (!closed && !res.writableEnded) {
          res.end();
        }
      }, spec.timeoutMs ?? 20_000);
      safetyTimer.unref?.();

      const firstChunk = spec.firstChunk ?? "Partial ";
      res.write(
        `${JSON.stringify({
          model,
          message: { role: "assistant", content: firstChunk },
          done: false,
        })}\n`
      );
      spec.onFirstChunk?.();
      return;
    }

    // Default streaming chat response
    res.writeHead(200, {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-cache",
    });
    res.flushHeaders();

    if (spec.reasoning) {
      for (const piece of Array.isArray(spec.reasoning) ? spec.reasoning : [spec.reasoning]) {
        res.write(
          `${JSON.stringify({
            model,
            message: { role: "assistant", thinking: piece },
            done: false,
          })}\n`
        );
      }
    }

    const deltas = Array.isArray(spec.deltas)
      ? spec.deltas
      : [spec.content ?? "Hello from mock Ollama!"];

    for (const delta of deltas) {
      res.write(
        `${JSON.stringify({
          model,
          message: { role: "assistant", content: delta },
          done: false,
        })}\n`
      );
    }

    const donePayload = {
      model,
      message: { role: "assistant", content: "" },
      done: true,
      ...(spec.usage
        ? {
            prompt_eval_count: spec.usage.inputTokens,
            eval_count: spec.usage.outputTokens,
          }
        : {}),
    };
    res.write(`${JSON.stringify(donePayload)}\n`);
    res.end();
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://localhost:11434");

    // Non-secure HTTP origin for testing window.isSecureContext === false.
    if (url.hostname === "insecure.test") {
      const html = [
        "<!doctype html>",
        '<html lang="en">',
        "<head>",
        '<meta charset="utf-8" />',
        "<title>Insecure HTTP</title>",
        "<script>",
        'window.__inferenceAtDocumentStart = typeof window.inference !== "undefined";',
        "</script>",
        "</head>",
        "<body><h1>Insecure HTTP Test Page</h1></body>",
        "</html>",
      ].join("\n");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    // Reject anything other than the local Ollama host.
    if (url.hostname !== "localhost" || (url.port && url.port !== "11434")) {
      res.writeHead(502, { "Content-Type": "text/plain" });
      res.end(`Offline mock proxy blocked request to ${url.origin}`);
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/tags") {
      tagRequests.push({
        method: req.method,
        path: url.pathname,
        headers: { ...req.headers },
      });
      const payload = JSON.stringify({ models });
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
      });
      res.end(payload);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/show") {
      const raw = await readBody(req);
      let parsed = null;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        parsed = null;
      }
      showRequests.push({
        method: req.method,
        path: url.pathname,
        headers: { ...req.headers },
        body: parsed,
      });
      const modelEntry = models.find((m) => m.name === (parsed?.model || parsed?.name));
      const payload = JSON.stringify({
        capabilities: modelEntry?.capabilities ?? ["completion"],
      });
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
      });
      res.end(payload);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/chat") {
      const raw = await readBody(req);
      let parsed = null;
      try {
        parsed = raw ? JSON.parse(raw) : null;
      } catch {
        parsed = null;
      }
      chatRequests.push({
        method: req.method,
        path: url.pathname,
        headers: { ...req.headers },
        body: parsed,
      });

      if (customChatHandler) {
        await customChatHandler(req, res, parsed);
        return;
      }

      const nextSpec = chatQueue.length > 0 ? chatQueue.shift() : {};
      await writeChatResponse(req, res, parsed, nextSpec);
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: `Unexpected mock path: ${req.method} ${url.pathname}` }));
  });

  // Strictly block all HTTPS CONNECT tunnels so tests never hit external networks.
  server.on("connect", (_req, socket) => {
    socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
    socket.destroy();
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    port,
    tagRequests,
    showRequests,
    chatRequests,
    get abortedChatRequests() {
      return abortedChatRequests;
    },
    setModels(nextModels) {
      models = nextModels;
    },
    setChatHandler(fn) {
      customChatHandler = fn;
    },
    queueChatResponse(spec) {
      chatQueue.push(spec);
    },
    queuePausedChat({ firstChunk = "Partial ", timeoutMs = 20_000 } = {}) {
      const firstChunkSent = createDeferred();
      const closed = createDeferred();
      chatQueue.push({
        kind: "pause",
        firstChunk,
        timeoutMs,
        onFirstChunk: () => firstChunkSent.resolve(),
        onClose: () => closed.resolve(),
      });
      return {
        firstChunkSent: firstChunkSent.promise,
        closed: closed.promise,
      };
    },
    resetChatBehavior() {
      chatQueue.length = 0;
      customChatHandler = null;
    },
    resetRequests() {
      tagRequests.length = 0;
      showRequests.length = 0;
      chatRequests.length = 0;
      abortedChatRequests = 0;
    },
    waitForAbort(timeoutMs = 10_000) {
      if (abortedChatRequests > 0) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          abortWaiters = abortWaiters.filter((fn) => fn !== onAbort);
          reject(new Error(`Timed out waiting for mock chat abort after ${timeoutMs}ms`));
        }, timeoutMs);
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        abortWaiters.push(onAbort);
      });
    },
    async close() {
      for (const res of openResponses) {
        try {
          res.destroy();
        } catch {
          // ignore
        }
      }
      openResponses.clear();
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections?.();
      await closed;
    },
  };
}

/**
 * Local test web-app server bound to 127.0.0.1:0 (secure context).
 * Bypassed by Chromium's proxy list so it serves directly without proxy interference.
 */
export async function startTestAppServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");

    if (url.pathname === "/iframe") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(
        [
          "<!doctype html>",
          '<html lang="en">',
          "<head>",
          '<meta charset="utf-8" />',
          "<title>Iframe</title>",
          '<script>window.__hasInference = "inference" in window;</script>',
          "</head>",
          "<body><p>Child frame</p></body>",
          "</html>",
        ].join("\n")
      );
      return;
    }

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      [
        "<!doctype html>",
        '<html lang="en">',
        "<head>",
        '<meta charset="utf-8" />',
        "<title>Inference Bridge E2E Test App</title>",
        "<script>",
        "window.__inferenceAtDocumentStart =",
        '  typeof window.inference === "object" &&',
        '  typeof window.inference?.request === "function" &&',
        '  typeof window.inference?.getFeatures === "function";',
        "</script>",
        "</head>",
        "<body>",
        "<h1>Inference Bridge E2E</h1>",
        '<iframe id="same-origin-frame" src="/iframe"></iframe>',
        `<iframe id="srcdoc-frame" srcdoc='<!doctype html><script>window.__hasInference = "inference" in window;</script><p>Srcdoc</p>'></iframe>`,
        "</body>",
        "</html>",
      ].join("\n")
    );
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });

  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  const origin = `http://127.0.0.1:${port}`;

  return {
    port,
    origin,
    url: `${origin}/`,
    async close() {
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections?.();
      await closed;
    },
  };
}
