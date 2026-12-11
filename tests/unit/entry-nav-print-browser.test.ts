/**
 * An entry's links to the entries beside it, printed in Chromium (#2167). On screen a post ends with "Previous: …" and
 * "Next: …" in a nav of their own; printed, a handout leaves them out (they lead nowhere on paper) and keeps the post.
 * The exported entry page is rendered on the server as the static site ships it, with the theme's stylesheets and the
 * page's scoped styles, and printed to an A4 PDF.
 */
import { existsSync } from 'node:fs';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ElementNode, GraphNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { STYLES_DIR, generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { removeRendered, serverHtml } from './generated-site';
import { scopedStyles } from './fixtures/split-layout-styles';
import { pdfPages, squash } from './pdf-text';
import { routeCss } from './fixtures/route-css';

const CAN_PRINT = existsSync(chromium.executablePath());
const ORIGIN = 'https://entry.test';
const BODY = 'Glazing evenings start in March, with clay supplied.';
/** The collection lists its newest post first, so the newer post comes before the middle one. */
const PREV = 'Previous: Spring open studio';
const NEXT = 'Next: Winter workshop';

/** Three published posts in `theme`; the middle one's page is the one printed. */
function blog(theme: string): ProjectState {
  return applyOperations(createStarterState('business', 'Riverside Studio', false), [
    { type: 'theme.apply', themeId: theme },
    { type: 'site.update', baseUrl: 'https://example.com' },
    { type: 'collection.create', collectionId: 'posts' },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_winter',
      title: 'Winter workshop',
      publishedAt: '2026-01-12',
      draft: false,
      body: ['Bring an apron.']
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_middle',
      title: 'Glazing evenings',
      publishedAt: '2026-02-01',
      draft: false,
      body: [BODY]
    },
    {
      type: 'entry.create',
      collectionId: 'posts',
      entryId: 'en_spring',
      title: 'Spring open studio',
      publishedAt: '2026-03-02',
      draft: false,
      body: ['Twenty new makers.']
    }
  ]).state;
}

const named = (s: ProjectState, name: string) =>
  Object.values(s.collections.posts.settings.template.nodes).find((n) => n.name === name) as GraphNode;

const NOTE = 'More posts on the studio journal page.';
const CARD = 'Read the next post';

/**
 * The author's own layout: the Next link moved out of its nav, to the top of the reading column; a note of their own
 * in the nav beside the Previous link; and a card of their own to the next post at the end of the column.
 */
function moved(theme: string): ProjectState {
  const s = structuredClone(blog(theme));
  const nodes = s.collections.posts.settings.template.nodes;
  const next = named(s, 'Next entry');
  for (const n of Object.values(nodes)) if (n.kind === 'element') n.children = n.children.filter((id) => id !== next.id);
  const column = named(s, 'Reading column') as ElementNode;
  column.children.unshift(next.id);
  nodes.n_note = { id: 'n_note', kind: 'text', tag: 'p', text: NOTE };
  (named(s, 'Previous and next') as ElementNode).children.push('n_note');
  nodes.n_card_text = { id: 'n_card_text', kind: 'text', tag: 'p', text: CARD };
  nodes.n_card = { id: 'n_card', kind: 'element', tag: 'div', link: { $entry: 'nextEntry' }, children: ['n_card_text'] } as ElementNode;
  column.children.push('n_card');
  return s;
}

async function entryPage(s: ProjectState, prefix: string, slug = 'glazing-evenings'): Promise<string> {
  const files = generateProject(publishedState(s));
  const route = `src/routes/blog/${slug}/+page.svelte`;
  if (!files.has(route)) throw new Error(`Expected the page of ${slug}`);
  const { css, ssr } = scopedStyles(files, files, await serverHtml(files, prefix, route));
  const styles = [
    ...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`${STYLES_DIR}/${f}.css`) ?? ''),
    routeCss(files),
    css
  ].join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${styles}</style></head><body><div id="app">${ssr}</div></body></html>`;
}

afterAll(removeRendered);

if (!CAN_PRINT) describe.skip('printing an entry’s previous and next links (needs Chromium)', () => it('prints in a browser', () => {}));

describe.runIf(CAN_PRINT)('printing an entry’s previous and next links in chromium', () => {
  let browser: Browser;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath(), timeout: 30_000 });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  });

  async function open(body: string): Promise<Page> {
    const page = await browser.newPage({ viewport: { width: 1024, height: 800 } });
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body }));
    await page.goto(`${ORIGIN}/blog/glazing-evenings/`);
    return page;
  }

  /** Whether each neighbour link, and the nav naming them, takes up room on the page. */
  const shown = (page: Page) =>
    page.evaluate<Record<string, boolean>>(`(() => {
      const seen = (el) => !!el && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().height > 0;
      const link = (text) => [...document.querySelectorAll('a')].find((a) => a.textContent.trim() === text);
      return { prev: seen(link(${JSON.stringify(PREV)})), next: seen(link(${JSON.stringify(NEXT)})), nav: seen(document.querySelector('nav[aria-label]')) };
    })()`);

  it.each(['foundation', 'foundation-alt'])(
    'leaves the links and their nav out of a printed post, keeping the post (%s)',
    async (theme) => {
      const page = await open(await entryPage(blog(theme), `entry-nav-print-${theme}-`));
      try {
        expect(await shown(page)).toEqual({ prev: true, next: true, nav: true });
        await page.emulateMedia({ media: 'print' });
        expect(await shown(page)).toEqual({ prev: false, next: false, nav: false });
        await page.emulateMedia({ media: null });
        const text = squash(
          pdfPages(await page.pdf({ format: 'A4', margin: { top: '10mm', right: '10mm', bottom: '10mm', left: '10mm' } })).join('\n')
        );
        expect(text).toContain(squash('Glazing evenings'));
        expect(text).toContain(squash(BODY));
        expect(text).not.toContain(squash(PREV));
        expect(text).not.toContain(squash(NEXT));
      } finally {
        await page.close();
      }
    },
    60_000
  );

  it('leaves the links and a card to the next post out of print wherever the author put them, keeping a note of theirs in the nav', async () => {
    const page = await open(await entryPage(moved('foundation'), 'entry-nav-print-moved-'));
    try {
      const own = () =>
        page.evaluate<Record<string, boolean>>(`(() => {
          const seen = (text) => [...document.querySelectorAll('p')].some((p) => p.textContent.trim() === text && p.checkVisibility({ visibilityProperty: true }) && p.getBoundingClientRect().height > 0);
          return { note: seen(${JSON.stringify(NOTE)}), card: seen(${JSON.stringify(CARD)}) };
        })()`);
      expect(await shown(page)).toEqual({ prev: true, next: true, nav: true });
      expect(await own()).toEqual({ note: true, card: true });
      await page.emulateMedia({ media: 'print' });
      expect(await shown(page)).toEqual({ prev: false, next: false, nav: true });
      expect(await own()).toEqual({ note: true, card: false });
      expect(await page.evaluate(`document.body.innerText`)).toContain(BODY);
    } finally {
      await page.close();
    }
  }, 60_000);

  it('prints the card on the oldest post, where no next post makes it a link', async () => {
    const page = await open(await entryPage(moved('foundation'), 'entry-nav-print-last-', 'winter-workshop'));
    try {
      const card = () =>
        page.evaluate<boolean>(
          `[...document.querySelectorAll('p')].some((p) => p.textContent.trim() === ${JSON.stringify(CARD)} && p.checkVisibility({ visibilityProperty: true }) && p.getBoundingClientRect().height > 0)`
        );
      expect(await page.evaluate(`[...document.querySelectorAll('a')].some((a) => a.textContent.includes(${JSON.stringify(CARD)}))`)).toBe(
        false
      );
      expect(await card()).toBe(true);
      await page.emulateMedia({ media: 'print' });
      expect(await card()).toBe(true);
    } finally {
      await page.close();
    }
  }, 60_000);
});
