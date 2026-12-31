/**
 * Toolbar action badge state computation and serialized chrome.action controller.
 */

export const DEFAULT_ACTION_TITLE = "Inference Bridge — open settings";
export const ACTIVE_BADGE_BACKGROUND_COLOR = "#0f5c4c";
export const ACTIVE_BADGE_TEXT_COLOR = "#f4fff9";
export const ACTIVE_BADGE_FRAMES = Object.freeze(["·", "··", "···"]);
export const ACTIVE_BADGE_INTERVAL_MS = 400;
export const MAX_BADGE_DISPLAY_COUNT = 99;

/**
 * Compute badge text, colors, and tooltip title for the given active request count.
 * @param {number} activeCount
 * @param {number} [frameIndex]
 * @returns {{
 *   activeCount: number,
 *   text: string,
 *   title: string,
 *   backgroundColor?: string,
 *   textColor?: string,
 * }}
 */
export function computeActionBadgeState(activeCount, frameIndex = 0) {
  const count = Number.isInteger(activeCount) && activeCount > 0 ? activeCount : 0;
  if (count === 0) {
    return {
      activeCount: 0,
      text: "",
      title: DEFAULT_ACTION_TITLE,
    };
  }
  if (count === 1) {
    const normalizedFrame =
      ((Math.trunc(Number(frameIndex)) || 0) % ACTIVE_BADGE_FRAMES.length +
        ACTIVE_BADGE_FRAMES.length) %
      ACTIVE_BADGE_FRAMES.length;
    return {
      activeCount: 1,
      text: ACTIVE_BADGE_FRAMES[normalizedFrame],
      title: "Inference Bridge — 1 active request",
      backgroundColor: ACTIVE_BADGE_BACKGROUND_COLOR,
      textColor: ACTIVE_BADGE_TEXT_COLOR,
    };
  }
  const text = count > MAX_BADGE_DISPLAY_COUNT ? "99+" : String(count);
  return {
    activeCount: count,
    text,
    title: `Inference Bridge — ${count} active requests`,
    backgroundColor: ACTIVE_BADGE_BACKGROUND_COLOR,
    textColor: ACTIVE_BADGE_TEXT_COLOR,
  };
}

/**
 * Invoke a chrome.action method safely, ignoring missing APIs and rejections.
 * Returns true when the method is absent or succeeded, false when it failed.
 * @param {any} action
 * @param {any} fn
 * @param {any} arg
 * @returns {Promise<boolean>}
 */
function safeCall(action, fn, arg) {
  if (typeof fn !== "function") return Promise.resolve(true);
  return Promise.resolve()
    .then(() => fn.call(action, arg))
    .then(
      () => true,
      () => false,
    );
}

/**
 * Create a serialized controller that updates the extension toolbar badge.
 * Pulses middle-dot frames for a single active request, displays the numeric
 * count for concurrent requests, and clears when idle.
 * @param {() => any} [getAction]
 * @param {{ intervalMs?: number }} [options]
 */
export function createActionBadgeController(
  getAction = () => globalThis.chrome?.action,
  { intervalMs = ACTIVE_BADGE_INTERVAL_MS } = {},
) {
  /** @type {number | null} */
  let lastCommittedCount = null;
  /** @type {number | null} */
  let inFlightCount = null;
  let syncSeq = 0;
  let latestCount = 0;
  let frameIndex = 0;
  /** @type {ReturnType<typeof setInterval> | null} */
  let timer = null;
  /** @type {Promise<void>} */
  let queue = Promise.resolve();

  function stopPulse() {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  }

  /**
   * @param {string} text
   */
  async function applyBadgeTextOnly(text) {
    if (latestCount !== 1) return;
    const action = getAction();
    if (!action) return;
    await safeCall(action, action.setBadgeText, { text });
  }

  function startPulse() {
    if (timer !== null || !(intervalMs > 0)) return;
    timer = setInterval(() => {
      if (latestCount !== 1) {
        stopPulse();
        return;
      }
      frameIndex = (frameIndex + 1) % ACTIVE_BADGE_FRAMES.length;
      const text = ACTIVE_BADGE_FRAMES[frameIndex];
      queue = queue.then(() => applyBadgeTextOnly(text));
    }, intervalMs);
  }

  /**
   * @param {ReturnType<typeof computeActionBadgeState>} state
   * @returns {Promise<boolean>}
   */
  async function applyState(state) {
    const action = getAction();
    if (!action) return false;
    let ok = await safeCall(action, action.setBadgeText, { text: state.text });
    if (state.activeCount > 0) {
      ok =
        (await safeCall(action, action.setBadgeBackgroundColor, {
          color: state.backgroundColor,
        })) && ok;
      ok =
        (await safeCall(action, action.setBadgeTextColor, {
          color: state.textColor,
        })) && ok;
    }
    ok = (await safeCall(action, action.setTitle, { title: state.title })) && ok;
    return ok;
  }

  /**
   * @param {number} activeCount
   * @param {{ force?: boolean }} [options]
   * @returns {Promise<void>}
   */
  function sync(activeCount, { force = false } = {}) {
    const normalizedCount =
      Number.isInteger(activeCount) && activeCount > 0 ? activeCount : 0;
    const effectiveCount = inFlightCount ?? lastCommittedCount;
    if (!force && effectiveCount === normalizedCount) {
      return queue;
    }
    if (normalizedCount !== 1) {
      stopPulse();
    }
    if (normalizedCount === 1 || force) {
      frameIndex = 0;
    }
    inFlightCount = normalizedCount;
    latestCount = normalizedCount;
    const seq = ++syncSeq;
    const state = computeActionBadgeState(normalizedCount, frameIndex);
    queue = queue.then(async () => {
      const ok = await applyState(state);
      if (ok) {
        lastCommittedCount = normalizedCount;
      } else if (lastCommittedCount === normalizedCount) {
        lastCommittedCount = null;
      }
      if (seq === syncSeq) {
        inFlightCount = null;
      }
    });
    if (normalizedCount === 1) {
      startPulse();
    }
    return queue;
  }

  function getState() {
    return computeActionBadgeState(latestCount, frameIndex);
  }

  function dispose() {
    stopPulse();
  }

  return { sync, getState, dispose };
}
