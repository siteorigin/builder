/**
 * The selected style state (#1973) in a real browser, on the real theme: a design's tab buttons, the buttons of a
 * choice group and a disclosure's button take the author's selected look while they are chosen, on or open, follow the
 * choice as a visitor changes it, keep it under the pointer, and win over the theme's own rules for a chosen segment.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState, UiStateSchema } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { makeInstance } from '@engine/install';
import { generateProject } from '@generator/index';
import { eq, uiState } from '@catalogue/dsl';
import { FOUNDATION_AUTHOR as FOUNDATION } from './fixtures/packs';
import { bundle, removeRendered, serverHtml } from './generated-site';
import { routeCss } from './fixtures/route-css';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://selected.test';
const NONE = { type: 'none' as const, target: '' };
const PLAN: UiStateSchema = {
  type: 'enum',
  label: 'Plan',
  options: [
    { value: 'a', label: 'Solar' },
    { value: 'b', label: 'Battery' },
    { value: 'c', label: 'Backup' }
  ],
  initial: 'b'
};
const SIZE: UiStateSchema = {
  type: 'enum',
  label: 'Size',
  options: [
    { value: 'small', label: 'Small' },
    { value: 'large', label: 'Large' }
  ],
  initial: 'small'
};
const RED = 'rgb(255, 0, 0)';
const BLUE = 'rgb(0, 0, 255)';
const WHITE = 'rgb(255, 255, 255)';

/** The look a chosen button takes in the design, and what it takes under the pointer. */
const LOOK = { 'base:selected': { background: '#ff0000', color: '#ffffff' }, 'base:hover': { background: '#00aa00' } };

/** A design with tabs over a choice, a group of buttons for a second choice, and a disclosure. */
function project(): ProjectState {
  const s = createStarterState('business', 'Test Studio', false);
  const def = {
    ...FOUNDATION.managed({
      componentId: 'test.selected',
      name: 'Package tabs',
      category: 'content',
      tags: [],
      icon: 'sparkles',
      description: '',
      properties: {},
      parts: {},
      state: { plan: PLAN, size: SIZE, open: { type: 'boolean', label: 'Open', initial: false } },
      build: (b) =>
        b.el('root', 'section', {}, [
          b.el(
            'tabs',
            'div',
            {},
            (['a', 'b', 'c'] as const).map((v) =>
              b.link(`tab-${v}`, NONE, `Tab ${v}`, 'secondary', { styles: LOOK, stateAction: { state: 'plan', op: 'set', value: v } })
            )
          ),
          ...(['a', 'b', 'c'] as const).map((v) =>
            b.el(`panel-${v}`, 'div', { when: eq(uiState('plan'), v) }, [b.text(`text-${v}`, 'p', `Panel ${v}`)])
          ),
          b.el(
            'sizes',
            'div',
            {},
            (['small', 'large'] as const).map((v) =>
              b.link(`size-${v}`, NONE, `Size ${v}`, 'secondary', { styles: LOOK, stateAction: { state: 'size', op: 'set', value: v } })
            )
          ),
          b.el('big', 'div', { when: eq(uiState('size'), 'large') }, [b.text('big-text', 'p', 'Large details')]),
          b.link('more', NONE, 'More', 'secondary', {
            styles: { 'base:selected': { background: '#0000ff', color: '#ffffff' } },
            stateAction: { state: 'open', op: 'toggle' }
          }),
          b.el('details', 'div', { when: uiState('open') }, [b.text('details-text', 'p', 'Cancel any time')])
        ])
    }),
    owner: 'project' as const
  };
  s.components[def.id] = def;
  const home = s.pages[s.site.homePageId];
  const node = makeInstance(def, {});
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  return s;
}

afterAll(removeRendered);

describe.skipIf(!browserInstalled)('the selected state in a browser', () => {
  let browser: Browser;
  let script: string;
  let ssr: string;
  let css: string;
  beforeAll(async () => {
    const s = project();
    const clean = generateProject(s);
    ssr = await serverHtml(clean, 'selected-state-browser-');
    css = [
      ...['tokens', 'theme', 'components', 'site'].map((f) => clean.get(`src/lib/siteorigin/styles/${f}.css`) ?? ''),
      routeCss(clean)
    ].join('\n');
    script = await bundle(clean, generateProject(s, { instrument: true }));
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function open(): Promise<{ page: Page; site: Frame; problems: string[] }> {
    const page = await browser.newPage();
    const problems: string[] = [];
    page.on('console', (m) => {
      if ((m.type() === 'warning' || m.type() === 'error') && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    const html = `<!doctype html><html lang="en" class="so-js"><head><style>${css}</style></head><body><div id="app">${ssr}</div></body></html>`;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto(`${ORIGIN}/`);
    await page.addScriptTag({ url: '/app.js', type: 'module' });
    await page.waitForFunction('typeof window.startSite === "function"');
    await page.evaluate(`window.startSite('clean')`);
    // Hydrated: the buttons answer a click.
    await page.waitForFunction('document.querySelectorAll("[role=tab]").length === 3');
    return { page, site: page.mainFrame(), problems };
  }

  /** A button's background and text colour, by its label. */
  const paint = (site: Frame, label: string) =>
    site.evaluate(`(() => {
      const el = [...document.querySelectorAll('button, a')].find((b) => b.textContent.trim() === ${JSON.stringify(label)});
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.color];
    })()`) as Promise<[string, string]>;

  it('shows the chosen tab in the author’s look and follows the visitor’s choice, under the pointer too', async () => {
    const { page, site, problems } = await open();
    try {
      expect(await site.evaluate(`document.querySelector('[role="tab"][aria-selected="true"]').textContent.trim()`)).toBe('Tab b');
      expect(await paint(site, 'Tab b')).toEqual([RED, WHITE]);
      expect((await paint(site, 'Tab a'))[0]).not.toBe(RED);
      expect((await paint(site, 'Tab c'))[0]).not.toBe(RED);
      // Another choice takes the look and gives it up.
      await site.getByRole('tab', { name: 'Tab a' }).click();
      await page.mouse.move(5, 5);
      await expect.poll(() => paint(site, 'Tab a')).toEqual([RED, WHITE]);
      expect((await paint(site, 'Tab b'))[0]).not.toBe(RED);
      // Hovering a tab that is not chosen shows its hover; one that is chosen keeps its selected look.
      const resting = (await paint(site, 'Tab c'))[0];
      await site.getByRole('tab', { name: 'Tab c' }).hover();
      await expect.poll(async () => (await paint(site, 'Tab c'))[0]).not.toBe(resting);
      expect((await paint(site, 'Tab c'))[0]).not.toBe(RED);
      await site.getByRole('tab', { name: 'Tab a' }).hover();
      await expect.poll(async () => (await paint(site, 'Tab a'))[0]).toBe(RED);
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('wins over the theme’s own look for the chosen button of a choice group, and follows the choice', async () => {
    const { page, site } = await open();
    try {
      expect(await site.evaluate(`document.querySelector('.so-choice-group > [aria-pressed="true"]').textContent.trim()`)).toBe(
        'Size small'
      );
      expect(await paint(site, 'Size small')).toEqual([RED, WHITE]);
      expect((await paint(site, 'Size large'))[0]).not.toBe(RED);
      await site.getByRole('button', { name: 'Size large' }).click();
      await page.mouse.move(5, 5);
      await expect.poll(() => paint(site, 'Size large')).toEqual([RED, WHITE]);
      expect((await paint(site, 'Size small'))[0]).not.toBe(RED);
    } finally {
      await page.close();
    }
  });

  it('shows a disclosure’s button in its look while the disclosure is open', async () => {
    const { page, site } = await open();
    try {
      expect((await paint(site, 'More'))[0]).not.toBe(BLUE);
      await site.getByRole('button', { name: 'More' }).click();
      await page.mouse.move(5, 5);
      await expect
        .poll(() =>
          site.evaluate(
            `[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'More').getAttribute('aria-expanded')`
          )
        )
        .toBe('true');
      await expect.poll(() => paint(site, 'More')).toEqual([BLUE, WHITE]);
      await site.getByRole('button', { name: 'More' }).click();
      await page.mouse.move(5, 5);
      await expect.poll(async () => (await paint(site, 'More'))[0]).not.toBe(BLUE);
    } finally {
      await page.close();
    }
  });
});
