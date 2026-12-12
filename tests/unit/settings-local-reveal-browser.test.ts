/**
 * Local model's setup, opened in Settings while its server doesn't answer, shows its status and Try again whole inside
 * the dialog's scrolling panel (#5304), however tall the setup below them is, whether Settings opens straight onto it or
 * its row is opened by hand. The real Settings dialog and its real stylesheets run in a real browser over a fake preload
 * bridge, so the geometry is the app's.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ProviderStatus } from '@shared/api';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://settings-local-reveal.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const PROVIDERS: ProviderStatus[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    configured: false,
    source: null,
    storage: 'local-file',
    models: [{ id: 'gpt-a', label: 'GPT A' }]
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    configured: false,
    source: null,
    storage: 'local-file',
    models: [{ id: 'claude-a', label: 'Claude A' }]
  },
  { id: 'local', label: 'Local model', configured: true, source: null, storage: 'local-file', models: [] }
];

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { SettingsModal } from ${src('renderer/src/panels/SettingsModal')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  'window.mount = (providers, viewed, { baseURL, allowRemote }) => {',
  "  const settings = { appearance: 'light', developerMode: false, externalEditor: { kind: 'system' }, gitSnapshots: false, liveRelayUrl: null, shortcuts: { askAi: 'Mod+J' }, ai: { provider: 'local', models: { openai: 'gpt-a', anthropic: 'claude-a', local: 'first-model' }, local: { baseURL, allowRemote, toolMode: 'native', contextWindow: 8192, modelsByServer: {} }, sendOnEnter: true, setupAcknowledged: true } };",
  '  window.bridge.settings = settings;',
  '  window.bridge.providers = providers;',
  "  flushSync(() => useStore.setState({ settings, providers, modal: { kind: 'settings', tab: 'ai', ...(viewed ? { provider: viewed } : {}) } }));",
  "  flushSync(() => createRoot(document.getElementById('root')).render(h(SettingsModal)));",
  '};'
].join('\n');

/** The preload bridge: the settings, the providers, and a local server that doesn't answer, after `delay` ms. */
const BRIDGE = `
  window.bridge = { delay: 0 };
  const b = window.bridge;
  const answers = {
    'app.getSettings': () => b.settings,
    'ai.providers': () => b.providers,
    'ai.localModels': () => new Promise((r) => setTimeout(() => r({ ok: false, models: [], server: b.settings.ai.local.baseURL, message: 'Could not connect to the local model server at ' + b.settings.ai.local.baseURL + '.' }), b.delay))
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: (_, __, args) => {
      if (path === 'on') return () => {};
      return Promise.resolve(answers[path] ? answers[path](...args) : undefined);
    }
  });
  window.builder = any('');
`;

/** The dialog's script, and the stylesheets it imports in import order after the app's global ones, as the app loads them. */
async function bundle(): Promise<{ script: string; css: string }> {
  const sheets: string[] = [];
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
        name: 'settings-local-reveal',
        enforce: 'pre',
        resolveId: (id, importer) => {
          if (id === '\0entry') return id;
          if (!id.endsWith('.css') || !importer) return null;
          const file = resolve(dirname(importer), id);
          if (!existsSync(file)) return null;
          if (!sheets.includes(file)) sheets.push(file);
          return '\0empty';
        },
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The settings dialog did not bundle');
  // Named whole, so test:changed sees which stylesheets this reads.
  const read = (f: string) => readFileSync(resolve(f), 'utf8');
  const layers = /^@layer [\w, ]+;$/m.exec(read('src/renderer/src/styles/index.css'))?.[0];
  if (!layers) throw new Error('styles/index.css no longer declares the layer order');
  const global = [
    'src/renderer/src/styles/tokens.css',
    'src/renderer/src/styles/reset.css',
    'src/renderer/src/styles/primitives.css',
    'src/renderer/src/styles/layout.css'
  ].map(read);
  return { script: chunk.code, css: [layers, ...global, ...sheets.map((f) => readFileSync(f, 'utf8'))].join('\n') };
}

describe.skipIf(!browserInstalled)('Local model’s status when its setup opens in Settings (#5304)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let built: { script: string; css: string };
  let context: BrowserContext;
  let page: Page;
  let errors: string[];

  beforeAll(async () => {
    [built, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(() => {
    errors = [];
  });
  afterEach(async () => {
    await context?.close();
    expect(errors).toEqual([]);
  });

  const mount = async (viewed: 'local' | null, server: { baseURL: string; allowRemote: boolean }, delay = 0, height = 560) => {
    // A short window (or a zoomed app), so the setup, with its advanced options open, is taller than the panel it scrolls in.
    context = await browser.newContext({ viewport: { width: 900, height } });
    context.setDefaultTimeout(5_000);
    page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: built.script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><html data-appearance="light"><meta charset="utf-8"><style>${built.css}</style><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body></html>`
          })
    );
    await page.goto(`${SITE}/`);
    await page.evaluate((d) => ((globalThis as unknown as { bridge: { delay: number } }).bridge.delay = d), delay);
    await page.evaluate(([list, v, s]) => (globalThis as unknown as { mount(...a: unknown[]): void }).mount(list, v, s), [
      PROVIDERS,
      viewed,
      server
    ] as unknown[]);
  };

  /** How far the row's heading, the status and its Try again stand outside the panel's visible area, in pixels (0 when whole). */
  const clipped = () =>
    page.evaluate<{ heading: number; status: number; action: number | null; tall: boolean }>(`(() => {
      const panel = document.querySelector('.settings-panel:not([hidden])');
      const status = document.querySelector('#settings-provider-local .settings-status');
      const action = [...status.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Try again');
      const p = panel.getBoundingClientRect();
      const out = (r) => Math.max(0, p.top - r.top) + Math.max(0, r.bottom - p.bottom);
      const heading = document.getElementById('settings-provider-local-toggle');
      return { heading: out(heading.getBoundingClientRect()), status: out(status.getBoundingClientRect()), action: action ? out(action.getBoundingClientRect()) : null, tall: document.getElementById('settings-provider-local').getBoundingClientRect().height > panel.clientHeight };
    })()`);
  const settled = async () => {
    await page.locator('#settings-connection').filter({ hasText: 'Can’t reach the server' }).waitFor();
    // The reveal runs after a render; two frames let it and any scroll it starts land.
    await page.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))');
  };

  const SERVERS = [
    ['a server on this computer', { baseURL: 'http://127.0.0.1:9/v1', allowRemote: false }],
    ['a server on another machine, with its warning', { baseURL: 'http://192.168.1.20:11434/v1', allowRemote: true }]
  ] as const;

  for (const [name, server] of SERVERS) {
    it(`opens straight onto the setup of ${name} with its status whole`, async () => {
      await mount('local', server);
      await settled();
      const r = await clipped();
      expect(r.tall).toBe(true);
      // The provider asked for has focus on its heading, which the later reveal of its setup never scrolls away.
      expect(await page.evaluate('document.activeElement?.id')).toBe('settings-provider-local-toggle');
      expect(r).toMatchObject({ heading: 0, status: 0, action: 0 });
    });

    it(`keeps the status of ${name} whole when its row is opened by hand, below the fold`, async () => {
      await mount(null, server, 150);
      const toggle = page.locator('#settings-provider-local-toggle');
      // Scrolled to the end of the panel first, so the opened setup starts out of sight below or across its edges.
      await page.evaluate(
        "(() => { const panel = document.querySelector('.settings-panel:not([hidden])'); panel.scrollTop = panel.scrollHeight; })()"
      );
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
      await settled();
      const r = await clipped();
      expect(r.tall).toBe(true);
      expect(r).toMatchObject({ heading: 0, status: 0, action: 0 });
    });
    // Focused, then scrolled past with the wheel so the row sits above the panel's top, then opened with Enter: the
    // setup opens across the panel's top edge, where its nearest edge is the bottom one.
    it(`shows the status of ${name} when its row is opened from the keyboard while scrolled out of sight above`, async () => {
      // Short enough for the panel to scroll the closed row out of sight above it.
      await mount(null, server, 150, 420);
      const above = await page.evaluate<boolean>(`(() => {
        const panel = document.querySelector('.settings-panel:not([hidden])');
        const toggle = document.getElementById('settings-provider-local-toggle');
        toggle.focus();
        panel.scrollTop += toggle.getBoundingClientRect().bottom - panel.getBoundingClientRect().top + 40;
        return toggle.getBoundingClientRect().bottom < panel.getBoundingClientRect().top && document.activeElement === toggle;
      })()`);
      expect(above).toBe(true);
      await page.keyboard.press('Enter');
      await settled();
      const r = await clipped();
      expect(r.tall).toBe(true);
      expect(r).toMatchObject({ heading: 0, status: 0, action: 0 });
    });
  }
});
