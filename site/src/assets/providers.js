// Progressive enhancement for the statically rendered /providers/ directory.

const cardsList = document.querySelector(".cards");
const filters = [...document.querySelectorAll(".filters button")];
const queryInput = document.querySelector("#filter");
const countStatus = document.querySelector("#count");

if (cardsList && filters.length && countStatus) {
  const cards = [...cardsList.children];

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
