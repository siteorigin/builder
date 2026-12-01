/**
 * Foundation's card, contact and profile links at phone width (#2017, #2694), in a real browser as the exported site
 * prerenders them: every link in an unmodified Page list, News list, Featured post, Post grid, Post list, Contact details
 * and linked Team measures
 * at least 44×44px on its own box below 768px, as the preview's tap-target check (bridge.client.js `readability`)
 * measures it, so a clean page build reports no small tap targets. On a touch screen a card whose only destination is
 * its title's page takes a tap anywhere on it; under a mouse its picture and text stay their own, and so they do in the
 * editor's canvas on a touch screen, where the real preview bridge is editing the page.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { chromium, type Browser, type BrowserContextOptions, type Frame, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssetRecord, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { catalogueComponent } from '@catalogue/index';
import { applyOperations } from '@engine/apply';
import { generateProject } from '@generator/index';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://taps.test';
const EDITOR = 'http://editor.test';
const bridge = readFileSync(resolve('src/runtime/bridge.client.js'), 'utf8');
/** The preview's minimum, and the half pixel it forgives (bridge.client.js TAP_TARGET_PX). */
const TAP = 44 - 0.5;

const PHOTO: AssetRecord = {
  id: 'a_kiln',
  name: 'Kiln',
  file: 'static/assets/kiln-1a2b3c4d.jpg',
  mime: 'image/jpeg',
  bytes: 10,
  width: 1200,
  height: 800,
  hash: 'h',
  kind: 'image',
  createdAt: '2026-01-01',
  description: 'The studio kiln'
} as AssetRecord;

/** Each section's root class, the class of its card (or row), and of the card's title link. */
const SECTIONS = {
  'content.pages': { root: 'page-list', card: 'page-list__card', title: 'page-list__title' },
  'content.news': { root: 'news', card: 'news__card', title: 'news__title' },
  'blog.featured': { root: 'featured-post', card: 'featured-post__card', title: 'featured-post__title' },
  'blog.grid': { root: 'post-grid', card: 'post-grid__card', title: 'post-grid__title' },
  'blog.list': { root: 'post-list', card: 'post-list__row', title: 'post-list__title' },
  'contact.details': { root: 'contact', card: 'contact__method', title: 'contact__value' },
  'team.grid': { root: 'team', card: 'team__member', title: 'team__link' }
} as const;
/** The cards whose only destination is their title's page, which take a tap anywhere on them on a touch screen. */
const WHOLE_CARDS = ['content.pages', 'content.news', 'blog.featured', 'blog.grid'] as const;

/**
 * Home with only the seven sections as an author places them, over a few short-titled posts and pages to list: the
 * pages in two categories, so the Page list shows its filter pills, and a contact method whose label and value are a
 * word each, so its text is narrower than a fingertip. Every Team member has a profile link, one under a name as short.
 */
function project(): ProjectState {
  const start = createStarterState('business', 'Riverside Studio', false);
  start.assets.assets[PHOTO.id] = PHOTO;
  const owner = { kind: 'page' as const, id: start.site.homePageId };
  const post = (entryId: string, title: string, publishedAt: string, extra: Record<string, unknown> = {}): EditOperation =>
    ({ type: 'entry.create', collectionId: 'posts', entryId, title, publishedAt, draft: false, body: [`${title}.`], ...extra }) as EditOperation;
  let s = applyOperations(start, [
    { type: 'collection.create', collectionId: 'posts' } as EditOperation,
    post('en_kiln', 'New kiln', '2026-04-01', { excerpt: 'A bigger kiln for bigger pots.', featuredImage: PHOTO.id }),
    post('en_glaze', 'Glaze night', '2026-03-10', { excerpt: 'Mix your own.' }),
    post('en_open', 'Open studio', '2026-02-20')
  ]).state;
  s = applyOperations(s, s.pages[s.site.homePageId].rootIds.map((nodeId): EditOperation => ({ type: 'node.remove', owner, nodeId }))).state;
  const others = Object.keys(s.pages).filter((id) => id !== s.site.homePageId);
  const pages = others.slice(0, 2).map((id, i) => ({ id: `item-${i + 1}`, pageLink: { type: 'page', target: id }, title: s.pages[id].title, description: 'A short description.', image: { assetId: i === 0 ? PHOTO.id : null, alt: '' }, group: i === 0 ? 'Studio' : 'Kitchens' }));
  s = applyOperations(s, [
    { type: 'page.create', pageId: 'pg_spring', title: 'Spring fair', starter: 'article', articleDate: '2026-03-02', excerpt: 'Twenty new stallholders join in March.' },
    { type: 'page.create', pageId: 'pg_winter', title: 'Winter hours', starter: 'article', articleDate: '2025-11-14', excerpt: 'Shorter days from December.' }
  ] as EditOperation[]).state;
  const contact = catalogueComponent('foundation', 'contact.details')!.properties.items.default as Array<Record<string, unknown>>;
  const people = (catalogueComponent('foundation', 'team.grid')!.properties.people.default as Array<Record<string, unknown>>).map((person, i) => ({ ...person, ...(i === 0 ? { name: 'Jo' } : {}), link: { type: 'url', target: `https://a.test/${i}` } }));
  const props: Record<string, Record<string, unknown>> = {
    'team.grid': { people },
    'content.pages': { items: pages },
    'contact.details': { items: [...contact, { id: 'item-short', icon: 'mail', label: 'X', value: 'GP', link: { type: 'url', target: 'https://a.test/' } }] }
  };
  return applyOperations(
    s,
    Object.keys(SECTIONS).map((componentId, index): EditOperation => ({ type: 'node.insert', owner, componentId, index, ...(props[componentId] ? { props: props[componentId] } : {}) }) as EditOperation)
  ).state;
}

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The exported Home page rendered on the server, as the static site ships it. */
async function serverHtml(files: Map<string, string>): Promise<string> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'foundation-tap-targets-browser-'));
  roots.push(dir);
  const stubs: Record<string, string> = {
    '$app/paths': 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";\n',
    '$app/navigation': 'export const beforeNavigate = () => {}; export const afterNavigate = () => {}; export const goto = () => {};\n',
    '$app/state': 'export const page = { route: { id: "/" }, url: new URL("http://taps.test/"), params: {}, data: {} };\n'
  };
  const stubPaths = Object.fromEntries(Object.entries(stubs).map(([id, code]) => {
    const file = join(dir, `${id.replace(/\W/g, '-')}.js`);
    writeFileSync(file, code);
    return [id, file];
  }));
  for (const [path, source] of files) {
    if (!path.startsWith('src/') || !/\.(svelte|js)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    let code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
    code = code.replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1');
    for (const [id, file] of Object.entries(stubPaths)) code = code.replaceAll(`'${id}'`, JSON.stringify(file)).replaceAll(`"${id}"`, JSON.stringify(file));
    writeFileSync(out, code);
  }
  const Page = (await import(/* @vite-ignore */ join(dir, 'src/routes/+page.svelte.js'))).default as Component<Record<string, unknown>>;
  return render(Page, { props: {} }).body;
}

interface Measured {
  section: string;
  links: Array<{ text: string; width: number; height: number }>;
}

describe.skipIf(!browserInstalled)('Foundation’s card and contact links at phone width', () => {
  let browser: Browser;
  let html: string;
  beforeAll(async () => {
    const files = generateProject(project());
    const ssr = await serverHtml(files);
    const scoped = [...files].filter(([path]) => path.startsWith('src/') && path.endsWith('.svelte')).map(([path, source]) => compile(source, { filename: path, generate: 'client', runes: true }).css?.code ?? '');
    const css = [...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`src/lib/siteorigin/styles/${f}.css`) ?? ''), ...scoped].join('\n');
    // Pictures never load here: each keeps the box its width and height give it.
    html = `<!doctype html><html lang="en" class="so-js"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body><div id="app">${ssr}</div></body></html>`;
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });

  async function open(width: number, options: BrowserContextOptions = {}) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, ...options });
    const page = await context.newPage();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin === EDITOR) return route.fulfill({ contentType: 'text/html', body: `<!doctype html><body style="margin:0"><iframe name="so-test" src="${ORIGIN}/edit" style="border:0;display:block;width:100vw;height:100vh"></iframe></body>` });
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (url.pathname === '/edit') return route.fulfill({ contentType: 'text/html', body: html.replace('</body>', '<script type="module" src="/bridge.js"></script></body>') });
      if (url.pathname === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${ORIGIN}/`);
    return { page, close: () => context.close() };
  }

  it.each([320, 390, 767])('gives every link and button in the seven sections a 44×44px box at %ipx', async (width) => {
    const { page, close } = await open(width);
    try {
      const measured = (await page.evaluate(`Object.entries(${JSON.stringify(SECTIONS)}).map(([section, c]) => ({
        section,
        links: [...(document.querySelector('#app .' + c.root)?.querySelectorAll('a[href], button') ?? [])].map((a) => {
          const r = a.getBoundingClientRect();
          return { text: a.textContent.trim(), width: r.width, height: r.height };
        })
      }))`)) as Measured[];
      // Every section rendered its cards, each with its links.
      for (const m of measured) expect(m.links.length, `${m.section} renders links`).toBeGreaterThan(0);
      // The Page list's three pills (All and its two categories), and the short contact method.
      expect(measured.find((m) => m.section === 'content.pages')!.links.map((l) => l.text)).toEqual(expect.arrayContaining(['All', 'Studio', 'Kitchens']));
      expect(measured.find((m) => m.section === 'contact.details')!.links.map((l) => l.text)).toContain('GP');
      // Every member's name is a link, the two-letter one among them.
      expect(measured.find((m) => m.section === 'team.grid')!.links).toHaveLength(3);
      expect(measured.find((m) => m.section === 'team.grid')!.links.map((l) => l.text)).toContain('Jo');
      const small = measured.flatMap((m) => m.links.filter((l) => l.width < TAP || l.height < TAP).map((l) => `${m.section} “${l.text}” ${Math.round(l.width)}×${Math.round(l.height)}`));
      expect(small).toEqual([]);
    } finally {
      await close();
    }
  });

  it.each([768, 1280])('leaves a linked Team name as a line of its heading at %ipx', async (width) => {
    const { page, close } = await open(width);
    try {
      const names = (await page.evaluate(`[...document.querySelectorAll('#app a.team__link')].map((a) => {
        const s = getComputedStyle(a);
        return { display: s.display, minWidth: s.minWidth, minHeight: s.minHeight };
      })`)) as Array<Record<string, string>>;
      expect(names).toHaveLength(3);
      for (const name of names) expect(name).toEqual({ display: 'inline', minWidth: '0px', minHeight: '0px' });
    } finally {
      await close();
    }
  });

  it('takes a tap anywhere on a card whose only destination is its page on a touch screen, and leaves its parts their own under a mouse', async () => {
    /**
     * For each whole-card section, where a tap on the part beside its first card's title (its date or text) lands: on
     * the title's link (`link`), on that part itself (`part`), or elsewhere.
     */
    const probe = (page: Page | Frame) =>
      page.evaluate(`Object.fromEntries(${JSON.stringify(WHOLE_CARDS)}.map((id) => {
        const c = ${JSON.stringify(SECTIONS)}[id];
        const card = document.querySelector('#app .' + c.card);
        const title = card.querySelector('.' + c.title);
        const part = title.nextElementSibling ?? title.previousElementSibling;
        const r = part.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + Math.min(r.width / 2, 24), r.top + r.height / 2);
        return [id, hit?.closest('a')?.classList.contains(c.title) ? 'link' : hit && part.contains(hit) ? 'part' : 'elsewhere'];
      }))`) as Promise<Record<string, string>>;
    // A window tall enough to show the whole page: a point off screen hits nothing.
    const tall = { width: 390, height: 6000 };
    const touch = await open(390, { viewport: tall, hasTouch: true, isMobile: true });
    try {
      expect(await probe(touch.page)).toEqual(Object.fromEntries(WHOLE_CARDS.map((id) => [id, 'link'])));
    } finally {
      await touch.close();
    }
    // The editor's canvas on a touch-screen computer: the bridge's Edit styles keep the stretched link to its own box.
    const editing = await open(390, { viewport: tall, hasTouch: true, isMobile: true });
    try {
      await editing.page.goto(`${EDITOR}/`);
      const frame = editing.page.frames().find((f) => f.name() === 'so-test')!;
      await frame.waitForSelector('html[data-so-editing]', { state: 'attached' });
      expect(await probe(frame)).toEqual(Object.fromEntries(WHOLE_CARDS.map((id) => [id, 'part'])));
    } finally {
      await editing.close();
    }
    const mouse = await open(390, { viewport: tall });
    try {
      expect(await probe(mouse.page)).toEqual(Object.fromEntries(WHOLE_CARDS.map((id) => [id, 'part'])));
    } finally {
      await mouse.close();
    }
  });
});
