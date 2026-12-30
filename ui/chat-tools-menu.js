/** Popover menu controller for composer tools (mirrors ui/chat-actions-menu.js). */
export function initToolsMenu({ trigger, menu, list }) {
  const nativeGroup = "focusGroup" in HTMLElement.prototype;
  const nativeInvoker = "commandForElement" in HTMLButtonElement.prototype;
  const anchored = globalThis.CSS?.supports?.("position-area: block-start") === true;
  if (!nativeGroup) {
    list.setAttribute("role", "menu");
    for (const button of list.querySelectorAll("button")) button.tabIndex = -1;
  }
  // Earlier invokers/source options do not establish an implicit anchor.
  if (anchored && !(globalThis.ToggleEvent && "source" in ToggleEvent.prototype)) {
    trigger.style.setProperty("anchor-name", "--tools-menu");
    menu.style.setProperty("position-anchor", "--tools-menu");
  }
  let pointerOpen = false;
  let enterAt = null;
  const isOpen = () => menu.matches(":popover-open");
  const items = () => [...list.querySelectorAll("button:not(:disabled)")];
  const restore = (fromPointer = false) => {
    if (trigger.isConnected) trigger.focus({ preventScroll: true, focusVisible: !fromPointer });
  };
  const close = ({ restoreFocus = true, fromPointer = false } = {}) => {
    if (!isOpen()) return;
    if (restoreFocus) restore(fromPointer);
    menu.hidePopover();
  };
  const position = () => {
    if (anchored || !isOpen()) return;
    const rect = trigger.getBoundingClientRect();
    const bounds = menu.getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const height = document.documentElement.clientHeight;
    const top = rect.top - 8 - bounds.height >= 8 ? rect.top - bounds.height - 8 : rect.bottom + 8;
    menu.style.setProperty("--menu-left", `${Math.max(8, Math.min(rect.left, width - bounds.width - 8))}px`);
    menu.style.setProperty("--menu-top", `${Math.max(8, Math.min(top, height - bounds.height - 8))}px`);
  };
  const outsideFocus = (event) => {
    if (event.target !== trigger && !menu.contains(event.target)) close({ restoreFocus: false });
  };
  const onScroll = (event) => { if (!menu.contains(event.target)) close({ restoreFocus: false }); };
  const opened = () => {
    document.addEventListener("focusin", outsideFocus);
    window.addEventListener("resize", position);
    document.addEventListener("scroll", onScroll, true);
  };
  const closed = () => {
    document.removeEventListener("focusin", outsideFocus);
    window.removeEventListener("resize", position);
    document.removeEventListener("scroll", onScroll, true);
  };
  menu.addEventListener("toggle", (event) => {
    const open = event.newState === "open";
    trigger.setAttribute("aria-expanded", String(open));
    if (!open) { closed(); return; }
    position(); opened();
    if (enterAt !== null) {
      const buttons = items();
      buttons[enterAt === "last" ? buttons.length - 1 : 0]?.focus();
    } else restore(true);
    enterAt = null;
  });
  trigger.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    pointerOpen = true;
  });
  trigger.addEventListener("click", (event) => {
    if (trigger.disabled) return;
    if (!pointerOpen) enterAt ??= "first";
    pointerOpen = false;
    if (nativeInvoker) return;
    event.preventDefault();
    if (isOpen()) close();
    else menu.showPopover({ source: trigger });
  });
  trigger.addEventListener("keydown", (event) => {
    pointerOpen = false;
    if (event.key === "Tab" && isOpen()) { close(); return; }
    if (event.key === "Escape" && isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      enterAt = event.key === "ArrowUp" ? "last" : "first";
      if (!isOpen()) trigger.click();
      else {
        const buttons = items();
        buttons[enterAt === "last" ? buttons.length - 1 : 0]?.focus();
        enterAt = null;
      }
    }
  });
  list.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (event.key === "Tab") { close(); return; }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    if (nativeGroup && !["Home", "End"].includes(event.key)) return;
    const buttons = items();
    if (!buttons.length) return;
    const index = buttons.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
      (index + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
    event.preventDefault();
    event.stopImmediatePropagation();
    buttons[next]?.focus();
  }, true);
  return { isOpen, close };
}
