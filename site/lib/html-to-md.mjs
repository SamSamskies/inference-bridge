// Converts pre-Shiki HTML page templates from site/build.mjs into clean Markdown.
import { unescapeHtml } from "./markdown.mjs";

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

const RAW_TEXT_TAGS = new Set(["script", "style", "svg"]);

function parseAttributes(attrString) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = re.exec(attrString)) !== null) {
    const name = match[1].toLowerCase();
    const val = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[name] = unescapeHtml(val);
  }
  return attrs;
}

function parseHtml(html) {
  const root = { type: "element", tag: "root", attrs: {}, children: [] };
  const stack = [root];
  const tagRe = /<!--[\s\S]*?-->|<\/?([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g;
  let lastIndex = 0;
  let match;

  while ((match = tagRe.exec(html)) !== null) {
    const parent = stack[stack.length - 1];
    if (match.index > lastIndex) {
      parent.children.push({
        type: "text",
        text: unescapeHtml(html.slice(lastIndex, match.index)),
      });
    }
    lastIndex = tagRe.lastIndex;

    const full = match[0];
    if (full.startsWith("<!--")) continue;

    const isClose = full.startsWith("</");
    const tag = match[1].toLowerCase();

    if (isClose) {
      for (let i = stack.length - 1; i >= 1; i--) {
        if (stack[i].tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    const rawAttrs = match[2] ?? "";
    const selfClosing = rawAttrs.trimEnd().endsWith("/") || VOID_TAGS.has(tag);
    const attrs = parseAttributes(rawAttrs.replace(/\/$/, ""));

    if (RAW_TEXT_TAGS.has(tag) && !selfClosing) {
      const closeRe = new RegExp(`</${tag}\\s*>`, "i");
      closeRe.lastIndex = lastIndex;
      const slice = html.slice(lastIndex);
      const closeMatch = slice.match(closeRe);
      if (closeMatch && closeMatch.index !== undefined) {
        lastIndex += closeMatch.index + closeMatch[0].length;
        tagRe.lastIndex = lastIndex;
      }
      continue;
    }

    const node = { type: "element", tag, attrs, children: [] };
    parent.children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (lastIndex < html.length) {
    stack[stack.length - 1].children.push({
      type: "text",
      text: unescapeHtml(html.slice(lastIndex)),
    });
  }

  return root;
}

function getClasses(node) {
  return new Set((node.attrs?.class ?? "").split(/\s+/).filter(Boolean));
}

function hasClass(node, name) {
  return getClasses(node).has(name);
}

function findElement(node, predicate) {
  if (node.type === "element" && predicate(node)) return node;
  for (const child of node.children ?? []) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

function findAllElements(node, predicate, out = []) {
  if (node.type === "element" && predicate(node)) out.push(node);
  for (const child of node.children ?? []) {
    findAllElements(child, predicate, out);
  }
  return out;
}

function isSkippedElement(node) {
  if (node.type !== "element") return false;
  if (node.attrs["aria-hidden"] === "true") return true;
  if (
    node.tag === "button" ||
    node.tag === "select" ||
    node.tag === "form" ||
    node.tag === "dialog" ||
    node.tag === "search" ||
    node.tag === "svg" ||
    node.tag === "script" ||
    node.tag === "style"
  ) {
    return true;
  }
  if (node.tag === "i" && Object.hasOwn(node.attrs, "data-icon")) {
    return true;
  }
  if (node.tag === "nav" && (hasClass(node, "sidebar") || hasClass(node, "toc"))) {
    return true;
  }
  if (
    node.attrs.id === "copy-status" ||
    hasClass(node, "crumbs") ||
    hasClass(node, "sample") ||
    hasClass(node, "mark") ||
    hasClass(node, "sr-only")
  ) {
    return true;
  }
  return false;
}

function getRawText(node) {
  if (node.type === "text") return node.text;
  return (node.children ?? []).map(getRawText).join("");
}

function cleanInlineWhitespace(str) {
  return str.replace(/\s+/g, " ");
}

function escapeTableCell(str) {
  return str.replace(/\s+/g, " ").trim().replace(/\|/g, "\\|");
}

function renderInline(nodes, { insideCode = false } = {}) {
  let out = "";
  for (const node of nodes) {
    if (node.type === "text") {
      out += insideCode ? node.text : cleanInlineWhitespace(node.text);
      continue;
    }
    if (isSkippedElement(node)) continue;

    switch (node.tag) {
      case "br":
        out += "\n";
        break;
      case "code": {
        const text = getRawText(node).trim();
        if (!text) break;
        const fence = text.includes("`") ? "``" : "`";
        const pad = fence.length > 1 && (text.startsWith("`") || text.endsWith("`")) ? " " : "";
        out += `${fence}${pad}${text}${pad}${fence}`;
        break;
      }
      case "strong":
      case "b": {
        const inner = renderInline(node.children).trim();
        if (inner) out += `**${inner}**`;
        break;
      }
      case "em":
      case "i": {
        const inner = renderInline(node.children).trim();
        if (inner) out += `*${inner}*`;
        break;
      }
      case "a": {
        const href = node.attrs.href;
        const inner = renderInline(node.children).trim();
        if (!inner) break;
        out += href ? `[${inner}](${href})` : inner;
        break;
      }
      default:
        out += renderInline(node.children);
        break;
    }
  }
  return out;
}

function renderHeadingText(headingNode) {
  const children = headingNode.children ?? [];
  const firstEl = children.find(
    (c) => c.type === "element" || (c.type === "text" && c.text.trim() !== "")
  );
  if (
    firstEl &&
    firstEl.type === "element" &&
    firstEl.tag === "span" &&
    /^\d+$/.test(getRawText(firstEl).trim())
  ) {
    const num = getRawText(firstEl).trim();
    const rest = renderInline(children.filter((c) => c !== firstEl))
      .replace(/\s+/g, " ")
      .trim();
    return rest ? `${num}. ${rest}` : num;
  }
  return renderInline(children).replace(/\s+/g, " ").trim();
}

function renderFencedCode(code, lang = "") {
  const cleanCode = code.replace(/^\n+|\n+$/g, "");
  const cleanLang = lang === "text" ? "" : lang;
  const fence = cleanCode.includes("```") ? "````" : "```";
  return `${fence}${cleanLang}\n${cleanCode}\n${fence}`;
}

function renderTable(tableNode) {
  const blocks = [];
  const captionNode = findElement(tableNode, (n) => n.tag === "caption");
  const caption = captionNode ? renderInline(captionNode.children).trim() : "";
  if (caption) blocks.push(`**${caption}**`);

  const allRows = findAllElements(tableNode, (n) => n.tag === "tr");
  if (!allRows.length) return blocks.join("\n\n");

  const thead = findElement(tableNode, (n) => n.tag === "thead");
  const headerRow = thead
    ? findElement(thead, (n) => n.tag === "tr")
    : allRows[0];

  const headerCells = headerRow
    ? headerRow.children
        .filter((c) => c.type === "element" && (c.tag === "th" || c.tag === "td"))
        .map((c) => escapeTableCell(renderInline(c.children)))
    : [];

  if (!headerCells.length) return blocks.join("\n\n");

  const bodyRows = allRows.filter((row) => row !== headerRow);
  const lines = [
    `| ${headerCells.join(" | ")} |`,
    `| ${headerCells.map(() => "---").join(" | ")} |`,
  ];

  for (const row of bodyRows) {
    const cells = row.children
      .filter((c) => c.type === "element" && (c.tag === "th" || c.tag === "td"))
      .map((c) => escapeTableCell(renderInline(c.children)));
    if (cells.length) {
      while (cells.length < headerCells.length) cells.push("");
      lines.push(`| ${cells.join(" | ")} |`);
    }
  }

  blocks.push(lines.join("\n"));
  return blocks.join("\n\n");
}

function renderList(listNode, ordered, indent = "") {
  const lines = [];
  let index = 1;
  for (const child of listNode.children) {
    if (child.type !== "element" || child.tag !== "li") continue;
    const prefix = ordered ? `${index}. ` : "- ";
    index += 1;

    const itemBlocks = [];
    let inlineNodes = [];

    const flushInline = () => {
      const text = renderInline(inlineNodes).trim();
      inlineNodes = [];
      if (text) itemBlocks.push({ type: "text", text });
    };

    for (const liChild of child.children) {
      if (liChild.type === "element" && (liChild.tag === "ul" || liChild.tag === "ol")) {
        flushInline();
        itemBlocks.push({
          type: "list",
          text: renderList(liChild, liChild.tag === "ol", `${indent}  `),
        });
      } else if (
        liChild.type === "element" &&
        (liChild.tag === "div" ||
          liChild.tag === "h3" ||
          liChild.tag === "p" ||
          liChild.tag === "pre")
      ) {
        flushInline();
        const blockText = renderBlock(liChild).trim();
        if (blockText) itemBlocks.push({ type: "block", text: blockText });
      } else {
        inlineNodes.push(liChild);
      }
    }
    flushInline();

    if (!itemBlocks.length) continue;

    const first = itemBlocks[0];
    const firstLines = first.text.split("\n");
    lines.push(`${indent}${prefix}${firstLines[0]}`);
    for (const extraLine of firstLines.slice(1)) {
      lines.push(extraLine ? `${indent}  ${extraLine}` : "");
    }
    for (const rest of itemBlocks.slice(1)) {
      if (rest.type === "list") {
        lines.push(rest.text);
      } else {
        const indented = rest.text
          .split("\n")
          .map((l) => (l ? `${indent}  ${l}` : ""))
          .join("\n");
        lines.push("", indented);
      }
    }
  }
  return lines.join("\n");
}

function renderInstallLinks(installsNode) {
  const links = findAllElements(installsNode, (n) => n.tag === "a");
  return links
    .map((a) => {
      const href = a.attrs.href;
      const span = findElement(a, (n) => n.tag === "span");
      const small = findElement(a, (n) => n.tag === "small");
      const label = span ? getRawText(span).replace(/\s+/g, " ").trim() : renderInline(a.children).trim();
      const platform = small ? getRawText(small).replace(/\s+/g, " ").trim() : "";
      const fullLabel = platform ? `${label} (${platform.replace(/^for\s+/i, "")})` : label;
      return href ? `- [${fullLabel}](${href})` : `- ${fullLabel}`;
    })
    .join("\n");
}

function renderProviderCards(cardsNode) {
  const items = cardsNode.children.filter((c) => c.type === "element" && c.tag === "li");
  const blocks = [];
  for (const li of items) {
    const kindNode = findElement(li, (n) => hasClass(n, "kind"));
    const headingNode = findElement(li, (n) => n.tag === "h2");
    const introNode = li.children.find((c) => c.type === "element" && c.tag === "p");
    const pillsNode = findElement(li, (n) => hasClass(n, "pills"));
    const linkNode = li.children.find((c) => c.type === "element" && c.tag === "a");
    const detailsNode = li.children.find((c) => c.type === "element" && nTag(c, "details"));

    const title = headingNode ? renderInline(headingNode.children).trim() : "";
    const kind = kindNode ? getRawText(kindNode).replace(/\s+/g, " ").trim() : "";
    const intro = introNode ? renderInline(introNode.children).trim() : "";
    const pills = pillsNode
      ? findAllElements(pillsNode, (n) => n.tag === "span")
          .map((s) => getRawText(s).trim())
          .filter(Boolean)
      : [];

    const parts = [];
    if (title) parts.push(`### ${title}${kind ? ` (${kind})` : ""}`);
    if (intro) parts.push(intro);
    if (pills.length) parts.push(`Capabilities: ${pills.join(", ")}`);
    if (linkNode && linkNode.attrs.href) {
      parts.push(`[${renderInline(linkNode.children).trim()}](${linkNode.attrs.href})`);
    } else if (detailsNode) {
      const summary = findElement(detailsNode, (n) => n.tag === "summary");
      const rest = detailsNode.children.filter((c) => c !== summary);
      const detailsBody = renderBlocks(rest).trim();
      if (detailsBody) parts.push(detailsBody);
    }
    if (parts.length) blocks.push(parts.join("\n\n"));
  }
  return blocks.join("\n\n");
}

function nTag(node, tag) {
  return node.type === "element" && node.tag === tag;
}

function renderBlock(node) {
  if (node.type === "text") {
    return cleanInlineWhitespace(node.text).trim();
  }
  if (isSkippedElement(node)) return "";

  if (hasClass(node, "installs")) {
    return renderInstallLinks(node);
  }
  if (node.tag === "ul" && hasClass(node, "cards")) {
    return renderProviderCards(node);
  }
  if (hasClass(node, "guide-meta")) {
    const text = renderInline(node.children).replace(/\s+/g, " ").trim();
    return text ? `*${text}*` : "";
  }
  if (node.tag === "aside" && hasClass(node, "note")) {
    const inner = renderBlocks(node.children).trim();
    if (!inner) return "";
    return inner
      .split("\n")
      .map((line) => (line ? `> ${line}` : ">"))
      .join("\n");
  }
  if (hasClass(node, "snippet")) {
    const pre = findElement(node, (n) => n.tag === "pre");
    return pre ? renderBlock(pre) : "";
  }
  if (node.tag === "dl" && hasClass(node, "provider-meta-grid")) {
    const rows = [];
    for (const child of node.children) {
      if (child.type !== "element") continue;
      if (child.tag === "div") {
        const dt = findElement(child, (n) => n.tag === "dt");
        const dd = findElement(child, (n) => n.tag === "dd");
        const dtText = dt ? renderInline(dt.children).trim() : "";
        const ddText = dd ? renderInline(dd.children).trim() : "";
        if (dtText && ddText) rows.push(`- **${dtText}:** ${ddText}`);
      }
    }
    return rows.join("\n");
  }
  if (hasClass(node, "section-title")) {
    const heading = findElement(node, (n) => /^h[1-6]$/.test(n.tag));
    const link = findElement(node, (n) => n.tag === "a");
    const parts = [];
    if (heading) parts.push(renderBlock(heading));
    if (link && link.attrs.href) {
      const linkText = renderInline(link.children).trim();
      if (linkText) parts.push(`[${linkText}](${link.attrs.href})`);
    }
    return parts.join("\n\n");
  }

  switch (node.tag) {
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6": {
      const level = Number(node.tag[1]);
      const text = renderHeadingText(node);
      return text ? `${"#".repeat(level)} ${text}` : "";
    }
    case "p": {
      const text = renderInline(node.children).trim();
      return text || "";
    }
    case "pre": {
      const codeEl = findElement(node, (n) => n.tag === "code");
      const raw = codeEl ? getRawText(codeEl) : getRawText(node);
      const lang = codeEl?.attrs?.["data-lang"] ?? "";
      return renderFencedCode(raw, lang);
    }
    case "table":
      return renderTable(node);
    case "ul":
      return renderList(node, false);
    case "ol":
      return renderList(node, true);
    case "details": {
      const summary = findElement(node, (n) => n.tag === "summary");
      const summaryText = summary ? renderInline(summary.children).trim() : "";
      const rest = node.children.filter((c) => c !== summary);
      const bodyText = renderBlocks(rest).trim();
      const parts = [];
      if (summaryText) parts.push(`### ${summaryText}`);
      if (bodyText) parts.push(bodyText);
      return parts.join("\n\n");
    }
    case "dl": {
      const lines = [];
      for (const child of node.children) {
        if (child.type !== "element") continue;
        if (child.tag === "dt" || child.tag === "dd") {
          const text = renderInline(child.children).trim();
          if (text) lines.push(child.tag === "dt" ? `**${text}**` : text);
        } else {
          const inner = renderBlock(child);
          if (inner) lines.push(inner);
        }
      }
      return lines.join("\n");
    }
    case "blockquote": {
      const inner = renderBlocks(node.children).trim();
      return inner
        ? inner
            .split("\n")
            .map((line) => (line ? `> ${line}` : ">"))
            .join("\n")
        : "";
    }
    case "a": {
      const text = renderInline(node.children).trim();
      return text && node.attrs.href ? `[${text}](${node.attrs.href})` : text;
    }
    default:
      return renderBlocks(node.children);
  }
}

function renderBlocks(nodes) {
  const blocks = [];
  let inlineBuffer = [];

  const flushInline = () => {
    if (!inlineBuffer.length) return;
    const text = renderInline(inlineBuffer).trim();
    inlineBuffer = [];
    if (text) blocks.push(text);
  };

  for (const node of nodes) {
    if (node.type === "text") {
      if (node.text.trim()) inlineBuffer.push(node);
      else if (inlineBuffer.length) inlineBuffer.push(node);
      continue;
    }
    if (isSkippedElement(node)) continue;

    const isInlineTag =
      node.tag === "span" ||
      node.tag === "strong" ||
      node.tag === "b" ||
      node.tag === "em" ||
      node.tag === "i" ||
      node.tag === "code" ||
      node.tag === "a";

    if (isInlineTag) {
      inlineBuffer.push(node);
      continue;
    }

    flushInline();
    const rendered = renderBlock(node).trim();
    if (rendered) blocks.push(rendered);
  }

  flushInline();
  return blocks.join("\n\n");
}

/**
 * Convert a pre-Shiki page body HTML string into clean, agent-readable Markdown.
 */
export function htmlToMarkdown(html, { title } = {}) {
  const root = parseHtml(html);
  const mainNode = findElement(root, (n) => n.tag === "main") ?? root;
  const articleNode = findElement(mainNode, (n) => n.tag === "article");
  const contentRoot = articleNode ?? mainNode;

  let md = renderBlocks(contentRoot.children);

  const lines = md.split("\n");
  const h1Index = lines.findIndex((line) => /^#\s+/.test(line));
  if (h1Index > 0) {
    const beforeH1 = lines.slice(0, h1Index).filter((l) => l.trim() !== "");
    const h1Line = lines[h1Index];
    const afterH1 = lines.slice(h1Index + 1);
    md = [h1Line, "", ...beforeH1, ...afterH1].join("\n");
  } else if (title && h1Index === -1) {
    md = `# ${title}\n\n${md}`;
  }

  const normalized = md
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return `${normalized}\n`;
}
