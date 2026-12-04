import type { Page } from "@playwright/test";

/** Waits until the dock stands still: no finite animation running in the page's main or on the dock, and its top
 *  the same 100 ms apart (capped at 3 s). Right after a card opens the dock is still settling (e.g. 529.7, 529.1, 529),
 *  so a top read at once can sit a few px off where it ends up. */
export const dockSettled = (page: Page) => page.evaluate(async () => {
  const moving = () => document.getAnimations().some(animation => {
    const target = (animation.effect as KeyframeEffect | null)?.target;
    return animation.playState === "running" && animation.effect?.getComputedTiming().iterations !== Infinity && target instanceof Element && target.closest("main, [data-dock]") !== null;
  });
  let last = NaN;
  for (const started = performance.now(); performance.now() - started < 3_000;) {
    await new Promise(done => setTimeout(done, 100));
    const top = document.querySelector("[data-dock]")!.getBoundingClientRect().top;
    if (top === last && !moving()) return;
    last = top;
  }
});
