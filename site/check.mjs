// Build and verification script for the Inference Bridge static site.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { listProviders } from "../src/providers/registry.js";
import { COMPAT_PRESETS } from "../ui/compat-presets.js";
import { buildSite, DEFAULT_SITE_URL, ROUTES } from "./build.mjs";
import { createHighlighterInstance, renderMarkdown } from "./lib/markdown.mjs";
import { PRIORITY_PROVIDER_GUIDES } from "./lib/metadata.mjs";

const SITE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(SITE_DIR);
const DIST_DIR = join(SITE_DIR, "dist");

const EXPECTED_ASSETS = [
  "assets/styles.css",
  "assets/site.js",
  "assets/providers.js",
  "assets/bridge.png",
  "assets/chrome.png",
  "assets/firefox.png",
  "assets/safari.png",
  "assets/day.png",
  "assets/night.png",
  "assets/ridge-day.png",
  "assets/ridge-night.png",
  "assets/dm-sans.woff2",
  "assets/fraunces.woff2",
  "assets/openai.svg",
  "assets/anthropic.svg",
  "assets/gemini-color.svg",
  "assets/ollama.svg",
  "assets/openrouter.svg",
  "assets/payperq.webp",
  "search-index.json",
  "sitemap.xml",
];

const PLACEHOLDER_RE =
  /·\s*mockup|design mockup|placeholder copy|placeholder apps|sample guide|lorem ipsum/i;

const buildResult = await buildSite();
assert.equal(buildResult.routes, 11, "Expected 11 built routes");

for (const entry of ROUTES) {
  const outPath = join(DIST_DIR, entry.out);
  assert.ok(existsSync(outPath), `Missing built route file: ${entry.out}`);
  assert.ok(statSync(outPath).size > 0, `Empty built route file: ${entry.out}`);
}

for (const rel of EXPECTED_ASSETS) {
  const fullPath = join(DIST_DIR, rel);
  assert.ok(existsSync(fullPath), `Missing built asset: ${rel}`);
  assert.ok(statSync(fullPath).size > 0, `Empty built asset: ${rel}`);
}

const searchIndex = JSON.parse(readFileSync(join(DIST_DIR, "search-index.json"), "utf8"));
assert.ok(Array.isArray(searchIndex) && searchIndex.length >= ROUTES.length, "Expected search index entries");
for (const entry of ROUTES) {
  assert.ok(
    searchIndex.some((item) => item.url === entry.route || item.url.startsWith(`${entry.route}#`)),
    `Missing search-index entry for route ${entry.route}`
  );
}
assert.ok(
  searchIndex.some((item) => item.url === "/privacy/#permissions"),
  "Expected /privacy/#permissions in search-index.json"
);
assert.ok(
  searchIndex.some((item) => item.url === "/providers/ollama/#connect"),
  "Expected /providers/ollama/#connect in search-index.json"
);

const faqPageEntry = searchIndex.find((item) => item.url === "/faq/");
assert.ok(faqPageEntry, "Expected /faq/ page-level search entry");
assert.equal(
  /Browse docs|Provider setup|Choose a provider|Install Bridge/.test(faqPageEntry.text),
  false,
  "FAQ page-level search text must not include shared docs sidebar labels"
);

const privacySummaryEntry = searchIndex.find((item) => item.url === "/privacy/#summary");
assert.ok(privacySummaryEntry, "Expected /privacy/#summary in search-index.json");
assert.match(
  privacySummaryEntry.text,
  /biometric/i,
  "Privacy summary search text must include later section content such as biometric voice data"
);

const privacyThirdPartiesEntry = searchIndex.find(
  (item) => item.url === "/privacy/#data-sent-to-third-parties"
);
assert.ok(privacyThirdPartiesEntry, "Expected /privacy/#data-sent-to-third-parties in search-index.json");
assert.match(
  privacyThirdPartiesEntry.text,
  /PayPerQ/,
  "Privacy third-party search text must include later provider details such as PayPerQ"
);

const providersPageEntry = searchIndex.find((item) => item.url === "/providers/");
assert.ok(providersPageEntry, "Expected /providers/ page-level search entry");
assert.match(
  providersPageEntry.text,
  /Capability overview/,
  "Providers page-level search text must include the capability overview"
);

const routeToFile = new Map(ROUTES.map((entry) => [entry.route, entry.out]));
const pageIds = new Map();
const pageHtml = new Map();

for (const entry of ROUTES) {
  const html = readFileSync(join(DIST_DIR, entry.out), "utf8");
  pageHtml.set(entry.route, html);
  const ids = new Set();
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) {
    assert.equal(ids.has(match[1]), false, `${entry.out}: duplicate id="${match[1]}"`);
    ids.add(match[1]);
  }
  pageIds.set(entry.route, ids);

  assert.equal(/<!--@[a-zA-Z0-9_:-]+-->/.test(html), false, `${entry.out}: unresolved template token`);
  assert.equal(/data-icon="/.test(html), false, `${entry.out}: unresolved data-icon slot`);
  assert.equal(/data-lang="[^"]+"/.test(html), false, `${entry.out}: unresolved data-lang attribute`);
  assert.equal(/href="#"/.test(html), false, `${entry.out}: dead href="#"`);
  assert.equal(PLACEHOLDER_RE.test(html), false, `${entry.out}: leftover mockup/placeholder text`);
  assert.match(html, /<title>[^<]+<\/title>/, `${entry.out}: missing non-empty title`);
  assert.match(html, /<meta name="description" content="[^"]+">/, `${entry.out}: missing meta description`);
}

for (const [route, html] of pageHtml) {
  for (const match of html.matchAll(/\b(?:href|src)="(\/[^"]*)"/g)) {
    const rawTarget = match[1];
    const [pathname, hash] = rawTarget.split("#");
    if (pathname.startsWith("/assets/") || pathname.endsWith(".json")) {
      const assetPath = join(DIST_DIR, pathname.slice(1));
      assert.ok(existsSync(assetPath), `${route}: missing asset ${rawTarget}`);
      assert.ok(statSync(assetPath).size > 0, `${route}: empty asset ${rawTarget}`);
      continue;
    }
    const targetRoute = pathname.endsWith("/") ? pathname : `${pathname}/`;
    assert.ok(routeToFile.has(targetRoute), `${route}: unknown internal route ${rawTarget}`);
    if (hash) {
      assert.ok(pageIds.get(targetRoute).has(hash), `${route}: broken fragment ${rawTarget}`);
    }
  }

  for (const match of html.matchAll(/\bhref="#([^"]+)"/g)) {
    const hash = match[1];
    assert.ok(pageIds.get(route).has(hash), `${route}: broken local fragment #${hash}`);
  }
}

// Verify Shiki syntax highlighting ran on the Ollama guide code block.
assert.match(
  pageHtml.get("/providers/ollama/"),
  /<div class="snippet">\s*<pre><code[^>]*><span style="color:#/i,
  "Ollama guide bash snippet should be Shiki-highlighted"
);

// Verify extension metadata sync against manifest.json, registry.js, compat-presets.js, and PRIVACY.md.
const manifest = JSON.parse(readFileSync(join(REPO_ROOT, "manifest.json"), "utf8"));
assert.ok(
  pageHtml.get("/").includes(`Inference Bridge v${manifest.version}`),
  `Landing footer should reflect manifest.json version v${manifest.version}`
);

const providersHtml = pageHtml.get("/providers/");
for (const provider of listProviders()) {
  assert.ok(
    providersHtml.includes(provider.label),
    `/providers/ missing built-in provider label "${provider.label}"`
  );
}
assert.ok(providersHtml.includes("OpenAI-compatible"), "/providers/ missing OpenAI-compatible card");
assert.equal(
  [...providersHtml.matchAll(/data-provider-id="/g)].length,
  9,
  "Expected 9 provider cards on /providers/"
);
assert.equal(
  /data-setup-note=/.test(providersHtml),
  false,
  "/providers/ must not hide setup notes in data attributes"
);
for (const [name, snippet] of [
  ["OpenAI", "Add your OpenAI API key in Options"],
  ["Anthropic", "Select Anthropic under Options"],
  ["Chrome On-device", "choose On-device under Options"],
  ["OpenRouter", "Enter an OpenRouter API key in Options"],
]) {
  assert.ok(
    providersHtml.includes(snippet),
    `/providers/ missing static setup notes for ${name}`
  );
}
assert.equal(
  [...providersHtml.matchAll(/<details class="setup-notes">/g)].length,
  4,
  "Expected static setup-note disclosures for providers without a guide page"
);

for (const provider of listProviders()) {
  const cardMatch = providersHtml.match(
    new RegExp(
      `data-provider-id="${provider.id}"[\\s\\S]*?<div class="pills">([\\s\\S]*?)</div>`
    )
  );
  assert.ok(cardMatch, `/providers/ missing card pills for "${provider.id}"`);
  const pillsHtml = cardMatch[1];
  if (provider.supportsFunctionTools) {
    assert.match(
      pillsHtml,
      /<span>Tools(?: \(flag\))?<\/span>/,
      `/providers/ card for "${provider.id}" should list Tools`
    );
  }
  if (Array.isArray(provider.hostedTools) && provider.hostedTools.includes("web_search")) {
    assert.match(
      pillsHtml,
      /<span>Web search<\/span>/,
      `/providers/ card for "${provider.id}" should list Web search`
    );
  }
}

const compatHtml = pageHtml.get("/providers/openai-compatible/");
for (const preset of COMPAT_PRESETS) {
  assert.ok(
    compatHtml.includes(preset.name),
    `/providers/openai-compatible/ missing preset "${preset.name}"`
  );
}

const privacyMd = readFileSync(join(REPO_ROOT, "PRIVACY.md"), "utf8");
const privacyUpdated = privacyMd.match(/^\*\*Last updated:\*\*\s*(.+)$/m)?.[1]?.trim();
const privacyHtml = pageHtml.get("/privacy/");
assert.ok(privacyUpdated && privacyHtml.includes(privacyUpdated), "/privacy/ missing PRIVACY.md Last updated date");
assert.ok(pageIds.get("/privacy/").has("permissions"), "/privacy/ missing #permissions section");
assert.ok(pageIds.get("/privacy/").has("approval-flow"), "/privacy/ missing #approval-flow section");
assert.ok(pageIds.get("/privacy/").has("security-model"), "/privacy/ missing #security-model section");
assert.ok(pageIds.get("/privacy/").has("summary"), "/privacy/ missing #summary section");
assert.ok(
  pageIds.get("/privacy/").has("data-sent-to-third-parties"),
  "/privacy/ missing #data-sent-to-third-parties section"
);

// Verify #182 launch copy requirements across core pages.
const homeHtml = pageHtml.get("/");
assert.match(homeHtml, /Firefox 140\+/, "Landing page should include Firefox platform version note");
assert.match(homeHtml, /Safari/, "Landing page should include Safari platform compatibility note");
assert.match(
  homeHtml,
  /Capabilities vary by provider, model, and browser/,
  "Landing page should note provider capability differences"
);

const quickstartHtml = pageHtml.get("/quickstart/");
assert.match(
  quickstartHtml,
  /Remember for this site/,
  "Quickstart should match the approval UI's Remember for this site checkbox"
);
assert.ok(quickstartHtml.includes('href="/apps/"'), "Quickstart should link to /apps/");
assert.ok(
  quickstartHtml.includes("https://samsamskies.github.io/inference-provider-api/"),
  "Quickstart should link to the IPA examples gallery"
);

for (const sectionId of ["connectivity", "api-keys", "provider-errors", "local-servers", "browsers"]) {
  assert.ok(pageIds.get("/faq/").has(sectionId), `/faq/ missing #${sectionId} section`);
}

const appsHtml = pageHtml.get("/apps/");
assert.ok(appsHtml.includes("https://inferenceproviderapi.com/"), "/apps/ should link to inferenceproviderapi.com");
assert.ok(appsHtml.includes('href="/quickstart/"'), "/apps/ should link to /quickstart/");
assert.ok(appsHtml.includes('href="/providers/"'), "/apps/ should link to /providers/");

assert.match(providersHtml, /Synthesize \(MP3, WAV\)/, "/providers/ matrix should surface OpenAI MP3/WAV speech");
assert.match(providersHtml, /Synthesize \(WAV\)/, "/providers/ matrix should surface WAV speech");
assert.equal(
  [...providersHtml.matchAll(/Transcribe \+ Synthesize \(WAV\) — model-dependent/g)].length,
  2,
  "/providers/ matrix should mark both local Ollama and Ollama Cloud speech as model-dependent"
);
assert.match(
  privacyHtml,
  /generated MP3 or WAV bytes/,
  "/privacy/ should reflect OpenAI MP3 or WAV synthesis"
);
for (const id of ["openai", "openrouter", "ollama-cloud", "ppq"]) {
  const cardMatch = providersHtml.match(
    new RegExp(`data-provider-id="${id}"[\\s\\S]*?<div class="pills">([\\s\\S]*?)</div>`)
  );
  assert.ok(cardMatch && /<span>Vision<\/span>/.test(cardMatch[1]), `/providers/ card for "${id}" should list Vision`);
}

// Verify sitemap.xml includes all built routes (including the 5 priority guides).
const sitemapXml = readFileSync(join(DIST_DIR, "sitemap.xml"), "utf8");
assert.ok(sitemapXml.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), "sitemap.xml must start with XML declaration");
assert.ok(sitemapXml.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'), "sitemap.xml must declare sitemap schema");
const expectedSiteOrigin = (process.env.SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, "");
const sitemapLocs = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
assert.deepEqual(
  sitemapLocs,
  ROUTES.map((entry) => `${expectedSiteOrigin}${entry.route}`),
  "sitemap.xml <loc> entries must exactly match origin + route for every built route"
);

// Verify #183 priority provider guide wiring, Options accuracy, and capability grounding.
for (const route of Object.values(PRIORITY_PROVIDER_GUIDES)) {
  const html = pageHtml.get(route);
  assert.ok(html, `Missing built HTML for priority guide ${route}`);
  assert.ok(
    providersHtml.includes(`href="${route}"`),
    `/providers/ should link to priority guide ${route}`
  );
  assert.ok(
    html.includes(`<a href="${route}" aria-current="page">`),
    `${route} sidebar should link and mark current route`
  );
  assert.ok(
    searchIndex.some((item) => item.url === route),
    `search-index.json missing page-level entry for ${route}`
  );
  assert.ok(
    searchIndex.some((item) => item.url.startsWith(`${route}#`)),
    `search-index.json missing section entries for ${route}`
  );
  assert.match(
    html,
    /<dl class="provider-meta-grid">[\s\S]*?<dt>Images<\/dt><dd>[^<]*Output: Not supported<\/dd>/,
    `${route} should render provider metadata grid with grounded image boundaries`
  );
}

const geminiGuide = pageHtml.get("/providers/google-ai-studio/");
for (const snippet of ["Google Gemini", "Options → Decisions", "Options → Speech", "store: false"]) {
  assert.ok(geminiGuide.includes(snippet), `/providers/google-ai-studio/ missing "${snippet}"`);
}
assert.equal(
  geminiGuide.includes("gemini-3.1-pro-preview"),
  false,
  "/providers/google-ai-studio/ must not cite removed model gemini-3.1-pro-preview"
);

const ollamaGuide = pageHtml.get("/providers/ollama/");
const ollamaText = ollamaGuide.replace(/<[^>]+>/g, "");
for (const snippet of [
  "Ollama (local server)",
  "http://localhost:11434",
  "OLLAMA_ORIGINS",
  "ollama pull gemma4",
  "at least one chat model",
  "Ollama 0.40.9+",
  "Options → Decisions",
]) {
  assert.ok(ollamaText.includes(snippet), `/providers/ollama/ missing "${snippet}"`);
}

const ollamaCloudGuide = pageHtml.get("/providers/ollama-cloud/");
for (const snippet of [
  "Ollama Cloud",
  "ollama.com/api/tags",
  "<b>Save</b>",
  "paid Ollama plan or usage credits",
]) {
  assert.ok(ollamaCloudGuide.includes(snippet), `/providers/ollama-cloud/ missing "${snippet}"`);
}

const ppqGuide = pageHtml.get("/providers/payperq/");
for (const snippet of [
  "PayPerQ",
  ":online",
  "Transfer settings",
  "Options → Decisions",
  "Options → Speech",
]) {
  assert.ok(ppqGuide.includes(snippet), `/providers/payperq/ missing "${snippet}"`);
}
assert.ok(pageIds.get("/providers/payperq/").has("troubleshooting"), "/providers/payperq/ missing #troubleshooting section");

const compatGuide = pageHtml.get("/providers/openai-compatible/");
for (const snippet of [
  "<b>Add server</b>",
  "Hosted web search",
  "Responses API (/responses)",
  "Safari:",
  "not supported on OpenAI-compatible servers",
]) {
  assert.ok(compatGuide.includes(snippet), `/providers/openai-compatible/ missing "${snippet}"`);
}
assert.equal(
  /click <b>Save<\/b> to add/i.test(compatGuide),
  false,
  "/providers/openai-compatible/ must not say to click Save to add a custom server"
);

// Verify extension packaging isolation.
const packageScript = readFileSync(join(REPO_ROOT, "scripts", "package.mjs"), "utf8");
const runtimeDirsMatch = packageScript.match(/const RUNTIME_DIRS = \[([^\]]+)\]/);
assert.ok(runtimeDirsMatch, "Could not locate RUNTIME_DIRS in scripts/package.mjs");
assert.equal(runtimeDirsMatch[1].includes('"site"'), false, "scripts/package.mjs must not include site in RUNTIME_DIRS");

const firefoxSourceScript = readFileSync(
  join(REPO_ROOT, "scripts", "package-firefox-source.mjs"),
  "utf8"
);
assert.ok(
  firefoxSourceScript.includes(":(exclude)site"),
  "scripts/package-firefox-source.mjs must exclude site/"
);

const releaseWorkflow = readFileSync(
  join(REPO_ROOT, ".github", "workflows", "release.yml"),
  "utf8"
);
assert.ok(
  releaseWorkflow.includes(":(exclude)site"),
  ".github/workflows/release.yml must exclude site/ from the Firefox reviewer source archive"
);

const archiveResult = spawnSync(
  "git",
  ["archive", "--format=tar", "HEAD", "--", ".", ":(exclude)site"],
  { cwd: REPO_ROOT, encoding: null, maxBuffer: 64 * 1024 * 1024 }
);
assert.equal(archiveResult.status, 0, "git archive with :(exclude)site failed");
const tarList = spawnSync("tar", ["-tf", "-"], {
  input: archiveResult.stdout,
  encoding: "utf8",
});
assert.equal(tarList.status, 0, "tar -tf failed on git archive output");
const archivedFiles = tarList.stdout.split(/\r?\n/).filter(Boolean);
assert.ok(archivedFiles.includes("manifest.json"), "git archive must still include manifest.json");
assert.equal(
  archivedFiles.some((file) => file === "site" || file.startsWith("site/")),
  false,
  "git archive output must not include site/"
);

// Verify zero client-side framework dependencies in site/package.json.
const sitePkg = JSON.parse(readFileSync(join(SITE_DIR, "package.json"), "utf8"));
assert.equal(sitePkg.dependencies, undefined, "site/package.json must not declare runtime dependencies");
assert.deepEqual(
  Object.keys(sitePkg.devDependencies || {}).sort(),
  ["marked", "shiki"],
  "site/package.json devDependencies should contain only build-only packages (marked, shiki)"
);

// Direct self-test of renderMarkdown + Shiki.
const highlighter = await createHighlighterInstance();
try {
  const sample = [
    "## Sample Section",
    "",
    "| Col A | Col B |",
    "| --- | --- |",
    "| `foo` | bar |",
    "",
    "```ts",
    "const x: string = 'ok';",
    "```",
  ].join("\n");
  const { html, headings } = renderMarkdown(sample, { highlighter });
  assert.equal(headings.length, 1);
  assert.equal(headings[0].id, "sample-section");
  assert.match(html, /<h2 id="sample-section"/);
  assert.match(html, /<div class="table-wrap"/);
  assert.match(html, /<span style="color:#/);
} finally {
  highlighter.dispose();
}

console.log(
  `site check passed: ${buildResult.routes} routes, ${buildResult.searchEntries} search entries, metadata sync (v${manifest.version}), and packaging isolation verified.`
);
