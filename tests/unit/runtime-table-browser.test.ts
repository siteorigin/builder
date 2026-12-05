/**
 * The site runtime's Table helper (#3444), as an exported site has it: rendered on the server, shown in Chromium,
 * hydrated by the page's script. Header scopes, the region's name and IDs unique across several tables, alignment and
 * right-to-left figures, the keyboard-scrolled region with its pinned row headings, link cells, and print.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateProject, resolveTable, RUNTIME_DIR } from '@generator/index';
import { TABLE_SVELTE } from '@generator/table';
import { createStarterState } from '@catalogue/starters';
import type { ProjectState, ResolvedTableValue, TableValue } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://site.test';
const GEN = '\0gen:';
const APP_PATHS = "export const asset = (p) => '/' + p; export const resolve = (p) => p; export const base = '';";

/** A page of four tables: two with the same caption, one named by its section's heading, one by nothing at all. */
const PAGE_SVELTE = `<script>
	import SoTable from './Table.svelte';
	let { hours, prices } = $props();
</script>

<SoTable table={hours} caption="Opening hours" rowHeaders />
<SoTable table={hours} caption="Opening hours" rowHeaders class="second" />
<SoTable table={prices} label="Prices" class="prices" />
<SoTable table={prices} />
`;

const fresh = () => createStarterState('business', 'Test Studio', false);
const pageNamed = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!;

/** The tables as stored, and as a component receives them, links resolved. */
function tables(state: ProjectState): { hours: ResolvedTableValue; prices: ResolvedTableValue } {
  const about = pageNamed(state, 'About');
  const hours: TableValue = {
    columns: [
      { id: 'col_day', label: 'Day' },
      { id: 'col_open', label: 'Opens', align: 'center' },
      { id: 'col_phone', label: 'Phone', align: 'end' },
      { id: 'col_note', label: 'Note' },
      { id: 'col_more', label: 'More' }
    ],
    rows: [
      {
        id: 'row_mon',
        cells: {
          col_day: [{ text: 'Monday' }],
          col_open: [{ text: '09:00' }],
          col_phone: [{ text: '+961 1 555 0142' }],
          col_note: [{ text: 'Booked ' }, { text: 'out', strong: true }],
          col_more: [{ text: 'About us', link: { type: 'page', target: about.id } }]
        }
      },
      {
        id: 'row_tue',
        cells: {
          col_day: [{ text: 'Tuesday' }],
          col_open: [{ text: '10:00' }],
          col_phone: [{ text: '+961 1 555 0199' }],
          col_note: [{ text: 'Open late', em: true }],
          col_more: [{ text: 'Gone page', link: { type: 'page', target: 'pg_missing' } }]
        }
      }
    ]
  };
  const prices: TableValue = {
    columns: [
      { id: 'col_item', label: 'Item' },
      { id: 'col_2026', label: '2026', align: 'end' }
    ],
    rows: [
      { id: 'row_a', cells: { col_item: [{ text: 'Consultation' }], col_2026: [{ text: '$350' }] } },
      { id: 'row_b', cells: { col_item: [{ text: 'Booking', link: { type: 'url', target: 'https://example.com/book', newTab: true } }], col_2026: [{ text: '$4,800' }] } }
    ]
  };
  return { hours: resolveTable(hours, { state }), prices: resolveTable(prices, { state }) };
}

/** The exported site's runtime files with the test page, bundled to render on the server or to hydrate in the browser. */
async function bundle(files: Map<string, string>, generate: 'server' | 'client'): Promise<string> {
  const page = JSON.stringify(GEN + 'Page.svelte');
  const entry =
    generate === 'server'
      ? `import { render } from 'svelte/server'; import Page from ${page}; export const renderPage = (props) => render(Page, { props });`
      : `import { hydrate } from 'svelte'; import Page from ${page}; window.start = (props) => hydrate(Page, { target: document.getElementById('app'), props, recover: false });`;
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    ...(generate === 'server' ? { ssr: { noExternal: true } } : {}),
    plugins: [
      {
        name: 'runtime-table',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths') return '\0$app/paths';
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (files.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (id === '\0$app/paths') return APP_PATHS;
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = files.get(path)!;
          const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate, runes: true, css: 'injected' }).js.code : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: {
      write: false,
      ...(generate === 'server' ? { ssr: true } : {}),
      minify: false,
      rolldownOptions: { input: '\0entry', output: { format: generate === 'server' ? 'esm' : 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The runtime did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('the runtime Table, as an exported site has it', () => {
  let browser: Browser;
  let script: string;
  let dir: string;
  let exported: Map<string, string>;
  let props: { hours: ResolvedTableValue; prices: ResolvedTableValue };
  let markup: { head: string; body: string };

  beforeAll(async () => {
    const state = fresh();
    exported = new Map(generateProject(state, { instrument: false }));
    props = tables(state);
    const runtime = (name: string) => exported.get(`${RUNTIME_DIR}/${name}`)!;
    const files = new Map<string, string>([
      ['Table.svelte', runtime('Table.svelte')],
      ['Link.svelte', runtime('Link.svelte')],
      ['visitor-text.js', runtime('visitor-text.js')],
      ['Page.svelte', PAGE_SVELTE]
    ]);
    const [client, server] = await Promise.all([bundle(files, 'client'), bundle(files, 'server')]);
    script = client;
    dir = mkdtempSync(join(tmpdir(), 'so-runtime-table-'));
    const file = join(dir, 'server.mjs');
    writeFileSync(file, server);
    const { renderPage } = (await import(pathToFileURL(file).href)) as { renderPage: (p: typeof props) => { head: string; body: string } };
    markup = renderPage(props);
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** The server's HTML in a page that reads in `dir`, with what the browser reports as going wrong. */
  async function serve(opts: { dir?: 'ltr' | 'rtl'; width?: number; javaScriptEnabled?: boolean }, body: (page: Page, problems: string[]) => Promise<void>) {
    const context = await browser.newContext({ javaScriptEnabled: opts.javaScriptEnabled ?? true, viewport: { width: opts.width ?? 1000, height: 800 } });
    context.setDefaultTimeout(10_000);
    try {
      const page = await context.newPage();
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text());
      });
      const html = `<!doctype html><html lang="en" dir="${opts.dir ?? 'ltr'}"><head>${markup.head}</head><body style="margin:0"><div id="app">${markup.body}</div></body></html>`;
      await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: html }));
      await page.goto(`${ORIGIN}/`);
      await body(page, problems);
    } finally {
      await context.close();
    }
  }

  const hydrate = (page: Page) => page.addScriptTag({ content: script }).then(() => page.evaluate(`window.start(${JSON.stringify(props)})`));

  /** Every ID on the page, and what each region's name points at. */
  const ids = (page: Page) =>
    page.evaluate(() => ({
      all: [...document.querySelectorAll('body [id]')].map((e) => e.id).filter((id) => id !== 'app'),
      regions: [...document.querySelectorAll('[role="region"]')].map((r) => [r.getAttribute('aria-labelledby'), r.getAttribute('aria-label')])
    }));

  it('ships in the export unchanged, with no editor markers in it or in what it renders', () => {
    const table = exported.get(`${RUNTIME_DIR}/Table.svelte`);
    expect(table).toBe(TABLE_SVELTE);
    expect(table).not.toMatch(/data-so-|bridge|builderTest|__so/);
    expect(markup.body).not.toMatch(/data-so-|bridge|builderTest/);
    // The editor's preview draws the same table.
    expect(new Map(generateProject(fresh(), { instrument: true })).get(`${RUNTIME_DIR}/Table.svelte`)).toBe(TABLE_SVELTE);
  });

  it('scopes its header cells, names each region, and keeps IDs unique across tables, before and after hydration', async () => {
    await serve({}, async (page, problems) => {
      const before = await ids(page);
      expect(new Set(before.all).size).toBe(before.all.length);
      expect(before.all).toHaveLength(2);
      // Each captioned region is named by its own caption, the others by their label or the site's word for a table.
      expect(before.regions).toEqual([
        [before.all[0], null],
        [before.all[1], null],
        [null, 'Prices'],
        [null, 'Table']
      ]);
      expect(await page.getByRole('region', { name: 'Opening hours' }).count()).toBe(2);
      expect(await page.getByRole('region', { name: 'Prices' }).count()).toBe(1);
      expect(await page.getByRole('region', { name: 'Table' }).count()).toBe(1);
      expect(await page.locator('[role="region"][tabindex="0"]').count()).toBe(4);

      const hours = page.locator('[role="region"]').first();
      expect(await hours.locator('thead th').evaluateAll((cells) => cells.map((c) => c.getAttribute('scope')))).toEqual(['col', 'col', 'col', 'col', 'col']);
      expect(await hours.locator('tbody th').evaluateAll((cells) => cells.map((c) => [c.getAttribute('scope'), c.textContent]))).toEqual([
        ['row', 'Monday'],
        ['row', 'Tuesday']
      ]);
      expect(await page.getByRole('rowheader', { name: 'Monday' }).count()).toBe(2);
      expect(await page.getByRole('columnheader', { name: 'Phone' }).count()).toBe(2);
      // Without row headings, every body cell is a data cell.
      expect(await page.locator('.prices tbody th').count()).toBe(0);
      expect(await page.locator('.prices tbody td').count()).toBe(4);

      await hydrate(page);
      expect(problems).toEqual([]);
      expect(await ids(page)).toEqual(before);
    });
  });

  it('renders on the server and hydrates in place, its links working before and after', async () => {
    await serve({ javaScriptEnabled: false }, async (page) => {
      expect(await page.locator('table').count()).toBe(4);
      expect(await page.locator('caption').allTextContents()).toEqual(['Opening hours', 'Opening hours']);
    });
    await serve({}, async (page, problems) => {
      const first = await page.locator('table').first().evaluate((t) => t.outerHTML);
      const link = page.locator('[role="region"]').first().getByRole('link', { name: 'About us' });
      await link.evaluate((a) => ((a as HTMLElement & { kept?: boolean }).kept = true));
      await hydrate(page);
      expect(problems).toEqual([]);
      // Hydration adopted the server's elements rather than drawing new ones, and drew them as the server did.
      expect(await link.evaluate((a) => (a as HTMLElement & { kept?: boolean }).kept)).toBe(true);
      expect(await page.locator('table').first().evaluate((t) => t.outerHTML)).toBe(first);
    });
  });

  it('draws link cells through the Link helper, and a cell whose link goes nowhere as its words', async () => {
    await serve({}, async (page) => {
      const hours = page.locator('[role="region"]').first();
      const about = hours.getByRole('link', { name: 'About us' });
      expect(await about.getAttribute('href')).toBe('/about/');
      expect(await about.getAttribute('class')).toContain('so-link');
      expect(await about.getAttribute('target')).toBeNull();
      // The page it linked to is gone, so its words show, as plain text in their cell.
      const gone = hours.locator('td', { hasText: 'Gone page' });
      expect(await gone.count()).toBe(1);
      expect(await gone.locator('a').count()).toBe(0);
      expect(await gone.innerHTML()).not.toMatch(/<a|<span/);
      // A link to another site in a new tab carries the new tab's security tokens.
      const booking = page.locator('.prices').getByRole('link', { name: 'Booking' });
      expect(await booking.getAttribute('href')).toBe('https://example.com/book');
      expect(await booking.getAttribute('target')).toBe('_blank');
      expect(await booking.getAttribute('rel')).toBe('noopener noreferrer');
      // Marks stay on their words.
      expect(await hours.locator('td strong').first().textContent()).toBe('out');
      expect(await hours.locator('td em').first().textContent()).toBe('Open late');
    });
  });

  it.each(['ltr', 'rtl'] as const)('aligns columns to their logical side, figures keeping their own order (%s)', async (dir) => {
    await serve({ dir }, async (page) => {
      const hours = page.locator('[role="region"]').first();
      const style = (selector: string) =>
        hours.locator(selector).first().evaluate((el) => {
          const s = getComputedStyle(el);
          const box = el.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(el);
          const words = range.getBoundingClientRect();
          return { align: s.textAlign, numeric: s.fontVariantNumeric, start: words.left - box.left, end: box.right - words.right };
        });
      const phone = await style('tbody td:nth-child(3)');
      const open = await style('tbody td:nth-child(2)');
      const note = await style('tbody td:nth-child(4)');
      expect([phone.align, phone.numeric, open.align, note.align]).toEqual(['end', 'tabular-nums', 'center', 'start']);
      // The end is the right in a left-to-right page and the left in a right-to-left one; the start the other way.
      const [endGap, otherGap] = dir === 'ltr' ? [phone.end, phone.start] : [phone.start, phone.end];
      expect(endGap).toBeLessThan(otherGap);
      expect(Math.abs(open.start - open.end)).toBeLessThan(2);
      // Figures alone are isolated, so a phone number reads +961 1 555 0142 in either direction; words and links are not.
      expect(await hours.locator('tbody td:nth-child(3) > bdi').allTextContents()).toEqual(['+961 1 555 0142', '+961 1 555 0199']);
      expect(await hours.locator('tbody td:nth-child(2) > bdi').count()).toBe(2);
      expect(await hours.locator('tbody td:nth-child(4) bdi, tbody td:nth-child(5) bdi, tbody th bdi').count()).toBe(0);
      // A column named by a figure is isolated too.
      expect(await page.locator('.prices thead th:nth-child(2) > bdi').textContent()).toBe('2026');
      // The phone number's leading + sits at its visual left in both directions.
      const plusFirst = await hours
        .locator('tbody td:nth-child(3) > bdi')
        .first()
        .evaluate((bdi) => {
          const text = document.createTreeWalker(bdi, NodeFilter.SHOW_TEXT).nextNode()!;
          const at = (i: number) => {
            const r = document.createRange();
            r.setStart(text, i);
            r.setEnd(text, i + 1);
            return r.getBoundingClientRect().left;
          };
          return at(0) < at(text.textContent!.length - 1);
        });
      expect(plusFirst).toBe(true);
    });
  });

  it('scrolls from the keyboard inside its region, the row headings staying pinned at its start', async () => {
    for (const dir of ['ltr', 'rtl'] as const) {
      await serve({ dir, width: 360 }, async (page) => {
        const region = page.locator('[role="region"]').first();
        const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(pageWidth).toBeLessThanOrEqual(360);
        expect(await region.evaluate((r) => r.scrollWidth > r.clientWidth)).toBe(true);
        await page.keyboard.press('Tab');
        expect(await region.evaluate((r) => r === document.activeElement)).toBe(true);
        const heading = region.getByRole('rowheader', { name: 'Monday' });
        const startBefore = (await heading.boundingBox())!;
        for (let i = 0; i < 12; i++) await page.keyboard.press(dir === 'ltr' ? 'ArrowRight' : 'ArrowLeft');
        await expect.poll(() => region.evaluate((r) => Math.abs(r.scrollLeft))).toBeGreaterThan(50);
        expect(await heading.evaluate((h) => getComputedStyle(h).position)).toBe('sticky');
        const startAfter = (await heading.boundingBox())!;
        expect(Math.abs(startAfter.x - startBefore.x)).toBeLessThan(1);
        // The last column scrolled into view sits clear of the pinned headings.
        const last = (await region.locator('tbody td:last-child').first().boundingBox())!;
        if (dir === 'ltr') expect(last.x).toBeGreaterThanOrEqual(startAfter.x + startAfter.width - 1);
        else expect(last.x + last.width).toBeLessThanOrEqual(startAfter.x + 1);
      });
    }
  });

  it('prints every column on the sheet, each row whole, with the column names repeated', async () => {
    await serve({ width: 360 }, async (page) => {
      await page.emulateMedia({ media: 'print' });
      const region = page.locator('[role="region"]').first();
      const printed = await region.evaluate((r) => {
        const table = r.querySelector('table')!;
        const first = r.querySelector('tbody th')!;
        const cell = r.querySelector('tbody td')!;
        return {
          overflow: getComputedStyle(r).overflowX,
          fits: table.getBoundingClientRect().width <= r.getBoundingClientRect().width + 1,
          head: getComputedStyle(r.querySelector('thead')!).display,
          row: getComputedStyle(r.querySelector('tbody tr')!).breakInside,
          pinned: getComputedStyle(first).position,
          minWidth: getComputedStyle(cell).minWidth
        };
      });
      expect(printed).toEqual({ overflow: 'visible', fits: true, head: 'table-header-group', row: 'avoid', pinned: 'static', minWidth: '0px' });
      // On screen, the same table scrolls.
      await page.emulateMedia({ media: 'screen' });
      expect(await region.evaluate((r) => getComputedStyle(r).overflowX)).toBe('auto');
    });
  });
});
