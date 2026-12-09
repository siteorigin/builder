/**
 * The site runtime's Table helper (#3444), as an exported site has it: rendered on the server, shown in Chromium,
 * hydrated by the page's script. Header scopes, the region's name and IDs unique across several tables, alignment and
 * right-to-left figures, the keyboard-scrolled region with its pinned row headings, the shade at each edge a wide table
 * continues past, link cells, and print; and a code component of the site drawing its table property with it, as the
 * exported route places it.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile } from 'svelte/compiler';
import { chromium, type Browser, type Page } from 'playwright';
import sharp from 'sharp';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generateProject, resolveTable, RUNTIME_DIR } from '@generator/index';
import { TABLE_SVELTE } from '@generator/table';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import type { ProjectState, ResolvedTableValue, TableValue } from '@shared/types';

// What the callbacks below use in the page, and the elements they are given: the Node project type-checks this file
// without the DOM's types.
/* eslint-disable @typescript-eslint/no-explicit-any */
declare const document: any;
declare const getComputedStyle: (el: unknown, pseudo?: string) => any;
declare const NodeFilter: { SHOW_TEXT: number };

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://site.test';
const GEN = '\0gen:';
const APP_PATHS = "export const asset = (p) => '/' + p; export const resolve = (p) => p; export const base = '';";

/**
 * A page of four tables: two with the same caption, one named by its section's heading (whose caller tries to take its
 * role and tab stop), one by nothing at all; and a button that adds a row to the third once the page's script runs.
 */
const PAGE_SVELTE = `<script>
	import SoTable from '../runtime/Table.svelte';
	let { hours, prices } = $props();
	let more = $state(false);
	const mark = (region) => region.setAttribute('data-attached', region.getAttribute('role'));
	const shown = $derived(more ? { ...prices, rows: [...prices.rows, { id: 'row_c', cells: { col_item: [{ text: 'Follow-up' }], col_2026: [{ text: '$90' }] } }] } : prices);
</script>

<SoTable table={hours} caption="Opening hours" rowHeaders />
<SoTable table={hours} caption="Opening hours" rowHeaders class="second" />
<SoTable table={shown} label="Prices" class="prices" tabIndex={-1} ROLE="presentation" Aria-Label="Elsewhere" data-kind="prices" {@attach mark} />
<SoTable table={prices} />
<button type="button" onclick={() => (more = true)}>More</button>
`;

/**
 * Tables given part classes, as a component passes the classes the styles a site sets on its parts arrive in: one
 * tightened through the padding variables, one with pinned row headings tightened the same way, one left as it is.
 */
const PARTS_SVELTE = `<script>
	import SoTable from '../runtime/Table.svelte';
	let { hours } = $props();
	const parts = { tableClass: 't-table', columnHeadClass: 't-col', rowHeadClass: 't-row', cellClass: 't-cell' };
</script>

<div style="--so-table-cell-padding-block: 4px; --so-table-cell-padding-inline: 6px">
	<SoTable table={hours} caption="Compact" class="compact" {...parts} />
	<SoTable table={hours} caption="Pinned" class="pinned" rowHeaders {...parts} />
	<SoTable table={hours} caption="Pinned, unstyled" class="pinned-plain" rowHeaders />
</div>
<SoTable table={hours} caption="Standard" class="standard" {...parts} />
`;

/** A table of studios grouped by region (#5043): as it is, and with pinned row headings and a class for its group headings. */
const GROUPS_SVELTE = `<script>
	import SoTable from '../runtime/Table.svelte';
	let { regions } = $props();
</script>

<SoTable table={regions} caption="Studios" class="grouped" />
<SoTable table={regions} caption="Studios, pinned" class="grouped-pinned" rowHeaders groupHeadClass="t-group" />
`;

/** A code component of the site drawing its table property with the runtime Table, as an author or the AI writes it. */
const HOURS_SOURCE = `<script>
	import SoTable from '../runtime/Table.svelte';
	let { hours, heading = 'Opening hours' } = $props();
</script>

<section class="hours">
	<h2>{heading}</h2>
	<SoTable table={hours} label={heading} rowHeaders />
</section>
`;

const fresh = () => createStarterState('business', 'Test Studio', false);
const pageNamed = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!;

type Case = 'page' | 'placed' | 'parts' | 'groups';

/** Home with the Hours code component placed, its table linking to About. */
function placedHours(): { state: ProjectState; sourcePath: string } {
  const s = fresh();
  const about = pageNamed(s, 'About');
  const hours: TableValue = {
    columns: [
      { id: 'col_day', label: 'Day' },
      { id: 'col_more', label: 'More' }
    ],
    rows: [
      {
        id: 'row_mon',
        cells: { col_day: [{ text: 'Monday' }], col_more: [{ text: 'About us', link: { type: 'page', target: about.id } }] }
      }
    ]
  };
  const made = applyOperations(s, [
    {
      type: 'component.createCode',
      name: 'Hours',
      source: HOURS_SOURCE,
      properties: { hours: { type: 'table', label: 'Hours', default: hours } }
    } as EditOperation
  ]);
  const { definitionId, sourcePath } = made.results[0] as { definitionId: string; sourcePath: string };
  const placed = applyOperations(made.state, [
    { type: 'node.insert', owner: { kind: 'page', id: s.site.homePageId }, parentId: null, index: 0, definitionId } as EditOperation
  ]);
  return { state: placed.state, sourcePath };
}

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
      {
        id: 'row_b',
        cells: {
          col_item: [{ text: 'Booking', link: { type: 'url', target: 'https://example.com/book', newTab: true } }],
          col_2026: [{ text: '$4,800' }]
        }
      }
    ]
  };
  return { hours: resolveTable(hours, { state }), prices: resolveTable(prices, { state }) };
}

/**
 * Studios by region: one before any heading, two regions with their studios, and a heading with none between them,
 * as a component receives it. Wide enough to scroll at a phone's width.
 */
function regions(state: ProjectState): ResolvedTableValue {
  const row = (id: string, studio: string, hours: string): TableValue['rows'][number] => ({
    id,
    cells: {
      col_studio: [{ text: studio }],
      col_hours: [{ text: hours }],
      col_phone: [{ text: '+961 1 555 0142' }],
      col_note: [{ text: 'Parking at the back' }]
    }
  });
  const heading = (id: string, words: string, column = 'col_studio'): TableValue['rows'][number] => ({
    id,
    cells: { col_studio: [], col_hours: [], col_phone: [], col_note: [], [column]: [{ text: words }] },
    groupColumnId: column
  });
  const table: TableValue = {
    columns: [
      { id: 'col_studio', label: 'Studio' },
      { id: 'col_hours', label: 'Hours' },
      { id: 'col_phone', label: 'Phone', align: 'end' },
      { id: 'col_note', label: 'Note' }
    ],
    rows: [
      row('row_online', 'Online', 'Any time'),
      heading('row_north', 'North'),
      row('row_harbour', 'Harbour', '9 to 5'),
      row('row_pier', 'Pier', '10 to 4'),
      // Its words under another column than the first: still one heading across the table.
      heading('row_east', 'East, opening soon beside the harbour with late hours on Fridays and Saturdays', 'col_hours'),
      heading('row_south', 'South'),
      row('row_old', 'Old town', '10 to 6'),
      // Damaged: words in a second cell. It shows as an ordinary row, hiding neither.
      { ...heading('row_west', 'West'), cells: { ...row('x', 'West', 'By appointment').cells } }
    ]
  };
  return resolveTable(table, { state });
}

/** The exported site's runtime files with the test page, bundled to render on the server or to hydrate in the browser. */
async function bundle(files: Map<string, string>, placed: string, generate: 'server' | 'client'): Promise<string> {
  const pages = `import Page from ${JSON.stringify(GEN + 'test/Page.svelte')}; import Parts from ${JSON.stringify(GEN + 'test/Parts.svelte')}; import Groups from ${JSON.stringify(GEN + 'test/Groups.svelte')}; import Placed from ${JSON.stringify(GEN + placed)}; const pages = { page: Page, parts: Parts, groups: Groups, placed: Placed };`;
  const entry =
    generate === 'server'
      ? `import { render } from 'svelte/server'; ${pages} export const renderCase = (name, props) => render(pages[name], { props });`
      : `import { hydrate } from 'svelte'; ${pages} window.start = (name, props) => hydrate(pages[name], { target: document.getElementById('app'), props, recover: false });`;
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
          const code = path.endsWith('.svelte')
            ? compile(source, { filename: path, generate, runes: true, css: 'injected' }).js.code
            : source;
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
  let placedPath: string;
  const props = {} as Record<Case, Record<string, unknown>>;
  const markup = {} as Record<Case, { head: string; body: string }>;

  beforeAll(async () => {
    const { state, sourcePath } = placedHours();
    exported = new Map(generateProject(state, { instrument: false }));
    props.page = tables(state);
    // The props Home's route gives the placed component, as the export wrote them.
    const route = exported.get('src/routes/+page.svelte')!;
    props.placed = { hours: JSON.parse(/^\s*hours=\{(\{.*\})\}$/m.exec(route)![1]) };
    const lib = `${RUNTIME_DIR}/`.replace(/runtime\/$/, '');
    placedPath = sourcePath.slice(lib.length);
    const files = new Map<string, string>(
      [...exported]
        .filter(([path]) => path.startsWith(lib) && /\.(svelte|js)$/.test(path))
        .map(([path, text]) => [path.slice(lib.length), text])
    );
    files.set('test/Page.svelte', PAGE_SVELTE);
    files.set('test/Parts.svelte', PARTS_SVELTE);
    files.set('test/Groups.svelte', GROUPS_SVELTE);
    props.parts = { hours: props.page.hours };
    props.groups = { regions: regions(state) };
    const [client, server] = await Promise.all([bundle(files, placedPath, 'client'), bundle(files, placedPath, 'server')]);
    script = client;
    dir = mkdtempSync(join(tmpdir(), 'so-runtime-table-'));
    const file = join(dir, 'server.mjs');
    writeFileSync(file, server);
    const { renderCase } = (await import(pathToFileURL(file).href)) as {
      renderCase: (name: Case, p: Record<string, unknown>) => { head: string; body: string };
    };
    for (const name of ['page', 'placed', 'parts', 'groups'] as const) markup[name] = renderCase(name, props[name]);
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 90_000);

  afterAll(async () => {
    await browser?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  /** The server's HTML in a page that reads in `dir`, with what the browser reports as going wrong. */
  async function serve(
    opts: { name?: Case; dir?: 'ltr' | 'rtl'; width?: number; javaScriptEnabled?: boolean },
    body: (page: Page, problems: string[]) => Promise<void>
  ) {
    const { head, body: html_ } = markup[opts.name ?? 'page'];
    const context = await browser.newContext({
      javaScriptEnabled: opts.javaScriptEnabled ?? true,
      viewport: { width: opts.width ?? 1000, height: 800 }
    });
    context.setDefaultTimeout(10_000);
    try {
      const page = await context.newPage();
      const problems: string[] = [];
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error' || m.type() === 'warning') problems.push(m.text());
      });
      const html = `<!doctype html><html lang="en" dir="${opts.dir ?? 'ltr'}"><head>${head}</head><body style="margin:0"><div id="app">${html_}</div></body></html>`;
      await page.route('**/*', (route) => route.fulfill({ contentType: 'text/html', body: html }));
      await page.goto(`${ORIGIN}/`);
      await body(page, problems);
    } finally {
      await context.close();
    }
  }

  const hydrate = (page: Page, name: Case = 'page') =>
    page
      .addScriptTag({ content: script })
      .then(() => page.evaluate(`window.start(${JSON.stringify(name)}, ${JSON.stringify(props[name])})`));

  /** Every ID on the page, and what each region's name points at. */
  const ids = (page: Page) =>
    page.evaluate(() => ({
      all: [...document.querySelectorAll('body [id]')].map((e) => e.id).filter((id) => id !== 'app'),
      regions: [...document.querySelectorAll('[role="region"]')].map((r) => [
        r.getAttribute('aria-labelledby'),
        r.getAttribute('aria-label')
      ])
    }));

  /**
   * The table's words, rules and links made see-through, so that only a cue at an edge changes what the region shows.
   * Their colour stays, since a cue is drawn in it.
   */
  const SEE_THROUGH =
    '.so-table__scroll * { -webkit-text-fill-color: transparent !important; text-decoration-color: transparent !important; border-color: transparent !important; }';

  /**
   * How far the strip just inside each edge of a region, as the visitor sees it, is from the ground in its middle (in
   * 0-255 of luminance, below zero darker): at the start, the strip beside the pinned row headings when it has them,
   * and `heads` the strip just inside those headings' own edge. Read from a screenshot above the region's scrollbar,
   * with SEE_THROUGH on the page.
   */
  async function edgeShade(page: Page, selector: string): Promise<{ start: number; end: number; heads: number | null }> {
    const region = page.locator(selector);
    const at = await region.evaluate((r: any) => {
      const box = r.getBoundingClientRect();
      const rtl = getComputedStyle(r).direction === 'rtl';
      const head = r.classList.contains('so-table__scroll--pinned') ? r.querySelector('tbody th').getBoundingClientRect() : null;
      const start = head ? (rtl ? head.left : head.right) - box.left : rtl ? r.clientWidth : 0;
      return { rtl, pinned: !!head, start: Math.round(start), width: r.clientWidth, height: r.clientHeight };
    });
    const { data, info } = await sharp(await region.screenshot())
      .raw()
      .toBuffer({ resolveWithObject: true });
    const luminance = (from: number, to: number) => {
      let sum = 0;
      let n = 0;
      for (let y = 0; y < Math.min(at.height, info.height); y++)
        for (let x = Math.max(0, from); x < Math.min(to, at.width); x++) {
          const i = (y * info.width + x) * info.channels;
          sum += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
          n++;
        }
      return sum / n;
    };
    const strip = 6;
    const middle = Math.round(at.width / 2);
    const ground = luminance(middle - strip / 2, middle + strip / 2);
    const start = at.rtl ? luminance(at.start - strip, at.start) : luminance(at.start, at.start + strip);
    const end = at.rtl ? luminance(0, strip) : luminance(at.width - strip, at.width);
    const heads = at.rtl ? luminance(at.start + 4, at.start + 4 + strip) : luminance(at.start - 4 - strip, at.start - 4);
    return { start: Math.round(start - ground), end: Math.round(end - ground), heads: at.pinned ? Math.round(heads - ground) : null };
  }

  /**
   * Whether each edge shows a cue: clearly shaded yet faint enough to read through, clearly not, or what it is when it is
   * neither. Pinned row headings are never shaded themselves.
   */
  const cues = async (page: Page, selector: string) => {
    const shade = await edgeShade(page, selector);
    const seen = (n: number) => (Math.abs(n) >= 90 ? `opaque ${n}` : Math.abs(n) >= 12 ? true : Math.abs(n) <= 2 ? false : n);
    const start = shade.heads !== null && Math.abs(shade.heads) > 2 ? `over the headings ${shade.heads}` : seen(shade.start);
    return { start, end: seen(shade.end) };
  };

  /**
   * Scrolls a region to a share of the way from its start to its end, whichever way the page reads, and `by` pixels on
   * from there (back towards the start when negative).
   */
  const scrollTo = (page: Page, selector: string, share: number, by = 0) =>
    page.locator(selector).evaluate(
      (r: any, [share, by]: number[]) => {
        const furthest = r.scrollWidth - r.clientWidth;
        r.scrollLeft = (getComputedStyle(r).direction === 'rtl' ? -1 : 1) * (Math.round(furthest * share) + by);
      },
      [share, by]
    );

  it('ships in the export unchanged, with no editor markers in it, in the route that places it or in what it renders', () => {
    const table = exported.get(`${RUNTIME_DIR}/Table.svelte`);
    expect(table).toBe(TABLE_SVELTE);
    const route = exported.get('src/routes/+page.svelte')!;
    for (const text of [
      table,
      route,
      exported.get(`${RUNTIME_DIR.replace(/runtime$/, '')}${placedPath}`),
      markup.page.body,
      markup.placed.body
    ])
      expect(text).not.toMatch(/data-so-|bridge|builderTest|__so/);
    // The route hands the component its table resolved: a link to where it goes, never the stored { type, target }.
    expect(props.placed).toEqual({
      hours: {
        columns: [
          { id: 'col_day', label: 'Day' },
          { id: 'col_more', label: 'More' }
        ],
        rows: [{ id: 'row_mon', cells: { col_day: [{ text: 'Monday' }], col_more: [{ text: 'About us', link: { href: '/about/' } }] } }]
      }
    });
    // The editor's preview draws the same table.
    expect(new Map(generateProject(fresh(), { instrument: true })).get(`${RUNTIME_DIR}/Table.svelte`)).toBe(TABLE_SVELTE);
  });

  it('draws a placed code component’s table property, as the exported route gives it, and hydrates it', async () => {
    await serve({ name: 'placed' }, async (page, problems) => {
      const region = page.getByRole('region', { name: 'Opening hours' });
      expect(await region.getAttribute('tabindex')).toBe('0');
      expect(await region.getByRole('rowheader', { name: 'Monday' }).getAttribute('scope')).toBe('row');
      expect(await region.getByRole('link', { name: 'About us' }).getAttribute('href')).toBe('/about/');
      await hydrate(page, 'placed');
      expect(problems).toEqual([]);
      expect(await region.getByRole('link', { name: 'About us' }).count()).toBe(1);
    });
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
      // Other attributes reach the region, but not ones that would take its role, tab stop or name, however spelled.
      expect(
        await page
          .locator('.prices')
          .evaluate((r: any) => [
            r.getAttribute('data-kind'),
            r.getAttributeNames().filter((n: string) => /^(role|tabindex|aria-)/.test(n))
          ])
      ).toEqual(['prices', ['role', 'tabindex', 'aria-label']]);

      const hours = page.locator('[role="region"]').first();
      expect(await hours.locator('thead th').evaluateAll((cells: any[]) => cells.map((c: any) => c.getAttribute('scope')))).toEqual([
        'col',
        'col',
        'col',
        'col',
        'col'
      ]);
      expect(
        await hours.locator('tbody th').evaluateAll((cells: any[]) => cells.map((c: any) => [c.getAttribute('scope'), c.textContent]))
      ).toEqual([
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
      const first = await page
        .locator('table')
        .first()
        .evaluate((t: any) => t.outerHTML);
      const link = page.locator('[role="region"]').first().getByRole('link', { name: 'About us' });
      await link.evaluate((a: any) => ((a as { kept?: boolean }).kept = true));
      await page.getByRole('button', { name: 'More' }).click();
      expect(await page.locator('.prices tbody tr').count()).toBe(2);
      await hydrate(page);
      expect(problems).toEqual([]);
      // Hydration adopted the server's elements rather than drawing new ones, and drew them as the server did.
      expect(await link.evaluate((a: any) => (a as { kept?: boolean }).kept)).toBe(true);
      expect(
        await page
          .locator('table')
          .first()
          .evaluate((t: any) => t.outerHTML)
      ).toBe(first);
      // An attachment the caller gives the table runs on its region once the script does.
      expect(await page.locator('.prices').getAttribute('data-attached')).toBe('region');
      // The hydrated table follows what it is given.
      await page.getByRole('button', { name: 'More' }).click();
      await expect
        .poll(() => page.locator('.prices tbody tr').allTextContents())
        .toEqual(['Consultation$350', 'Booking$4,800', 'Follow-up$90']);
      expect(problems).toEqual([]);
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

  // A link that is all its cell holds (a cell's or a row heading's) has no sentence to share, so on a phone it is a
  // fingertip's size, its words still in the cell's line; wider, it is as tall as its words again (#3996).
  it.each([
    [390, true],
    [1000, false]
  ] as const)('sizes a link alone in its cell for a fingertip at phone width (%ipx)', async (width, phone) => {
    await serve({ width }, async (page) => {
      for (const link of [
        page.locator('[role="region"]').first().getByRole('link', { name: 'About us' }),
        page.locator('.prices').getByRole('link', { name: 'Booking' })
      ]) {
        expect(await link.getAttribute('class')).toContain('so-table__cell-link');
        const box = (await link.boundingBox())!;
        if (phone) {
          expect(box.height).toBeGreaterThanOrEqual(43.5);
          expect(box.width).toBeGreaterThanOrEqual(43.5);
        } else expect(box.height).toBeLessThan(40);
        // The words sit inside the link's box, whatever its size.
        const words = await link.evaluate((a: any) => {
          const range = document.createRange();
          range.selectNodeContents(a);
          const r = range.getBoundingClientRect();
          const b = a.getBoundingClientRect();
          return r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5;
        });
        expect(words).toBe(true);
      }
    });
  });

  it.each(['ltr', 'rtl'] as const)('aligns columns to their logical side, figures keeping their own order (%s)', async (dir) => {
    await serve({ dir }, async (page) => {
      const hours = page.locator('[role="region"]').first();
      const style = (selector: string) =>
        hours
          .locator(selector)
          .first()
          .evaluate((el: any) => {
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
        .evaluate((bdi: any) => {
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

  // At a phone's width, and in a region so narrow that the cells' padding is most of their width.
  it.each([360, 200])('scrolls from the keyboard inside its region, the row headings staying pinned at its start (%ipx)', async (width) => {
    for (const dir of ['ltr', 'rtl'] as const) {
      await serve({ dir, width }, async (page) => {
        const region = page.locator('[role="region"]').first();
        const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        expect(pageWidth).toBeLessThanOrEqual(width);
        expect(await region.evaluate((r: any) => r.scrollWidth > r.clientWidth)).toBe(true);
        await page.keyboard.press('Tab');
        expect(await region.evaluate((r: any) => r === document.activeElement)).toBe(true);
        const heading = region.getByRole('rowheader', { name: 'Monday' });
        const startBefore = (await heading.boundingBox())!;
        for (let i = 0; i < 30; i++) await page.keyboard.press(dir === 'ltr' ? 'ArrowRight' : 'ArrowLeft');
        // Scrolled to its far end: the last column wholly inside the region, clear of the pinned headings.
        const lastShown = () =>
          region.evaluate((r: any) => {
            const box = r.getBoundingClientRect();
            const head = r.querySelector('tbody th').getBoundingClientRect();
            const last = r.querySelector('tbody td:last-child').getBoundingClientRect();
            const inside = last.left >= box.left - 1 && last.right <= box.right + 1;
            const clear = getComputedStyle(r).direction === 'rtl' ? last.right <= head.left + 1 : last.left >= head.right - 1;
            return inside && clear;
          });
        await expect.poll(lastShown).toBe(true);
        expect(await region.evaluate((r: any) => Math.abs(r.scrollLeft))).toBeGreaterThan(50);
        expect(await heading.evaluate((h: any) => getComputedStyle(h).position)).toBe('sticky');
        const startAfter = (await heading.boundingBox())!;
        expect(Math.abs(startAfter.x - startBefore.x)).toBeLessThan(1);
      });
    }
  });

  it('gives a component’s part classes to the table, its headings and its cells, and takes its padding from the variables', async () => {
    await serve({ name: 'parts', width: 1000 }, async (page, problems) => {
      // The styles a site sets on a part, as the generator writes them for a code component (three of its class), put
      // before the helper's own so that they win by weight alone, pinned headings included.
      await page.evaluate(() => {
        const style = document.createElement('style');
        style.textContent =
          '.t-row.t-row.t-row { background: rgb(1, 2, 3); color: rgb(4, 5, 6); padding-inline-end: 7px } .t-cell.t-cell.t-cell { border-block-end-color: rgb(7, 8, 9) } .t-col.t-col.t-col { padding-block-start: 11px } .t-table.t-table.t-table { background-color: rgb(9, 9, 9) }';
        document.head.prepend(style);
      });
      const classes = await page.evaluate(() =>
        ['compact', 'pinned', 'standard'].map((name) => {
          const region = document.querySelector(`.${name}`)!;
          const has = (sel: string, cls: string) => [...region.querySelectorAll(sel)].map((e: any) => e.classList.contains(cls));
          return {
            name,
            table: region.querySelector('table').classList.contains('t-table'),
            region: ['t-table', 't-col', 't-row', 't-cell'].some((c) => region.classList.contains(c)),
            columnHeads: has('thead th', 't-col'),
            rowHeads: has('tbody th', 't-row'),
            cells: has('tbody td', 't-cell'),
            crossed: region.querySelectorAll('thead .t-row, thead .t-cell, tbody th.t-cell, tbody th.t-col, td.t-row, td.t-col').length
          };
        })
      );
      const five = [true, true, true, true, true];
      expect(classes).toEqual([
        { name: 'compact', table: true, region: false, columnHeads: five, rowHeads: [], cells: [...five, ...five], crossed: 0 },
        {
          name: 'pinned',
          table: true,
          region: false,
          columnHeads: five,
          rowHeads: [true, true],
          cells: [true, true, true, true, true, true, true, true],
          crossed: 0
        },
        { name: 'standard', table: true, region: false, columnHeads: five, rowHeads: [], cells: [...five, ...five], crossed: 0 }
      ]);
      const style = (sel: string) =>
        page
          .locator(sel)
          .first()
          .evaluate((el: any) => {
            const s = getComputedStyle(el);
            return {
              block: s.paddingTop,
              start: s.paddingLeft,
              end: s.paddingRight,
              position: s.position,
              fill: s.backgroundColor,
              image: s.backgroundImage,
              ink: s.color,
              rule: s.borderBottomColor
            };
          });
      // Tightened through the variables: the cells' padding, the first column still flush with the table's start.
      expect(await style('.compact tbody td:nth-child(2)')).toMatchObject({ block: '4px', start: '6px', end: '6px', rule: 'rgb(7, 8, 9)' });
      expect(await style('.compact tbody td:first-child')).toMatchObject({ block: '4px', start: '0px', end: '6px' });
      // Pinned, the values' padding follows the variable too, and a row heading takes the styles set on it over the
      // pinned fill, still sticking at the start.
      expect(await style('.pinned tbody td')).toMatchObject({ block: '4px', start: '6px', end: '6px' });
      // The fill is set whole, as the generator writes a Background, so it replaces the pinned fill's layers too.
      expect(await style('.pinned tbody th')).toEqual({
        block: '4px',
        start: '0px',
        end: '7px',
        position: 'sticky',
        fill: 'rgb(1, 2, 3)',
        image: 'none',
        ink: 'rgb(4, 5, 6)',
        rule: expect.any(String)
      });
      // Unstyled, a pinned row heading's gap before the values is three quarters of the cells' own padding.
      expect(await style('.pinned-plain tbody th')).toMatchObject({
        block: '4px',
        start: '0px',
        end: '4.5px',
        position: 'sticky',
        image: expect.stringContaining('linear-gradient')
      });
      // Untouched, a cell keeps the helper's own padding; a column heading and the table take what is set on them.
      expect(await style('.standard tbody td:nth-child(2)')).toMatchObject({ block: '12.8px', start: '16px', end: '16px' });
      expect(await style('.standard thead th')).toMatchObject({ block: '11px' });
      expect(await style('.standard table')).toMatchObject({ fill: 'rgb(9, 9, 9)' });
      expect(problems).toEqual([]);
    });
  });

  // A wide table on a phone is cut at the region's edge with nothing to say that more of it scrolls into view (#4126).
  // Each edge it continues past is shaded, and the shade goes from the edge it reaches: drawn by the stylesheet alone,
  // on the server's page before its script runs as after (a page served as plain HTML has none), and beside the pinned
  // row headings rather than over them.
  it.each(['ltr', 'rtl'] as const)(
    'shades each edge a wide table continues past, and no other (%s)',
    async (dir) => {
      for (const hydrated of [false, true]) {
        await serve({ name: 'parts', dir, width: 360 }, async (page, problems) => {
          await page.addStyleTag({ content: SEE_THROUGH });
          if (hydrated) await hydrate(page, 'parts');
          for (const selector of ['.standard', '.pinned-plain']) {
            expect(await page.locator(selector).evaluate((r: any) => r.scrollWidth > r.clientWidth + 50)).toBe(true);
            await expect.poll(() => cues(page, selector)).toEqual({ start: false, end: true });
            // A few pixels from either end, the words cut there are already marked as more.
            await scrollTo(page, selector, 0, 6);
            await expect.poll(() => cues(page, selector)).toEqual({ start: true, end: true });
            await scrollTo(page, selector, 0.5);
            await expect.poll(() => cues(page, selector)).toEqual({ start: true, end: true });
            await scrollTo(page, selector, 1, -6);
            await expect.poll(() => cues(page, selector)).toEqual({ start: true, end: true });
            await scrollTo(page, selector, 1);
            await expect.poll(() => cues(page, selector)).toEqual({ start: true, end: false });
            await scrollTo(page, selector, 0);
            await expect.poll(() => cues(page, selector)).toEqual({ start: false, end: true });
          }
          expect(problems).toEqual([]);
        });
      }
    },
    60_000
  );

  it('leaves a table that fits its region unshaded, at a phone’s width and wider', async () => {
    await serve({ width: 360 }, async (page) => {
      await page.addStyleTag({ content: SEE_THROUGH });
      // The prices fit a phone; the opening hours beside them do not.
      for (const selector of ['.prices', '[role="region"] >> nth=3']) {
        expect(await page.locator(selector).evaluate((r: any) => r.scrollWidth <= r.clientWidth)).toBe(true);
        await expect.poll(() => cues(page, selector)).toEqual({ start: false, end: false });
      }
      await expect.poll(() => cues(page, '[role="region"] >> nth=0')).toEqual({ start: false, end: true });
    });
    // A few pixels too wide is shaded as clearly as far too wide.
    await serve({ width: 250 }, async (page) => {
      await page.addStyleTag({ content: SEE_THROUGH });
      const over = await page.locator('.prices').evaluate((r: any) => r.scrollWidth - r.clientWidth);
      expect(over).toBeGreaterThan(0);
      expect(over).toBeLessThan(24);
      await expect.poll(() => cues(page, '.prices')).toEqual({ start: false, end: true });
      await scrollTo(page, '.prices', 1);
      await expect.poll(() => cues(page, '.prices')).toEqual({ start: true, end: false });
    });
    await serve({ width: 1000 }, async (page) => {
      await page.addStyleTag({ content: SEE_THROUGH });
      for (const n of [0, 1, 2, 3]) {
        const selector = `[role="region"] >> nth=${n}`;
        expect(await page.locator(selector).evaluate((r: any) => r.scrollWidth <= r.clientWidth)).toBe(true);
        await expect.poll(() => cues(page, selector)).toEqual({ start: false, end: false });
      }
    });
  });

  // On a section of another tone, or cells a site has filled, the shade still shows: in the text's own colour, over
  // the cells, and never in the way of a tap on the cell beneath it, at the end or beside the pinned headings.
  it('shades in the text’s colour over the cells’ own fill, and lets a tap through to the cell beneath', async () => {
    await serve({ name: 'parts', width: 360 }, async (page) => {
      await page.addStyleTag({
        content: `${SEE_THROUGH} body { background: rgb(24, 24, 24); } .standard, .pinned-plain { color: rgb(255, 255, 255); --so-table-pin-fill: rgb(24, 24, 24); } .standard .t-cell, .standard .t-col { background: rgb(24, 24, 24); }`
      });
      await expect.poll(() => edgeShade(page, '.standard').then((s) => s.end > 12 && Math.abs(s.start) <= 2)).toBe(true);
      await scrollTo(page, '.pinned-plain', 0.5);
      await expect.poll(() => edgeShade(page, '.pinned-plain').then((s) => s.start > 12 && s.heads === 0)).toBe(true);
      // What a tap a few pixels inside the end, or just beside the pinned headings, lands on.
      const hits = await page.evaluate(() => {
        const at = (selector: string, edge: (box: any, head: any) => number) => {
          const r = document.querySelector(selector);
          const row = r.querySelector('tbody tr');
          const box = r.getBoundingClientRect();
          const middle = row.getBoundingClientRect();
          const hit = document.elementFromPoint(
            edge(box, row.querySelector('th')?.getBoundingClientRect()),
            middle.top + middle.height / 2
          );
          return hit?.closest('td, th')?.tagName ?? hit?.tagName;
        };
        return [at('.standard', (box) => box.right - 3), at('.pinned-plain', (_box, head) => head.right + 3)];
      });
      expect(hits).toEqual(['TD', 'TD']);
    });
  });

  // The system's colours draw no gradient, so in forced colours the edge is ruled instead, as it would be shaded.
  it('rules each edge a wide table continues past in forced colours', async () => {
    await serve({ name: 'parts', width: 360 }, async (page) => {
      await page.emulateMedia({ forcedColors: 'active' });
      const read = (selector: string, part: string) =>
        page.locator(selector).evaluate((r: any, part: string) => {
          const [el, pseudo] = part === 'cell' ? [r.querySelector('tbody th'), '::after'] : [r, part];
          const s = getComputedStyle(el, pseudo);
          return {
            image: s.backgroundImage,
            rule: [s.borderLeftWidth, s.borderLeftStyle, s.borderRightWidth, s.borderRightStyle].join(' '),
            shown: Number(s.opacity) > 0.9
          };
        }, part);
      await expect.poll(() => read('.standard', '::after')).toEqual({ image: 'none', rule: '0px none 2px solid', shown: true });
      await scrollTo(page, '.standard', 0.5);
      await expect.poll(() => read('.standard', '::before')).toEqual({ image: 'none', rule: '2px solid 0px none', shown: true });
      await scrollTo(page, '.pinned-plain', 0.5);
      await expect.poll(() => read('.pinned-plain', 'cell')).toEqual({ image: 'none', rule: '2px solid 0px none', shown: true });
    });
  });

  it('gives each group heading a body of its own, its words one heading across the table, before and after hydration (#5043)', async () => {
    await serve({ name: 'groups' }, async (page, problems) => {
      /** Each body of a table: its group heading (scope, span and words) and its rows' first cells. */
      const bodies = (selector: string) =>
        page.locator(selector).evaluate((r: any) =>
          [...r.querySelectorAll('tbody')].map((b: any) => {
            const head = b.querySelector('th[scope="rowgroup"]');
            return {
              heading: head
                ? [head.textContent, head.colSpan, head.parentElement === b.firstElementChild, head.className.includes('t-group')]
                : null,
              rows: [...b.querySelectorAll('tr:not(.so-table__group-row)')].map((tr: any) => [
                tr.firstElementChild.tagName,
                tr.firstElementChild.textContent
              ])
            };
          })
        );
      const expected = (first: 'TD' | 'TH', classed: boolean) => [
        { heading: null, rows: [[first, 'Online']] },
        {
          heading: ['North', 4, true, classed],
          rows: [
            [first, 'Harbour'],
            [first, 'Pier']
          ]
        },
        { heading: ['East, opening soon beside the harbour with late hours on Fridays and Saturdays', 4, true, classed], rows: [] },
        {
          heading: ['South', 4, true, classed],
          rows: [
            [first, 'Old town'],
            [first, 'West']
          ]
        }
      ];
      expect(await bodies('.grouped')).toEqual(expected('TD', false));
      expect(await bodies('.grouped-pinned')).toEqual(expected('TH', true));
      // An ordinary row's heading stays a row heading.
      expect(await page.locator('.grouped-pinned th[scope="row"]').count()).toBe(5);
      /** The words of the headings each cell of a row names outright (none before the first group heading). */
      const named = (selector: string, words: string) =>
        page.locator(selector).evaluate(
          (r: any, words: string) =>
            [...[...r.querySelectorAll('tbody tr')].find((tr: any) => tr.firstElementChild.textContent === words).children].map((c: any) =>
              (c.getAttribute('headers') ?? '')
                .split(' ')
                .filter(Boolean)
                .map((id: string) => r.ownerDocument.getElementById(id)?.textContent)
            ),
          words
        );
      expect(await named('.grouped', 'Harbour')).toEqual([
        ['Studio', 'North'],
        ['Hours', 'North'],
        ['Phone', 'North'],
        ['Note', 'North']
      ]);
      expect(await named('.grouped-pinned', 'Harbour')).toEqual([
        ['Studio', 'North'],
        ['Hours', 'Harbour', 'North'],
        ['Phone', 'Harbour', 'North'],
        ['Note', 'Harbour', 'North']
      ]);
      expect(await named('.grouped', 'Online')).toEqual([[], [], [], []]);
      // Every ID is unique across both tables.
      const all = await page.evaluate(() => [...document.querySelectorAll('[id]')].map((e: any) => e.id));
      expect(new Set(all).size).toBe(all.length);
      // The column names are still the one table head.
      expect(await page.locator('.grouped thead th[scope="col"]').count()).toBe(4);
      await hydrate(page, 'groups');
      expect(problems).toEqual([]);
      expect(await bodies('.grouped')).toEqual(expected('TD', false));
      expect(await bodies('.grouped-pinned')).toEqual(expected('TH', true));
    });
  });

  it('leaves group headings out of the pinned column, their words in view while the values scroll (#5043)', async () => {
    for (const dir of ['ltr', 'rtl'] as const)
      await serve({ name: 'groups', width: 360, dir }, async (page) => {
        const read = (selector: string) =>
          page.locator(selector).evaluate((r: any) => {
            const box = r.getBoundingClientRect();
            const head = r.querySelector('th[scope="rowgroup"]');
            const rowHead = r.querySelector('th[scope="row"]');
            // Every heading's words, the long one wrapped within the region.
            const all = [...r.querySelectorAll('.so-table__group-text')].map((w: any) => w.getBoundingClientRect());
            return {
              scrolls: r.scrollWidth > r.clientWidth + 8,
              head: getComputedStyle(head).position,
              spans: Math.abs(head.getBoundingClientRect().width - r.querySelector('table').getBoundingClientRect().width) <= 1,
              shade: getComputedStyle(head, '::after').content,
              rowHead: rowHead ? getComputedStyle(rowHead).position : null,
              inView: all.every((words: any) => words.left >= box.left - 1 && words.right <= box.right + 1)
            };
          });
        for (const [selector, rowHead] of [
          ['.grouped-pinned', 'sticky'],
          ['.grouped', null]
        ] as const) {
          const base = { scrolls: true, head: 'static', spans: true, shade: 'none', rowHead, inView: true };
          expect(await read(selector)).toEqual(base);
          await scrollTo(page, selector, 1);
          expect(await read(selector)).toEqual(base);
        }
      });
  });

  it('keeps a group heading on the sheet with its rows when printed (#5043)', async () => {
    await serve({ name: 'groups' }, async (page) => {
      await page.emulateMedia({ media: 'print' });
      expect(
        await page
          .locator('.grouped .so-table__group-row')
          .first()
          .evaluate((tr: any) => [getComputedStyle(tr).breakAfter, getComputedStyle(tr).breakInside])
      ).toEqual(['avoid', 'avoid']);
    });
  });

  it('prints every column on the sheet, each row whole, the column names in the table head and nothing pinned', async () => {
    await serve({ width: 360 }, async (page) => {
      await page.emulateMedia({ media: 'print' });
      const region = page.locator('[role="region"]').first();
      const printed = await region.evaluate((r: any) => {
        const table = r.querySelector('table')!;
        const first = r.querySelector('tbody th')!;
        const cell = r.querySelector('tbody td')!;
        return {
          overflow: getComputedStyle(r).overflowX,
          fits: table.getBoundingClientRect().width <= r.getBoundingClientRect().width + 1,
          head: getComputedStyle(r.querySelector('thead')!).display,
          row: getComputedStyle(r.querySelector('tbody tr')!).breakInside,
          pinned: getComputedStyle(first).position,
          minWidth: getComputedStyle(cell).minWidth,
          cues: [
            getComputedStyle(r, '::before').content,
            getComputedStyle(r, '::after').content,
            getComputedStyle(first, '::after').content
          ]
        };
      });
      expect(printed).toEqual({
        overflow: 'visible',
        fits: true,
        head: 'table-header-group',
        row: 'avoid',
        pinned: 'static',
        minWidth: '0px',
        cues: ['none', 'none', 'none']
      });
      // Nor on a table without pinned headings.
      expect(
        await page
          .locator('.prices')
          .evaluate((r: any) => [getComputedStyle(r, '::before').content, getComputedStyle(r, '::after').content])
      ).toEqual(['none', 'none']);
      // On screen, the same table scrolls.
      await page.emulateMedia({ media: 'screen' });
      expect(await region.evaluate((r: any) => getComputedStyle(r).overflowX)).toBe('auto');
    });
  });
});
