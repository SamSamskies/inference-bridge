// Illustrative highlights only. A provider can offer a feature on some models but not others.
const providers = [
  {
    name: "Ollama", kind: "Local", logo: "ollama.svg",
    intro: "Run models on your own machine in Chrome or Firefox.",
    features: ["Chat", "Vision", "Tools", "Speech"],
    guide: "docs.html",
  },
  {
    name: "Google AI Studio", kind: "Cloud", logo: "gemini-color.svg",
    intro: "Use Gemini models with a Google AI Studio key.",
    features: ["Chat", "Vision", "Web search", "Speech"],
    setup: "Choose Google Gemini in Options → Providers. Add your AI Studio key, pick a model, and save.",
  },
  {
    name: "OpenAI", kind: "Cloud", logo: "openai.svg",
    intro: "Connect GPT models and dedicated audio endpoints.",
    features: ["Chat", "Image output", "Speech", "Decisions"],
    setup: "Add your OpenAI API key in Options → Providers. Choose a GPT model for chat. Configure audio separately under Speech.",
  },
  {
    name: "Anthropic", kind: "Cloud", logo: "anthropic.svg",
    intro: "Bring your Anthropic API key to chat with Claude.",
    features: ["Chat", "Vision", "Tools", "Web search"],
    setup: "Select Anthropic under Options → Providers. Use a key from the Anthropic Console and choose a Claude model.",
  },
  {
    name: "Chrome On-device", kind: "Local", logo: "chrome.png",
    intro: "Use Chrome’s built-in model on a supported device. No API key.",
    features: ["Chat", "Experimental decisions"],
    setup: "In a supported Chrome installation, choose Chrome On-device under Options → Providers and install the model. Availability depends on the device.",
  },
  {
    name: "OpenRouter", kind: "Cloud", logo: "openrouter.svg",
    intro: "Choose from a live catalog of models with one key.",
    features: ["Chat", "Tools", "Speech", "Image output"],
    setup: "Enter an OpenRouter key in Options → Providers. Choose a model from the live list or use automatic routing.",
  },
  {
    name: "Ollama Cloud", kind: "Cloud", logo: "ollama.svg",
    intro: "Connect directly to hosted Ollama models without a local install.",
    features: ["Chat", "Tools", "Web search", "Decisions"],
    setup: "Select Ollama Cloud, not Ollama (local), and add your Ollama account key. Choose a cloud model from the list.",
  },
  {
    name: "PayPerQ", kind: "Cloud", logo: "payperq.webp",
    intro: "Use your PPQ key to access a hosted model catalog.",
    features: ["Chat", "Decisions", "Web search", "Speech"],
    setup: "Select PayPerQ in Options → Providers. Add your PPQ key and choose a model or use auto.",
  },
  {
    name: "OpenAI-compatible", kind: "Custom",
    intro: "Add your own local server or hosted HTTPS endpoint.",
    features: ["Chat", "Vision", "Tools"],
    setup: "Under OpenAI-compatible servers, add a name, base URL and optional key. Safari requires a remote HTTPS server.",
  },
];

const cards = document.querySelector(".cards");
const details = document.querySelector("#provider");
const filters = document.querySelectorAll(".filters button");
const query = document.querySelector("#filter");
const count = document.querySelector("#count");

for (const provider of providers) {
  const {name, logo, kind, features, intro, guide} = provider;
  const mark = logo
    ? `<img class="${logo.endsWith(".svg") && !logo.includes("color") ? "mono" : ""}" src="assets/${logo}" alt="" width="36" height="36">`
    : icon("custom");
  const item = document.createElement("li");
  item.innerHTML = `
    <div class="card-top">
      <span class="mark">${mark}</span>
      <span class="kind">${icon(kind.toLowerCase())}${kind}</span>
    </div>
    <h2>${name}</h2>
    <p>${intro}</p>
    <div class="pills">${features.map(feature => `<span>${feature}</span>`).join("")}</div>
    ${guide ? `<a class="text-link" href="${guide}">Setup guide ${icon("arrow")}</a>`
      : `<button class="text-link" aria-label="Setup notes for ${name}">Setup notes ${icon("arrow")}</button>`}`;
  item.querySelector("button")?.addEventListener("click", () => {
    details.querySelector("h1").textContent = name;
    details.querySelector("p").textContent = provider.setup;
    const link = details.querySelector("a");
    link.href = kind === "Local" ? "index.html#privacy" : "docs.html#access";
    link.innerHTML = (kind === "Local" ? "Site permissions" : "About API keys") + icon("arrow");
    details.showModal();
  });
  cards.append(item);
}

function filterProviders() {
  const kind = document.querySelector(".filters [aria-pressed=true]").textContent;
  const term = query.value.trim().toLowerCase();
  let visible = 0;
  providers.forEach((provider, index) => {
    const match = (kind === "All" || kind === provider.kind) &&
      cards.children[index].textContent.toLowerCase().includes(term);
    cards.children[index].hidden = !match;
    if (match) visible++;
  });
  count.textContent = visible ? `Showing ${visible} of ${providers.length} providers · Selected capabilities only.`
    : "No providers found. Try another name or filter.";
}

for (const filter of filters) {
  filter.addEventListener("click", () => {
    for (const button of filters) button.setAttribute("aria-pressed", button === filter);
    filterProviders();
  });
}
query.value = new URLSearchParams(location.search).get("find") || "";
query.addEventListener("input", filterProviders);
filterProviders();
