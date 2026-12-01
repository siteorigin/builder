import type { Locator, Page } from 'playwright';

/** What the app's tooltip (#2961) says: its name, its keycaps and its muted state line. */
export interface AppTip {
  name: string | null;
  keys: string[];
  state: string | null;
}

/**
 * Hovers `target` until the app's tooltip shows and reads it, then moves the pointer off it. Real time, so it waits out
 * the tooltip's delay; the page never has a native `title` to read instead.
 */
export async function hoverTip(page: Page, target: Locator): Promise<AppTip> {
  const bubble = page.locator('.tip');
  // Another tooltip's close and the next one's open are separate; start from none.
  await away(page);
  await bubble.waitFor({ state: 'detached' });
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
  await bubble.waitFor({ state: 'visible' });
  const read = await readTip(bubble);
  await away(page);
  await bubble.waitFor({ state: 'detached' });
  return read;
}

/** Hovers `target` until the tooltip shows, runs `check` while it does, then moves off. */
export async function hoverTipOpen(page: Page, target: Locator, check: () => Promise<void>): Promise<void> {
  const bubble = page.locator('.tip');
  await away(page);
  await bubble.waitFor({ state: 'detached' });
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 6 });
  await bubble.waitFor({ state: 'visible' });
  await check();
  await away(page);
  await bubble.waitFor({ state: 'detached' });
}

/** The tooltip on screen now, as it reads. */
export async function readTip(bubble: Locator): Promise<AppTip> {
  const text = async (selector: string) => ((await bubble.locator(selector).count()) ? await bubble.locator(selector).innerText() : null);
  return { name: await text('.tip-name'), keys: await bubble.locator('.tip-key').allInnerTexts(), state: await text('.tip-state') };
}

/** The pointer off every control: the page's far corner, where nothing is drawn. */
async function away(page: Page) {
  const size = page.viewportSize();
  // In steps: the tooltip hears the pointer leave only by its moves.
  await page.mouse.move((size?.width ?? 800) - 2, (size?.height ?? 600) - 2, { steps: 6 });
}
