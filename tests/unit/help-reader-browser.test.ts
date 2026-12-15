/**
 * The Studio Help reader (#5809) in a real browser, with the editor's stylesheets and the app's own section reader
 * behind a stand-in bridge, under React's StrictMode: it opens on the topics or at a section, however far down that is;
 * links, Back and Escape go where they say with focus following; an answer another has overtaken is dropped; a page
 * that isn't there, Help that can't be read and words not yet translated each say so; and it only ever lists and reads
 * unless something is typed in its search (#5811), which waits for typing to pause and composing to finish, drops an
 * answer that a newer search, a cleared field or closing has made obsolete, says when nothing matches or a search
 * fails, and opens a result whose Back returns to the query, the result and the place in the list.
 * Where Help is open, a section offers the one place Studio says it can take the person (#5812), in Help's place.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://help-reader.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = `
import ${src('renderer/src/styles/index.css')};
import { createElement as h, Fragment, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { listHelpSections, readHelpSection } from ${src('shared/help-docs/reader')};
import { HelpReader } from ${src('renderer/src/components/StudioHelp')};
import { ConfirmHost } from ${src('renderer/src/components/ConfirmDialog')};
import { followEditorLocale, setEditorLocale, useI18n } from ${src('renderer/src/lib/i18n')};
import { useStore } from ${src('renderer/src/store')};

const section = (ref, heading, markdown, destinations = []) => ({ ref, anchor: ref.split('#')[1] ?? null, heading, markdown, text: markdown, destinations });
const filler = Array.from({ length: 30 }, (_, i) => 'Paragraph ' + (i + 1) + ' of the opening.').join('\\n\\n');
const content = { locales: [
  { locale: 'en', articles: [
    { id: 'a.one', title: 'First topic', summary: 'One.', sections: [
      section('a.one', 'First topic', 'See [the far part](help:a.one#far), [the other topic](help:b.two#part), [a page that went](help:b.two#gone) or [the website](https://example.com/guide).\\n\\n' + filler),
      section('a.one#far', 'The far part', 'Far down. Back to [the start](help:a.one).', ['import.wordpress']),
      section('a.one#last', 'The last part', filler)
    ] },
    { id: 'b.two', title: 'Second topic', summary: 'Two.', sections: [
      // Names Studio doesn't know, and one typed in the text: neither goes anywhere.
      section('b.two#part', 'A part', 'Words of the part. Type import.wordpress or history.versions here.', ['constructor', 'import:wordpress', '__proto__']),
      section('b.two#end', 'The end', 'See [one](help:a.one) and [two](help:a.one#far).\\n\\n' + filler, ['welcome.wordpress', 'history.versions'])
    ] },
    { id: 'c.three', title: 'Third topic', summary: 'Three.', sections: [
      section('c.three#wide', 'Wide words', '[' + 'unbroken'.repeat(20) + '](help:a.one)\\n\\n~~~\\n' + 'code '.repeat(60) + '\\n~~~')
    ] }
  ] },
  { locale: 'ar', articles: [
    { id: 'b.two', title: 'الموضوع الثاني', summary: '٢', sections: [section('b.two#end', 'النهاية', '[اثنان](help:a.one#far) ثم [واحد](help:a.one).\\n\\n' + filler)] }
  ] }
] };
window.calls = [];
window.broken = {};
window.held = null;
// Each way an answer can go wrong, set for 'list' or 'read': an answer of its own, or a rejection with its own message.
const answer = async (what, make) => {
  if (window.held) await new Promise((go) => window.held.push(go));
  const wrong = window.broken[what];
  if (typeof wrong === 'string') throw new Error(wrong);
  return wrong ?? make();
};
answers['help.list'] = (locale) => answer('list', () => ({ status: 'ok', sections: listHelpSections(content, locale) }));
answers['help.read'] = (ref, locale) => answer('read', () => {
  const r = readHelpSection(content, ref, locale);
  return r.status === 'ok' ? r : { status: 'missing', ref };
});
// A stand-in for the search service: every section with all the words, best first in reading order, and the best
// again at the end, as a ranking that combines two may. Held in window.searches, each search can be answered in any
// order, and giving one up leaves it to answer late.
window.searched = [];
window.searchedIn = [];
window.searches = null;
const matches = (text, locale) => {
  const words = text.toLowerCase().split(/\\s+/).filter(Boolean);
  const hits = [];
  for (const s of listHelpSections(content, locale)) {
    const r = readHelpSection(content, s.ref, locale);
    if (r.status !== 'ok' || !words.every((w) => (r.section.heading + ' ' + r.section.text).toLowerCase().includes(w))) continue;
    hits.push({ ...s, rank: hits.length + 1, score: 1 / (hits.length + 1), excerpt: r.section.text.slice(0, 120) });
  }
  return hits.length ? [...hits, hits[0]] : hits;
};
answers['help.search'] = async ({ requestId, text, locale }) => {
  window.searched.push(text);
  window.searchedIn.push(locale + ' ' + text);
  const given = window.searches ? await new Promise((go) => window.searches.push({ text, id: requestId, go })) : null;
  const wrong = given ?? window.broken.search;
  if (typeof wrong === 'string') throw new Error(wrong);
  return wrong ?? { status: 'ok', hits: matches(text, locale) };
};
answers['help.cancelSearch'] = () => true;
/** Answers the oldest held search for \`text\`: with \`given\` when there is one (an answer, or a message to fail with). */
window.answerSearch = (text, given) => {
  const at = window.searches.findIndex((s) => s.text === text);
  if (at < 0) throw new Error('No search for ' + text + ' is held');
  window.searches.splice(at, 1)[0].go(given ?? null);
};
/** The request ID of the oldest held search for \`text\`. */
window.heldId = (text) => window.searches.find((s) => s.text === text)?.id;
followEditorLocale();
window.setLocale = setEditorLocale;
window.openHelp = (ref) => useStore.setState({ modal: { kind: 'help', ref } });
window.store = () => useStore.getState();
// Where Help is open (#5812): left out, its sections offer nothing.
window.here = undefined;
window.guide = [];
window.imports = [];
window.setHere = (surface, project) => {
  window.here = !surface ? undefined : surface === 'welcome'
    ? { surface, openWelcomeGuide: (platform, opener) => {
        window.guide.push([platform, opener?.id ?? null]);
        if (window.refuseGuide) return false;
        useStore.setState({ modal: null });
        return true;
      } }
    : { surface };
  useStore.setState({ snapshot: project ? { workspaceKey: 'w#1', ...project } : null, remote: { phase: (project && project.phase) || 'idle' } });
};
window.closeHelp = () => useStore.setState({ modal: null });
function App() {
  // Held for the whole window, as the app's own root does.
  useI18n('app');
  const modal = useStore((s) => s.modal);
  return h(Fragment, null, h('button', { id: 'opener', onClick: () => window.openHelp() }, 'Open Help'), modal?.kind === 'help' && h(HelpReader, { start: modal.ref, here: window.here }), h(ConfirmHost));
}
createRoot(document.getElementById('root')).render(h(StrictMode, null, h(App)));
window.ready = true;
`;

/** The preload bridge: every call is recorded by its path, and one with no answer here resolves to nothing. */
/**
 * Import's own way in, standing in for lib/actions so this bundle never takes in the editor: it waits as an entry's save
 * would while the test holds it (`window.importGate`), records what it was asked, and answers as the test says
 * (`window.importAnswer`), taking Help's place when it opens, as long as what asked still stands.
 */
const ACTIONS = `
import { useStore } from ${src('renderer/src/store')};
export async function importIntoSite(platform, handoff) {
  if (window.importGate) await window.importGate;
  const still = handoff.still();
  window.imports.push([platform, handoff.opener?.id ?? null, handoff.replacing === useStore.getState().modal, still]);
  const answer = still ? (window.importAnswer ?? 'opened') : 'gone';
  if (answer === 'opened') useStore.setState({ modal: { kind: 'import', platform, opener: handoff.opener } });
  return answer;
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
        name: 'help-reader',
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

describe.skipIf(!browserInstalled)('the Studio Help reader', { timeout: 30_000 }, () => {
  let browser: Browser;
  let files: Map<string, string | Uint8Array>;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];
  /** Something is typed in the search, so Help is searched as well as listed and read. */
  let searching: boolean;

  beforeAll(async () => {
    [files, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    errors = [];
    searching = false;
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
          body: `<!doctype html><html lang="en" dir="ltr"><meta charset="utf-8">${sheets.map((s) => `<link rel="stylesheet" href="/${s}">`).join('')}<body><div id="root"></div><script>${BRIDGE}</script><script type="module" src="/app.js"></script>`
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
    // Help is only ever listed and read: never searched unless something was typed, nor anything else of the app's
    // asked for by it.
    let asked: string[][];
    try {
      asked = await page.evaluate<string[][]>('window.calls');
    } finally {
      await context.close();
    }
    // A project put in the store (where Help is said to be open in one) is read for its draft copies by the store itself.
    const allowed = searching
      ? /^(help\.(list|read|search|cancelSearch)|app\.openExternal|project\.draftCopies)$/
      : /^(help\.(list|read)|app\.openExternal|project\.draftCopies)$/;
    expect(asked.map(([path]) => path).filter((p) => !allowed.test(p))).toEqual([]);
    expect(errors).toEqual([]);
  });

  const help = () => page.getByRole('dialog', { name: 'Studio Help' });
  const link = (name: string) => help().getByRole('link', { name, exact: true });
  /** What has focus: a heading (`# `), a field (`? ` and its label) or anything else, by its words (those it says, not a cue only seen). */
  const focused = () =>
    page.evaluate<string>(
      '((e) => { if (!e) return ""; if (e.tagName === "INPUT") return "? " + e.ariaLabel; const c = e.cloneNode(true); c.querySelectorAll("[aria-hidden=true]").forEach((x) => x.remove()); return (/^H[1-6]$/.test(e.tagName) ? "# " : "") + c.textContent; })(document.activeElement)'
    );
  const closeHelp = async () => {
    await page.evaluate('window.closeHelp()');
    await page.getByRole('dialog').waitFor({ state: 'detached' });
  };
  const openHelp = (ref?: string) => page.evaluate(`window.openHelp(${JSON.stringify(ref)})`);
  const scrolled = () => page.evaluate<number>(`document.querySelector('.modal-body').scrollTop`);
  /** How far a heading sits under the top of the scrolled page. */
  const fromTop = (heading: string) =>
    page.evaluate<number>(
      `(() => { const b = document.querySelector('.modal-body'); const h = [...b.querySelectorAll('h3, h4')].find((x) => x.textContent === ${JSON.stringify(heading)}); return h.getBoundingClientRect().top - b.getBoundingClientRect().top; })()`
    );
  const landedOn = async (heading: string) => {
    await expect.poll(focused).toBe(`# ${heading}`);
    const top = await fromTop(heading);
    expect(top, heading).toBeGreaterThanOrEqual(0);
    expect(top, heading).toBeLessThan(60);
  };

  it('opens on the topics, and goes to an article, a section below the fold, and back to each place and link', async () => {
    await page.locator('#opener').click();
    // Ready for typing, with the topics under the field.
    await expect.poll(focused).toBe('? Search Help');
    // Each guide's own row opens it from the start, which it shows but doesn't say: its name is the guide's.
    expect(await help().locator('.help-topics > li > a .help-topic-cue').allInnerTexts()).toEqual(Array(3).fill('Read from the start'));
    expect(
      await page.evaluate<string[]>(
        '[...document.querySelectorAll(".help-body a[href]")].map((a) => { const c = a.cloneNode(true); c.querySelectorAll("[aria-hidden=true]").forEach((x) => x.remove()); return c.textContent; })'
      )
    ).toEqual(['First topic', 'The far part', 'The last part', 'Second topic', 'A part', 'The end', 'Third topic', 'Wide words']);
    // Nothing is behind the topics, so no way back is drawn.
    expect(await help().getByRole('button').count()).toBe(1);

    await link('First topic').click();
    await landedOn('First topic');
    expect(await scrolled()).toBe(0);
    // Where Help isn't said to be open, a section offers nothing, and a destination's name is never drawn.
    expect(await help().innerText()).not.toContain('import.wordpress');
    expect(await help().locator('[data-help-action]').count()).toBe(0);

    await link('the far part').click();
    await landedOn('The far part');
    expect(await scrolled()).toBeGreaterThan(300);

    // Left from somewhere other than where it landed.
    await page.evaluate(`document.querySelector('.modal-body').scrollTop -= 137`);
    const left = await scrolled();
    // What was read is shown again as it was, though Help can't be read any more.
    await link('the start').click();
    await landedOn('First topic');
    await page.evaluate(`window.broken = { list: { status: 'unavailable' } }`);
    await help().getByRole('button', { name: 'Back' }).click();
    await expect.poll(focused).toBe('the start');
    expect(await scrolled()).toBe(left);
    await help().getByRole('button', { name: 'Back' }).click();
    await expect.poll(focused).toBe('the far part');
    expect(await scrolled()).toBe(0);
    await help().getByRole('button', { name: 'Back' }).click();
    await expect.poll(focused).toBe('First topic');
    await help().getByRole('link', { name: 'The last part' }).waitFor();

    await page.keyboard.press('Escape');
    await help().waitFor({ state: 'detached' });
    await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe('opener');
  });

  it('opens straight at a section, with all the topics as the way on', async () => {
    await page.locator('#opener').focus();
    await openHelp('a.one#far');
    await landedOn('The far part');
    expect(await help().getByRole('button', { name: 'Back' }).count()).toBe(0);
    await help().getByRole('button', { name: 'All topics' }).click();
    await link('Second topic').waitFor();
    await expect.poll(focused).toBe('? Search Help');
    await help().getByRole('button', { name: 'Close' }).click();
    await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe('opener');
    // Opened again with its code already here, it lands as it did the first time.
    await openHelp('b.two');
    await landedOn('Second topic');
  });

  it('asks before opening a website, and Escape answers that question alone', async () => {
    await openHelp('a.one');
    await link('the website').click();
    const question = page.getByRole('dialog', { name: 'Open this link in your browser?' });
    await question.waitFor();
    expect(await question.innerText()).toContain('https://example.com/guide');
    await page.keyboard.press('Escape');
    await question.waitFor({ state: 'detached' });
    await expect.poll(focused).toBe('the website');
    expect(await page.evaluate<string[][]>('window.calls')).not.toContainEqual(['app.openExternal', 'https://example.com/guide']);
    // However it is pressed, it is asked about, and the window goes nowhere itself.
    for (const button of ['left', 'middle'] as const) {
      await link('the website').click({ button });
      await question.waitFor();
      await question.getByRole('button', { name: 'Cancel' }).click();
      await question.waitFor({ state: 'detached' });
    }
    expect((await page.evaluate<string[][]>('window.calls')).map(([path]) => path)).not.toContain('app.openExternal');
    expect(context.pages()).toHaveLength(1);
    expect(page.url()).toBe(`${SITE}/`);
    await link('the website').press('Enter');
    await question.getByRole('button', { name: 'Open in browser' }).click();
    await expect.poll(() => page.evaluate<string[][]>('window.calls')).toContainEqual(['app.openExternal', 'https://example.com/guide']);
    // A reader that closes with its question up takes the question with it.
    await link('the website').click();
    await question.waitFor();
    await page.evaluate('window.closeHelp()');
    await question.waitFor({ state: 'detached' });
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('asks about a website in the editor’s language', async () => {
    await page.evaluate('window.setLocale("zh-TW")');
    await openHelp('a.one');
    await page.getByRole('link', { name: 'the website' }).click();
    const question = page.getByRole('dialog', { name: '要在瀏覽器中開啟此連結嗎？' });
    await question.waitFor();
    expect(await question.getByRole('button').allInnerTexts()).toEqual(['', '取消', '在瀏覽器中開啟']);
    await question.getByRole('button', { name: '關閉' }).click();
    await page.evaluate('window.setLocale("en")');
  });

  it('gives focus to a page that arrived under a question once that is answered', async () => {
    await openHelp('a.one');
    await link('the other topic').waitFor();
    await page.evaluate('window.held = []');
    await link('the other topic').click();
    await expect.poll(() => page.evaluate('window.held.length')).toBe(1);
    await link('the website').click();
    const question = page.getByRole('dialog', { name: 'Open this link in your browser?' });
    await question.waitFor();
    await page.evaluate('(() => { const all = window.held; window.held = null; all.forEach((go) => go()); })()');
    await page.locator('.help-article h3', { hasText: 'Second topic' }).waitFor();
    await expect.poll(focused).toBe('Cancel');
    await page.keyboard.press('Escape');
    await question.waitFor({ state: 'detached' });
    await expect.poll(focused).toBe('# A part');
  });

  it('says a page isn’t in Help, and Back returns to the link', async () => {
    await openHelp('a.one');
    await link('a page that went').click();
    await expect.poll(focused).toBe('# This page isn’t in Help');
    await help().getByRole('button', { name: 'Back' }).click();
    await expect.poll(focused).toBe('a page that went');
    await closeHelp();
    for (const ref of ['gone.article', 'a.one#gone', '../../package.json']) {
      await openHelp(ref);
      await expect.poll(focused).toBe('# This page isn’t in Help');
      expect(await help().innerText(), ref).not.toContain(ref);
      await closeHelp();
    }
    // Gone between the list and the reading.
    await page.evaluate(`window.broken = { read: { status: 'missing', ref: 'a.one#far' } }`);
    await openHelp('a.one#far');
    await expect.poll(focused).toBe('# This page isn’t in Help');
  });

  it('says Help can’t be opened, whatever went wrong, and Try again opens the page asked for', async () => {
    for (const broken of [
      { list: { status: 'unavailable' } },
      { list: { status: 'ok', sections: [] } },
      { list: 'ENOENT /help/content.json' },
      { read: { status: 'unavailable' } },
      { read: 'ENOENT /help/content.json' }
    ]) {
      await page.evaluate(`window.broken = ${JSON.stringify(broken)}`);
      await openHelp('a.one#far');
      await expect.poll(focused).toBe('# Help can’t be opened');
      expect(await help().innerText()).not.toContain('ENOENT');
      await page.evaluate('window.broken = {}');
      await help().getByRole('button', { name: 'Try again' }).click();
      await landedOn('The far part');
      await closeHelp();
    }
  });

  it('can be closed while its code loads, and says so and tries again when it can’t be', async () => {
    const chunk = (url: URL) => url.pathname.startsWith('/chunks/HelpReader');
    let go = () => {};
    const held = new Promise<void>((done) => (go = done));
    await page.route(chunk, async (route) => {
      await held;
      await route.abort();
    });
    await page.locator('#opener').click();
    await help().getByText('Opening Help…').waitFor();
    await page.keyboard.press('Escape');
    await help().waitFor({ state: 'detached' });
    await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe('opener');
    await page.locator('#opener').click();
    go();
    await help().getByRole('alert').getByText('Help can’t be opened').waitFor();
    await help().getByRole('button', { name: 'Try again' }).waitFor();
    await page.keyboard.press('Escape');
    await help().waitFor({ state: 'detached' });
    await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe('opener');
  });

  it('keeps the page shown until the next has been read, and drops an answer another has overtaken', async () => {
    await openHelp('a.one');
    await link('the other topic').waitFor();
    await page.evaluate('window.held = []');
    await link('the other topic').click();
    await link('the other topic').click();
    await expect.poll(() => page.evaluate('window.held.length')).toBeGreaterThan(0);
    await help().getByRole('heading', { name: 'First topic' }).waitFor();
    await link('the far part').click();
    await expect.poll(() => page.evaluate('document.querySelector(".help-body").ariaBusy')).toBe('true');
    // The last page asked for is answered first, and what was asked before it changes nothing when it comes, or fails.
    await page.evaluate('(() => { window.late = window.held; window.held = null; window.late.pop()(); })()');
    await landedOn('The far part');
    await expect.poll(() => page.evaluate('document.querySelector(".help-body").ariaBusy')).toBe('false');
    await page.evaluate(`(() => { window.late.pop()(); window.broken = { list: 'too late' }; window.late.forEach((go) => go()); })()`);
    await page.waitForTimeout(200);
    await landedOn('The far part');
    await page.evaluate('window.broken = {}');
    // One step back is the page they were followed from, and one more is all the topics.
    await help().getByRole('button', { name: 'Back' }).click();
    await expect.poll(focused).toBe('the far part');
    await help().getByRole('button', { name: 'All topics' }).waitFor();
    expect(await help().getByRole('button', { name: 'Back' }).count()).toBe(0);
  });

  it('reads right to left in Arabic, with what isn’t translated in English and saying so', async () => {
    await openHelp('b.two#end');
    await landedOn('The end');
    await link('one').click();
    await landedOn('First topic');
    // The language changes under the open reader: the page stays where it is, and says it is in English.
    await page.evaluate(`document.querySelector('.modal-body').scrollTop = 120`);
    await page.evaluate('window.setLocale("ar")');
    const arabic = page.getByRole('dialog', { name: 'مساعدة Studio' });
    await arabic.getByText('لم يُترجم هذا الموضوع بعد', { exact: false }).waitFor();
    expect(await scrolled()).toBe(120);
    // Back finds the link that was followed by where it goes: the translation has it second.
    await arabic.getByRole('button', { name: 'رجوع' }).click();
    await expect.poll(focused).toBe('واحد');
    await arabic.getByText('لم تُترجم بعض أجزاء هذا الموضوع بعد', { exact: false }).waitFor();
    const directions = (what: string) =>
      page.evaluate(`[...document.querySelectorAll(${JSON.stringify(what)})].map((s) => [s.lang, getComputedStyle(s).direction])`);
    expect(await directions('.help-article section')).toEqual([
      ['en', 'ltr'],
      ['', 'rtl']
    ]);
    // Any of it translated, the article has its title in Arabic.
    expect(await directions('.help-article h3')).toEqual([['', 'rtl']]);
    await arabic.getByRole('button', { name: 'كل المواضيع' }).click();
    await arabic.getByRole('link', { name: 'الموضوع الثاني' }).waitFor();
    expect(await arabic.getByRole('link', { name: 'الموضوع الثاني' }).getAttribute('lang')).toBeNull();
    expect(await arabic.getByRole('link', { name: 'First topic' }).getAttribute('lang')).toBe('en');
    // Opened far down, what it says of the language is still in sight.
    await arabic.getByRole('link', { name: 'The far part' }).click();
    await landedOn('The far part');
    expect(await arabic.getByText('لم يُترجم هذا الموضوع بعد', { exact: false }).isVisible()).toBe(true);
    expect(await page.evaluate(`document.querySelector('.modal-head').textContent`)).toContain('لم يُترجم');
    await page.evaluate('window.setLocale("en")');
  });

  /** The places the sections on screen offer, by name, with their button's words or the note in its place. */
  const offered = () =>
    page.evaluate<string[][]>(
      `[...document.querySelectorAll('[role="dialog"] [data-help-action]')].map((e) => [e.dataset.helpAction, (e.querySelector('button') ?? e).textContent])`
    );

  it('offers a section’s place in a project, and opens Saved versions in Help’s place with focus to go back', async () => {
    await page.evaluate(`window.setHere('project', {})`);
    await page.locator('#opener').focus();
    await openHelp('b.two#end');
    await landedOn('The end');
    // Names Studio doesn't know, Welcome's guide and the words of the text offer nothing.
    expect(await offered()).toEqual([['history.versions', 'Open Saved versions']]);
    await help().getByRole('button', { name: 'Open Saved versions' }).press('Enter');
    await help().waitFor({ state: 'detached' });
    expect(
      await page.evaluate(`(() => { const m = window.store().modal; return [m.kind, m.tab, m.focus, m.opening, m.opener?.id]; })()`)
    ).toEqual(['history', 'versions', 'tab', 'w#1', 'opener']);
    expect(await page.evaluate('window.imports')).toEqual([]);
  });

  it('opens Import at WordPress in Help’s place, and stays with a note when Import says it can’t', async () => {
    await page.evaluate(`window.setHere('project', {})`);
    await page.locator('#opener').focus();
    await openHelp('a.one#far');
    await landedOn('The far part');
    expect(await offered()).toEqual([['import.wordpress', 'Open WordPress import']]);
    const open = help().getByRole('button', { name: 'Open WordPress import' });
    for (const [answer, note] of [
      ['unsaved', 'The entry you’re writing has a change that couldn’t be saved. Close Help to see the note beside it, then try again.'],
      ['busy', 'Another import is under way in this project. Close Help to see it, and try again once it has finished.']
    ]) {
      await page.evaluate(`window.importAnswer = ${JSON.stringify(answer)}`);
      await open.click();
      await help().getByRole('status').filter({ hasText: note }).waitFor();
      // Help stays at the section, the button saying why.
      expect(await open.getAttribute('aria-describedby')).toBeTruthy();
      expect(await page.evaluate('window.store().modal.kind')).toBe('help');
    }
    await page.evaluate('window.importAnswer = undefined');
    await open.click();
    await help().waitFor({ state: 'detached' });
    expect(await page.evaluate('window.imports')).toEqual([
      ['wordpress', 'opener', true, true],
      ['wordpress', 'opener', true, true],
      ['wordpress', 'opener', true, true]
    ]);
    expect(await page.evaluate('[window.store().modal.kind, window.store().modal.platform]')).toEqual(['import', 'wordpress']);
  });

  it('gives Import up when Help moves to another page while Import is on its way', async () => {
    await page.evaluate(`window.setHere('project', {})`);
    await openHelp('a.one#far');
    await landedOn('The far part');
    await page.evaluate('void (window.importGate = new Promise((go) => (window.openGate = go)))');
    await help().getByRole('button', { name: 'Open WordPress import' }).click();
    // A link followed meanwhile, its page still being read while the far part shows.
    await page.evaluate('window.held = []');
    await link('the start').click();
    await expect.poll(() => page.evaluate('window.held.length')).toBeGreaterThan(0);
    await page.evaluate('window.openGate()');
    await expect.poll(() => page.evaluate('window.imports.length')).toBe(1);
    expect(await page.evaluate('window.imports[0][3]')).toBe(false);
    expect(await page.evaluate('window.store().modal.kind')).toBe('help');
    await page.evaluate('(() => { const all = window.held; window.held = null; all.forEach((go) => go()); })()');
    await landedOn('First topic');
  });

  it('says why a project’s place can’t be reached here, with nothing to press', async () => {
    for (const [project, note] of [
      [{ readOnly: { reason: 'Another app has it open.' } }, 'This project is open read-only, so nothing can be imported into it.'],
      [{ phase: 'admitted' }, 'This is done on the computer that hosts this live session.']
    ] as const) {
      await page.evaluate(`window.setHere('project', ${JSON.stringify(project)})`);
      await openHelp('a.one#far');
      await landedOn('The far part');
      expect(await offered()).toEqual([['import.wordpress', note]]);
      expect(await help().getByRole('button', { name: 'Open WordPress import' }).count()).toBe(0);
      await closeHelp();
    }
    // Another computer's live session, in the viewer.
    await page.evaluate(`window.setHere('viewer', {})`);
    await openHelp('b.two#end');
    await landedOn('The end');
    expect(await offered()).toEqual([['history.versions', 'This is done on the computer that hosts this live session.']]);
    await closeHelp();
    // Read-only since Help opened, with the button focused: the note takes its place, and the focus.
    await page.evaluate(`window.setHere('project', {})`);
    await openHelp('a.one#far');
    await help().getByRole('button', { name: 'Open WordPress import' }).focus();
    await page.evaluate(`window.setHere('project', { readOnly: { reason: 'Another app has it open.' } })`);
    await expect.poll(focused).toBe('This project is open read-only, so nothing can be imported into it.');
    expect(await help().getByRole('button', { name: 'Open WordPress import' }).count()).toBe(0);
    expect(await page.evaluate('window.imports')).toEqual([]);
  });

  it('opens Welcome’s guide at WordPress on Welcome, and stays when Welcome can’t show it', async () => {
    await page.evaluate(`window.setHere('welcome')`);
    await page.locator('#opener').focus();
    await openHelp('b.two#end');
    await landedOn('The end');
    // A project's places are a project's: on Welcome only its own guide is offered.
    expect(await offered()).toEqual([['welcome.wordpress', 'Show the WordPress import guide']]);
    await page.evaluate('window.refuseGuide = true');
    const guide = help().getByRole('button', { name: 'Show the WordPress import guide' });
    await guide.click();
    // Declined (a project on its way to take Welcome's place), Help stays with nothing to say.
    await expect.poll(() => page.evaluate('window.guide.length')).toBe(1);
    expect(await help().locator('.help-action-note').innerText()).toBe('');
    await page.evaluate('window.refuseGuide = false');
    await guide.click();
    await help().waitFor({ state: 'detached' });
    expect(await page.evaluate('window.guide')).toEqual([
      ['wordpress', 'opener'],
      ['wordpress', 'opener']
    ]);
    await openHelp('a.one#far');
    await landedOn('The far part');
    expect(await offered()).toEqual([]);
  });

  it('takes a section’s place only from the section it asked for', async () => {
    await page.evaluate(`window.setHere('project', {})`);
    // Every reading answers with the far part, which offers Import: only where the far part was asked for does it count.
    await page.evaluate(
      `window.broken = { read: { status: 'ok', section: { ref: 'a.one#far', article: 'a.one', anchor: 'far', articleTitle: 'First topic', heading: 'The far part', locale: 'en', markdown: 'Far.', text: 'Far.', destinations: ['import.wordpress'] } } }`
    );
    await openHelp('b.two');
    // Each answer is the far part's, so that is what shows, twice: neither was asked for as itself.
    await expect.poll(() => help().getByRole('heading', { name: 'The far part' }).count()).toBe(2);
    expect(await offered()).toEqual([]);
  });

  it('offers a place in the editor’s language and direction under words still in English', async () => {
    await page.evaluate(`window.setHere('project', {})`);
    await page.evaluate('window.setLocale("ar")');
    await openHelp('a.one#far');
    const arabic = page.getByRole('dialog', { name: 'مساعدة Studio' });
    const action = arabic.getByRole('button', { name: 'فتح استيراد WordPress' });
    await action.waitFor();
    expect(
      await page.evaluate(
        `(() => { const a = document.querySelector('[data-help-action]'); return [a.lang, getComputedStyle(a).direction, a.closest('section').lang]; })()`
      )
    ).toEqual(['ar', 'rtl', 'en']);
    await page.evaluate('window.setLocale("en")');
  });

  const field = () => help().getByRole('searchbox', { name: 'Search Help' });
  const status = () => help().getByRole('status');
  const results = () => help().locator('.help-results [data-help-link]').allInnerTexts();
  const searched = () => page.evaluate<string[]>('window.searched');
  const held = () => page.evaluate<number>('window.searches.length');
  const heldId = (text: string) => page.evaluate<string>(`window.heldId(${JSON.stringify(text)})`);
  /** The request IDs given up, in order. */
  const cancelled = async () =>
    (await page.evaluate<string[][]>('window.calls')).filter(([p]) => p === 'help.cancelSearch').map(([, id]) => id);

  it('searches once typing pauses, opens a result by keyboard at its heading, and Back returns to the query, result and place', async () => {
    searching = true;
    await page.setViewportSize({ width: 1100, height: 420 });
    await page.locator('#opener').click();
    await expect.poll(focused).toBe('? Search Help');
    // Showing the field searches nothing, and nor does typing until it pauses.
    expect(await searched()).toEqual([]);
    await page.keyboard.type('th', { delay: 30 });
    await page.waitForTimeout(120);
    expect(await searched()).toEqual([]);
    await page.keyboard.type('e');
    await expect.poll(results).toEqual(['First topic', 'The far part', 'The last part', 'A part', 'The end']);
    // Typed quickly, it was searched for once, and each section is listed once.
    expect(await searched()).toEqual(['the']);
    expect(await status().innerText()).toBe('5 sections match.');
    // Each result says which article it is in and how it starts.
    expect(await help().locator('.help-results li').nth(1).innerText()).toContain('First topic');
    expect(await help().locator('.help-results li').nth(1).innerText()).toContain('Far down.');
    expect(await link('The far part').getAttribute('aria-describedby')).toMatch(/-a .*-e$/);

    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
    await expect.poll(focused).toBe('The end');
    // The row with focus shows it.
    expect(await page.evaluate(`getComputedStyle(document.querySelector('.help-results li:has(:focus-visible)')).outlineStyle`)).toBe(
      'solid'
    );
    const at = await scrolled();
    expect(at).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await landedOn('The end');
    expect(await help().getByRole('searchbox').count()).toBe(0);

    await help().getByRole('button', { name: 'Back' }).click();
    await expect.poll(focused).toBe('The end');
    expect(await field().inputValue()).toBe('the');
    expect(await scrolled()).toBe(at);
    // Shown as it was found: nothing is searched for again, now or once typing would have paused.
    await page.waitForTimeout(400);
    expect(await searched()).toEqual(['the']);
    expect(await scrolled()).toBe(at);
    await expect.poll(focused).toBe('The end');

    // Up from the first result is the field again, and Escape there empties it before it closes Help.
    await link('First topic').focus();
    await page.keyboard.press('ArrowUp');
    await expect.poll(focused).toBe('? Search Help');
    await page.keyboard.press('Escape');
    await link('Second topic').waitFor();
    expect(await field().inputValue()).toBe('');
    expect(await scrolled()).toBe(0);
    await expect.poll(focused).toBe('? Search Help');

    // Another search, chosen by pointer, then Back and Clear.
    await page.keyboard.type('words');
    await expect.poll(results).toEqual(['A part', 'Wide words']);
    await link('A part').click();
    await landedOn('A part');
    await help().getByRole('button', { name: 'Back' }).click();
    await expect.poll(focused).toBe('A part');
    await help().getByRole('button', { name: 'Clear search' }).click();
    await link('Second topic').waitFor();
    await expect.poll(focused).toBe('? Search Help');
    await page.keyboard.press('Escape');
    await help().waitFor({ state: 'detached' });
    await expect.poll(() => page.evaluate('document.activeElement?.id')).toBe('opener');
    expect(await searched()).toEqual(['the', 'words']);
  });

  it('drops a late answer to a search a newer one replaced, and one given up by clearing, following a result or closing', async () => {
    searching = true;
    await openHelp();
    await expect.poll(focused).toBe('? Search Help');
    await page.evaluate('window.searches = []');
    // The same words, then others, then the same words again, all on their way at once.
    await page.keyboard.type('far');
    await expect.poll(held).toBe(1);
    const first = await heldId('far');
    await expect.poll(() => status().innerText()).toBe('Searching Help…');
    await field().fill('end');
    await expect.poll(held).toBe(2);
    const second = await heldId('end');
    await field().fill('far');
    await expect.poll(held).toBe(3);
    // Each was given up as the next was asked for, by its own ID.
    expect(await cancelled()).toEqual([first, second]);
    // The first "far" answers late, failing: the newer "far" still on its way, nothing changes.
    await page.evaluate('window.answerSearch("far", "too late")');
    await page.evaluate('window.answerSearch("end", { status: "ok", hits: [] })');
    await page.waitForTimeout(200);
    expect(await status().innerText()).toBe('Searching Help…');
    expect(await help().getByRole('button', { name: 'Try again' }).count()).toBe(0);
    await page.evaluate('window.answerSearch("far")');
    await expect.poll(results).toEqual(['First topic', 'The far part', 'The end']);
    expect(await status().innerText()).toBe('3 sections match.');

    // Cleared while one is on its way, it is given up, and its answer shows nowhere: not under the next search either.
    await field().fill('part');
    await expect.poll(held).toBe(1);
    const part = await heldId('part');
    await help().getByRole('button', { name: 'Clear search' }).click();
    await link('Second topic').waitFor();
    expect((await cancelled()).at(-1)).toBe(part);
    await page.evaluate('window.answerSearch("part")');
    await page.keyboard.type('words');
    await expect.poll(held).toBe(1);
    await page.waitForTimeout(200);
    expect(await status().innerText()).toBe('Searching Help…');
    expect(await help().locator('.help-results').count()).toBe(0);
    await page.evaluate('window.answerSearch("words")');
    await expect.poll(results).toEqual(['A part', 'Wide words']);

    // Cleared before it was asked for, nothing is asked.
    const before = (await searched()).length;
    await field().fill('wide');
    await field().fill('');
    await page.waitForTimeout(400);
    expect(await searched()).toHaveLength(before);

    // Typed into while a result's article is on its way, nothing is asked: the article opens where it was cited.
    await field().fill('far');
    await expect.poll(held).toBe(1);
    await page.evaluate('window.answerSearch("far")');
    await expect.poll(results).toEqual(['First topic', 'The far part', 'The end']);
    await page.evaluate('window.held = []');
    await link('The far part').click();
    await expect.poll(() => page.evaluate('window.held.length')).toBeGreaterThan(0);
    const asked = (await searched()).length;
    await field().pressSequentially(' down');
    await page.waitForTimeout(400);
    expect(await searched()).toHaveLength(asked);
    await page.evaluate('(() => { const all = window.held; window.held = null; all.forEach((go) => go()); })()');
    await landedOn('The far part');
    await page.waitForTimeout(200);
    await landedOn('The far part');

    // Closed while one is on its way, it is given up, and its answer goes nowhere.
    await help().getByRole('button', { name: 'Back' }).click();
    await expect.poll(focused).toBe('The far part');
    await field().fill('last');
    await expect.poll(held).toBe(1);
    const last = await heldId('last');
    await closeHelp();
    expect((await cancelled()).at(-1)).toBe(last);
    await page.evaluate('window.answerSearch("last")');
    await page.waitForTimeout(200);
    expect(await page.getByRole('dialog').count()).toBe(0);
  });

  it('waits for an input method to finish composing before it searches, whatever happens meanwhile', async () => {
    searching = true;
    await openHelp();
    await expect.poll(focused).toBe('? Search Help');
    const cdp = await context.newCDPSession(page);
    // A key typed just before composing starts is waiting to be searched for: composing gives that up too.
    await page.keyboard.type('w');
    await cdp.send('Input.imeSetComposition', { text: 'or', selectionStart: 2, selectionEnd: 2 });
    await cdp.send('Input.imeSetComposition', { text: 'ords', selectionStart: 4, selectionEnd: 4 });
    expect(await field().inputValue()).toBe('words');
    // A change of language while composing searches nothing either.
    await page.evaluate('window.setLocale("zh-CN")');
    await page.getByRole('searchbox', { name: '搜索帮助' }).waitFor();
    await page.waitForTimeout(500);
    expect(await searched()).toEqual([]);
    // Committed as it was composed, it is searched for once, in the language the editor is in now.
    await cdp.send('Input.insertText', { text: 'ords' });
    await expect.poll(() => page.evaluate<string[]>('window.searchedIn')).toEqual(['zh-CN words']);
    await page.locator('.help-results').getByRole('link', { name: 'Wide words' }).waitFor();
    await page.waitForTimeout(300);
    expect(await searched()).toEqual(['words']);
    await page.evaluate('window.setLocale("en")');
  });

  it('says when nothing matches, and offers Try again when a search fails, with the topics still a Clear away', async () => {
    searching = true;
    await openHelp();
    await expect.poll(focused).toBe('? Search Help');
    await page.keyboard.type('zebra');
    await expect
      .poll(() => status().innerText())
      .toBe('No section matches “zebra”. Try other words, or clear the search to see every topic.');
    expect(await help().getByRole('button', { name: 'Try again' }).count()).toBe(0);

    for (const [broken, says] of [
      [{ status: 'unavailable' }, 'Help can’t be searched right now. You can still clear the search and read any topic.'],
      ['ENOENT /help/index.json', 'Help can’t be searched right now. You can still clear the search and read any topic.'],
      [{ status: 'busy' }, 'Help is busy with other searches. Try again in a moment.'],
      [{ status: 'cancelled' }, 'Help is busy with other searches. Try again in a moment.']
    ] as const) {
      await page.evaluate(`window.broken = { search: ${JSON.stringify(broken)} }`);
      await field().fill('');
      await field().fill('the end');
      await expect.poll(() => status().innerText()).toBe(says);
      expect(await help().innerText()).not.toContain('ENOENT');
      // Recovered, Try again finds it.
      await page.evaluate('window.broken = {}');
      await help().getByRole('button', { name: 'Try again' }).click();
      await expect.poll(results).toEqual(['The end']);
    }

    // A failed search keeps nothing from being read.
    await page.evaluate(`window.broken = { search: { status: 'unavailable' } }`);
    await field().fill('far');
    await help().getByRole('button', { name: 'Try again' }).waitFor();
    await help().getByRole('button', { name: 'Clear search' }).click();
    await link('The far part').click();
    await landedOn('The far part');
  });

  it('searches in the editor’s language, right to left, with words not yet translated marked as English', async () => {
    searching = true;
    await page.evaluate('window.setLocale("ar")');
    await openHelp();
    const arabic = page.getByRole('dialog', { name: 'مساعدة Studio' });
    const box = arabic.getByRole('searchbox', { name: 'البحث في المساعدة' });
    await expect.poll(focused).toBe('? البحث في المساعدة');
    await page.keyboard.type('opening');
    await arabic.locator('.help-results').waitFor();
    expect(await arabic.getByRole('status').innerText()).toMatch(/^يطابق .+ أقسام\.$/);
    const rows = arabic.locator('.help-results li');
    expect(await rows.locator('a').allInnerTexts()).toEqual(['First topic', 'The last part', 'النهاية']);
    // What isn't translated says it is English; a translated section and its article's title don't.
    expect(await rows.nth(0).locator('a').getAttribute('lang')).toBe('en');
    expect(await rows.nth(1).locator('.help-result-article').getAttribute('lang')).toBe('en');
    expect(await rows.nth(2).locator('a').getAttribute('lang')).toBeNull();
    expect(await rows.nth(2).locator('.help-result-article').innerText()).toBe('الموضوع الثاني');
    expect(await rows.nth(2).locator('.help-result-article').getAttribute('lang')).toBeNull();
    await box.fill('far');
    await expect.poll(() => arabic.locator('.help-results a').first().getAttribute('lang')).toBe('en');
    expect(await page.evaluate(`getComputedStyle(document.querySelector('.help-search')).direction`)).toBe('rtl');
    await expect.poll(() => page.evaluate<string[]>('window.searchedIn.at(-1)')).toBe('ar far');
    await expect.poll(() => arabic.locator('.help-results a').allInnerTexts()).toEqual(['First topic', 'The far part', 'النهاية']);
    // The language changes under it: what is typed is looked for again in the new one, and the list follows.
    await page.evaluate('window.setLocale("en")');
    await help().getByRole('searchbox', { name: 'Search Help' }).waitFor();
    await expect.poll(() => page.evaluate<string[]>('window.searchedIn.at(-1)')).toBe('en far');
    await expect.poll(results).toEqual(['First topic', 'The far part', 'The end']);
    expect(await field().inputValue()).toBe('far');

    // Changed while a result is read, Back still lands on that result, and the list is found again in the new language.
    await link('The far part').focus();
    await page.keyboard.press('Enter');
    await landedOn('The far part');
    await page.evaluate('window.setLocale("ar")');
    await arabic.getByRole('button', { name: 'رجوع' }).click();
    await expect.poll(focused).toBe('The far part');
    await expect.poll(() => page.evaluate<string[]>('window.searchedIn.at(-1)')).toBe('ar far');
    await expect.poll(() => arabic.locator('.help-results a').allInnerTexts()).toEqual(['First topic', 'The far part', 'النهاية']);
    await expect.poll(focused).toBe('The far part');
    // Found again in another language without the result that has focus, focus goes back to the field.
    await page.evaluate(`window.broken = { search: { status: 'ok', hits: [] } }`);
    await page.evaluate('window.setLocale("en")');
    await help().getByRole('status').getByText('No section matches “far”', { exact: false }).waitFor();
    await expect.poll(focused).toBe('? Search Help');
    await page.evaluate('window.broken = {}');
  });

  it('fits a narrow window, long words and code included, in light and dark', async () => {
    await page.setViewportSize({ width: 420, height: 560 });
    for (const appearance of ['light', 'dark']) {
      await page.evaluate(`document.documentElement.dataset.appearance = ${JSON.stringify(appearance)}`);
      await openHelp('c.three');
      await landedOn('Third topic');
      const box = (await help().boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(420);
      expect(
        await page.evaluate(`(() => { const b = document.querySelector('.modal-body'); return b.scrollWidth - b.clientWidth; })()`)
      ).toBe(0);
      // A long line of code scrolls in its own box, which the keyboard reaches.
      expect(
        await page.evaluate(
          `(() => { const p = document.querySelector('.help-article pre'); return p.scrollWidth > p.clientWidth && p.tabIndex === 0; })()`
        )
      ).toBe(true);
      await page.evaluate('window.closeHelp()');
      await help().waitFor({ state: 'detached' });
    }
    // A long query and a result with long words fit too.
    searching = true;
    await openHelp();
    await expect.poll(focused).toBe('? Search Help');
    await page.keyboard.type('unbroken'.repeat(4));
    await help().locator('.help-results').waitFor();
    expect(
      await page.evaluate(`(() => { const b = document.querySelector('.modal-body'); return b.scrollWidth - b.clientWidth; })()`)
    ).toBe(0);
    const clear = (await help().getByRole('button', { name: 'Clear search' }).boundingBox())!;
    const input = (await field().boundingBox())!;
    expect(clear.x + clear.width).toBeLessThanOrEqual(input.x + input.width);
  });
});
