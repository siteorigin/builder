import assert from 'node:assert/strict';
import { join } from 'node:path';
import { clickPreview, createProject, eventually } from '../harness.mjs';

/** Exercise the real composer and preview on an isolated Home page with a selected heading. */
export async function headingChat(win, work) {
  await win.reload();
  await win.waitForSelector('.welcome');
  const frame = await createProject(win, {
    name: 'Garden House Studio',
    parentDir: join(work, 'sites'),
    starter: 'business',
    sampleImages: false
  });
  const snapshot = () => win.evaluate(async () => (await window.builder.project.snapshot()).state);
  const heading = frame.locator('h1').first();
  const selected = async () =>
    win
      .locator('.ov-chip .label')
      .first()
      .innerText({ timeout: 400 })
      .catch(() => '');
  for (let i = 0; i < 4 && !/heading/i.test(await selected()); i++) {
    await clickPreview(win, heading);
    await win.waitForTimeout(300);
  }
  assert.match(await selected(), /heading/i);
  const chat = win.locator('.rail-right [data-rail="ai"]');
  if ((await chat.getAttribute('aria-pressed')) !== 'true') await chat.click();
  const initial = await snapshot();
  const home = initial.site.homePageId;
  const hero = (state) => state.pages[home].nodes[initial.pages[home].rootIds[0]];
  const messages = () => win.evaluate(async () => (await window.builder.ai.conversations()).active.messages);
  const send = async (text) => {
    const before = (await messages()).length;
    await win.fill('.composer textarea', text);
    await win.locator('.composer textarea').press('Enter');
    await eventually(
      async () => {
        const rows = await messages();
        assert.ok(rows.length > before && rows.at(-1)?.result, 'Waiting for this turn to finish');
      },
      90000,
      250
    );
    const { result } = (await messages()).at(-1);

    return result;
  };
  return { heading, initial, hero, snapshot, send, messages };
}
