/**
 * #4563: a folder dragged onto the editor's window from the desktop, where no part of the editor takes it, shows a cue
 * over the window and is opened when dropped. A part that takes the drag (it cancels the event, or stops it on its
 * way) keeps it: no cue, no drop. A drag that comes straight onto the page on the canvas is heard from the page, and
 * the page's frame then lets the pointer through. The module runs in a real browser, on a page of its own.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());

const PAGE = `<!doctype html><html><body>
  <div id="assets" style="height: 40px">Assets</div>
  <div id="stopper" style="height: 40px">A part that stops the drag</div>
  <div id="canvas" style="height: 40px">Canvas</div>
  <div id="row" style="height: 40px">A row that takes only its own list's moves</div>
</body></html>`;

/** Sets up the page: the window watched, Assets taking file drags itself, and a part that stops them on their way. */
const SETUP = `(() => {
  const w = globalThis;
  w.log = { cues: [], drops: [] };
  w.taking = true;
  const takes = (e) => { e.preventDefault(); };
  document.getElementById('assets').addEventListener('dragover', takes);
  document.getElementById('assets').addEventListener('dragenter', takes);
  document.getElementById('assets').addEventListener('drop', takes);
  const stops = (e) => e.stopPropagation();
  for (const t of ['dragenter', 'dragover', 'drop']) document.getElementById('stopper').addEventListener(t, stops);
  // Cancels every drop, whatever it carries, but takes no drag of a file.
  document.getElementById('row').addEventListener('drop', (e) => e.preventDefault());
  w.stop = w.windowDrop.watchWindowDrops(window, {
    takes: () => w.taking,
    cue: (shown) => w.log.cues.push(shown),
    pathOf: (f) => (f.name === 'no-path' ? '' : '/drops/' + f.name),
    dropped: (what) => w.log.drops.push(what)
  });
})()`;

let browser: Browser;
let page: Page;

beforeAll(async () => {
  if (!browserInstalled) return;
  browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
}, 60_000);
afterAll(async () => {
  await browser?.close();
});

describe.skipIf(!browserInstalled)('dropping a folder on the editor’s window', { timeout: 30_000 }, () => {
  let bundle: string;
  beforeAll(async () => {
    const out = await build({
      stdin: {
        contents: `import * as m from './src/renderer/src/lib/window-drop'; globalThis.windowDrop = m;`,
        resolveDir: resolve('.'),
        loader: 'ts'
      },
      bundle: true,
      write: false,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      logLevel: 'silent'
    });
    bundle = out.outputFiles[0].text;
  });
  beforeEach(async () => {
    page = await browser.newPage();
    await page.setContent(PAGE);
    await page.addScriptTag({ content: bundle });
    await page.evaluate(SETUP);
  });

  /** Dispatch a drag of `names` (files, or text when null) at `selector`; whether the event was cancelled. */
  const drag = async (type: 'dragenter' | 'dragover' | 'dragleave' | 'drop', names: string[] | null, selector = '#canvas') => {
    const dataTransfer = await page.evaluateHandle(`(() => {
      const dt = new DataTransfer();
      const names = ${JSON.stringify(names)};
      if (names) for (const name of names) dt.items.add(new File(['x'], name));
      else dt.setData('text/plain', 'Some words');
      return dt;
    })()`);
    await page.dispatchEvent(selector, type, { dataTransfer, bubbles: true, cancelable: true });
  };
  const log = () => page.evaluate('globalThis.log') as Promise<{ cues: boolean[]; drops: unknown[] }>;
  const dragging = () => page.evaluate(`document.body.classList.contains('file-dragging')`);

  it('shows the cue for a folder dragged where no part takes it, and opens it when dropped', async () => {
    await drag('dragenter', ['cafe']);
    await drag('dragover', ['cafe']);
    expect((await log()).cues).toEqual([true]);
    // The page's frame lets the pointer through while the file is over the window.
    expect(await dragging()).toBe(true);
    await drag('drop', ['cafe']);
    await expect.poll(log).toEqual({ cues: [true, false], drops: [{ path: '/drops/cafe' }] });
    await expect.poll(dragging).toBe(false);
  });

  it('leaves a drag to the part that takes it, or stops it, and the cue goes as the drag moves onto one', async () => {
    await drag('dragover', ['cafe']);
    await drag('dragover', ['cafe'], '#assets');
    await drag('drop', ['cafe'], '#assets');
    await drag('dragover', ['cafe'], '#stopper');
    await drag('drop', ['cafe'], '#stopper');
    await expect.poll(log).toEqual({ cues: [true, false], drops: [] });
  });

  it('takes a drop on a part that cancels every drop but took no drag of a file', async () => {
    await drag('dragover', ['cafe'], '#row');
    expect((await log()).cues).toEqual([true]);
    await drag('drop', ['cafe'], '#row');
    await expect.poll(log).toEqual({ cues: [true, false], drops: [{ path: '/drops/cafe' }] });
  });

  it('takes the cue away once the drag is heard no more, or the pointer moves again', async () => {
    await drag('dragover', ['cafe']);
    expect(await dragging()).toBe(true);
    // A drag that ended over something since gone says nothing more: the cue goes after a while.
    await expect.poll(log, { timeout: 4000 }).toEqual({ cues: [true, false], drops: [] });
    expect(await dragging()).toBe(false);
    await drag('dragover', ['cafe']);
    await page.mouse.move(5, 5);
    await expect.poll(log).toEqual({ cues: [true, false, true, false], drops: [] });
  });

  it('takes no text, and opens nothing for several things, a file with no path, or while it takes no drop, saying why', async () => {
    await drag('dragover', null);
    await drag('drop', null);
    await drag('drop', ['a', 'b']);
    await drag('drop', ['no-path']);
    await page.evaluate('globalThis.taking = false');
    await drag('dragover', ['cafe']);
    await drag('drop', ['cafe']);
    const { cues, drops } = await log();
    expect(cues).toEqual([]);
    expect(drops).toEqual([
      { message: expect.stringContaining('one project at a time') },
      { message: expect.stringContaining('can’t be opened') }
    ]);
  });

  it('takes the cue away when the drag leaves the window, and not as it moves between parts', async () => {
    await drag('dragover', ['cafe']);
    await drag('dragleave', ['cafe']);
    // Heard again straight after: it only moved within the window.
    await drag('dragover', ['cafe']);
    await page.waitForTimeout(200);
    expect((await log()).cues).toEqual([true]);
    await drag('dragleave', ['cafe']);
    await expect.poll(log).toEqual({ cues: [true, false], drops: [] });
    expect(await dragging()).toBe(false);
  });

  it('takes a drag the page on the canvas says came straight onto it, and lets the pointer through its frame', async () => {
    await page.evaluate(`window.dispatchEvent(new Event(globalThis.windowDrop.PAGE_FILE_DRAG))`);
    expect((await log()).cues).toEqual([true]);
    expect(await dragging()).toBe(true);
    // The window hears it from here on, and it is dropped as any other.
    await drag('dragover', ['cafe']);
    await drag('drop', ['cafe']);
    await expect.poll(log).toEqual({ cues: [true, false], drops: [{ path: '/drops/cafe' }] });
  });

  it('stops listening and takes the cue away when it is done with', async () => {
    await drag('dragover', ['cafe']);
    await page.evaluate('globalThis.stop()');
    await drag('dragover', ['cafe']);
    await drag('drop', ['cafe']);
    expect(await log()).toEqual({ cues: [true, false], drops: [] });
    expect(await dragging()).toBe(false);
  });
});
