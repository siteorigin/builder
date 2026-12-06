/**
 * A first Test of a source that fails once the source has answered (keys that are not id and title, say) shows the
 * records it sent, whether its details are read one by one or by a script (#2247): what the author writes the mapping
 * or the script against, without reading the API somewhere else. The real dialog runs in a real browser.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { run } from './fixtures/seo-site';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://source-failed-sample.test';
const renderer = (path: string) => JSON.stringify(resolve('src/renderer/src', path));

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SourceDialog } from ${renderer('panels/SourceDialog')};`,
  `import { useStore } from ${renderer('store')};`,
  "flushSync(() => useStore.setState({ screen: 'editor', snapshot: { dir: '/projects/site', state: window.__project, revision: 1, workspaceKey: 'w1', conflicts: [], diagnostics: [] } }));",
  // Closing takes the dialog away, as the editor does; __reopen opens a new one, as opening the source's settings again does.
  "const root = createRoot(document.getElementById('root'));",
  'let opened = 0;',
  "const show = () => flushSync(() => root.render(h(SourceDialog, { key: ++opened, collectionId: 'team', draft: window.__draft, onClose: () => { window.__closed = (window.__closed || 0) + 1; flushSync(() => root.render(null)); } })));",
  'window.__reopen = show;',
  'window.__store = useStore;',
  'show();'
].join('\n');

/** The preload bridge: a Test answers with `window.__results` and a Save with `window.__saves`, one per call, and every other call answers nothing. */
const BRIDGE = `
  window.__results = [];
  window.__saves = [];
  window.__drafts = [];
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => (path === 'project.testSource' && window.__drafts.push(args[0]), Promise.resolve(path === 'project.sourceSecretNames' ? [] : path === 'project.testSource' ? window.__results.shift() : path === 'project.saveSource' ? window.__saves.shift() : path === 'on' ? () => {} : undefined))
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
        name: 'source-failed-sample',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The source dialog did not bundle');
  return chunk.code;
}

const VENDORS = [
  { vendor_uuid: 'v-1', company_title: 'Acme' },
  { vendor_uuid: 'v-2', company_title: 'Globex' }
];
const refused = (raw?: unknown[]) => ({
  ok: false,
  code: 'invalid',
  message: '“Vendors” could not be tested: a record has no ID (record 1).',
  ...(raw ? { raw } : {})
});
/** A script that stopped on the records it was given, as the Test says it. */
const stopped = (raw?: unknown[]) => ({
  ok: false,
  code: 'converter',
  message:
    '“Vendors” could not be tested: its converter could not put its records in shape (Its convert failed (line 3): item.missing is undefined).',
  ...(raw ? { raw } : {})
});
const passed = (raw: unknown[]) => ({
  ok: true,
  raw,
  records: [],
  total: raw.length,
  created: raw.length,
  updated: 0,
  unchanged: 0,
  unpublished: 0,
  removed: 0,
  kept: 0
});

describe.skipIf(!browserInstalled)('the records a failed first Test of a source read (#2247)', { timeout: 60_000 }, () => {
  let browser: Browser;
  let page: Page;
  let script = '';
  const errors: string[] = [];
  const state = run(createStarterState('blank', 'Test Studio', false), {
    type: 'collection.create',
    collectionId: 'team',
    name: 'Team',
    kind: 'structured'
  });
  const json = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

  beforeAll(async () => {
    const [bundled, launched] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
    script = bundled;
    browser = launched;
  }, 120_000);
  beforeEach(async () => {
    await page?.close();
    page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>window.__project=${json(state)};${BRIDGE}</script><script src="/app.js"></script>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.getByLabel('Address', { exact: true }).fill('https://api.example.com/vendors');
  });
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const answer = (...results: unknown[]) =>
    page.evaluate((r) => ((globalThis as unknown as { __results: unknown[] }).__results = r), results);
  const answerSave = (...results: unknown[]) =>
    page.evaluate((r) => ((globalThis as unknown as { __saves: unknown[] }).__saves = r), results);
  const note = () => records().locator('.sd-sample-stale').textContent();
  const testOnce = async () => {
    await page.getByTestId('source-test').click();
    await expect.poll(() => page.getByTestId('source-test').isEnabled()).toBe(true);
  };
  const records = () => page.getByTestId('source-sample-last');
  const focused = () =>
    page.evaluate(() => (globalThis as unknown as { document: { activeElement: { id: string } | null } }).document.activeElement?.id);

  it('shows them for a mapping, with the keys the details can be read from', async () => {
    await answer(refused(VENDORS));
    await testOnce();
    expect(await page.getByTestId('source-status').textContent()).toContain('a record has no ID');
    await expect.poll(() => records().isVisible()).toBe(true);
    expect(await records().getByRole('heading').textContent()).toBe('Records the source sent');
    const text = (await records().textContent()) ?? '';
    for (const word of [
      'The first 2 records the source sent at this test',
      'Record 1',
      'Record 2',
      'vendor_uuid',
      'company_title',
      'Globex'
    ])
      expect(text).toContain(word);
    expect(await note()).not.toContain('earlier settings');
    // The link beside the mapping takes the person to them, and so does the one beside the failure in the footer (#3048).
    for (const link of [
      page.locator('fieldset').getByRole('button', { name: 'See the records the source sent' }),
      page.getByTestId('source-status').getByRole('button', { name: 'See the records the source sent' })
    ]) {
      await page.getByTestId('source-test').focus();
      await link.click();
      await expect.poll(focused).toBe(await records().getByRole('heading').getAttribute('id'));
    }
    // Read with a mapping, they may not be what a script's fetchAll reads.
    await page.getByRole('radio', { name: 'By a script you write' }).check();
    expect(await note()).toContain('They were read with earlier settings for the source.');
    expect(errors).toEqual([]);
  });

  it('takes the person to them from the footer when the mapping could not read them (#3038)', async () => {
    await answer(refused(VENDORS));
    await testOnce();
    await page.getByTestId('source-status').getByRole('button', { name: 'See the records the source sent' }).click();
    await expect
      .poll(() =>
        page.evaluate(() => (globalThis as unknown as { document: { activeElement: { id: string } | null } }).document.activeElement?.id)
      )
      .toBe(await records().getByRole('heading').getAttribute('id'));
    // None when the Test failed before the source answered.
    await answer(refused());
    await testOnce();
    expect(await page.getByTestId('source-status').getByRole('button').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('keeps the settings it was closed on while terms a grouping lacks are added in Content (#3038)', async () => {
    const missing = {
      ok: false,
      code: 'invalid',
      message:
        '“Vendors” could not be tested: the source sent records that cannot be entries (the categories grouping is missing “Mains”, named at course in record 1: add it in Content, then sync again).',
      raw: VENDORS
    };
    await answer(missing);
    await page.getByLabel('Name', { exact: true }).fill('Vendors');
    await testOnce();
    expect(await page.getByTestId('source-status').textContent()).toContain(
      'Close this to add them: these settings stay as they are until you come back.'
    );
    await page.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __closed?: number }).__closed)).toBe(1);
    await page.evaluate(() => (globalThis as unknown as { __reopen: () => void }).__reopen());
    // Opened again, it is as it was left: nothing typed is lost, and nothing untested can be saved.
    expect(await page.getByLabel('Address', { exact: true }).inputValue()).toBe('https://api.example.com/vendors');
    expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('Vendors');
    expect(await page.getByTestId('source-kept').isVisible()).toBe(true);
    expect(await page.getByTestId('source-save').isDisabled()).toBe(true);
    // Escape closes it the same way: still kept.
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => (globalThis as unknown as { __closed?: number }).__closed)).toBe(2);
    await page.evaluate(() => (globalThis as unknown as { __reopen: () => void }).__reopen());
    expect(await page.getByLabel('Name', { exact: true }).inputValue()).toBe('Vendors');
    expect(await page.getByLabel('Address', { exact: true }).inputValue()).toBe('https://api.example.com/vendors');
    // Starting over goes back to the settings it was opened on, and closing those keeps nothing.
    await page.getByTestId('source-kept').getByRole('button', { name: 'Start over from the beginning' }).click();
    expect(await page.getByLabel('Address', { exact: true }).inputValue()).toBe('');
    expect(await page.getByTestId('source-kept').count()).toBe(0);
    await page.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
    await page.evaluate(() => (globalThis as unknown as { __reopen: () => void }).__reopen());
    expect(await page.getByLabel('Address', { exact: true }).inputValue()).toBe('');
    expect(await page.getByTestId('source-kept').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('keeps an assistant’s draft closed untouched, opening on it in place of what was kept before (#3038)', async () => {
    const close = async () => {
      await page.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
      await page.evaluate((d) => {
        const g = globalThis as unknown as { __reopen: () => void; __draft?: unknown };
        g.__draft = d ?? undefined;
        g.__reopen();
      }, null);
    };
    // The author's own settings are kept, then the assistant drafts others for the same collection.
    await page.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
    await page.evaluate(() => {
      const g = globalThis as unknown as { __reopen: () => void; __draft?: unknown };
      g.__draft = {
        sourceId: 'menu',
        name: 'Menu',
        adapter: 'rest',
        collectionId: 'team',
        config: { url: 'https://assistant.example/menu' }
      };
      g.__reopen();
    });
    expect(await page.getByLabel('Address', { exact: true }).inputValue()).toBe('https://assistant.example/menu');
    expect(await page.getByTestId('source-kept').count()).toBe(0);
    // Closed untouched, the assistant's draft is what the dialog opens on next, with a way back to the start.
    await close();
    expect(await page.getByLabel('Address', { exact: true }).inputValue()).toBe('https://assistant.example/menu');
    expect(await page.getByTestId('source-kept').isVisible()).toBe(true);
    expect(errors).toEqual([]);
  });

  it('never opens another opening of the project on settings kept for this one (#3038)', async () => {
    await page.locator('.modal-foot').getByRole('button', { name: 'Close', exact: true }).click();
    await page.evaluate(() => {
      const g = globalThis as unknown as {
        __reopen: () => void;
        __store: { setState: (s: unknown) => void; getState: () => { snapshot: object } };
      };
      g.__store.setState({ snapshot: { ...g.__store.getState().snapshot, workspaceKey: 'w2' } });
      g.__reopen();
    });
    expect(await page.getByLabel('Address', { exact: true }).inputValue()).toBe('');
    expect(await page.getByTestId('source-kept').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('clears records an earlier failed Test read when the source now sends none', async () => {
    await answer(refused(VENDORS), refused([]));
    await testOnce();
    await expect.poll(() => records().isVisible()).toBe(true);
    await testOnce();
    expect(await records().count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('never calls the records of a failed Test those of a passing one', async () => {
    await page.getByRole('radio', { name: 'By a script you write' }).check();
    await answer(stopped(VENDORS), stopped());
    await testOnce();
    expect(await page.getByRole('button', { name: 'See the records the source sent' }).first().isVisible()).toBe(true);
    await testOnce();
    // The script stopped again, with no records of its own: the first failure's are kept, said as an earlier test's.
    await expect.poll(() => records().isVisible()).toBe(true);
    expect(await note()).toContain('What the source sent at an earlier test');
    expect(await page.getByRole('button', { name: 'See records from an earlier test' }).first().isVisible()).toBe(true);
    expect(await page.getByText('last passing test').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('keeps the records a save’s script stopped on through the script’s repair', async () => {
    await page.getByRole('radio', { name: 'By a script you write' }).check();
    await answer(passed([{ id: 1, title: 'Acme' }]), stopped());
    await answerSave(stopped(VENDORS));
    await testOnce();
    await page.getByTestId('source-save').click();
    await expect.poll(() => records().isVisible()).toBe(true);
    await testOnce();
    expect(await records().isVisible()).toBe(true);
    expect(await note()).toContain('What the source sent at an earlier test');
    expect(errors).toEqual([]);
  });

  it('shows the records a save’s own Test was refused on', async () => {
    await answer(passed([{ id: 1, title: 'Acme' }]));
    await answerSave(refused(VENDORS));
    await testOnce();
    await page.getByTestId('source-save').click();
    await expect.poll(() => records().isVisible()).toBe(true);
    expect(await records().textContent()).toContain('company_title');
    expect(await page.getByTestId('source-status').textContent()).toContain('a record has no ID');
    expect(errors).toEqual([]);
  });

  it('shows them for a script, and those of a later failed Test in place of a passing one’s', async () => {
    await page.getByRole('radio', { name: 'By a script you write' }).check();
    await answer(passed([{ id: 1 }]), refused(VENDORS));
    await testOnce();
    expect(await records().count()).toBe(0);
    await testOnce();
    await expect.poll(() => records().isVisible()).toBe(true);
    expect(await records().getByRole('heading').textContent()).toBe('Records to check the script against');
    expect(await records().textContent()).toContain('company_title');
    expect(await records().textContent()).not.toContain('"id"');
    expect(errors).toEqual([]);
  });

  it('shows nothing when the Test failed before the source answered, and nothing of an empty answer', async () => {
    await answer(refused(), refused([]));
    await testOnce();
    expect(await page.getByTestId('source-status').textContent()).toContain('a record has no ID');
    expect(await records().count()).toBe(0);
    await testOnce();
    expect(await records().count()).toBe(0);
    expect(errors).toEqual([]);
  });
  it('shows the reply a Test found no list of records in, and fills the path from it (#3048)', async () => {
    const reply = {
      value: { clinic: { name: 'North', wards: { open: VENDORS } }, departments: [...VENDORS, '(37 more not shown here.)'] },
      paths: ['departments', 'clinic.wards.open'],
      clipped: true
    };
    await answer({
      ok: false,
      code: 'invalid',
      message: '“Vendors” could not be tested: the source sent records that cannot be entries (there is no list of records at the reply).',
      reply
    });
    await testOnce();
    const shown = page.getByTestId('source-reply');
    await expect.poll(() => shown.isVisible()).toBe(true);
    expect(await records().count()).toBe(0);
    expect(await shown.getByRole('heading').textContent()).toBe('Reply from the source');
    const text = (await shown.textContent()) ?? '';
    for (const word of ['Its reply is shortened here.', 'clinic', 'company_title', '37 more not shown here']) expect(text).toContain(word);
    // The footer takes the person to it.
    await page.getByTestId('source-status').getByRole('button', { name: 'See the reply from the source' }).click();
    await expect.poll(focused).toBe(await shown.getByRole('heading').getAttribute('id'));
    expect(await shown.textContent()).not.toContain('It is from the previous test');
    // A list it names is a click from being where the records are read, and the next Test reads it there.
    await shown.getByRole('button', { name: 'Read the records at clinic.wards.open' }).click();
    const path = page.getByLabel('Where the records are in a reply');
    expect(await path.inputValue()).toBe('clinic.wards.open');
    await expect.poll(focused).toBe(await path.getAttribute('id'));
    // Kept while the path is put right, said as the previous test's, with the path in use said so.
    expect(await shown.textContent()).toContain('It is from the previous test');
    expect(await shown.getByRole('button', { name: 'Read the records at clinic.wards.open' }).count()).toBe(0);
    expect(await shown.getByText('In use').count()).toBe(1);
    await answer(refused(VENDORS));
    await testOnce();
    const sent = await page.evaluate(
      () => (globalThis as unknown as { __drafts: { config: { itemsPath?: string } }[] }).__drafts.at(-1)?.config.itemsPath
    );
    expect(sent).toBe('clinic.wards.open');
    expect(errors).toEqual([]);
  });

  it('offers no path from a reply of another address, and the reply a save’s Test found (#3048)', async () => {
    const reply = { value: { data: { team: [{ id: 1 }] } }, paths: ['data.team'], clipped: false };
    const message = '“Vendors” could not be tested: there is no list of records at the reply.';
    await answer({
      ok: true,
      raw: [{ id: 1, title: 'Acme' }],
      records: [],
      total: 1,
      created: 1,
      updated: 0,
      unchanged: 0,
      unpublished: 0,
      removed: 0,
      kept: 0
    });
    await answerSave({ ok: false, message, reply });
    await testOnce();
    await page.getByTestId('source-save').click();
    const shown = page.getByTestId('source-reply');
    await expect.poll(() => shown.isVisible()).toBe(true);
    expect(await page.getByTestId('source-status').getByRole('button', { name: 'See the reply from the source' }).isVisible()).toBe(true);
    expect(await shown.getByRole('button', { name: 'Read the records at data.team' }).isVisible()).toBe(true);
    // Asked somewhere else now, its lists are only where that reply had them.
    await page.getByLabel('Address', { exact: true }).fill('https://api.example.com/other');
    expect(await shown.textContent()).toContain('data.team');
    expect(await shown.getByRole('button', { name: 'Read the records at data.team' }).count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('shows no reply once a Test reads records', async () => {
    await answer(
      {
        ok: false,
        code: 'invalid',
        message: '“Vendors” could not be tested: there is no list of records at the reply.',
        reply: { value: {}, paths: [], clipped: false }
      },
      refused(VENDORS)
    );
    await testOnce();
    const shown = page.getByTestId('source-reply');
    await expect.poll(() => shown.isVisible()).toBe(true);
    expect(await shown.textContent()).toContain('No list of records was found in it.');
    await testOnce();
    await expect.poll(() => records().isVisible()).toBe(true);
    expect(await shown.count()).toBe(0);
    expect(errors).toEqual([]);
  });
});
