/**
 * Foundation's Logo strip as a ticker (#3496) in a real browser, as the exported site runs it: the server-rendered
 * page is the wrapping row and hydrates without a mismatch; once it runs, a row wider than the strip moves, its copy
 * hidden from assistive technology, out of the tab order and without IDs or the editor's markers, and a row that fits
 * holds still until the strip narrows. The pause button, pointing at the strip and focus in the section each hold it
 * still; reduced motion (from the start or switched on later), print, the editor's Edit mode and a page whose scripts
 * never run each show the ordinary wrapping row. Edit mode reaches the strip only through the editor's own copy of
 * the site, as the `so_editing` its placement is given there: the exported site knows nothing of the editor.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { compile } from 'svelte/compiler';
import { render } from 'svelte/server';
import type { Component } from 'svelte';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateProject } from '@generator/index';
import { routeCss } from './fixtures/route-css';

const browserInstalled = existsSync(chromium.executablePath());
const ORIGIN = 'http://ticker.test';
const GEN = '\0gen:';

const MANY = [
  'Fernhill Yoga',
  'Copperline Café',
  'Marlow & Co',
  'Old Mill Physio',
  'Bright Harbor',
  'Oakhurst',
  'Kiln Coffee',
  'The Corner Larder',
  'Mill Lane Deli',
  'Westbury Studio',
  'Harbour Trust',
  'Northfield Bakery'
];
const FEW = ['Fernhill Yoga Studio', 'Copperline Coffee Roasters'];

/**
 * Home with two tickers: twelve logos at the standard speed toward the start, which overflow any window, and two at
 * the slow speed toward the end, which fit a desktop window but not a phone's; then the twelve as a wrapping strip.
 */
function project(): ProjectState {
  let s = createStarterState('business', 'Test Studio', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  s = applyOperations(
    s,
    s.pages[s.site.homePageId].rootIds.map((nodeId): EditOperation => ({ type: 'node.remove', owner, nodeId }))
  ).state;
  const logos = (names: string[]) => names.map((name, i) => ({ id: `logo-${i}`, name, logo: { assetId: null, alt: '' } }));
  const r = applyOperations(s, [
    { type: 'node.insert', owner, componentId: 'logos.strip', index: 0, props: { heading: 'Many', logos: logos(MANY) } },
    {
      type: 'node.insert',
      owner,
      componentId: 'logos.strip',
      index: 1,
      props: { heading: 'Few', logos: logos(FEW), speed: 'slow', direction: 'end' }
    },
    { type: 'node.insert', owner, componentId: 'logos.strip', index: 2, props: { heading: 'Wrapping', logos: logos(MANY) } }
  ] as EditOperation[]);
  const [many, few] = r.results.map((x) => x.nodeId as string);
  return applyOperations(r.state, [
    { type: 'instance.setVariant', owner, nodeId: many, axis: 'layout', variant: 'ticker' },
    { type: 'instance.setVariant', owner, nodeId: few, axis: 'layout', variant: 'ticker' }
  ] as EditOperation[]).state;
}

const roots: string[] = [];
afterAll(() => roots.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The exported Home page rendered on the server, hydration markers and all, as the static site ships it. */
async function serverHtml(files: Map<string, string>): Promise<string> {
  mkdirSync(resolve('.tmp'), { recursive: true });
  const dir = mkdtempSync(join(resolve('.tmp'), 'foundation-ticker-browser-'));
  roots.push(dir);
  const paths = join(dir, 'app-paths.js');
  writeFileSync(paths, 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";\n');
  const navigation = join(dir, 'app-navigation.js');
  writeFileSync(navigation, 'export const beforeNavigate = () => {}; export const afterNavigate = () => {};\n');
  for (const [path, source] of files) {
    if (!path.startsWith('src/') || !/\.(svelte|js)$/.test(path)) continue;
    const out = join(dir, path.endsWith('.svelte') ? `${path}.js` : path);
    mkdirSync(dirname(out), { recursive: true });
    const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'server', runes: true }).js.code : source;
    writeFileSync(
      out,
      code
        .replace(/^import (["'])[^"'\n]+\.css\1;?$/gm, '')
        .replace(/(["'])([^"'\n]+?\.svelte)\1/g, '$1$2.js$1')
        .replace(/(["'])\$app\/paths\1/g, JSON.stringify(paths))
        .replace(/(["'])\$app\/navigation\1/g, JSON.stringify(navigation))
    );
  }
  const Page = (await import(/* @vite-ignore */ join(dir, 'src/routes/+page.svelte.js'))).default as Component<Record<string, unknown>>;
  return render(Page, { props: {} }).body;
}

/** The site's Home page, bundled to hydrate the server's markup. */
async function bundle(files: Map<string, string>): Promise<string> {
  const all = new Map<string, string>([
    ...files,
    ['app/paths.js', 'export const resolve = (p) => p; export const asset = (p) => "/" + p; export const base = "";'],
    ['app/navigation.js', 'export const beforeNavigate = () => {}; export const afterNavigate = () => {};']
  ]);
  const entry = [
    "import { hydrate } from 'svelte';",
    `import Page from ${JSON.stringify(GEN + 'src/routes/+page.svelte')};`,
    "window.startSite = () => hydrate(Page, { target: document.getElementById('app'), props: {} });"
  ].join('\n');
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [
      {
        name: 'generated-site',
        enforce: 'pre',
        resolveId(id, importer) {
          if (id === '\0entry' || id.startsWith(GEN)) return id;
          if (id === '$app/paths' || id === '$app/navigation') return GEN + id.slice(1) + '.js';
          if (importer?.startsWith(GEN) && id.startsWith('.')) {
            const path = posix.join(posix.dirname(importer.slice(GEN.length)), id);
            if (all.has(path)) return GEN + path;
          }
          return null;
        },
        load(id) {
          if (id === '\0entry') return entry;
          if (!id.startsWith(GEN)) return null;
          const path = id.slice(GEN.length);
          const source = all.get(path);
          if (source === undefined) throw new Error(`Not generated: ${path}`);
          const code = path.endsWith('.svelte') ? compile(source, { filename: path, generate: 'client', runes: true }).js.code : source;
          return { code, moduleType: 'js' };
        }
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'esm', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The site did not bundle');
  return chunk.code;
}

/** What one strip (0: many logos, 1: few, 2: many, wrapping) shows: its classes, rows, copy, button and the track's animation. */
type Strip = {
  moving: boolean;
  rows: number;
  wraps: string;
  clipped: string;
  copy: { hidden: string | null; inert: boolean; ids: number; markers: number; names: string[] } | null;
  button: string | null;
  play: string;
  animation: string;
  duration: number;
  direction: string;
  x: number;
  span: number;
  seam: number;
};
const stripOf = (page: Page, index: number) =>
  page.evaluate(`(() => {
    const strip = document.querySelectorAll('#app .logos')[${index}];
    const row = strip.querySelector('.logos__row:not(.logos__copy)');
    const copy = strip.querySelector('.logos__copy');
    const track = strip.querySelector('.logos__track');
    const button = strip.querySelector('.logos__toggle');
    const style = getComputedStyle(track);
    const seam = parseFloat(getComputedStyle(row).paddingInlineEnd) || 0;
    return {
      moving: strip.classList.contains('logos--moving'),
      rows: strip.querySelectorAll('.logos__row').length,
      wraps: getComputedStyle(row).flexWrap,
      clipped: getComputedStyle(strip.querySelector('.logos__viewport')).overflowX,
      copy: copy && {
        hidden: copy.getAttribute('aria-hidden'),
        inert: copy.inert,
        ids: copy.querySelectorAll('[id]').length,
        markers: copy.querySelectorAll('[data-so-text]').length,
        names: [...copy.querySelectorAll('.logos__wordmark')].map((w) => w.textContent.trim())
      },
      button: button && button.checkVisibility() ? button.textContent.trim() : null,
      play: style.animationPlayState,
      animation: style.animationName,
      duration: parseFloat(style.animationDuration),
      direction: style.animationDirection,
      x: new DOMMatrixReadOnly(style.transform === 'none' ? undefined : style.transform).m41,
      span: row.getBoundingClientRect().width - seam,
      seam
    };
  })()`) as Promise<Strip>;

describe('Foundation’s Logo strip ticker and the editor', () => {
  it('is told about Edit only in the editor’s copy of the site', () => {
    const clean = generateProject(project());
    const editor = generateProject(project(), { instrument: true });
    const page = 'src/routes/+page.svelte';
    const strip = 'src/lib/siteorigin/generated/foundation-logos-strip.svelte';
    expect(clean.get(strip)).toContain('so_editing');
    expect(clean.get(strip)).not.toContain('data-so-editing');
    expect(clean.get(page)).not.toContain('so_editing');
    expect(editor.get(page)!.match(/so_editing=\{so_editing\}/g)).toHaveLength(3);
    expect(editor.get(page)).toContain("html.hasAttribute('data-so-editing')");
  });
});

/** A generated site as the page loads it: the server's markup of Home, its styles and the script that hydrates it. */
type Site = { ssr: string; css: string; script: string };
async function siteOf(files: Map<string, string>): Promise<Site> {
  const ssr = await serverHtml(files);
  // The site's stylesheets, then each component's own styles, which a code component keeps in its file.
  const scoped = [...files]
    .filter(([path]) => path.startsWith('src/') && path.endsWith('.svelte'))
    .map(([path, source]) => compile(source, { filename: path, generate: 'client', runes: true }).css?.code ?? '');
  const css = [
    ...['tokens', 'theme', 'components', 'site'].map((f) => files.get(`src/lib/siteorigin/styles/${f}.css`) ?? ''),
    routeCss(files),
    ...scoped
  ].join('\n');
  return { ssr, css, script: await bundle(files) };
}

describe.skipIf(!browserInstalled)('Foundation’s Logo strip ticker in a browser', () => {
  let browser: Browser;
  /** The exported site, and the editor's copy of it, which its preview runs. */
  let site: Site;
  let editorSite: Site;
  beforeAll(async () => {
    site = await siteOf(generateProject(project()));
    editorSite = await siteOf(generateProject(project(), { instrument: true }));
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  });

  /** The page at a width, hydrated unless told otherwise, with console warnings and errors, and uncaught errors, collected. */
  async function open(
    o: {
      width?: number;
      reducedMotion?: 'reduce' | 'no-preference';
      dir?: 'rtl';
      editing?: boolean;
      editor?: boolean;
      hydrate?: boolean;
    } = {}
  ): Promise<{ page: Page; problems: string[] }> {
    const { ssr, css, script } = o.editor ? editorSite : site;
    const page = await browser.newPage();
    const problems: string[] = [];
    page.on('console', (m) => {
      if ((m.type() === 'warning' || m.type() === 'error') && !m.text().startsWith('Failed to load resource')) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    await page.emulateMedia({ reducedMotion: o.reducedMotion ?? 'no-preference', media: 'screen' });
    const attrs = `lang="en" class="so-js"${o.dir ? ` dir="${o.dir}"` : ''}${o.editing ? ' data-so-editing' : ''}`;
    const html = `<!doctype html><html ${attrs}><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body><div id="app">${ssr}</div></body></html>`;
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: script });
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.setViewportSize({ width: o.width ?? 1280, height: 900 });
    await page.goto(`${ORIGIN}/`);
    if (o.hydrate === false) return { page, problems };
    await page.addScriptTag({ url: '/app.js', type: 'module' });
    await page.waitForFunction('typeof window.startSite === "function"');
    await page.evaluate('window.startSite()');
    return { page, problems };
  }
  /** Where the many-logo track stands at the very end of one loop. */
  const endpoint = (page: Page) =>
    page.evaluate(`(() => {
      const track = document.querySelector('#app .logos__track');
      const run = track.getAnimations()[0];
      run.pause();
      run.currentTime = run.effect.getComputedTiming().duration - 0.01;
      const x = new DOMMatrixReadOnly(getComputedStyle(track).transform).m41;
      run.play();
      return x;
    })()`) as Promise<number>;
  /** Where the many-logo track has got to, after a moment. */
  const travel = async (page: Page, index = 0) => {
    const before = (await stripOf(page, index)).x;
    await page.waitForTimeout(400);
    return (await stripOf(page, index)).x - before;
  };

  it('serves the wrapping row, then moves a row wider than the strip with an inert, unmarked copy', async () => {
    expect(site.ssr).not.toContain('logos__copy');
    expect(site.ssr).not.toContain('logos__toggle');
    const { page, problems } = await open();
    await page.waitForFunction(`document.querySelector('#app .logos')?.classList.contains('logos--moving')`);
    const many = await stripOf(page, 0);
    expect(many).toMatchObject({
      moving: true,
      rows: 2,
      wraps: 'nowrap',
      clipped: 'hidden',
      button: 'Pause logos',
      play: 'running',
      direction: 'normal'
    });
    expect(many.animation).toMatch(/logos-ticker/);
    // The copy is the same logos, hidden from assistive technology and out of the tab order, with no IDs or markers.
    expect(many.copy).toEqual({ hidden: 'true', inert: true, ids: 0, markers: 0, names: MANY });
    expect(await page.locator('#app').getByRole('listitem').count()).toBe(MANY.length * 2 + FEW.length);
    // One row and its seam at the standard 40 pixels a second, toward the start: leftward on a left-to-right page.
    expect(many.duration).toBeCloseTo((many.span + many.seam) / 40, 1);
    expect(await travel(page)).toBeLessThan(-5);
    // Two long names fit a desktop window: that strip holds still, with no copy and no button. So does the wrapping
    // strip of the same twelve logos.
    expect(await stripOf(page, 1)).toMatchObject({ moving: false, rows: 1, button: null, animation: 'none' });
    expect(await stripOf(page, 2)).toMatchObject({
      moving: false,
      rows: 1,
      wraps: 'wrap',
      clipped: 'visible',
      button: null,
      animation: 'none'
    });
    // The seam after the row is the gap between its logos, and the loop ends exactly one row and seam along, where the
    // copy stands where the row began.
    expect(many.seam).toBeGreaterThan(0);
    expect(await page.evaluate(`getComputedStyle(document.querySelector('#app .logos__row')).columnGap`)).toBe(`${many.seam}px`);
    expect(await endpoint(page)).toBeCloseTo(-(many.span + many.seam), 0);
    expect(problems).toEqual([]);
    await page.close();
  });

  it('starts the strip that fits once the window narrows, at the slow speed toward the end', async () => {
    const { page, problems } = await open();
    await page.waitForFunction(`document.querySelector('#app .logos')?.classList.contains('logos--moving')`);
    expect((await stripOf(page, 1)).moving).toBe(false);
    await page.setViewportSize({ width: 360, height: 900 });
    await page.waitForFunction(`document.querySelectorAll('#app .logos')[1].classList.contains('logos--moving')`);
    const few = await stripOf(page, 1);
    expect(few).toMatchObject({ moving: true, rows: 2, direction: 'reverse', button: 'Pause logos' });
    expect(few.duration).toBeCloseTo((few.span + few.seam) / 24, 1);
    expect(await travel(page, 1)).toBeGreaterThan(2);
    // Paused, then wide again, it fits and stops: the copy and the button go. Narrow again, it is still paused.
    await page.locator('#app .logos__toggle').nth(1).click();
    await page.mouse.move(0, 0);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForFunction(`!document.querySelectorAll('#app .logos')[1].classList.contains('logos--moving')`);
    expect(await stripOf(page, 1)).toMatchObject({ rows: 1, button: null, animation: 'none' });
    await page.setViewportSize({ width: 360, height: 900 });
    await page.waitForFunction(`document.querySelectorAll('#app .logos')[1].classList.contains('logos--moving')`);
    await page.evaluate('document.activeElement?.blur()');
    expect(await stripOf(page, 1)).toMatchObject({ play: 'paused', button: 'Play logos' });
    expect(problems).toEqual([]);
    await page.close();
  });

  it('starts a strip whose row grows wider than it, with the window as it was', async () => {
    const { page } = await open();
    await page.waitForFunction(`document.querySelector('#app .logos')?.classList.contains('logos--moving')`);
    expect((await stripOf(page, 1)).moving).toBe(false);
    // A longer name, as an edit in the editor or a late font makes it: only the row changes size. Long enough to
    // overflow the 1200px strip in any fallback serif (Linux has no Fraunces), not just the Mac's wider one.
    await page.evaluate(
      `document.querySelectorAll('#app .logos')[1].querySelector('.logos__wordmark').textContent = 'Fernhill Yoga Studio and Wellness Retreat by the Harbour, open every day of the week, with classes for every age and ability and a café on the quay'`
    );
    await page.waitForFunction(`document.querySelectorAll('#app .logos')[1].classList.contains('logos--moving')`);
    expect(await stripOf(page, 1)).toMatchObject({ rows: 2, button: 'Pause logos' });
    await page.close();
  });

  it('pauses from its button by pointer and keyboard, while pointed at, and while focus is in the section', async () => {
    const { page } = await open();
    await page.waitForFunction(`document.querySelector('#app .logos')?.classList.contains('logos--moving')`);
    // Pointing at the strip holds it; moving away lets it go.
    await page.hover('#app .logos__viewport');
    expect((await stripOf(page, 0)).play).toBe('paused');
    await page.mouse.move(0, 0);
    expect((await stripOf(page, 0)).play).toBe('running');
    // Focus in the section holds it, before any choice: the button is the first stop of the keyboard.
    await page.keyboard.press('Tab');
    expect(await page.evaluate(`document.activeElement === document.querySelector('#app .logos__toggle')`)).toBe(true);
    expect((await stripOf(page, 0)).play).toBe('paused');
    await page.evaluate('document.activeElement.blur()');
    expect((await stripOf(page, 0)).play).toBe('running');
    // The button pauses it, and it stays paused after the pointer and focus leave.
    await page.click('#app .logos__toggle');
    await page.mouse.move(0, 0);
    await page.evaluate('document.activeElement.blur()');
    expect(await stripOf(page, 0)).toMatchObject({ play: 'paused', button: 'Play logos' });
    expect(await travel(page)).toBe(0);
    // Enter on the focused button plays it again, moving even while focus stays on the button.
    await page.focus('#app .logos__toggle');
    await page.keyboard.press('Enter');
    expect(await stripOf(page, 0)).toMatchObject({ play: 'running', button: 'Pause logos' });
    expect(await travel(page)).toBeLessThan(-5);
    // Once focus leaves the section, the next visit holds it again.
    await page.evaluate('document.activeElement.blur()');
    expect((await stripOf(page, 0)).play).toBe('running');
    await page.focus('#app .logos__toggle');
    expect(await stripOf(page, 0)).toMatchObject({ play: 'paused', button: 'Pause logos' });
    await page.keyboard.press('Space');
    expect(await stripOf(page, 0)).toMatchObject({ play: 'paused', button: 'Play logos' });
    await page.close();
  });

  it('closes the loop with the row’s own gap, however it is written', async () => {
    const { page } = await open();
    await page.waitForFunction(`document.querySelector('#app .logos')?.classList.contains('logos--moving')`);
    // An author's Gap on the Logo row, as a percentage: the seam is the gap the logos are laid out with.
    await page.addStyleTag({ content: '#app .logos__row { column-gap: 3% !important; }' });
    await page.waitForFunction(`(() => {
      const [a, b] = document.querySelector('#app .logos__row').children;
      return Math.abs(parseFloat(getComputedStyle(document.querySelector('#app .logos__row')).paddingInlineEnd) - (b.offsetLeft - a.offsetLeft - a.offsetWidth)) < 1;
    })()`);
    const many = await stripOf(page, 0);
    expect(many.seam).toBeGreaterThan(0);
    expect(await endpoint(page)).toBeCloseTo(-(many.span + many.seam), 0);
    await page.close();
  });

  it('moves rightward on a right-to-left page', async () => {
    const { page } = await open({ dir: 'rtl' });
    await page.waitForFunction(`document.querySelector('#app .logos')?.classList.contains('logos--moving')`);
    expect(await travel(page)).toBeGreaterThan(5);
    const many = await stripOf(page, 0);
    expect(await endpoint(page)).toBeCloseTo(many.span + many.seam, 0);
    await page.close();
  });

  it('shows the wrapping row for reduced motion, from the start or asked for while it moves', async () => {
    const calm = await open({ reducedMotion: 'reduce' });
    await calm.page.waitForTimeout(300);
    for (const i of [0, 1])
      expect(await stripOf(calm.page, i)).toMatchObject({
        moving: false,
        rows: 1,
        wraps: 'wrap',
        clipped: 'visible',
        button: null,
        animation: 'none'
      });
    expect(calm.problems).toEqual([]);
    await calm.page.close();

    const { page } = await open();
    await page.waitForFunction(`document.querySelector('#app .logos')?.classList.contains('logos--moving')`);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForFunction(`!document.querySelector('#app .logos').classList.contains('logos--moving')`);
    expect(await stripOf(page, 0)).toMatchObject({ rows: 1, wraps: 'wrap', clipped: 'visible', button: null, animation: 'none' });
    await page.close();
  });

  it('prints the wrapping row, without the copy or the button', async () => {
    const { page } = await open();
    await page.waitForFunction(`document.querySelector('#app .logos')?.classList.contains('logos--moving')`);
    await page.emulateMedia({ media: 'print' });
    await page.waitForFunction(`!document.querySelector('#app .logos').classList.contains('logos--moving')`);
    expect(await stripOf(page, 0)).toMatchObject({ rows: 1, wraps: 'wrap', clipped: 'visible', button: null, animation: 'none' });
    await page.close();
  });

  it('shows the wrapping row where scripts never run, and in the editor’s Edit mode', async () => {
    const still = await open({ hydrate: false });
    for (const i of [0, 1])
      expect(await stripOf(still.page, i)).toMatchObject({
        moving: false,
        rows: 1,
        wraps: 'wrap',
        clipped: 'visible',
        button: null,
        animation: 'none'
      });
    await still.page.close();

    // The exported site knows nothing of the editor: a page that says it is in Edit still moves.
    const exported = await open({ editing: true });
    await exported.page.waitForFunction(`document.querySelector('#app .logos')?.classList.contains('logos--moving')`);
    await exported.page.close();

    const { page } = await open({ editing: true, editor: true });
    await page.waitForTimeout(300);
    expect(await stripOf(page, 0)).toMatchObject({ moving: false, rows: 1, wraps: 'wrap', button: null, animation: 'none' });
    // Preview runs it as visitors see it.
    await page.evaluate(`document.documentElement.removeAttribute('data-so-editing')`);
    await page.waitForFunction(`document.querySelector('#app .logos').classList.contains('logos--moving')`);
    expect(await stripOf(page, 0)).toMatchObject({ rows: 2, button: 'Pause logos', play: 'running' });
    // Back in Edit, it holds still as the wrapping row, the copy and the button gone.
    await page.evaluate(`document.documentElement.setAttribute('data-so-editing', '')`);
    await page.waitForFunction(`!document.querySelector('#app .logos').classList.contains('logos--moving')`);
    expect(await stripOf(page, 0)).toMatchObject({ rows: 1, wraps: 'wrap', button: null, animation: 'none' });
    await page.close();
  });
});
