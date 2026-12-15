/**
 * The Studio Help an answer was given from (#5815), under the answer, in a real browser with the editor's stylesheets,
 * the app's own section reader behind a stand-in bridge and the Help reader beside it, under React's StrictMode: each
 * cited section still in Help is a row that opens Help at its heading (by mouse or keyboard), focus coming back to the
 * row as Help closes; the place a section can take the person is offered once per answer and only where it belongs,
 * with the same checks Help's own button makes; a reference that is forged, malformed or no longer in Help shows
 * nothing; the row's words are the editor's language's; an answer no longer on screen opens nothing; and a link the
 * answer's own words make to Help goes nowhere. Showing and following a source only ever reads Help.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://help-sources.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = `
import ${src('renderer/src/styles/index.css')};
import ${src('renderer/src/panels/Chat.css')};
import { createElement as h, Fragment, StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { listHelpSections, readHelpSection } from ${src('shared/help-docs/reader')};
import { HelpReader } from ${src('renderer/src/components/StudioHelp')};
import { HelpSources } from ${src('renderer/src/components/HelpSources')};
import { AnswerSources } from ${src('renderer/src/panels/chat/AnswerSources')};
import { Md } from ${src('renderer/src/panels/chat/Markdown')};
import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};
import { followEditorLocale, setEditorLocale, useI18n } from ${src('renderer/src/lib/i18n')};
import { claimNavigation, useStore } from ${src('renderer/src/store')};

const section = (ref, heading, markdown, destinations = []) => ({ ref, anchor: ref.split('#')[1] ?? null, heading, markdown, text: markdown, destinations });
const filler = Array.from({ length: 30 }, (_, i) => 'Paragraph ' + (i + 1) + '.').join('\\n\\n');
const content = { locales: [
  { locale: 'en', articles: [
    { id: 'importing.wordpress', title: 'Import a WordPress site', summary: 'From WordPress.', sections: [
      section('importing.wordpress', 'Import a WordPress site', 'Studio reads a file.\\n\\n' + filler),
      section('importing.wordpress#new-project', 'Start a new project from WordPress', 'Choose WordPress site.\\n\\n' + filler, ['welcome.wordpress']),
      section('importing.wordpress#existing-project', 'Import into this project', 'Choose Import.\\n\\n' + filler, ['import.wordpress']),
      section('importing.wordpress#file-types', 'Which file to choose', 'An export file.', ['import.wordpress', 'welcome.wordpress'])
    ] },
    { id: 'history.versions', title: 'Saved versions', summary: 'Versions.', sections: [
      section('history.versions#saved-versions', 'Saved versions', 'Save one.', ['history.versions'])
    ] }
  ] },
  { locale: 'ar', articles: [
    { id: 'importing.wordpress', title: 'استيراد موقع WordPress', summary: '١', sections: [
      section('importing.wordpress#existing-project', 'الاستيراد إلى هذا المشروع', 'اختر الاستيراد.\\n\\n' + filler)
    ] }
  ] }
] };
window.calls = [];
answers['help.list'] = async (locale) => ({ status: 'ok', sections: listHelpSections(content, locale) });
answers['help.read'] = async (ref, locale) => {
  const r = readHelpSection(content, ref, locale);
  // As the main process answers a reference no section has: missing.
  return r.status === 'ok' ? r : { status: 'missing', ref };
};
followEditorLocale();
window.setLocale = setEditorLocale;
window.store = () => useStore.getState();
window.closeHelp = () => useStore.setState({ modal: null });
window.setStore = (s) => (s === 'navigate' ? claimNavigation() : useStore.setState(s));
window.guide = [];
window.imports = [];
window.still = true;
window.text = 'Choose Import, then the file.';
let shown = null;
let render = () => {};
/** Shows an answer citing \`sources\` on \`surface\` ('welcome' or 'project'), with the project as \`project\` says. */
window.show = (sources, surface, project) => {
  const here = surface === 'welcome'
    ? { surface, openWelcomeGuide: (platform, opener) => {
        window.guide.push([platform, opener?.textContent ?? null]);
        useStore.setState({ modal: null });
        return true;
      } }
    : { surface };
  useStore.setState({
    snapshot: surface === 'project' ? { workspaceKey: 'w#1', ...project } : null,
    remote: { phase: (project && project.phase) || 'idle' },
    ...(project && project.store ? project.store : {})
  });
  shown = { sources, here, key: Math.random() };
  render();
};
/**
 * Shows \`message\` as the editor's chat does (AnswerSources), in conversation \`conversation\` with the AI column open, in a
 * project open to edit; \`reverted\` as History holds it undone.
 */
window.showMessage = (message, conversation, reverted) => {
  useStore.setState({ snapshot: { workspaceKey: 'w#1' }, remote: { phase: 'idle' }, conversation: { id: conversation, messages: [message] }, aiOpen: true });
  shown = { message, reverted, key: Math.random() };
  render();
};
function Answer() {
  const [, set] = useState(0);
  render = () => set((n) => n + 1);
  return h('div', { className: 'msg-ai', id: 'answer' },
    h('div', { className: 'text' }, h(Md, { text: window.text })),
    shown && (shown.message
      ? h(AnswerSources, { key: shown.key, m: shown.message, reverted: !!shown.reverted })
      : h(HelpSources, { key: shown.key, sources: shown.sources, here: shown.here, guard: () => () => window.still })));
}
function App() {
  useI18n('app');
  const modal = useStore((s) => s.modal);
  return h(Fragment, null, h(Answer), modal?.kind === 'help' && h(HelpReader, { start: modal.ref, here: shown?.here ?? { surface: 'project' } }), h(ConfirmHost));
}
createRoot(document.getElementById('root')).render(h(StrictMode, null, h(App)));
window.ready = true;
`;

/** Import's own way in, standing in for lib/actions: records what it was asked and opens in place of nothing. */
const ACTIONS = `
import { useStore } from ${src('renderer/src/store')};
export async function importIntoSite(platform, handoff) {
  window.waiting = (window.waiting ?? 0) + 1;
  if (window.importGate) await window.importGate;
  const still = handoff.still();
  window.imports.push([platform, handoff.opener?.textContent ?? null, handoff.replacing, still]);
  if (still) useStore.setState({ modal: { kind: 'import', platform, opener: handoff.opener } });
  return still ? 'opened' : 'gone';
}
`;

const BRIDGE = `
  const answers = {};
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') return () => {};
      (window.calls ||= []).push([path, ...args]);
      return Promise.resolve(answers[path] ? answers[path](...args) : undefined);
    }
  });
  window.answers = answers;
  window.builder = any('');
`;

async function bundle(): Promise<Map<string, string | Uint8Array>> {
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
        name: 'help-sources',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id === './actions' && importer?.endsWith('help-destinations.ts') ? '\0actions' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0actions' ? ACTIONS : null)
      }
    ],
    build: {
      write: false,
      minify: false,
      modulePreload: false,
      cssCodeSplit: false,
      rolldownOptions: {
        input: '\0entry',
        output: {
          format: 'es',
          entryFileNames: 'app.js',
          assetFileNames: 'assets/[name][extname]',
          chunkFileNames: 'chunks/[name]-[hash].js'
        }
      }
    }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const files = new Map<string, string | Uint8Array>();
  for (const o of (Array.isArray(out) ? out[0] : out).output) files.set(o.fileName, o.type === 'chunk' ? o.code : o.source);
  return files;
}

const TYPES: Record<string, string> = { js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
const EXISTING = 'importing.wordpress#existing-project';
const NEW = 'importing.wordpress#new-project';
const FILES = 'importing.wordpress#file-types';

describe.skipIf(!browserInstalled)('the Studio Help under an answer', { timeout: 30_000 }, () => {
  let browser: Browser;
  let files: Map<string, string | Uint8Array>;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [files, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    errors = [];
    context = await browser.newContext({ viewport: { width: 1100, height: 700 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    const sheets = [...files.keys()].filter((f) => f.endsWith('.css'));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname.slice(1);
      if (!path)
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><html lang="en" dir="ltr"><meta charset="utf-8">${sheets.map((s) => `<link rel="stylesheet" href="/${s}">`).join('')}<body><div id="root" style="width: 360px"></div><script>${BRIDGE}</script><script type="module" src="/app.js"></script>`
        });
      const body = files.get(path);
      return body === undefined
        ? route.fulfill({ status: 404 })
        : route.fulfill({ contentType: TYPES[path.split('.').pop()!] ?? 'application/octet-stream', body: Buffer.from(body) });
    });
    await page.goto(`${SITE}/`);
    await page.waitForFunction('window.ready === true');
  });
  afterEach(async () => {
    // Showing and following a source only ever reads Help (the reader lists it as well): no search, no model, nothing
    // else of the app's.
    let asked: string[][];
    try {
      asked = await page.evaluate<string[][]>('window.calls');
    } finally {
      await context.close();
    }
    expect(asked.map(([path]) => path).filter((p) => !/^(help\.(list|read)|project\.draftCopies)$/.test(p))).toEqual([]);
    expect(errors).toEqual([]);
  });

  const show = (sources: unknown, surface: 'welcome' | 'project', project?: Record<string, unknown>) =>
    page.evaluate(([s, w, p]) => (globalThis as unknown as { show: (...a: unknown[]) => void }).show(s, w, p), [
      sources,
      surface,
      project
    ] as const);
  const sources = () => page.getByRole('list', { name: 'From Studio Help' });
  /** Each row's words, as it says them. */
  const rows = () => sources().locator('.help-source-link').allInnerTexts();
  const row = (heading: string) => sources().getByRole('button', { name: new RegExp(`^${heading}`) });
  const help = () => page.getByRole('dialog', { name: 'Studio Help' });
  const focused = () =>
    page.evaluate<string>(
      '((e) => { if (!e) return ""; const c = e.cloneNode(true); c.querySelectorAll("[aria-hidden=true]").forEach((x) => x.remove()); return (/^H[1-6]$/.test(e.tagName) ? "# " : "") + c.textContent; })(document.activeElement)'
    );
  /** The sections read, each once: StrictMode reads an answer's twice as it mounts it twice. */
  const reads = () => page.evaluate<string[]>(`[...new Set(window.calls.filter((c) => c[0] === 'help.read').map((c) => c[1]))].sort()`);

  it('in a project, lists each cited section still in Help once, with the place it can take the person offered once', async () => {
    await show(
      [
        { ref: EXISTING },
        { ref: 'javascript:alert(1)' },
        { ref: EXISTING },
        { ref: FILES, label: 'Open anything' },
        { ref: 'importing.wordpress#gone' },
        { ref: 'history.versions#saved-versions' }
      ],
      'project',
      {}
    );
    await sources().waitFor();
    expect(await rows()).toEqual(['Import into this project\nRead in Studio Help', 'Which file to choose\nRead in Studio Help']);
    // Only the first three references an answer may cite are read, each once; a forged one is never asked for.
    expect(await reads()).toEqual([EXISTING, FILES, 'importing.wordpress#gone'].sort());
    // Both sections lead to Import: one button, under the first; Welcome's guide is never offered in a project.
    expect(await page.getByRole('button', { name: 'Open WordPress import' }).count()).toBe(1);
    expect(await sources().locator('li').first().getByRole('button', { name: 'Open WordPress import' }).count()).toBe(1);
    expect(await page.getByRole('button', { name: 'Show the WordPress import guide' }).count()).toBe(0);
    expect(await page.locator('#answer').innerText()).not.toContain('import.wordpress');
    expect(await page.locator('#answer').innerText()).not.toContain('Open anything');
  });

  it('shows nothing for references that are all forged, malformed, gone or read as another section', async () => {
    await show(
      [
        { ref: 'importing.wordpress#gone' },
        { ref: 'help:importing.wordpress' },
        'importing.wordpress',
        { ref: 'x'.repeat(300) },
        // An article with no opening of its own reads as its first section, which isn't the one cited.
        { ref: 'history.versions' }
      ],
      'project',
      {}
    );
    await expect.poll(reads).toEqual(['history.versions', 'importing.wordpress#gone']);
    await page.waitForTimeout(100);
    expect(await sources().count()).toBe(0);
    expect(await page.locator('#answer [data-help-action]').count()).toBe(0);
    expect(await page.locator('#answer').innerText()).not.toContain('Saved versions');
  });

  it('opens Help at the cited heading by keyboard, and focus comes back to the row as Help closes', async () => {
    await show([{ ref: FILES }], 'project', {});
    await row('Which file to choose').focus();
    await page.keyboard.press('Enter');
    await help().waitFor();
    await expect.poll(focused).toBe('# Which file to choose');
    expect(await page.evaluate(() => (globalThis as unknown as { store: () => { modal: unknown } }).store().modal)).toEqual({
      kind: 'help',
      ref: FILES
    });
    await page.keyboard.press('Escape');
    await help().waitFor({ state: 'detached' });
    await expect.poll(focused).toBe('Which file to chooseRead in Studio Help');
    // The row is still where it was, with the answer's words above it.
    expect(await page.locator('#answer .text').innerText()).toBe('Choose Import, then the file.');
  });

  it('opens Import at WordPress from the answer, in place of no dialog, and only while the answer is on screen', async () => {
    await show([{ ref: EXISTING }], 'project', {});
    await page.evaluate(() => ((globalThis as unknown as { still: boolean }).still = false));
    await row('Import into this project').click();
    await page.getByRole('button', { name: 'Open WordPress import' }).click();
    await page.waitForTimeout(100);
    expect(await help().count()).toBe(0);
    expect(await page.evaluate('window.imports')).toEqual([]);

    await page.evaluate(() => ((globalThis as unknown as { still: boolean }).still = true));
    await page.getByRole('button', { name: 'Open WordPress import' }).click();
    await expect.poll(() => page.evaluate('window.imports')).toEqual([['wordpress', 'Open WordPress import', null, true]]);
    expect(await page.evaluate(() => (globalThis as unknown as { store: () => { modal: { kind: string } } }).store().modal.kind)).toBe(
      'import'
    );
  });

  it('keeps a source readable where its action can’t be followed, and says why in words for an answer', async () => {
    await show([{ ref: EXISTING }, { ref: 'history.versions#saved-versions' }], 'project', { readOnly: { reason: 'Read only.' } });
    await sources().waitFor();
    expect(await rows()).toEqual(['Import into this project\nRead in Studio Help', 'Saved versions\nRead in Studio Help']);
    await expect.poll(() => sources().innerText()).toContain('This project is open read-only, so nothing can be imported into it.');
    expect(await page.getByRole('button', { name: 'Open WordPress import' }).count()).toBe(0);
    // Its saved versions can still be looked at.
    expect(await page.getByRole('button', { name: 'Open Saved versions' }).count()).toBe(1);
    await row('Import into this project').click();
    await expect.poll(focused).toBe('# Import into this project');
    await page.evaluate('window.closeHelp()');

    await show([{ ref: EXISTING }], 'project', { phase: 'admitted' });
    await expect.poll(() => sources().innerText()).toContain('This is done on the computer that hosts this live session.');
    expect(await page.getByRole('button', { name: 'Open WordPress import' }).count()).toBe(0);

    await show([{ ref: EXISTING }], 'project', { store: { viewAs: { opening: 'w#1' } } });
    await expect
      .poll(() => sources().innerText())
      .toContain('Not while you’re viewing the editor as another role. Go back to your own editor first.');
    expect(await page.getByRole('button', { name: 'Open WordPress import' }).count()).toBe(0);

    // An import already under way is said under the button as it is pressed, with nothing to close first.
    await show([{ ref: EXISTING }], 'project', { store: { viewAs: null, postRead: { opening: 'w#1' } } });
    await page.getByRole('button', { name: 'Open WordPress import' }).click();
    await expect
      .poll(() => sources().innerText())
      .toContain('Another import is under way in this project. Try again once it has finished.');
    expect(await sources().innerText()).not.toContain('Close Help');
    expect(await page.evaluate('window.imports')).toEqual([]);
  });

  it('opens Saved versions from the answer, on its tab, focus going back to the action', async () => {
    await show([{ ref: 'history.versions#saved-versions' }], 'project', {});
    await page.getByRole('button', { name: 'Open Saved versions' }).click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const m = (
            globalThis as unknown as {
              store: () => { modal: { kind: string; tab?: string; opener?: { textContent: string | null } } | null };
            }
          ).store().modal;
          return m && [m.kind, m.tab, m.opener?.textContent];
        })
      )
      .toEqual(['history', 'versions', 'Open Saved versions']);
  });

  it('in the editor’s chat, cites Help only under a turn that ended with its answer, never a guest’s or an undone one', async () => {
    const turn = (status: string, extra: Record<string, unknown> = {}) => ({
      id: 'm_a',
      role: 'assistant',
      text: 'Choose Import.',
      time: '2026-12-15T00:00:00.000Z',
      runId: 'run_a',
      ...extra,
      result: { status, summary: 'Choose Import.', changes: [], validation: [], canUndo: false, helpSources: [{ ref: EXISTING }] }
    });
    const showMessage = (m: unknown, conversation: string, reverted = false) =>
      page.evaluate(([x, c, r]) => (globalThis as unknown as { showMessage: (...a: unknown[]) => void }).showMessage(x, c, r), [
        m,
        conversation,
        reverted
      ] as const);
    for (const [m, reverted] of [
      [turn('failed'), false],
      [turn('cancelled'), false],
      [turn('running'), false],
      [turn('completed', { guest: { id: 'g1', name: 'Guest' } }), false],
      [turn('completed'), true]
    ] as const) {
      await showMessage(m, 'c_one', reverted);
      await page.waitForTimeout(100);
      expect(await sources().count()).toBe(0);
    }
    expect(await reads()).toEqual([]);
    for (const status of ['completed', 'partial', 'no-changes']) {
      await showMessage(turn(status), 'c_one');
      await sources().waitFor();
      expect(await rows()).toEqual(['Import into this project\nRead in Studio Help']);
    }
  });

  it('in the editor’s chat, follows nothing once the conversation has moved on or the chat is hidden', async () => {
    const m = {
      id: 'm_a',
      role: 'assistant',
      text: 'Choose Import.',
      time: '2026-12-15T00:00:00.000Z',
      runId: 'run_a',
      result: {
        status: 'no-changes',
        summary: 'Choose Import.',
        changes: [],
        validation: [],
        canUndo: false,
        helpSources: [{ ref: EXISTING }]
      }
    };
    await page.evaluate((x) => (globalThis as unknown as { showMessage: (...a: unknown[]) => void }).showMessage(x, 'c_one'), m);
    const action = page.getByRole('button', { name: 'Open WordPress import' });
    // A move to another conversation asked for, before it lands, is enough.
    for (const away of [{ conversation: { id: 'c_fork', messages: [m] } }, { aiOpen: false }, 'navigate']) {
      // Pressed while Import's way in waits (an entry saving), and the conversation switched or the chat hidden meanwhile.
      await page.evaluate(() => {
        const w = globalThis as unknown as { importGate: Promise<void> | null; openGate: () => void };
        w.importGate = new Promise((go) => (w.openGate = go));
      });
      const waited = await page.evaluate<number>('window.waiting ?? 0');
      await action.click();
      // Under way: the switch lands while it waits.
      await expect.poll(() => page.evaluate<number>('window.waiting ?? 0')).toBe(waited + 1);
      await page.evaluate((s) => {
        const w = globalThis as unknown as { setStore: (s: unknown) => void; openGate: () => void };
        w.setStore(s);
        w.openGate();
      }, away);
      await expect.poll(() => page.evaluate('window.imports.length')).toBe(1);
      expect(await page.evaluate('window.imports[0][3]')).toBe(false);
      expect(await page.evaluate(() => (globalThis as unknown as { store: () => { modal: unknown } }).store().modal)).toBe(null);
      await page.evaluate(() => {
        const w = globalThis as unknown as { imports: unknown[]; importGate: unknown };
        w.imports = [];
        w.importGate = null;
      });
      await page.evaluate((x) => (globalThis as unknown as { showMessage: (...a: unknown[]) => void }).showMessage(x, 'c_one'), m);
    }
    // Back as it was, it opens Import.
    await action.click();
    await expect.poll(() => page.evaluate('window.imports')).toEqual([['wordpress', 'Open WordPress import', null, true]]);
  });

  it('on Welcome, offers the guide to importing from WordPress and never the editor’s Import', async () => {
    await show([{ ref: NEW }, { ref: EXISTING }, { ref: FILES }], 'welcome');
    await sources().waitFor();
    expect(await rows()).toEqual([
      'Start a new project from WordPress\nRead in Studio Help',
      'Import into this project\nRead in Studio Help',
      'Which file to choose\nRead in Studio Help'
    ]);
    expect(await page.getByRole('button', { name: 'Open WordPress import' }).count()).toBe(0);
    const guide = page.getByRole('button', { name: 'Show the WordPress import guide' });
    expect(await guide.count()).toBe(1);
    await guide.click();
    await expect.poll(() => page.evaluate('window.guide')).toEqual([['wordpress', 'Show the WordPress import guide']]);
  });

  it('says its words in the editor’s language, and marks a heading not yet translated as English', async () => {
    await page.evaluate(`window.setLocale('ar')`);
    await show([{ ref: EXISTING }, { ref: FILES }], 'project', {});
    const list = page.getByRole('list', { name: 'من مساعدة Studio' });
    await list.waitFor();
    expect(await list.locator('.location-path').allInnerTexts()).toEqual(['الاستيراد إلى هذا المشروع', 'Which file to choose']);
    expect(
      await list.locator('.location-path').evaluateAll((els) =>
        els.map((e) => {
          const el = e as unknown as { getAttribute(name: string): string | null };
          return [el.getAttribute('lang'), el.getAttribute('dir')];
        })
      )
    ).toEqual([
      [null, null],
      ['en', 'ltr']
    ]);
    expect(await list.locator('.location-where').first().innerText()).toBe('اقرأ في مساعدة Studio');
    expect(await list.getByRole('button', { name: 'فتح استيراد WordPress' }).count()).toBe(1);
    await expect.poll(reads).toContain(EXISTING);
    // Read in the editor's language.
    expect(await page.evaluate<string[]>(`window.calls.filter((c) => c[0] === 'help.read').map((c) => c[2])`)).toContain('ar');
  });

  it('never makes a link the answer’s own words write to Help into a way there', async () => {
    await page.evaluate(() => {
      const w = globalThis as unknown as { text: string };
      w.text = 'See [Import](help:importing.wordpress#existing-project) or [the guide](https://example.com/guide).';
    });
    await show([], 'project', {});
    // A click on the words the link would have had.
    const at = await page.evaluate<{ x: number; y: number } | null>(`(() => {
      const walk = document.createTreeWalker(document.querySelector('#answer .text'), NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const i = n.textContent.indexOf('Import');
        if (i < 0) continue;
        const range = document.createRange();
        range.setStart(n, i);
        range.setEnd(n, i + 'Import'.length);
        const r = range.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      }
      return null;
    })()`);
    expect(at).not.toBeNull();
    await page.mouse.click(at!.x, at!.y);
    await page.waitForTimeout(100);
    expect(await help().count()).toBe(0);
    expect(
      await page
        .locator('#answer .text a')
        .evaluateAll((as) => as.map((a) => (a as unknown as { getAttribute(name: string): string | null }).getAttribute('href')))
    ).toEqual(['https://example.com/guide']);
    expect(await sources().count()).toBe(0);
  });
});
