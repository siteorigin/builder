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
    <div class="toolbar-start"><button class="toolbar-mark" id="mark">App</button><button class="toolbar-project" id="project">Site</button><button class="toolbar-page" id="page">Home</button></div>
    <div class="toolbar-center"><button id="width">Desktop</button></div>
  </header>
  <div class="mode-band" role="region"><button id="done">Done editing</button></div>
  <div class="workspace">
    <div class="rail" role="toolbar"><button data-rail="pages" tabindex="-1" id="rail-pages">Pages</button><button data-rail="layers" tabindex="0" id="rail-layers">Layers</button></div>
    <aside id="editor-sidebar"><input id="search" aria-label="Search"><button id="row">About</button></aside>
    <div class="seam left" role="separator" tabindex="0" id="seam-left" aria-label="Resize sidebar"></div>
    <div class="canvas-holder"><main class="canvas" tabindex="-1" id="canvas" aria-label="Website preview"><iframe id="frame" srcdoc="<input>"></iframe></main></div>
    <div class="post-writer-holder" tabindex="-1" id="writer-view" hidden><textarea id="writer" aria-label="Post"></textarea></div>
    <div class="seo-view-holder" tabindex="-1" hidden><button id="seo">Overview</button></div>
    <div class="seam right" role="separator" tabindex="0" id="seam-right" aria-label="Resize right panel"></div>
    <aside id="editor-dock"><div id="dock-panel-inspect" class="dock-panel" role="region" aria-label="Inspector"><div class="insp-head"><h3 tabindex="-1" id="insp-title">Home</h3><button id="insp-more">More actions</button></div><input id="field" aria-label="Heading"></div><div id="dock-panel-styles" class="dock-panel" role="region" aria-label="Site styles" hidden><button id="styles-jump">Colors</button></div></aside>
    <aside id="editor-ai"><div class="ai-column-head"><h2 class="ai-column-title" tabindex="-1" id="ai-title">AI</h2><button id="ai-notes">Working notes</button></div><div class="ai-column-body"><div class="composer"><textarea id="chat" aria-label="Message"></textarea></div></div></aside>
    <div class="rail rail-right" role="toolbar"><button data-rail="ai" tabindex="-1" id="rail-ai">AI</button><button data-rail="inspect" tabindex="0" id="rail-inspect">Inspector</button></div>
  </div>
  <footer class="status-bar"><button id="status">Saved</button></footer>
</div>
<div class="toasts">
  <div class="toast-group" role="status"><div class="toast"><span>Page renamed</span><button id="undo">Undo</button><button class="toast-dismiss" id="dismiss">Dismiss</button></div></div>
  <div class="toast held" tabindex="-1" id="saving" hidden><span>Saving your edit</span></div>
  <div class="toast held" tabindex="-1" id="held" hidden><button class="btn" id="held-discard">Discard</button><button class="btn btn-primary" id="held-apply">Apply my edit</button></div>
  <div class="toast rename-offer" role="group" id="offer" hidden><ul><li><label><input type="checkbox" id="offer-tick" checked>Footer link</label></li></ul><button class="btn btn-primary" id="offer-update">Update label</button><button class="btn" id="offer-keep">Keep as they are</button></div>
  <div class="toast live-request" role="group" id="request" hidden><button class="btn btn-primary" id="request-let-in">Let in</button><button class="btn" id="request-decline">Decline</button></div>
</div>
<script src="/app.js"></script>`;

async function bundle(): Promise<string> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    plugins: [
      {
        name: 'pane-cycle',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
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
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE })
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

  it('goes forward through the six panes and round again, starting from outside them', async () => {
    await page.locator('#status').focus();
    // The toolbar's Page menu, the rail's one Tab stop, the canvas, the right panel's first control, the AI column's
    // message box (#2895) and the right rail's one Tab stop (#2965).
    expect(await walk('F6', 7)).toEqual(['page', 'rail-layers', 'canvas', 'insp-more', 'chat', 'rail-inspect', 'page']);
  });

  it('moves on from a resize handle to the pane after it, and back to the pane before it (#4153)', async () => {
    await page.locator('#seam-left').focus();
    expect(await walk('F6', 1)).toEqual(['canvas']);
    await page.locator('#seam-left').focus();
    expect(await walk('Shift+F6', 1)).toEqual(['rail-layers']);
    await page.locator('#seam-right').focus();
    expect(await walk('F6', 1)).toEqual(['insp-more']);
    await page.locator('#seam-right').focus();
    expect(await walk('Shift+F6', 1)).toEqual(['canvas']);
  });

  it('goes back with Shift+F6, starting at the last pane', async () => {
    await page.locator('#status').focus();
    expect(await walk('Shift+F6', 7)).toEqual(['rail-inspect', 'chat', 'insp-more', 'canvas', 'rail-layers', 'page', 'rail-inspect']);
  });

  it('visits the right rail as its own pane, apart from the left rail and the sidebar (#2965)', async () => {
    await page.locator('#rail-ai').focus();
    expect(await walk('F6', 1)).toEqual(['page']);
    await page.locator('#rail-layers').focus();
    expect(await walk('F6', 1)).toEqual(['canvas']);
    // Still there with both right-side panels closed, on the button focus last left in it.
    await page.evaluate(
      `document.getElementById('editor-dock').style.display = 'none'; document.getElementById('editor-ai').style.display = 'none'`
    );
    await page.locator('#canvas').focus();
    expect(await walk('F6', 1)).toEqual(['rail-ai']);
  });

  it('lands on the right panel’s shown view, never on one hidden behind it', async () => {
    await page.evaluate(
      `document.getElementById('dock-panel-inspect').hidden = true; document.getElementById('dock-panel-styles').hidden = false`
    );
    await page.locator('#canvas').focus();
    expect(await walk('F6', 1)).toEqual(['styles-jump']);
  });

  it('visits the AI column as its own pane: its message box, else its first stop, and passes over it while hidden (#2895)', async () => {
    await page.locator('#field').focus();
    expect(await walk('F6', 1)).toEqual(['chat']);
    await page.evaluate(`document.querySelector('#editor-ai .composer').remove()`);
    await page.locator('#field').focus();
    expect(await walk('F6', 1)).toEqual(['ai-notes']);
    await page.evaluate(`document.getElementById('editor-ai').style.display = 'none'`);
    await page.locator('#field').focus();
    expect(await walk('F6', 1)).toEqual(['rail-inspect']);
    expect(await walk('Shift+F6', 1)).toEqual(['field']);
  });

  it('counts a mode band as the toolbar, and the sidebar as the rail’s pane', async () => {
    await page.locator('#done').focus();
    expect(await walk('F6', 1)).toEqual(['rail-layers']);
    await page.locator('#search').focus();
    expect(await walk('F6', 1)).toEqual(['canvas']);
  });

  it('comes back to where focus was in a pane', async () => {
    await page.locator('#search').focus();
    await page.locator('#field').focus();
    await page.locator('#ai-notes').focus();
    expect(await walk('F6', 5)).toEqual(['rail-inspect', 'page', 'search', 'canvas', 'field']);
    expect(await walk('F6', 1)).toEqual(['ai-notes']);
  });

  it('comes back to the Edit canvas itself, whatever in it had focus, so one Tab reaches the selection’s toolbar (#4151)', async () => {
    // A control of the canvas's own (the selection's toolbar) had focus last.
    await page.evaluate(
      `document.getElementById('canvas').insertAdjacentHTML('afterbegin', '<div class="ov-chip"><button id="chip-edit">Edit text</button></div>')`
    );
    await page.locator('#chip-edit').focus();
    expect(await walk('F6', 1)).toEqual(['insp-more']);
    // Elsewhere (Preview, a view over it) it is come back to as any pane is.
    expect(await walk('Shift+F6', 1)).toEqual(['chip-edit']);
    // While editing, the canvas carries its keys: F6 lands on it, not on the control remembered.
    await page.evaluate(`document.getElementById('canvas').dataset.keys = 'selection'`);
    expect(await walk('F6', 1)).toEqual(['insp-more']);
    expect(await walk('Shift+F6', 1)).toEqual(['canvas']);
  });

  it('passes over a closed right panel, a hidden AI column and a hidden sidebar, keeping the rails', async () => {
    await page.evaluate(
      `document.getElementById('editor-dock').style.display = 'none'; document.getElementById('editor-ai').style.display = 'none'; document.getElementById('editor-sidebar').style.display = 'none'`
    );
    await page.locator('#page').focus();
    expect(await walk('F6', 4)).toEqual(['rail-layers', 'canvas', 'rail-inspect', 'page']);
  });

  it('lands in the post writer while it covers the canvas, never on the inert canvas under it', async () => {
    await page.locator('#canvas').focus();
    await page.evaluate(
      `document.querySelector('.canvas-holder').inert = true; document.querySelector('.post-writer-holder').hidden = false`
    );
    await page.locator('#row').focus();
    expect(await walk('F6', 1)).toEqual(['writer']);
    await page.evaluate(
      `document.querySelector('.post-writer-holder').hidden = true; document.querySelector('.seo-view-holder').hidden = false`
    );
    await page.locator('#row').focus();
    expect(await walk('F6', 1)).toEqual(['seo']);
  });

  it('lands on the post writer itself when it has nothing to focus (no post open)', async () => {
    await page.evaluate(
      `document.getElementById('writer').remove(); document.querySelector('.canvas-holder').inert = true; document.querySelector('.post-writer-holder').hidden = false`
    );
    await page.locator('#row').focus();
    expect(await walk('F6', 2)).toEqual(['writer-view', 'insp-more']);
    // A post opened in it since: F6 lands on its text, not on the view it landed on before.
    await page.evaluate(
      `const t = document.createElement('textarea'); t.id = 'writer'; document.querySelector('.post-writer-holder').append(t)`
    );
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
    expect(await walk('F6', 1)).toEqual(['mark']);
  });

  it('passes over a pane whose stop will not take focus, and lands on the right panel’s or the AI column’s heading when it has no control', async () => {
    await page.evaluate(
      `for (const id of ['insp-more', 'styles-jump', 'field', 'chat', 'ai-notes', 'rail-ai', 'rail-inspect']) document.getElementById(id).disabled = true`
    );
    await page.locator('#canvas').focus();
    expect(await walk('F6', 3)).toEqual(['insp-title', 'ai-title', 'page']);
  });

  it('visits the right panel’s line saying there is nothing to inspect when it has neither a control nor a heading', async () => {
    await page.evaluate(
      `document.getElementById('dock-panel-inspect').innerHTML = '<p class="insp-workspace-note" tabindex="-1" id="insp-note">Nothing to inspect in the SEO view.</p>'`
    );
    await page.locator('#canvas').focus();
    expect(await walk('F6', 1)).toEqual(['insp-note']);
  });

  it('moves out of the page frame to the next pane, or the one before', async () => {
    // With the frame focused the editor never sees the key; the main process's forwarded copy runs the cycle.
    await page.locator('#frame').focus();
    expect(await focused()).toBe('frame');
    await page.evaluate(`window.cyclePane(1)`);
    expect(await focused()).toBe('insp-more');
    await page.locator('#frame').focus();
    await page.evaluate(`window.cyclePane(-1)`);
    expect(await focused()).toBe('rail-layers');
  });

  it('works from a field, and from a control that keeps its keys', async () => {
    await page.evaluate(`document.getElementById('search').addEventListener('keydown', (e) => e.stopPropagation())`);
    await page.locator('#search').focus();
    expect(await walk('F6', 1)).toEqual(['canvas']);
  });

  it('visits a notice that waits for an answer as one stop after the right rail, on its expected answer (#4150)', async () => {
    // Without one, status notices are never a stop.
    await page.locator('#rail-inspect').focus();
    expect(await walk('F6', 1)).toEqual(['page']);
    await page.evaluate(`document.getElementById('offer').hidden = false`);
    await page.locator('#rail-inspect').focus();
    expect(await walk('F6', 2)).toEqual(['offer-update', 'page']);
    // Back from the toolbar, and from outside every pane, the notice is the last stop.
    expect(await walk('Shift+F6', 2)).toEqual(['offer-update', 'rail-inspect']);
    await page.locator('#status').focus();
    expect(await walk('Shift+F6', 1)).toEqual(['offer-update']);
    // From the notice F6 goes on from the place focus left in each pane.
    await page.locator('#field').focus();
    expect(await walk('F6', 4)).toEqual(['chat', 'rail-inspect', 'offer-update', 'page']);
  });

  it('lands on a notice’s first answer when its expected one is unavailable, comes back where focus was in it, and passes over it once it goes (#4150)', async () => {
    await page.evaluate(`document.getElementById('offer').hidden = false; document.getElementById('offer-update').disabled = true`);
    await page.locator('#rail-inspect').focus();
    expect(await walk('F6', 1)).toEqual(['offer-keep']);
    await page.evaluate(`document.getElementById('offer-update').disabled = false`);
    await page.locator('#offer-tick').focus();
    await page.locator('#rail-inspect').focus();
    expect(await walk('F6', 1)).toEqual(['offer-tick']);
    // Gone: answered, or put away.
    await page.evaluate(`document.getElementById('offer').hidden = true`);
    await page.locator('#rail-inspect').focus();
    expect(await walk('F6', 1)).toEqual(['page']);
    // An edit being saved, with nothing to press, is passed over for the decision after it, even with focus left on it.
    await page.evaluate(`document.getElementById('offer-tick').disabled = true`);
    await page.evaluate(`document.getElementById('saving').hidden = false; document.getElementById('offer').hidden = false`);
    await page.locator('#saving').focus();
    await page.locator('#rail-inspect').focus();
    expect(await walk('F6', 1)).toEqual(['offer-update']);
    await page.evaluate(`document.getElementById('offer').hidden = true`);
    await page.locator('#rail-inspect').focus();
    expect(await walk('F6', 1)).toEqual(['page']);
    // Another decision showing instead: the stop is that one.
    await page.evaluate(`document.getElementById('request').hidden = false`);
    await page.locator('#rail-inspect').focus();
    expect(await walk('F6', 1)).toEqual(['request-let-in']);
    // An edit held back instead: its expected answer, though Discard comes first.
    await page.evaluate(`document.getElementById('request').hidden = true; document.getElementById('held').hidden = false`);
    await page.locator('#rail-inspect').focus();
    expect(await walk('F6', 1)).toEqual(['held-apply']);
  });

  it('does nothing outside the editor', async () => {
    await page.evaluate(`document.querySelector('.editor').inert = true`);
    expect(await page.evaluate<boolean>(`window.cyclePane(1)`)).toBe(false);
  });
});
