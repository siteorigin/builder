/**
 * A live session's guest whose app lacks the theme release the host's sections come from is told, and offered it
 * (#4995): the card says how large the download is, installs the very release the host names as a guest's install,
 * shows its progress with Cancel, and goes by itself once the themes registered again have it. Not now holds for the
 * join, and a release the catalogue cannot install says why with no Install. One this app has another release of that
 * the host's must not replace is said, with nothing to install. The real card, store and transport run in a real
 * browser over a stand-in for the preload bridge.
 */
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright';
import { build, type Rolldown } from 'vite';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const browserInstalled = existsSync(chromium.executablePath());
const SITE = 'http://host-theme-offer.test';
const src = (path: string) => JSON.stringify(resolve('src', path));

const DIGEST = 'a'.repeat(64);
const STUDIO = { version: '1.2.0', digest: DIGEST, name: 'Studio' };

const ENTRY = [
  "import { createElement as h } from 'react';",
  "import { createRoot } from 'react-dom/client';",
  "import { flushSync } from 'react-dom';",
  `import { HostThemeOffers } from ${src('renderer/src/components/HostThemeOffer')};`,
  `import { useStore } from ${src('renderer/src/store')};`,
  `import { forgetHostReleases, noteHostReleases } from ${src('renderer/src/lib/host-themes')};`,
  `import { registerPacks } from ${src('catalogue/index')};`,
  'window.so = {',
  // The themes this app has loaded, as `packs:changed` registers them, and the join's host naming its releases.
  '  themes: (packs, refused = []) => flushSync(() => { registerPacks(packs); useStore.setState({ packs: { ready: true, refused, userDir: "", devDirs: [] } }); }),',
  // Each release named vouches for a section of its theme.
  '  join: (joinId, releases, hash = "h") => flushSync(() => { const ids = Object.keys(releases); noteHostReleases(joinId, { releases, shipped: Object.fromEntries(ids.map((id) => [id + ".hero", hash])), state: { components: Object.fromEntries(ids.map((id) => [id + ".hero", { provenance: { pack: id } }])) } }); }),',
  // Made a viewer (lib/remote-session.ts unread), and the join ended (end).
  // Too large to name them (smallerSnapshots), it still vouches for the sections.
  // `added`: sections the host vouches for that it did not as it last named its releases.
  '  trimmed: (joinId, ids, hash = "h", added = []) => flushSync(() => noteHostReleases(joinId, { shipped: Object.fromEntries([...ids.map((id) => [id + ".hero", hash]), ...added.map((s) => [s, "n"])]), state: { components: Object.fromEntries([...ids.map((id) => [id + ".hero", { provenance: { pack: id } }]), ...added.map((s) => [s, { provenance: { pack: s.split(".")[0] } }])]) } })),',
  '  unread: (joinId) => flushSync(() => noteHostReleases(joinId, null)),',
  '  end: () => flushSync(() => forgetHostReleases()),',
  '  read: () => { const s = useStore.getState(); return { hostThemes: s.hostThemes, install: s.hostThemeInstall, toasts: s.toasts.map((t) => ({ text: t.text, kind: t.kind })) }; },',
  '};',
  "flushSync(() => createRoot(document.getElementById('root')).render(h('div', { className: 'toasts' }, h(HostThemeOffers))));"
].join('\n');

/**
 * The preload bridge: the catalogue answers `window.lookup` (never, while it is null, and when the test does, through
 * `window.held`, while it is 'hold'), an install waits for the test to finish it (`window.finish`), Cancel finishes it only when it names that install, and every event listener is kept
 * so the test can send the main process's events.
 */
const BRIDGE = `
  window.listeners = {};
  window.lookups = [];
  window.installs = [];
  window.cancels = [];
  window.held = [];
  window.lookup = { ok: true, size: 3 * 1024 * 1024 };
  let finishing = null;
  let pending = null;
  window.finish = (result) => { const f = finishing; finishing = null; pending = null; f && f(result); };
  window.emit = (channel, payload) => (window.listeners[channel] || []).forEach((cb) => cb(payload));
  const app = {
    catalogueThemeRelease: (want) => (
      window.lookups.push(want),
      window.lookup === 'hold' ? new Promise((answer) => window.held.push(answer)) : window.lookup ? Promise.resolve(window.lookup) : new Promise(() => {})
    ),
    installCatalogueTheme: (request) => (window.installs.push(request), (pending = request.requestId), new Promise((resolve) => (finishing = resolve))),
    cancelCatalogueThemeInstall: (id) => (window.cancels.push(id), id === pending && window.finish({ ok: false, canceled: true, message: 'Canceled.' }), Promise.resolve())
  };
  const any = (path) => new Proxy(function () {}, {
    get: (_, key) => (key === 'then' || typeof key === 'symbol' ? undefined : key === 'platform' ? 'darwin' : any(path ? path + '.' + key : key)),
    apply: () => Promise.resolve(undefined)
  });
  window.builder = new Proxy({}, {
    get: (_, key) =>
      key === 'on'
        ? (channel, cb) => ((window.listeners[channel] ||= []).push(cb), () => (window.listeners[channel] = window.listeners[channel].filter((x) => x !== cb)))
        : key === 'app'
          ? new Proxy(app, { get: (t, k) => (k in t ? t[k] : any('app.' + String(k))) })
          : key === 'platform' ? 'darwin' : any(String(key))
  });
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
        name: 'host-theme-offer',
        enforce: 'pre',
        resolveId: (id, importer) =>
          id === '\0entry' ? id : id.endsWith('.css') && importer && existsSync(resolve(dirname(importer), id)) ? '\0empty' : null,
        load: (id) => (id === '\0entry' ? ENTRY : id === '\0empty' ? '' : null)
      }
    ],
    build: { write: false, minify: false, rolldownOptions: { input: '\0entry', output: { format: 'iife', codeSplitting: false } } }
  })) as Rolldown.RolldownOutput | Rolldown.RolldownOutput[];
  const chunk = (Array.isArray(out) ? out[0] : out).output.find((o) => o.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('The card did not bundle');
  return chunk.code;
}

/** A release loaded here, as the classification reads it. */
const loaded = (over: Record<string, unknown> = {}) => ({
  id: 'studio',
  name: 'Studio',
  version: '1.2.0',
  digest: DIGEST,
  source: 'user',
  firstParty: true,
  components: [],
  ...over
});
const FOUNDATION = {
  id: 'foundation',
  name: 'Foundation',
  version: '1.0.0',
  digest: 'f'.repeat(64),
  source: 'bundled',
  firstParty: true,
  components: []
};

describe.skipIf(!browserInstalled)('the host’s theme offered to a live session’s guest (#4995)', { timeout: 30_000 }, () => {
  let browser: Browser;
  let script: string;
  let page: Page;

  beforeAll(async () => {
    [script, browser] = await Promise.all([bundle(), chromium.launch({ headless: true })]);
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  }, 60_000);
  beforeEach(async () => {
    page = await (await browser.newContext({ viewport: { width: 800, height: 600 } })).newPage();
    await page.route(`${SITE}/**`, (route) =>
      new URL(route.request().url()).pathname === '/app.js'
        ? route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: script })
        : route.fulfill({
            contentType: 'text/html; charset=utf-8',
            body: `<!doctype html><meta charset="utf-8"><body><div id="root"></div><script>${BRIDGE}</script><script src="/app.js"></script></body>`
          })
    );
    await page.goto(`${SITE}/`);
    await so('themes', [FOUNDATION]);
  });
  afterEach(async () => {
    await page.context().close();
  });

  const card = () => page.locator('.toast.host-theme');
  /** Calls the page's hooks (ENTRY's window.so). */
  const so = (name: 'themes' | 'join' | 'trimmed' | 'unread' | 'end' | 'read', ...args: unknown[]) =>
    page.evaluate(([name, args]) => (globalThis as unknown as { so: Record<string, (...a: unknown[]) => unknown> }).so[name](...args), [
      name,
      args
    ] as const);
  /** What the bridge kept (BRIDGE's window.lookups, installs and cancels). */
  const win = <T>(key: 'lookups' | 'installs' | 'cancels') =>
    page.evaluate((k) => (globalThis as unknown as Record<string, unknown>)[k] as T, key);
  /** Runs `body` in the page with its globals: the bridge's, ENTRY's and the test's. */
  const inPage = <T>(body: (w: Record<string, any>) => T) => page.evaluate(`(${body.toString()})(globalThis)`) as Promise<Awaited<T>>;
  const title = () => page.locator('.host-theme-title').textContent();

  it('offers the exact release with its size, installs it as a guest’s, shows its progress, and goes once it is installed', async () => {
    await so('join', 'j1', { studio: STUDIO });
    await expect.poll(() => card().textContent()).toContain('A 3.0 MB download from the theme catalog.');
    expect(await page.locator('.host-theme-title').textContent()).toBe('Install Studio 1.2.0?');
    expect(await win('lookups')).toEqual([{ theme: 'studio', version: '1.2.0', digest: DIGEST }]);

    await page.getByRole('button', { name: 'Install' }).click();
    expect(await win('installs')).toEqual([
      { requestId: expect.stringMatching(/^host-theme-/), theme: 'studio', version: '1.2.0', digest: DIGEST, guest: true }
    ]);
    const requestId = (await win<Array<{ requestId: string }>>('installs'))[0].requestId;
    // Another install's progress is not this one's.
    await page.evaluate(
      ([id]) =>
        (globalThis as unknown as { emit: (c: string, p: unknown) => void }).emit('packs:installProgress', {
          requestId: id,
          theme: 'studio',
          version: '1.2.0',
          phase: 'downloading',
          received: 1024 * 1024,
          total: 3 * 1024 * 1024
        }),
      ['someone-else']
    );
    expect(await card().textContent()).not.toContain('Downloading,');
    await page.evaluate(
      ([id]) =>
        (globalThis as unknown as { emit: (c: string, p: unknown) => void }).emit('packs:installProgress', {
          requestId: id,
          theme: 'studio',
          version: '1.2.0',
          phase: 'downloading',
          received: 1024 * 1024,
          total: 3 * 1024 * 1024
        }),
      [requestId]
    );
    await expect.poll(() => card().textContent()).toContain('Downloading, 1.0 MB of 3.0 MB…');
    expect(await page.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('33');
    expect(await page.getByRole('button', { name: 'Cancel' }).isEnabled()).toBe(true);
    expect(await page.getByRole('button', { name: 'Not now' }).count()).toBe(0);

    // Installed: the themes are registered again before the answer comes, and the card goes by itself.
    await so('themes', [FOUNDATION, loaded()]);
    await expect.poll(() => card().count()).toBe(0);
    await page.evaluate(() =>
      (globalThis as unknown as { finish: (r: unknown) => void }).finish({
        ok: true,
        id: 'studio',
        name: 'Studio',
        version: '1.2.0',
        replaced: null
      })
    );
    await expect.poll(() => so('read')).toMatchObject({ install: null, toasts: [{ text: 'Studio 1.2.0 is installed.', kind: 'success' }] });
    // Done with, it listens for no more progress.
    expect(await inPage((w) => (w.listeners['packs:installProgress'] ?? []).length)).toBe(0);
  });

  it('offers an update over an older first-party release, and keeps why an install failed with Try again', async () => {
    await so('themes', [FOUNDATION, loaded({ version: '1.1.0', digest: 'b'.repeat(64) })]);
    await so('join', 'j1', { studio: STUDIO });
    await expect.poll(() => page.locator('.host-theme-title').textContent()).toBe('Update Studio to 1.2.0?');
    expect(await card().textContent()).toContain('this app has 1.1.0');
    await page.getByRole('button', { name: 'Update' }).click();
    await page.evaluate(() =>
      (globalThis as unknown as { finish: (r: unknown) => void }).finish({
        ok: false,
        reason: 'download',
        message: 'The theme could not be downloaded. The network is down.'
      })
    );
    await expect.poll(() => card().textContent()).toContain('The theme could not be downloaded. The network is down.');
    expect(await page.getByRole('button', { name: 'Try again' }).isEnabled()).toBe(true);
    // Canceled from the card, nothing is said of it.
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect.poll(() => card().textContent()).not.toContain('The network is down.');
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect((await win<string[]>('cancels')).length).toBe(1);
    await expect.poll(() => so('read')).toMatchObject({ install: null, toasts: [] });
    expect(await page.getByRole('button', { name: 'Update' }).isEnabled()).toBe(true);
  });

  it('holds Not now for the join, offers another release again, and nothing once the join has ended', async () => {
    await so('join', 'j1', { studio: STUDIO });
    await page.getByRole('button', { name: 'Not now' }).click();
    await expect.poll(() => card().count()).toBe(0);
    // The host sends the project again, naming the same release: still declined, and after a spell as a viewer too.
    await so('join', 'j1', { studio: { ...STUDIO } });
    await so('unread', 'j1');
    await so('join', 'j1', { studio: STUDIO });
    expect(await card().count()).toBe(0);
    // Another copy of the same version is another offer.
    await so('join', 'j1', { studio: { ...STUDIO, digest: 'e'.repeat(64) } });
    await expect.poll(() => card().count()).toBe(1);
    await page.getByRole('button', { name: 'Not now' }).click();
    await expect.poll(() => card().count()).toBe(0);
    // Another release of it is another offer.
    await so('join', 'j1', { studio: { ...STUDIO, version: '1.3.0', digest: 'c'.repeat(64) } });
    await expect.poll(() => page.locator('.host-theme-title').textContent()).toBe('Install Studio 1.3.0?');
    // Another join starts afresh.
    await so('join', 'j2', { studio: STUDIO });
    await expect.poll(() => page.locator('.host-theme-title').textContent()).toBe('Install Studio 1.2.0?');
  });

  it('says why the catalogue can’t install it, with no Install, and asks again when the catalogue changes', async () => {
    await page.evaluate(() => {
      (globalThis as unknown as { lookup: unknown }).lookup = {
        ok: false,
        reason: 'no-catalog',
        message: 'The theme catalog can’t be reached right now.'
      };
    });
    await so('join', 'j1', { studio: STUDIO });
    await expect.poll(() => card().textContent()).toContain('The theme catalog can’t be reached right now.');
    expect(await page.getByRole('button', { name: 'Install' }).count()).toBe(0);
    expect(await page.getByRole('button', { name: 'Not now' }).count()).toBe(1);
    await page.evaluate(() => {
      const w = globalThis as unknown as { lookup: unknown; emit: (c: string, p: unknown) => void };
      w.lookup = { ok: true, size: 2048 };
      w.emit('theme-catalog:changed', {});
    });
    await expect.poll(() => card().textContent()).toContain('A 2 KB download from the theme catalog.');
    expect(await page.getByRole('button', { name: 'Install' }).isEnabled()).toBe(true);
  });

  it('says a release this app has that the host’s must not replace, with nothing to install', async () => {
    await so('themes', [FOUNDATION, loaded({ version: '2.0.0', digest: 'd'.repeat(64) })]);
    await so('join', 'j1', { studio: STUDIO });
    await expect.poll(() => page.locator('.host-theme-title').textContent()).toBe('The host uses Studio 1.2.0');
    expect(await card().textContent()).toContain('This app has Studio 2.0.0, a newer release than the host’s 1.2.0.');
    expect(await page.getByRole('button', { name: /Install|Update/ }).count()).toBe(0);
    expect(await win('lookups')).toEqual([]);
    await page.getByRole('button', { name: 'OK' }).click();
    await expect.poll(() => card().count()).toBe(0);
    // That release removed from this app, the host's is offered: OK answered the clash, not the offer.
    await so('themes', [FOUNDATION]);
    await expect.poll(title).toBe('Install Studio 1.2.0?');
    // Another copy of the very version is said too.
    await so('themes', [FOUNDATION, loaded({ digest: 'e'.repeat(64) })]);
    await expect.poll(() => card().textContent()).toContain('This app has another copy of Studio 1.2.0, not the one the host uses.');
    expect(await page.getByRole('button', { name: /Install|Update/ }).count()).toBe(0);
  });

  it('never offers to replace a copy installed here that did not load', async () => {
    await so('themes', [FOUNDATION], [{ dir: '/themes/studio', packId: 'studio', reason: 'It reuses code from a theme that is gone.' }]);
    await so('join', 'j1', { studio: STUDIO });
    await expect.poll(title).toBe('The host uses Studio 1.2.0');
    expect(await card().textContent()).toContain('This app has a copy of Studio installed that didn’t load, in place of the host’s 1.2.0.');
    expect(await page.getByRole('button', { name: /Install|Update/ }).count()).toBe(0);
    // A development folder that did not build is no installed copy: the host's release is offered.
    await so('themes', [FOUNDATION], [{ dir: '/dev/studio', packId: 'studio', reason: 'It did not build.', dev: true }]);
    await expect.poll(title).toBe('Install Studio 1.2.0?');
  });

  it('names the release as the catalogue does, keeps its answer through a refresh, and asks afresh once offered again', async () => {
    await inPage((w) => (w.lookup = { ok: true, size: 2048, name: 'Studio Classic' }));
    await so('join', 'j1', { studio: { ...STUDIO, name: 'Something Else' } });
    await expect.poll(title).toBe('Install Studio Classic 1.2.0?');
    expect(await page.getByRole('button', { name: 'Install' }).isEnabled()).toBe(true);
    // The catalogue checked again: the last answer stands until the new one comes, and nothing is taken from under the guest.
    await inPage((w) => {
      w.lookup = 'hold';
      w.emit('theme-catalog:changed', {});
    });
    await expect.poll(() => inPage((w) => w.held.length)).toBe(1);
    expect(await title()).toBe('Install Studio Classic 1.2.0?');
    expect(await page.getByRole('button', { name: 'Install' }).isEnabled()).toBe(true);
    // It changes again before answering, and the older question's answer comes last: the newer one stands.
    await inPage((w) => w.emit('theme-catalog:changed', {}));
    await expect.poll(() => inPage((w) => w.held.length)).toBe(2);
    await inPage((w) => w.held[1]({ ok: false, reason: 'withdrawn', message: 'SiteOrigin withdrew this release.' }));
    await expect.poll(() => card().textContent()).toContain('SiteOrigin withdrew this release.');
    await inPage((w) => w.held[0]({ ok: true, size: 2048 }));
    await page.waitForTimeout(50);
    expect(await card().textContent()).toContain('SiteOrigin withdrew this release.');
    expect(await page.getByRole('button', { name: /Install|Try again/ }).count()).toBe(0);
    // Offered again after a spell without it, it is asked afresh: nothing is offered on what the catalogue said before.
    await inPage((w) => (w.lookup = { ok: true, size: 2048 }));
    await inPage((w) => w.emit('theme-catalog:changed', {}));
    await expect.poll(() => page.getByRole('button', { name: 'Install' }).isEnabled()).toBe(true);
    await so('unread', 'j1');
    await expect.poll(() => card().count()).toBe(0);
    await inPage((w) => {
      w.lookup = 'hold';
      w.emit('theme-catalog:changed', {});
    });
    await so('join', 'j1', { studio: STUDIO });
    await expect.poll(() => card().textContent()).toContain('Checking the theme catalog…');
    expect(await page.getByRole('button', { name: 'Install' }).isDisabled()).toBe(true);
  });

  it('says why the catalogue can’t install it now in place of why it failed before', async () => {
    await so('join', 'j1', { studio: STUDIO });
    await page.getByRole('button', { name: 'Install' }).click();
    await inPage((w) => w.finish({ ok: false, reason: 'download', message: 'The network is down.' }));
    await expect.poll(() => card().textContent()).toContain('The network is down.');
    await inPage((w) => {
      w.lookup = { ok: false, reason: 'withdrawn', message: 'SiteOrigin withdrew this release.' };
      w.emit('theme-catalog:changed', {});
    });
    await expect.poll(() => card().textContent()).toContain('SiteOrigin withdrew this release.');
    expect(await card().textContent()).not.toContain('The network is down.');
    expect(await page.getByRole('button', { name: /Install|Try again/ }).count()).toBe(0);
  });

  it('cancels an install once its release is no longer offered, and says nothing of it in the next join', async () => {
    await so('join', 'j1', { studio: STUDIO });
    await page.getByRole('button', { name: 'Install' }).click();
    const [first] = await win<Array<{ requestId: string }>>('installs');
    // The host names another release: the card, and its install, go.
    await so('join', 'j1', { studio: { ...STUDIO, version: '1.3.0', digest: 'c'.repeat(64) } });
    await expect.poll(() => win('cancels')).toEqual([first.requestId]);
    await expect.poll(() => so('read')).toMatchObject({ install: null, toasts: [] });
    await expect.poll(title).toBe('Install Studio 1.3.0?');
    // A snapshot too large to name the releases changes nothing: the host still vouches for the sections.
    await page.getByRole('button', { name: 'Install' }).click();
    await so('trimmed', 'j1', ['studio']);
    await page.waitForTimeout(50);
    expect(await win('cancels')).toEqual([first.requestId]);
    expect(await title()).toBe('Install Studio 1.3.0?');
    // Nor does a section of the theme added since, or a full snapshot naming the same release after the sections changed.
    await so('trimmed', 'j1', ['studio'], 'h', ['studio.split']);
    await so('join', 'j1', { studio: { ...STUDIO, version: '1.3.0', digest: 'c'.repeat(64) } }, 'h3');
    await so('trimmed', 'j1', ['studio'], 'h3');
    await page.waitForTimeout(50);
    expect(await win('cancels')).toEqual([first.requestId]);
    expect(await title()).toBe('Install Studio 1.3.0?');
    // Trimmed after the host's sections of the theme changed, the release named before may no longer be theirs: it goes.
    await so('trimmed', 'j1', ['studio'], 'h2');
    await expect.poll(() => win<string[]>('cancels').then((c) => c.length)).toBe(2);
    await expect.poll(() => card().count()).toBe(0);
    // Made a viewer, the release is no longer the guest's to get: the install goes.
    await so('join', 'j1', { studio: { ...STUDIO, version: '1.3.0', digest: 'c'.repeat(64) } });
    await page.getByRole('button', { name: 'Install' }).click();
    await so('unread', 'j1');
    await expect.poll(() => win<string[]>('cancels').then((c) => c.length)).toBe(3);
    await expect.poll(() => so('read')).toMatchObject({ install: null });
    await so('join', 'j1', { studio: { ...STUDIO, version: '1.3.0', digest: 'c'.repeat(64) } });
    // The join ends with an install under way: it is canceled too.
    await page.getByRole('button', { name: 'Install' }).click();
    const installs = await win<Array<{ requestId: string }>>('installs');
    await so('end');
    await expect.poll(() => win<string[]>('cancels').then((c) => c.at(-1))).toBe(installs.at(-1)!.requestId);
    // One that fails as a new join starts is said as a notice, never on that join's offer.
    await so('join', 'j2', { studio: STUDIO });
    await page.getByRole('button', { name: 'Install' }).click();
    await so('join', 'j3', { studio: STUDIO });
    await inPage((w) => w.finish({ ok: false, reason: 'download', message: 'The network is down.' }));
    await expect.poll(() => so('read')).toMatchObject({ toasts: [{ text: 'The network is down.', kind: 'error' }] });
    expect(await card().textContent()).not.toContain('The network is down.');
  });

  it('takes no install from Enter held down from another notice', async () => {
    await so('join', 'j1', { gallery: { ...STUDIO, name: 'Gallery' }, studio: STUDIO });
    await expect.poll(() => card().count()).toBe(2);
    await expect.poll(() => card().nth(1).getByRole('button', { name: 'Install' }).isEnabled()).toBe(true);
    // Pressed on the first card's Not now, and still down as focus reaches the next card's Install.
    await card().first().getByRole('button', { name: 'Not now' }).focus();
    await page.keyboard.down('Enter');
    await card().nth(1).getByRole('button', { name: 'Install' }).focus();
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.waitForTimeout(50);
    expect(await win('installs')).toEqual([]);
    // A press of its own installs it.
    await page.keyboard.press('Enter');
    await expect.poll(() => win<unknown[]>('installs').then((i) => i.length)).toBe(1);
  });

  it('offers nothing for a release this app has, or once the guest reads none of the host’s project', async () => {
    await so('themes', [FOUNDATION, loaded()]);
    await so('join', 'j1', { studio: STUDIO });
    expect(await card().count()).toBe(0);
    await so('themes', [FOUNDATION]);
    await expect.poll(() => card().count()).toBe(1);
    // Made a viewer: the host's project, and its themes, are no longer this guest's.
    await so('unread', 'j1');
    await expect.poll(() => card().count()).toBe(0);
    // An editor again, the same join offers it again; ended, nothing is offered, and nothing is kept of it.
    await so('join', 'j1', { studio: STUDIO });
    await expect.poll(() => card().count()).toBe(1);
    await so('end');
    await expect.poll(() => card().count()).toBe(0);
    expect(await so('read')).toMatchObject({ hostThemes: null });
  });
});
