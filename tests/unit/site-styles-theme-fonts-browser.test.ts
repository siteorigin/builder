/**
 * Site styles' font samples in a real browser (#5906): the Aa tiles, the pairing names and the Text scale are painted
 * in the theme's own font files, on a machine that has none of them installed, and still are after the fonts change and
 * after another project opens. What painted is read from Chromium itself (CSS.getPlatformFontsForNode).
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProjectState } from '@shared/types';
import { listThemes } from '@catalogue/index';
import { themeFontSampleFace } from '@catalogue/fonts';
import { availablePairings } from '@shared/type-scale';
import { createStarterState } from '@catalogue/starters';
import { PANEL_DEFAULTS } from '../../src/renderer/src/lib/layout';
// The panel reaches the page through the bundle alone: imported here too, so a change to it runs this file.
import '../../src/renderer/src/panels/SiteStyles.tsx?raw';
import '../../src/renderer/src/lib/editor-fonts.ts?raw';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://site-styles-theme-fonts.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const ENTRY = [
  `import ${src('renderer/src/styles/index.css')};`,
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SiteStyles } from ${src('renderer/src/panels/SiteStyles')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { startEditorFonts } from ${src('renderer/src/lib/editor-fonts')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'registerPacks(window.__packs);',
  'window.register = registerPacks;',
  'startEditorFonts();',
  // Opens a project (or changes the open one): the same workspace key is the same project.
  "window.open_ = (state, workspaceKey) => flushSync(() => useStore.setState({ screen: 'editor', snapshot: { state, revision: 1, workspaceKey, conflicts: [], recentExports: [], diagnostics: [] } }));",
  `window.mount = () => createRoot(document.getElementById('root')).render(h('aside', { className: 'dock', style: { width: '${PANEL_DEFAULTS.right}px', height: '860px', display: 'flex', flexDirection: 'column' } }, h('div', { className: 'dock-panel', style: { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } }, h(SiteStyles))));`
].join('\n');

/** The preload bridge: theme faces come from `window.__faces`; every other call answers nothing. */
const BRIDGE = `
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on' || path.endsWith('.on') || /\\.on[A-Z]/.test(path)) return () => {};
      if (path === 'app.info') return Promise.resolve({ dev: false });
      if (path === 'project.themeFontFace') {
        window.__asked.push({ family: args[0], on: args[2] });
        const face = window.__faces[args[0]];
        const reply = face ? { bytes: Uint8Array.from(atob(face.bytes), (c) => c.charCodeAt(0)), weight: face.weight } : null;
        return Promise.resolve(reply);
      }
      return Promise.resolve(undefined);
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
        name: 'site-styles-theme-fonts',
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
  if (!chunk || chunk.type !== 'chunk') throw new Error('Site styles did not bundle');
  const styles = files.map((o) => (o.type === 'asset' && o.fileName.endsWith('.css') ? String(o.source) : '')).join('\n');
  return { script: chunk.code, styles };
}

const project = createStarterState('business', 'Test Studio', false);
const theme = listThemes().find((t) => t.id === project.site.themeId)!;
const pairings = availablePairings(theme.fonts);
// The pack's own files, as the main process reads them for the editor.
const faces = Object.fromEntries(
  theme.fonts.map((font) => {
    const face = themeFontSampleFace(font)!;
    const bytes = readFileSync(resolve('resources/packs', theme.id, face.file)).toString('base64');
    return [font.family.toLowerCase(), { bytes, weight: face.weight }];
  })
);

/** The site with one of the theme's pairings chosen. */
const paired = (i: number): ProjectState => {
  const s = structuredClone(project);
  s.tokens.overrides['font.display'] = pairings[i].displayStack;
  s.tokens.overrides['font.body'] = pairings[i].bodyStack;
  return s;
};

describe.skipIf(!browserInstalled)("Site styles draws its font samples in the theme's fonts (#5906)", { timeout: 60_000 }, () => {
  let browser: Browser;
  let built: { script: string; styles: string };
  let context: BrowserContext;
  let page: Page;
  let cdp: CDPSession;
  let errors: string[];
  const packs = JSON.stringify(listThemes()).replace(/</g, '\\u003c');

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 180_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);

  beforeEach(async () => {
    context = await browser.newContext({ viewport: { width: 600, height: 900 }, reducedMotion: 'reduce' });
    context.setDefaultTimeout(10_000);
    page = await context.newPage();
    errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script });
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css; charset=utf-8', body: built.styles });
      return route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script>${BRIDGE}window.__packs = ${packs}; window.__faces = ${JSON.stringify(faces)}; window.__asked = [];</script><script src="/app.js"></script></body>`
      });
    });
    await page.goto(`${SITE}/`);
    cdp = await context.newCDPSession(page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const show = (state: ProjectState, workspaceKey: string) =>
    page.evaluate(`window.open_(${JSON.stringify(state)}, ${JSON.stringify(workspaceKey)})`);
  /** Site styles shows one section at a time, chosen from its list (#6719): back to the list first when another is open. */
  const showSection = async (id: string) => {
    if (await page.locator(`#site-styles-section-${id}`).isVisible()) return;
    const back = page.locator('.ss-section:not([hidden]) .ss-back');
    if (await back.count()) await back.click();
    await page.locator(`#site-styles-row-${id}`).click();
  };

  /** Which fonts Chromium painted each match with: the family's name where it is a loaded file, `system` where not. */
  const painted = async (selector: string): Promise<string[]> => {
    const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
    const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector });
    const out: string[] = [];
    for (const nodeId of nodeIds) {
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      out.push(fonts.map((f) => (f.isCustomFont ? f.familyName : 'system')).join(' and '));
    }
    return out;
  };
  /** A family as its file names itself, without the "Variable" the theme's CSS name ends in. */
  const named = (stack: string) => new RegExp(`^${stack.split(',')[0].replace(/['"]| Variable/g, '')}`);
  const expectPainted = async (selector: string, stacks: string[]) => {
    // One face alone: a mix with the system's is reported as it is.
    const one = (got: string, stack: string) => (named(stack).test(got) && !got.includes(' and ') ? stack : got);
    await expect
      .poll(async () => (await painted(selector)).map((got, i) => one(got, stacks[i] ?? 'none')), { timeout: 10_000 })
      .toEqual(stacks);
  };
  /** The theme faces the editor's document holds. */
  const themeFaceCount = () => page.evaluate<number>("[...document.fonts].filter((f) => f.family.startsWith('__so-theme-')).length");

  const basics = async (i: number) => {
    const { displayStack, bodyStack } = pairings[i];
    await showSection('tok-basics');
    await expectPainted('.ss-font-sample', [displayStack, bodyStack]);
    await expectPainted(
      '.ss-pairing-fonts > span:not(.faint)',
      pairings.flatMap((p) => [p.displayStack, p.bodyStack])
    );
  };
  const text = async (i: number) => {
    await showSection('tok-text');
    await expectPainted('.ss-text[data-token-id="text.h1"] .ss-specimen', [pairings[i].displayStack]);
    await expectPainted('.ss-text[data-token-id="text.body"] .ss-specimen', [pairings[i].bodyStack]);
    await showSection('tok-basics');
  };

  it('paints the tiles, the pairing names and the text scale in them, after a new pair and in the next project', async () => {
    expect(pairings.length).toBeGreaterThan(1);
    await show(paired(0), 'w1');
    await page.evaluate('window.mount()');
    await basics(0);
    await text(0);

    await show(paired(1), 'w1');
    await basics(1);
    await text(1);

    await showSection('tok-text');
    await page.getByTestId('ss-scale-fold').click();
    const samples = await painted('.ss-scale-sample');
    expect(samples.length).toBeGreaterThan(0);
    expect(samples.filter((f) => f === 'system')).toEqual([]);
    await showSection('tok-basics');

    // Another project drops the first one's faces and loads its own.
    await expect.poll(themeFaceCount).toBe(theme.fonts.length);
    await show(paired(1), 'w2');
    await basics(1);
    await text(1);
    await expect.poll(themeFaceCount).toBe(theme.fonts.length);
  });

  it('names the release it shows in each request, and asks again for another', async () => {
    const on = (digest: string): ProjectState => {
      const s = paired(0);
      s.themeLock = { ...s.themeLock, theme: { id: s.site.themeId, version: theme.version, digest } } as ProjectState['themeLock'];
      return s;
    };
    const releases = () => page.evaluate<string[]>('window.__asked.map((a) => a.on.site.themeId + " " + a.on.themeLock.theme.digest)');
    const all = (digest: string) => theme.fonts.map(() => `${theme.id} ${digest}`);
    await show(on('a'), 'w1');
    await page.evaluate('window.mount()');
    await expect.poll(releases).toEqual(all('a'));
    await basics(0);
    await show(on('b'), 'w1');
    await expect.poll(releases).toEqual([...all('a'), ...all('b')]);
    await basics(0);
  });

  it('loads a development theme’s faces again once its pack is rebuilt', async () => {
    const asked = () => page.evaluate<number>('window.__asked.length');
    await show(paired(0), 'w1');
    await page.evaluate('window.mount()');
    await expect.poll(asked).toBe(theme.fonts.length);
    // Reloading development themes registers the rebuilt pack and brings a new snapshot: the project's lock is unchanged.
    await page.evaluate(`window.register(window.__packs.map((p) => ({ ...p, digest: 'rebuilt' })))`);
    await show(paired(0), 'w1');
    await expect.poll(asked).toBe(theme.fonts.length * 2);
    await basics(0);
  });
});
