import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVE_BADGE_BACKGROUND_COLOR,
  ACTIVE_BADGE_FRAMES,
  ACTIVE_BADGE_INTERVAL_MS,
  ACTIVE_BADGE_TEXT_COLOR,
  BADGE_RETRY_DELAY_MS,
  DEFAULT_ACTION_TITLE,
  MAX_BADGE_DISPLAY_COUNT,
  MAX_BADGE_RETRIES,
  computeActionBadgeState,
  createActionBadgeController,
} from "../src/action-badge.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("computeActionBadgeState", () => {
  it("clears the badge and restores the default title when idle or invalid", () => {
    for (const input of [0, -1, NaN, Infinity, 1.5, null, undefined]) {
      expect(computeActionBadgeState(input)).toEqual({
        activeCount: 0,
        text: "",
        title: DEFAULT_ACTION_TITLE,
      });
    }
  });

  it("formats pulsing dot frames for single active requests and counts for multiple", () => {
    expect(computeActionBadgeState(1)).toEqual({
      activeCount: 1,
      text: "·",
      title: "Inference Bridge — 1 active request",
      backgroundColor: ACTIVE_BADGE_BACKGROUND_COLOR,
      textColor: ACTIVE_BADGE_TEXT_COLOR,
    });
    expect(computeActionBadgeState(1, 0).text).toBe(ACTIVE_BADGE_FRAMES[0]);
    expect(computeActionBadgeState(1, 1).text).toBe("··");
    expect(computeActionBadgeState(1, 2).text).toBe("···");
    expect(computeActionBadgeState(1, 3).text).toBe("·");
    expect(computeActionBadgeState(2)).toEqual({
      activeCount: 2,
      text: "2",
      title: "Inference Bridge — 2 active requests",
      backgroundColor: ACTIVE_BADGE_BACKGROUND_COLOR,
      textColor: ACTIVE_BADGE_TEXT_COLOR,
    });
    expect(computeActionBadgeState(MAX_BADGE_DISPLAY_COUNT)).toMatchObject({
      activeCount: 99,
      text: "99",
      title: "Inference Bridge — 99 active requests",
    });
    expect(computeActionBadgeState(MAX_BADGE_DISPLAY_COUNT + 1)).toMatchObject({
      activeCount: 100,
      text: "99+",
      title: "Inference Bridge — 100 active requests",
    });
  });
});

describe("createActionBadgeController", () => {
  it("applies 0 -> 1 -> 2 -> 1 -> 0 transitions and skips redundant updates", async () => {
    const action = {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
    };
    const controller = createActionBadgeController(() => action);

    await controller.sync(0);
    await controller.sync(0);
    expect(action.setBadgeText).toHaveBeenCalledTimes(1);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "" });
    expect(action.setTitle).toHaveBeenLastCalledWith({ title: DEFAULT_ACTION_TITLE });
    expect(action.setBadgeBackgroundColor).not.toHaveBeenCalled();

    await controller.sync(0, { force: true });
    expect(action.setBadgeText).toHaveBeenCalledTimes(2);

    await controller.sync(1);
    await controller.sync(1);
    expect(action.setBadgeText).toHaveBeenCalledTimes(3);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" });
    expect(action.setBadgeBackgroundColor).toHaveBeenLastCalledWith({
      color: ACTIVE_BADGE_BACKGROUND_COLOR,
    });
    expect(action.setBadgeTextColor).toHaveBeenLastCalledWith({
      color: ACTIVE_BADGE_TEXT_COLOR,
    });
    expect(controller.getState().activeCount).toBe(1);

    await controller.sync(2);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "2" });
    expect(action.setTitle).toHaveBeenLastCalledWith({
      title: "Inference Bridge — 2 active requests",
    });

    await controller.sync(1);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" });

    await controller.sync(0);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "" });
    expect(action.setTitle).toHaveBeenLastCalledWith({ title: DEFAULT_ACTION_TITLE });
    expect(controller.getState().activeCount).toBe(0);
    controller.dispose();
  });

  it("pulses dot frames while count is 1, stops at 2 and 0, and never emits late frames", async () => {
    vi.useFakeTimers();
    const action = {
      setBadgeText: vi.fn(async () => {}),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
    };
    const controller = createActionBadgeController(() => action);

    await controller.sync(1);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" });

    await vi.advanceTimersByTimeAsync(ACTIVE_BADGE_INTERVAL_MS);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "··" });

    await vi.advanceTimersByTimeAsync(ACTIVE_BADGE_INTERVAL_MS);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "···" });

    await vi.advanceTimersByTimeAsync(ACTIVE_BADGE_INTERVAL_MS);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" });

    // Switching to 2 stops pulsing and displays the numeric count.
    await controller.sync(2);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "2" });
    const countAtTwo = action.setBadgeText.mock.calls.length;
    await vi.advanceTimersByTimeAsync(ACTIVE_BADGE_INTERVAL_MS * 3);
    expect(action.setBadgeText).toHaveBeenCalledTimes(countAtTwo);

    // Dropping back to 1 resumes pulsing from the first frame.
    await controller.sync(1);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "·" });
    await vi.advanceTimersByTimeAsync(ACTIVE_BADGE_INTERVAL_MS);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "··" });

    // Clearing stops pulsing and never writes late frames.
    await controller.sync(0);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "" });
    const countAtZero = action.setBadgeText.mock.calls.length;
    await vi.advanceTimersByTimeAsync(ACTIVE_BADGE_INTERVAL_MS * 4);
    expect(action.setBadgeText).toHaveBeenCalledTimes(countAtZero);
    controller.dispose();
  });

  it("serializes concurrent transitions in call order and skips superseded queued writes", async () => {
    const order = [];
    let releaseFirst;
    const action = {
      setBadgeText: vi.fn(({ text }) => {
        order.push(`start:${text}`);
        if (text === "·") {
          return new Promise((resolve) => {
            releaseFirst = () => {
              order.push("end:·");
              resolve();
            };
          });
        }
        order.push(`end:${text}`);
        return Promise.resolve();
      }),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
    };
    const controller = createActionBadgeController(() => action);
    const p1 = controller.sync(1);
    await vi.waitFor(() => expect(releaseFirst).toBeTypeOf("function"));
    const p2 = controller.sync(0);
    expect(order).toEqual(["start:·"]);
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(order).toEqual(["start:·", "end:·", "start:", "end:"]);
    expect(controller.getState().text).toBe("");

    // Queued sync(1) superseded synchronously by sync(0) skips the stale write.
    order.length = 0;
    await Promise.all([controller.sync(1), controller.sync(0)]);
    expect(order).toEqual(["start:", "end:"]);
    expect(controller.getState().text).toBe("");
    controller.dispose();
  });

  it("tolerates missing chrome.action, missing setBadgeTextColor, and rejected API calls", async () => {
    const missing = createActionBadgeController(() => undefined);
    await expect(missing.sync(1)).resolves.toBeUndefined();

    const partial = {
      setBadgeText: vi.fn(() => Promise.reject(new Error("boom"))),
      setBadgeBackgroundColor: vi.fn(() => {
        throw new Error("sync boom");
      }),
      setTitle: vi.fn(async () => {}),
    };
    const controller = createActionBadgeController(() => partial);
    await expect(controller.sync(3)).resolves.toBeUndefined();
    expect(partial.setBadgeText).toHaveBeenCalledWith({ text: "3" });
    expect(partial.setTitle).toHaveBeenCalledWith({
      title: "Inference Bridge — 3 active requests",
    });
    controller.dispose();
  });

  it("retries failed badge writes on the next sync without requiring force", async () => {
    const action = {
      setBadgeText: vi.fn()
        .mockRejectedValueOnce(new Error("transient failure"))
        .mockResolvedValue(undefined),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
    };
    const controller = createActionBadgeController(() => action, {
      retryDelayMs: 0,
    });

    // First clear fails — must not be cached as committed.
    await controller.sync(0);
    expect(action.setBadgeText).toHaveBeenCalledTimes(1);

    // Next sync(0) retries without force and succeeds.
    await controller.sync(0);
    expect(action.setBadgeText).toHaveBeenCalledTimes(2);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "" });

    // Once committed, a subsequent sync(0) is deduplicated.
    await controller.sync(0);
    expect(action.setBadgeText).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("automatically retries a failed idle clear with bounded backoff and cancels on new sync or dispose", async () => {
    vi.useFakeTimers();
    const action = {
      setBadgeText: vi.fn()
        .mockRejectedValueOnce(new Error("transient clear failure"))
        .mockResolvedValue(undefined),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
    };
    const controller = createActionBadgeController(() => action);

    await controller.sync(0);
    expect(action.setBadgeText).toHaveBeenCalledTimes(1);

    // Automatically retries once after BADGE_RETRY_DELAY_MS and succeeds.
    await vi.advanceTimersByTimeAsync(BADGE_RETRY_DELAY_MS);
    expect(action.setBadgeText).toHaveBeenCalledTimes(2);
    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "" });

    // No extra retries after success.
    await vi.advanceTimersByTimeAsync(BADGE_RETRY_DELAY_MS * 5);
    expect(action.setBadgeText).toHaveBeenCalledTimes(2);
    controller.dispose();

    // Exhausts retries after MAX_BADGE_RETRIES, then allows a later manual sync(0).
    const alwaysFail = {
      setBadgeText: vi.fn().mockRejectedValue(new Error("still down")),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
    };
    const failingController = createActionBadgeController(() => alwaysFail);
    await failingController.sync(0);
    expect(alwaysFail.setBadgeText).toHaveBeenCalledTimes(1);
    for (let attempt = 1; attempt <= MAX_BADGE_RETRIES; attempt += 1) {
      await vi.advanceTimersByTimeAsync(BADGE_RETRY_DELAY_MS * attempt);
    }
    expect(alwaysFail.setBadgeText).toHaveBeenCalledTimes(1 + MAX_BADGE_RETRIES);
    await vi.advanceTimersByTimeAsync(BADGE_RETRY_DELAY_MS * 10);
    expect(alwaysFail.setBadgeText).toHaveBeenCalledTimes(1 + MAX_BADGE_RETRIES);

    // Once exhausted, a later sync(0) can still retry.
    alwaysFail.setBadgeText.mockResolvedValueOnce(undefined);
    await failingController.sync(0);
    expect(alwaysFail.setBadgeText).toHaveBeenCalledTimes(2 + MAX_BADGE_RETRIES);
    failingController.dispose();

    // Dispose cancels pending retries.
    const cancelAction = {
      setBadgeText: vi.fn().mockRejectedValue(new Error("temp")),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
    };
    const cancelController = createActionBadgeController(() => cancelAction);
    await cancelController.sync(0);
    cancelController.dispose();
    await vi.advanceTimersByTimeAsync(BADGE_RETRY_DELAY_MS * 5);
    expect(cancelAction.setBadgeText).toHaveBeenCalledTimes(1);
  });

  it("does not skip sync(0) when returning from an in-flight sync(1) back to committed 0", async () => {
    vi.useFakeTimers();
    let releaseOne;
    const action = {
      setBadgeText: vi.fn(({ text }) => {
        if (text === "·") {
          return new Promise((resolve) => {
            releaseOne = resolve;
          });
        }
        return Promise.resolve();
      }),
      setBadgeBackgroundColor: vi.fn(async () => {}),
      setBadgeTextColor: vi.fn(async () => {}),
      setTitle: vi.fn(async () => {}),
    };
    const controller = createActionBadgeController(() => action);

    await controller.sync(0);
    const p1 = controller.sync(1);
    await vi.waitFor(() => expect(releaseOne).toBeTypeOf("function"));

    // sync(1) is still in flight so lastCommittedCount is still 0.
    // sync(0) must NOT be skipped — it must stop pulsing and clear the badge.
    const p0 = controller.sync(0);
    releaseOne();
    await Promise.all([p1, p0]);

    expect(action.setBadgeText).toHaveBeenLastCalledWith({ text: "" });
    const callsAfterClear = action.setBadgeText.mock.calls.length;
    await vi.advanceTimersByTimeAsync(ACTIVE_BADGE_INTERVAL_MS * 4);
    expect(action.setBadgeText).toHaveBeenCalledTimes(callsAfterClear);
    controller.dispose();
  });
});
