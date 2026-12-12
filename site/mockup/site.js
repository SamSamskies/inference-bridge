const paths = {
  arrow: "M4 12h16m-6-6 6 6-6 6",
  external: "M6 18 18 6M7 6h11v11",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  moon: "M20.5 14.2A9 9 0 0 1 9.8 3.5 9 9 0 1 0 20.5 14.2Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  menu: "M3 7h18M3 17h18",
  close: "M5 5l14 14M19 5 5 19",
  chevron: "m6 9 6 6 6-6",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3",
  shield: "M12 2 3 6v5q0 7 9 11 9-4 9-11V6ZM8 12l3 3 5-6",
  key: "M14 14a6 6 0 1 0-4-4l-8 8v4h5v-3h3v-2zM16 7h.5",
  note: "M5 3h14v13l-5 5H5zM9 8h6M9 12h4m1 9v-5h5",
  audio: "M3 10v4m4.5-9v14M12 2v20m4.5-15v10M21 9v6",
  book: "M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-6-2-10 1v14",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6",
  local: "M4 5h16v12H4zM2 20h20",
  cloud: "M7 19a5 5 0 1 1 0-10 6 6 0 0 1 12 2 4 4 0 0 1 0 8Z",
  custom: "M3 4h18v6H3zm0 10h18v6H3zM6 7h1m-1 10h1",
  grid: "M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z",
  tools: "M21 7a6 6 0 0 1-8 7l-7 7a2 2 0 0 1-3-3l7-7a6 6 0 0 1 7-8l-4 4 4 4z",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 9a3 3 0 1 1 5 2l-2 2v1m0 3v.2",
  copy: "M9 9h12v12H9zM15 6V3H3v12h3",
  check: "m4 12 5 5L20 6",
};

function icon(name) {
  return `<svg aria-hidden="true" class="icon" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
}

const home = `<a class="brand" href="index.html"><img width="38" height="38" alt="" src="assets/bridge.png">Inference Bridge</a>`;
const github = `<a href="https://github.com/SamSamskies/inference-bridge">GitHub ${icon("external")}</a>`;
const pages = {Overview: "index.html", Providers: "providers.html", Docs: "docs.html"};
const links = Object.entries(pages).map(([label, url]) =>
  `<a href="${url}" ${label === document.body.dataset.page ? 'aria-current="page"' : ""}>${label}</a>`).join("");

document.body.insertAdjacentHTML("afterbegin", `
  <a href="#content" class="skip sr-only">Skip to content</a>
  <header>
    <div class="wrap bar">
      ${home}
      <nav id="navigation" aria-label="Primary">
        ${links}${github}
        <button class="primary" data-install>Get extension ${icon("download")}</button>
      </nav>
      <div class="actions">
        <button class="icon-button" id="theme"></button>
        <button class="primary" data-install>Get extension ${icon("download")}</button>
        <button class="icon-button" id="menu" aria-label="Menu" aria-expanded="false" aria-controls="navigation">${icon("menu")}</button>
      </div>
    </div>
  </header>`);
document.body.insertAdjacentHTML("beforeend", `
  <footer>
    <div class="wrap">
      ${home}
      <small>Design mockup · Placeholder copy</small>
      ${github}
    </div>
  </footer>
  <dialog id="install-dialog" aria-labelledby="install-title" closedby="any">
    <form method="dialog"><button class="icon-button" aria-label="Close">${icon("close")}</button></form>
    <h1 id="install-title">Get Inference Bridge</h1>
    <p>Choose your browser to open its extension store.</p>
    <div data-install-links></div>
  </dialog>`);
for (const slot of document.querySelectorAll("[data-icon]")) slot.outerHTML = icon(slot.dataset.icon);

const stores = [
  ["Chrome", "Desktop", "https://chromewebstore.google.com/detail/inference-bridge/ekjldffogogadhfhgkibgkfdhhikfamd"],
  ["Firefox", "Desktop & Android", "https://addons.mozilla.org/en-US/firefox/addon/inference-bridge/"],
  ["Safari", "macOS, iOS & iPadOS", "https://apps.apple.com/us/app/inference-bridge/id6836825154"],
];
for (const strip of document.querySelectorAll("[data-install-links]")) {
  const compact = strip.classList.contains("installs");
  strip.innerHTML = stores.map(([browser, platforms, url]) => `
    <a href="${url}">
      <img src="assets/${browser.toLowerCase()}.png" width="25" height="25" alt="">
      <span>${compact && browser === "Chrome" ? '<span class="add">Add to </span>' : ""}${browser}</span>
      ${compact ? `<small class="sr-only">for ${platforms}</small>` : `<small>${platforms}</small>${icon("external")}`}
    </a>`).join("");
}
for (const button of document.querySelectorAll("[data-install]")) {
  button.addEventListener("click", () => document.querySelector("#install-dialog").showModal());
}

const menu = document.querySelector("#menu");
const nav = document.querySelector("#navigation");
function setMenu(open) {
  menu.setAttribute("aria-expanded", open);
  nav.classList.toggle("expanded", open);
  menu.innerHTML = icon(open ? "close" : "menu");
  if (open) nav.querySelector("a").focus();
}
menu.addEventListener("click", () => setMenu(!nav.classList.contains("expanded")));
document.addEventListener("click", event => {
  // Dialogs restore focus to the invoker on close. Keep the mobile nav expanded
  // while a modal is open so that invoker stays visible and focusable.
  if (document.querySelector("dialog[open]")) return;
  if (nav.classList.contains("expanded") && !event.composedPath().includes(menu)) setMenu(false);
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && nav.classList.contains("expanded") && !document.querySelector("dialog[open]")) {
    setMenu(false);
    menu.focus();
  }
});

const scheme = document.querySelector('meta[name="color-scheme"]');
const preference = matchMedia("(prefers-color-scheme: dark)");
const theme = document.querySelector("#theme");
function isDark() {
  return scheme.content === "light dark" ? preference.matches : scheme.content === "dark";
}
function updateThemeButton() {
  theme.innerHTML = icon(isDark() ? "sun" : "moon");
  theme.setAttribute("aria-label", `Switch to ${isDark() ? "light" : "dark"} theme`);
}
theme.addEventListener("click", () => {
  const dark = !isDark();
  scheme.content = dark === preference.matches ? "light dark" : dark ? "dark" : "light";
  updateThemeButton();
  try {
    if (scheme.content === "light dark") localStorage.removeItem("bridge-theme");
    else localStorage.setItem("bridge-theme", scheme.content);
  } catch { /* File previews can work without persistent storage. */ }
});
window.addEventListener("storage", event => {
  if (event.key !== "bridge-theme") return;
  scheme.content = event.newValue || "light dark";
  updateThemeButton();
});
preference.addEventListener("change", updateThemeButton);
updateThemeButton();

const model = document.querySelector("#model");
if (model) {
  const reply = document.querySelector("#reply");
  model.addEventListener("change", () => {
    document.querySelector("#model-icon").src = `assets/${model.value}.svg`;
    document.querySelector("#route").textContent = `Notes → ${model.selectedOptions[0].text}`;
    reply.textContent = "Waiting for your permission…";
  });
  document.querySelector("#allow").addEventListener("click", () => {
    reply.textContent = "Summary: The trail opens in May.";
  });
  document.querySelector("#deny").addEventListener("click", () => {
    reply.textContent = "Access denied. Nothing sent.";
  });
}
