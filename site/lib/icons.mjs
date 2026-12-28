export const ICON_PATHS = Object.freeze({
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
});

export function renderIcon(name) {
  if (!Object.hasOwn(ICON_PATHS, name)) {
    throw new Error(`Unknown icon name: "${name}"`);
  }
  return `<svg aria-hidden="true" class="icon" viewBox="0 0 24 24"><path d="${ICON_PATHS[name]}"/></svg>`;
}

export function replaceIconSlots(html) {
  return html.replace(/<i\s+data-icon="([a-z0-9-]+)"\s*><\/i>/g, (_match, name) =>
    renderIcon(name)
  );
}
