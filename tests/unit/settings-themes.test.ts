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
import type { RevokedRelease } from '@catalogue/catalogue-index';
import {
  availableThemes,
  catalogueNotice,
  catalogueTags,
  installedThemeNews,
  installProgressText,
  matchingThemes,
  themeOrigin
} from '../../src/renderer/src/lib/settings-themes';
import { createCatalogueInstalls, type CatalogueInstallsApi } from '../../src/renderer/src/lib/catalogue-installs';

const NOW = new Date('2026-12-09T15:30:00Z');

function entry(
  id: string,
  name: string,
  description: string,
  tags: string[] = [],
  over: Partial<ThemeCatalogueEntry> = {}
): ThemeCatalogueEntry {
  const release = (version: string, size: number) => ({
    version,
    digest: `${id}-${version}`.padEnd(64, '0'),
    publishedAt: '2026-11-01T00:00:00.000Z',
    size,
    offers: { siteKits: [], styleVariations: [], fonts: [], covers: [] }
  });
  return {
    id,
    name,
    description,
    author: 'SiteOrigin',
    license: 'GPL-3.0-or-later',
    tags,
    releases: [release('2.0.0', 4 * 1024 * 1024), release('1.0.0', 3 * 1024 * 1024)],
    installed: { state: 'not-installed' },
    ...over
  };
}

// Each description leaves the theme's name out, so a search finds a name only by the name.
const THEMES = [
  entry('aurora', 'Aurora', 'For a calm site.', ['blog', 'portfolio']),
  entry('harbor', 'Harbor', 'For a firm on the water.', ['business', 'blog']),
  entry('ledger', 'Ledger', 'For accounts and numbers.', ['business'])
];
const view = (over: Partial<ThemeCatalogueView> & Pick<ThemeCatalogueView, 'state'>): ThemeCatalogueView =>
  ({
    checkedAt: '2026-12-09T09:05:00Z',
    reason: '',
    index: null,
    themes: THEMES,
    revoked: [],
    featured: [],
    canCheck: true,
    ...over
  }) as ThemeCatalogueView;
const ids = (themes: { entry: { id: string } }[]) => themes.map((t) => t.entry.id);

describe('the themes App settings offers from the catalogue', () => {
  it('offers a fresh catalogue’s themes and a saved copy’s, each at its newest release, and none from an expired or unavailable one', () => {
    for (const state of ['fresh', 'stale'] as const) {
      const offered = availableThemes(view({ state }), new Set());
      expect(ids(offered)).toEqual(['aurora', 'harbor', 'ledger']);
      expect(offered.map((t) => t.release.version)).toEqual(['2.0.0', '2.0.0', '2.0.0']);
    }
    // Whatever an expired or unavailable view carries, nothing is offered from it.
    expect(availableThemes(view({ state: 'expired', reason: 'Out of date.' }), new Set())).toEqual([]);
    expect(availableThemes(view({ state: 'unavailable', reason: 'Not reachable.' }), new Set())).toEqual([]);
    expect(availableThemes(null, new Set())).toEqual([]);
    // A theme with no release left to offer is not offered.
    expect(availableThemes(view({ state: 'fresh', themes: [entry('empty', 'Empty', '', [], { releases: [] })] }), new Set())).toEqual([]);
  });

  it('moves a theme between the lists as the editor’s themes load, whatever the catalogue last said of it', () => {
    // Installed a moment ago, before the catalogue says so: no longer on offer, however many are installed.
    expect(ids(availableThemes(view({ state: 'fresh' }), new Set(['harbor', 'ledger'])))).toEqual(['aurora']);
    // Removed a moment ago, while the catalogue still says it is installed: on offer again.
    const said = view({
      state: 'fresh',
      themes: THEMES.map((t) => (t.id === 'ledger' ? { ...t, installed: { state: 'installed', version: '2.0.0', source: 'user' } } : t))
    });
    expect(ids(availableThemes(said, new Set()))).toEqual(['aurora', 'harbor', 'ledger']);
    // A newer release of an installed theme is an update (#4997), not a theme to install.
    const update = view({
      state: 'fresh',
      themes: THEMES.map((t) =>
        t.id === 'aurora' ? { ...t, installed: { state: 'update-available', version: '1.0.0', source: 'user' } } : t
      )
    });
    expect(ids(availableThemes(update, new Set(['aurora'])))).toEqual(['harbor', 'ledger']);
  });

  it('finds themes by every word typed and every tag chosen, and lists each tag once', () => {
    const offered = availableThemes(view({ state: 'fresh' }), new Set());
    expect(catalogueTags(offered)).toEqual(['blog', 'business', 'portfolio']);
    const found = (query: string, tags: string[] = []) => [...matchingThemes(offered, query, new Set(tags))].sort();
    expect(found('')).toEqual(['aurora', 'harbor', 'ledger']);
    // By name, description or tag, ignoring case and accents, every word.
    expect(found('HARBOR')).toEqual(['harbor']);
    expect(found('water')).toEqual(['harbor']);
    expect(found('calm portfólio')).toEqual(['aurora']);
    expect(found('calm nothing')).toEqual([]);
    // Every chosen tag, and the search with them.
    expect(found('', ['blog'])).toEqual(['aurora', 'harbor']);
    expect(found('', ['blog', 'business'])).toEqual(['harbor']);
    expect(found('ledger', ['blog'])).toEqual([]);
  });

  it('says what state the catalogue is in when it isn’t fresh, and whether it can be tried again', () => {
    expect(catalogueNotice(null, NOW)).toEqual({ kind: 'reading' });
    expect(catalogueNotice(view({ state: 'fresh' }), NOW)).toBeNull();
    const saved = catalogueNotice(view({ state: 'stale', reason: 'The theme catalog could not be checked. No connection.' }), NOW);
    expect(saved).toMatchObject({
      kind: 'offline',
      label: 'Saved copy',
      reason: 'The theme catalog could not be checked. No connection.',
      canRetry: true
    });
    expect(saved && 'message' in saved && saved.message).toMatch(
      /^Showing the themes the theme catalog listed when it was last checked, (today|yesterday), \d/
    );
    expect(catalogueNotice(view({ state: 'expired', reason: 'It expired.', themes: [] }), NOW)).toMatchObject({
      kind: 'expired',
      label: 'Expired',
      reason: 'It expired.',
      canRetry: true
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
    // Never more than the whole, whatever a report says.
    expect(installProgressText({ phase: 'downloading', received: 9 * 1024 * 1024, total: 8 * 1024 * 1024 })).toBe(
      'Downloading 8.0 MB of 8.0 MB…'
    );
    expect(installProgressText({ phase: 'downloading', received: 0, total: 0 })).toBe('Downloading…');
    expect(installProgressText({ phase: 'installing', received: 8, total: 8 })).toBe('Installing…');
    expect(installProgressText({ phase: 'downloading', received: 1, total: 8 }, true)).toBe('Canceling…');
    // An update of an installed theme (#4997) says so where an install would.
    expect(installProgressText(null, false, true)).toBe('Waiting to update…');
    expect(installProgressText({ phase: 'queued', received: 0, total: 0 }, false, true)).toBe('Waiting to update…');
    expect(installProgressText({ phase: 'installing', received: 8, total: 8 }, true, true)).toBe('Canceling…');
    expect(installProgressText({ phase: 'installing', received: 8, total: 8 }, false, true)).toBe('Updating…');
    expect(installProgressText({ phase: 'downloading', received: 0, total: 0 }, false, true)).toBe('Downloading…');
  });

  it('says where each installed theme came from, never that it comes with the app, and never guesses', () => {
    expect(themeOrigin({ source: 'user', installOrigin: 'catalog' })).toBe('From the theme catalog');
    expect(themeOrigin({ source: 'user', installOrigin: 'file' })).toBe('From a file');
    // A record that can't be read is no reason to say either.
    expect(themeOrigin({ source: 'user' })).toBe('Source unknown');
    // Only an installed release has a record: a development folder's or the repository's is what its folder says.
    expect(themeOrigin({ source: 'dev', installOrigin: 'catalog' })).toBe('From a development folder');
    expect(themeOrigin({ source: 'bundled', installOrigin: 'file' })).toBe('Repository release');
    for (const source of ['user', 'dev', 'bundled'] as const) expect(themeOrigin({ source })).not.toMatch(/comes with/i);
  });
});

describe('what the catalogue says of an installed theme (#4997)', () => {
  /** Aurora as the editor loaded it: installed in the person's themes folder at `version`. */
  const aurora = (version: string, over: Partial<{ source: 'user' | 'bundled' | 'dev'; digest: string; firstParty: boolean }> = {}) => ({
    id: 'aurora',
    version,
    source: 'user' as const,
    digest: `aurora-${version}`.padEnd(64, '0'),
    firstParty: true,
    ...over
  });
  const revoked = (version: string, reason = 'It sends visitors’ addresses to a third party.'): RevokedRelease => ({
    theme: 'aurora',
    version,
    digest: `aurora-${version}`.padEnd(64, '0'),
    reason
  });

  it('offers the newest release only when it is newer than the one installed, from a fresh catalog or a saved copy', () => {
    for (const state of ['fresh', 'stale'] as const) {
      const news = installedThemeNews(aurora('1.0.0'), view({ state }));
      expect(news?.revoked).toBeNull();
      expect(news?.update?.entry.id).toBe('aurora');
      expect(news?.update?.release).toMatchObject({ version: '2.0.0', size: 4 * 1024 * 1024 });
    }
    // Up to date, or newer than the catalog's newest (a file's release, say): nothing to say.
    expect(installedThemeNews(aurora('2.0.0'), view({ state: 'fresh' }))).toBeNull();
    expect(installedThemeNews(aurora('2.0.1'), view({ state: 'fresh' }))).toBeNull();
    // Ordered as releases are, not as text: 10 is newer than 9.
    expect(installedThemeNews(aurora('1.9.0'), view({ state: 'fresh' }))?.update?.release.version).toBe('2.0.0');
    const ten = entry('aurora', 'Aurora', '', [], {
      releases: [{ ...THEMES[0].releases[0], version: '1.10.0' }]
    });
    expect(installedThemeNews(aurora('1.9.0'), view({ state: 'fresh', themes: [ten] }))?.update?.release.version).toBe('1.10.0');
    // An expired or unavailable catalog offers nothing, nor does a theme it doesn't list, nor no catalog at all.
    for (const state of ['expired', 'unavailable'] as const) expect(installedThemeNews(aurora('1.0.0'), view({ state }))).toBeNull();
    expect(installedThemeNews({ ...aurora('1.0.0'), id: 'elsewhere' }, view({ state: 'fresh' }))).toBeNull();
    expect(installedThemeNews(aurora('1.0.0'), null)).toBeNull();
  });

  it('offers no update for a release the installer doesn’t replace: a development folder’s or the repository’s', () => {
    expect(installedThemeNews(aurora('1.0.0', { source: 'dev' }), view({ state: 'fresh' }))).toBeNull();
    expect(installedThemeNews(aurora('1.0.0', { source: 'bundled' }), view({ state: 'fresh' }))).toBeNull();
    // Nor for someone's own theme under the ID, unsigned: the catalog's release is SiteOrigin's, never a newer one of it.
    expect(installedThemeNews(aurora('1.0.0', { firstParty: false }), view({ state: 'fresh' }))).toBeNull();
    // As the loader leaves an unsigned release: no `firstParty` at all.
    const { firstParty: _, ...unsigned } = aurora('1.0.0');
    expect(installedThemeNews(unsigned, view({ state: 'fresh' }))).toBeNull();
  });

  it('flags a withdrawn release by its digest, even from an expired catalog, with the newer release that replaces it', () => {
    const withdrawn = revoked('1.0.0');
    const news = installedThemeNews(aurora('1.0.0'), view({ state: 'fresh', revoked: [withdrawn] }));
    expect(news?.revoked).toEqual(withdrawn);
    expect(news?.update?.release.version).toBe('2.0.0');
    expect(news?.checked).toBe(true);
    // Revocations never lapse: flagged from an expired copy, which offers nothing in its place though it lists a newer
    // release, and says it wasn't read for one.
    expect(installedThemeNews(aurora('1.0.0'), view({ state: 'expired', revoked: [withdrawn] }))).toEqual({
      revoked: withdrawn,
      update: null,
      checked: false
    });
    // The newest release withdrawn, the catalog offers only an older one: flagged, with no update, which would be a
    // downgrade a project made with it doesn't accept.
    const older = entry('aurora', 'Aurora', '', [], { releases: [THEMES[0].releases[1]] });
    expect(installedThemeNews(aurora('2.0.0'), view({ state: 'fresh', themes: [older], revoked: [revoked('2.0.0')] }))).toEqual({
      revoked: revoked('2.0.0'),
      update: null,
      checked: true
    });
    // Another copy of the same version (another digest) is another release, which the revocation doesn't name.
    expect(
      installedThemeNews(aurora('1.0.0', { digest: 'e'.repeat(64) }), view({ state: 'fresh', revoked: [withdrawn] }))?.revoked
    ).toBeNull();
    // The repository's copy of a withdrawn release is flagged too, though only an update of the app replaces it; a
    // development release is never revoked.
    expect(installedThemeNews(aurora('1.0.0', { source: 'bundled' }), view({ state: 'fresh', revoked: [withdrawn] }))).toEqual({
      revoked: withdrawn,
      update: null,
      checked: true
    });
    expect(installedThemeNews(aurora('1.0.0', { source: 'dev' }), view({ state: 'fresh', revoked: [withdrawn] }))).toBeNull();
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

const choice = (theme: string, version = '2.0.0') => ({ theme, name: theme.toUpperCase(), version, digest: 'd'.repeat(64) });
const empty = (installs: { get(): { running: ReadonlyMap<string, unknown>; failed: ReadonlyMap<string, unknown> } }) =>
  installs.get().running.size === 0 && installs.get().failed.size === 0;

describe('installs asked for in App settings', () => {
  it('asks for the theme only if missing, under a request of its own, and never twice for one theme', async () => {
    const fake = fakeApi();
    let n = 0;
    const installs = createCatalogueInstalls(fake.api, { requestId: () => `r${++n}` });
    const first = installs.install(choice('aurora'));
    // Taken at once: a second press while it runs asks nothing, whatever release it names.
    expect(await installs.install(choice('aurora', '3.0.0'))).toBeNull();
    expect(fake.asked).toEqual([{ requestId: 'r1', theme: 'aurora', version: '2.0.0', digest: 'd'.repeat(64), ifMissing: true }]);
    expect(installs.get().running.get('aurora')).toMatchObject({ requestId: 'r1', progress: null, canceling: false });
    fake.answer('r1', { ok: true, id: 'aurora', name: 'Aurora', version: '2.0.0', replaced: null });
    expect(await first).toMatchObject({ ok: true });
    expect(empty(installs)).toBe(true);
  });

  it('installs a theme whose ID every object has a property for as any other', async () => {
    const fake = fakeApi();
    const installs = createCatalogueInstalls(fake.api, { requestId: () => 'r1' });
    expect(installs.get().running.has('constructor')).toBe(false);
    const done = installs.install(choice('constructor'));
    expect(fake.asked.map((r) => r.theme)).toEqual(['constructor']);
    fake.answer('r1', { ok: false, reason: 'download', message: 'No connection.' });
    await done;
    expect(installs.get().failed.get('constructor')?.message).toBe('No connection.');
    expect(installs.get().failed.has('toString')).toBe(false);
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
    expect(installs.get().running.get('harbor')?.progress).toEqual({ phase: 'downloading', received: 5, total: 10 });
    expect(installs.get().running.get('aurora')?.progress).toBeNull();
    fake.tell({ requestId: 'r1', theme: 'aurora', version: '2.0.0', phase: 'installing', received: 10, total: 10 });
    expect(installs.get().running.get('aurora')?.progress).toEqual({ phase: 'installing', received: 10, total: 10 });
    fake.answer('r1', { ok: true, id: 'aurora', name: 'Aurora', version: '2.0.0', replaced: null });
    await a;
    expect(fake.listening()).toBe(1);
    fake.answer('r2', { ok: true, id: 'harbor', name: 'Harbor', version: '2.0.0', replaced: null });
    await b;
    // The last one done, nothing is heard any longer.
    expect(fake.listening()).toBe(0);
  });

  it('keeps why an install failed until it is dismissed or tried again, forgets a cancel, and stops telling a listener that left', async () => {
    const fake = fakeApi();
    let n = 0;
    const installs = createCatalogueInstalls(fake.api, { requestId: () => `r${++n}` });
    let told = 0;
    const off = installs.subscribe(() => told++);
    const a = installs.install(choice('aurora'));
    fake.answer('r1', { ok: false, reason: 'download', message: 'The theme could not be downloaded. No connection.' });
    await a;
    expect(installs.get().failed.get('aurora')).toEqual({
      name: 'AURORA',
      version: '2.0.0',
      update: false,
      message: 'The theme could not be downloaded. No connection.'
    });
    // Tried again, the reason goes while it runs; this time it is canceled, which is no failure.
    const again = installs.install(choice('aurora'));
    expect(installs.get().failed.size).toBe(0);
    fake.answer('r2', { ok: false, canceled: true, message: 'Canceled.' });
    await again;
    expect(empty(installs)).toBe(true);
    // A request that couldn't be sent at all says so.
    const broken = installs.install(choice('harbor'));
    fake.answer('r3', new Error('The window closed.'));
    await broken;
    expect(installs.get().failed.get('harbor')?.message).toBe('HARBOR could not be installed: The window closed.');
    const before = told;
    off();
    installs.dismiss('harbor');
    expect(installs.get().failed.size).toBe(0);
    expect(told).toBe(before);
  });

  it('asks to update an installed theme in place of an older release, never only if missing, in the theme’s one slot (#4997)', async () => {
    const fake = fakeApi();
    let n = 0;
    const installs = createCatalogueInstalls(fake.api, { requestId: () => `r${++n}` });
    const update = installs.install({ ...choice('aurora', '2.1.0'), update: true });
    // An install of the same theme waits for it: one at a time per theme, whichever was asked for.
    expect(await installs.install(choice('aurora', '2.1.0'))).toBeNull();
    // `ifMissing` would answer at once that the theme is installed, downloading nothing.
    expect(fake.asked).toEqual([{ requestId: 'r1', theme: 'aurora', version: '2.1.0', digest: 'd'.repeat(64), update: true }]);
    expect(installs.get().running.get('aurora')).toMatchObject({ requestId: 'r1', update: true });
    fake.tell({ requestId: 'r1', theme: 'aurora', version: '2.1.0', phase: 'downloading', received: 1, total: 2 });
    expect(installs.get().running.get('aurora')?.progress).toEqual({ phase: 'downloading', received: 1, total: 2 });
    await installs.cancel('aurora');
    expect(fake.canceled).toEqual(['r1']);
    fake.answer('r1', {
      ok: false,
      reason: 'in-use',
      message: 'The open project uses this theme. Open another project first, then update it.'
    });
    expect(await update).toMatchObject({ ok: false, reason: 'in-use' });
    // Its failure says it was an update, so the panel shows it on the installed theme's row.
    expect(installs.get().failed.get('aurora')).toEqual({
      name: 'AURORA',
      version: '2.1.0',
      update: true,
      message: 'The open project uses this theme. Open another project first, then update it.'
    });
    // A request that couldn't be sent says it was an update.
    const broken = installs.install({ ...choice('harbor'), update: true });
    fake.answer('r2', new Error('The window closed.'));
    await broken;
    expect(installs.get().failed.get('harbor')?.message).toBe('HARBOR could not be updated: The window closed.');
    // An install still asks only if missing.
    void installs.install(choice('ledger'));
    expect(fake.asked[2]).toEqual({ requestId: 'r3', theme: 'ledger', version: '2.0.0', digest: 'd'.repeat(64), ifMissing: true });
  });

  it('sends Cancel for the theme’s own request, and lets it be asked again when it couldn’t be sent', async () => {
    const fake = fakeApi();
    let n = 0;
    const installs = createCatalogueInstalls(fake.api, { requestId: () => `r${++n}` });
    const a = installs.install(choice('aurora'));
    fake.failCancel(true);
    await installs.cancel('aurora');
    expect(installs.get().running.get('aurora')?.canceling).toBe(false);
    fake.failCancel(false);
    await installs.cancel('aurora');
    expect(fake.canceled).toEqual(['r1']);
    expect(installs.get().running.get('aurora')?.canceling).toBe(true);
    // Asked once is enough until it answers.
    await installs.cancel('aurora');
    expect(fake.canceled).toEqual(['r1']);
    // Nothing under way for a theme: nothing is sent.
    await installs.cancel('harbor');
    expect(fake.canceled).toEqual(['r1']);
    fake.answer('r1', { ok: false, canceled: true, message: 'Canceled.' });
    await a;
    expect(empty(installs)).toBe(true);
  });
});
