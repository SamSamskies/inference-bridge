// Build and verification script for the Inference Bridge static site.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { listProviders } from "../src/providers/registry.js";
import { COMPAT_PRESETS } from "../ui/compat-presets.js";
import { buildSite, DEFAULT_SITE_URL, ROUTES } from "./build.mjs";
import { createHighlighterInstance, renderMarkdown } from "./lib/markdown.mjs";
import { PROVIDER_GUIDES, STORES } from "./lib/metadata.mjs";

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
  "robots.txt",
  "llms.txt",
  "llms-full.txt",
];

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const PLACEHOLDER_RE =
  /·\s*mockup|design mockup|placeholder copy|placeholder apps|sample guide|lorem ipsum/i;

const buildResult = await buildSite();
const expectedSiteOrigin = (process.env.SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, "");
assert.equal(buildResult.routes, 15, "Expected 15 built routes");
assert.equal(buildResult.markdownFiles, 15, "Expected 15 emitted markdown files");

for (const entry of ROUTES) {
  const outPath = join(DIST_DIR, entry.out);
  assert.ok(existsSync(outPath), `Missing built route file: ${entry.out}`);
  assert.ok(statSync(outPath).size > 0, `Empty built route file: ${entry.out}`);

  const mdPath = join(DIST_DIR, entry.mdOut);
  assert.ok(existsSync(mdPath), `Missing built markdown file: ${entry.mdOut}`);
  assert.ok(statSync(mdPath).size > 0, `Empty built markdown file: ${entry.mdOut}`);

  const ogPath = join(DIST_DIR, "og", entry.ogImage);
  assert.ok(existsSync(ogPath), `Missing built OG image: og/${entry.ogImage}`);
  const ogBytes = readFileSync(ogPath);
  assert.ok(ogBytes.subarray(0, 8).equals(PNG_SIGNATURE), `og/${entry.ogImage} is not a valid PNG`);
  assert.equal(ogBytes.readUInt32BE(16), 1200, `og/${entry.ogImage} width must be 1200px`);
  assert.equal(ogBytes.readUInt32BE(20), 630, `og/${entry.ogImage} height must be 630px`);
}

assert.equal(
  existsSync(join(DIST_DIR, "assets", "site-og")),
  false,
  "site/dist/assets/site-og must not exist (OG images belong in site/dist/og/)"
);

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

  const expectedCanonical = `${expectedSiteOrigin}${entry.route}`;
  const expectedMdUrl = `${expectedSiteOrigin}/${entry.mdOut}`;
  const expectedOgImage = `${expectedSiteOrigin}/og/${entry.ogImage}`;

  assert.ok(
    html.includes(`<link rel="canonical" href="${expectedCanonical}">`),
    `${entry.out}: missing canonical link ${expectedCanonical}`
  );
  assert.ok(
    html.includes(`<link rel="alternate" type="text/markdown" href="${expectedMdUrl}">`),
    `${entry.out}: missing markdown alternate link ${expectedMdUrl}`
  );
  assert.ok(
    html.includes('<link rel="sitemap" type="application/xml" href="/sitemap.xml">'),
    `${entry.out}: missing sitemap link`
  );
  assert.ok(html.includes('<meta property="og:type" content="website">'), `${entry.out}: missing og:type`);
  assert.ok(
    html.includes('<meta property="og:site_name" content="Inference Bridge">'),
    `${entry.out}: missing og:site_name`
  );
  assert.match(html, /<meta property="og:title" content="[^"]+">/, `${entry.out}: missing og:title`);
  assert.match(html, /<meta property="og:description" content="[^"]+">/, `${entry.out}: missing og:description`);
  assert.ok(
    html.includes(`<meta property="og:url" content="${expectedCanonical}">`),
    `${entry.out}: missing og:url matching canonical`
  );
  assert.ok(
    html.includes(`<meta property="og:image" content="${expectedOgImage}">`),
    `${entry.out}: missing og:image ${expectedOgImage}`
  );
  assert.match(html, /<meta property="og:image:alt" content="[^"]+">/, `${entry.out}: missing og:image:alt`);
  assert.ok(html.includes('<meta property="og:image:type" content="image/png">'), `${entry.out}: missing og:image:type`);
  assert.ok(html.includes('<meta property="og:image:width" content="1200">'), `${entry.out}: missing og:image:width`);
  assert.ok(html.includes('<meta property="og:image:height" content="630">'), `${entry.out}: missing og:image:height`);
  assert.ok(
    html.includes('<meta name="twitter:card" content="summary_large_image">'),
    `${entry.out}: missing twitter:card`
  );
  assert.match(html, /<meta name="twitter:title" content="[^"]+">/, `${entry.out}: missing twitter:title`);
  assert.match(html, /<meta name="twitter:description" content="[^"]+">/, `${entry.out}: missing twitter:description`);
  assert.ok(
    html.includes(`<meta name="twitter:image" content="${expectedOgImage}">`),
    `${entry.out}: missing twitter:image`
  );
  assert.match(html, /<meta name="twitter:image:alt" content="[^"]+">/, `${entry.out}: missing twitter:image:alt`);
}

for (const [route, html] of pageHtml) {
  for (const match of html.matchAll(/\b(?:href|src)="(\/[^"]*)"/g)) {
    const rawTarget = match[1];
    const [pathname, hash] = rawTarget.split("#");
    if (
      pathname.startsWith("/assets/") ||
      pathname.startsWith("/og/") ||
      pathname.endsWith(".json") ||
      pathname.endsWith(".md") ||
      pathname.endsWith(".txt") ||
      pathname.endsWith(".xml")
    ) {
      const assetPath = join(DIST_DIR, pathname.slice(1));
      assert.ok(existsSync(assetPath), `${route}: missing file ${rawTarget}`);
      assert.ok(statSync(assetPath).size > 0, `${route}: empty file ${rawTarget}`);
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
assert.equal(
  [...providersHtml.matchAll(/<details class="setup-notes">/g)].length,
  0,
  "All providers now have dedicated setup guides instead of inline setup-notes disclosures"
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
assert.match(homeHtml, /<span>Chrome<\/span>/, "Landing page should include Chrome install link");
assert.match(homeHtml, /Desktop 140\+ &amp; Android 142\+/, "Landing page should include Firefox platform version note");
assert.match(homeHtml, /Safari/, "Landing page should include Safari platform compatibility note");
assert.match(
  homeHtml,
  /Capabilities vary by provider, model, and browser/,
  "Landing page should note provider capability differences"
);

// Verify #198 equal neutral styling for all three hero store buttons (no UA sniffing).
const heroInstallsMatch = homeHtml.match(/<div class="installs" data-install-links>([\s\S]*?)<\/div>/);
assert.ok(heroInstallsMatch, "/ must render .installs[data-install-links]");
const heroInstallsHtml = heroInstallsMatch[1];
for (const store of STORES) {
  assert.ok(
    heroInstallsHtml.includes(`<span>${store.browser}</span>`),
    `/ hero install bar must render equal label for ${store.browser}`
  );
}
assert.equal(
  heroInstallsHtml.includes("is-primary"),
  false,
  "/ hero install bar must not highlight a primary browser CTA"
);
assert.equal(
  heroInstallsHtml.includes('class="add"'),
  false,
  '/ hero install bar must not include class="add"'
);
assert.equal(
  heroInstallsHtml.includes("Add to "),
  false,
  '/ hero install bar must not include "Add to " prefix'
);

const builtStylesCss = readFileSync(join(DIST_DIR, "assets", "styles.css"), "utf8");
assert.equal(
  builtStylesCss.includes(".installs a:first-child"),
  false,
  "styles.css must not style .installs a:first-child as a primary CTA"
);
assert.equal(
  builtStylesCss.includes(".installs a.is-primary"),
  false,
  "styles.css must not contain .installs a.is-primary"
);
assert.equal(
  builtStylesCss.includes(".installs .add"),
  false,
  "styles.css must not contain .installs .add"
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

// Verify non-intrusive window.inference install detection markup and inertness.
assert.match(
  homeHtml,
  /<div class="install-status install-status-hero" data-install-status="landing" hidden><\/div>/,
  "/ should include an empty hidden landing install-status mount"
);
assert.match(
  quickstartHtml,
  /<div class="note install-status install-status-quickstart" data-install-status="quickstart" hidden><\/div>/,
  "/quickstart/ should include an empty hidden quickstart install-status mount"
);
assert.match(
  quickstartHtml,
  /<p data-install-instructions>/,
  "/quickstart/ should mark the Step 1 install paragraph with data-install-instructions (visible by default)"
);
for (const store of STORES) {
  assert.ok(homeHtml.includes(store.url), `/ must preserve ${store.browser} install link`);
  assert.ok(quickstartHtml.includes(store.url), `/quickstart/ must preserve ${store.browser} install link`);
}
for (const mdFile of ["index.md", "quickstart.md"]) {
  const mdText = readFileSync(join(DIST_DIR, mdFile), "utf8");
  assert.equal(
    mdText.includes("Compatible extension detected") || mdText.includes("Inference Provider API detected"),
    false,
    `${mdFile} must not contain client-side install detection copy`
  );
}

const builtSiteJs = readFileSync(join(DIST_DIR, "assets", "site.js"), "utf8");
assert.ok(
  builtSiteJs.includes('typeof window.inference?.request === "function"'),
  'site.js must feature-detect typeof window.inference?.request === "function"'
);
assert.equal(
  /\.request\s*\(/.test(builtSiteJs),
  false,
  "site.js must never call window.inference.request()"
);
assert.equal(
  builtSiteJs.includes("experimental"),
  false,
  "site.js must not touch window.inference.experimental"
);
assert.equal(
  builtSiteJs.includes("userAgent"),
  false,
  "site.js must not inspect navigator.userAgent"
);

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
const sitemapLocs = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
assert.deepEqual(
  sitemapLocs,
  ROUTES.map((entry) => `${expectedSiteOrigin}${entry.route}`),
  "sitemap.xml <loc> entries must exactly match origin + route for every built route"
);

// Verify robots.txt, llms.txt, llms-full.txt, and generated sibling .md files.
const robotsTxt = readFileSync(join(DIST_DIR, "robots.txt"), "utf8");
assert.ok(robotsTxt.includes("User-agent: *"), "robots.txt missing User-agent: *");
assert.ok(robotsTxt.includes("Allow: /"), "robots.txt missing Allow: /");
assert.ok(
  robotsTxt.includes(`Sitemap: ${expectedSiteOrigin}/sitemap.xml`),
  "robots.txt missing Sitemap directive"
);

const llmsTxt = readFileSync(join(DIST_DIR, "llms.txt"), "utf8");
for (const entry of ROUTES) {
  const expectedMdLink = `${expectedSiteOrigin}/${entry.mdOut}`;
  assert.ok(llmsTxt.includes(expectedMdLink), `llms.txt missing link to ${expectedMdLink}`);
}
assert.ok(
  llmsTxt.includes(`${expectedSiteOrigin}/llms-full.txt`),
  "llms.txt missing link to llms-full.txt"
);
const escapedOrigin = expectedSiteOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
for (const match of llmsTxt.matchAll(new RegExp(`\\]\\((?:${escapedOrigin})?(/[^)]+)\\)`, "g"))) {
  const target = join(DIST_DIR, match[1].slice(1));
  assert.ok(existsSync(target), `llms.txt broken local link ${match[1]}`);
}

const llmsFullTxt = readFileSync(join(DIST_DIR, "llms-full.txt"), "utf8");
for (const snippet of [
  "Your AI, *on your terms.*",
  "Quickstart",
  "Capability overview",
  "Google AI Studio",
  "Set up *OpenAI*",
  "Set up *Anthropic*",
  "Set up *OpenRouter*",
  "ollama pull gemma4",
  "Ollama Cloud",
  "PayPerQ",
  "Set up *Chrome On-device*",
  "OpenAI-compatible",
  "Data sent to third parties",
  "Troubleshooting",
  "Compatible apps",
]) {
  assert.ok(llmsFullTxt.includes(snippet), `llms-full.txt missing "${snippet}"`);
}

for (const entry of ROUTES) {
  const mdText = readFileSync(join(DIST_DIR, entry.mdOut), "utf8");
  assert.match(mdText, /^#\s+/, `${entry.mdOut} should start with an H1 heading`);
  assert.equal(/<!--@[a-zA-Z0-9_:-]+-->/.test(mdText), false, `${entry.mdOut} contains unresolved template token`);
  assert.equal(PLACEHOLDER_RE.test(mdText), false, `${entry.mdOut} contains placeholder text`);
  const outsideCode = mdText.replace(/```[\s\S]*?```/g, "");
  assert.equal(
    /<(div|section|svg|button|nav|article|aside|details|summary|select|form|dialog)\b/i.test(outsideCode),
    false,
    `${entry.mdOut} contains leaked layout HTML outside code blocks`
  );
}

// Verify provider guide wiring, Options accuracy, and capability grounding.
const EXPECTED_GUIDE_IMAGE_OUTPUT = Object.freeze({
  "/providers/google-ai-studio/": "Output: gemini-nano-banana-3",
  "/providers/openai/": "Output: Curated GPT-6 models",
  "/providers/openrouter/": "Output: Catalog-gated",
  "/providers/payperq/": "Output: Catalog-gated",
});

for (const route of Object.values(PROVIDER_GUIDES)) {
  const html = pageHtml.get(route);
  assert.ok(html, `Missing built HTML for provider guide ${route}`);
  assert.ok(
    providersHtml.includes(`href="${route}"`),
    `/providers/ should link to provider guide ${route}`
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
  const expectedImageOutput = EXPECTED_GUIDE_IMAGE_OUTPUT[route] || "Output: Not supported";
  assert.match(
    html,
    new RegExp(
      `<dl class="provider-meta-grid">[\\s\\S]*?<dt>Images</dt><dd>[^<]*${expectedImageOutput.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</dd>`
    ),
    `${route} should render provider metadata grid with grounded image boundaries`
  );
}

const openaiGuide = pageHtml.get("/providers/openai/");
for (const snippet of [
  "gpt-6-luna",
  "gpt-6.3-astra",
  "https://api.openai.com/v1/responses",
  "Options → Decisions",
  "Options → Speech",
  "gpt-transcribe",
  "gpt-4o-mini-tts",
]) {
  assert.ok(openaiGuide.includes(snippet), `/providers/openai/ missing "${snippet}"`);
}
for (const unsupported of ["gpt-4.1", "gpt-5", "o3"]) {
  assert.equal(
    openaiGuide.includes(unsupported),
    false,
    `/providers/openai/ must not cite unsupported chat model ${unsupported}`
  );
}
assert.equal(
  /\bgpt-4o\b(?!-(?:mini-)?(?:transcribe|tts))/.test(openaiGuide),
  false,
  "/providers/openai/ must not cite unsupported bare gpt-4o chat model"
);

const anthropicGuide = pageHtml.get("/providers/anthropic/");
for (const snippet of [
  "https://api.anthropic.com/v1/messages",
  "claude-sonnet-5-6",
  "web_search_20250305",
  "not supported",
  "Typed decisions",
  "Speech",
]) {
  assert.ok(anthropicGuide.includes(snippet), `/providers/anthropic/ missing "${snippet}"`);
}
assert.equal(
  /Claude 4\.\d/i.test(anthropicGuide),
  false,
  "/providers/anthropic/ must not cite unsupported Claude 4.x models"
);

const openrouterGuide = pageHtml.get("/providers/openrouter/");
for (const snippet of [
  "openrouter/auto",
  "/api/v1/models",
  "openrouter:web_search",
  "Options → Decisions",
  "typesafe/jev-1.13",
  "Options → Speech",
  "openai/gpt-transcribe",
  "mistralai/voxtral-mini-tts-2603",
]) {
  assert.ok(openrouterGuide.includes(snippet), `/providers/openrouter/ missing "${snippet}"`);
}

const onDeviceGuide = pageHtml.get("/providers/on-device/");
const onDeviceText = onDeviceGuide.replace(/<[^>]+>/g, "");
for (const snippet of [
  "chrome://on-device-internals",
  "chrome://flags/#prompt-api-tool-use",
  "Install decision model",
  "Options → Decisions",
  "up to 16 questions",
  "Chrome only",
]) {
  assert.ok(onDeviceText.includes(snippet), `/providers/on-device/ missing "${snippet}"`);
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

// Verify site/mockup/ is removed and vercel.json targets site/dist.
assert.equal(existsSync(join(SITE_DIR, "mockup")), false, "site/mockup/ must be removed");
const vercelConfig = JSON.parse(readFileSync(join(REPO_ROOT, "vercel.json"), "utf8"));
assert.equal(vercelConfig.outputDirectory, "site/dist", "vercel.json must target site/dist");
assert.equal(vercelConfig.buildCommand, "npm --prefix site run check", "vercel.json must run site check");
const headerSources = (vercelConfig.headers || []).map((item) => item.source);
assert.ok(headerSources.includes("/(.*)\\.md"), "vercel.json must configure .md Content-Type header");
assert.ok(headerSources.includes("/llms(-full)?\\.txt"), "vercel.json must configure llms.txt Content-Type header");

// Behavioral tests for site.js install detection using a minimal DOM and real content/inject.js.
function runSiteInstallDetectionHarness(setupWindow) {
  function createMockElement(tagName) {
    return {
      tagName: tagName.toLowerCase(),
      children: [],
      attributes: {},
      dataset: {},
      hidden: false,
      className: "",
      href: "",
      _text: "",
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      getAttribute(name) {
        return Object.hasOwn(this.attributes, name) ? this.attributes[name] : null;
      },
      append(...nodes) {
        for (const node of nodes) {
          this.children.push(typeof node === "string" ? { nodeType: 3, textContent: node } : node);
        }
      },
      replaceChildren(...nodes) {
        this.children = [];
        this.append(...nodes);
      },
      get textContent() {
        if (this.children.length === 0) return this._text;
        return this.children.map((child) => child.textContent).join("");
      },
      set textContent(value) {
        this.children = [];
        this._text = String(value);
      },
    };
  }

  function collectElements(node, predicate, out = []) {
    if (!node || typeof node !== "object" || node.nodeType === 3) return out;
    if (predicate(node)) out.push(node);
    for (const child of node.children || []) {
      collectElements(child, predicate, out);
    }
    return out;
  }

  const landingSlot = createMockElement("div");
  landingSlot.dataset.installStatus = "landing";
  landingSlot.hidden = true;

  const quickstartSlot = createMockElement("div");
  quickstartSlot.dataset.installStatus = "quickstart";
  quickstartSlot.hidden = true;

  const installInstructions = createMockElement("p");
  installInstructions.hidden = false;

  const documentMock = {
    createElement: (tag) => createMockElement(tag),
    createElementNS: (_ns, tag) => createMockElement(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: String(text) }),
    querySelector: () => null,
    querySelectorAll: (selector) => {
      if (selector === "[data-install-status]") return [landingSlot, quickstartSlot];
      if (selector === "[data-install-instructions]") return [installInstructions];
      return [];
    },
    addEventListener() {},
  };

  function HTMLDialogElement() {}
  const windowMock = {
    addEventListener() {},
    getSelection: () => null,
  };
  setupWindow(windowMock);

  vm.runInNewContext(
    builtSiteJs,
    {
      window: windowMock,
      document: documentMock,
      HTMLDialogElement,
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      location: { hash: "", search: "" },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      fetch: async () => ({ ok: false, json: async () => [] }),
      setTimeout,
      clearTimeout,
      RegExp,
      URLSearchParams,
      Object,
      Array,
      String,
      Boolean,
      Math,
    },
    { filename: "site/dist/assets/site.js" }
  );

  return { landingSlot, quickstartSlot, installInstructions, collectElements };
}

// 1. Absent window.inference -> inert.
{
  const { landingSlot, quickstartSlot, installInstructions } = runSiteInstallDetectionHarness(() => {});
  assert.equal(landingSlot.hidden, true);
  assert.equal(landingSlot.children.length, 0);
  assert.equal(quickstartSlot.hidden, true);
  assert.equal(quickstartSlot.children.length, 0);
  assert.equal(installInstructions.hidden, false);
}

// 2. Non-function request or throwing window.inference getter -> inert without throwing.
for (const setup of [
  (w) => {
    w.inference = { request: true };
  },
  (w) => {
    Object.defineProperty(w, "inference", {
      get() {
        throw new Error("blocked");
      },
    });
  },
]) {
  const { landingSlot, quickstartSlot, installInstructions } = runSiteInstallDetectionHarness(setup);
  assert.equal(landingSlot.hidden, true);
  assert.equal(landingSlot.children.length, 0);
  assert.equal(quickstartSlot.hidden, true);
  assert.equal(quickstartSlot.children.length, 0);
  assert.equal(installInstructions.hidden, false);
}

// 3. Installed with real content/inject.js getFeatures() snapshot + throwing request() spy.
{
  const injectSource = readFileSync(join(REPO_ROOT, "content", "inject.js"), "utf8");
  const injectWindow = { addEventListener() {}, removeEventListener() {} };
  injectWindow.top = injectWindow;
  vm.runInNewContext(
    injectSource,
    { window: injectWindow, Object, Math, Map, Set, Promise, Error, Symbol },
    { filename: "content/inject.js" }
  );
  const realInference = injectWindow.inference;

  let requestCalled = false;
  const { landingSlot, quickstartSlot, installInstructions, collectElements } = runSiteInstallDetectionHarness((w) => {
    w.inference = {
      request() {
        requestCalled = true;
        throw new Error("site.js must never call window.inference.request()");
      },
      getFeatures: () => realInference.getFeatures(),
    };
  });

  assert.equal(requestCalled, false, "site.js must not call window.inference.request()");
  assert.equal(landingSlot.hidden, false);
  assert.equal(quickstartSlot.hidden, false);
  assert.equal(installInstructions.hidden, true);
  assert.match(landingSlot.textContent, /Compatible extension detected/);
  assert.equal(
    /Inference Bridge|window\.inference/.test(landingSlot.textContent),
    false,
    "Landing status should stay vendor-neutral and free of developer jargon"
  );
  assert.match(quickstartSlot.textContent, /Inference Provider API detected/);
  assert.equal(
    quickstartSlot.textContent.includes("Inference Bridge detected"),
    false,
    "Quickstart status must not assume Inference Bridge is the only IPA provider"
  );

  // Verify rendered links match valid built routes and fragments.
  const landingLinks = collectElements(landingSlot, (el) => el.tagName === "a").map((el) => el.href);
  assert.deepEqual(landingLinks, ["/quickstart/#configure"]);
  const quickstartLinks = collectElements(quickstartSlot, (el) => el.tagName === "a").map((el) => el.href);
  assert.deepEqual(quickstartLinks, ["#configure", "/apps/"]);
  for (const href of landingLinks) {
    const [pathname, hash] = href.split("#");
    assert.ok(routeToFile.has(pathname), `Invalid landing status route ${href}`);
    if (hash) assert.ok(pageIds.get(pathname).has(hash), `Invalid landing status fragment ${href}`);
  }
  assert.ok(pageIds.get("/quickstart/").has("configure"), "Missing #configure fragment on /quickstart/");
  assert.ok(routeToFile.has("/apps/"), "Missing /apps/ route");

  // Verify heading hierarchy (no heading inside landing hero status; h3 inside quickstart step 1).
  assert.equal(
    collectElements(landingSlot, (el) => /^h[1-6]$/.test(el.tagName)).length,
    0,
    "Landing hero status must not inject a skipped heading level"
  );
  assert.equal(
    collectElements(quickstartSlot, (el) => el.tagName === "h3").length,
    1,
    "Quickstart step 1 status must use h3"
  );

  // Verify advertised capabilities match real content/inject.js getFeatures().
  const pillsWrap = collectElements(quickstartSlot, (el) => el.className === "pills")[0];
  assert.ok(pillsWrap, "Quickstart status should render capability pills");
  assert.deepEqual(
    pillsWrap.children.map((el) => el.textContent),
    ["Chat", "Vision", "Tools", "Web search", "Image output", "Decisions", "Speech"]
  );
}

// 4. Installed without getFeatures() or with throwing getFeatures() -> still renders confirmation cleanly.
for (const setup of [
  (w) => {
    w.inference = { request() {} };
  },
  (w) => {
    w.inference = {
      request() {},
      getFeatures() {
        throw new Error("getFeatures failed");
      },
    };
  },
]) {
  const { landingSlot, quickstartSlot, installInstructions, collectElements } = runSiteInstallDetectionHarness(setup);
  assert.equal(landingSlot.hidden, false);
  assert.equal(quickstartSlot.hidden, false);
  assert.equal(installInstructions.hidden, true);
  assert.match(landingSlot.textContent, /Compatible extension detected/);
  assert.match(quickstartSlot.textContent, /Inference Provider API detected/);
  assert.equal(
    collectElements(quickstartSlot, (el) => el.className === "install-status-caps").length,
    0,
    "Quickstart status must omit capability pills when getFeatures() is absent or throws"
  );
}

console.log(
  `site check passed: ${buildResult.routes} routes, ${buildResult.markdownFiles} markdown files, ${buildResult.searchEntries} search entries, metadata sync (v${manifest.version}), SEO/OG/llms.txt, install detection, equal browser CTAs, and packaging isolation verified.`
);
