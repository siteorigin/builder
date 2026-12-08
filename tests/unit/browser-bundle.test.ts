/**
 * The preview bridge is written as several modules and served as one script (#3721): the preview's own Vite server
 * serves `virtual:siteorigin-bridge` as it is, and would resolve none of the bridge's imports of its own modules.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { browserBundlePlugin, bundleBrowserScript } from '../../scripts/browser-bundle';
import { devPlugin } from '../../src/runtime/dev-plugin';
import { bridge } from './bridge-script';

const FIXTURES = resolve('tests/unit/fixtures/browser-bundle');
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-bridge-bundle-')));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** What the preview server is handed for the bridge's virtual module. */
const served = (devPlugin(dir).load as (id: string) => unknown)('\0virtual:siteorigin-bridge.js') as string;
/** The script's own import and export statements (not `import.meta` or a dynamic `import(...)`). */
const statements = (code: string) => code.match(/^[ \t]*(?:import(?![\s]*[.(])|export)\b.*$/gm) ?? [];

describe('the preview bridge bundle', () => {
  it('is served with the modules it imports inside it', () => {
    expect(served).toBe(bridge);
    expect(statements(served)).toEqual([]);
    // inkBounds() lives in its own module (src/runtime/ink-bounds.js), shared with the theme thumbnails.
    expect(served.match(/\bfunction inkBounds\(\)/g)).toHaveLength(1);
  });

  it('leaves the hot channel and the site’s own modules to the page’s Vite server', () => {
    expect(served).toContain('if (import.meta.hot) {');
    expect(served).toContain('import("$app/navigation")');
  });

  it('is the bundle the main process’s build makes', async () => {
    const { code, inputs } = await bundleBrowserScript('src/runtime/bridge.client.js');
    expect(code).toBe(bridge);
    expect(inputs).toEqual(expect.arrayContaining([resolve('src/runtime/bridge.client.js'), resolve('src/runtime/ink-bounds.js')]));
  });
});

describe('browserBundlePlugin', () => {
  const plugin = browserBundlePlugin();
  const load = (id: string) => {
    const watched: string[] = [];
    const hook = plugin.load as (this: { addWatchFile(file: string): void }, id: string) => Promise<{ code: string } | null>;
    return hook.call({ addWatchFile: (file) => watched.push(file) }, id).then((out) => ({ out, watched }));
  };

  it('serves a file asked for with ?bundle as the text of its bundle, and watches every file in it', async () => {
    const { out, watched } = await load(`${FIXTURES}/entry.js?bundle`);
    // oxlint-disable-next-line typescript/no-implied-eval -- runs the generated code under test
    const text = (new Function(`return ${out!.code.replace(/^export default /, '')}`) as () => string)();
    expect(statements(text)).toEqual([]);
    expect(text).toContain('var greeting = "Hello";');
    expect(text).toContain('import.meta.hot.accept()');
    // A change to any of them builds it again, and selects the tests that load it (`vitest --changed`).
    expect(watched.map((f) => f.replace(/\\/g, '/')).sort()).toEqual(
      [`${FIXTURES}/entry.js`, `${FIXTURES}/part.js`].map((f) => f.replace(/\\/g, '/')).sort()
    );
  });

  it('leaves every other file to the rest of the build', async () => {
    expect((await load(`${FIXTURES}/entry.js`)).out).toBeNull();
    expect((await load(`${FIXTURES}/entry.js?raw`)).out).toBeNull();
  });

  it('keeps a bundle out of the module cache Vitest keeps between runs, which knows only its entry', () => {
    const generators: ((ctx: { id: string }) => unknown)[] = [];
    plugin.configureVitest({ defineCacheKeyGenerator: (g: (ctx: { id: string }) => unknown) => generators.push(g) } as never);
    expect(generators).toHaveLength(1);
    expect(generators[0]({ id: `${FIXTURES}/entry.js?bundle` })).toBe(false);
    expect(generators[0]({ id: `${FIXTURES}/entry.js` })).toBeUndefined();
    expect(generators[0]({ id: `${FIXTURES}/entry.js?raw` })).toBeUndefined();
  });

  it('refuses to bundle a package, whose notices the app would not ship', async () => {
    await expect(bundleBrowserScript(`${FIXTURES}/package.js`)).rejects.toThrow(/would bundle .*esm-env.*the app's own modules/);
  });
});
