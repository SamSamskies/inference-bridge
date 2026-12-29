// Minimal zero-dependency dev server for site/dist/ with child-process rebuilds
// on site/src/, site/lib/, manifest.json, PRIVACY.md, src/providers/, and
// ui/compat-presets.js changes.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, watch } from "node:fs";
import { createServer } from "node:http";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const SITE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(SITE_DIR);
const DIST_DIR = join(SITE_DIR, "dist");
const PORT = Number(process.env.PORT || 4321);

const MIME = new Map([
  [".html", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".xml", "application/xml; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
  [".txt", "text/plain; charset=utf-8"],
  [".md", "text/markdown; charset=utf-8"],
]);

function runBuild() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(SITE_DIR, "build.mjs")], {
      cwd: SITE_DIR,
      stdio: "inherit",
    });
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`build.mjs exited with code ${code}`));
    });
    child.on("error", reject);
  });
}

await runBuild();

let timer = null;
function scheduleRebuild(label) {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    try {
      await runBuild();
      console.log(`Rebuilt after change in ${label}`);
    } catch (error) {
      console.error("Rebuild failed:", error);
    }
  }, 100);
}

for (const [label, target, recursive] of [
  ["site/src", join(SITE_DIR, "src"), true],
  ["site/lib", join(SITE_DIR, "lib"), true],
  ["manifest.json", join(REPO_ROOT, "manifest.json"), false],
  ["PRIVACY.md", join(REPO_ROOT, "PRIVACY.md"), false],
  ["src/providers", join(REPO_ROOT, "src", "providers"), true],
  ["ui/compat-presets.js", join(REPO_ROOT, "ui", "compat-presets.js"), false],
]) {
  watch(target, { recursive }, (_event, filename) => {
    scheduleRebuild(filename ? `${label}/${filename}` : label);
  });
}

function resolveFile(urlPath) {
  const clean = normalize(decodeURIComponent(urlPath.split("?")[0])).replace(
    /^(\.\.[/\\])+/,
    ""
  );
  const candidate = join(DIST_DIR, clean);
  if (existsSync(candidate) && statSync(candidate).isFile()) {
    return candidate;
  }
  const indexCandidate = join(candidate, "index.html");
  if (existsSync(indexCandidate) && statSync(indexCandidate).isFile()) {
    return indexCandidate;
  }
  return null;
}

const server = createServer((req, res) => {
  const filePath = resolveFile(req.url ?? "/");
  if (!filePath) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
    return;
  }
  const type = MIME.get(extname(filePath)) ?? "application/octet-stream";
  res.writeHead(200, { "content-type": type });
  res.end(readFileSync(filePath));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Previewing site/dist/ at http://127.0.0.1:${PORT}/`);
});
