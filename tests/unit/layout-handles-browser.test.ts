/**
 * The page's side of the gap, max width and column handles (#385), with the real preview bridge in a real browser
 * frame: the selected box's layout comes with its outline report (a grid's columns, a stack's items, how wide it may
 * be), page-width styles are measured against the width a percentage is taken of, a drag's preview takes only the
 * values a drag can write, and a column preview stays until the page's own stylesheet shows every column as it did.
 */
import { existsSync } from 'node:fs';
import { chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { gutters } from '../../src/renderer/src/lib/layout-drag';
import { layoutOf, spacingOf } from '../../src/renderer/src/lib/payload';
import { bridge } from './bridge-script';

const browserInstalled = existsSync(chromium.executablePath());

const FRAME = `<!doctype html><html><head><style>
:root{--so-container-half:50%;--so-space-lg:24px}
body{margin:0;font:16px/20px sans-serif}
#wrap{width:1000px;padding:0 20px}
#grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,2fr);column-gap:24px;row-gap:16px;max-width:800px;margin-inline:auto}
#grid p{margin:0;height:40px}
#row{display:flex;column-gap:20px;margin:0 24px}
#row span{display:block;width:100px;height:40px}
#pct{display:grid;grid-template-columns:[a] minmax(0,1fr) [b] minmax(0,1fr) [c];grid-template-rows:80px 80px;height:216px;column-gap:10%;row-gap:10%;justify-content:safe start;max-width:50%;margin-left:auto;margin-right:24px}
#fit{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));column-gap:20px;width:680px}
#cards{display:grid;grid-template-columns:400px 600px}
#item{max-width:200px;margin-inline:auto}
#flat{display:flex;column-gap:8px}
#flat span{display:block;width:50px;height:20px}
#tall{display:flex;flex-direction:column;row-gap:10%}
#tall i{display:block;height:100px}
#half{display:flex;flex-direction:column;row-gap:10%;height:50%}
#hole{display:grid;grid-template-columns:100px 0px 100px 100px;column-gap:20px}
#span{display:grid;grid-template-columns:100px 100px;grid-auto-rows:40px;gap:10px}
#span i{display:block}
#six{display:grid;grid-template-columns:repeat(6,100px);column-gap:20px;row-gap:10px;grid-auto-rows:50px;width:720px}
#six > i,#rtl3 > i{display:block}
#rtl3{display:grid;direction:rtl;grid-template-columns:repeat(3,100px);column-gap:20px;grid-auto-rows:40px;width:340px}
#narrow,#scroll,#fullw{display:grid;grid-template-columns:repeat(6,100px);grid-auto-rows:30px}
#narrow > i,#scroll > i,#zero > i{display:block}
#scroll{width:300px;overflow-x:auto}
#zero{display:grid;grid-template-columns:100px 100px}
#fitrows{display:grid;grid-template-columns:100px 100px;grid-template-rows:repeat(auto-fit,100px);row-gap:20px;height:350px}
#over{display:grid;grid-template-columns:100px 100px 100px;grid-auto-rows:30px}
#over > i,#fitrows > i{display:block}
/* A page rule that would size anything put straight into the document: the bridge's measuring box keeps its own size. */
html > :not(head):not(body){max-width:300px;padding:7px}
</style><style id="site"></style></head><body><div id="wrap">
<div id="grid" data-so-ctx="page:p" data-so-node="grid"><p>a</p><p>b</p><p>c</p></div>
<div id="row" data-so-ctx="page:p" data-so-node="row"><span>1</span><span>2</span><span style="position:absolute">x</span><span>3</span></div>
<div id="pct" data-so-ctx="page:p" data-so-node="pct"><i>a</i><i>b</i></div>
<div id="fit" data-so-ctx="page:p" data-so-node="fit"><i>a</i><i>b</i></div>
<div id="span" data-so-ctx="page:p" data-so-node="span"><div style="display:contents"><i style="grid-column:span 2">a</i></div><i style="position:absolute">x</i><i>b</i><i>c</i></div>
<div id="six"><i>a</i><div style="display:contents"><i data-so-ctx="page:p" data-so-node="wide" style="grid-column-end:span 4">w</i></div><i data-so-ctx="page:p" data-so-node="pinned" style="grid-column-start:3;grid-row:span 2/span 2">p</i></div>
<div id="rtl3"><i>a</i><i data-so-ctx="page:p" data-so-node="rtlitem" style="grid-column-end:span 2">r</i></div>
<div id="narrow"><i data-so-ctx="page:p" data-so-node="narrow" style="grid-column-end:span 3;justify-self:end;width:40px">n</i></div>
<div id="scroll"><i style="grid-column-end:span 2">a</i><i data-so-ctx="page:p" data-so-node="scrolled" style="grid-column-end:span 2">b</i><i style="grid-column-end:span 2">c</i></div>
<div id="fullw"><i data-so-ctx="page:p" data-so-node="fullw" style="grid-column:1 / -1;justify-self:end;width:40px">w</i></div>
<div id="over"><i data-so-ctx="page:p" data-so-node="over" style="grid-column-start:2;min-width:150px">o</i><i data-so-ctx="page:p" data-so-node="implicitfull" style="grid-column:1 / -1">f</i><i style="grid-column-start:4">x</i></div>
<div id="tallzero" style="display:grid;grid-template-columns:100px;grid-template-rows:100px 100px 0px;row-gap:20px"><i data-so-ctx="page:p" data-so-node="tallzero" style="display:block;grid-row:span 3/span 3;align-self:start;height:30px">t</i></div>
<div id="fitend" style="display:grid;grid-template-columns:100px;grid-template-rows:repeat(auto-fit,100px);row-gap:20px;height:350px"><i data-so-ctx="page:p" data-so-node="fitend" style="display:block;grid-row:span 2/span 2;align-self:end;height:30px">e</i></div>
<div id="fullstart" style="display:grid;grid-template-columns:repeat(3,100px)"><i data-so-ctx="page:p" data-so-node="fullstart" style="display:block;grid-column:1 / -1;justify-self:start;width:100px">s</i></div>
<div id="lastzero" style="display:grid;grid-template-columns:1fr 1fr;grid-template-rows:100px 80px 0px"><i style="display:block">a</i><i style="display:block">b</i><i data-so-ctx="page:p" data-so-node="lastzero" style="display:block;grid-row:span 2 / span 2">z</i></div>
<div id="fitrows"><i data-so-ctx="page:p" data-so-node="fitrows" style="display:block">f</i></div>
<div id="zero"><i style="height:80px">tall</i><i data-so-ctx="page:p" data-so-node="short" style="grid-row:span 2/span 2">short</i></div>
<div id="cards"><div id="item" data-so-ctx="page:p" data-so-node="item">x</div></div>
<div id="flat" data-so-ctx="page:p" data-so-node="flat"><span>1</span><div style="display:contents"><span>2</span><span style="position:fixed">f</span><span>3</span></div></div>
<div id="tall" data-so-ctx="page:p" data-so-node="tall"><i>a</i><i>b</i></div>
<div id="half" data-so-ctx="page:p" data-so-node="half"><i>a</i><i>b</i></div>
<div id="hole" data-so-ctx="page:p" data-so-node="hole"><i>a</i><i>b</i><i>c</i></div>
<h2 data-so-ctx="page:p" data-so-node="head" style="margin:0 0 8px">Title</h2>
<!-- an anchor --><p data-so-ctx="page:p" data-so-node="lead" style="margin:24px 0 0">Text</p>
</div><script type="module" src="/bridge.js"></script></body></html>`;

const HOST = `<!doctype html><title>host</title>
<iframe name="so-test" src="/frame" style="width:1100px;height:600px;border:0;display:block"></iframe>
<script>
  window.replies = [];
  window.addEventListener('message', (e) => window.replies.push(e.data));
  window.post = (type, payload) => frames[0].postMessage({ protocolVersion: 1, sessionId: 'so-test', type, payload }, '*');
</script>`;

const sel = (node: string) => ({ ctx: 'page:p', node, items: '' });

describe.skipIf(!browserInstalled)('the page’s side of the layout handles', () => {
  let browser: Awaited<ReturnType<typeof chromium.launch>>;
  let page: Page;

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
    page = await browser.newPage();
    const origin = 'http://layout.test';
    await page.route(`${origin}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/bridge.js') return route.fulfill({ contentType: 'text/javascript', body: bridge });
      if (path === '/frame') return route.fulfill({ contentType: 'text/html', body: FRAME });
      return route.fulfill({ contentType: 'text/html', body: HOST });
    });
    await page.goto(`${origin}/`);
    await page.waitForFunction(`window.replies.some((m) => m.type === 'ready')`);
  }, 20000);

  afterAll(async () => {
    await browser?.close();
  });

  /** Waits two frames in the page, so a command's effects and the next outline report have landed. */
  const settle = () =>
    page.frames()[1].evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))`);
  const send = async (type: string, payload: unknown) => {
    await page.evaluate(`window.post(${JSON.stringify(type)}, ${JSON.stringify(payload)})`);
    await settle();
  };
  const inFrame = <T>(code: string) => page.evaluate<T>(`(() => { const win = frames[0]; const doc = win.document; ${code} })()`);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const lastReply = (type: string) => page.evaluate<any>(`window.replies.filter((m) => m.type === ${JSON.stringify(type)}).pop()?.payload`);
  const tracks = () =>
    inFrame<number[]>(
      `return getComputedStyle(doc.getElementById('grid')).gridTemplateColumns.split(' ').map((v) => Math.round(parseFloat(v)));`
    );
  const previews = () => inFrame<number>(`return doc.querySelectorAll('style[data-so-spacing]').length;`);
  const preview = (drag: string, node: string, decls: Array<[string, string]>, media: string | null = null) =>
    send('spacingPreview', { drag, desc: sel(node), media, decls });

  beforeEach(async () => {
    await send('spacingPreview', { drag: 'd', clear: true });
    await inFrame(`doc.getElementById('site').textContent = '';`);
    await send('mode', { mode: 'edit' });
  });

  it('reports a selected margin that collapses into a larger one, naming the box whose margin wins (#4513)', async () => {
    await send('track', { selected: sel('head'), hovered: null });
    const report = (await lastReply('rects')).spacing;
    expect(report.margin).toMatchObject({ top: 0, bottom: 8 });
    expect(spacingOf(report)?.collapse).toEqual({ bottom: { px: 24, side: 'top', relation: 'next', desc: sel('lead') } });
    // The margin that wins is drawn as it is; and a box whose margins meet nothing larger reports none.
    await send('track', { selected: sel('lead'), hovered: null });
    expect((await lastReply('rects')).spacing).not.toHaveProperty('collapse');
    await send('track', { selected: sel('grid'), hovered: null });
    expect((await lastReply('rects')).spacing).not.toHaveProperty('collapse');
  });

  it('reports a selected grid’s columns, gaps and how wide it may be', async () => {
    await send('track', { selected: sel('grid'), hovered: null });
    const { layout } = (await lastReply('rects')).spacing;
    expect(layout).toMatchObject({ kind: 'grid', columnGap: 24, rowGap: 16, packedCols: true, packedRows: true, rows: [40] });
    // 800px wide, less two 24px gaps, shared 1:1:2.
    expect(layout.cols.map(Math.round)).toEqual([188, 188, 376]);
    expect(layout.box).toMatchObject({ width: 800 });
    // Centred by auto margins inside the 1000px its container gives it, its max width sizing its content box.
    expect(layout.width).toEqual({ centered: true, max: 800, content: true, basis: 1000 });
  });

  it('reports a grid\u2019s items in flow, so a gutter an item spans across is drawn only where it shows (#1478)', async () => {
    await send('track', { selected: sel('span'), hovered: null });
    const layout = layoutOf((await lastReply('rects')).spacing.layout)!;
    const at = (r: { x: number; y: number; width: number; height: number }) => ({
      x: Math.round(r.x - layout.box.x),
      y: Math.round(r.y - layout.box.y),
      width: Math.round(r.width),
      height: Math.round(r.height)
    });
    expect(layout.items.map(at)).toEqual([
      { x: 0, y: 0, width: 210, height: 40 },
      { x: 0, y: 50, width: 100, height: 40 },
      { x: 110, y: 50, width: 100, height: 40 }
    ]);
    const NONE = { top: 0, right: 0, bottom: 0, left: 0 };
    const [column] = gutters(layout, { padding: NONE, border: NONE }, false).filter((g) => g.axis === 'x');
    // The first item spans both columns: their gutter shows only from the row gap down, between the other two.
    expect(at(column.rect)).toEqual({ x: 100, y: 40, width: 10, height: 50 });
    expect(column.pieces!.map(at)).toEqual([{ x: 100, y: 40, width: 10, height: 50 }]);
  });

  it('reports the grid a selected item sits in and the tracks it covers, auto placed or on its own lines (#4897)', async () => {
    await send('track', { selected: sel('wide'), hovered: null });
    const wide = layoutOf((await lastReply('rects')).spacing.layout)!;
    const cell = wide.cell!;
    // Six 100px columns 20px apart, past the wrapper laid out as its children; three 50px rows, two of them implicit.
    expect(cell.cols.map(([from, size]) => [Math.round(from - cell.cols[0][0]), size])).toEqual(
      [0, 120, 240, 360, 480, 600].map((x) => [x, 100])
    );
    expect(cell.rows.map(([from, size]) => [Math.round(from - cell.rows[0][0]), size])).toEqual([
      [0, 50],
      [60, 50],
      [120, 50]
    ]);
    // Auto placed after the first item, four columns wide: its start is where the page put it.
    expect(cell).toMatchObject({ col: [2, 4], row: [1, 1], rtl: false });
    expect(Math.round(wide.box.x - cell.cols[1][0])).toBe(0);
    // Its own start line, and two rows below the row the wide item fills.
    await send('track', { selected: sel('pinned'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [3, 1], row: [2, 2] });
    // A grid laid out right to left counts its columns from the right.
    await send('track', { selected: sel('rtlitem'), hovered: null });
    const rtl = layoutOf((await lastReply('rects')).spacing.layout)!.cell!;
    expect(rtl).toMatchObject({ col: [2, 2], row: [1, 1], rtl: true });
    expect(rtl.cols[0][0]).toBeGreaterThan(rtl.cols[1][0]);
    // A box that is no grid's item reports none.
    await send('track', { selected: sel('grid'), hovered: null });
    expect((await lastReply('rects')).spacing.layout).not.toHaveProperty('cell');
  });

  it('reports no tracks for an item its box cannot place, and places one in a scrolled grid or over a row with no height', async () => {
    // Three columns wide but 40px across at the end of them: it sits in column 3 of runs 1–3, 2–4 and 3–5 alike.
    await send('track', { selected: sel('narrow'), hovered: null });
    expect((await lastReply('rects')).spacing.layout).not.toHaveProperty('cell');
    // Scrolled 100px along, the second pair of columns is still columns 3 and 4.
    await inFrame(`doc.getElementById('scroll').scrollLeft = 100;`);
    await send('track', { selected: sel('scrolled'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [3, 2], autoRow: 30 });
    // Its added second row has no height beside a taller first: it still spans both.
    await send('track', { selected: sel('short'), hovered: null });
    const zero = layoutOf((await lastReply('rects')).spacing.layout)!.cell!;
    expect(zero.row).toEqual([1, 2]);
    expect(zero.rows.map(([, size]) => Math.round(size))).toEqual([80, 0]);
    // Full width, though its box is 40px at the end: its lines say all six columns.
    await send('track', { selected: sel('fullw'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell!.col).toEqual([1, 6]);
    // An auto-fit grid's collapsed rows are no stops: one row, and the grid's own 20px gap.
    await send('track', { selected: sel('fitrows'), hovered: null });
    const fit = layoutOf((await lastReply('rects')).spacing.layout)!.cell!;
    expect(fit.rows).toHaveLength(1);
    expect(fit).toMatchObject({ row: [1, 1], rowGap: 20 });
    // Wider than the column its line puts it in, it is still there.
    await send('track', { selected: sel('over'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell!.col).toEqual([2, 1]);
    // Full width with an implicit fourth column after the grid's three: its box fills three, but a narrow box at the
    // start could fill fewer, so it gets no tracks rather than a count that may be wrong.
    await send('track', { selected: sel('implicitfull'), hovered: null });
    expect((await lastReply('rects')).spacing.layout).not.toHaveProperty('cell');
    // A real empty row it spans, though its box stops short of it, stays one of its rows.
    await send('track', { selected: sel('tallzero'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell!.row).toEqual([1, 3]);
    // Two rows of an auto-fit grid, end-aligned: read without the collapsed third row.
    await send('track', { selected: sel('fitend'), hovered: null });
    const end = layoutOf((await lastReply('rects')).spacing.layout)!.cell!;
    expect(end.row).toEqual([1, 2]);
    expect(end.rows).toHaveLength(2);
    // Rows 2 and 3, the last with no height: read with it, not as the run of rows 1 and 2 that holds its box.
    await send('track', { selected: sel('lastzero'), hovered: null });
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell!.row).toEqual([2, 2]);
    // Full width but one column wide at the start: it could be three columns or one, so it gets no tracks.
    await send('track', { selected: sel('fullstart'), hovered: null });
    expect((await lastReply('rects')).spacing.layout).not.toHaveProperty('cell');
  });

  it('previews a grid item’s lines and spans as a span drag writes them, and nothing else', async () => {
    const placed = () =>
      inFrame<string[]>(
        `const s = getComputedStyle(doc.querySelector('[data-so-node="wide"]')); return [s.gridColumnStart, s.gridColumnEnd, s.gridRowStart, s.gridRowEnd];`
      );
    await send('track', { selected: sel('wide'), hovered: null });
    await preview('d', 'wide', [['grid-column-end', 'span 5']]);
    expect((await placed())[1]).toBe('span 5');
    expect(layoutOf((await lastReply('rects')).spacing.layout)!.cell).toMatchObject({ col: [2, 5] });
    await preview('d', 'wide', [
      ['grid-column-start', '3'],
      ['grid-column-end', 'span 2'],
      ['grid-row-start', 'span 2'],
      ['grid-row-end', 'span 2']
    ]);
    expect(await placed()).toEqual(['3', 'span 2', 'span 2', 'span 2']);
    // Lines a drag never writes: past twelve, counted from the end, a named line, or a span with no count.
    for (const [k, v] of [
      ['grid-column-end', 'span 13'],
      ['grid-column-start', '-1'],
      ['grid-column-start', '0'],
      ['grid-row-start', 'span 0'],
      ['grid-row-end', '1 / 3'],
      ['grid-column', '1 / -1']
    ]) {
      await preview('d', 'wide', [[k, v]]);
      expect(await previews()).toBe(0);
    }
  });

  it('reports a stack’s items in flow, and margins of a length as not centring it', async () => {
    await send('track', { selected: sel('row'), hovered: null });
    const { layout } = (await lastReply('rects')).spacing;
    expect(layout).toMatchObject({ kind: 'flex', column: false, wrap: false, spread: false, columnGap: 20 });
    // The absolutely placed item takes no gap.
    expect(layout.items.map((r: { x: number }) => Math.round(r.x - layout.box.x))).toEqual([0, 120, 240]);
    expect(layout.width).toMatchObject({ centered: false, max: null });
  });

  it('measures a style that is a percentage against the width it is taken of', async () => {
    const measure = async (basis?: string) => {
      await send('measureSpace', { requestId: `m-${basis}`, vars: ['--so-container-half', '--so-space-lg'], desc: sel('grid'), basis });
      return (await lastReply('spaceMeasured')).px;
    };
    // The grid's container gives it 1000px; its own content is 800px wide; the page is 1100px wide.
    expect(await measure('parent')).toEqual([500, 24]);
    expect(await measure('box')).toEqual([400, 24]);
    expect(await measure(undefined)).toEqual([550, 24]);
    expect(await inFrame<number>(`return doc.documentElement.children.length;`)).toBe(2);
  });

  it('previews only what a drag can write: fr columns as the stylesheet writes them, gaps and widths of no less than nothing', async () => {
    await preview('d', 'grid', [['grid-template-columns', 'minmax(0, 1fr) minmax(0, 0.5fr) minmax(0, 2.5fr)']]);
    expect(await tracks()).toEqual([188, 94, 470]);
    await preview('d', 'grid', [['grid-template-columns', 'repeat(3, 1fr)']]);
    expect(await previews()).toBe(0);
    expect(await tracks()).toEqual([188, 188, 376]);
    await preview('d', 'grid', [
      ['max-width', 'var(--so-container-half)'],
      ['column-gap', '0']
    ]);
    expect(await inFrame<string[]>(`const s = getComputedStyle(doc.getElementById('grid')); return [s.maxWidth, s.columnGap];`)).toEqual([
      '50%',
      '0px'
    ]);
    await preview('d', 'row', [['column-gap', '-4px']]);
    expect(await previews()).toBe(0);
    await preview('d', 'row', [
      ['row-gap', '12px'],
      ['margin-block-start', '-4px']
    ]);
    expect(await inFrame<string[]>(`const s = getComputedStyle(doc.getElementById('row')); return [s.rowGap, s.marginTop];`)).toEqual([
      '12px',
      '-4px'
    ]);
  });

  it('keeps a column preview until the page’s stylesheet shows every column, not only the first', async () => {
    // The second divider moved: the first column is as wide either way.
    await preview('d', 'grid', [['grid-template-columns', 'minmax(0, 1fr) minmax(0, 0.5fr) minmax(0, 2.5fr)']], '(min-width: 768px)');
    expect(await tracks()).toEqual([188, 94, 470]);
    await send('revision', { revision: 7 });
    await send('spacingPreview', { drag: 'd', handoff: 7 });
    await settle();
    // The page has the saved revision, but not yet the stylesheet it brings.
    expect(await previews()).toBe(1);
    expect(await tracks()).toEqual([188, 94, 470]);
    await inFrame(`doc.getElementById('site').textContent = '#grid{grid-template-columns:minmax(0,1fr) minmax(0,0.5fr) minmax(0,2.5fr)}';`);
    await settle();
    expect(await previews()).toBe(0);
    expect(await tracks()).toEqual([188, 94, 470]);
  });

  it('works out percentage gaps and max widths in pixels, each gap along its own side', async () => {
    await send('track', { selected: sel('pct'), hovered: null });
    const { layout } = (await lastReply('rects')).spacing;
    // 50% of the 1000px container: 500px wide, 216px tall; 10% gaps are 50px across and 21.6px down.
    expect(layout.box).toMatchObject({ width: 500, height: 216 });
    expect(layout.columnGap).toBeCloseTo(50, 1);
    expect(layout.rowGap).toBeCloseTo(21.6, 1);
    // Named lines are read past, and "safe start" keeps the columns at the start.
    expect(layout.cols.map(Math.round)).toEqual([225, 225]);
    expect(layout.packedCols).toBe(true);
    // An auto margin on one side alone does not centre it.
    expect(layout.width).toEqual({ centered: false, max: 500, content: true, basis: 1000 });
    expect(layout.inner).toEqual({ x: layout.box.x, y: layout.box.y, width: 500, height: 216 });
    // Row gap styles are measured against the box's height, as its percentage row gap is.
    await send('measureSpace', { requestId: 'tall', vars: ['--so-container-half'], desc: sel('pct'), basis: 'boxHeight' });
    expect((await lastReply('spaceMeasured')).px).toEqual([108]);
  });

  it('leaves a percentage row gap unknown in a stack as tall as its content, which lays it out as nothing', async () => {
    await send('track', { selected: sel('tall'), hovered: null });
    const { layout } = (await lastReply('rects')).spacing;
    expect(layout.rowGap).toBeNull();
    // The stack's items touch: the page gave the gap no room.
    expect(layout.items.map((r: { y: number }) => Math.round(r.y - layout.box.y))).toEqual([0, 100]);
    // A percentage style is worth nothing as its row gap, so it is no stop to snap to.
    await send('measureSpace', {
      requestId: 'tall',
      vars: ['--so-container-half', '--so-space-lg'],
      desc: sel('tall'),
      basis: 'boxHeight'
    });
    expect((await lastReply('spaceMeasured')).px).toEqual([0, 24]);
    // A percentage height inside a box as tall as its content is no set height either.
    await send('track', { selected: sel('half'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.rowGap).toBeNull();
  });

  it('reports no columns for a grid with an empty column between others, whose gaps it cannot place', async () => {
    await send('track', { selected: sel('hole'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.cols).toEqual([]);
  });

  it('leaves out the empty columns as many as fit collapses, and the width of a grid\u2019s own item', async () => {
    await send('track', { selected: sel('fit'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.cols.map(Math.round)).toEqual([330, 330]);
    await send('track', { selected: sel('item'), hovered: null });
    expect((await lastReply('rects')).spacing.layout.width).toBeUndefined();
  });

  it('reports items laid out as a wrapper\u2019s children, and none taken out of the flow', async () => {
    await send('track', { selected: sel('flat'), hovered: null });
    const { layout } = (await lastReply('rects')).spacing;
    expect(layout.items.map((r: { x: number }) => Math.round(r.x - layout.box.x))).toEqual([0, 58, 116]);
  });

  it('measures in a box of its own, whatever the page\u2019s rules say, and never inside the page\u2019s body', async () => {
    await inFrame(
      `win.__bodyChanges = 0; win.__watch = new win.MutationObserver((r) => (win.__bodyChanges += r.length)); win.__watch.observe(doc.body, { childList: true, subtree: true });`
    );
    await send('measureSpace', { requestId: 'iso', vars: ['--so-container-half'], desc: sel('grid'), basis: 'parent' });
    expect((await lastReply('spaceMeasured')).px).toEqual([500]);
    expect(await inFrame<number>(`win.__watch.disconnect(); return win.__bodyChanges;`)).toBe(0);
  });

  it('shows no preview under a media query a drag never sends', async () => {
    await preview('d', 'grid', [['column-gap', '0']], 'screen and (min-width: 1px)');
    expect(await previews()).toBe(0);
  });

  it('keeps a preview until the page has the saved revision, even when the page already shows the same', async () => {
    await send('revision', { revision: 10 });
    await preview('d', 'grid', [['grid-template-columns', 'minmax(0, 1fr) minmax(0, 1fr) minmax(0, 2fr)']], '(min-width: 768px)');
    await send('spacingPreview', { drag: 'd', handoff: 12 });
    await settle();
    expect(await previews()).toBe(1);
    await send('revision', { revision: 12 });
    await settle();
    expect(await previews()).toBe(0);
  });

  it('reads the selected stack\u2019s children and never the hovered box\u2019s, and nothing while the pointer rests on one element', async () => {
    await send('track', { selected: sel('row'), hovered: null });
    await inFrame(`
      const orig = win.Element.prototype.getBoundingClientRect;
      win.__reads = new win.Map();
      win.__orig = orig;
      win.Element.prototype.getBoundingClientRect = function () { win.__reads.set(this, (win.__reads.get(this) || 0) + 1); return orig.call(this); };
    `);
    const readsOf = (selector: string) =>
      inFrame<number>(
        `return [...doc.querySelectorAll(${JSON.stringify(selector)})].reduce((n, el) => n + (win.__reads.get(el) || 0), 0);`
      );
    try {
      await send('track', { selected: sel('row'), hovered: sel('grid') });
      expect(await readsOf('#row > span')).toBeGreaterThan(0);
      expect(await readsOf('#grid > p')).toBe(0);
      // The pointer comes to rest on one element: once it is there, moving on it reads nothing and reports nothing.
      const move = () => inFrame(`doc.querySelector('#row > span').dispatchEvent(new win.MouseEvent('mousemove', { bubbles: true }));`);
      await move();
      await settle();
      await inFrame(`win.__reads.clear();`);
      const reports = await page.evaluate(`window.replies.filter((m) => m.type === 'rects').length`);
      for (let i = 0; i < 3; i++) await move();
      await settle();
      expect(await inFrame<number>(`return [...win.__reads.values()].reduce((a, b) => a + b, 0);`)).toBe(0);
      expect(await page.evaluate(`window.replies.filter((m) => m.type === 'rects').length`)).toBe(reports);
    } finally {
      await inFrame(`win.Element.prototype.getBoundingClientRect = win.__orig;`);
    }
  });
});
