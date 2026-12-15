/**
 * Counting clicks on chosen links (#3614) in a real headless Chromium. The page is the published head of a site that
 * added Fathom, Plausible, Umami and Google Analytics, over plain HTML with no SvelteKit script at all, as a page
 * served with `csr = false` is; each service's own script is answered locally with one that reports what it is asked
 * to record. A click on a counted link records one event in each service, named by the author or by the link's words,
 * and the browser follows the link as ever: a new tab, the middle button, Enter, a click something on the page stops or
 * takes over, and services whose scripts are slow or blocked included. A site that asks for consent records nothing
 * before the visitor accepts Analytics, whatever they say to Marketing. The Posts writer keeps the mark on its anchors
 * through an edit.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState, RichText } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject, publishedHead } from '@generator/index';
import { linkEventsScript } from '@generator/link-events';
import { CONSENT_CSS, CONSENT_PURPOSES_CSS, CONSENT_SETTINGS, consentBanner } from '@generator/privacy-consent';
import { builtInVisitorText } from '@shared/visitor-text';
import { createRawSnippet } from 'svelte';
import { removeRendered, serverHtml } from './generated-site';

const browserInstalled = existsSync(chromium.executablePath());
afterAll(removeRendered);
const SITE = 'http://events.test';
const AWAY = 'https://away.test';
const GA_ID = 'G-AB12CD34EF';

/** A site with every service that records events, asking visitors first when `consent`. */
function site(consent = false, starter: Parameters<typeof createStarterState>[0] = 'blank'): ProjectState {
  const op = {
    type: 'site.update',
    integrations: {
      fathom: { siteId: 'ABCDEFGH' },
      plausible: { site: 'events.test' },
      umami: { websiteId: '6f2b8c1e-3d4a-4b5c-9e7f-0a1b2c3d4e5f' },
      googleAnalytics: { measurementId: GA_ID }
    },
    ...(consent ? { privacyConsent: true } : {})
  };
  return applyOperations(createStarterState(starter, 'Riverside Studio', false), [op as EditOperation]).state;
}

const words = builtInVisitorText('en') as Record<string, string>;
const plain = (svelte: string) =>
  svelte.replace(/ lang=\{textLang\('\w+'\)\}/g, '').replace(/\{text\(\)\.(\w+)\}/g, (_, k: string) => words[k]);
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/** The links a page has: counted under a name, under their words in every form they come in, and not at all. */
const LINKS = `<p><a id="named" href="${AWAY}/book" data-siteorigin-event="Book a call">Book now</a></p>
<p><a id="words" href="${AWAY}/guide" data-siteorigin-event="">Read   the
 guide</a></p>
<p><a id="split-a" href="${AWAY}/deal" data-siteorigin-event=""><strong>Big</strong></a><a href="${AWAY}/deal" data-siteorigin-event=""> </a><a id="split-b" href="${AWAY}/deal" data-siteorigin-event=""><em>deal</em></a> <a id="other" href="${AWAY}/deal" data-siteorigin-event="Other">x</a></p>
<p><a id="spaced-a" href="${AWAY}/menu" data-siteorigin-event="">Lunch</a> <!-- a marker --> <a id="spaced-b" href="${AWAY}/menu" data-siteorigin-event=""><b>menu</b></a></p>
<p><a id="picture" href="${AWAY}/pic" data-siteorigin-event=""><img alt="Our menu" src="${PIXEL}" width="20" height="20"></a>
<a id="file" href="${AWAY}/files/menu.pdf" download="menu.pdf" data-siteorigin-event=""><img alt="" src="${PIXEL}" width="20" height="20"></a>
<a id="host" href="${AWAY}/x" data-siteorigin-event=""><img alt="" src="${PIXEL}" width="20" height="20"></a>
<a id="aria" href="${AWAY}/y" data-siteorigin-event="" aria-label="Instagram"><svg width="20" height="20"><rect width="20" height="20"/></svg></a></p>
<p><a id="two-a" href="${AWAY}/two" data-siteorigin-event="">Book</a> <a id="two-b" href="${AWAY}/two" target="_blank" data-siteorigin-event="">Shop</a></p>
<p>See <a id="code-a" href="${AWAY}/code" data-siteorigin-event="">Read </a><a id="code-b" href="${AWAY}/code" data-siteorigin-event=""><code>guide</code></a> now</p>
<p><a id="btn-a" class="btn" href="${AWAY}/btn" data-siteorigin-event="">Call</a> <a id="btn-b" class="btn" href="${AWAY}/btn" data-siteorigin-event="">Visit</a></p>
<p>${['2024 report', 'click', '€ €', 'view complete', 'Café menu', 'A very long name for an event that runs past forty'].map((name, i) => `<a id="ga-${i}" href="${AWAY}/ga" data-siteorigin-event="${name}">${i}</a>`).join(' ')}</p>
<p><a id="plain" href="${AWAY}/plain">Plain</a> <a id="tab" href="${AWAY}/tab" target="_blank" data-siteorigin-event="New tab">Tab</a></p>
<div onclick="event.stopPropagation()"><a id="stopped" href="${AWAY}/stopped" data-siteorigin-event="Stopped">Stopped</a></div>
<p><a id="routed" href="${AWAY}/routed" data-siteorigin-event="Routed">Routed</a></p>
<script>document.getElementById('routed').addEventListener('click', (e) => e.preventDefault());</script>`;

const page = (head: string, state: ProjectState, body = `<main id="main">${LINKS}</main>`, consent = !!state.site.privacyConsent) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Home</title>${consent ? `<style>${CONSENT_CSS}${CONSENT_PURPOSES_CSS}</style>` : ''}\n${head}</head><body>${consent ? plain(consentBanner(state)) : ''}${body}${consent ? plain(CONSENT_SETTINGS) : ''}</body></html>`;

/** Each service's script, as the page loads it, reporting what it is asked to record (and counting itself ready). */
const STUBS: Record<string, string> = {
  'https://cdn.usefathom.com/': `window.fathom = { trackEvent: (name) => window.soSent('fathom', name) }; window.ready = (window.ready || 0) + 1;`,
  'https://plausible.io/': `(() => { const q = (window.plausible && window.plausible.q) || []; window.plausible = (name, o) => window.soSent('plausible', name, o && o.props && o.props.url); q.forEach((a) => window.plausible(...a)); window.ready = (window.ready || 0) + 1; })();`,
  'https://cloud.umami.is/': `window.umami = { track: (name, data) => window.soSent('umami', name, data && data.url) }; window.ready = (window.ready || 0) + 1;`,
  'https://www.googletagmanager.com/': `(() => { const push = dataLayer.push.bind(dataLayer); dataLayer.push = (a) => { if (a && a[0] === 'event') window.soSent('ga', a[1], a[2] && a[2].link_url, a[2] && a[2].send_to); return push(a); }; window.ready = (window.ready || 0) + 1; })();`
};

describe.skipIf(!browserInstalled)('counted links on the published website', { timeout: 30_000 }, () => {
  let browser: Browser;
  let context: BrowserContext;
  let tab: Page;
  let sent: unknown[][];
  let errors: string[];

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    sent = [];
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  /**
   * The page of `state`'s site. `away` answers the links' own site: a page to go to, or nothing (204, so the tab stays
   * where it is). `scripts` answers the services': at once, slowly, or not at all.
   */
  const open = async (
    state: ProjectState,
    options: {
      away?: 'page' | 'stay';
      scripts?: 'ready' | 'slow' | 'blocked';
      head?: string;
      body?: string;
      stubs?: Record<string, string>;
    } = {}
  ) => {
    context = await browser.newContext({ viewport: { width: 800, height: 900 } });
    context.setDefaultTimeout(5_000);
    await context.exposeBinding('soSent', (_source, ...args: unknown[]) => void sent.push(args));
    tab = await context.newPage();
    tab.on('pageerror', (e) => errors.push(e.message));
    await context.route(`${SITE}/**`, (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: page(options.head ?? publishedHead(state), state, options.body)
      })
    );
    await context.route(`${AWAY}/**`, (route) =>
      options.away === 'page'
        ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Away</title><p>Away</p>' })
        : route.fulfill({ status: 204 })
    );
    for (const [origin, body] of Object.entries({ ...STUBS, ...options.stubs }))
      await context.route(`${origin}**`, async (route) => {
        if (options.scripts === 'blocked') return route.abort();
        if (options.scripts === 'slow') await new Promise((done) => setTimeout(done, 4_000));
        await route.fulfill({ contentType: 'text/javascript', body }).catch(() => {});
      });
    // A deferred script holds the page's load events back while it loads, never what a visitor can click.
    if (options.scripts) (await tab.goto(`${SITE}/`, { waitUntil: 'commit' }), await tab.waitForSelector('#named'));
    else await tab.goto(`${SITE}/`, { waitUntil: 'load' });
  };
  const ready = () => tab.waitForFunction('window.ready === 4');
  const named = (service = 'fathom') => sent.filter((s) => s[0] === service).map((s) => s[1]);
  /** What a click on `selector` records in Fathom, once it has. */
  const clicked = async (selector: string, how: Parameters<Page['click']>[1] = {}) => {
    const before = named().length;
    await tab.click(selector, how);
    await expect.poll(() => named().length).toBeGreaterThan(before);
    return named().slice(before);
  };

  it('records one event in each added service for a click on a counted link, under its name, and the browser still follows it', async () => {
    await open(site(), { away: 'page' });
    await ready();
    await Promise.all([tab.waitForURL(`${AWAY}/book`), tab.click('#named')]);
    await expect.poll(() => sent.length).toBe(4);
    expect(sent.sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
      ['fathom', 'Book a call'],
      ['ga', 'Book_a_call', `${AWAY}/book`, GA_ID],
      ['plausible', 'Book a call', `${AWAY}/book`],
      ['umami', 'Book a call', `${AWAY}/book`]
    ]);
  });

  it('names a link with no name of its own by its words as a visitor reads them, all of them when bold, italic or code split it', async () => {
    await open(site());
    await ready();
    expect(await clicked('#words')).toEqual(['Read the guide']);
    expect(await clicked('#split-b')).toEqual(['Big deal']);
    expect(await clicked('#split-a')).toEqual(['Big deal']);
    expect(await clicked('#code-b')).toEqual(['Read guide']);
    expect(await clicked('#spaced-b')).toEqual(['Lunch menu']);
    expect(await clicked('#other')).toEqual(['Other']);
    // A link with no words: what names it, its picture's description, the file it downloads, the site it goes to.
    expect(await clicked('#aria')).toEqual(['Instagram']);
    expect(await clicked('#picture')).toEqual(['Our menu']);
    expect(await clicked('#file')).toEqual(['menu.pdf']);
    expect(await clicked('#host')).toEqual(['away.test']);
    // Google Analytics takes a name of its own kind.
    expect(named('ga')).toEqual([
      'Read_the_guide',
      'Big_deal',
      'Big_deal',
      'Read_guide',
      'Lunch_menu',
      'Other',
      'Instagram',
      'Our_menu',
      'menu_pdf',
      'away_test'
    ]);
  });

  it('keeps a link or button beside another to the same address apart, and gives Google Analytics a name it takes', async () => {
    await open(site());
    await ready();
    expect(await clicked('#two-b')).toEqual(['Shop']);
    expect(await clicked('#two-a')).toEqual(['Book']);
    // Two buttons side by side, set alike, going to one place, are two links.
    expect(await clicked('#btn-b')).toEqual(['Visit']);
    expect(await clicked('#btn-a')).toEqual(['Call']);
    const before = named('ga').length;
    for (let i = 0; i < 6; i++) await clicked(`#ga-${i}`);
    expect(named('ga').slice(before)).toEqual([
      'link_2024_report',
      'link_click',
      'link_click',
      'link_view_complete',
      'Café_menu',
      'A_very_long_name_for_an_event_that_runs'
    ]);
  });

  it('records in every other service when one fails or rejects, and nothing fails on the page', async () => {
    await open(site(), {
      stubs: {
        'https://cdn.usefathom.com/': `window.fathom = { trackEvent: () => { throw new Error('down'); } }; window.ready = (window.ready || 0) + 1;`,
        'https://cloud.umami.is/': `window.umami = { track: () => Promise.reject(new Error('offline')) }; window.ready = (window.ready || 0) + 1;`
      }
    });
    await ready();
    await tab.click('#named');
    await expect.poll(() => [named('plausible'), named('ga')]).toEqual([['Book a call'], ['Book_a_call']]);
    await tab.waitForTimeout(300);
  });

  it('counts the middle button, Enter, a held key, a new tab and a click the page stops or takes over, and nothing else, once however often it is in the page', async () => {
    const state = site();
    await open(state, { head: `${publishedHead(state)}\n${linkEventsScript(state.site)}` });
    await ready();
    expect(await clicked('#named', { button: 'middle' })).toEqual(['Book a call']);
    expect(await clicked('#named', { modifiers: ['ControlOrMeta'] })).toEqual(['Book a call']);
    expect(await clicked('#tab')).toEqual(['New tab']);
    expect(await clicked('#stopped')).toEqual(['Stopped']);
    expect(await clicked('#routed')).toEqual(['Routed']);
    const before = named().length;
    await tab.focus('#named');
    await tab.keyboard.press('Enter');
    await expect.poll(() => named().length).toBe(before + 1);
    // Neither a link that is not counted nor the right button records anything.
    await tab.click('#plain');
    await tab.click('#named', { button: 'right' });
    await tab.waitForTimeout(300);
    expect(named().length).toBe(before + 1);
    // Every service, once each time.
    expect([named('plausible').length, named('umami').length, named('ga').length]).toEqual([before + 1, before + 1, before + 1]);
  });

  it('records a click on the Foundation header’s own counted links, its action, notice and menus, and none on the others', async () => {
    let state = site(false, 'business');
    const owner = { kind: 'shell' as const, id: 'header' };
    const header = Object.values(state.site.shell.header.nodes).find((n) => n.kind === 'instance')!;
    const rows = (header.props as { links: Array<{ id: string }> }).links;
    const set = (prop: string, value: unknown, extra: object = {}) =>
      ({ type: 'instance.setProp', owner, nodeId: header.id, prop, value, ...extra }) as EditOperation;
    state = applyOperations(state, [
      set('ctaLabel', 'Book'),
      set('ctaLink', { type: 'url', target: `${AWAY}/book`, count: { event: 'Book a call' } }),
      set('notice', 'Spring sale on now'),
      set('noticeLabel', 'Shop the sale'),
      set('noticeLink', { type: 'url', target: `${AWAY}/sale`, count: {} }),
      set('links', { type: 'url', target: `${AWAY}/menu`, count: { event: 'Menu' } }, { itemId: rows[0].id, field: 'link' }),
      {
        type: 'instance.listInsert',
        owner,
        nodeId: header.id,
        prop: 'links',
        index: 1,
        item: { label: 'Deep dive', link: { type: 'url', target: `${AWAY}/deep`, count: {} }, sub: true }
      } as EditOperation,
      {
        type: 'instance.listInsert',
        owner,
        nodeId: header.id,
        prop: 'links',
        index: 2,
        item: { label: 'Shop', link: { type: 'url', target: `${AWAY}/shop`, count: { event: 'Shop' } } }
      } as EditOperation,
      {
        type: 'instance.listInsert',
        owner,
        nodeId: header.id,
        prop: 'links',
        index: 3,
        item: { label: 'Plain', link: { type: 'url', target: `${AWAY}/plain` } }
      } as EditOperation
    ]).state;
    // The published layout as the site renders it, its head and styles too, around an empty page.
    const body = await serverHtml(generateProject(state), 'link-events-header-', 'src/routes/+layout.svelte', true, {
      children: createRawSnippet(() => ({ render: () => '<p>Home</p>' }))
    });
    expect(body).toContain('so-link-events');
    await open(state, { head: '', body });
    await ready();
    const at = (path: string) => `a[href="${AWAY}${path}"]`;
    expect(
      await tab.$eval(at('/deep'), (a) => !!a.closest('li')?.parentElement?.closest('li')?.querySelector(':scope > a[href$="/menu"]'))
    ).toBe(true);
    expect(await tab.$eval(at('/shop'), (a) => !a.closest('li')?.parentElement?.closest('li'))).toBe(true);
    expect(await tab.getAttribute(at('/plain'), 'data-siteorigin-event')).toBeNull();
    /** Every service's record of one click, or Enter, on the header's link to `path`, once each. */
    const each = async (path: string, how: 'click' | 'key' | 'submenu' = 'click') => {
      const before = sent.length;
      // Away from a submenu the last choice left open.
      await tab.mouse.move(1, 899);
      await tab.evaluate('document.activeElement?.blur()');
      if (how === 'click') await tab.click(at(path));
      else {
        // A submenu opens while focus is on its parent.
        if (how === 'submenu') await tab.focus(at('/menu'));
        await tab.focus(at(path));
        await tab.keyboard.press('Enter');
      }
      await expect.poll(() => sent.length).toBe(before + 4);
      return sent.slice(before).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    };
    const records = (name: string, path: string) => [
      ['fathom', name],
      ['ga', name.replace(/ /g, '_'), `${AWAY}${path}`, GA_ID],
      ['plausible', name, `${AWAY}${path}`],
      ['umami', name, `${AWAY}${path}`]
    ];
    expect(await each('/book')).toEqual(records('Book a call', '/book'));
    // Named by its words as a visitor reads them: the word joiner before the notice's arrow is no word.
    expect(await each('/sale')).toEqual(records('Shop the sale', '/sale'));
    // The menu's links chosen from the keyboard: until the header's script starts, a submenu opens under the pointer
    // over its parent, over the links beside it.
    expect(await each('/menu', 'key')).toEqual(records('Menu', '/menu'));
    expect(await each('/deep', 'submenu')).toEqual(records('Deep dive', '/deep'));
    expect(await each('/shop')).toEqual(records('Shop', '/shop'));
    const before = sent.length;
    await tab.click(at('/plain'));
    await tab.waitForTimeout(300);
    expect(sent.length).toBe(before);
  });

  it('follows the link at once when the services’ scripts are slow or never load, and nothing fails', async () => {
    for (const scripts of ['slow', 'blocked'] as const) {
      await open(site(), { away: 'page', scripts });
      const at = Date.now();
      await Promise.all([tab.waitForURL(`${AWAY}/book`), tab.click('#named')]);
      expect(Date.now() - at, scripts).toBeLessThan(2_000);
      expect(sent, scripts).toEqual([]);
      await context.close();
    }
  });

  it('records nothing on a site that asks until the visitor accepts, and nothing waits to be sent', async () => {
    const state = site(true);
    await open(state);
    const quiet = async () => {
      await tab.click('#named');
      await tab.waitForTimeout(300);
      expect(sent).toEqual([]);
      // No service's queue was started for it, to send once it loads.
      expect(await tab.evaluate<string[]>('[typeof window.plausible, typeof window.dataLayer]')).toEqual(['undefined', 'undefined']);
    };
    await quiet();
    await tab.getByRole('button', { name: 'Reject' }).click();
    await quiet();
    await context.close();
    await open(state);
    await tab.getByRole('button', { name: 'Accept' }).click();
    await ready();
    expect(await clicked('#named')).toEqual(['Book a call']);
    await expect.poll(() => sent.length).toBe(4);
  });

  it('goes by the answer for Analytics on a site with Google Ads, whose tag is on the page for Marketing alone (#5774)', async () => {
    const state = applyOperations(site(true), [
      { type: 'site.update', integrations: { googleAds: { conversionId: 'AW-123456789', label: 'AbC-D_efG123' } } } as EditOperation
    ]).state;
    const save = async (analytics: boolean, marketing: boolean) => {
      await tab.getByRole('checkbox', { name: 'Analytics', exact: true }).setChecked(analytics);
      await tab.getByRole('checkbox', { name: 'Marketing', exact: true }).setChecked(marketing);
      await tab.getByRole('button', { name: 'Save choices' }).click();
    };
    await open(state);
    await save(false, true);
    // Google's tag is there, with gtag(), for Google Ads: a click is still no event.
    await tab.waitForFunction('window.ready === 1');
    expect(await tab.evaluate('typeof window.gtag')).toBe('function');
    await tab.click('#named');
    await tab.waitForTimeout(300);
    expect(sent).toEqual([]);
    // Analytics accepted beside it, every service records the next, Google's for Google Analytics alone.
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await save(true, true);
    await ready();
    expect(await clicked('#named')).toEqual(['Book a call']);
    await expect.poll(() => sent.length).toBe(4);
    expect(sent.filter((s) => s[0] === 'ga')).toEqual([['ga', 'Book_a_call', `${AWAY}/book`, GA_ID]]);
    // Taken back in a page that stays (the visitor cancels its reload), it records nothing more, Google's tag and the
    // other services still there.
    await tab.evaluate(`window.stay = (e) => { e.preventDefault(); e.returnValue = ''; }; addEventListener('beforeunload', window.stay)`);
    const stayed = tab.waitForEvent('dialog').then((dialog) => dialog.dismiss());
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await save(false, true);
    await stayed;
    expect(await tab.evaluate('window.ready')).toBe(4);
    await tab.click('#routed');
    await tab.waitForTimeout(300);
    expect(sent).toHaveLength(4);
    await tab.evaluate(`removeEventListener('beforeunload', window.stay)`);
    await tab.reload();
    await tab.waitForFunction('window.ready === 1');
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await save(true, true);
    await ready();
    // Taken back alone, the page reloads and records nothing again.
    await tab.getByRole('button', { name: 'Privacy settings' }).click();
    await Promise.all([tab.waitForEvent('load'), save(false, true)]);
    await tab.waitForFunction('window.ready === 1');
    await tab.click('#named');
    await tab.waitForTimeout(300);
    expect(sent).toHaveLength(4);
    await context.close();
    // Analytics alone records them all.
    sent = [];
    await open(state);
    await save(true, false);
    await ready();
    expect(await clicked('#named')).toEqual(['Book a call']);
    await expect.poll(() => sent.length).toBe(4);
  });
});

describe.skipIf(!browserInstalled)('counted links in the Posts writer', { timeout: 30_000 }, () => {
  let browser: Browser;
  let tab: Page;
  let script = '';
  const state = {
    pages: { about: { id: 'about', route: '/about/' } },
    collections: { posts: { settings: { id: 'posts', name: 'Posts', route: '/posts/' }, entries: {} } },
    assets: { assets: {} },
    site: { pageOrder: ['about'] }
  };

  beforeAll(async () => {
    const out = (await build({
      configFile: false,
      logLevel: 'silent',
      resolve: {
        alias: Object.fromEntries(
          ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'runtime'].map((d) => [`@${d}`, resolve(`src/${d}`)])
        )
      },
      build: {
        write: false,
        minify: false,
        lib: { entry: resolve('src/renderer/src/lib/post-dom.ts'), formats: ['iife'], name: 'postDom' }
      }
    })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
    script = (Array.isArray(out) ? out[0] : out).output[0].code;
    browser = await chromium.launch({ headless: true });
    tab = await browser.newPage();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
  });

  it('finds every part of a link split by bold or italic, and nothing of a link beside it', async () => {
    await tab.setContent(`<!doctype html><div id="body"><p>
      <a id="p1" href="https://shop.example/" data-siteorigin-event=""><strong>Big</strong></a><a id="p2" href="https://shop.example/" data-siteorigin-event=""><em> deal</em></a><a id="p3" href="https://shop.example/" data-siteorigin-event="">now</a>
      <a id="o1" href="https://shop.example/" data-siteorigin-event="Other"><em>other</em></a>
      <a id="n1" href="https://shop.example/"><strong>No</strong></a><a id="n2" href="https://shop.example/" data-siteorigin-event=""><em>count</em></a>
      <a id="c1" href="https://code.example/"><b>Read</b></a><a id="c2" href="https://code.example/"><code>guide</code></a>
    </p></div><script>${script}</script>`);
    const parts = (id: string) => tab.evaluate<string[]>(`postDom.linkParts(document.getElementById('${id}')).map((a) => a.id)`);
    expect(await parts('p2')).toEqual(['p1', 'p3']);
    expect(await parts('p1')).toEqual(['p1', 'p3']);
    // Counted under another name, it is another link.
    expect(await parts('o1')).toEqual(['o1', 'o1']);
    // Not counted is not counted under its words.
    expect(await parts('n1')).toEqual(['n1', 'n1']);
    // Words chosen across two parts of one link are in that link; across a link and its neighbour, in neither.
    const held = (from: string, to: string) =>
      tab.evaluate<string | null>(`(() => {
        const r = document.createRange();
        r.setStart(document.getElementById('${from}').firstChild.firstChild, 1);
        r.setEnd(document.getElementById('${to}').firstChild.firstChild, 2);
        return postDom.heldLink(document.getElementById('body'), r)?.id ?? null;
      })()`);
    expect(await held('p1', 'p2')).toBe('p1');
    expect(await held('c1', 'c2')).toBe('c1');
    expect(await held('p2', 'o1')).toBe(null);
  });

  it('gives a neighbour the browser joined to a new link its words back, as they were, before the count goes on', async () => {
    const run = (html: string, from: [string, number], to: [string, number]) =>
      tab.evaluate<Array<[string, string | null]>>(`(() => {
        const body = document.getElementById('body');
        body.innerHTML = ${JSON.stringify(html)};
        body.focus();
        const at = ([path, offset]) => [path.split('/').reduce((n, i) => n.childNodes[+i], body.firstChild), offset];
        const r = document.createRange();
        r.setStart(...at(${JSON.stringify(from)}));
        r.setEnd(...at(${JSON.stringify(to)}));
        const sel = document.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        document.execCommand('createLink', false, 'https://shop.example/');
        for (const a of postDom.linkedWords(body, sel.getRangeAt(0), 'https://shop.example/')) a.setAttribute('data-siteorigin-event', 'New');
        return [...body.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('data-siteorigin-event')]);
      })()`);
    await tab.setContent(`<!doctype html><div id="body" contenteditable="true"></div><script>${script}</script>`);
    // Words chosen just after a link going to the same place.
    expect(await run('<p><a href="https://shop.example/">Shop</a> now today</p>', ['1', 0], ['1', 4])).toEqual([
      ['Shop', null],
      [' now', 'New']
    ]);
    // Words chosen from inside that link to past its end.
    expect(await run('<p><a href="https://shop.example/">Shop now</a> today</p>', ['0/0', 5], ['1', 6])).toEqual([
      ['Shop ', null],
      ['now today', 'New']
    ]);
    // A range whose ends sit on the anchor itself, between its children: the words before and after keep theirs.
    expect(
      await tab.evaluate<[Array<[string, string | null]>, string]>(`(() => {
        const body = document.getElementById('body');
        body.innerHTML = '<p><a href="https://shop.example/"><strong>Old</strong><em>Chosen</em><b>Tail</b></a></p>';
        const a = body.querySelector('a');
        const r = document.createRange();
        r.setStart(a, 1);
        r.setEnd(a, 2);
        for (const b of postDom.linkedWords(body, r, 'https://shop.example/')) b.setAttribute('data-siteorigin-event', 'New');
        return [[...body.querySelectorAll('a')].map((x) => [x.textContent, x.getAttribute('data-siteorigin-event')]), r.toString()];
      })()`)
    ).toEqual([
      [
        ['Old', null],
        ['Chosen', 'New'],
        ['Tail', null]
      ],
      'Chosen'
    ]);
    // A line break after the chosen words is not theirs either.
    expect(
      await tab.evaluate<number[]>(`(() => {
        const body = document.getElementById('body');
        body.innerHTML = '<p><a href="https://shop.example/"><em>Chosen</em><br></a></p>';
        const a = body.querySelector('a');
        const r = document.createRange();
        r.setStart(a, 0);
        r.setEnd(a, 1);
        return postDom.linkedWords(body, r, 'https://shop.example/').map((x) => x.querySelectorAll('br').length).concat(body.querySelectorAll('a').length);
      })()`)
    ).toEqual([0, 2]);
  });

  it('shows the mark on each anchor, reads it back, and reads whatever the link dialog leaves on the anchor', async () => {
    const shop = { type: 'url' as const, target: 'https://shop.example/', count: { event: 'Shop' } };
    const guide = { type: 'url' as const, target: 'https://guide.example/', count: {} };
    const body: RichText = [
      {
        type: 'p',
        spans: [
          { text: 'See ' },
          { text: 'the shop', link: shop },
          { text: ', ' },
          { text: 'Read', strong: true, link: guide },
          { text: 'me', em: true, link: guide },
          { text: ' or ' },
          { text: 'about', link: { type: 'page', target: 'about' } }
        ]
      }
    ];
    await tab.setContent(
      `<!doctype html><div id="body" contenteditable="true"></div><script>${script}</script><script>window.state = ${JSON.stringify(state)}; postDom.renderArticle(document.getElementById('body'), ${JSON.stringify(body)}, window.state, null);</script>`
    );
    const read = () => tab.evaluate<RichText>(`postDom.readArticle(document.getElementById('body'), window.state)`);
    expect(
      await tab.evaluate<Array<string | null>>(
        `[...document.querySelectorAll('#body a')].map((a) => a.getAttribute('data-siteorigin-event'))`
      )
    ).toEqual(['Shop', '', '', null]);
    expect(await read()).toEqual(body);
    // The dialog takes the count off one, and names another.
    await tab.evaluate(`(() => {
      const [a, b, c] = document.querySelectorAll('#body a');
      a.removeAttribute('data-siteorigin-event');
      b.setAttribute('data-siteorigin-event', ' Guide ');
      c.setAttribute('data-siteorigin-event', ' Guide ');
    })()`);
    const named = { ...guide, count: { event: 'Guide' } };
    expect(await read()).toEqual([
      {
        type: 'p',
        spans: [
          { text: 'See ' },
          { text: 'the shop', link: { type: 'url', target: 'https://shop.example/' } },
          { text: ', ' },
          { text: 'Read', strong: true, link: named },
          { text: 'me', em: true, link: named },
          { text: ' or ' },
          { text: 'about', link: { type: 'page', target: 'about' } }
        ]
      }
    ]);
  });
});
