import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { expect, it } from 'vitest';
import '../../src/renderer/src/components/WindowedRows.tsx?raw';
import '../../src/renderer/src/components/WindowedGrid.tsx?raw';

// Count reads of a row well away from every range we draw. An initial layout must read it, but
// scrolling an unchanged list should need only its position. Keep the group's rows on immutable arrays.
const entry = `
  import { createElement as h } from 'react';
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { WindowedRows } from ${JSON.stringify(resolve('src/renderer/src/components/WindowedRows'))};
  const box=document.querySelector('main');
  const root=createRoot(box);
  window.reads={keys:0,sizes:0};
  const rows=Array.from({length:1000},(_,i)=>({
    get key(){if(i===500)window.reads.keys++;return 'row-'+i},
    get size(){if(i===500)window.reads.sizes++;return 'normal'},
    kind:'entry'
  }));
  const draw=items=>flushSync(()=>root.render(h(WindowedRows,{
    blocks:[{key:'entries',rows:items,props:{className:'list'}}],
    row:r=>h('div',{'data-row':r.key},r.key)
  })));
  window.reverseRows=()=>draw([...rows].reverse());
  draw(rows);
`;

async function withWindow(entry: string, html: string, run: (page: Page) => Promise<void>) {
  const bundle = (await build({
    configFile: false,
    logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'row-window', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? entry : null) }],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const script = (Array.isArray(bundle) ? bundle[0] : bundle).output.find((o) => o.type === 'chunk')!;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(html);
    await page.addScriptTag({ content: script.code });
    await run(page);
  } finally {
    await browser.close();
  }
}

it.skipIf(!existsSync(chromium.executablePath()))(
  'moves over the same rows without reading the whole list again, and follows height, gap and order changes',
  async () => {
    await withWindow(
      entry,
      '<style>main{height:200px;overflow:auto}.list{display:flex;flex-direction:column;gap:3px}[data-row]{height:20px;flex:none}</style><main></main>',
      async (page) => {
        const box = page.locator('main');
        const height = () => page.evaluate<number>('document.querySelector("main").scrollHeight');
        const atTop = (i: number) =>
          page.evaluate<number>(
            `document.querySelector('[data-row="row-${i}"]').getBoundingClientRect().top-document.querySelector("main").getBoundingClientRect().top`
          );
        const read = () => page.evaluate<{ keys: number; sizes: number }>('window.reads');
        const row = (n: number) => box.locator('[data-row="row-' + n + '"]');
        await expect.poll(height).toBe(22997);
        const first = await read();
        expect(first.keys).toBeGreaterThan(0);
        expect(first.sizes).toBeGreaterThan(0);
        for (const i of [100, 800, 0]) {
          await page.evaluate(`document.querySelector('main').scrollTop=${i * 23}`);
          await row(i).waitFor();
          await expect.poll(() => atTop(i)).toBe(0);
        }
        expect(await read()).toEqual(first);
        // Measure a taller row, scroll it out of view, then change the gap while it is a spacer.
        await page.evaluate(`document.querySelector('[data-row="row-0"]').style.height='50px'`);
        await expect.poll(height).toBe(23027);
        await page.evaluate(`document.querySelector('main').scrollTop=100000`);
        await row(999).waitFor();
        await row(0).waitFor({ state: 'detached' });
        await expect.poll(height).toBe(23027);
        await page.evaluate(`document.querySelector('.list').style.rowGap='7px'`);
        await expect.poll(height).toBe(27023);
        await page.evaluate('window.reverseRows()');
        await page.evaluate(`document.querySelector('main').scrollTop=0`);
        await row(999).waitFor();
        await expect.poll(() => atTop(999)).toBe(0);
      }
    );
  },
  60_000
);

const grid = `
  import { createElement as h } from 'react';
  import { createRoot } from 'react-dom/client';
  import { flushSync } from 'react-dom';
  import { WindowedGrid, gridMeasures } from ${JSON.stringify(resolve('src/renderer/src/components/WindowedGrid'))};
  const scroller={current:document.querySelector('main')};
  const root=createRoot(scroller.current);
  const measures=gridMeasures();
  const get=measures.heights.get.bind(measures.heights);
  window.reads=0;
  measures.heights.get=(row)=>{if(row===500)window.reads++;return get(row)};
  window.draw=(count,layoutKey='')=>flushSync(()=>root.render(h(WindowedGrid,{
    scroller, measures, count, layoutKey, className:'grid',
    tile:i=>h('div',{key:i,'data-tile':i},i)
  })));
  window.draw(2000);
`;

it.skipIf(!existsSync(chromium.executablePath()))(
  'scrolls a grid without reading distant heights again and updates spacers for height, layout, gap and count changes',
  () =>
    withWindow(
      grid,
      '<style>main{height:200px;overflow:auto}.grid{display:grid;grid-template-columns:1fr 1fr;gap:3px}[data-tile]{height:20px}</style><main></main>',
      async (page) => {
        const height = () => page.evaluate<number>('document.querySelector("main").scrollHeight');
        const gridReads = () => page.evaluate<number>('window.reads');
        const scroll = (y: number) => page.evaluate(`document.querySelector('main').scrollTop=${y}`);
        const tile = (i: number) => page.locator(`[data-tile="${i}"]`);
        await expect.poll(height).toBe(22997);
        const before = await gridReads();
        expect(before).toBeGreaterThan(0);
        await scroll(2300);
        await tile(200).waitFor();
        await tile(0).waitFor({ state: 'detached' });
        await expect.poll(height).toBe(22997);
        expect(await gridReads()).toBe(before);
        // A newly measured row high enough to change an offscreen spacer.
        await page.evaluate(`document.querySelector('[data-tile="200"]').style.height='50px'`);
        await expect.poll(height).toBe(23027);
        await scroll(100000);
        await tile(1999).waitFor();
        await tile(200).waitFor({ state: 'detached' });
        await expect.poll(height).toBe(23027);
        await page.evaluate(`document.querySelector('.grid').style.rowGap='7px'`);
        await expect.poll(height).toBe(27023);
        await page.evaluate('window.draw(2000,"new order")');
        await expect.poll(height).toBe(26993);
        await page.evaluate('window.draw(1000,"new order")');
        await tile(999).waitFor();
        await expect.poll(height).toBe(13493);
      }
    ),
  60_000
);
