/**
 * F6 and Shift+F6 move focus between the editor's panes (#2267), in a real browser, on the editor's own landmarks:
 * the toolbar, the rail and sidebar, the canvas (or the view over it) and the right panel, wrapping round, passing over
 * a pane that is closed, hidden or inert, and coming back to where focus was in a pane.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://pane-cycle.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import { cyclePane, notePaneFocus } from ${renderer('lib/pane-cycle')};`,
  'window.cyclePane = cyclePane;',
  // As the editor listens: first, so no control can keep the key, and noting each place focus goes.
  "window.addEventListener('keydown', (e) => { if (e.key === 'F6' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); cyclePane(e.shiftKey ? -1 : 1); } }, true);",
  "document.addEventListener('focusin', (e) => notePaneFocus(e.target));"
].join('\n');

// The editor's landmarks as Editor.tsx draws them.
const PAGE = `<!doctype html><meta charset="utf-8"><body>
<div class="editor">
  <header class="toolbar">
    <div class="toolbar-start"><button id="sidebar-toggle">Sidebar</button><button class="toolbar-mark" id="mark">App</button><button class="toolbar-project" id="project">Site</button><button class="toolbar-page" id="page">Home</button></div>
    <div class="toolbar-center"><button id="width">Desktop</button></div>
  </header>
  <div class="mode-band" role="region"><button id="done">Done editing</button></div>
  <div class="workspace">
    <div class="rail" role="toolbar"><button data-rail="pages" tabindex="-1" id="rail-pages">Pages</button><button data-rail="layers" tabindex="0" id="rail-layers">Layers</button></div>
    <aside id="editor-sidebar"><input id="search" aria-label="Search"><button id="row">About</button></aside>
    <div class="canvas-holder"><main class="canvas" tabindex="-1" id="canvas" aria-label="Website preview"><iframe id="frame" srcdoc="<input>"></iframe></main></div>
    <div class="post-writer-holder" tabindex="-1" id="writer-view" hidden><textarea id="writer" aria-label="Post"></textarea></div>
    <div class="seo-view-holder" tabindex="-1" hidden><button id="seo">Overview</button></div>
    <aside id="editor-dock"><div role="tablist"><button role="tab" aria-selected="false" tabindex="-1" id="tab-ai">AI</button><button role="tab" aria-selected="true" id="tab-inspect">Inspect</button></div><input id="chat" aria-label="Message"></aside>
  </div>
  <footer class="status-bar"><button id="status">Saved</button></footer>
</div>
<script src="/app.js"></script>`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    plugins: [
      {
        name: 'pane-cycle',
        enforce: 'pre',
        resolveId: (id, importer) => (id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null),
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The pane cycle did not bundle');
  return chunk.code;
}

describe.skipIf(!browserInstalled)('F6 moves between the editor’s panes', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext()).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js' ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script }) : route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE })
    );
    await page.goto(`${SITE}/`);
  });
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const focused = () => page.evaluate<string>(`document.activeElement?.id ?? ''`);
  const walk = async (key: string, n: number) => {
    const seen: string[] = [];
    for (let i = 0; i < n; i++) {
      await page.keyboard.press(key);
      seen.push(await focused());
    }
    return seen;
  };

  it('goes forward through the four panes and round again, starting from outside them', async () => {
    await page.locator('#status').focus();
    // The toolbar's Page menu, the rail's one Tab stop, the canvas and the dock tab.
    expect(await walk('F6', 5)).toEqual(['page', 'rail-layers', 'canvas', 'tab-inspect', 'page']);
  });

  it('goes back with Shift+F6, starting at the last pane', async () => {
    await page.locator('#status').focus();
    expect(await walk('Shift+F6', 5)).toEqual(['tab-inspect', 'canvas', 'rail-layers', 'page', 'tab-inspect']);
  });

  it('counts a mode band as the toolbar, and the sidebar as the rail’s pane', async () => {
    await page.locator('#done').focus();
    expect(await walk('F6', 1)).toEqual(['rail-layers']);
    await page.locator('#search').focus();
    expect(await walk('F6', 1)).toEqual(['canvas']);
  });

  it('comes back to where focus was in a pane', async () => {
    await page.locator('#search').focus();
    await page.locator('#chat').focus();
    expect(await walk('F6', 3)).toEqual(['page', 'search', 'canvas']);
    expect(await walk('F6', 1)).toEqual(['chat']);
  });

  it('passes over a closed right panel and a hidden sidebar, keeping the rail', async () => {
    await page.evaluate(`document.getElementById('editor-dock').style.display = 'none'; document.getElementById('editor-sidebar').style.display = 'none'`);
    await page.locator('#page').focus();
    expect(await walk('F6', 3)).toEqual(['rail-layers', 'canvas', 'page']);
  });

  it('lands in the post writer while it covers the canvas, never on the inert canvas under it', async () => {
    await page.locator('#canvas').focus();
    await page.evaluate(`document.querySelector('.canvas-holder').inert = true; document.querySelector('.post-writer-holder').hidden = false`);
    await page.locator('#row').focus();
    expect(await walk('F6', 1)).toEqual(['writer']);
    await page.evaluate(`document.querySelector('.post-writer-holder').hidden = true; document.querySelector('.seo-view-holder').hidden = false`);
    await page.locator('#row').focus();
    expect(await walk('F6', 1)).toEqual(['seo']);
  });

  it('lands on the post writer itself when it has nothing to focus (no post open)', async () => {
    await page.evaluate(`document.getElementById('writer').remove(); document.querySelector('.canvas-holder').inert = true; document.querySelector('.post-writer-holder').hidden = false`);
    await page.locator('#row').focus();
    expect(await walk('F6', 2)).toEqual(['writer-view', 'tab-inspect']);
    // A post opened in it since: F6 lands on its text, not on the view it landed on before.
    await page.evaluate(`const t = document.createElement('textarea'); t.id = 'writer'; document.querySelector('.post-writer-holder').append(t)`);
    expect(await walk('Shift+F6', 1)).toEqual(['writer']);
  });

  it('falls back to the Project menu with no Page menu, then to the first toolbar control (#2888)', async () => {
    // The SEO view or Content names itself where the Page menu was, as text.
    await page.evaluate(`document.getElementById('page').outerHTML = '<span class="toolbar-page">SEO</span>'`);
    await page.locator('#status').focus();
    expect(await walk('F6', 1)).toEqual(['project']);
    // A guest's project is named, not a menu.
    await page.evaluate(`document.getElementById('project').outerHTML = '<span class="toolbar-project">Site</span>'`);
    await page.locator('#status').focus();
    expect(await walk('F6', 1)).toEqual(['sidebar-toggle']);
  });

  it('passes over a pane whose stop will not take focus', async () => {
    await page.evaluate(`document.getElementById('tab-inspect').disabled = true; document.getElementById('chat').disabled = true`);
    await page.locator('#canvas').focus();
    expect(await walk('F6', 1)).toEqual(['page']);
  });

  it('moves out of the page frame to the next pane, or the one before', async () => {
    // With the frame focused the editor never sees the key; the main process's forwarded copy runs the cycle.
    await page.locator('#frame').focus();
    expect(await focused()).toBe('frame');
    await page.evaluate(`window.cyclePane(1)`);
    expect(await focused()).toBe('tab-inspect');
    await page.locator('#frame').focus();
    await page.evaluate(`window.cyclePane(-1)`);
    expect(await focused()).toBe('rail-layers');
  });

  it('works from a field, and from a control that keeps its keys', async () => {
    await page.evaluate(`document.getElementById('search').addEventListener('keydown', (e) => e.stopPropagation())`);
    await page.locator('#search').focus();
    expect(await walk('F6', 1)).toEqual(['canvas']);
  });

  it('does nothing outside the editor', async () => {
    await page.evaluate(`document.querySelector('.editor').inert = true`);
    expect(await page.evaluate<boolean>(`window.cyclePane(1)`)).toBe(false);
  });
});
