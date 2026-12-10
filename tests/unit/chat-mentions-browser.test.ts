/**
 * Typing `@` in the AI chat composer opens a menu of the project's pages, sections, components, collections, entries
 * and assets (#1999): the arrows and Enter or Tab choose from it, a click does too, Escape puts it away without
 * touching the message, and the chosen item is written in as its token and sent with its IDs in the request's context,
 * while the box shows it by its name (#4187).
 * The real Chat panel and store run in a real browser over a fake preload bridge that records what it is asked.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChatContext } from '@shared/api';
import type { AssetRecord, ComponentDefinition, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { findTheme } from '@catalogue/index';
import { mentionToken } from '@shared/chat-mentions';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://chat-mentions.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { Chat } from ${src('renderer/src/panels/Chat')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  // The site's theme, for the design tokens an `@` can name (#4544).
  "import { registerPacks } from '@catalogue/index';",
  "const time = '2026-11-29T00:00:00.000Z';",
  'window.mount = (state, draft, theme) => {',
  '  registerPacks([theme]);',
  "  const settings = { ai: { provider: 'openai', models: { openai: 'gpt-a', anthropic: '', local: '' }, local: { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false, toolMode: 'native', contextWindow: null, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: true }, developerMode: false };",
  "  const providers = [{ id: 'openai', label: 'OpenAI', configured: true, source: 'stored', storage: 'local-file', models: [{ id: 'gpt-a', label: 'GPT A' }] }];",
  '  flushSync(() => useStore.setState({',
  "    screen: 'editor', snapshot: { workspaceKey: 'w', dir: '/project', state, revision: 1, history: { canUndo: false, canRedo: false, entries: [] } }, pageId: state.site.homePageId,",
  "    settings, providers, conversation: { id: 'c_m', title: 'Mentions', createdAt: time, messages: [] }, chatDrafts: draft ? { c_m: draft } : {},",
  "    runStatus: null, activeRunId: null, chatMode: 'edit', aiOpen: true",
  '  }));',
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(Chat)));",
  '};',
  "window.so = { draft: () => useStore.getState().chatDrafts[useStore.getState().conversation.id] ?? '', open: (id, draft) => useStore.setState({ conversation: { id, title: id, createdAt: time, messages: [] }, chatDrafts: { ...useStore.getState().chatDrafts, [id]: draft } }), project: (dir, projectId) => { const s = useStore.getState().snapshot; useStore.setState({ snapshot: { ...s, dir, state: { ...s.state, manifest: { ...s.state.manifest, projectId: projectId ?? s.state.manifest.projectId } } } }); }, addMessage: (m) => useStore.setState({ conversation: { ...useStore.getState().conversation, messages: [m] } }), toasts: () => useStore.getState().toasts.map((t) => t.text) };"
].join('\n');

/** The preload bridge: sends are recorded and accepted; anything else answers a promise of nothing. */
const BRIDGE = `
  window.bridge = { calls: [] };
  const b = window.bridge;
  const answers = {
    'ai.send': () => ({ ok: true, runId: 'run_1' }),
    // The project's conversations (#5174), as a test sets them.
    'ai.conversations': () => b.conversations,
    'ai.openConversation': (id) => ({ id, title: id, createdAt: '2026-11-29T00:00:00.000Z', messages: [] })
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') return () => {};
      b.calls.push([path, ...args]);
      return Promise.resolve(answers[path] ? answers[path](...args) : undefined);
    }
  });
  window.builder = any('');
`;

async function bundle(): Promise<string> {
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
        name: 'chat-mentions',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The chat panel did not bundle');
  return chunk.code;
}

/** A starter with two same-named images, so only an asset ID can tell them apart. */
function project(): ProjectState {
  const state = createStarterState('business', 'Riverside Solar', false);
  const img = (id: string): AssetRecord =>
    ({
      id,
      name: 'Roof install',
      file: `static/assets/${id}.jpg`,
      mime: 'image/jpeg',
      bytes: 1,
      hash: id,
      kind: 'image',
      createdAt: '2026-01-01T00:00:00Z'
    }) as AssetRecord;
  state.assets.assets.a_roof1 = img('a_roof1');
  state.assets.assets.a_roof2 = img('a_roof2');
  // A colour of the project's own named as the theme's Brand is, for a swap that leaves the box's words as they were.
  state.tokens.custom.push({ id: 'color.brand-2', label: 'Brand', group: 'color', value: '#000000' });
  // A component of the project's own with a prop, a variant axis and a slot, for its chip's popover (#4544).
  state.components.def_calc = {
    schemaVersion: 1,
    id: 'def_calc',
    componentId: 'def_calc',
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name: 'Solar Calculator',
    description: '',
    category: 'content',
    tags: [],
    properties: { heading: { type: 'string', label: 'Heading', default: '' } },
    variantAxes: { tone: { label: 'Tone', default: 'light', options: { light: { label: 'Light' }, dark: { label: 'Dark' } } } },
    slots: { actions: { label: 'Actions' } },
    parts: {},
    tree: { rootIds: ['n_root'], nodes: { n_root: { id: 'n_root', kind: 'element', tag: 'div', children: [] } } }
  } as unknown as ComponentDefinition;
  return state;
}

type Call = [string, ...unknown[]];
/** A hundred keys typed one at a time into a long draft, each re-rendering it: slow on a busy machine. */
const TYPING = 30_000;

describe.skipIf(!browserInstalled)('the composer’s @ menu (#1999)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  const state = project();
  const other = Object.values(state.pages).find((p) => p.id !== state.site.homePageId)!;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const mount = async (draft = '') => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate(([s, d, t]) => (globalThis as unknown as { mount(...a: unknown[]): void }).mount(s, d, t), [
      state,
      draft,
      findTheme(state.site.themeId)
    ] as unknown[]);
  };
  const calls = (path: string) =>
    page.evaluate(
      (p) => (globalThis as unknown as { bridge: { calls: Call[] } }).bridge.calls.filter((c) => c[0] === p).map((c) => c.slice(1)),
      path
    );
  const box = () => page.getByRole('textbox', { name: 'Message', exact: true });
  const menu = () => page.getByRole('listbox', { name: 'Mention a page, section, component, entry, asset, design token or conversation' });
  const draft = () => page.evaluate<string>('so.draft()');

  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  it('chooses from the keyboard, and sends the chosen item with its IDs', async () => {
    await mount();
    await box().click();
    await box().pressSequentially(`Link the hero to @${other.title.slice(0, 4)}`);
    await menu().waitFor();
    // The highlighted row is the box's active descendant, so a screen reader follows it while the cursor stays put.
    const first = menu().getByRole('option').first();
    expect(await first.getAttribute('aria-selected')).toBe('true');
    // ArrowUp from the first row wraps to the last, and ArrowDown back.
    await box().press('ArrowUp');
    expect(await menu().getByRole('option').last().getAttribute('aria-selected')).toBe('true');
    await box().press('ArrowDown');
    expect(await first.getAttribute('aria-selected')).toBe('true');
    expect(await box().getAttribute('aria-activedescendant')).toBe(await first.getAttribute('id'));
    expect(await page.evaluate<string | undefined>('document.activeElement?.tagName')).toBe('TEXTAREA');
    const row = menu().getByRole('option', { name: new RegExp(`^${other.title}`) });
    // Move down to it if it is not first, then Enter writes it in rather than sending.
    const rows = await menu().getByRole('option').allInnerTexts();
    const at = rows.findIndex((t) => t.startsWith(other.title));
    expect(at).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < at; i++) await box().press('ArrowDown');
    expect(await row.first().getAttribute('aria-selected')).toBe('true');
    await box().press('Enter');
    const token = mentionToken({ kind: 'page', pageId: other.id, label: other.title });
    await expect.poll(draft).toBe(`Link the hero to ${token} `);
    expect(await menu().count()).toBe(0);
    expect(await calls('ai.send')).toEqual([]);
    // The caret is after the token, so typing goes on from there.
    await box().pressSequentially('please');
    await expect.poll(draft).toBe(`Link the hero to ${token} please`);
    await box().press('Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
    const [[text, ctx]] = (await calls('ai.send')) as Array<[string, ChatContext]>;
    expect(text).toBe(`Link the hero to ${token} please`);
    expect(ctx.mentions).toEqual([{ kind: 'page', pageId: other.id, label: other.title }]);
  });

  it('tells two same-named images apart by the one clicked, in the middle of the message', async () => {
    await mount('Use @roo for the hero');
    await box().click();
    // The caret after "@roo": the words after it stay where they are.
    await box().press('End');
    for (let i = 0; i < ' for the hero'.length; i++) await box().press('ArrowLeft');
    await menu().waitFor();
    const images = menu().getByRole('option', { name: /^Roof install/ });
    expect(await images.count()).toBe(2);
    // Each says which it is.
    expect(await images.allInnerTexts()).toEqual([expect.stringContaining('a_roof1'), expect.stringContaining('a_roof2')]);
    await images.nth(1).hover();
    expect(await images.nth(1).getAttribute('aria-selected')).toBe('true');
    await images.nth(1).click();
    const token = mentionToken({ kind: 'asset', assetId: 'a_roof2', label: 'Roof install' });
    await expect.poll(draft).toBe(`Use ${token} for the hero`);
    expect(await page.evaluate<string | undefined>('document.activeElement?.tagName')).toBe('TEXTAREA');
    // Typing goes on after the token and the space after it.
    await box().pressSequentially('photo ');
    await expect.poll(draft).toBe(`Use ${token} photo for the hero`);
  });

  it('puts the menu away with Escape and leaves the message as typed; Tab chooses; a new @ opens it again', async () => {
    await mount();
    await page.evaluate("window.escapes = 0; window.addEventListener('keydown', (e) => e.key === 'Escape' && window.escapes++)");
    await box().click();
    await box().pressSequentially('Ask @');
    await menu().waitFor();
    await box().press('Escape');
    expect(await menu().count()).toBe(0);
    // Nothing else hears that Escape (a dialog, the dock, a running request).
    expect(await page.evaluate('window.escapes')).toBe(0);
    expect(await draft()).toBe('Ask @');
    // Still away as more is typed after that @.
    await box().pressSequentially('ho');
    expect(await menu().count()).toBe(0);
    // Another @ is another name.
    await box().pressSequentially(' and @');
    await menu().waitFor();
    await box().press('Tab');
    await expect.poll(draft).toMatch(/^Ask @ho and @\[[^\]]+\]\(page:[^)]+\) $/);
  });

  it('opens again for the next message after one sent with its @ put away', async () => {
    await mount();
    await box().click();
    await box().pressSequentially('@');
    await menu().waitFor();
    await box().press('Escape');
    await box().press('Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
    await expect.poll(draft).toBe('');
    await box().pressSequentially('@');
    await menu().waitFor();
  });

  it('refuses to send a message naming more than it can carry, and keeps it', async () => {
    const many = Array.from({ length: 21 }, (_, i) => mentionToken({ kind: 'asset', assetId: `a_${i}`, label: `Photo ${i}` })).join(' ');
    await mount(`Compare ${many}`);
    await box().click();
    await box().press('End');
    await box().press('Enter');
    await expect.poll(() => page.evaluate<string[]>('so.toasts()')).toEqual([expect.stringContaining('up to 20')]);
    expect(await calls('ai.send')).toEqual([]);
    expect(await draft()).toBe(`Compare ${many}`);
  });

  it('says when nothing matches one word, and stays out of the way of words that are not a name', async () => {
    await mount();
    await box().click();
    await box().pressSequentially('@zzzqqq');
    await page.getByRole('status').filter({ hasText: 'match “zzzqqq”' }).waitFor();
    expect(await menu().count()).toBe(0);
    // Enter with nothing to choose sends, as it always does.
    await box().press('Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
    expect(((await calls('ai.send'))[0][1] as ChatContext).mentions).toBeUndefined();
    await mount();
    await box().click();
    await box().pressSequentially('email me at greg@');
    expect(await menu().count()).toBe(0);
    expect(await page.getByRole('status').filter({ hasText: 'match' }).count()).toBe(0);
    await box().pressSequentially('example.com and @zzz qqq');
    expect(await menu().count()).toBe(0);
    expect(await page.getByRole('status').filter({ hasText: 'match' }).count()).toBe(0);
  });

  // The box shows each mention by its name, never its kind or IDs (#4187), while the draft keeps the token it sends.
  const shownBox = () => box().inputValue();
  const marks = () => page.locator('.composer-marks mark').allInnerTexts();
  // DOM work in the page goes as text, as the test's own TypeScript has no DOM.
  const caretTo = (at: number) =>
    page.evaluate(`(() => { const ta = document.querySelector('textarea'); ta.focus(); ta.setSelectionRange(${at}, ${at}); })()`);
  const selectWords = (start: number, end: number) =>
    page.evaluate(`(() => { const ta = document.querySelector('textarea'); ta.focus(); ta.setSelectionRange(${start}, ${end}); })()`);
  const undo = () => page.evaluate("document.execCommand('undo')");
  const redo = () => page.evaluate("document.execCommand('redo')");
  /** A paste over `start`–`end` as the browser makes it: the paste event, then (unless it was refused) its words written in. */
  const paste = (start: number, end: number, data: Record<string, string>) =>
    page.evaluate(`(([s, e, d]) => {
      const ta = document.querySelector('textarea');
      ta.focus();
      ta.setSelectionRange(s, e);
      const clip = new DataTransfer();
      for (const [k, v] of Object.entries(d)) clip.setData(k, v);
      if (ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: clip, bubbles: true, cancelable: true })))
        document.execCommand('insertText', false, clip.getData('text/plain'));
    })(${JSON.stringify([start, end, data])})`);
  /** A copy or cut of `start`–`end`: what it put on the clipboard, and whether the box took it over from the browser. */
  const clip = (type: 'copy' | 'cut', start: number, end: number) =>
    page.evaluate<{ data: Record<string, string>; taken: boolean }>(`(() => {
      const ta = document.querySelector('textarea');
      ta.focus();
      ta.setSelectionRange(${start}, ${end});
      const data = new DataTransfer();
      const taken = !ta.dispatchEvent(new ClipboardEvent(${JSON.stringify(type)}, { clipboardData: data, bubbles: true, cancelable: true }));
      return { data: Object.fromEntries(data.types.map((k) => [k, data.getData(k)])), taken };
    })()`);
  const DRAFT_TYPE = 'application/x-siteorigin-chat-draft';
  /** What a copy says it was copied in: the project's folder and projectId. */
  const PROJECT = `/project\n${state.manifest.projectId}`;
  const removeWords = (start: number, end: number) =>
    page.evaluate(
      `(() => { const ta = document.querySelector('textarea'); ta.focus(); ta.setSelectionRange(${start}, ${end}); document.execCommand('delete'); })()`
    );
  const copiedWords = (data: Record<string, string>) => (JSON.parse(data[DRAFT_TYPE]) as { draft: string }).draft;

  it('shows a chosen item in the box by its name, marked, with no kind or IDs, and sends it with its IDs', async () => {
    await mount();
    await box().click();
    await box().pressSequentially(`Link the hero to @${other.title.slice(0, 4)}`);
    await menu().waitFor();
    const rows = await menu().getByRole('option').allInnerTexts();
    for (let i = 0; i < rows.findIndex((t) => t.startsWith(other.title)); i++) await box().press('ArrowDown');
    await box().press('Enter');
    const token = mentionToken({ kind: 'page', pageId: other.id, label: other.title });
    await expect.poll(draft).toBe(`Link the hero to ${token} `);
    expect(await shownBox()).toBe(`Link the hero to @${other.title} `);
    expect(await marks()).toEqual([`@${other.title}`]);
    // The marks are paint only: a screen reader hears the box's own words, the name.
    expect(await page.locator('.composer-marks').getAttribute('aria-hidden')).toBe('true');
    // Typing right after it goes on after the mention, which keeps its item.
    await box().pressSequentially('please');
    await expect.poll(draft).toBe(`Link the hero to ${token} please`);
    expect(await shownBox()).toBe(`Link the hero to @${other.title} please`);
    await box().press('Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
    const [[text, ctx]] = (await calls('ai.send')) as Array<[string, ChatContext]>;
    expect(text).toBe(`Link the hero to ${token} please`);
    expect(ctx.mentions).toEqual([{ kind: 'page', pageId: other.id, label: other.title }]);
  });

  it('shows a kept draft’s mentions by name, and a token typed out in full by its name too', async () => {
    const token = mentionToken({ kind: 'asset', assetId: 'a_roof2', label: 'Roof install' });
    await mount(`Use ${token} for the hero`);
    expect(await shownBox()).toBe('Use @Roof install for the hero');
    expect(await marks()).toEqual(['@Roof install']);
    await context.close();
    await mount();
    await box().click();
    await box().pressSequentially('See ');
    await page.keyboard.insertText(token);
    await expect.poll(shownBox).toBe('See @Roof install');
    expect(await draft()).toBe(`See ${token}`);
    // The caret is after the name it became.
    await box().pressSequentially(' now');
    await expect.poll(draft).toBe(`See ${token} now`);
  });

  it('takes a mention out whole with Backspace or Delete, and Undo and Redo take it back and out again', async () => {
    const token = mentionToken({ kind: 'page', pageId: other.id, label: other.title });
    await mount();
    await box().click();
    await box().pressSequentially(`Fix @${other.title.slice(0, 4)}`);
    await menu().waitFor();
    const rows = await menu().getByRole('option').allInnerTexts();
    for (let i = 0; i < rows.findIndex((t) => t.startsWith(other.title)); i++) await box().press('ArrowDown');
    await box().press('Enter');
    await box().pressSequentially('now');
    await expect.poll(draft).toBe(`Fix ${token} now`);
    const end = 'Fix @'.length + other.title.length;
    await caretTo(end);
    await box().press('Backspace');
    await expect.poll(draft).toBe('Fix  now');
    expect(await marks()).toEqual([]);
    await undo();
    await expect.poll(draft).toBe(`Fix ${token} now`);
    expect(await shownBox()).toBe(`Fix @${other.title} now`);
    expect(await marks()).toEqual([`@${other.title}`]);
    await redo();
    await expect.poll(draft).toBe('Fix  now');
    await undo();
    await expect.poll(draft).toBe(`Fix ${token} now`);
    // Delete from just before it does the same.
    await caretTo('Fix '.length);
    await box().press('Delete');
    await expect.poll(draft).toBe('Fix  now');
    await undo();
    await expect.poll(draft).toBe(`Fix ${token} now`);
    // Backspace from inside the name takes it out whole too.
    await caretTo('Fix @'.length + 2);
    await box().press('Backspace');
    await expect.poll(draft).toBe('Fix  now');
    await undo();
    await expect.poll(draft).toBe(`Fix ${token} now`);
    // Undo of the choice itself takes the mention out and leaves what was typed after the @ (however the letters typed
    // since were grouped into steps).
    for (let i = 0; i < 4 && (await shownBox()) !== `Fix @${other.title} `; i++) await undo();
    expect(await draft()).toBe(`Fix ${token} `);
    await undo();
    await expect.poll(shownBox).toBe(`Fix @${other.title.slice(0, 4)}`);
    expect(await draft()).toBe(`Fix @${other.title.slice(0, 4)}`);
    await redo();
    await expect.poll(draft).toBe(`Fix ${token} `);
  });

  it('leaves a mention typed into as the plain words it shows, unmarked, until Undo puts it back', async () => {
    const token = mentionToken({ kind: 'asset', assetId: 'a_roof1', label: 'Roof install' });
    await mount(`Use ${token} here`);
    await caretTo('Use @Roof'.length);
    await box().pressSequentially('x');
    await expect.poll(draft).toBe('Use @Roofx install here');
    expect(await shownBox()).toBe('Use @Roofx install here');
    expect(await marks()).toEqual([]);
    await undo();
    await expect.poll(draft).toBe(`Use ${token} here`);
    expect(await marks()).toEqual(['@Roof install']);
  });

  it('cuts and pastes a mention with its item, and copies its name as the plain words', async () => {
    const roof = mentionToken({ kind: 'asset', assetId: 'a_roof2', label: 'Roof install' });
    await mount(`Use ${roof} here`);
    await box().click();
    const copied = await clip('copy', 0, 'Use @Roof install'.length);
    expect(copied.taken).toBe(true);
    expect(copied.data['text/plain']).toBe('Use @Roof install');
    expect(copiedWords(copied.data)).toBe(`Use ${roof}`);
    // Words with no mention in them copy as the box would, by the browser.
    expect(await clip('copy', 0, 3)).toEqual({ data: {}, taken: false });
    const cut = await clip('cut', 'Use '.length, 'Use @Roof install'.length);
    expect(cut.data['text/plain']).toBe('@Roof install');
    await expect.poll(draft).toBe('Use  here');
    // The cut is the box's own edit: Undo puts the mention back with its item.
    await undo();
    await expect.poll(draft).toBe(`Use ${roof} here`);
    await redo();
    await expect.poll(draft).toBe('Use  here');
    // Pasted back at the end.
    const end = (await shownBox()).length;
    await paste(end, end, cut.data);
    await expect.poll(draft).toBe(`Use  here${roof}`);
    expect(await marks()).toEqual(['@Roof install']);
    // Plain words pasted stay plain words.
    await paste(0, 0, { 'text/plain': '@Roof install ' });
    await expect.poll(draft).toBe(`@Roof install Use  here${roof}`);
    expect(await marks()).toEqual(['@Roof install']);
    // Words copied in another project paste as the plain words they show: their IDs name that project's items.
    await page.evaluate("so.project('/project', 'another-project-id')");
    await paste(0, 0, cut.data);
    await expect.poll(shownBox).toBe('@Roof install@Roof install Use  here@Roof install');
    expect(await draft()).toBe(`@Roof install@Roof install Use  here${roof}`);
    // So do words copied in a project kept in another folder, whatever its projectId.
    await page.evaluate(`so.project('/another', ${JSON.stringify(state.manifest.projectId)})`);
    await paste(0, 0, cut.data);
    await expect.poll(draft).toBe(`@Roof install@Roof install@Roof install Use  here${roof}`);
  });

  it('tells two same-named mentions apart through Undo and Redo, and through a paste of one over the other', async () => {
    const roof1 = mentionToken({ kind: 'asset', assetId: 'a_roof1', label: 'Roof install' });
    const roof2 = mentionToken({ kind: 'asset', assetId: 'a_roof2', label: 'Roof install' });
    await mount(`Use ${roof1} here`);
    await caretTo('Use @Roof install'.length);
    await box().press('Backspace');
    await expect.poll(draft).toBe('Use  here');
    // The other image of the same name, chosen in the same place: the box reads as it did with the first.
    await box().pressSequentially('@roo');
    await menu().waitFor();
    await menu()
      .getByRole('option', { name: /a_roof2/ })
      .click();
    await expect.poll(draft).toBe(`Use ${roof2} here`);
    expect(await shownBox()).toBe('Use @Roof install here');
    // Undo goes back through the typing to the first image, not the second that read the same; Redo comes forward again.
    for (let i = 0; i < 8 && (await draft()) !== 'Use  here'; i++) await undo();
    expect(await draft()).toBe('Use  here');
    await undo();
    await expect.poll(draft).toBe(`Use ${roof1} here`);
    for (let i = 0; i < 8 && (await draft()) !== `Use ${roof2} here`; i++) await redo();
    expect(await draft()).toBe(`Use ${roof2} here`);
    // One pasted over the other of its name takes its place, though the box's words stay the same; Undo and Redo of
    // that paste swap them back and forth.
    await paste(4, 'Use @Roof install'.length, {
      'text/plain': '@Roof install',
      [DRAFT_TYPE]: JSON.stringify({ project: PROJECT, draft: roof1 })
    });
    await expect.poll(draft).toBe(`Use ${roof1} here`);
    expect(await shownBox()).toBe('Use @Roof install here');
    await undo();
    await expect.poll(draft).toBe(`Use ${roof2} here`);
    await redo();
    await expect.poll(draft).toBe(`Use ${roof1} here`);
    // Pasted over itself, it is a step of the box's that changes nothing: its Undo changes nothing either.
    await paste(4, 'Use @Roof install'.length, {
      'text/plain': '@Roof install',
      [DRAFT_TYPE]: JSON.stringify({ project: PROJECT, draft: roof1 })
    });
    await undo();
    expect(await draft()).toBe(`Use ${roof1} here`);
  });

  it('replaces a mention with plain words pasted over it, even words that start with its name or read the same', async () => {
    const roof = mentionToken({ kind: 'asset', assetId: 'a_roof1', label: 'Roof install' });
    await mount(`Use ${roof} here`);
    await box().click();
    await paste(4, 'Use @Roof install'.length, { 'text/plain': '@Roof install please' });
    await expect.poll(draft).toBe('Use @Roof install please here');
    expect(await marks()).toEqual([]);
    await undo();
    await expect.poll(draft).toBe(`Use ${roof} here`);
    // The same words, plain: the box reads as before, and the mention is gone from it.
    await paste(4, 'Use @Roof install'.length, { 'text/plain': '@Roof install' });
    await expect.poll(draft).toBe('Use @Roof install here');
    expect(await marks()).toEqual([]);
    await undo();
    await expect.poll(draft).toBe(`Use ${roof} here`);
    expect(await marks()).toEqual(['@Roof install']);
  });

  it('never carries the box’s Undo into another conversation whose draft reads the same', async () => {
    const roof1 = mentionToken({ kind: 'asset', assetId: 'a_roof1', label: 'Roof install' });
    const roof2 = mentionToken({ kind: 'asset', assetId: 'a_roof2', label: 'Roof install' });
    await mount('Use @roo here');
    await box().click();
    await box().press('End');
    for (let i = 0; i < ' here'.length; i++) await box().press('ArrowLeft');
    await menu().waitFor();
    await menu()
      .getByRole('option', { name: /a_roof1/ })
      .click();
    await expect.poll(draft).toBe(`Use ${roof1} here`);
    await page.evaluate(`so.open('c_other', ${JSON.stringify(`Use ${roof2} here`)})`);
    await expect.poll(draft).toBe(`Use ${roof2} here`);
    expect(await shownBox()).toBe('Use @Roof install here');
    await caretTo(0);
    await undo();
    expect(await shownBox()).toBe('Use @Roof install here');
    expect(await draft()).toBe(`Use ${roof2} here`);
    // Nor from one emptied by hand into another that is empty.
    await page.evaluate(`so.open('c_m', '')`);
    await box().click();
    await box().pressSequentially('hello');
    for (let i = 0; i < 5; i++) await box().press('Backspace');
    await expect.poll(draft).toBe('');
    await page.evaluate(`so.open('c_empty', '')`);
    // Its Undo shortcut is the project's, and the box's own Undo changes nothing either.
    expect(await box().getAttribute('data-empty-history')).toBe('project');
    await caretTo(0);
    await undo();
    expect(await shownBox()).toBe('');
    expect(await draft()).toBe('');
    // An Undo refused there is no edit of that conversation's draft: once it is sent, its empty box's Undo is the
    // project's again.
    await page.evaluate(`so.open('c_a', '')`);
    await box().click();
    await box().press('h');
    await expect.poll(draft).toBe('h');
    await page.evaluate(`so.open('c_b', 'h')`);
    await caretTo(0);
    await undo();
    expect(await shownBox()).toBe('h');
    expect(await draft()).toBe('h');
    await page.evaluate(`so.open('c_b', '')`);
    await expect.poll(() => box().getAttribute('data-empty-history')).toBe('project');
  });

  it('takes back every letter typed at the end of a long draft, past the oldest steps the box keeps whole', async () => {
    const long = 'word '.repeat(4100);
    const roof1 = mentionToken({ kind: 'asset', assetId: 'a_roof1', label: 'Roof install' });
    const roof2 = mentionToken({ kind: 'asset', assetId: 'a_roof2', label: 'Roof install' });
    // One conversation's paste is the first step of the box's own Undo...
    await mount(`${long}Use  here`);
    await paste(`${long}Use `.length, `${long}Use `.length, {
      'text/plain': '@Roof install',
      [DRAFT_TYPE]: JSON.stringify({ project: PROJECT, draft: roof1 })
    });
    await expect.poll(draft).toBe(`${long}Use ${roof1} here`);
    // ...and in another that reads the same, every letter typed after it comes back out, the oldest past the text the
    // box keeps of each step, but that paste is still not this draft's to take out.
    const other = `${long}Use ${roof2} here`;
    await page.evaluate(`so.open('c_other', ${JSON.stringify(other)})`);
    await caretTo(`${long}Use @Roof install here`.length);
    await box().pressSequentially('x'.repeat(101), { timeout: TYPING });
    await expect.poll(draft).toBe(`${other}${'x'.repeat(101)}`);
    for (let i = 0; i < 102; i++) await undo();
    await expect.poll(draft).toBe(other);
    expect(await shownBox()).toBe(`${long}Use @Roof install here`);
  }, 60_000);

  it('keeps a mention through Undo and Redo of its paste, past the steps the box keeps whole', async () => {
    const long = 'word '.repeat(4100);
    const roof = mentionToken({ kind: 'asset', assetId: 'a_roof1', label: 'Roof install' });
    await mount(`${long}Use  here`);
    await paste(`${long}Use `.length, `${long}Use `.length, {
      'text/plain': '@Roof install',
      [DRAFT_TYPE]: JSON.stringify({ project: PROJECT, draft: roof })
    });
    await expect.poll(draft).toBe(`${long}Use ${roof} here`);
    await caretTo(`${long}Use @Roof install here`.length);
    await box().pressSequentially('x'.repeat(101), { timeout: TYPING });
    for (let i = 0; i < 101; i++) await undo();
    await expect.poll(draft).toBe(`${long}Use ${roof} here`);
    await undo();
    await expect.poll(draft).toBe(`${long}Use  here`);
    await redo();
    await expect.poll(draft).toBe(`${long}Use ${roof} here`);
    expect(await marks()).toEqual(['@Roof install']);
  }, 60_000);

  it('keeps an edit made while an input method composes as a step of its own', async () => {
    const roof = mentionToken({ kind: 'asset', assetId: 'a_roof1', label: 'Roof install' });
    await mount(`Use ${roof} here`);
    // Each event as the browser could send it, through the box's own handlers.
    const input = (value: string, inputType: string, caret: number) =>
      page.evaluate(`(() => {
        const ta = document.querySelector('textarea');
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(value)});
        ta.setSelectionRange(${caret}, ${caret});
        ta.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: ${JSON.stringify(inputType)} }));
      })()`);
    await selectWords('Use @'.length, 'Use @Roof install'.length);
    await page.evaluate(
      "document.querySelector('textarea').dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }))"
    );
    await input('Use @xyz here', 'insertCompositionText', 8);
    await expect.poll(draft).toBe('Use @xyz here');
    // A cut before the composition ends reads the same at either end of the stretch it began over, but is not its.
    await input('Use @yz here', 'deleteByCut', 5);
    await expect.poll(draft).toBe('Use @yz here');
    await input('Use @xyz here', 'historyUndo', 6);
    await expect.poll(draft).toBe('Use @xyz here');
    await input('Use @Roof install here', 'historyUndo', 17);
    await expect.poll(draft).toBe(`Use ${roof} here`);
  });

  it('puts a mention back whole with one Undo of words an input method composed over its name', async () => {
    const roof = mentionToken({ kind: 'asset', assetId: 'a_roof1', label: 'Roof install' });
    await mount(`Use ${roof} here`);
    await selectWords('Use @'.length, 'Use @Roof install'.length);
    const cdp = await context.newCDPSession(page);
    // Composed as the name's own words first, then more: typed into, the mention is the plain words it shows.
    await cdp.send('Input.imeSetComposition', { text: 'Roof install', selectionStart: 12, selectionEnd: 12 });
    await expect.poll(draft).toBe('Use @Roof install here');
    await cdp.send('Input.imeSetComposition', { text: 'Roof installs', selectionStart: 13, selectionEnd: 13 });
    await cdp.send('Input.insertText', { text: 'Roof installs' });
    await expect.poll(draft).toBe('Use @Roof installs here');
    expect(await marks()).toEqual([]);
    await undo();
    await expect.poll(draft).toBe(`Use ${roof} here`);
    expect(await shownBox()).toBe('Use @Roof install here');
    expect(await marks()).toEqual(['@Roof install']);
  });

  it('keeps a mention whole while an input method composes words right after it', async () => {
    const roof = mentionToken({ kind: 'asset', assetId: 'a_roof1', label: 'Roof install' });
    await mount(`Use ${roof}`);
    await caretTo('Use @Roof install'.length);
    const cdp = await context.newCDPSession(page);
    // The composed letter is the name's own last letter, selected as it is composed.
    await cdp.send('Input.imeSetComposition', { text: 'l', selectionStart: 0, selectionEnd: 1 });
    await expect.poll(shownBox).toBe('Use @Roof installl');
    expect(await draft()).toBe(`Use ${roof}l`);
    await cdp.send('Input.imeSetComposition', { text: 'll', selectionStart: 0, selectionEnd: 2 });
    await cdp.send('Input.insertText', { text: 'll' });
    await expect.poll(shownBox).toBe('Use @Roof installll');
    expect(await draft()).toBe(`Use ${roof}ll`);
    expect(await marks()).toEqual(['@Roof install']);
    // Once it is done, edits are read as their own, never against what the box held when it began: the other image of
    // the name pasted over this one stays when the letters after it are taken out.
    const roof2 = mentionToken({ kind: 'asset', assetId: 'a_roof2', label: 'Roof install' });
    await paste(4, 'Use @Roof install'.length, {
      'text/plain': '@Roof install',
      [DRAFT_TYPE]: JSON.stringify({ project: PROJECT, draft: roof2 })
    });
    await expect.poll(draft).toBe(`Use ${roof2}ll`);
    await removeWords('Use @Roof install'.length, 'Use @Roof installll'.length);
    await expect.poll(draft).toBe(`Use ${roof2}`);
  });

  it('shows a sent message’s mentions as chips of their names, not their tokens', async () => {
    await mount();
    const token = mentionToken({ kind: 'page', pageId: other.id, label: other.title });
    await page.evaluate((m) => (globalThis as unknown as { so: { addMessage(m: unknown): void } }).so.addMessage(m), {
      id: 'm1',
      role: 'user',
      text: `Link to ${token} now`,
      time: '2026-11-29T00:00:00.000Z',
      context: { pageId: state.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 }
    });
    const chip = page.locator('.msg-user .mention-chip');
    await chip.waitFor();
    expect(await chip.innerText()).toMatch(new RegExp(`^@${other.title}`));
    expect(await page.locator('.msg-user').innerText()).not.toContain('](page:');
    expect(await page.locator('.msg-user').innerText()).toMatch(/^You: Link to @.+ now/);
    expect(await chip.getAttribute('title')).toBeNull();
    // Named by the app tooltip: the kind of thing it points at.
    await chip.hover();
    await page.locator('.tip').waitFor();
    expect(await page.locator('.tip').innerText()).toBe('Page');
  });

  it('names another conversation from the menu, its family first, and opens it from a sent message’s chip (#5174)', async () => {
    await mount();
    const at = '2026-11-29T00:00:00.000Z';
    const row = (id: string, title: string, lineage?: Record<string, unknown>) => ({
      id,
      title,
      createdAt: at,
      updatedAt: at,
      prompts: [],
      replies: [],
      changes: [],
      ...(lineage ? { lineage } : {})
    });
    const fork = (parentId: string, turnNumber: number) => ({
      rootId: 'c_root',
      parentId,
      parentTitle: 'Site refresh',
      throughMessageId: 'm_x',
      turnNumber,
      ancestorIds: [parentId]
    });
    const list = [
      row('c_warmer', 'Warm newsletter'),
      row('c_m', 'Mentions', fork('c_root', 1)),
      {
        ...row('c_warm', 'Warm Grid', fork('c_root', 1)),
        design: { colors: [], fonts: [], counts: { color: 2, typography: 0, spacing: 0, shape: 0, pages: 0, sections: 0, components: 0 } }
      },
      row('c_root', 'Site refresh')
    ];
    await page.evaluate(
      (l) => ((globalThis as unknown as { bridge: { conversations: unknown } }).bridge.conversations = { list: l, active: null }),
      list as unknown[]
    );
    await box().click();
    await box().pressSequentially('Take the palette from @warm');
    await menu().waitFor();
    const rows = menu().getByRole('group', { name: 'Conversations' }).getByRole('option');
    await expect
      .poll(() => rows.allInnerTexts())
      .toEqual([
        expect.stringMatching(/^Warm Grid\s*Sibling branch, 2 colors changed$/),
        expect.stringMatching(/^Warm newsletter\s*Conversation$/)
      ]);
    // Listed with each branch's design, once for this @ (the chat's own check for branches to compare, #5175, lists them
    // without their designs).
    const atLists = async () => (await calls('ai.conversations')).filter(([o]) => (o as { design?: boolean } | undefined)?.design);
    expect(await atLists()).toEqual([[{ design: true }]]);
    await rows.first().click();
    const token = mentionToken({ kind: 'conversation', conversationId: 'c_warm', label: 'Warm Grid' });
    await expect.poll(draft).toBe(`Take the palette from ${token} `);
    await box().press('Enter');
    await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
    const [[, ctx]] = (await calls('ai.send')) as Array<[string, ChatContext]>;
    expect(ctx.mentions).toEqual([{ kind: 'conversation', conversationId: 'c_warm', label: 'Warm Grid' }]);

    // A branch deleted since: the next @, even at the same place in the same conversation, lists them afresh.
    await page.evaluate(
      (l) => ((globalThis as unknown as { bridge: { conversations: unknown } }).bridge.conversations = { list: l, active: null }),
      list.filter((r) => r.id !== 'c_warm') as unknown[]
    );
    await box().pressSequentially('Take the palette from @warm');
    await menu().waitFor();
    await expect.poll(() => rows.allInnerTexts()).toEqual([expect.stringMatching(/^Warm newsletter\s*Conversation$/)]);
    expect(await atLists()).toHaveLength(2);
    await box().fill('');

    // A sent message's chip opens the conversation it names.
    await page.evaluate((m) => (globalThis as unknown as { so: { addMessage(m: unknown): void } }).so.addMessage(m), {
      id: 'm1',
      role: 'user',
      text: `Take the palette from ${token}`,
      time: at,
      context: { pageId: state.site.homePageId, pageTitle: 'Home', selection: null, selectionLabel: null, viewport: 1280 }
    });
    const chip = page.getByRole('button', { name: 'Conversation: Warm Grid. Open it' });
    await chip.click();
    await expect.poll(() => calls('ai.openConversation')).toEqual([['c_warm']]);
  });

  /**
   * The composer laid out as the app lays it out, so the chips painted behind the box sit under its words and a click on
   * a name lands on its chip (#4544). The bundle leaves stylesheets out.
   */
  const styled = () =>
    page.addStyleTag({
      content: `${readFileSync(resolve('src/renderer/src/panels/Chat.css'), 'utf8')}\ntextarea, .composer-marks > div { font-family: Arial, sans-serif; }\ntextarea { box-sizing: border-box; }`
    });
  /** Click the middle of the `i`th chip in the box. */
  const clickChip = async (i: number) => {
    const b = await page.locator('.composer-marks mark').nth(i).boundingBox();
    if (!b) throw new Error('No chip there');
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  };
  const focusedIsBox = () => page.evaluate<boolean>("document.activeElement === document.querySelector('textarea')");
  const caret = () => page.evaluate<number>("document.querySelector('textarea').selectionStart");
  /** Whether focus is on the chip popover's element matching `selector`. */
  const focusedIn = (selector: string) =>
    page.evaluate<boolean>(`document.activeElement === document.querySelector(${JSON.stringify(`.chip-popover ${selector}`)})`);
  /** The words of the chip popover's row the keys are on: its active descendant. */
  const activeRow = () =>
    page.evaluate<string>(
      "(() => { const f = document.querySelector('.chip-popover [aria-activedescendant]'); return document.getElementById(f.getAttribute('aria-activedescendant')).innerText; })()"
    );

  describe('design tokens and the popovers of chips (#4544)', () => {
    const brand = mentionToken({ kind: 'token', tokenId: 'color.brand', label: 'Brand' });
    const accent = mentionToken({ kind: 'token', tokenId: 'color.accent', label: 'Accent' });
    const calc = mentionToken({ kind: 'component', definitionId: 'def_calc', label: 'Solar Calculator' });

    it('lists design tokens in the @ menu with a swatch for a colour, and sends one with its ID', async () => {
      await mount();
      await box().click();
      await box().pressSequentially('Make it @Accen');
      await menu().waitFor();
      const row = menu().getByRole('option', { name: /^Accent/ });
      expect(await row.innerText()).toMatch(/Color: #/);
      expect(await row.locator('.mention-swatch').count()).toBe(1);
      expect(await page.getByRole('group', { name: 'Design tokens' }).count()).toBe(1);
      await row.click();
      await expect.poll(draft).toBe(`Make it ${accent} `);
      await box().press('Enter');
      await expect.poll(async () => (await calls('ai.send')).length).toBe(1);
      const [[, ctx]] = (await calls('ai.send')) as Array<[string, ChatContext]>;
      expect(ctx.mentions).toEqual([{ kind: 'token', tokenId: 'color.accent', label: 'Accent' }]);
    });

    it('swaps a token chip for another of its group from a click, searched, as one Undo step, with the cursor back after it', async () => {
      await mount(`Use ${brand} and ${brand} here`);
      await styled();
      await box().click();
      // The second of two chips that read the same: the one clicked is the one swapped.
      await clickChip(1);
      const pop = page.getByRole('dialog', { name: 'Color tokens' });
      await pop.waitFor();
      // Fifteen colours: a search, which has the keys, starting at the current one, which is selected and checked.
      const search = pop.getByRole('combobox');
      expect(await focusedIn('[role="combobox"]')).toBe(true);
      expect(await activeRow()).toMatch(/^Brand/);
      expect(await pop.getByRole('option', { selected: true }).innerText()).toMatch(/^Brand/);
      expect(await pop.getByRole('option', { selected: true }).locator('.chip-check svg').count()).toBe(1);
      await search.pressSequentially('accent');
      expect(await pop.getByRole('option').allInnerTexts()).toEqual([expect.stringMatching(/^Accent/)]);
      await search.press('Enter');
      await expect.poll(draft).toBe(`Use ${brand} and ${accent} here`);
      expect(await pop.count()).toBe(0);
      expect(await focusedIsBox()).toBe(true);
      expect(await caret()).toBe('Use @Brand and @Accent'.length);
      expect(await marks()).toEqual(['@Brand', '@Accent']);
      await undo();
      await expect.poll(draft).toBe(`Use ${brand} and ${brand} here`);
      await redo();
      await expect.poll(draft).toBe(`Use ${brand} and ${accent} here`);
    });

    it('opens from Alt+Down at a chip, moves with the arrows, and Escape changes nothing', async () => {
      const md = mentionToken({ kind: 'token', tokenId: 'radius.md', label: 'Medium' });
      await mount(`Round it ${md}`);
      await styled();
      await caretTo('Round it @Medium'.length);
      await box().press('Alt+ArrowDown');
      const pop = page.getByRole('dialog', { name: 'Corner tokens' });
      await pop.waitFor();
      // Five corners: no search, the list has the keys, starting at the current one.
      expect(await pop.getByRole('combobox').count()).toBe(0);
      expect(await focusedIn('[role="listbox"]')).toBe(true);
      expect(await activeRow()).toMatch(/^Medium/);
      await page.keyboard.press('Escape');
      expect(await pop.count()).toBe(0);
      expect(await focusedIsBox()).toBe(true);
      expect(await draft()).toBe(`Round it ${md}`);
      await box().press('Alt+ArrowDown');
      await pop.waitFor();
      await page.keyboard.press('ArrowDown');
      expect(await activeRow()).toMatch(/^Large/);
      // Selected stays the item the chip names until another is chosen.
      expect(await pop.getByRole('option', { selected: true }).innerText()).toMatch(/^Medium/);
      await page.keyboard.press('Enter');
      await expect.poll(draft).toBe(`Round it ${mentionToken({ kind: 'token', tokenId: 'radius.lg', label: 'Large' })}`);
      expect(await focusedIsBox()).toBe(true);
    });

    it('opens from its chip toward the reading direction, its right edge on the chip’s in right-to-left', async () => {
      await mount(`Use ${brand} here`);
      await page.evaluate("document.documentElement.dir = 'rtl'");
      await styled();
      await box().click();
      await clickChip(0);
      const pop = page.getByRole('dialog', { name: 'Color tokens' });
      await pop.waitFor();
      const chip = (await page.locator('.composer-marks mark').first().boundingBox())!;
      await expect.poll(() => page.evaluate<string>("getComputedStyle(document.querySelector('.chip-popover')).opacity")).not.toBe('0');
      const at = (await pop.boundingBox())!;
      // Room for it on the chip's left, so nothing pushes it off its chip.
      expect(chip.x + chip.width - at.width).toBeGreaterThan(8);
      expect(Math.abs(at.x + at.width - (chip.x + chip.width))).toBeLessThan(1);
    });

    it('closes on a press outside, and never opens for a page chip or a click beside a chip', async () => {
      const page1 = mentionToken({ kind: 'page', pageId: other.id, label: other.title });
      await mount(`Fix ${page1} with ${brand} now`);
      await styled();
      await box().click();
      await clickChip(0);
      expect(await page.getByRole('dialog').count()).toBe(0);
      await clickChip(1);
      await page.getByRole('dialog', { name: 'Color tokens' }).waitFor();
      // A scroll elsewhere (the conversation following a reply) leaves it open; one of the message box puts it away.
      await page.evaluate(
        "(() => { const d = document.createElement('div'); document.body.append(d); d.dispatchEvent(new Event('scroll')); })()"
      );
      await page.getByRole('dialog', { name: 'Color tokens' }).waitFor();
      await page.evaluate("document.querySelector('textarea').dispatchEvent(new Event('scroll'))");
      expect(await page.getByRole('dialog').count()).toBe(0);
      await clickChip(1);
      await page.getByRole('dialog', { name: 'Color tokens' }).waitFor();
      await page.mouse.click(5, 5);
      expect(await page.getByRole('dialog').count()).toBe(0);
      expect(await draft()).toBe(`Fix ${page1} with ${brand} now`);
    });

    it('swaps a chip for another token of the same name, one Undo and Redo step though the words stay the same', async () => {
      const twin = mentionToken({ kind: 'token', tokenId: 'color.brand-2', label: 'Brand' });
      await mount(`Use ${brand} here`);
      await styled();
      await box().click();
      await clickChip(0);
      const pop = page.getByRole('dialog', { name: 'Color tokens' });
      await pop.waitFor();
      await pop.getByRole('combobox').pressSequentially('color.brand-2');
      await pop.getByRole('combobox').press('Enter');
      await expect.poll(draft).toBe(`Use ${twin} here`);
      expect(await shownBox()).toBe('Use @Brand here');
      expect(await focusedIsBox()).toBe(true);
      await undo();
      await expect.poll(draft).toBe(`Use ${brand} here`);
      await redo();
      await expect.poll(draft).toBe(`Use ${twin} here`);
    });

    it('attaches a component’s variant, slot and prop value after its chip, each one Undo step', async () => {
      await mount(`Add ${calc} here`);
      await styled();
      await box().click();
      await clickChip(0);
      const pop = page.getByRole('dialog', { name: 'Solar Calculator: attach a prop, variant or slot' });
      await pop.waitFor();
      expect(await pop.getByRole('group').allInnerTexts()).toEqual([
        expect.stringMatching(/^Props\s+Heading/),
        expect.stringMatching(/^Variants\s+Tone: Light[\s\S]*Tone: Dark/),
        expect.stringMatching(/^Slots\s+Actions/)
      ]);
      await pop.getByRole('option', { name: /^Tone: Dark/ }).click();
      await expect.poll(draft).toBe(`Add ${calc} (variant "tone" = "dark") here`);
      expect(await focusedIsBox()).toBe(true);
      await clickChip(0);
      await pop.waitFor();
      await pop.getByRole('option', { name: /^Actions/ }).click();
      await expect.poll(draft).toBe(`Add ${calc} (variant "tone" = "dark") (slot "actions") here`);
      await clickChip(0);
      await pop.waitFor();
      await pop.getByRole('option', { name: /^Heading/ }).click();
      const value = page.getByRole('textbox', { name: 'Heading value' });
      await value.waitFor();
      await value.pressSequentially('Summer offers');
      // Tab goes round the form's controls, keeping the value.
      await value.press('Tab');
      expect(await focusedIn('button[type="button"]')).toBe(true);
      await page.keyboard.press('Tab');
      expect(await focusedIn('button[type="submit"]')).toBe(true);
      await page.keyboard.press('Tab');
      expect(await focusedIn('input')).toBe(true);
      await page.keyboard.press('Shift+Tab');
      expect(await focusedIn('button[type="submit"]')).toBe(true);
      // Escape from a button goes back to the list, as from the value, never out of the popover.
      await page.keyboard.press('Escape');
      await pop.getByRole('option', { name: /^Heading/ }).waitFor();
      await pop.getByRole('option', { name: /^Heading/ }).click();
      await value.waitFor();
      await value.pressSequentially('Summer offers');
      await value.press('Enter');
      await expect.poll(draft).toBe(`Add ${calc} (variant "tone" = "dark") (slot "actions") (prop "heading" = "Summer offers") here`);
      expect(await focusedIsBox()).toBe(true);
      await undo();
      await expect.poll(draft).toBe(`Add ${calc} (variant "tone" = "dark") (slot "actions") here`);
      await undo();
      await expect.poll(draft).toBe(`Add ${calc} (variant "tone" = "dark") here`);
    });
  });
});
