// Static site builder for Inference Bridge.
// Reads site/src/** and extension metadata (manifest.json, PRIVACY.md,
// src/providers/, ui/compat-presets.js) and emits clean routes, sibling .md
// files, OG images, sitemap.xml, robots.txt, llms.txt, llms-full.txt, and
// search-index.json into site/dist/.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { htmlToMarkdown } from "./lib/html-to-md.mjs";
import { replaceIconSlots } from "./lib/icons.mjs";
import {
  createHighlighterInstance,
  escapeHtml,
  highlightCode,
  renderPrivacyMarkdown,
  unescapeHtml,
} from "./lib/markdown.mjs";
import {
  loadExtensionMetadata,
  renderCapabilityMatrixHtml,
  renderCompatPresetsTableHtml,
  renderInstallLinksHtml,
  renderProviderCardsHtml,
  renderProviderMetaBlockHtml,
  renderProviderSearchFieldHtml,
  STORES,
} from "./lib/metadata.mjs";

const SITE_DIR = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(SITE_DIR, "src");
const PAGES_DIR = join(SRC_DIR, "pages");
const DIST_DIR = join(SITE_DIR, "dist");

// Production origin; overridable via SITE_URL env var.
export const DEFAULT_SITE_URL = "https://inferencebridge.app";

export const ROUTES = Object.freeze([
  {
    file: "index.html",
    route: "/",
    out: "index.html",
    mdOut: "index.md",
    ogImage: "home.png",
  },
  {
    file: "quickstart.html",
    route: "/quickstart/",
    out: "quickstart/index.html",
    mdOut: "quickstart.md",
    ogImage: "quickstart.png",
  },
  {
    file: "providers.html",
    route: "/providers/",
    out: "providers/index.html",
    mdOut: "providers.md",
    ogImage: "providers.png",
  },
  {
    file: "provider-google-ai-studio.html",
    route: "/providers/google-ai-studio/",
    out: "providers/google-ai-studio/index.html",
    mdOut: "providers/google-ai-studio.md",
    ogImage: "provider-google-ai-studio.png",
  },
  {
    file: "provider-openai.html",
    route: "/providers/openai/",
    out: "providers/openai/index.html",
    mdOut: "providers/openai.md",
    ogImage: "provider-openai.png",
  },
  {
    file: "provider-anthropic.html",
    route: "/providers/anthropic/",
    out: "providers/anthropic/index.html",
    mdOut: "providers/anthropic.md",
    ogImage: "provider-anthropic.png",
  },
  {
    file: "provider-openrouter.html",
    route: "/providers/openrouter/",
    out: "providers/openrouter/index.html",
    mdOut: "providers/openrouter.md",
    ogImage: "provider-openrouter.png",
  },
  {
    file: "provider-ollama.html",
    route: "/providers/ollama/",
    out: "providers/ollama/index.html",
    mdOut: "providers/ollama.md",
    ogImage: "provider-ollama.png",
  },
  {
    file: "provider-ollama-cloud.html",
    route: "/providers/ollama-cloud/",
    out: "providers/ollama-cloud/index.html",
    mdOut: "providers/ollama-cloud.md",
    ogImage: "provider-ollama-cloud.png",
  },
  {
    file: "provider-payperq.html",
    route: "/providers/payperq/",
    out: "providers/payperq/index.html",
    mdOut: "providers/payperq.md",
    ogImage: "provider-payperq.png",
  },
  {
    file: "provider-on-device.html",
    route: "/providers/on-device/",
    out: "providers/on-device/index.html",
    mdOut: "providers/on-device.md",
    ogImage: "provider-on-device.png",
  },
  {
    file: "provider-openai-compatible.html",
    route: "/providers/openai-compatible/",
    out: "providers/openai-compatible/index.html",
    mdOut: "providers/openai-compatible.md",
    ogImage: "provider-openai-compatible.png",
  },
  {
    file: "privacy.html",
    route: "/privacy/",
    out: "privacy/index.html",
    mdOut: "privacy.md",
    ogImage: "privacy.png",
  },
  {
    file: "faq.html",
    route: "/faq/",
    out: "faq/index.html",
    mdOut: "faq.md",
    ogImage: "faq.png",
  },
  {
    file: "apps.html",
    route: "/apps/",
    out: "apps/index.html",
    mdOut: "apps.md",
    ogImage: "apps.png",
  },
]);

function parsePageMeta(source, filename) {
  const match = source.match(/^<!--@meta\s+(\{[\s\S]*?\})\s*-->\s*/);
  if (!match) {
    throw new Error(`Missing <!--@meta {...} --> header in ${filename}`);
  }
  const meta = JSON.parse(match[1]);
  const body = source.slice(match[0].length);
  return { meta, body };
}

function markCurrentSidebar(html, route) {
  const cleared = html.replaceAll(' aria-current="page"', "");
  return cleared.replaceAll(`<a href="${route}">`, `<a href="${route}" aria-current="page">`);
}

function markCurrentPrimaryNav(html, navTarget) {
  if (!navTarget) return html;
  return html.replace(
    /(<nav\b[^>]*id="navigation"[^>]*>)([\s\S]*?)(<\/nav>)/,
    (_full, open, inner, close) => {
      const updated = inner
        .replaceAll(' aria-current="page"', "")
        .replace(`<a href="${navTarget}">`, `<a href="${navTarget}" aria-current="page">`);
      return `${open}${updated}${close}`;
    }
  );
}

function highlightCodeBlocks(html, highlighter) {
  return html.replace(
    /<pre><code([^>]*)data-lang="([^"]+)"([^>]*)>([\s\S]*?)<\/code><\/pre>/g,
    (_full, beforeAttrs, lang, afterAttrs, inner) => {
      const attrs = `${beforeAttrs}${afterAttrs}`.trim();
      const rawCode = unescapeHtml(inner);
      const highlighted = highlightCode(rawCode, lang, highlighter);
      const attrSuffix = attrs ? ` ${attrs}` : "";
      return `<pre><code${attrSuffix}>${highlighted}</code></pre>`;
    }
  );
}

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&nbsp;", " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractIdSections(html) {
  const sections = [];
  const openRe = /<section\b([^>]*)>/gi;
  let openMatch;
  while ((openMatch = openRe.exec(html)) !== null) {
    const attrs = openMatch[1];
    const idMatch = attrs.match(/\bid="([^"]+)"/);
    if (!idMatch) continue;

    const bodyStart = openMatch.index + openMatch[0].length;
    let depth = 1;
    const tagRe = /<\/?section\b[^>]*>/gi;
    tagRe.lastIndex = bodyStart;
    let bodyEnd = -1;
    let tagMatch;
    while ((tagMatch = tagRe.exec(html)) !== null) {
      if (/^<\/section/i.test(tagMatch[0])) {
        depth -= 1;
        if (depth === 0) {
          bodyEnd = tagMatch.index;
          break;
        }
      } else {
        depth += 1;
      }
    }
    if (bodyEnd === -1) continue;
    sections.push({ id: idMatch[1], body: html.slice(bodyStart, bodyEnd) });
  }
  return sections;
}

function searchablePageHtml(mainHtml) {
  // Docs pages nest the shared sidebar (and privacy ToC) inside <main>.
  // Index the article body so page-level hits stay about that page.
  const articleMatch = mainHtml.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  return articleMatch ? articleMatch[1] : mainHtml;
}

function extractSearchEntries(fullHtml, meta, route) {
  const mainMatch = fullHtml.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  if (!mainMatch) return [];
  const pageHtml = searchablePageHtml(mainMatch[1]);

  const entries = [];
  const seenUrls = new Set();

  for (const { id, body } of extractIdSections(pageHtml)) {
    const headingMatch = body.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i);
    if (!headingMatch) continue;

    const cleanHeadingHtml = headingMatch[1].replace(/<span>\d+<\/span>/gi, "");
    const title = stripTags(cleanHeadingHtml).trim();
    const text = stripTags(body);
    if (!title || !text) continue;

    const url = `${route}#${id}`;
    if (seenUrls.has(url)) continue;
    seenUrls.add(url);

    const excerptSource = text.startsWith(title) ? text.slice(title.length).trim() : text;
    const excerpt =
      excerptSource.length > 130
        ? `${excerptSource.slice(0, 127).trimEnd()}…`
        : excerptSource;

    entries.push({
      title,
      page: meta.title,
      group: meta.group ?? "Docs",
      icon: meta.icon ?? "book",
      url,
      excerpt: excerpt || meta.description || meta.title,
      text: `${meta.title} ${title} ${text}`,
    });
  }

  const pageText = stripTags(pageHtml);
  entries.unshift({
    title: meta.title,
    page: meta.title,
    group: meta.group ?? "Docs",
    icon: meta.icon ?? "book",
    url: route,
    excerpt: meta.description ?? meta.title,
    text: `${meta.title} ${meta.description ?? ""} ${pageText}`,
  });

  return entries;
}

function formatSiteUrl(path, siteOrigin) {
  return siteOrigin ? `${siteOrigin}${path}` : path;
}

export function renderSitemapXml(routes, siteOrigin) {
  const urls = routes
    .map((entry) => `  <url><loc>${escapeHtml(formatSiteUrl(entry.route, siteOrigin))}</loc></url>`)
    .join("\n");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    urls,
    `</urlset>`,
    "",
  ].join("\n");
}

export function renderRobotsTxt(siteOrigin) {
  return [
    "User-agent: *",
    "Allow: /",
    "",
    `Sitemap: ${formatSiteUrl("/sitemap.xml", siteOrigin)}`,
    "",
  ].join("\n");
}

export function renderLlmsTxt(pageEntries, siteOrigin, version) {
  const byFile = new Map(pageEntries.map((entry) => [entry.file, entry]));
  const docFiles = [
    "index.html",
    "quickstart.html",
    "providers.html",
    "apps.html",
    "privacy.html",
    "faq.html",
  ];
  const guideFiles = [
    "provider-google-ai-studio.html",
    "provider-openai.html",
    "provider-anthropic.html",
    "provider-openrouter.html",
    "provider-ollama.html",
    "provider-ollama-cloud.html",
    "provider-payperq.html",
    "provider-on-device.html",
    "provider-openai-compatible.html",
  ];

  const formatEntryLine = (file) => {
    const entry = byFile.get(file);
    return `- [${entry.meta.title}](${formatSiteUrl(`/${entry.mdOut}`, siteOrigin)}): ${entry.meta.description}`;
  };

  const storeLines = STORES.map(
    ({ browser, platforms, url }) => `- [${browser} (${platforms})](${url})`
  );

  return [
    "# Inference Bridge",
    "",
    `> Browser extension (v${version}) for Chrome, Firefox, and Safari that implements the [Inference Provider API (IPA)](https://inferenceproviderapi.com/). Connects compatible web apps via \`window.inference\` to user-chosen local or cloud AI providers, with per-site, per-capability approvals and local API key isolation.`,
    "",
    "All site pages are available as clean Markdown sibling files (for example `/` → `/index.md`, `/quickstart/` → `/quickstart.md`, and `/providers/ollama/` → `/providers/ollama.md`).",
    "",
    "## Documentation",
    "",
    ...docFiles.map(formatEntryLine),
    "",
    "## Provider Setup Guides",
    "",
    ...guideFiles.map(formatEntryLine),
    "",
    "## Full Context",
    "",
    `- [Full documentation bundle (llms-full.txt)](${formatSiteUrl("/llms-full.txt", siteOrigin)}): Combined single-file context containing all core pages, provider setup guides, capability tables, and the privacy policy.`,
    "",
    "## Optional",
    "",
    "- [GitHub Repository](https://github.com/SamSamskies/inference-bridge): Extension source code, unit/conformance tests, and release docs.",
    ...storeLines,
    "- [Inference Provider API (IPA)](https://inferenceproviderapi.com/): Vendor-neutral specification and developer documentation.",
    "- [IPA Specification (SPEC.md)](https://github.com/SamSamskies/inference-provider-api/blob/main/SPEC.md): Canonical normative specification.",
    "",
  ].join("\n");
}

export function renderLlmsFullTxt(docMarkdowns, siteOrigin, version) {
  const sections = [
    [
      "# Inference Bridge — Full Documentation Context",
      "",
      `Combined machine-readable context generated from the Inference Bridge v${version} website documentation, synchronized provider capability tables, and canonical \`PRIVACY.md\`.`,
    ].join("\n"),
    ...docMarkdowns.map(({ route, mdOut, markdown }) =>
      [
        `Source: ${formatSiteUrl(`/${mdOut}`, siteOrigin)} (HTML: ${formatSiteUrl(route, siteOrigin)})`,
        "",
        markdown.trim(),
      ].join("\n")
    ),
  ];
  return `${sections.join("\n\n---\n\n")}\n`;
}

export async function buildSite(options = {}) {
  const siteOrigin = (options.siteUrl ?? process.env.SITE_URL ?? DEFAULT_SITE_URL).replace(/\/+$/, "");
  const baseLayout = readFileSync(join(SRC_DIR, "layouts", "base.html"), "utf8");
  const sidebarLayout = readFileSync(join(SRC_DIR, "layouts", "sidebar.html"), "utf8");
  const metadata = loadExtensionMetadata();
  const providerById = new Map(metadata.providers.map((provider) => [provider.id, provider]));

  const assetsSrcDir = join(SRC_DIR, "assets");
  const ogSrcDir = join(assetsSrcDir, "site-og");

  rmSync(DIST_DIR, { recursive: true, force: true });
  mkdirSync(join(DIST_DIR, "assets"), { recursive: true });
  mkdirSync(join(DIST_DIR, "og"), { recursive: true });

  cpSync(assetsSrcDir, join(DIST_DIR, "assets"), {
    recursive: true,
    filter: (src) => src !== ogSrcDir && !src.startsWith(`${ogSrcDir}/`) && !src.startsWith(`${ogSrcDir}\\`),
  });
  cpSync(ogSrcDir, join(DIST_DIR, "og"), {
    recursive: true,
    filter: (src) => src === ogSrcDir || src.endsWith(".png"),
  });

  const highlighter = await createHighlighterInstance();
  const searchEntries = [];
  const docMarkdowns = [];
  const pageEntries = [];
  let markdownFiles = 0;

  try {
    const knownFiles = new Set(ROUTES.map((entry) => entry.file));
    for (const file of readdirSync(PAGES_DIR)) {
      if (file.endsWith(".html") && !knownFiles.has(file)) {
        throw new Error(`Unregistered page in site/src/pages/: ${file}`);
      }
    }

    const privacyRendered = renderPrivacyMarkdown(metadata.privacyMarkdown, {
      highlighter,
    });
    const privacyTocHtml = privacyRendered.headings
      .filter((heading) => heading.level === 2)
      .map(
        (heading) =>
          `<a href="#${escapeHtml(heading.id)}">${escapeHtml(heading.text)}</a>`
      )
      .join("\n      ");

    const compactInstallHtml = renderInstallLinksHtml({ compact: true });
    const dialogInstallHtml = renderInstallLinksHtml({ compact: false });
    const providerCardsHtml = renderProviderCardsHtml(metadata.providers);
    const providerSearchFieldHtml = renderProviderSearchFieldHtml(metadata.providers);
    const capabilityMatrixHtml = renderCapabilityMatrixHtml(metadata.providers);
    const compatPresetsTableHtml = renderCompatPresetsTableHtml(
      metadata.compatPresets,
      metadata.safariCompatPresetIds
    );

    for (const entry of ROUTES) {
      const source = readFileSync(join(PAGES_DIR, entry.file), "utf8");
      const { meta, body } = parsePageMeta(source, entry.file);
      pageEntries.push({ ...entry, meta });

      let preparedBody = body
        .replace("<!--@sidebar-->", markCurrentSidebar(sidebarLayout, entry.route))
        .replaceAll("<!--@install-links-compact-->", compactInstallHtml)
        .replace("<!--@provider-cards-->", providerCardsHtml)
        .replace("<!--@provider-search-field-->", providerSearchFieldHtml)
        .replace("<!--@provider-count-->", String(metadata.providers.length))
        .replace("<!--@capability-matrix-->", capabilityMatrixHtml)
        .replace("<!--@compat-presets-table-->", compatPresetsTableHtml)
        .replace("<!--@privacy-updated-->", escapeHtml(privacyRendered.updated || metadata.privacyUpdated))
        .replace("<!--@privacy-toc-->", privacyTocHtml)
        .replace("<!--@privacy-body-->", privacyRendered.html)
        .replace(/<!--@provider-meta:([a-z0-9-]+)-->/g, (_match, providerId) => {
          const provider = providerById.get(providerId);
          if (!provider) {
            throw new Error(`Unknown provider metadata token "${providerId}" in ${entry.file}`);
          }
          return renderProviderMetaBlockHtml(provider);
        });

      const pageMarkdown = htmlToMarkdown(preparedBody, { title: meta.title });
      const mdOutPath = join(DIST_DIR, entry.mdOut);
      mkdirSync(dirname(mdOutPath), { recursive: true });
      writeFileSync(mdOutPath, pageMarkdown, "utf8");
      docMarkdowns.push({ route: entry.route, mdOut: entry.mdOut, markdown: pageMarkdown });
      markdownFiles += 1;

      preparedBody = highlightCodeBlocks(preparedBody, highlighter);

      const pageTitle =
        entry.route === "/" ? meta.title : `${meta.title} — Inference Bridge`;
      const extraScripts = meta.extraScripts ? `\n  ${meta.extraScripts}` : "";
      const canonicalUrl = formatSiteUrl(entry.route, siteOrigin);
      const mdUrl = formatSiteUrl(`/${entry.mdOut}`, siteOrigin);
      const ogImageUrl = formatSiteUrl(`/og/${entry.ogImage}`, siteOrigin);
      const ogImageAlt = meta.ogImageAlt ?? pageTitle;

      let html = baseLayout
        .replaceAll("<!--@title-->", escapeHtml(pageTitle))
        .replaceAll("<!--@description-->", escapeHtml(meta.description ?? ""))
        .replaceAll("<!--@canonical-->", escapeHtml(canonicalUrl))
        .replaceAll("<!--@mdUrl-->", escapeHtml(mdUrl))
        .replaceAll("<!--@ogImage-->", escapeHtml(ogImageUrl))
        .replaceAll("<!--@ogImageAlt-->", escapeHtml(ogImageAlt))
        .replace("<!--@extraScripts-->", extraScripts)
        .replaceAll("<!--@version-->", escapeHtml(metadata.version))
        .replaceAll("<!--@install-links-dialog-->", dialogInstallHtml)
        .replace("<!--@content-->", preparedBody);

      html = replaceIconSlots(html);
      html = markCurrentPrimaryNav(html, meta.nav);

      const outPath = join(DIST_DIR, entry.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, html, "utf8");

      searchEntries.push(...extractSearchEntries(html, meta, entry.route));
    }

    writeFileSync(
      join(DIST_DIR, "search-index.json"),
      JSON.stringify(searchEntries),
      "utf8"
    );
    writeFileSync(
      join(DIST_DIR, "sitemap.xml"),
      renderSitemapXml(ROUTES, siteOrigin),
      "utf8"
    );
    writeFileSync(
      join(DIST_DIR, "robots.txt"),
      renderRobotsTxt(siteOrigin),
      "utf8"
    );
    writeFileSync(
      join(DIST_DIR, "llms.txt"),
      renderLlmsTxt(pageEntries, siteOrigin, metadata.version),
      "utf8"
    );
    writeFileSync(
      join(DIST_DIR, "llms-full.txt"),
      renderLlmsFullTxt(docMarkdowns, siteOrigin, metadata.version),
      "utf8"
    );
  } finally {
    highlighter.dispose();
  }

  return {
    routes: ROUTES.length,
    markdownFiles,
    searchEntries: searchEntries.length,
    version: metadata.version,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = await buildSite();
  console.log(
    `Built ${result.routes} routes, ${result.markdownFiles} markdown files, and ${result.searchEntries} search entries (v${result.version}) into site/dist/`
  );
}
