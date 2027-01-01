import type { Page } from '@playwright/test';

/**
 * Waits for what is fading or sliding in to finish. A dialog counts as visible
 * from its first, nearly transparent frame, and axe measures contrast as
 * painted: run then, it reports text that is fine once the fade ends. Endless
 * animations, such as a loading pulse, are not waited for.
 */
export async function animationsDone(page: Page) {
  await page.evaluate(() =>
    Promise.allSettled(
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
        .map((a) => a.finished),
    ),
  );
}
