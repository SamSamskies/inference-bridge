const dialog = document.querySelector("#search-dialog");
const term = document.querySelector("#term");
const results = dialog.querySelector("nav");
const tocLinks = [...document.querySelectorAll(".toc a")];
const topics = tocLinks.map(link => ({
  title: link.textContent,
  href: link.hash,
  text: document.querySelector(link.hash).textContent,
}));
topics.unshift({title: "Set up Ollama locally", href: "#content", text: "Ollama local chat Chrome Firefox"});
topics.push({title: "Browse all providers", href: "providers.html", text: "Gemini OpenAI Anthropic cloud PPQ"});

function searchDocs() {
  const query = term.value.trim().toLowerCase();
  results.replaceChildren();
  for (const topic of topics) {
    if (!`${topic.title} ${topic.text}`.toLowerCase().includes(query)) continue;
    const link = document.createElement("a");
    link.href = topic.href;
    link.innerHTML = `${icon("book")}${topic.title}${icon("arrow")}`;
    results.append(link);
  }
  dialog.querySelector("p").textContent = results.childElementCount ? "" : "No matches. Try “model” or “CORS”.";
}

function openSearch() {
  term.value = "";
  searchDocs();
  dialog.showModal();
}
document.querySelector("#open-search").addEventListener("click", openSearch);
term.addEventListener("input", searchDocs);
results.addEventListener("click", event => {
  if (event.target.closest("a")) dialog.close();
});
document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (!document.querySelector("dialog[open]")) openSearch();
  }
  if (event.target === term && event.key === "Enter") results.querySelector("a")?.click();
});

for (const nav of document.querySelectorAll(".docs nav")) {
  const compact = matchMedia(nav.classList.contains("sidebar") ? "(max-width: 760px)" : "(max-width: 1050px)");
  const details = nav.querySelector("details");
  const setExpanded = () => { details.open = !compact.matches; };
  compact.addEventListener("change", setExpanded);
  nav.addEventListener("click", event => {
    if (compact.matches && event.target.closest("a")) details.open = false;
  });
  setExpanded();
}

function updateLocation() {
  // Short sections near the footer can't scroll all the way to the top.
  const atEnd = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1;
  const active = atEnd
    ? tocLinks.find(link => link.hash === location.hash && document.querySelector(link.hash).getBoundingClientRect().top >= 0) || tocLinks.at(-1)
    : tocLinks.findLast(link => document.querySelector(link.hash).getBoundingClientRect().top <= 130);
  for (const link of tocLinks) {
    if (link === (active || tocLinks[0])) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("scroll", updateLocation, {passive: true});
window.addEventListener("hashchange", updateLocation);
updateLocation();

for (const button of document.querySelectorAll(".snippet button")) {
  const code = button.parentElement.querySelector("code");
  const status = document.querySelector("#copy-status");
  let timer;
  button.addEventListener("click", async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(code.textContent);
      button.innerHTML = icon("check");
      status.textContent = "Copied";
    } catch {
      const range = document.createRange();
      range.selectNodeContents(code);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
      status.classList.remove("sr-only");
      status.textContent = "Text selected. Use your device’s Copy command.";
    }
    timer = setTimeout(() => {
      button.innerHTML = icon("copy");
      status.classList.add("sr-only");
      status.textContent = "";
    }, 2500);
  });
}
