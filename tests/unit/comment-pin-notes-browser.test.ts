/**
 * A comment pin saved to Notes & tasks (#5313) in a real browser, with the app's own styles: with no AI provider
 * connected, the pin's editor offers Save as note first; the pin becomes a note on its element at its width, leaves the
 * canvas, and shows in Notes & tasks, whose row takes the editor back to that element. With a provider, Done is the
 * editor's primary again and Send to AI stays.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { NO_COMMENT_PINS } from '@shared/comment-pins';
import type { ElementRef } from '@shared/types';
import { pinKey, withNewPin, withPinDraft } from '../../src/renderer/src/lib/comment-pin-state';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://comment-pin-notes.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { NotesControl } from ${renderer('panels/NotesPopover')};`,
  `import { CommentPinLayer, CommentPinBar } from ${renderer('components/CommentPins')};`,
  `import { useStore, setOverlay } from ${renderer('store')};`,
  'window.__store = useStore;',
  'const state = window.__project;',
  'setOverlay({ marks: window.__marks });',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', rightTab: 'inspect', pageId: state.site.homePageId, viewport: 834, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] }, notes: { notes: [], guestNotes: false, opening: 'w1' }, providers: window.__providers, commentMode: { workspaceKey: 'w1' }, commentPins: window.__pins, openPin: window.__pins.pins[0].id }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', null, h('header', { className: 'toolbar', style: { display: 'flex', alignItems: 'center', justifyContent: 'center', height: 52 } }, h(NotesControl)), h('div', { style: { position: 'relative', width: 1000, height: 600 } }, h(CommentPinLayer, { z: 1, width: 1000, height: 600 })), h(CommentPinBar))));"
].join('\n');

/** The preload bridge: `notes.add` is recorded and keeps the note as main would; `ai.` calls are recorded; the rest answers nothing. */
const BRIDGE = `
  window.__calls = [];
  window.__kept = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'notes.add') {
        window.__calls.push([path, ...args]);
        // Held until the test lets main answer, as a slow write would be.
        if (window.__hold) return new Promise((resolve) => (window.__release = (answer) => resolve(answer)));
        if (window.__refuse) return Promise.resolve({ ok: false, message: window.__refuse });
        const note = { id: 'n' + (window.__kept.length + 1), authorName: 'Host', authorRole: 'host', createdAt: Date.now(), resolved: false, ...args[1] };
        window.__kept = [note, ...window.__kept];
        return Promise.resolve({ ok: true, notes: { notes: window.__kept, guestNotes: false } });
      }
      if (path.startsWith('ai.') || path.startsWith('notes.')) window.__calls.push([path]);
      return any('');
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: Object.fromEntries(
        ['shared', 'engine', 'generator', 'pipeline', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])
      )
    },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [
      {
        name: 'comment-pin-notes',
        enforce: 'pre',
        resolveId: (id) => (id === '\0entry' ? id : null),
        load: (id) => (id === '\0entry' ? ENTRY : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      cssCodeSplit: false,
      rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the comment pins did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const provider = (configured: boolean) => ({
  id: 'openai',
  label: 'OpenAI',
  configured,
  source: configured ? 'stored' : null,
  storage: 'local-file',
  models: []
});

describe.skipIf(!browserInstalled)('a comment pin saved to Notes & tasks (#5313)', { timeout: 120_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page | null = null;
  let errors: string[] = [];
  const project = createStarterState('business', 'Test Studio', false);
  const home = project.site.homePageId;
  const target: ElementRef = { owner: { kind: 'page', id: home }, instancePath: [], nodeId: project.pages[home].rootIds[0] };
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  /** One pin on the home page's first section, dropped at 834 px wide, saying `text` in its open editor. */
  const pinSaying = (text: string) => {
    const { state, pin } = withNewPin(
      NO_COMMENT_PINS,
      { pageId: home, target, label: 'Hero', offset: { x: 0.5, y: 0.5 }, point: { x: 40, y: 40 }, viewport: 834 },
      'pin_aaaaaaaa'
    );
    return { pins: withPinDraft(state, pin.id, { text, assetIds: [], crop: null }), key: pinKey(pin) };
  };

  beforeAll(async () => {
    built = await bundle();
    browser = await chromium.launch({ headless: true });
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page?.context().close();
    page = null;
    expect(errors).toEqual([]);
  });

  const open = async (configured: boolean, text = 'Make this heading shorter'): Promise<Page> => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    const p = await context.newPage();
    page = p;
    errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    const { pins, key } = pinSaying(text);
    await p.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${json(project)}; window.__pins = ${json(pins)}; window.__marks = ${json({ [key]: { x: 100, y: 100, width: 300, height: 120 } })}; window.__providers = ${json([provider(configured)])};</script><script src="/app.js"></script></body>`
      });
    });
    await p.goto(`${SITE}/`);
    await p.locator('.comment-pin-editor').waitFor();
    return p;
  };
  const save = (p: Page) => p.locator('.comment-pin-editor').getByRole('button', { name: 'Save as note' });
  const done = (p: Page) => p.locator('.comment-pin-editor').getByRole('button', { name: 'Done' });
  const store = <T>(p: Page, read: string) => p.evaluate<T>(`(() => { const s = window.__store.getState(); return ${read}; })()`);

  it('saves the pin as a note on its element with no AI provider, and Notes & tasks shows it and jumps to it', async () => {
    const p = await open(false);
    // No AI to send it to: Save as note is the editor's primary, and Done steps back.
    expect(await save(p).getAttribute('class')).toContain('btn-primary');
    expect(await done(p).getAttribute('class')).not.toContain('btn-primary');
    expect(await p.locator('.notes-btn').getAttribute('aria-label')).toBe('Notes & tasks, nothing open');

    await save(p).click();
    await expect.poll(() => store<number>(p, 's.commentPins.pins.length')).toBe(0);
    // One note, kept by main as the pin said it: on its element of its page, at the width it was dropped at.
    expect(await p.evaluate('window.__calls.filter((c) => c[0] === "notes.add")')).toEqual([
      ['notes.add', 'w1', { text: 'Make this heading shorter', pageId: home, target, viewportWidth: 834 }]
    ]);
    // Nothing went to the AI.
    expect(await p.evaluate('window.__calls.filter((c) => c[0].startsWith("ai."))')).toEqual([]);
    expect(await store(p, 's.chatRequest')).toBeNull();
    expect(await store(p, 's.openPin')).toBeNull();
    expect(await p.locator('.comment-pin-editor').count()).toBe(0);
    expect(await store(p, 's.toasts.map((t) => [t.text, t.action?.label])')).toEqual([['Saved to Notes & tasks.', 'Show notes']]);

    // The toast's Show notes opens Notes & tasks at the note, which Notes & tasks counts as open.
    await p.evaluate('window.__store.getState().toasts[0].action.run()');
    const row = p.locator('.notes-row:has-text("Make this heading shorter")');
    await row.waitFor();
    expect(await p.locator('.notes-btn').getAttribute('aria-label')).toBe('Notes & tasks, 1 note open');
    // Its row goes to its element, at its width.
    await p.evaluate('window.__store.setState({ viewport: 1280, selection: null })');
    await row.locator('.notes-jump').click();
    await expect.poll(() => store(p, 's.selection')).toEqual(target);
    expect(await store(p, 's.viewport')).toBe(834);
    expect(await store(p, 's.pageId')).toBe(home);
  });

  it('keeps the pin when it can’t be a note yet, or when main refuses it, to change and save again', async () => {
    const p = await open(false, 'x'.repeat(281));
    expect(await save(p).getAttribute('aria-disabled')).toBe('true');
    // Why, beside it, and said again when it is pressed.
    expect(await save(p).getAttribute('aria-description')).toBe(
      'A note says up to 280 characters, and this comment has 281. Shorten it first.'
    );
    await save(p).dispatchEvent('click');
    expect(await store(p, 's.toasts.map((t) => t.text)')).toEqual([
      'A note says up to 280 characters, and this comment has 281. Shorten it first.'
    ]);
    expect(await p.evaluate('window.__calls.filter((c) => c[0] === "notes.add").length')).toBe(0);
    expect(await store<number>(p, 's.commentPins.pins.length')).toBe(1);

    // Shortened and saved: while main keeps the note the pin holds still where it is, its editor closed, so nothing
    // changes it, sends it or saves it again meanwhile.
    await p.locator('.comment-pin-editor textarea').fill('Shorter');
    await p.evaluate('window.__hold = true');
    await save(p).click();
    await expect.poll(() => p.evaluate('window.__calls.filter((c) => c[0] === "notes.add").length')).toBe(1);
    expect(await p.locator('.comment-pin-editor').count()).toBe(0);
    expect(await store(p, 's.commentPins.pins.map((x) => [x.saved.text, x.draft ?? null])')).toEqual([['Shorter', null]]);
    await p.locator('.comment-pin').first().click();
    expect(await store(p, 's.openPin')).toBeNull();
    // Send leaves it to its note.
    await p
      .locator('.comment-pin-bar')
      .getByRole('button', { name: /^Send \d to AI$/ })
      .click();
    expect(await store(p, 's.chatRequest')).toBeNull();
    // Main refuses it (the project's notes are full): the pin stays as it was, its editor open again.
    await p.evaluate(`window.__release({ ok: false, message: 'A project keeps up to 200 notes.' })`);
    await expect.poll(() => store(p, 's.toasts.some((t) => t.text === "A project keeps up to 200 notes.")')).toBe(true);
    await p.locator('.comment-pin-editor').waitFor();
    expect(await p.locator('.comment-pin-editor textarea').inputValue()).toBe('Shorter');
    expect(await store(p, 's.commentPins.pins.map((x) => (x.draft ?? x.saved).text)')).toEqual(['Shorter']);
    expect(await store(p, 's.openPin')).toBe('pin_aaaaaaaa');
  });

  it('keeps Done the primary and Send to AI on the bar when a provider is connected', async () => {
    const p = await open(true);
    expect(await done(p).getAttribute('class')).toContain('btn-primary');
    expect(await save(p).getAttribute('class')).not.toContain('btn-primary');
    expect(
      await p
        .locator('.comment-pin-bar')
        .getByRole('button', { name: /^Send \d to AI$/ })
        .count()
    ).toBe(1);
  });
});
