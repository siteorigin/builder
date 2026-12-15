/**
 * Disqus comments (#5801, shared/comments-disqus.ts) in a real headless Chromium: the generated comment region and
 * Disqus client, against a stand-in for the forum's embed.js (fixtures/disqus-server.ts). The script loads once, a move
 * to another entry resets it with that entry's details, nothing is drawn outside the thread, and nothing loads before
 * the visitor may see the comments.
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
import { DISQUS_EMBED } from './fixtures/disqus-server';

const SITE = 'https://blog.test';
const EMBED = 'https://my-blog.disqus.com/embed.js';
const words = builtInVisitorText('en') as Record<string, string>;

/** The region and the client a site with Hyvor Talk comments holds, as one script: `window.navigate(props)` is a move to an entry's page. */
async function bundle(asks: boolean, ads = false): Promise<string> {
  const state: ProjectState = applyOperations(createStarterState('journal', 'Studio', false), [
    {
      type: 'collection.update',
      collectionId: 'journal',
      comments: { provider: 'disqus', enabled: true, clickToLoad: true, settings: { shortname: 'my-blog' } }
    } as EditOperation,
    ...(asks ? [{ type: 'site.update' as const, privacyConsent: true }] : []),
    ...(ads ? [{ type: 'site.update', integrations: { googleAds: { conversionId: 'AW-123456789' } } } as EditOperation] : [])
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
    '\0client': files.get(`${RUNTIME_DIR}/${commentClientFile('disqus')}`)!,
    './visitor-text.js': files.get(`${RUNTIME_DIR}/visitor-text.js`)!,
    $app_env: 'export const dev = false;'
  };
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'disqus-comments',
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
  provider: 'Disqus',
  advertising: true,
  collectionId: 'journal',
  entryId: id,
  url: `${SITE}/journal/${id}/`,
  title: `Post ${id}`,
  language: 'en-GB',
  scheme: 'light',
  clickToLoad: false,
  settings: { shortname: 'my-blog', ...settings },
  ...more
});

describe.skipIf(!existsSync(chromium.executablePath()))('Disqus comments on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  const scripts = {} as Record<'free' | 'asks' | 'ads', string>;
  let asked: string[];
  let errors: string[];
  /** Answers a request to Disqus in place of the stand-in, when it returns true. */
  let instead: (route: Route, url: URL) => boolean;

  beforeAll(async () => {
    [scripts.free, scripts.asks, scripts.ads, browser] = await Promise.all([
      bundle(false),
      bundle(true),
      bundle(true, true),
      chromium.launch({ headless: true })
    ]);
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

  async function open(site: 'free' | 'asks' | 'ads' = 'free') {
    context = await browser.newContext({ colorScheme: 'light' });
    context.setDefaultTimeout(5_000);
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(
      (url) => url.hostname.endsWith('.disqus.com'),
      (route) => {
        const url = new URL(route.request().url());
        asked.push(url.href);
        if (instead(route, url)) return;
        return route.fulfill({ contentType: 'text/javascript', body: DISQUS_EMBED });
      }
    );
    await context.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/comments.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: scripts[site] })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Post</title><style>@media (prefers-color-scheme: dark) { body { color: rgb(238, 238, 238) } }</style></head><body><main id="comments"></main><script src="/comments.js"></script></body></html>'
          })
    );
    await tab.goto(`${SITE}/journal/one/`);
  }
  const go = (props: Record<string, unknown> | null) => tab.evaluate(`window.navigate(${JSON.stringify(props)})`);
  const thread = () => tab.locator('#disqus_thread');
  const shows = (id: string) => expect.poll(() => thread().allInnerTexts()).toEqual([`Comments of journal/${id}`]);
  const log = () => tab.evaluate<{ runs: number; resets: number; drawn: Array<Record<string, unknown>>; lost: number }>('window.disqusLog');
  const load = () => tab.getByRole('button', { name: words.commentsLoad });

  it('loads embed.js once and resets it for each entry, keyed by the entry’s own ID', async () => {
    await open();
    await go(entry('one', { language: 'pt-BR' }));
    await shows('one');
    await go(entry('two'));
    await shows('two');
    await go(null);
    await expect.poll(async () => await tab.locator('#disqus_thread p').count()).toBe(0);
    expect(await tab.evaluate('window.disqus_config')).toBeUndefined();
    // The same entry under a new address keeps its thread.
    await go(entry('one', { url: `${SITE}/journal/renamed/` }));
    await shows('one');
    const { runs, drawn, lost } = await log();
    expect([runs, lost]).toEqual([1, 0]);
    expect(drawn.map(({ identifier, url, title, language }) => [identifier, url, title, language])).toEqual([
      ['journal/one', `${SITE}/journal/one/`, 'Post one', 'pt_BR'],
      ['journal/two', `${SITE}/journal/two/`, 'Post two', 'en'],
      ['journal/one', `${SITE}/journal/renamed/`, 'Post one', 'en']
    ]);
    expect(asked).toEqual([EMBED]);
  });

  it('never runs a script whose entry was left while it was on its way', async () => {
    const held: Array<() => void> = [];
    instead = (route) => {
      held.push(() => void route.fulfill({ contentType: 'text/javascript', body: DISQUS_EMBED }).catch(() => {}));
      return true;
    };
    await open();
    await go(entry('one'));
    await expect.poll(() => asked.length).toBe(1);
    await go(null);
    expect(await thread().count()).toBe(0);
    await go(entry('two'));
    await expect.poll(() => held.length).toBeGreaterThan(0);
    for (let i = 0; i < 2; i++) {
      held.splice(0).forEach((release) => release());
      await tab.waitForTimeout(100);
    }
    await shows('two');
    expect(await log()).toMatchObject({ runs: 1, lost: 0 });
  });

  it('draws only inside its own hidden element when an entry is left before Disqus has drawn', async () => {
    await open();
    await go(entry('one'));
    await expect.poll(() => tab.evaluate('!!window.DISQUS')).toBe(true);
    await go(null);
    await tab.waitForTimeout(100);
    // The stand-in drew after the thread was left: that goes at once.
    expect(await thread().isVisible()).toBe(false);
    expect(await tab.locator('#disqus_thread p').count()).toBe(0);
    await go(entry('two'));
    await shows('two');
    expect((await log()).lost).toBe(0);
    expect(await thread().count()).toBe(1);
  });

  it('offers to load again when embed.js can’t be fetched, or never answers', async () => {
    let down = true;
    instead = (route) => {
      if (!down) return false;
      void route.fulfill({ status: 503, body: '' });
      return true;
    };
    await open();
    await go(entry('one'));
    await tab.getByRole('alert').waitFor();
    expect(await tab.locator('script[src*="disqus"]').count()).toBe(0);
    expect(await thread().count()).toBe(0);
    down = false;
    await load().click();
    await shows('one');
    await context.close();
    instead = () => true;
    asked = [];
    await open();
    await tab.clock.install();
    await go(entry('one'));
    await expect.poll(() => asked.length).toBe(1);
    await tab.clock.runFor(30_001);
    await tab.getByRole('alert').waitFor();
  });

  it('draws again in the new palette', async () => {
    await open();
    await go(entry('one', { scheme: 'system' }));
    await shows('one');
    await tab.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => thread().locator('p').getAttribute('data-colour')).toBe('rgb(238, 238, 238)');
    expect((await log()).runs).toBe(1);
  });

  it('reloads the page for another forum, keeping the press that asked for its comments', async () => {
    await open();
    await go(entry('one'));
    await shows('one');
    await go(entry('two', { clickToLoad: true }, { shortname: 'other-blog' }));
    const reloaded = tab.waitForEvent('load');
    await load()
      .click()
      .catch(() => {});
    await reloaded;
    await go(entry('two', { clickToLoad: true }, { shortname: 'other-blog' }));
    await shows('two');
    expect(asked).toEqual([EMBED, 'https://other-blog.disqus.com/embed.js']);
  });

  it('waits for Marketing too, where the site asks about it on its own', async () => {
    await open('ads');
    await go(entry('one'));
    await tab.getByRole('button', { name: words.consentSettings }).waitFor();
    const answer = (marketing: string) =>
      tab.evaluate(
        `document.documentElement.setAttribute('${CONSENT_PURPOSE_ATTRS.analytics}', 'accept'); document.documentElement.setAttribute('${CONSENT_PURPOSE_ATTRS.marketing}', '${marketing}'); document.dispatchEvent(new Event('${CONSENT_CHOICE_EVENT}'));`
      );
    await answer('reject');
    await tab.waitForTimeout(100);
    expect(asked).toEqual([]);
    await answer('accept');
    await shows('one');
    await answer('reject');
    await tab.getByRole('button', { name: words.consentSettings }).waitFor();
    expect(await tab.locator('#disqus_thread p').count()).toBe(0);
  });

  it('asks Disqus for nothing before the visitor presses or accepts, and stops on withdrawal', async () => {
    await open();
    await go(entry('one', { clickToLoad: true }));
    await load().waitFor();
    expect(asked).toEqual([]);
    await load().click();
    await shows('one');
    await context.close();
    asked = [];
    await open('asks');
    await go(entry('one'));
    await tab.getByRole('button', { name: words.consentSettings }).waitFor();
    expect(asked).toEqual([]);
    const answer = (value: string) =>
      tab.evaluate(
        `document.documentElement.setAttribute('${CONSENT_PURPOSE_ATTRS.analytics}', '${value}'); document.dispatchEvent(new Event('${CONSENT_CHOICE_EVENT}'));`
      );
    await answer('accept');
    await shows('one');
    await answer('reject');
    await tab.getByRole('button', { name: words.consentSettings }).waitFor();
    expect(await thread().isVisible()).toBe(false);
    expect(await tab.locator('#disqus_thread p').count()).toBe(0);
    expect(asked).toEqual([EMBED]);
  });
});
