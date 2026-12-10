/**
 * Content a component's UI state shows coming into view, in a real browser (#5376). The exported page, hydrated from
 * the server's markup, and the editor's preview with the real bridge: what shows as the page first draws never plays;
 * a visitor's click fades in (or fades in and lifts) the panel it shows, while hiding stays at once and the content is
 * focusable throughout; a visitor who asks for reduced motion, and print, see it at once; Edit never plays it. A tab's
 * selected style, changed on the same mounted button, eases with its own transition rather than snapping.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState, UiStateSchema } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { makeInstance } from '@engine/install';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { STATE_ENTER_ARMED_MS, STATE_ENTER_MS, STATE_ENTER_SETTLE_MS } from '@generator/style-rules';
import { eq, uiState } from '@catalogue/dsl';
import { FOUNDATION_AUTHOR as FOUNDATION } from './fixtures/packs';
import { bundle, removeRendered, serverHtml } from './generated-site';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://enter.test';
const SESSION = 'so-test';
const NONE = { type: 'none' as const, target: '' };
const PLAN: UiStateSchema = {
  type: 'enum',
  label: 'Plan',
  options: [
    { value: 'a', label: 'Starter' },
    { value: 'b', label: 'Team' }
  ],
  initial: 'b'
};
const TAB_STYLES = {
  base: { color: '#000000', transition: { transitions: [{ property: 'colors', duration: '400ms', easing: 'linear' }] } },
  'base:selected': { color: '#ff0000' }
};

/**
 * Home places a design with two tabs over a choice starting on Team (Starter fades in, Team lifts), and a disclosure
 * whose text fades in and whose note a closed disclosure shows by `{#if}` (it fades in again as it closes).
 */
function project(): ProjectState {
  const s = createStarterState('business', 'Test Studio', false);
  const def = {
    ...FOUNDATION.managed({
      componentId: 'test.enter',
      name: 'Enter tabs',
      category: 'content',
      tags: [],
      icon: 'sparkles',
      description: '',
      properties: {},
      parts: {},
      state: { plan: PLAN, open: { type: 'boolean', label: 'Open', initial: false } },
      build: (b) =>
        b.el('root', 'section', {}, [
          b.el('list', 'div', {}, [
            b.link('tab-a', NONE, 'Starter', 'secondary', { stateAction: { state: 'plan', op: 'set', value: 'a' }, styles: TAB_STYLES }),
            b.link('tab-b', NONE, 'Team', 'secondary', { stateAction: { state: 'plan', op: 'set', value: 'b' }, styles: TAB_STYLES })
          ]),
          b.el('panel-a', 'div', { when: eq(uiState('plan'), 'a') }, [b.text('text-a', 'p', 'Starter details')]),
          b.el('panel-b', 'div', { when: eq(uiState('plan'), 'b') }, [b.text('text-b', 'p', 'Team details')]),
          b.link('more', NONE, 'More', 'text', { stateAction: { state: 'open', op: 'toggle' } }),
          b.text('details', 'p', 'Cancel any time', { when: uiState('open') }),
          b.el('promo', 'div', { unless: uiState('open') }, [b.text('promo-text', 'p', 'Ask us anything')])
        ])
    }),
    owner: 'project' as const
  };
  s.components[def.id] = def;
  const home = s.pages[s.site.homePageId];
  const node = makeInstance(def, {});
  home.nodes[node.id] = node;
  home.rootIds.push(node.id);
  const set = (nodeId: string, value: string): EditOperation => ({
    type: 'node.setContent',
    owner: { kind: 'component', id: def.id },
    nodeId,
    field: 'stateEnter',
    value
  });
  return applyOperations(s, [set('panel-a', 'fade'), set('panel-b', 'lift'), set('details', 'fade'), set('promo', 'fade')]).state;
}

afterAll(removeRendered);

describe.skipIf(!browserInstalled)('content a UI state shows, coming into view in a browser', () => {
  let browser: Browser;
  let script: string;
  let ssr: string;
  const css = { clean: '', dev: '' };
  beforeAll(async () => {
    const s = project();
    const clean = generateProject(s);
    const dev = generateProject(s, { instrument: true });
    ssr = await serverHtml(clean, 'state-enter-browser-');
    for (const [variant, files] of [
      ['clean', clean],
      ['dev', dev]
    ] as const)
      css[variant] = ['tokens', 'theme', 'components', 'site'].map((f) => files.get(`src/lib/siteorigin/styles/${f}.css`) ?? '').join('\n');
    script = await bundle(clean, dev);
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  interface Opened {
    page: Page;
    site: Frame;
    problems: string[];
  }

  /** The hydrated export (`clean`), or the editor's variant in a frame of a stand-in editor with the bridge (`dev`, in Edit). */
  async function open(
    variant: 'clean' | 'dev',
    reducedMotion: 'reduce' | 'no-preference' = 'no-preference',
    settle = true
  ): Promise<Opened> {
    const page = await browser.newPage();
    await page.emulateMedia({ reducedMotion });
    const problems: string[] = [];
    page.on('console', (m) => {
      if ((m.type() === 'warning' || m.type() === 'error') && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    const site = `<!doctype html><html lang="en" class="so-js"><head><style>${css[variant]}</style></head><body><div id="app">${variant === 'clean' ? ssr : ''}</div></body></html>`;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      if (url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (url.pathname === '/site') return route.fulfill({ contentType: 'text/html', body: site });
      if (url.pathname === '/') {
        const editor = `<!doctype html><title>Editor</title><iframe name="${SESSION}" src="/site" style="width:1000px;height:700px;border:0"></iframe>`;
        return route.fulfill({ contentType: 'text/html', body: variant === 'dev' ? editor : site });
      }
      return route.fulfill({ status: 404, body: '' });
    });
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.goto(`${ORIGIN}/`);
    let frame = page.mainFrame();
    if (variant === 'dev') {
      await expect.poll(() => page.frame({ name: SESSION })?.url()).toBe(`${ORIGIN}/site`);
      frame = page.frame({ name: SESSION })!;
      await frame.waitForLoadState();
    }
    await frame.addScriptTag({ url: '/app.js', type: 'module' });
    await frame.waitForFunction('typeof window.startSite === "function"');
    await frame.evaluate(`window.startSite(${JSON.stringify(variant)})`);
    if (variant === 'dev') {
      await frame.addScriptTag({ url: '/bridge.js', type: 'module' });
      await frame.waitForFunction('window.__siteoriginBridge === true && document.documentElement.hasAttribute("data-so-editing")');
    }
    await frame.waitForFunction('document.querySelectorAll("[role=tab]").length === 2');
    // A visitor's first click comes after the first draw has settled (see STATE_ENTER_SETTLE_MS).
    if (settle) await page.waitForTimeout(STATE_ENTER_SETTLE_MS + 50);
    return { page, site: frame, problems };
  }

  async function mode({ page, site }: Opened, to: 'edit' | 'preview') {
    await page.evaluate(
      `document.querySelector('iframe').contentWindow.postMessage(${JSON.stringify({ protocolVersion: 1, sessionId: SESSION, type: 'mode', payload: { mode: to } })}, '*')`
    );
    await site.waitForFunction(`document.documentElement.hasAttribute('data-so-editing') === ${to === 'edit'}`);
  }

  /**
   * The element holding `text` (a panel, the disclosure's text, the note): whether it shows on screen, and the
   * animations playing on it, by name, with their duration. Scripts run in the page are strings: this file is
   * type-checked without the DOM's types.
   */
  const entering = (site: Frame, text: string) =>
    site.evaluate(`(() => {
      const el = [...document.querySelectorAll('.so-enter')].find((e) => e.textContent.trim() === ${JSON.stringify(text)});
      if (!el) return { present: false, shown: false, playing: [] };
      return {
        present: true,
        shown: getComputedStyle(el).display !== 'none',
        playing: el.getAnimations().filter((a) => a.animationName && a.playState === 'running').map((a) => [a.animationName, a.effect.getTiming().duration])
      };
    })()`) as Promise<{ present: boolean; shown: boolean; playing: Array<[string, number]> }>;

  /** The rendered opacity of the element holding `text`. */
  const opacity = (site: Frame, text: string) =>
    site.evaluate(
      `getComputedStyle([...document.querySelectorAll('.so-enter')].find((e) => e.textContent.trim() === ${JSON.stringify(text)})).opacity`
    ) as Promise<string>;

  /** Seeks the element's entrance to `ms` and reads its opacity and vertical offset there. */
  const sample = (site: Frame, text: string, ms: number) =>
    site.evaluate(`(() => {
      const el = [...document.querySelectorAll('.so-enter')].find((e) => e.textContent.trim() === ${JSON.stringify(text)});
      for (const a of el.getAnimations()) { a.pause(); a.currentTime = ${ms}; }
      const m = new DOMMatrix(getComputedStyle(el).transform);
      const out = { opacity: Number(getComputedStyle(el).opacity), y: m.m42 };
      for (const a of el.getAnimations()) a.finish();
      return out;
    })()`) as Promise<{ opacity: number; y: number }>;

  const ms = STATE_ENTER_MS.standard;

  it('never plays what the page first draws; a click fades in or lifts what it shows, and hides at once', async () => {
    const { page, site, problems } = await open('clean');
    try {
      // Team, chosen at first, and the note a closed disclosure shows: there at once, nothing playing.
      expect(await entering(site, 'Team details')).toEqual({ present: true, shown: true, playing: [] });
      expect(await entering(site, 'Ask us anything')).toEqual({ present: true, shown: true, playing: [] });
      expect(await entering(site, 'Cancel any time')).toMatchObject({ present: true, shown: false });

      // The disclosure first, which only its own state shows: its text, kept in the page, fades in as it opens; the note
      // {#if} removes goes at once, and comes back fading in as it closes. Team's panel, showing all along, never plays.
      await site.getByRole('button', { name: 'More' }).click();
      expect(await entering(site, 'Cancel any time')).toEqual({ present: true, shown: true, playing: [['so-enter-fade', ms]] });
      expect(await entering(site, 'Ask us anything')).toMatchObject({ present: false });
      expect(await entering(site, 'Team details')).toMatchObject({ shown: true, playing: [] });
      await site.getByRole('button', { name: 'More' }).click();
      expect(await entering(site, 'Ask us anything')).toEqual({ present: true, shown: true, playing: [['so-enter-fade', ms]] });
      expect(await entering(site, 'Cancel any time')).toEqual({ present: true, shown: false, playing: [] });

      await site.getByRole('tab', { name: 'Starter' }).click();
      // Starter fades in; Team is hidden at once, playing nothing on its way out.
      expect(await entering(site, 'Starter details')).toEqual({ present: true, shown: true, playing: [['so-enter-fade', ms]] });
      expect(await entering(site, 'Team details')).toEqual({ present: true, shown: false, playing: [] });
      const fade = await sample(site, 'Starter details', ms / 2);
      expect(fade.opacity).toBeGreaterThan(0.05);
      expect(fade.opacity).toBeLessThan(0.99);

      await site.getByRole('tab', { name: 'Team' }).click();
      expect(await entering(site, 'Team details')).toEqual({
        present: true,
        shown: true,
        playing: [
          ['so-enter-fade', ms],
          ['so-enter-lift', ms]
        ]
      });
      const lift = await sample(site, 'Team details', ms / 2);
      expect(lift.y).toBeGreaterThan(0);
      expect(lift.y).toBeLessThan(8);
      expect(await sample(site, 'Team details', ms)).toEqual({ opacity: 1, y: 0 });

      // Keyboard: the arrow keys still move between tabs, and the panel they show takes focus while it plays.
      await site.getByRole('tab', { name: 'Team' }).focus();
      await page.keyboard.press('ArrowLeft');
      expect(await site.evaluate(`document.activeElement.textContent.trim()`)).toBe('Starter');
      expect((await entering(site, 'Starter details')).playing).toEqual([['so-enter-fade', ms]]);
      // Focus reaching something inside the panel while it plays finishes its entrance at once, so nothing focused is
      // faded, and leaves the panel's other animations (a colour easing on it) to play out.
      await site.evaluate(`(() => {
        const panel = document.querySelector('[role="tabpanel"]:not(.so-state-off)');
        panel.animate({ color: ['red', 'blue'] }, 10000).id = 'own';
        const inner = panel.querySelector('p');
        inner.tabIndex = -1;
        inner.focus();
      })()`);
      expect(await site.evaluate(`document.activeElement.closest('[role="tabpanel"]') !== null`)).toBe(true);
      expect(
        await site.evaluate(
          `document.querySelector('[role="tabpanel"]:not(.so-state-off)').getAnimations().find((a) => a.id === 'own').playState`
        )
      ).toBe('running');
      expect(await entering(site, 'Starter details')).toEqual({ present: true, shown: true, playing: [] });
      expect(await opacity(site, 'Starter details')).toBe('1');
      // Focus leaving at once leaves it finished, the placement still armed.
      await site.evaluate(`document.activeElement.blur()`);
      expect(await entering(site, 'Starter details')).toEqual({ present: true, shown: true, playing: [] });
      expect(await opacity(site, 'Starter details')).toBe('1');
      // Once the click's moment has passed, what shows again for another reason (back from print) simply shows.
      await page.waitForTimeout(STATE_ENTER_ARMED_MS + 100);
      expect(await site.evaluate(`document.querySelectorAll('.so-enter-on').length`)).toBe(0);
      await page.emulateMedia({ media: 'print' });
      await page.emulateMedia({ media: 'screen' });
      expect(await entering(site, 'Starter details')).toEqual({ present: true, shown: true, playing: [] });
      expect(await entering(site, 'Ask us anything')).toEqual({ present: true, shown: true, playing: [] });
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('plays nothing for a click before the first draw has settled, which leaves what showed then still', async () => {
    const { page, site, problems } = await open('clean', 'no-preference', false);
    try {
      await site.getByRole('tab', { name: 'Starter' }).click();
      await site.getByRole('button', { name: 'More' }).click();
      expect(await entering(site, 'Starter details')).toEqual({ present: true, shown: true, playing: [] });
      expect(await entering(site, 'Cancel any time')).toEqual({ present: true, shown: true, playing: [] });
      // Each such change starts the wait again: Team, chosen soon after the disclosure opened (though long after the
      // page drew), shows at once, and the disclosure's text, still settling, stays still.
      await page.waitForTimeout(STATE_ENTER_SETTLE_MS / 2);
      await site.getByRole('button', { name: 'More' }).click();
      await site.getByRole('button', { name: 'More' }).click();
      await page.waitForTimeout(STATE_ENTER_SETTLE_MS / 2);
      await site.getByRole('tab', { name: 'Team' }).click();
      expect(await entering(site, 'Team details')).toEqual({ present: true, shown: true, playing: [] });
      expect(await entering(site, 'Cancel any time')).toEqual({ present: true, shown: true, playing: [] });
      // Back to Starter, then Team, once things have settled: each fades in (and lifts) as shown.
      await page.waitForTimeout(STATE_ENTER_SETTLE_MS + 50);
      await site.getByRole('tab', { name: 'Starter' }).click();
      expect((await entering(site, 'Starter details')).playing).toEqual([['so-enter-fade', ms]]);
      await site.getByRole('tab', { name: 'Team' }).click();
      expect((await entering(site, 'Team details')).playing).toEqual([
        ['so-enter-fade', ms],
        ['so-enter-lift', ms]
      ]);
      expect(await entering(site, 'Cancel any time')).toEqual({ present: true, shown: true, playing: [] });
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('shows it at once for a visitor who asks for reduced motion, and in print', async () => {
    const { page, site, problems } = await open('clean', 'reduce');
    try {
      await site.getByRole('tab', { name: 'Starter' }).click();
      expect(await entering(site, 'Starter details')).toEqual({ present: true, shown: true, playing: [] });
      expect(await opacity(site, 'Starter details')).toBe('1');
      await site.getByRole('button', { name: 'More' }).click();
      expect(await entering(site, 'Cancel any time')).toEqual({ present: true, shown: true, playing: [] });
      expect(await opacity(site, 'Cancel any time')).toBe('1');
      // Printing, with motion allowed: every panel shows, none of them playing.
      await page.emulateMedia({ media: 'print', reducedMotion: 'no-preference' });
      await site.getByRole('button', { name: 'More' }).click();
      expect(await entering(site, 'Ask us anything')).toEqual({ present: true, shown: true, playing: [] });
      expect(await entering(site, 'Team details')).toEqual({ present: true, shown: true, playing: [] });
      expect(await opacity(site, 'Ask us anything')).toBe('1');
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });

  it('eases a tab’s selected style on the same mounted button instead of snapping', async () => {
    const { page, site } = await open('clean');
    try {
      await site.evaluate(`document.querySelectorAll('[role="tab"]').forEach((t) => (t.kept = true))`);
      await site.getByRole('tab', { name: 'Starter' }).click();
      const eased = (await site.evaluate(`[...document.querySelectorAll('[role="tab"]')].map((t) => ({
        kept: t.kept === true,
        selected: t.getAttribute('aria-selected'),
        easing: t.getAnimations().filter((a) => a.transitionProperty === 'color').map((a) => a.effect.getTiming().duration)
      }))`)) as Array<{ kept: boolean; selected: string; easing: number[] }>;
      // Both buttons are the ones the page first drew, each easing its colour, one towards red and one away from it.
      expect(eased).toEqual([
        { kept: true, selected: 'true', easing: [400] },
        { kept: true, selected: 'false', easing: [400] }
      ]);
      const mid = (await site.evaluate(`(() => {
        const tab = document.querySelector('[role="tab"][aria-selected="true"]');
        const t = tab.getAnimations().find((a) => a.transitionProperty === 'color');
        t.pause(); t.currentTime = 200;
        return getComputedStyle(tab).color;
      })()`)) as string;
      expect(mid).not.toBe('rgb(0, 0, 0)');
      expect(mid).not.toBe('rgb(255, 0, 0)');
      // Each ends on its own style: the chosen tab's red, the other's resting black.
      const ends = await site.evaluate(`[...document.querySelectorAll('[role="tab"]')].map((t) => {
        t.getAnimations().forEach((a) => a.finish());
        return [t.getAttribute('aria-selected'), getComputedStyle(t).color];
      })`);
      expect(ends).toEqual([
        ['true', 'rgb(255, 0, 0)'],
        ['false', 'rgb(0, 0, 0)']
      ]);
    } finally {
      await page.close();
    }
  });

  it('plays in the editor’s Preview as on the site, and never in Edit, where the selection reveals content', async () => {
    const opened = await open('dev');
    const { page, site, problems } = opened;
    try {
      await mode(opened, 'preview');
      expect(await entering(site, 'Team details')).toEqual({ present: true, shown: true, playing: [] });
      await site.getByRole('tab', { name: 'Starter' }).click();
      expect(await entering(site, 'Starter details')).toEqual({ present: true, shown: true, playing: [['so-enter-fade', ms]] });
      // Back in Edit, content shown there (as the bridge shows what the selection is inside) is there at once, though
      // the placement is armed: its hiding class comes off here directly.
      await mode(opened, 'edit');
      await site.evaluate(
        `[...document.querySelectorAll('.so-enter')].find((e) => e.textContent.trim() === 'Team details').classList.remove('so-state-off')`
      );
      expect(await entering(site, 'Team details')).toEqual({ present: true, shown: true, playing: [] });
      expect(problems).toEqual([]);
    } finally {
      await page.close();
    }
  });
});
