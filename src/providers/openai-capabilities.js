/** @param {unknown} model */
export function isOpenAIGpt62Model(model) {
  return typeof model === "string" && /^gpt-6\.2-(?:astra|sol)(?:$|-)/i.test(model.trim());
}

/** @param {unknown} model */
export function isOpenAIGpt63AstraModel(model) {
  return typeof model === "string" && /^gpt-6\.3-astra(?:$|-)/i.test(model.trim());
}

/** @param {unknown} model */
export function openaiModelOmitsTemperature(model) {
  return isOpenAIGpt62Model(model) || isOpenAIGpt63AstraModel(model);
}

/** Existing Responses image-generation model policy, owned by the adapter. */
export function openaiModelSupportsImageOutput(model) {
  if (typeof model !== "string") return false;
  const id = model.trim().toLowerCase();
  if (!id) return false;
  return (
    id.startsWith("gpt-4o") ||
    id.startsWith("gpt-4.1") ||
    id.startsWith("gpt-5") ||
    id.startsWith("gpt-6") ||
    id.startsWith("o3")
  );
}
