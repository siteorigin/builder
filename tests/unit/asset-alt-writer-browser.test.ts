/**
 * Write with AI beside an image's suggested alt text in Assets (#4265). The real panel and store run in a real browser,
 * with the describer answered from the test: before the first description the field says what would be sent and to
 * which model; an empty field is written at once, unchecked, as one edit; text already there, or typed meanwhile, is
 * kept until the author chooses; progress can be cancelled; a decorative verdict changes nothing; an unavailable
 * describer says why with a way to Settings; and with AI features off the control is not there. It fits a narrow pane in
 * both themes.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { DescribeImageRequest, DescribeImageResult, DescriberChoice } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, ProjectState } from '@shared/types';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://asset-alt-writer.test';
const src = (path: string) => JSON.stringify(resolve('src', path));
const CSS = ['styles/tokens.css', 'styles/reset.css', 'styles/primitives.css', 'styles/layout.css', 'panels/AssetsPanel.css']
  .map((f) => readFileSync(resolve('src/renderer/src', f), 'utf8'))
  .join('\n');
const WRITTEN = 'Hannah Wells at the studio door';
const HOSTED: DescriberChoice = {
  ok: true,
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  label: 'Claude Haiku 5.5',
  providerName: 'Anthropic',
  leaves: true
};

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { AssetsPanel } from ${src('renderer/src/panels/AssetsPanel')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { showAsset } from ${src('renderer/src/lib/place')};`,
  'window.useStore = useStore;',
  "const snapshot = (state, revision) => ({ workspaceKey: 'w', dir: '/project', state, revision, history: { canUndo: false, canRedo: false, entries: [] }, diagnostics: [], recoveryNotes: [], aiBusy: false, assetUsage: {}, missingAssets: [], conflicts: [], localState: {}, recentExports: [], runtime: { state: 'stopped' } });",
  'window.so = {',
  '  mount: (state, settings) => {',
  "    flushSync(() => useStore.setState({ screen: 'editor', snapshot: snapshot(state, 1), pageId: state.site.homePageId, leftTab: 'assets', settings }));",
  "    const root = createRoot(document.getElementById('root'));",
  '    flushSync(() => root.render(h(AssetsPanel, { narrow: false })));',
  '  },',
  '  receive: (state, revision) => flushSync(() => useStore.setState({ snapshot: snapshot(state, revision) })),',
  "  show: (id) => flushSync(() => showAsset('w', id)),",
  '};'
].join('\n');

/**
 * Every call to main answers nothing, except an edit (recorded in `window.applied`), the describer (which the test
 * answers through `window.described`) and where it would send the picture (`window.destinations`).
 */
const BRIDGE = `
  window.applied = [];
  window.described = { requests: [], cancels: [], answer: null };
  window.destinations = null;
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'project.apply') {
        window.applied.push(args[0].operations);
        return Promise.resolve({ ok: true, revision: 2, results: [] });
      }
      if (path === 'ai.describeImage')
        return new Promise((resolve) => {
          window.described.requests.push(args[0]);
          window.described.answer = resolve;
        });
      if (path === 'ai.cancelDescribeImage') {
        window.described.cancels.push(args[0]);
        window.described.answer?.({ ok: false, reason: 'cancelled', message: 'Canceled' });
        return Promise.resolve(true);
      }
      if (path === 'ai.describerChoice')
        return window.destinations === 'reject' ? Promise.reject(new Error('gone')) : Promise.resolve(window.destinations);
      return path === 'on' ? () => {} : Promise.resolve(undefined);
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
        name: 'asset-alt-writer',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The assets panel did not bundle');
  return chunk.code;
}

const image = (id: string, name: string, extra: Partial<AssetRecord> = {}): AssetRecord => ({
  id,
  name,
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 2000,
  width: 1600,
  height: 900,
  hash: id,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z',
  ...extra
});

/** A blank site with two pictures: the door with no alt text, the sign with the author's. */
function studio(): ProjectState {
  return applyOperations(createStarterState('blank', 'Studio', false), [
    { type: 'asset.add', asset: image('a_door', 'Door') },
    { type: 'asset.add', asset: image('a_sign', 'Sign', { altSuggestion: 'The studio’s painted sign' }) }
  ]).state;
}

describe.skipIf(!browserInstalled)('Write with AI on an image’s suggested alt text in Assets (#4265)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  const open = async (width = 320, appearance = 'light') => {
    context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html data-appearance="${appearance}"><meta charset="utf-8"><style>${CSS}</style><body><aside class="side-panel" style="width: ${width}px; height: 760px; display: flex; flex-direction: column"><div id="root" style="display: contents"></div></aside><script>${BRIDGE}</script><script src="/app.js"></script></body></html>`
          })
    );
    await page.goto(`${SITE}/`);
  };
  beforeEach(() => open());
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const mount = async (s: ProjectState, destinations: DescriberChoice | null = HOSTED, settings?: unknown) => {
    await page.evaluate((d) => ((globalThis as unknown as { destinations: unknown }).destinations = d), destinations as unknown);
    await page.evaluate(([x, st]) => (globalThis as unknown as { so: { mount(s: unknown, st: unknown): void } }).so.mount(x, st), [
      s,
      settings
    ] as unknown[]);
  };
  const show = (id: string) => page.evaluate(`so.show(${JSON.stringify(id)})`);
  const receive = (s: ProjectState, revision: number) =>
    page.evaluate(([x, r]) => (globalThis as unknown as { so: { receive(s: unknown, r: unknown): void } }).so.receive(x, r), [
      s,
      revision
    ] as unknown[]);
  const applied = () => page.evaluate<EditOperation[][]>('window.applied');
  const requests = () => page.evaluate<DescribeImageRequest[]>('window.described.requests');
  const answer = (r: DescribeImageResult) => page.evaluate((x) => (globalThis as any).described.answer(x), r as unknown);
  // The announcer pads a repeated message so it is heard again.
  const said = async () => (await page.locator('.asset-fields [role="status"]').textContent())?.trim();
  const button = () => page.getByRole('button', { name: 'Write with AI: Suggested alt text' });
  const field = () => page.getByLabel('Suggested alt text', { exact: true });
  const by = { provider: 'anthropic' as const, model: 'claude-haiku-5-5' };

  it('says what is sent before the first description, writes an empty field from the keyboard as one unchecked edit, and announces it', async () => {
    const state = studio();
    await mount(state);
    await show('a_door');
    const note = page.locator('[data-alt-ai="privacy"]');
    await note.waitFor();
    expect(await note.textContent()).toBe(
      'Write with AI gives a small copy of the picture to Claude Haiku 5.5 at Anthropic, which is not this computer, with the language to write in and, for a placed image, its page title and nearby words.'
    );
    await button().focus();
    await page.keyboard.press('Enter');
    await expect.poll(requests).toHaveLength(1);
    // No placement: the request names the picture alone, so it is written in the site's language.
    expect((await requests())[0]).toMatchObject({ opening: 'w', assetId: 'a_door' });
    expect((await requests())[0]).not.toHaveProperty('pageId');
    // Only the model the note named describes it, never a fallback the author wasn't told of.
    expect((await requests())[0]).toMatchObject({ route: { provider: 'anthropic', model: 'claude-haiku-5-5' } });
    await page.locator('[data-alt-ai="working"]').waitFor();
    expect(await button().isDisabled()).toBe(true);
    // Told once: the note doesn't come back.
    expect(await note.count()).toBe(0);
    await answer({ ok: true, description: { kind: 'alt', text: WRITTEN }, by });
    const edit: EditOperation = { type: 'asset.update', assetId: 'a_door', altSuggestion: WRITTEN, altSuggestionUnchecked: true };
    await expect.poll(applied).toEqual([[edit]]);
    await expect.poll(said).toBe('Description written.');
    // Main sends it back: the words are in the field, still editable, and marked as AI's to check.
    await receive(applyOperations(state, [edit]).state, 2);
    await expect.poll(() => field().inputValue()).toBe(WRITTEN);
    expect(await field().isEditable()).toBe(true);
    await page.getByTestId('asset-alt-unchecked').waitFor();
    expect(await note.count()).toBe(0);
  });

  it('keeps text already there until the author chooses, and offers what was typed meanwhile rather than writing over it', async () => {
    await mount(studio());
    await show('a_sign');
    await button().click();
    await expect.poll(requests).toHaveLength(1);
    await answer({ ok: true, description: { kind: 'alt', text: WRITTEN }, by });
    const offer = page.locator('[data-alt-ai="offer"]');
    await offer.waitFor();
    expect(await offer.locator('.alt-ai-text').textContent()).toBe(WRITTEN);
    expect(await field().inputValue()).toBe('The studio’s painted sign');
    await offer.getByRole('button', { name: 'Keep current' }).click();
    expect(await offer.count()).toBe(0);
    expect(await applied()).toEqual([]);
    // Again, and this time Replace.
    await button().click();
    await expect.poll(requests).toHaveLength(2);
    await answer({ ok: true, description: { kind: 'alt', text: WRITTEN }, by });
    await offer.getByRole('button', { name: 'Replace' }).click();
    await expect
      .poll(applied)
      .toEqual([[{ type: 'asset.update', assetId: 'a_sign', altSuggestion: WRITTEN, altSuggestionUnchecked: true }]]);
    // An empty field the author starts typing in while the description is written: it is offered, not written.
    await show('a_door');
    await button().click();
    await expect.poll(requests).toHaveLength(3);
    await field().fill('The red door');
    await answer({ ok: true, description: { kind: 'alt', text: WRITTEN }, by });
    await offer.waitFor();
    expect(await offer.getByRole('button').first().textContent()).toBe('Replace');
    expect(await field().inputValue()).toBe('The red door');
    expect((await applied()).flat()).not.toContainEqual(expect.objectContaining({ assetId: 'a_door', altSuggestion: WRITTEN }));
  });

  it('cancels a description under way, and drops one for an image no longer open', async () => {
    await mount(studio());
    await show('a_door');
    await button().click();
    const working = page.locator('[data-alt-ai="working"]');
    await working.waitFor();
    await working.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => page.evaluate('window.described.cancels.length')).toBe(1);
    expect(await working.count()).toBe(0);
    await expect.poll(said).toBe('Canceled.');
    // Another image opened meanwhile: the answer is of the door, and never reaches the sign.
    await button().click();
    await expect.poll(requests).toHaveLength(2);
    await page.locator('.asset-back').click();
    await show('a_sign');
    await answer({ ok: true, description: { kind: 'alt', text: WRITTEN }, by });
    await page.waitForTimeout(100);
    expect(await applied()).toEqual([]);
    expect(await page.locator('[data-alt-ai="offer"]').count()).toBe(0);
  });

  it('says a decorative verdict beside the field and changes nothing', async () => {
    await mount(studio());
    await show('a_door');
    await button().click();
    await expect.poll(requests).toHaveLength(1);
    await answer({ ok: true, description: { kind: 'decorative' }, by });
    const verdict = page.locator('[data-alt-ai="decorative"]');
    await verdict.waitFor();
    expect(await verdict.locator('span').first().textContent()).toBe(
      'This picture looks decorative. Nothing here changes: if it says nothing a visitor needs, mark it decorative where you place it.'
    );
    expect(await verdict.getByRole('button', { name: 'Mark decorative' }).count()).toBe(0);
    await verdict.getByRole('button', { name: 'Dismiss' }).click();
    expect(await applied()).toEqual([]);
  });

  it('gives the describer’s reason and the way to Settings when no model can describe images', async () => {
    const message =
      'The free SiteOrigin AI model reads text only, so it can’t describe images. Add an OpenAI or Anthropic key in Settings.';
    await mount(studio(), { ok: false, unavailable: 'no-vision-model', message });
    await show('a_door');
    // Nothing to say is sent before it is pressed: it says why once it is.
    expect(await page.locator('[data-alt-ai="privacy"]').count()).toBe(0);
    await button().click();
    await expect.poll(requests).toHaveLength(1);
    await answer({ ok: false, reason: 'unavailable', unavailable: 'no-vision-model', message });
    const problem = page.locator('[data-alt-ai="problem"]');
    await problem.waitFor();
    expect(await problem.locator('span').first().textContent()).toBe(message);
    await problem.getByRole('button', { name: 'Open AI settings' }).click();
    expect(await page.evaluate('window.useStore.getState().modal')).toEqual({ kind: 'settings', tab: 'ai' });
  });

  it('says what is sent again before the first description to another model, and remembers it once read', async () => {
    const message =
      'The free SiteOrigin AI model reads text only, so it can’t describe images. Add an OpenAI or Anthropic key in Settings.';
    await mount(studio(), { ok: false, unavailable: 'no-vision-model', message });
    await show('a_door');
    // A press that could send nothing records nothing.
    await button().click();
    await expect.poll(requests).toHaveLength(1);
    await answer({ ok: false, reason: 'unavailable', unavailable: 'no-vision-model', message });
    await page.locator('[data-alt-ai="problem"]').waitFor();
    // Anthropic is chosen in Settings: the note says so before anything goes there, beside what is still said.
    await page.evaluate((d) => ((globalThis as unknown as { destinations: unknown }).destinations = d), HOSTED as unknown);
    await page.evaluate("window.useStore.setState({ settings: { ai: { enabled: true, provider: 'anthropic' } } })");
    const note = page.locator('[data-alt-ai="privacy"]');
    await note.waitFor();
    expect(await note.textContent()).toContain('Claude Haiku 5.5 at Anthropic');
    await button().click();
    await expect.poll(requests).toHaveLength(2);
    expect(await note.count()).toBe(0);
    await answer({ ok: false, reason: 'failed', message: 'The model did not answer.' });
    // Read once, on this computer: the editor opened again doesn't say it again for the same model.
    await page.reload();
    await mount(studio());
    await show('a_door');
    await expect.poll(() => button().isEnabled()).toBe(true);
    expect(await note.count()).toBe(0);
  });

  it('sends nothing while it can’t tell where the picture would go', async () => {
    // The lookup fails.
    await mount(studio(), 'reject' as unknown as DescriberChoice);
    await show('a_door');
    await field().waitFor();
    await page.waitForTimeout(200);
    expect(await button().isDisabled()).toBe(true);
    expect(await page.locator('[data-alt-ai="privacy"]').count()).toBe(0);
  });

  it('says nothing leaves the computer for a local model, and is not there with AI features off', async () => {
    await mount(studio(), {
      ok: true,
      provider: 'local',
      model: 'qwen3-vl:8b',
      label: 'qwen3-vl:8b',
      providerName: 'Local model',
      leaves: false
    });
    await show('a_door');
    const note = page.locator('[data-alt-ai="privacy"]');
    await note.waitFor();
    expect(await note.textContent()).toMatch(
      /^Write with AI gives a small copy of the picture to qwen3-vl:8b, on this computer, .* Nothing leaves this computer\.$/
    );
    await context.close();
    await open();
    await mount(studio(), HOSTED, { ai: { enabled: false } });
    await show('a_door');
    await field().waitFor();
    expect(await button().count()).toBe(0);
    expect(await page.locator('[data-alt-ai]').count()).toBe(0);
  });

  it.each(['light', 'dark'])('fits a narrow details pane in the %s theme', async (appearance) => {
    await context.close();
    await open(220, appearance);
    await mount(studio());
    await show('a_sign');
    await page.locator('[data-alt-ai="privacy"]').waitFor();
    await button().click();
    await expect.poll(requests).toHaveLength(1);
    await answer({ ok: true, description: { kind: 'alt', text: WRITTEN }, by });
    await page.locator('[data-alt-ai="offer"]').waitFor();
    const fit = await page.evaluate(`(() => {
      const pane = document.querySelector('.asset-fields');
      const box = pane.getBoundingClientRect();
      const out = [...pane.querySelectorAll('.alt-ai-btn, .alt-ai-note, .alt-ai-note button')].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.left < box.left - 0.5 || r.right > box.right + 0.5;
      });
      return { overflow: pane.scrollWidth > pane.clientWidth + 1, out: out.length };
    })()`);
    expect(fit).toEqual({ overflow: false, out: 0 });
    // The offer reads as text on its own ground in either theme.
    const colours = await page.evaluate<string[]>(
      `[getComputedStyle(document.querySelector('.alt-ai-text')).color, getComputedStyle(document.querySelector('.alt-ai-offer')).backgroundColor]`
    );
    expect(colours[0]).not.toBe(colours[1]);
  });
});
