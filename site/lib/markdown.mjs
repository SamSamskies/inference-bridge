// Shared Markdown + Shiki rendering helpers used by build.mjs and check.mjs.
import { Marked } from "marked";
import { createHighlighter } from "shiki";
import { renderIcon } from "./icons.mjs";

const SHIKI_THEME = "tokyo-night";
const SHIKI_LANGS = ["js", "ts", "html", "bash", "json", "css", "markdown"];

const LANG_ALIASES = new Map([
  ["javascript", "js"],
  ["mjs", "js"],
  ["cjs", "js"],
  ["typescript", "ts"],
  ["tsx", "ts"],
  ["jsx", "js"],
  ["sh", "bash"],
  ["shell", "bash"],
  ["zsh", "bash"],
  ["md", "markdown"],
]);

/** Escape HTML special characters for safe text/attribute emission. */
export function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Unescape basic HTML entities from HTML-authored code blocks before highlighting. */
export function unescapeHtml(str) {
  return String(str)
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");
}

/** Create a GitHub-style heading slug from plain heading text. */
export function slugify(text) {
  return String(text)
    .toLowerCase()
    .trim()
    .replace(/<[^>]*>/g, "")
    .replace(/[`'".,/#!$%^&*;:{}=~()?[\]\\]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function createSlugger() {
  const slugCounts = new Map();
  return (text) => {
    const base = slugify(text) || "section";
    const count = slugCounts.get(base) ?? 0;
    slugCounts.set(base, count + 1);
    return count === 0 ? base : `${base}-${count}`;
  };
}

/** Initialize a reusable Shiki highlighter instance. */
export async function createHighlighterInstance() {
  return createHighlighter({
    themes: [SHIKI_THEME],
    langs: SHIKI_LANGS,
  });
}

function normalizeLang(lang) {
  if (!lang) return null;
  const clean = String(lang).trim().toLowerCase();
  const mapped = LANG_ALIASES.get(clean) ?? clean;
  return SHIKI_LANGS.includes(mapped) ? mapped : null;
}

/**
 * Highlight code to inner token HTML suitable for placing inside <code>...</code>.
 * Falls back to escaped plain text if the language is absent or unsupported.
 */
export function highlightCode(code, lang, highlighter) {
  const normalized = normalizeLang(lang);
  if (!normalized || !highlighter) {
    return escapeHtml(code);
  }
  const { tokens } = highlighter.codeToTokens(code, {
    lang: normalized,
    theme: SHIKI_THEME,
  });
  return tokens
    .map((line) =>
      line
        .map((token) => {
          const content = escapeHtml(token.content);
          const styles = [];
          if (token.color) styles.push(`color:${token.color}`);
          if (token.fontStyle && (token.fontStyle & 1)) styles.push("font-style:italic");
          if (token.fontStyle && (token.fontStyle & 2)) styles.push("font-weight:600");
          return styles.length ? `<span style="${styles.join(";")}">${content}</span>` : content;
        })
        .join("")
    )
    .join("\n");
}

function renderTableHtml(token, parser) {
  const headerCells = token.header
    .map((cell) => {
      const align = cell.align ? ` style="text-align:${cell.align}"` : "";
      return `<th scope="col"${align}>${parser.parseInline(cell.tokens)}</th>`;
    })
    .join("");
  const bodyRows = token.rows
    .map((row) => {
      const cells = row
        .map((cell, idx) => {
          const align = cell.align ? ` style="text-align:${cell.align}"` : "";
          const label = unescapeHtml(cell.text ?? "").replace(/<[^>]*>/g, "").trim();
          const colLabel = unescapeHtml(token.header[idx]?.text ?? "").replace(/<[^>]*>/g, "").trim();
          if (idx === 0) {
            return `<th scope="row"${align}>${parser.parseInline(cell.tokens)}</th>`;
          }
          return `<td data-label="${escapeHtml(colLabel || label)}"${align}>${parser.parseInline(cell.tokens)}</td>`;
        })
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("\n");
  const firstHeader = unescapeHtml(token.header[0]?.text ?? "").replace(/<[^>]*>/g, "").trim();
  const ariaLabel = firstHeader ? `${firstHeader} table` : "Data table";
  return `<div class="table-wrap" role="region" aria-label="${escapeHtml(ariaLabel)}" tabindex="0"><table><thead><tr>${headerCells}</tr></thead><tbody>${bodyRows}</tbody></table></div>\n`;
}

function renderCodeBlockHtml({ text, lang, codeId, highlighter }) {
  const labelLang = lang ? escapeHtml(lang.trim()) : "text";
  const highlighted = highlightCode(text, lang, highlighter);
  return [
    `<div class="snippet">`,
    `  <pre><code id="${escapeHtml(codeId)}">${highlighted}</code></pre>`,
    `  <button type="button" aria-label="Copy ${labelLang} snippet">${renderIcon("copy")}</button>`,
    `</div>\n`,
  ].join("\n");
}

/**
 * Render Markdown to HTML with Shiki code blocks, responsive table wrappers,
 * and unique heading anchors.
 */
export function renderMarkdown(markdown, { highlighter, idPrefix = "md" } = {}) {
  const headings = [];
  const uniqueSlug = createSlugger();
  let codeCounter = 0;

  const marked = new Marked({ gfm: true, breaks: false });
  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const plain = unescapeHtml(inner.replace(/<[^>]*>/g, "")).trim();
        const id = uniqueSlug(plain);
        headings.push({ level: depth, id, text: plain });
        if (depth >= 2 && depth <= 4) {
          return `<h${depth} id="${id}" tabindex="-1">${inner}<a class="anchor" href="#${id}" aria-label="Link to ${escapeHtml(plain)}">#</a></h${depth}>\n`;
        }
        return `<h${depth} id="${id}">${inner}</h${depth}>\n`;
      },
      code({ text, lang }) {
        codeCounter += 1;
        return renderCodeBlockHtml({
          text,
          lang,
          codeId: `${idPrefix}-code-${codeCounter}`,
          highlighter,
        });
      },
      table(token) {
        return renderTableHtml(token, this.parser);
      },
    },
  });

  const html = marked.parse(markdown);
  return { html, headings };
}

/**
 * Render canonical PRIVACY.md into sectioned HTML (<section id="..."> per h2),
 * extracting the updated date and h2 ToC headings.
 */
export function renderPrivacyMarkdown(markdown, { highlighter, idPrefix = "privacy" } = {}) {
  const marked = new Marked({ gfm: true, breaks: false });
  const rawTokens = marked.lexer(markdown);

  let title = "Privacy Policy";
  let updated = "";
  const bodyTokens = [];
  let seenH1 = false;
  let seenUpdated = false;

  for (const token of rawTokens) {
    if (!seenH1 && token.type === "heading" && token.depth === 1) {
      seenH1 = true;
      title = token.text.trim();
      continue;
    }
    if (seenH1 && !seenUpdated && token.type === "paragraph") {
      const updatedMatch = token.text.trim().match(/^\*\*Last updated:\*\*\s*(.+)$/);
      if (updatedMatch) {
        seenUpdated = true;
        updated = updatedMatch[1].trim();
        continue;
      }
    }
    bodyTokens.push(token);
  }

  const headings = [];
  const uniqueSlug = createSlugger();
  let codeCounter = 0;

  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        const plain = unescapeHtml(inner.replace(/<[^>]*>/g, "")).trim();
        const id = uniqueSlug(plain);
        if (depth === 2) {
          // id lives on the enclosing <section id="..."> to avoid duplicate IDs.
          headings.push({ level: 2, id, text: plain });
          return `<h2>${inner}</h2>\n`;
        }
        headings.push({ level: depth, id, text: plain });
        return `<h${depth} id="${id}" tabindex="-1">${inner}</h${depth}>\n`;
      },
      code({ text, lang }) {
        codeCounter += 1;
        return renderCodeBlockHtml({
          text,
          lang,
          codeId: `${idPrefix}-code-${codeCounter}`,
          highlighter,
        });
      },
      table(token) {
        return renderTableHtml(token, this.parser);
      },
    },
  });

  const introTokens = [];
  const sections = [];
  let activeSection = null;
  let sectionCounter = 0;

  for (const token of bodyTokens) {
    if (token.type === "heading" && token.depth === 2) {
      sectionCounter += 1;
      const plainHeading = unescapeHtml(marked.parseInline(token.text).replace(/<[^>]*>/g, "")).trim();
      const previewId = slugify(plainHeading) || `section-${sectionCounter}`;
      activeSection = { previewId, tokens: [token] };
      sections.push(activeSection);
    } else if (activeSection) {
      activeSection.tokens.push(token);
    } else {
      introTokens.push(token);
    }
  }

  const parts = [];
  if (introTokens.length) {
    introTokens.links = rawTokens.links;
    const introHtml = marked.parser(introTokens);
    if (introHtml.trim()) {
      parts.push(`<div class="privacy-intro">\n${introHtml}</div>`);
    }
  }

  for (const section of sections) {
    const headingCountBefore = headings.length;
    section.tokens.links = rawTokens.links;
    const sectionHtml = marked.parser(section.tokens);
    const h2Heading = headings.slice(headingCountBefore).find((h) => h.level === 2);
    const sectionId = h2Heading?.id ?? section.previewId;
    parts.push(`<section id="${sectionId}" tabindex="-1">\n${sectionHtml}</section>`);
  }

  return {
    title,
    updated,
    html: parts.join("\n\n"),
    headings,
  };
}
