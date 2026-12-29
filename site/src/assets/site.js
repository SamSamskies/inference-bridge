// Progressive enhancement only — every page renders navigation, content,
// and links statically without client-side rendering dependencies.

const SVG_NS = "http://www.w3.org/2000/svg";
const ICON_PATHS = {
  arrow: "M4 12h16m-6-6 6 6-6 6",
  book: "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14",
  check: "m4 12 5 5L20 6",
  close: "M5 5l14 14M19 5 5 19",
  copy: "M9 9h12v12H9zM15 6V3H3v12h3",
  menu: "M3 7h18M3 17h18",
};

function createIconSvg(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "icon");
  svg.setAttribute("viewBox", "0 0 24 24");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", ICON_PATHS[name] || ICON_PATHS.book);
  svg.append(path);
  return svg;
}

// --- Non-intrusive window.inference install detection -----------------------
function detectInferenceBridge() {
  try {
    const installed = typeof window.inference?.request === "function";
    if (!installed) return null;

    let features = null;
    try {
      if (typeof window.inference?.getFeatures === "function") {
        const snapshot = window.inference.getFeatures();
        if (snapshot && typeof snapshot === "object") {
          features = snapshot;
        }
      }
    } catch {
      features = null;
    }

    return { features };
  } catch {
    return null;
  }
}

function summarizeInferenceFeatures(features) {
  if (!features || typeof features !== "object") return [];
  const labels = ["Chat"];
  if (features.imageInput) labels.push("Vision");
  if (features.toolCalling) labels.push("Tools");
  if (features.webSearch) labels.push("Web search");
  if (features.imageOutput) labels.push("Image output");
  const methods =
    features.methods && typeof features.methods === "object"
      ? features.methods
      : null;
  if (methods?.decide) labels.push("Decisions");
  if (methods?.transcribe || methods?.synthesize) labels.push("Speech");
  return labels;
}

function createStatusBadge() {
  const badge = document.createElement("span");
  badge.className = "install-status-badge";
  badge.setAttribute("aria-hidden", "true");
  badge.append(createIconSvg("check"));
  return badge;
}

function createLink(href, label) {
  const link = document.createElement("a");
  link.href = href;
  link.textContent = label;
  return link;
}

function createInlineCode(text) {
  const code = document.createElement("code");
  code.textContent = text;
  return code;
}

function renderLandingInstallStatus(container) {
  const line = document.createElement("p");
  line.className = "install-status-line";

  const label = document.createElement("span");
  label.textContent = "Compatible extension detected";

  const separator = document.createElement("span");
  separator.setAttribute("aria-hidden", "true");
  separator.textContent = "·";

  line.append(
    createIconSvg("check"),
    label,
    separator,
    createLink("/quickstart/#configure", "Set up a provider")
  );

  container.replaceChildren(line);
  container.hidden = false;
}

function renderQuickstartInstallStatus(container, features) {
  const heading = document.createElement("h3");
  heading.append(
    createStatusBadge(),
    document.createTextNode("Inference Provider API detected")
  );

  const copy = document.createElement("p");
  copy.append(
    createInlineCode("window.inference"),
    document.createTextNode(
      " is active on this page (checked locally without prompting). If you’re using Inference Bridge, continue to "
    ),
    createLink("#configure", "Step 2: Configure a provider"),
    document.createTextNode(" — or "),
    createLink("/apps/", "try a compatible app"),
    document.createTextNode(".")
  );

  const nodes = [heading, copy];
  const capabilities = summarizeInferenceFeatures(features);
  if (capabilities.length) {
    const capsWrap = document.createElement("div");
    capsWrap.className = "install-status-caps";

    const capsLabel = document.createElement("span");
    capsLabel.className = "install-status-caps-label";
    capsLabel.textContent = "Advertised API surface";

    const pills = document.createElement("div");
    pills.className = "pills";
    for (const label of capabilities) {
      const pill = document.createElement("span");
      pill.textContent = label;
      pills.append(pill);
    }

    capsWrap.append(capsLabel, pills);
    nodes.push(capsWrap);
  }

  container.replaceChildren(...nodes);
  container.hidden = false;
}

const installStatusSlots = document.querySelectorAll("[data-install-status]");
if (installStatusSlots.length) {
  const detected = detectInferenceBridge();
  if (detected) {
    for (const slot of installStatusSlots) {
      if (slot.dataset.installStatus === "landing") {
        renderLandingInstallStatus(slot);
      } else if (slot.dataset.installStatus === "quickstart") {
        renderQuickstartInstallStatus(slot, detected.features);
        for (const el of document.querySelectorAll("[data-install-instructions]")) {
          el.hidden = true;
        }
      }
    }
  }
}

// --- Install dialog triggers ------------------------------------------------
const installDialog = document.querySelector("#install-dialog");
if (installDialog) {
  for (const button of document.querySelectorAll("[data-install]")) {
    button.addEventListener("click", () => installDialog.showModal());
  }
}

// --- Safari light-dismiss fallback for <dialog closedby="any"> ----------------
if (!("closedBy" in HTMLDialogElement.prototype)) {
  const outsideDialog = (event, dialog) => {
    const rect = dialog.getBoundingClientRect();
    return (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    );
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (event) => {
      pressedOutside = outsideDialog(event, dialog);
    });
    dialog.addEventListener("pointerup", (event) => {
      if (pressedOutside && outsideDialog(event, dialog)) {
        dialog.close();
      }
    });
  }
}

// --- Mobile primary navigation toggle ---------------------------------------
const menu = document.querySelector("#menu");
const nav = document.querySelector("#navigation");

if (menu && nav) {
  const setMenu = (open) => {
    menu.setAttribute("aria-expanded", String(open));
    nav.classList.toggle("expanded", open);
    menu.replaceChildren(createIconSvg(open ? "close" : "menu"));
    if (open) nav.querySelector("a")?.focus();
  };

  menu.addEventListener("click", () => setMenu(!nav.classList.contains("expanded")));
  document.addEventListener("click", (event) => {
    // Dialogs restore focus to their invoker on close. Keep the mobile nav
    // expanded while a modal is open so that invoker stays focusable.
    if (document.querySelector("dialog[open]")) return;
    if (nav.classList.contains("expanded") && !event.composedPath().includes(menu)) {
      setMenu(false);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (
      event.key === "Escape" &&
      nav.classList.contains("expanded") &&
      !document.querySelector("dialog[open]")
    ) {
      setMenu(false);
      menu.focus();
    }
  });
}

// --- Two-state color scheme toggle (system <-> opposite of system) ----------
const schemeMeta = document.querySelector('meta[name="color-scheme"]');
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
const themeButton = document.querySelector("#theme");

function readStoredTheme() {
  try {
    return localStorage.getItem("bridge-theme");
  } catch {
    return null;
  }
}

function writeStoredTheme(value) {
  try {
    if (value === null) localStorage.removeItem("bridge-theme");
    else localStorage.setItem("bridge-theme", value);
  } catch {
    /* Previewing with blocked storage still updates the current page view. */
  }
}

if (schemeMeta && themeButton) {
  themeButton.addEventListener("click", () => {
    const current = schemeMeta.content || "light dark";
    const rendered =
      current === "light dark" ? (darkQuery.matches ? "dark" : "light") : current;
    const target = rendered === "dark" ? "light" : "dark";
    const system = darkQuery.matches ? "dark" : "light";
    const stored = target === system ? null : target;
    writeStoredTheme(stored);
    schemeMeta.content = stored ?? "light dark";
  });

  window.addEventListener("storage", (event) => {
    if (event.key !== "bridge-theme") return;
    schemeMeta.content = event.newValue || "light dark";
  });
}

// --- Global static search dialog --------------------------------------------
const searchDialog = document.querySelector("#search-dialog");
const searchInput = searchDialog?.querySelector("#term");
const searchResults = searchDialog?.querySelector("nav");
const searchStatus = searchDialog?.querySelector('[role="status"]');

let searchIndexPromise = null;
let activeResultIndex = -1;

function loadSearchIndex() {
  if (!searchIndexPromise) {
    searchIndexPromise = fetch("/search-index.json")
      .then((res) => (res.ok ? res.json() : []))
      .catch(() => []);
  }
  return searchIndexPromise;
}

function appendHighlightedText(parent, text, tokens) {
  if (!tokens.length) {
    parent.textContent = text;
    return;
  }
  const escaped = tokens.map((token) =>
    token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  );
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  let lastIndex = 0;
  for (const match of text.matchAll(regex)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      parent.append(document.createTextNode(text.slice(lastIndex, idx)));
    }
    const mark = document.createElement("mark");
    mark.textContent = match[0];
    parent.append(mark);
    lastIndex = idx + match[0].length;
  }
  if (lastIndex < text.length) {
    parent.append(document.createTextNode(text.slice(lastIndex)));
  }
}

function scoreEntry(entry, tokens) {
  const titleLower = (entry.title || "").toLowerCase();
  const pageLower = (entry.page || "").toLowerCase();
  const groupLower = (entry.group || "").toLowerCase();
  const textLower = (entry.text || "").toLowerCase();
  let score = 0;
  for (const token of tokens) {
    const inTitle = titleLower.includes(token);
    const inPage = pageLower.includes(token) || groupLower.includes(token);
    const inText = textLower.includes(token);
    if (!inTitle && !inPage && !inText) return 0;
    if (inTitle) score += titleLower.startsWith(token) ? 14 : 10;
    if (inPage) score += 4;
    if (inText) score += 2;
  }
  if (!entry.url.includes("#")) score += 2;
  return score;
}

function setActiveResult(nextIndex) {
  if (!searchResults) return;
  const links = [...searchResults.querySelectorAll("a")];
  for (const link of links) link.classList.remove("is-active");
  if (!links.length) {
    activeResultIndex = -1;
    return;
  }
  activeResultIndex = Math.max(0, Math.min(nextIndex, links.length - 1));
  const active = links[activeResultIndex];
  active.classList.add("is-active");
  active.scrollIntoView({ block: "nearest" });
}

function renderSearchResults(entries, rawQuery) {
  if (!searchResults || !searchStatus) return;
  const query = rawQuery.trim().toLowerCase();
  const tokens = query ? query.split(/\s+/).filter(Boolean) : [];

  const matches = tokens.length
    ? entries
        .map((entry) => ({ entry, score: scoreEntry(entry, tokens) }))
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 12)
        .map((item) => item.entry)
    : entries.filter((entry) => !entry.url.includes("#")).slice(0, 8);

  searchResults.replaceChildren();
  for (const entry of matches) {
    const link = document.createElement("a");
    link.href = entry.url;
    link.className = "result-item";

    const copy = document.createElement("span");
    copy.className = "result-copy";

    const title = document.createElement("span");
    title.className = "result-title";
    appendHighlightedText(title, entry.title, tokens);

    const meta = document.createElement("span");
    meta.className = "result-meta";
    const metaText =
      entry.page && entry.page !== entry.title
        ? `${entry.page} — ${entry.excerpt || ""}`
        : entry.excerpt || entry.group || "";
    appendHighlightedText(meta, metaText, tokens);

    copy.append(title, meta);
    link.append(createIconSvg(entry.icon || "book"), copy, createIconSvg("arrow"));
    searchResults.append(link);
  }

  activeResultIndex = matches.length ? 0 : -1;
  if (matches.length) {
    searchResults.querySelector("a")?.classList.add("is-active");
  }

  if (!matches.length) {
    searchStatus.textContent = 'No matches. Try "ollama", "gemini", or "permissions".';
  } else if (tokens.length) {
    searchStatus.textContent = `${matches.length} result${matches.length === 1 ? "" : "s"}`;
  } else {
    searchStatus.textContent = "Popular pages";
  }
}

async function openSearchDialog() {
  if (!searchDialog || !searchInput) return;
  searchInput.value = "";
  if (!searchDialog.open) {
    searchDialog.showModal();
  }
  searchInput.focus();
  const entries = await loadSearchIndex();
  renderSearchResults(entries, searchInput.value);
}

if (searchDialog && searchInput && searchResults) {
  for (const trigger of document.querySelectorAll("#open-search, #header-search")) {
    trigger.addEventListener("click", openSearchDialog);
  }

  searchInput.addEventListener("input", async () => {
    const entries = await loadSearchIndex();
    renderSearchResults(entries, searchInput.value);
  });

  searchResults.addEventListener("click", (event) => {
    if (event.target.closest("a")) searchDialog.close();
  });

  searchDialog.addEventListener("keydown", (event) => {
    if (!searchDialog.open) return;
    const links = [...searchResults.querySelectorAll("a")];
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveResult(activeResultIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveResult(activeResultIndex - 1);
    } else if (event.key === "Enter" && document.activeElement === searchInput) {
      const target = links[activeResultIndex] || links[0];
      if (target) {
        event.preventDefault();
        target.click();
      }
    }
  });
}

document.addEventListener("keydown", (event) => {
  if (
    (event.metaKey || event.ctrlKey) &&
    event.key.toLowerCase() === "k" &&
    searchDialog
  ) {
    event.preventDefault();
    if (!document.querySelector("dialog[open]")) {
      openSearchDialog();
    }
  }
});

// --- Landing page interactive widget ----------------------------------------
const modelSelect = document.querySelector("#model");
if (modelSelect) {
  const reply = document.querySelector("#reply");
  const modelIcon = document.querySelector("#model-icon");
  const routeLabel = document.querySelector("#route");
  modelSelect.addEventListener("change", () => {
    if (modelIcon) modelIcon.src = `/assets/${modelSelect.value}.svg`;
    if (routeLabel) {
      routeLabel.textContent = `Notes → ${modelSelect.selectedOptions[0].text}`;
    }
    if (reply) reply.textContent = "Waiting for your permission…";
  });
  document.querySelector("#allow")?.addEventListener("click", () => {
    if (reply) reply.textContent = "Summary: The trail opens in May.";
  });
  document.querySelector("#deny")?.addEventListener("click", () => {
    if (reply) reply.textContent = "Access denied. Nothing sent.";
  });
}

// --- Docs sidebar/ToC responsive disclosure & scrollspy ---------------------
for (const navEl of document.querySelectorAll(".docs nav")) {
  const details = navEl.querySelector("details");
  if (!details) continue;
  const compact = matchMedia(
    navEl.classList.contains("sidebar") ? "(max-width: 760px)" : "(max-width: 1050px)"
  );
  const setExpanded = () => {
    details.open = !compact.matches;
  };
  compact.addEventListener("change", setExpanded);
  navEl.addEventListener("click", (event) => {
    if (compact.matches && event.target.closest("a")) details.open = false;
  });
  setExpanded();
}

const tocLinks = [...document.querySelectorAll(".toc a")].filter((link) => {
  if (!link.hash) return false;
  return Boolean(document.querySelector(link.hash));
});

if (tocLinks.length) {
  const updateLocation = () => {
    const atEnd =
      window.scrollY + window.innerHeight >=
      document.documentElement.scrollHeight - 1;
    const active = atEnd
      ? tocLinks.find(
          (link) =>
            link.hash === location.hash &&
            document.querySelector(link.hash).getBoundingClientRect().top >= 0
        ) || tocLinks.at(-1)
      : tocLinks.findLast(
          (link) =>
            document.querySelector(link.hash).getBoundingClientRect().top <= 130
        );
    for (const link of tocLinks) {
      if (link === (active || tocLinks[0])) {
        link.setAttribute("aria-current", "location");
      } else {
        link.removeAttribute("aria-current");
      }
    }
  };
  window.addEventListener("scroll", updateLocation, { passive: true });
  window.addEventListener("hashchange", updateLocation);
  updateLocation();
}

// --- Snippet copy buttons ---------------------------------------------------
for (const button of document.querySelectorAll(".snippet button")) {
  const code = button.parentElement?.querySelector("code");
  const status = document.querySelector("#copy-status");
  if (!code || !status) continue;
  let timer;
  button.addEventListener("click", async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.replaceChildren(createIconSvg("check"));
      status.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      status.classList.remove("sr-only");
      status.textContent = "Text selected. Use your device’s Copy command.";
    }
    timer = setTimeout(() => {
      button.replaceChildren(createIconSvg("copy"));
      status.classList.add("sr-only");
      status.textContent = "";
    }, 2500);
  });
}
