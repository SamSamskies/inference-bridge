function show(enabled, useSettingsInsteadOfPreferences) {
  const onEl = document.getElementsByClassName("state-on")[0];
  const offEl = document.getElementsByClassName("state-off")[0];
  const unknownEl = document.getElementsByClassName("state-unknown")[0];
  const button = document.querySelector("button.open-preferences");

  if (useSettingsInsteadOfPreferences) {
    if (onEl) onEl.innerText = "Inference Bridge is enabled in Safari Settings.";
    if (offEl) offEl.innerText = "Inference Bridge is currently off in Safari Settings.";
    if (unknownEl) unknownEl.innerText = "Turn on Inference Bridge in Safari Settings → Extensions.";
    if (button) button.innerText = "Quit and Open Safari Settings…";
  } else {
    if (onEl) onEl.innerText = "Inference Bridge is enabled in Safari Preferences.";
    if (offEl) offEl.innerText = "Inference Bridge is currently off in Safari Preferences.";
    if (unknownEl) unknownEl.innerText = "Turn on Inference Bridge in Safari Preferences → Extensions.";
    if (button) button.innerText = "Quit and Open Safari Extensions Preferences…";
  }

  if (typeof enabled === "boolean") {
    document.body.classList.toggle("state-on", enabled);
    document.body.classList.toggle("state-off", !enabled);
  } else {
    document.body.classList.remove("state-on");
    document.body.classList.remove("state-off");
  }
}

function openPreferences() {
  webkit.messageHandlers.controller.postMessage("open-preferences");
}

document.querySelector("button.open-preferences")?.addEventListener("click", openPreferences);
