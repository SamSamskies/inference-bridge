// Progressive enhancement for the statically rendered /providers/ directory.

const cardsList = document.querySelector(".cards");
const detailsDialog = document.querySelector("#provider");
const filters = [...document.querySelectorAll(".filters button")];
const queryInput = document.querySelector("#filter");
const countStatus = document.querySelector("#count");

if (cardsList && filters.length && countStatus) {
  const cards = [...cardsList.children];

  for (const card of cards) {
    const trigger = card.querySelector("[data-setup-trigger]");
    if (!trigger || !detailsDialog) continue;
    trigger.addEventListener("click", () => {
      const title = detailsDialog.querySelector("#provider-name");
      const body = detailsDialog.querySelector("p");
      const link = detailsDialog.querySelector("a");
      if (title) title.textContent = card.dataset.providerName || "";
      if (body) body.textContent = card.dataset.setupNote || "";
      if (link) {
        link.href = card.dataset.setupLinkHref || "/providers/";
        const label = card.dataset.setupLinkLabel || "View privacy details";
        const arrow = link.querySelector("svg");
        link.replaceChildren(document.createTextNode(`${label} `));
        if (arrow) link.append(arrow);
      }
      detailsDialog.showModal();
    });
  }

  const filterProviders = () => {
    const activeButton = document.querySelector('.filters [aria-pressed="true"]');
    const activeKind = activeButton?.dataset.kindFilter || "All";
    const term = (queryInput?.value || "").trim().toLowerCase();
    let visible = 0;

    for (const card of cards) {
      const cardKind = card.dataset.kind || "";
      const searchText = (card.dataset.searchText || card.textContent || "").toLowerCase();
      const match =
        (activeKind === "All" || activeKind === cardKind) &&
        searchText.includes(term);
      card.hidden = !match;
      if (match) visible += 1;
    }

    countStatus.textContent = visible
      ? `Showing ${visible} of ${cards.length} providers · Capabilities vary by model and browser.`
      : "No providers found. Try another name or filter.";
  };

  for (const button of filters) {
    button.addEventListener("click", () => {
      for (const other of filters) {
        other.setAttribute("aria-pressed", String(other === button));
      }
      filterProviders();
    });
  }

  if (queryInput) {
    queryInput.value = new URLSearchParams(location.search).get("find") || "";
    queryInput.addEventListener("input", filterProviders);
  }
  filterProviders();
}
