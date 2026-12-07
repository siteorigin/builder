/**
 * The AI connection card's success mark is built like the card's other states (#3391): the same disc, ring, icon size
 * and stroke, with a green tick on a soft green disc, in light and dark. The real stylesheets, in a real browser.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Imported only so a change to these stylesheets reaches this test through the import graph (test:changed runs the tests a
// branch's changes reach). The page reads them from disk below.
import '../../src/renderer/src/styles/tokens.css?raw';
import '../../src/renderer/src/panels/SettingsModal.css?raw';

const browserInstalled = existsSync(chromium.executablePath());
const read = (n: string) => readFileSync(resolve(`src/renderer/src/${n}.css`), 'utf8');
const layers = /^@layer [\w, ]+;$/m.exec(read('styles/index'))?.[0];
if (!layers) throw new Error('styles/index.css no longer declares the layer order');
const css = [layers, ...['styles/tokens', 'styles/reset', 'panels/SettingsModal'].map(read)].join('\n');

const state = (tone: string) =>
  `<div class="settings-status ${tone}"><span class="settings-status-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 6 9 17l-5-5"/></svg></span></div>`;
const BODY =
  ['neutral', 'ready', 'problem'].map(state).join('') + '<i id="ref" style="color: var(--green); background: var(--green-soft)"></i>';

const MEASURE = `(() => {
  const ref = getComputedStyle(document.getElementById('ref'));
  const marks = Object.fromEntries(['neutral', 'ready', 'problem'].map((tone) => {
    const disc = document.querySelector('.settings-status.' + tone + ' .settings-status-icon');
    const d = getComputedStyle(disc);
    const i = getComputedStyle(disc.firstElementChild);
    return [tone, {
      fill: d.backgroundColor,
      ink: d.color,
      ring: d.boxShadow,
      tick: i.stroke,
      shape: [d.width, d.height, d.borderRadius, i.width, i.height, i.strokeWidth].join(' ')
    }];
  }));
  return { marks, green: ref.color, soft: ref.backgroundColor };
})()`;

type Mark = { fill: string; ink: string; ring: string; tick: string; shape: string };

describe.skipIf(!browserInstalled)('The AI connection card’s success mark', { timeout: 30_000 }, () => {
  let browser: Browser;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  it.each(['light', 'dark'])('is a green tick on a soft green disc, shaped like the other states, in %s', async (appearance) => {
    await page.setContent(
      `<!doctype html><html data-appearance="${appearance}"><meta charset="utf-8"><style>${css}</style><body>${BODY}</body></html>`
    );
    const { marks, green, soft } = (await page.evaluate(MEASURE)) as {
      marks: Record<'neutral' | 'ready' | 'problem', Mark>;
      green: string;
      soft: string;
    };
    expect(marks.ready.shape).toBe(marks.neutral.shape);
    expect(marks.ready.shape).toBe(marks.problem.shape);
    expect(marks.ready.ink).toBe(green);
    expect(marks.ready.tick).toBe(green);
    expect(marks.ready.fill).toBe(soft);
    expect(marks.ready.ring).toMatch(/0px 0px 0px 1px inset/);
  });
});
