/**
 * App settings › Themes (#4989): which of the catalogue's themes it offers in each state of the catalogue, what a search
 * and the tag filters find, what it says about the catalogue and an install under way, where each installed theme came
 * from, and the installs it asks for, which outlive the panel and name their own progress and Cancel.
 */
import { describe, expect, it } from 'vitest';
import type {
  ThemeCatalogueEntry,
  ThemeCatalogueView,
  ThemeInstallProgress,
  ThemeInstallRequest,
  ThemeInstallResult
} from '@catalogue/theme-catalogue';
import {
  availableThemes,
  catalogueNotice,
  catalogueTags,
  installProgressText,
  matchingThemes,
  themeOrigin
} from '../../src/renderer/src/lib/settings-themes';
import { createCatalogueInstalls, type CatalogueInstallsApi } from '../../src/renderer/src/lib/catalogue-installs';

const NOW = new Date('2026-12-09T15:30:00Z');

function entry(id: string, tags: string[] = [], over: Partial<ThemeCatalogueEntry> = {}): ThemeCatalogueEntry {
  const release = (version: string, size: number) => ({
    version,
    digest: `${id}-${version}`.padEnd(64, '0'),
    publishedAt: '2026-11-01T00:00:00.000Z',
    size,
    offers: { siteKits: [], styleVariations: [], fonts: [], covers: [] }
  });
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    description: `The ${id} theme, for a calm site.`,
    author: 'SiteOrigin',
    license: 'GPL-3.0-or-later',
    tags,
    releases: [release('2.0.0', 4 * 1024 * 1024), release('1.0.0', 3 * 1024 * 1024)],
    installed: { state: 'not-installed' },
    ...over
  };
}

const THEMES = [entry('aurora', ['blog', 'portfolio']), entry('harbor', ['business', 'blog']), entry('ledger', ['business'])];
const view = (over: Partial<ThemeCatalogueView> & Pick<ThemeCatalogueView, 'state'>): ThemeCatalogueView =>
  ({ checkedAt: '2026-12-09T09:05:00Z', reason: '', index: null, themes: THEMES, canCheck: true, ...over }) as ThemeCatalogueView;

describe('the themes App settings offers from the catalogue', () => {
  it('offers a fresh catalogue’s themes and a saved copy’s, each at its newest release, and none from an expired or unavailable one', () => {
    for (const state of ['fresh', 'stale'] as const) {
      const offered = availableThemes(view({ state }), new Set());
      expect(offered.map((t) => t.entry.id)).toEqual(['aurora', 'harbor', 'ledger']);
      expect(offered.map((t) => t.release.version)).toEqual(['2.0.0', '2.0.0', '2.0.0']);
    }
    expect(availableThemes(view({ state: 'expired', reason: 'Out of date.', themes: [] }), new Set())).toEqual([]);
    // Whatever an expired or unavailable view carries, nothing is offered from it.
    expect(availableThemes(view({ state: 'unavailable', reason: 'Not reachable.' }), new Set())).toEqual([]);
    expect(availableThemes(null, new Set())).toEqual([]);
    // A theme with no release left to offer is not offered.
    expect(availableThemes(view({ state: 'fresh', themes: [entry('empty', [], { releases: [] })] }), new Set())).toEqual([]);
  });

  it('moves a theme between the lists as the editor’s themes load, whatever the catalogue last said of it', () => {
    // Installed a moment ago, before the catalogue says so: it is no longer on offer.
    const stale = view({ state: 'fresh' });
    expect(availableThemes(stale, new Set(['harbor'])).map((t) => t.entry.id)).toEqual(['aurora', 'ledger']);
    // Removed a moment ago, while the catalogue still says it is installed: it is on offer again.
    const said = view({
      state: 'fresh',
      themes: THEMES.map((t) => (t.id === 'ledger' ? { ...t, installed: { state: 'installed', version: '2.0.0', source: 'user' } } : t))
    });
    expect(availableThemes(said, new Set()).map((t) => t.entry.id)).toEqual(['aurora', 'harbor', 'ledger']);
    // A newer release of an installed theme is an update (#4997), not a theme to install.
    const update = view({
      state: 'fresh',
      themes: THEMES.map((t) =>
        t.id === 'aurora' ? { ...t, installed: { state: 'update-available', version: '1.0.0', source: 'user' } } : t
      )
    });
    expect(availableThemes(update, new Set(['aurora'])).map((t) => t.entry.id)).toEqual(['harbor', 'ledger']);
  });

  it('finds themes by every word typed and every tag chosen, and lists each tag once', () => {
    const offered = availableThemes(view({ state: 'fresh' }), new Set());
    expect(catalogueTags(offered)).toEqual(['blog', 'business', 'portfolio']);
    const ids = (query: string, tags: string[] = []) => [...matchingThemes(offered, query, new Set(tags))].sort();
    expect(ids('')).toEqual(['aurora', 'harbor', 'ledger']);
    // By name, description or tag, ignoring case and accents, every word.
    expect(ids('HARBOR')).toEqual(['harbor']);
    expect(ids('calm portfólio')).toEqual(['aurora']);
    expect(ids('calm nothing')).toEqual([]);
    // Every chosen tag, and the search with them.
    expect(ids('', ['blog'])).toEqual(['aurora', 'harbor']);
    expect(ids('', ['blog', 'business'])).toEqual(['harbor']);
    expect(ids('ledger', ['blog'])).toEqual([]);
  });

  it('says what state the catalogue is in when it isn’t fresh, and whether it can be tried again', () => {
    expect(catalogueNotice(null, NOW)).toEqual({ kind: 'reading' });
    expect(catalogueNotice(view({ state: 'fresh' }), NOW)).toBeNull();
    const offline = catalogueNotice(view({ state: 'stale', reason: 'The theme catalog could not be checked. No connection.' }), NOW);
    expect(offline).toMatchObject({
      kind: 'offline',
      label: 'Offline',
      reason: 'The theme catalog could not be checked. No connection.',
      canRetry: true
    });
    expect(offline && 'message' in offline && offline.message).toMatch(
      /^Showing the themes the theme catalog listed when it was last checked, (today|yesterday), \d/
    );
    expect(catalogueNotice(view({ state: 'expired', reason: 'It expired.', themes: [] }), NOW)).toMatchObject({
      kind: 'expired',
      label: 'Expired',
      reason: 'It expired.'
    });
    // A launch that can't fetch a catalogue offers no Try again.
    expect(catalogueNotice(view({ state: 'unavailable', reason: 'None to fetch.', canCheck: false }), NOW)).toMatchObject({
      kind: 'unavailable',
      label: 'Unavailable',
      reason: 'None to fetch.',
      canRetry: false
    });
    // No line of it joins facts with a dot or a stand-in for one (docs/ui-copy.md).
    for (const state of ['stale', 'expired', 'unavailable'] as const) {
      const n = catalogueNotice(view({ state, reason: 'Why.' }), NOW);
      expect(n && 'message' in n ? n.message : '').not.toMatch(/[·•|]/);
    }
  });

  it('says how far an install has got', () => {
    expect(installProgressText(null)).toBe('Waiting to install…');
    expect(installProgressText({ phase: 'queued', received: 0, total: 0 })).toBe('Waiting to install…');
    expect(installProgressText({ phase: 'downloading', received: 2 * 1024 * 1024, total: 8 * 1024 * 1024 })).toBe(
      'Downloading 2.0 MB of 8.0 MB…'
    );
    expect(installProgressText({ phase: 'downloading', received: 0, total: 0 })).toBe('Downloading…');
    expect(installProgressText({ phase: 'installing', received: 8, total: 8 })).toBe('Installing…');
    expect(installProgressText({ phase: 'downloading', received: 1, total: 8 }, true)).toBe('Canceling…');
  });

  it('says where each installed theme came from, and never that it comes with the app', () => {
    expect(themeOrigin({ source: 'user', installOrigin: 'catalogue' })).toBe('From the theme catalog');
    expect(themeOrigin({ source: 'user', installOrigin: 'file' })).toBe('From a file');
    expect(themeOrigin({ source: 'user' })).toBe('From a file');
    expect(themeOrigin({ source: 'dev' })).toBe('From a development folder');
    expect(themeOrigin({ source: 'bundled' })).toBe('Repository release');
    for (const source of ['user', 'dev', 'bundled'] as const) expect(themeOrigin({ source })).not.toMatch(/comes with/i);
  });
});

/** A fake API: each install answers when the test says, and what it was asked is kept. */
function fakeApi() {
  const asked: ThemeInstallRequest[] = [];
  const canceled: string[] = [];
  const answers = new Map<string, (r: ThemeInstallResult | Error) => void>();
  const listeners = new Set<(p: ThemeInstallProgress) => void>();
  let cancelFails = false;
  const api: CatalogueInstallsApi = {
    app: {
      installCatalogueTheme: (request) => {
        asked.push(request);
        return new Promise((resolve, reject) => answers.set(request.requestId, (r) => (r instanceof Error ? reject(r) : resolve(r))));
      },
      cancelCatalogueThemeInstall: async (id) => {
        if (cancelFails) throw new Error('Not sent.');
        canceled.push(id);
      }
    },
    on: (_channel, cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    }
  };
  return {
    api,
    asked,
    canceled,
    listening: () => listeners.size,
    tell: (p: ThemeInstallProgress) => listeners.forEach((l) => l(p)),
    answer: (id: string, r: ThemeInstallResult | Error) => answers.get(id)!(r),
    failCancel: (fails: boolean) => void (cancelFails = fails)
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const choice = (theme: string, version = '2.0.0') => ({ theme, name: theme.toUpperCase(), version, digest: 'd'.repeat(64) });

describe('installs asked for in App settings', () => {
  it('asks for the theme only if missing, under a request of its own, and never twice for one theme', async () => {
    const fake = fakeApi();
    let n = 0;
    const installs = createCatalogueInstalls(fake.api, { requestId: () => `r${++n}` });
    const first = installs.install(choice('aurora'));
    // Taken at once: a second press while it runs asks nothing.
    expect(await installs.install(choice('aurora'))).toBeNull();
    expect(fake.asked).toEqual([{ requestId: 'r1', theme: 'aurora', version: '2.0.0', digest: 'd'.repeat(64), ifMissing: true }]);
    expect(installs.get().running.aurora).toMatchObject({ requestId: 'r1', progress: null, canceling: false });
    fake.answer('r1', { ok: true, id: 'aurora', name: 'Aurora', version: '2.0.0', replaced: null });
    expect(await first).toMatchObject({ ok: true });
    expect(installs.get()).toEqual({ running: {}, failed: {} });
  });

  it('hears only its own installs’ progress, while any runs, and lets several run at once', async () => {
    const fake = fakeApi();
    let n = 0;
    const installs = createCatalogueInstalls(fake.api, { requestId: () => `r${++n}` });
    expect(fake.listening()).toBe(0);
    const a = installs.install(choice('aurora'));
    const b = installs.install(choice('harbor'));
    expect(fake.listening()).toBe(1);
    fake.tell({ requestId: 'r2', theme: 'harbor', version: '2.0.0', phase: 'downloading', received: 5, total: 10 });
    // Another surface's install (Project health, New project) is not this panel's.
    fake.tell({ requestId: 'elsewhere', theme: 'aurora', version: '2.0.0', phase: 'installing', received: 10, total: 10 });
    expect(installs.get().running.harbor.progress).toEqual({ phase: 'downloading', received: 5, total: 10 });
    expect(installs.get().running.aurora.progress).toBeNull();
    fake.answer('r1', { ok: true, id: 'aurora', name: 'Aurora', version: '2.0.0', replaced: null });
    await a;
    expect(fake.listening()).toBe(1);
    fake.answer('r2', { ok: true, id: 'harbor', name: 'Harbor', version: '2.0.0', replaced: null });
    await b;
    // The last one done, nothing is heard any longer.
    expect(fake.listening()).toBe(0);
  });

  it('keeps why an install failed until it is dismissed or tried again, and forgets a cancel', async () => {
    const fake = fakeApi();
    let n = 0;
    const installs = createCatalogueInstalls(fake.api, { requestId: () => `r${++n}` });
    const seen: number[] = [];
    const off = installs.subscribe(() => seen.push(Object.keys(installs.get().failed).length));
    const a = installs.install(choice('aurora'));
    fake.answer('r1', { ok: false, reason: 'download', message: 'The theme could not be downloaded. No connection.' });
    await a;
    expect(installs.get().failed.aurora).toEqual({
      name: 'AURORA',
      version: '2.0.0',
      message: 'The theme could not be downloaded. No connection.'
    });
    // Tried again, the reason goes while it runs; this time it is canceled, which is no failure.
    const again = installs.install(choice('aurora'));
    expect(installs.get().failed).toEqual({});
    fake.answer('r2', { ok: false, canceled: true, message: 'Canceled.' });
    await again;
    expect(installs.get()).toEqual({ running: {}, failed: {} });
    // A request that couldn't be sent at all says so.
    const broken = installs.install(choice('harbor'));
    fake.answer('r3', new Error('The window closed.'));
    await broken;
    expect(installs.get().failed.harbor.message).toBe('HARBOR could not be installed: The window closed.');
    installs.dismiss('harbor');
    expect(installs.get().failed).toEqual({});
    off();
    expect(seen.length).toBeGreaterThan(0);
  });

  it('sends Cancel for the theme’s own request, and lets it be asked again when it couldn’t be sent', async () => {
    const fake = fakeApi();
    let n = 0;
    const installs = createCatalogueInstalls(fake.api, { requestId: () => `r${++n}` });
    const a = installs.install(choice('aurora'));
    fake.failCancel(true);
    await installs.cancel('aurora');
    expect(installs.get().running.aurora.canceling).toBe(false);
    fake.failCancel(false);
    await installs.cancel('aurora');
    expect(fake.canceled).toEqual(['r1']);
    expect(installs.get().running.aurora.canceling).toBe(true);
    // Asked once is enough until it answers.
    await installs.cancel('aurora');
    expect(fake.canceled).toEqual(['r1']);
    // Nothing under way for a theme: nothing is sent.
    await installs.cancel('harbor');
    expect(fake.canceled).toEqual(['r1']);
    fake.answer('r1', { ok: false, canceled: true, message: 'Canceled.' });
    await a;
    await settle();
    expect(installs.get()).toEqual({ running: {}, failed: {} });
  });
});
