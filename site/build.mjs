// Static site builder for Inference Bridge.
// Reads site/src/** and extension metadata (manifest.json, PRIVACY.md,
// src/providers/, ui/compat-presets.js) and emits clean routes + search-index.json
// into site/dist/.
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
} from "./lib/metadata.mjs";

const SITE_DIR = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = join(SITE_DIR, "src");
const PAGES_DIR = join(SRC_DIR, "pages");
const DIST_DIR = join(SITE_DIR, "dist");

// Placeholder production origin until #184 finalizes the dedicated custom domain.
export const DEFAULT_SITE_URL = "https://inference-bridge.vercel.app";

export const ROUTES = Object.freeze([
  { file: "index.html", route: "/", out: "index.html" },
  { file: "quickstart.html", route: "/quickstart/", out: "quickstart/index.html" },
  { file: "providers.html", route: "/providers/", out: "providers/index.html" },
  {
    file: "provider-google-ai-studio.html",
    route: "/providers/google-ai-studio/",
    out: "providers/google-ai-studio/index.html",
  },
  { file: "provider-ollama.html", route: "/providers/ollama/", out: "providers/ollama/index.html" },
  {
    file: "provider-ollama-cloud.html",
    route: "/providers/ollama-cloud/",
    out: "providers/ollama-cloud/index.html",
  },
  {
    file: "provider-payperq.html",
    route: "/providers/payperq/",
    out: "providers/payperq/index.html",
  },
  {
    file: "provider-openai-compatible.html",
    route: "/providers/openai-compatible/",
    out: "providers/openai-compatible/index.html",
  },
  { file: "privacy.html", route: "/privacy/", out: "privacy/index.html" },
  { file: "faq.html", route: "/faq/", out: "faq/index.html" },
  { file: "apps.html", route: "/apps/", out: "apps/index.html" },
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

export function renderSitemapXml(routes, siteOrigin) {
  const urls = routes
    .map((entry) => `  <url><loc>${escapeHtml(`${siteOrigin}${entry.route}`)}</loc></url>`)
    .join("\n");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`,
    urls,
    `</urlset>`,
    "",
  ].join("\n");
}

export async function buildSite() {
  const siteOrigin = (process.env.SITE_URL || DEFAULT_SITE_URL).replace(/\/+$/, "");
  const baseLayout = readFileSync(join(SRC_DIR, "layouts", "base.html"), "utf8");
  const sidebarLayout = readFileSync(join(SRC_DIR, "layouts", "sidebar.html"), "utf8");
  const metadata = loadExtensionMetadata();
  const providerById = new Map(metadata.providers.map((provider) => [provider.id, provider]));

  rmSync(DIST_DIR, { recursive: true, force: true });
  mkdirSync(join(DIST_DIR, "assets"), { recursive: true });
  cpSync(join(SRC_DIR, "assets"), join(DIST_DIR, "assets"), { recursive: true });

  const highlighter = await createHighlighterInstance();
  const searchEntries = [];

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

      preparedBody = highlightCodeBlocks(preparedBody, highlighter);

      const pageTitle =
        entry.route === "/" ? meta.title : `${meta.title} — Inference Bridge`;
      const extraScripts = meta.extraScripts ? `\n  ${meta.extraScripts}` : "";

      let html = baseLayout
        .replaceAll("<!--@title-->", escapeHtml(pageTitle))
        .replaceAll("<!--@description-->", escapeHtml(meta.description ?? ""))
        .replace("<!--@extraScripts-->", extraScripts)
        .replaceAll("<!--@version-->", escapeHtml(metadata.version))
        .replace("<!--@install-links-dialog-->", dialogInstallHtml)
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
  } finally {
    highlighter.dispose();
  }

  return {
    routes: ROUTES.length,
    searchEntries: searchEntries.length,
    version: metadata.version,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = await buildSite();
  console.log(
    `Built ${result.routes} routes and ${result.searchEntries} search entries (v${result.version}) into site/dist/`
  );
}
