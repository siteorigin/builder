/**
 * The toolbar's Notes (#770) in a real browser, with the app's own styles: the count of open notes, the checklist,
 * a note pinned where the editor is, resolving one, and a note taking the editor to its page and element.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import type { EditOperation } from '@shared/ops';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://notes-popover.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  `import ${renderer('styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { NotesControl } from ${renderer('panels/NotesPopover')};`,
  `import { useStore } from ${renderer('store')};`,
  'window.__store = useStore;',
  'const state = window.__project;',
  "flushSync(() => useStore.setState({ screen: 'editor', mode: 'edit', pageId: state.site.homePageId, snapshot: { state, revision: 1, workspaceKey: 'w1', conflicts: [], recentExports: [], diagnostics: [] }, notes: { ...window.__notes, opening: 'w1' } }));",
  "flushSync(() => createRoot(document.getElementById('root')).render(h('header', { className: 'toolbar' }, h(NotesControl))));"
].join('\n');

/** The preload bridge: the notes calls are recorded and answered by the page's `__answer`; everything else answers nothing. */
const BRIDGE = `
  window.__calls = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path.startsWith('notes.')) {
        window.__calls.push([path, ...args]);
        return Promise.resolve(window.__answer(path, args));
      }
      if (path.startsWith('ai.')) window.__calls.push([path]);
      return any('');
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<{ script: string; styles: string }> {
  const out = (await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: Object.fromEntries(['shared', 'engine', 'generator', 'catalogue', 'agent', 'runtime'].map((n) => [`@${n}`, resolve('src', n)])) },
    define: { 'process.env.NODE_ENV': '"development"' },
    plugins: [{ name: 'notes-popover', enforce: 'pre', resolveId: (id) => (id === '\0entry' ? id : null), load: (id) => (id === '\0entry' ? ENTRY : null) }],
    build: { write: false, minify: false, cssCodeSplit: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = (Array.isArray(out) ? out[0] : out).output;
  const chunk = files.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('the Notes popover did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

describe.skipIf(!browserInstalled)('the toolbar’s Notes (#770)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let page: Page;
  let errors: string[];
  const state = createStarterState('business', 'Test Studio', false);
  const home = state.site.homePageId;
  const other = Object.keys(state.pages).find((id) => id !== home)!;
  const node = Object.keys(state.pages[other].nodes)[0];
  const target = { owner: { kind: 'page', id: other }, instancePath: [], nodeId: node };
  // The page the note is on no longer shows the shared header its element is in.
  state.pages[other].showHeader = false;
  const header = { owner: { kind: 'shell', id: 'header' }, instancePath: [], nodeId: Object.keys(state.site.shell.header.nodes)[0] };
  // A blog, for notes a guest left on one of its posts and on its index (#2186).
  state.collections = applyOperations(state, [
    { type: 'collection.create', collectionId: 'posts' },
    { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'New kiln', publishedAt: '2026-04-01', draft: false, body: ['New kiln.'] }
  ] as EditOperation[]).state.collections;
  const notes = {
    notes: [
      { id: 'n1', text: 'Swap this hero photo', authorName: 'Ann', authorRole: 'viewer', createdAt: Date.now() - 5 * 60_000, pageId: other, target, viewportWidth: 390, resolved: false },
      { id: 'n5', text: 'Fix the menu', authorName: 'Ann', authorRole: 'viewer', createdAt: Date.now() - 60_000, pageId: other, target: header, resolved: true },
      { id: 'n2', text: 'Fixed the price', authorName: 'Bo', authorRole: 'collaborator', createdAt: Date.now() - 60_000, pageId: home, target: null, viewportWidth: 4000, resolved: true }
    ],
    guestNotes: true
  };

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  afterEach(async () => {
    await page.context().close();
    expect(errors).toEqual([]);
  });

  const open = async () => {
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' })).newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    const project = JSON.stringify(state).replace(/</g, '\\u003c');
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__project = ${project}; window.__notes = ${JSON.stringify(notes)};
          window.__answer = (path, args) => {
            if (path === 'notes.add') return { ok: true, notes: { notes: [{ id: 'n3', text: args[1].text, authorName: 'Host', authorRole: 'host', createdAt: Date.now(), pageId: args[1].pageId, target: args[1].target, resolved: false }, ...window.__notes.notes], guestNotes: true } };
            if (path === 'notes.resolve') return { ok: true, notes: { notes: window.__notes.notes.map((n) => (n.id === args[1] ? { ...n, resolved: args[2] } : n)), guestNotes: true } };
            return { ok: true };
          };</script><script src="/app.js"></script>`
      });
    });
    await page.goto(`${SITE}/`);
    await page.locator('.notes-btn').waitFor();
  };

  it('shows how many notes are open, lists them, and pins a new one where the editor is', async () => {
    await open();
    expect(await page.getAttribute('.notes-btn', 'aria-label')).toBe('Notes: 1 open');
    expect(await page.textContent('.notes-badge')).toBe('1');
    await page.click('.notes-btn');
    await page.locator('.notes-popover').waitFor();
    expect(await page.locator('.notes-list[aria-label="Open notes"] .notes-row').count()).toBe(1);
    expect(await page.textContent('.notes-list[aria-label="Open notes"] .notes-body')).toBe('Swap this hero photo');
    expect(await page.textContent('.notes-list[aria-label="Open notes"] .notes-meta')).toMatch(/^Ann · 5 min ago · .+ on .+ · Phone, 390 px$/);
    expect(await page.textContent('.notes-done summary')).toBe('Resolved (2)');
    // Pinned to the page shown, since nothing on it is selected.
    expect(await page.textContent('.notes-where')).toBe(`On ${state.pages[home].title}`);
    await page.fill('.notes-form textarea', 'Confirm the pricing copy');
    expect(await page.textContent('.notes-count')).toBe('24/280');
    await page.keyboard.press('Enter');
    await page.locator('.notes-list[aria-label="Open notes"] .notes-row').nth(1).waitFor();
    // Written at the canvas's width (#2188).
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([['notes.add', 'w1', { text: 'Confirm the pricing copy', pageId: home, target: null, viewportWidth: 1280 }]]);
    expect(await page.inputValue('.notes-form textarea')).toBe('');
    expect(await page.textContent('.notes-badge')).toBe('2');
  });

  it('resolves a note, and takes the editor to a note’s page with its element selected', async () => {
    await open();
    await page.click('.notes-btn');
    await page.locator('.notes-popover').waitFor();
    // The box follows the host's answer: the note moves to Resolved once it is kept.
    await page.click('.notes-list[aria-label="Open notes"] input[type="checkbox"]');
    await page.locator('.notes-list[aria-label="Open notes"] .notes-empty').waitFor();
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([['notes.resolve', 'w1', 'n1', true]]);
    // A resolved note still goes where it is about.
    await page.click('.notes-done summary');
    await page.click('.notes-done .notes-jump >> text=Swap this hero photo');
    expect(await page.locator('.notes-popover').count()).toBe(0);
    // At the width it was written at (#2188).
    const at = await page.evaluate<{ pageId: string; selection: unknown; viewport: number }>('(() => { const s = window.__store.getState(); return { pageId: s.pageId, selection: s.selection, viewport: s.viewport }; })()');
    expect(at).toEqual({ pageId: other, selection: target, viewport: 390 });
    // A width the canvas cannot show is said, and the canvas stays as it is.
    await page.click('.notes-btn');
    await page.click('.notes-done summary');
    expect(await page.textContent('.notes-done .notes-row:has-text("Fixed the price") .notes-meta')).toContain('· 4000 px');
    await page.click('.notes-done .notes-jump >> text=Fixed the price');
    expect(await page.evaluate('window.__store.getState().viewport')).toBe(390);
  });

  it('opens the post a guest left a note on in the preview, and the collection’s index for a note on it (#2186)', async () => {
    await open();
    const name = state.collections.posts.settings.name;
    const guestNote = (id: string, text: string, place: Record<string, string | number>) => ({ id, text, authorName: 'Ann', authorRole: 'viewer', createdAt: Date.now(), target: null, resolved: false, ...place });
    const both = [guestNote('n7', 'Brighter photo', { collectionId: 'posts', entryId: 'en_kiln', viewportWidth: 834 }), guestNote('n8', 'Fewer posts per page', { collectionId: 'posts', viewportWidth: 390 })];
    await page.evaluate(`window.__store.setState({ notes: { notes: ${JSON.stringify(both)}, guestNotes: true, opening: 'w1' } })`);
    await page.click('.notes-btn');
    expect(await page.textContent('.notes-row:has-text("Brighter photo") .notes-meta')).toContain(`New kiln in ${name}`);
    expect(await page.textContent('.notes-row:has-text("Fewer posts per page") .notes-meta')).toContain(`${name} index`);
    // One whose entry has gone says so.
    await page.evaluate(`window.__store.setState({ notes: { notes: ${JSON.stringify([...both, guestNote('n9', 'Old post', { collectionId: 'posts', entryId: 'en_gone' })])}, guestNotes: true, opening: 'w1' } })`);
    expect(await page.textContent('.notes-row:has-text("Old post") .notes-meta')).toContain(`An entry since deleted from ${name}`);
    expect(await page.locator('.notes-row:has-text("Old post") .notes-ai').count()).toBe(0);
    // Fix with AI asks about the post; no request is about an index.
    expect(await page.locator('.notes-row:has-text("Brighter photo") .notes-ai').count()).toBe(1);
    expect(await page.locator('.notes-row:has-text("Fewer posts per page") .notes-ai').count()).toBe(0);
    await page.click('.notes-jump >> text=Brighter photo');
    const read = '(() => { const s = window.__store.getState(); return { mode: s.mode, leftTab: s.leftTab, post: s.post, postView: s.postView, toasts: s.toasts.map((t) => t.text) }; })()';
    await page.waitForFunction(`${read}.postView === 'preview'`);
    expect(await page.evaluate(read)).toMatchObject({ mode: 'preview', leftTab: 'posts', post: { collectionId: 'posts', entryId: 'en_kiln' }, postView: 'preview' });
    // At the width it was written at (#2188).
    expect(await page.evaluate('window.__store.getState().viewport')).toBe(834);
    // The test has no canvas: the post's address is asked of a preview still starting.
    await page.waitForFunction(`${read}.toasts.some((t) => t.includes('post opens in it once it is ready'))`);

    await page.evaluate(`window.__store.setState({ mode: 'edit', post: null, postView: 'write', leftTab: 'pages', toasts: [] })`);
    await page.click('.notes-btn');
    await page.click('.notes-jump >> text=Fewer posts per page');
    // The test has no canvas, so the index is asked of a preview still starting.
    await page.waitForFunction(`${read}.toasts.some((t) => t.includes('index opens in it once it is ready'))`);
    expect(await page.evaluate(read)).toMatchObject({ mode: 'preview', post: null });
    expect(await page.evaluate('window.__store.getState().viewport')).toBe(390);
  });

  it('opens the page alone, and says so, for an element its page no longer shows', async () => {
    await open();
    await page.click('.notes-btn');
    await page.click('.notes-done summary');
    expect(await page.textContent('.notes-done .notes-row >> nth=0 >> .notes-meta')).toContain('(element since removed)');
    await page.click('.notes-done .notes-jump >> text=Fix the menu');
    const at = await page.evaluate<{ pageId: string; selection: unknown; toasts: string[] }>('(() => { const s = window.__store.getState(); return { pageId: s.pageId, selection: s.selection, toasts: s.toasts.map((t) => t.text) }; })()');
    expect(at).toMatchObject({ pageId: other, selection: null });
    expect(at.toasts).toContain('What that note was pinned to is no longer on the page.');
  });

  it('offers Fix with AI on an open note, which puts a request about it in the AI message box without sending it (#2000)', async () => {
    await open();
    await page.evaluate(`window.__store.setState({ conversation: { id: 'c1', title: '', messages: [] } })`);
    await page.click('.notes-btn');
    await page.locator('.notes-popover').waitFor();
    // Only the open note offers it.
    expect(await page.locator('.notes-list[aria-label="Open notes"] .notes-ai').count()).toBe(1);
    expect(await page.locator('.notes-done .notes-ai').count()).toBe(0);
    expect(await page.getAttribute('.notes-ai', 'aria-label')).toBe('Fix with AI');
    await page.click('.notes-ai');
    expect(await page.locator('.notes-popover').count()).toBe(0);
    const after = await page.evaluate<{ drafts: string; tab: string; pageId: string; selection: unknown }>('(() => { const s = window.__store.getState(); return { drafts: JSON.stringify(s.chatDrafts), tab: s.rightTab, pageId: s.pageId, selection: s.selection }; })()');
    expect(after).toMatchObject({ tab: 'chat', pageId: other, selection: target });
    expect(after.drafts).toContain('Address pinned feedback note ID n1.');
    expect(after.drafts).toContain('Feedback note from Ann (viewer), pinned on [the ');
    expect(after.drafts).toContain(': “Swap this hero photo”');
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([]);
  });

  it('keeps a guest’s unsent note while the host pauses notes, and sends it once they are back (#1508)', async () => {
    await open();
    await page.evaluate(`window.__store.setState({ remote: { phase: 'admitted', joinId: 'j1', role: 'viewer' }, snapshot: { ...window.__store.getState().snapshot, workspaceKey: 'remote:j1' }, notes: { ...window.__notes, guestNotes: true, opening: 'remote:j1' } })`);
    await page.click('.notes-btn');
    await page.fill('.notes-form textarea', 'Swap the banner');
    const pause = (on: boolean) => page.evaluate(`window.__store.setState({ notes: { ...window.__store.getState().notes, guestNotes: ${on} } })`);
    await pause(false);
    await page.getByText('The host has turned off notes from guests.').waitFor();
    expect(await page.inputValue('.notes-form textarea')).toBe('Swap the banner');
    expect(await page.isDisabled('.notes-form button[type="submit"]')).toBe(true);
    expect(await page.getAttribute('.notes-form textarea', 'readonly')).not.toBeNull();
    await page.locator('.notes-form textarea').press('Enter');
    expect(await page.evaluate<unknown[]>('window.__calls')).toEqual([]);
    await pause(true);
    expect(await page.inputValue('.notes-form textarea')).toBe('Swap the banner');
    expect(await page.isDisabled('.notes-form button[type="submit"]')).toBe(false);
    await page.click('.notes-form button[type="submit"]');
    await page.waitForFunction('window.__calls.length === 1');
    expect(((await page.evaluate<unknown[][]>('window.__calls'))[0][2] as { text: string }).text).toBe('Swap the banner');
  });
});
