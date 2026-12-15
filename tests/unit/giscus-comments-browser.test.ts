/**
 * Giscus comments (#5798, shared/comments-giscus.ts) in a real headless Chromium: the generated comment region and
 * Giscus client, against a stand-in for giscus.app whose script leaves behind what Giscus's own does
 * (fixtures/giscus-server.ts). Each entry's thread has a frame of its own, a move to another entry takes the last one's
 * frame, script and listener away, a sign-in comes back without losing the router's place, a script that can't be had
 * can be tried again, the comments follow the page's palette, and nothing loads before the visitor may see them.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page, type Route } from 'playwright';
import { compile } from 'svelte/compiler';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { RUNTIME_DIR, generateProject } from '@generator/index';
import { COMMENT_REGION_FILE, commentClientFile } from '@generator/comments';
import { CONSENT_CHOICE_EVENT } from '@generator/turnstile';
import { CONSENT_PURPOSE_ATTRS } from '@shared/integrations';
import { builtInVisitorText } from '@shared/visitor-text';
import { GISCUS_CLIENT, GISCUS_WIDGET } from './fixtures/giscus-server';

const SITE = 'https://blog.test';
const GISCUS = 'https://giscus.app';
const SETTINGS = { repo: 'octo/blog', repoId: 'R_kgDOAbc', categoryId: 'DIC_kwDOAbc' };
const words = builtInVisitorText('en') as Record<string, string>;

/** The region and the client a site with Giscus comments holds, as one script: `window.navigate(props)` is a move to an entry's page. */
async function bundle(asks: boolean): Promise<string> {
  const state: ProjectState = applyOperations(createStarterState('journal', 'Studio', false), [
    {
      type: 'collection.update',
      collectionId: 'journal',
      comments: { provider: 'giscus', enabled: true, clickToLoad: true, settings: SETTINGS }
    } as EditOperation,
    ...(asks ? [{ type: 'site.update' as const, privacyConsent: true }] : [])
  ]).state;
  const files = generateProject(state);
  const modules: Record<string, string> = {
    '\0entry': `import { flushSync, mount, unmount } from 'svelte'; import Region from '\\0region';
let shown = null;
window.navigate = (props) => {
	if (shown) unmount(shown);
	shown = props ? mount(Region, { target: document.getElementById('comments'), props: { ...props, load: () => import('\\0client') } }) : null;
	flushSync();
};`,
    '\0region': compile(files.get(`${RUNTIME_DIR}/${COMMENT_REGION_FILE}`)!, {
      filename: COMMENT_REGION_FILE,
      generate: 'client',
      css: 'injected',
      runes: true
    }).js.code,
    '\0client': files.get(`${RUNTIME_DIR}/${commentClientFile('giscus')}`)!,
    './visitor-text.js': files.get(`${RUNTIME_DIR}/visitor-text.js`)!,
    $app_env: 'export const dev = false;'
  };
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'giscus-comments',
        resolveId: (id) => (id === '$app/env' ? '$app_env' : id in modules ? id : null),
        load: (id) => modules[id] ?? null
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The region did not bundle');
  return chunk.code;
}

/** An entry's region props, as its page gives them. */
const entry = (id: string, more: Record<string, unknown> = {}, settings: Record<string, string> = {}) => ({
  provider: 'Giscus',
  collectionId: 'journal',
  entryId: id,
  url: `${SITE}/journal/${id}/`,
  title: `Post ${id}`,
  language: 'en-GB',
  scheme: 'light',
  clickToLoad: false,
  settings: { ...SETTINGS, ...settings },
  ...more
});

describe.skipIf(!existsSync(chromium.executablePath()))('Giscus comments on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  const scripts = {} as Record<'free' | 'asks', string>;
  let asked: URL[];
  let errors: string[];
  /** Answers a request to Giscus in place of the stand-in, when it returns true. */
  let instead: (route: Route, url: URL) => boolean;

  beforeAll(async () => {
    [scripts.free, scripts.asks, browser] = await Promise.all([bundle(false), bundle(true), chromium.launch({ headless: true })]);
  }, 90_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    [asked, errors, instead] = [[], [], () => false];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const script = (route: Route) =>
    route.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: GISCUS_CLIENT });

  async function open(site: 'free' | 'asks' = 'free', address = '/journal/one/') {
    context = await browser.newContext({ colorScheme: 'light' });
    context.setDefaultTimeout(5_000);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(
      (url) => url.origin === GISCUS,
      (route) => {
        const url = new URL(route.request().url());
        asked.push(url);
        if (instead(route, url)) return;
        if (url.pathname.endsWith('/widget')) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: GISCUS_WIDGET });
        if (url.pathname === '/default.css')
          return route.fulfill({ contentType: 'text/css', body: '.giscus-frame { width: 100%; border: 0 }' });
        return script(route);
      }
    );
    await context.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/comments.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: scripts[site] })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Post</title></head><body><main id="comments"></main><script src="/comments.js"></script></body></html>'
          })
    );
    await tab.goto(`${SITE}${address}`);
  }
  const go = (props: Record<string, unknown> | null) => tab.evaluate(`window.navigate(${JSON.stringify(props)})`);
  const thread = () => tab.frameLocator('iframe.giscus-frame').locator('#thread');
  const shows = (text: string) => expect.poll(async () => [await frames(), await thread().innerText()]).toEqual([1, text]);
  const frames = () => tab.locator('iframe').count();
  const theme = () => thread().getAttribute('data-theme');
  const runs = () => asked.filter((url) => url.pathname === '/client.js').length;
  /** What the last frame was asked for, and in which language. */
  const widget = () => {
    const url = asked.filter((u) => u.pathname.endsWith('/widget')).at(-1)!;
    return { ...Object.fromEntries(url.searchParams), path: url.pathname };
  };
  /** Calls the frame's own: to sign out, or to say its sign-in expired. */
  const frameSays = async (what: 'signOut' | 'expire') => {
    const frame = await (await tab.locator('iframe.giscus-frame').elementHandle())!.contentFrame();
    await frame!.evaluate(`window.giscusFrame.${what}()`);
  };
  /** Once the frame has said how tall it is, so it listens. */
  const heard = () =>
    expect
      .poll(() => tab.locator('iframe.giscus-frame').evaluate((el) => (el as unknown as { style: { height: string } }).style.height))
      .toBe('240px');
  const session = () => tab.evaluate<string | null>(`localStorage.getItem('giscus-session')`);
  const load = () => tab.getByRole('button', { name: words.commentsLoad });
  const answer = (value: string) =>
    tab.evaluate(
      `document.documentElement.setAttribute('${CONSENT_PURPOSE_ATTRS.analytics}', '${value}'); document.dispatchEvent(new CustomEvent('${CONSENT_CHOICE_EVENT}'));`
    );
  it('shows each entry’s thread by its own ID, one frame at a time across moves there and back', async () => {
    await open();
    await go(entry('one'));
    await shows('journal/one');
    expect(
      await tab.evaluate(`(({ crossOrigin, async }) => ({ crossOrigin, async }))(document.querySelector('script[src*="giscus"]'))`)
    ).toEqual({
      crossOrigin: 'anonymous',
      async: true
    });
    expect(widget()).toEqual({
      path: '/en/widget',
      origin: `${SITE}/journal/one/`,
      session: '',
      theme: 'light',
      reactionsEnabled: '1',
      emitMetadata: '0',
      inputPosition: 'bottom',
      ...SETTINGS,
      category: '',
      strict: '1',
      term: 'journal/one'
    });
    await go(entry('two'));
    await shows('journal/two');
    await go(entry('one', { url: `${SITE}/journal/renamed/` }));
    await shows('journal/one');
    expect(runs()).toBe(3);
    await go(null);
    // Nothing of it stays: no frame, script or style, no listener, and the page's own addEventListener as it was.
    expect(await tab.evaluate(`document.querySelectorAll('iframe, .giscus, #giscus-css, script[src*="giscus"]').length`)).toBe(0);
    expect(await tab.evaluate(`Object.hasOwn(window, 'addEventListener')`)).toBe(false);
  });

  it('leaves no listener of a thread that has gone to answer the next one’s messages', async () => {
    await open();
    await tab.evaluate(`localStorage.setItem('giscus-session', '"old"')`);
    for (const id of ['one', 'two', 'three']) {
      await go(entry(id));
      await shows(`journal/${id} signed in`);
      await heard();
    }
    const before = await tab.evaluate<number>(`window.giscusHeard`);
    // An expired sign-in is forgotten and the thread on the page comes back without it: a listener left from an earlier
    // thread would have forgotten it first, and the one on the page would have done nothing.
    await frameSays('expire');
    await shows('journal/three');
    expect(await session()).toBeNull();
    await heard();
    expect((await tab.evaluate<number>(`window.giscusHeard`)) - before).toBeLessThanOrEqual(2);
  });

  it('answers only its own frame, not a Giscus the page shows by other means', async () => {
    await open();
    await tab.evaluate(`localStorage.setItem('giscus-session', '"mine"')`);
    await go(entry('one'));
    await shows('journal/one signed in');
    await heard();
    const before = await tab.evaluate(`window.giscusHeard`);
    const told = tab.waitForEvent('console', (m) => m.text() === 'told');
    await tab.evaluate(`window.addEventListener('message', (e) => e.data.giscus?.error && console.log('told'));
      document.body.insertAdjacentHTML('beforeend', '<iframe id="other" src="${GISCUS}/widget?term=other&origin=${SITE}/"></iframe>')`);
    const other = await (await tab.locator('#other').elementHandle())!.contentFrame();
    await other!.waitForFunction('window.giscusFrame');
    await other!.evaluate(`window.giscusFrame.expire()`);
    await told;
    expect(await session()).toBe('"mine"');
    expect(await tab.evaluate(`window.giscusHeard`)).toBe(before);
  });

  it('draws only the page moved to when one is left while the script was on its way', async () => {
    const waiting: Route[] = [];
    instead = (route, url) => url.pathname === '/client.js' && waiting.length < 1 && !!waiting.push(route);
    await open();
    await go(entry('one'));
    await expect.poll(() => waiting.length).toBe(1);
    await go(entry('two'));
    // The browser may answer both threads' scripts with the one request.
    await script(waiting[0]);
    await shows('journal/two');
    await tab.waitForTimeout(200);
    await shows('journal/two');
    expect(await tab.evaluate(`window.giscusRuns`)).toBe(1);
    expect(await tab.evaluate(`Object.hasOwn(window, 'addEventListener')`)).toBe(false);
  });

  it('takes a sign-in out of the address and keeps the router’s place in history', async () => {
    await open('free', '/journal/one/?ref=feed&giscus=token#notes');
    await tab.evaluate(`history.replaceState({ 'router:index': 7 }, '')`);
    await go(entry('one'));
    await shows('journal/one signed in');
    expect(await tab.evaluate('location.href')).toBe(`${SITE}/journal/one/?ref=feed#notes`);
    expect(await tab.evaluate('history.state')).toEqual({ 'router:index': 7 });
    expect(await session()).toBe('"token"');
    // The next thread is signed in too.
    await go(entry('two'));
    await shows('journal/two signed in');
  });

  it('finds threads as the collection says, by what the page is as it loads', async () => {
    await open('free', '/journal/one/');
    await tab.evaluate(
      `document.title = 'One, on the blog'; document.head.insertAdjacentHTML('beforeend', '<meta property="og:title" content="One, shared">')`
    );
    for (const [mapping, term] of [
      ['pathname', 'journal/one/'],
      ['url', `${SITE}/journal/one/`],
      ['title', 'One, on the blog'],
      ['og:title', 'One, shared']
    ]) {
      await go(entry('one', {}, { mapping }));
      await shows(term);
      expect(widget()).toMatchObject({ strict: '0' });
    }
    await go(entry('one', {}, { mapping: 'title', strict: '1', category: 'Q&A', reactionsEnabled: '0', inputPosition: 'top' }));
    await expect.poll(widget).toMatchObject({ strict: '1', category: 'Q&A', reactionsEnabled: '0', inputPosition: 'top' });
  });

  it('asks for the language of the page in Giscus’s own code', async () => {
    await open();
    for (const [language, path] of [
      ['el', '/gr/widget'],
      ['pt-BR', '/pt/widget'],
      ['hr', '/hbs/widget'],
      ['zh-Hant-HK', '/zh-HK/widget'],
      ['zh-Hant', '/zh-TW/widget'],
      ['zh', '/zh-CN/widget'],
      ['sv', '/widget']
    ]) {
      await go(entry('one', { language }));
      await expect.poll(() => widget().path, { message: language }).toBe(path);
      await go(null);
      asked = asked.filter((url) => !url.pathname.endsWith('/widget'));
      asked.push(new URL(`${GISCUS}/none/widget`));
    }
  });

  it('follows the page’s palette in place, before the frame listens and after signing out too', async () => {
    await open();
    await go(entry('one', { scheme: 'system' }));
    await shows('journal/one');
    await heard();
    const first = await tab.locator('iframe').elementHandle();
    await tab.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(theme).toBe('dark');
    expect(await tab.evaluate((el) => (el as unknown as { isConnected: boolean }).isConnected, first)).toBe(true);
    expect(runs()).toBe(1);
    // Giscus loads the frame again in the theme it began in.
    await frameSays('signOut');
    await expect.poll(() => asked.filter((u) => u.pathname.endsWith('/widget')).length).toBe(2);
    expect(widget()).toMatchObject({ theme: 'light' });
    await expect.poll(theme).toBe('dark');
    // Changed once the frame has loaded again, before it listens.
    let reloaded = '';
    instead = (route, url) => {
      if (!url.pathname.endsWith('/widget')) return false;
      reloaded = url.search;
      void route.fulfill({ contentType: 'text/html; charset=utf-8', body: GISCUS_WIDGET.replace('}, 50)', '}, 600)') });
      return true;
    };
    const back = tab
      .locator('iframe')
      .evaluate((el) => new Promise<void>((done) => ((el as unknown as { onload: () => void }).onload = () => done())));
    await frameSays('signOut');
    await back;
    expect(reloaded).toContain('theme=light');
    await tab.emulateMedia({ colorScheme: 'light' });
    // Until the page has drawn in it: two changes within a frame are none.
    await tab.evaluate(`new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))`);
    await tab.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(theme).toBe('dark');
    // Changed while the frame is on its way.
    const waiting: Route[] = [];
    instead = (route, url) => url.pathname.endsWith('/widget') && !!waiting.push(route);
    await go(entry('two', { scheme: 'system' }));
    await expect.poll(() => waiting.length).toBe(1);
    await tab.emulateMedia({ colorScheme: 'light' });
    await waiting[0].fulfill({ contentType: 'text/html; charset=utf-8', body: GISCUS_WIDGET });
    await expect.poll(theme).toBe('light');
  });

  it('starts in the palette the page came to while the script was on its way, and keeps a theme of the collection’s', async () => {
    const waiting: Route[] = [];
    instead = (route, url) => url.pathname === '/client.js' && waiting.length < 1 && !!waiting.push(route);
    await open();
    await go(entry('one', { scheme: 'system' }, { theme: 'preferred_color_scheme' }));
    await expect.poll(() => waiting.length).toBe(1);
    await tab.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => tab.locator('script[src*="giscus"]').getAttribute('data-theme')).toBe('dark');
    await script(waiting[0]);
    await shows('journal/one');
    expect(widget()).toMatchObject({ theme: 'dark' });
    await go(entry('two', { scheme: 'system' }, { theme: 'cobalt' }));
    await shows('journal/two');
    await heard();
    await tab.emulateMedia({ colorScheme: 'light' });
    await tab.waitForTimeout(100);
    expect(await theme()).toBe('cobalt');
  });

  it('offers to load again when the script can’t be fetched or shows nothing, and then shows the comments', async () => {
    let body: string | null = null;
    instead = (route, url) => {
      if (url.pathname !== '/client.js' || body === GISCUS_CLIENT) return false;
      void (body === null
        ? route.fulfill({ status: 503, body: '' })
        : route.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body }));
      return true;
    };
    await open();
    await go(entry('one'));
    await tab.getByRole('alert').waitFor();
    expect(await tab.locator('.giscus, script[src*="giscus"]').count()).toBe(0);
    body = '';
    await load().click();
    await expect.poll(runs).toBe(2);
    await tab.getByRole('alert').waitFor();
    body = GISCUS_CLIENT;
    await load().click();
    await shows('journal/one');
  });

  it('offers to load again when the script never answers', async () => {
    instead = () => true;
    await open();
    await tab.clock.install();
    await go(entry('one'));
    await expect.poll(runs).toBe(1);
    await tab.clock.runFor(30_001);
    await tab.getByRole('alert').waitFor();
    expect(await tab.evaluate(`Object.hasOwn(window, 'addEventListener')`)).toBe(false);
  });

  it('leaves a Giscus the page has of its own alone', async () => {
    await open();
    await tab.evaluate(`document.body.insertAdjacentHTML('afterbegin', '<div class="giscus">Mine</div>')`);
    await go(entry('one'));
    await tab.getByRole('alert').waitFor();
    expect(await tab.locator('.giscus').allInnerTexts()).toEqual(['Mine']);
    expect(asked).toEqual([]);
  });

  it('asks Giscus for nothing before the visitor presses, or before they accept, and goes when they withdraw', async () => {
    await open();
    await go(entry('one', { clickToLoad: true }));
    await load().waitFor();
    expect(asked).toEqual([]);
    await load().click();
    await shows('journal/one');
    await context.close();
    asked = [];
    await open('asks');
    await go(entry('one'));
    await tab.getByRole('button', { name: words.consentSettings }).waitFor();
    expect(asked).toEqual([]);
    await answer('accept');
    await shows('journal/one');
    await answer('reject');
    await expect.poll(frames).toBe(0);
    // Withdrawn while the script is on its way: it never runs.
    const waiting: Route[] = [];
    instead = (route, url) => url.pathname === '/client.js' && !!waiting.push(route);
    await answer('accept');
    await expect.poll(() => waiting.length).toBe(1);
    await answer('reject');
    await script(waiting[0]);
    await tab.waitForTimeout(200);
    expect(await tab.evaluate(`window.giscusRuns`)).toBe(1);
    expect(await frames()).toBe(0);
  });
});
