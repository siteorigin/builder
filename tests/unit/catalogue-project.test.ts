/**
 * Making a project from a theme that isn't installed yet (#4991, renderer/src/lib/catalogue-project.ts): the theme is
 * installed from the catalogue, then the project is made from it, as one flow whose Cancel stops whichever step is
 * under way; and the themes a picker offers, online, offline and with none installed.
 */
import { describe, expect, it } from 'vitest';
import type { ThemePack } from '@catalogue/pack';
import type { ThemeCatalogueEntry, ThemeCatalogueView, ThemeInstallProgress, ThemeInstallResult } from '@catalogue/theme-catalogue';
import { registerPacks } from '@catalogue/index';
import type { CreateProjectOptions, ProgressEvent } from '@shared/api';
import { projectThemeChoices } from '@catalogue/theme-choices';
import {
  createFromCatalogue,
  downloadBlockedText,
  installCatalogueChoice,
  type CatalogueProjectApi,
  type CatalogueProjectRequest,
  type CatalogueProjectStep
} from '../../src/renderer/src/lib/catalogue-project';

const DIGEST = 'd'.repeat(64);

const pack = (id: string, over: Partial<ThemePack> = {}) => ({ id, name: id[0].toUpperCase() + id.slice(1), ...over }) as ThemePack;

function entry(id: string, over: Partial<ThemeCatalogueEntry> = {}): ThemeCatalogueEntry {
  return {
    id,
    name: id[0].toUpperCase() + id.slice(1),
    description: `The ${id} theme.`,
    author: 'SiteOrigin',
    license: 'GPL-3.0-or-later',
    tags: [],
    releases: [
      {
        version: '2.0.0',
        digest: DIGEST,
        publishedAt: '2026-11-01T00:00:00.000Z',
        size: 2048,
        offers: {
          siteKits: [
            { id: 'studio', name: 'Studio', description: '', siteTypes: [], tags: [], pages: [], home: 'home', samplePictures: true },
            { id: 'shop', name: 'Shop', description: '', siteTypes: [], tags: [], pages: [], home: 'home', samplePictures: false }
          ],
          defaultKit: 'studio',
          styleVariations: [{ id: 'dusk', name: 'Dusk', swatches: ['#123456'] }],
          fonts: [],
          covers: []
        }
      },
      { version: '1.0.0', digest: 'e'.repeat(64), publishedAt: '2026-10-01T00:00:00.000Z', size: 1024, offers: emptyOffers() }
    ],
    installed: { state: 'not-installed' },
    ...over
  };
}

function emptyOffers() {
  return { siteKits: [], styleVariations: [], fonts: [], covers: [] };
}

const head = { sequence: 5, issuedAt: '2026-12-01T00:00:00.000Z', expiresAt: '2027-01-01T00:00:00.000Z' };
const fresh = (themes: ThemeCatalogueEntry[]): ThemeCatalogueView => ({
  state: 'fresh',
  checkedAt: '2026-12-09T00:00:00.000Z',
  index: head,
  themes,
  revoked: [],
  featured: [],
  canCheck: true
});
const OFFLINE_REASON = 'The theme catalog could not be checked. The server could not be reached.';
const stale = (themes: ThemeCatalogueEntry[], canCheck = true): ThemeCatalogueView => ({
  state: 'stale',
  checkedAt: '2026-12-01T00:00:00.000Z',
  reason: OFFLINE_REASON,
  index: head,
  themes,
  revoked: [],
  featured: [],
  canCheck
});

describe('the themes a picker offers for a new project', () => {
  it('offers the installed themes, then the ones a fresh catalogue offers, each from its newest release', () => {
    const { choices, notice } = projectThemeChoices(
      fresh([
        entry('aurora'),
        entry('meadow', { installed: { state: 'update-available', version: '1.0.0', source: 'user' } }),
        entry('zephyr')
      ]),
      // An unsigned release installed in the themes folder: not SiteOrigin's, so no catalogue release replaces it.
      [pack('meadow', { version: '1.0.0', source: 'user' }), pack('fixture', { devOnly: true }), pack('lantern')]
    );
    expect(notice).toEqual({ kind: 'online' });
    // Installed, a theme is made from as it is installed: one the catalogue can't update (not SiteOrigin's release in
    // the person's themes folder) also when the catalogue has a newer release; a development fixture makes no project,
    // so it is never offered.
    expect(choices.map((c) => [c.kind, c.theme.id])).toEqual([
      ['installed', 'meadow'],
      ['installed', 'lantern'],
      ['available', 'aurora'],
      ['available', 'zephyr']
    ]);
    expect(choices[2]).toMatchObject({ kind: 'available', release: { version: '2.0.0', digest: DIGEST } });
  });

  it('says when an installed theme’s pictures are the catalogue’s copy of the very release installed, not a newer one’s (#5301)', () => {
    const view = fresh([entry('meadow', { installed: { state: 'update-available', version: '1.0.0', source: 'user' } })]);
    const exact = (digest?: string) => {
      const [choice] = projectThemeChoices(view, [pack('meadow', digest ? { digest } : {})]).choices;
      return choice.kind === 'installed' ? [choice.offers?.defaultKit, choice.exact ?? false] : null;
    };
    // Listed by its digest: its own offers, its very release's.
    expect(exact('e'.repeat(64))).toEqual([undefined, true]);
    expect(exact(DIGEST)).toEqual(['studio', true]);
    // Not listed, or with no digest: the newest release's offers, which aren't its own.
    expect(exact('f'.repeat(64))).toEqual(['studio', false]);
    expect(exact()).toEqual(['studio', false]);
  });

  it('offers an older SiteOrigin release installed as the catalogue’s newest, which updates it, so what is shown is what is made', () => {
    const older = pack('meadow', { version: '1.0.0', source: 'user', firstParty: true, digest: 'e'.repeat(64) });
    const meadow = entry('meadow', { installed: { state: 'update-available', version: '1.0.0', source: 'user' } });
    // Another theme listed first, so the update is the meadow entry's own.
    const aurora = entry('aurora');
    const { choices } = projectThemeChoices(fresh([aurora, meadow]), [older]);
    // One choice for the theme: the newest release (the one installed is listed too, and never offered in its place).
    expect(choices).toEqual([
      { kind: 'available', theme: meadow, release: meadow.releases[0], installed: older },
      { kind: 'available', theme: aurora, release: aurora.releases[0] }
    ]);
    expect(meadow.releases[0]).toMatchObject({ version: '2.0.0', digest: DIGEST });
  });

  it('offers an installed theme as it is when the catalogue can’t update it, and names the newer release the open project holds back', () => {
    const older = pack('meadow', { version: '1.0.0', source: 'user', firstParty: true });
    const updatable = entry('meadow', { installed: { state: 'update-available', version: '1.0.0', source: 'user' } });
    const kinds = (view: ThemeCatalogueView, installed: ThemePack[], held?: ReadonlySet<string>) =>
      projectThemeChoices(view, installed, false, held).choices.map((c) => [c.kind, c.kind === 'installed' ? (c.newer ?? null) : null]);
    // The open project holds the release it uses: the main process never updates it under the project, so a site made
    // now is made from it, and the newer release is named for the preview to say so.
    expect(kinds(fresh([updatable]), [older], new Set(['meadow']))).toEqual([['installed', '2.0.0']]);
    // Another theme held is no hold on this one.
    expect(kinds(fresh([updatable]), [older], new Set(['aurora']))).toEqual([['available', null]]);
    // The catalogue's word on another release than the one loaded (installed again meanwhile) updates nothing.
    expect(kinds(fresh([updatable]), [{ ...older, version: '1.5.0' }])).toEqual([['installed', null]]);
    // A saved copy of the catalogue downloads nothing until a check finds it.
    expect(kinds(stale([updatable]), [older])).toEqual([['installed', null]]);
    // The release installed is the newest.
    expect(
      kinds(fresh([entry('meadow', { installed: { state: 'installed', version: '2.0.0', source: 'user' } })]), [
        { ...older, version: '2.0.0' }
      ])
    ).toEqual([['installed', null]]);
    // The app's own release, a development folder's, and someone else's under the theme's ID are never updated.
    for (const over of [{ source: 'bundled' as const }, { source: 'dev' as const }, { firstParty: false }])
      expect(kinds(fresh([updatable]), [{ ...older, ...over }])).toEqual([['installed', null]]);
    // An unsigned release, which the loader leaves without the first-party mark.
    const { firstParty: _firstParty, ...unsigned } = older;
    expect(kinds(fresh([updatable]), [unsigned as ThemePack])).toEqual([['installed', null]]);
  });

  it('keeps a fresh catalogue’s themes on offer, downloadable, while it is checked again, and says nothing of the check (#5137)', () => {
    for (const installed of [[pack('meadow'), pack('lantern')], []]) {
      const { choices, canDownload, notice } = projectThemeChoices(fresh([entry('aurora')]), installed, true);
      expect(choices.map((c) => [c.kind, c.theme.id])).toEqual([...installed.map((t) => ['installed', t.id]), ['available', 'aurora']]);
      expect(canDownload).toBe(true);
      expect(notice).toEqual({ kind: 'online' });
    }
    expect(projectThemeChoices(fresh([entry('aurora')]), [pack('meadow')]).canDownload).toBe(true);
  });

  it('offers a saved copy’s themes to look at, checked again or not, and downloads none of them until a check finds the catalogue (#5137)', () => {
    for (const checking of [false, true]) {
      const { choices, canDownload, notice } = projectThemeChoices(
        stale([entry('aurora'), entry('meadow'), entry('zephyr')]),
        [pack('meadow'), pack('lantern')],
        checking
      );
      // An installed theme is still the one offered under its ID.
      expect(choices.map((c) => [c.kind, c.theme.id])).toEqual([
        ['installed', 'meadow'],
        ['installed', 'lantern'],
        ['available', 'aurora'],
        ['available', 'zephyr']
      ]);
      expect(choices[2]).toMatchObject({ kind: 'available', release: { version: '2.0.0', digest: DIGEST } });
      expect(canDownload).toBe(false);
      expect(notice).toEqual({
        kind: 'saved',
        message:
          'Showing the themes the theme catalog listed when it was last checked. Connect to the internet, then try again to download one.',
        reason: OFFLINE_REASON,
        canRetry: true,
        checking
      });
    }
    // A launch that can't check it again offers no Try again.
    expect(projectThemeChoices(stale([entry('aurora')], false), [pack('meadow')]).notice).toEqual({
      kind: 'saved',
      message: 'Showing the themes the theme catalog listed when it was last checked.',
      reason: OFFLINE_REASON,
      canRetry: false,
      checking: false
    });
  });

  it('lists a saved copy’s themes with none installed, saying one has to be downloaded first, with Try again (#5137)', () => {
    for (const checking of [false, true]) {
      const { choices, canDownload, notice } = projectThemeChoices(
        stale([entry('aurora')]),
        [pack('fixture', { devOnly: true })],
        checking
      );
      expect(choices.map((c) => [c.kind, c.theme.id])).toEqual([['available', 'aurora']]);
      expect(canDownload).toBe(false);
      expect(notice).toEqual({
        kind: 'no-theme',
        message:
          'A theme has to be downloaded before you can make a site. Connect to the internet, then try again, or install a theme from a file.',
        reason: OFFLINE_REASON,
        canRetry: true,
        checking
      });
    }
  });

  it('offers nothing from an expired index, even one that lists themes, and says a current one is fetched by Try again (#5137)', () => {
    const reason = 'The theme catalog is out of date: it expired at 2026-12-01 00:00 UTC.';
    const expired: ThemeCatalogueView = {
      state: 'expired',
      reason,
      index: head,
      themes: [entry('aurora')],
      revoked: [],
      featured: [],
      canCheck: true
    };
    const { choices, canDownload, notice } = projectThemeChoices(expired, [pack('meadow'), pack('lantern')]);
    expect(choices.map((c) => [c.kind, c.theme.id])).toEqual([
      ['installed', 'meadow'],
      ['installed', 'lantern']
    ]);
    expect(canDownload).toBe(false);
    // Out of date with a connection too (its server can confirm it unchanged): nothing says to connect.
    expect(notice).toEqual({
      kind: 'offline',
      message: 'The saved theme catalog has expired, so only your installed themes are shown. Try again to fetch a current one.',
      reason,
      canRetry: true,
      checking: false
    });
    expect(projectThemeChoices(expired, [], true)).toEqual({
      choices: [],
      canDownload: false,
      notice: {
        kind: 'no-theme',
        message:
          'A theme has to be downloaded before you can make a site. The saved theme catalog has expired: try again to fetch a current one, or install a theme from a file.',
        reason,
        canRetry: true,
        checking: true
      }
    });
    expect(projectThemeChoices({ ...expired, canCheck: false }, [pack('meadow')]).notice).toMatchObject({
      kind: 'offline',
      message: 'The saved theme catalog has expired, so only your installed themes are shown.',
      canRetry: false
    });
  });

  it('offers the installed themes alone while no index can be reached, leading with them, and says more are online', () => {
    for (const checking of [false, true]) {
      const unreachable: ThemeCatalogueView = {
        state: 'unavailable',
        reason: OFFLINE_REASON,
        index: null,
        themes: [],
        revoked: [],
        featured: [],
        canCheck: true
      };
      const { choices, canDownload, notice } = projectThemeChoices(unreachable, [pack('meadow'), pack('lantern')], checking);
      expect(choices.map((c) => c.theme.id)).toEqual(['meadow', 'lantern']);
      expect(canDownload).toBe(false);
      expect(notice).toEqual({
        kind: 'offline',
        message: 'Your installed themes are ready to use. Connect to the internet, then try again to see more from the theme catalog.',
        reason: OFFLINE_REASON,
        canRetry: true,
        checking
      });
      expect(projectThemeChoices(unreachable, [], checking)).toEqual({
        choices: [],
        canDownload: false,
        notice: {
          kind: 'no-theme',
          message:
            'A theme has to be downloaded before you can make a site. Connect to the internet, then try again, or install a theme from a file.',
          reason: OFFLINE_REASON,
          canRetry: true,
          checking
        }
      });
    }
  });

  it('says a download needs a connection, with Try again, or a file when this launch can’t fetch the catalogue', () => {
    expect(downloadBlockedText('Harbor', true)).toBe(
      'Downloading the Harbor theme needs a connection. Connect to the internet, then try again.'
    );
    expect(downloadBlockedText('Harbor', false)).toBe(
      'The Harbor theme can’t be downloaded in this launch. Install it from a file to use it.'
    );
  });

  it('offers no Try again in a launch that can’t fetch the catalogue, and still offers a theme file', () => {
    const none = {
      state: 'unavailable',
      reason: 'None here.',
      index: null,
      themes: [],
      revoked: [],
      featured: [],
      canCheck: false
    } as ThemeCatalogueView;
    expect(projectThemeChoices(none, []).notice).toEqual({
      kind: 'no-theme',
      message: 'A theme has to be downloaded before you can make a site. Install a theme from a file to start.',
      reason: 'None here.',
      canRetry: false,
      checking: false
    });
    const offline = projectThemeChoices(none, [pack('meadow')]);
    expect(offline.choices.map((c) => [c.kind, c.theme.id])).toEqual([['installed', 'meadow']]);
    expect(offline.notice).toEqual({
      kind: 'offline',
      message: 'Your installed themes are ready to use. More are available from the theme catalog online.',
      reason: 'None here.',
      canRetry: false,
      checking: false
    });
  });
});

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void; reject: (e: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type CreateReply = { ok: boolean; message?: string; workspaceKey?: string };
type InstallRequest = Parameters<CatalogueProjectApi['app']['installCatalogueTheme']>[0];

/**
 * The app's API as the flow uses it, each call held until the test answers it. A Cancel stops the step it names, as
 * main does, unless the test says that step has got too far to stop (`late`) or the request to stop fails.
 */
function fakeApi() {
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const calls: string[] = [];
  const installs: Array<{ request: InstallRequest; reply: Deferred<ThemeInstallResult> }> = [];
  const creates: Array<{ opts: CreateProjectOptions; reply: Deferred<CreateReply> }> = [];
  const late = { install: false, create: false, cancelFails: 0 };
  const failCancel = () => {
    if (late.cancelFails <= 0) return false;
    late.cancelFails--;
    return true;
  };
  const api = {
    app: {
      installCatalogueTheme(request: InstallRequest) {
        calls.push(`install ${request.theme} ${request.version}`);
        const reply = deferred<ThemeInstallResult>();
        installs.push({ request, reply });
        return reply.promise;
      },
      async cancelCatalogueThemeInstall(requestId: string) {
        calls.push(`cancel install ${requestId}`);
        if (failCancel()) throw new Error('The app did not answer.');
        const pending = installs.find((i) => i.request.requestId === requestId);
        if (pending && !late.install) pending.reply.resolve({ ok: false, canceled: true, message: 'The download was canceled.' });
      }
    },
    projects: {
      create(opts: CreateProjectOptions) {
        calls.push(`create ${opts.themeId} ${opts.starter}`);
        const reply = deferred<CreateReply>();
        creates.push({ opts, reply });
        return reply.promise;
      },
      async cancelCreate(attempt?: string) {
        calls.push(`cancel create ${attempt}`);
        if (failCancel()) throw new Error('The app did not answer.');
        const pending = creates.find((c) => c.opts.attempt === attempt);
        if (pending && !late.create) pending.reply.resolve({ ok: false, message: 'Canceled.' });
      }
    },
    on(channel: string, cb: (p: unknown) => void) {
      const set = listeners.get(channel) ?? new Set();
      listeners.set(channel, set);
      set.add(cb);
      return () => void set.delete(cb);
    }
  };
  const emit = (channel: string, payload: unknown) => listeners.get(channel)?.forEach((cb) => cb(payload));
  /** How many progress listeners are still subscribed. */
  const listening = () => [...listeners.values()].reduce((n, set) => n + set.size, 0);
  return { api: api as unknown as CatalogueProjectApi, calls, installs, creates, late, emit, listening };
}

const PROJECT = { name: 'Meadow Studio', parentDir: '/projects', starter: 'studio', sampleImages: true, variation: 'dusk' };
const fromCatalogue = (over: Partial<CatalogueProjectRequest> = {}): CatalogueProjectRequest => {
  const theme = entry('aurora');
  return { theme: { kind: 'available', theme, release: theme.releases[0] }, project: PROJECT, ...over };
};
const progress = (phase: ThemeInstallProgress['phase'], received = 0, requestId = 'run-1'): ThemeInstallProgress => ({
  requestId,
  theme: 'aurora',
  version: '2.0.0',
  phase,
  received,
  total: 100
});
const step = (s: ProgressEvent['step'], attempt = 'run-1'): ProgressEvent => ({ step: s, message: s, attempt });
const notInstalled = () => false;
const INSTALLED = { ok: true as const, id: 'aurora', name: 'Aurora', version: '2.0.0', replaced: null };
const AURORA = { id: 'aurora', name: 'Aurora', version: '2.0.0' };

/** Start the flow with the fake API, keeping the steps it reports. */
/** `installed` null: the editor's loaded themes say whether the theme is installed. */
function run(fake: ReturnType<typeof fakeApi>, request = fromCatalogue(), installed: ((id: string) => boolean) | null = notInstalled) {
  const steps: CatalogueProjectStep[] = [];
  const flow = createFromCatalogue(fake.api, request, { id: 'run-1', ...(installed ? { installed } : {}), onStep: (s) => steps.push(s) });
  return { ...flow, steps };
}

/** Let the flow's awaited replies and its next call through. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('making a project from a theme the catalogue offers', () => {
  it('installs the theme, then makes the project from it, telling only its own progress', async () => {
    const fake = fakeApi();
    const { done, steps } = run(fake);
    expect(fake.installs.map((i) => i.request)).toEqual([
      { requestId: 'run-1', theme: 'aurora', version: '2.0.0', digest: DIGEST, ifMissing: true }
    ]);
    // The project is not asked for until the theme is in.
    expect(fake.creates).toEqual([]);
    fake.emit('packs:installProgress', progress('queued'));
    fake.emit('packs:installProgress', progress('downloading', 40));
    // Another install's progress is not this flow's.
    fake.emit('packs:installProgress', progress('downloading', 99, 'someone-else'));
    fake.emit('packs:installProgress', progress('installing', 100));
    await settle();
    expect(fake.creates).toEqual([]);
    fake.installs[0].reply.resolve(INSTALLED);
    await settle();
    expect(fake.creates.map((c) => c.opts)).toEqual([{ ...PROJECT, themeId: 'aurora', attempt: 'run-1' }]);
    // Nothing more of the install reaches the dialog once the project is being made.
    fake.emit('packs:installProgress', progress('installing', 100));
    fake.emit('create:progress', step('files'));
    fake.emit('create:progress', step('files', 'another-dialog'));
    fake.emit('create:progress', step('preview'));
    fake.creates[0].reply.resolve({ ok: true, workspaceKey: 'w2' });
    expect(await done).toEqual({ ok: true, workspaceKey: 'w2', installed: AURORA });
    expect(steps).toEqual([
      { step: 'theme', progress: progress('queued') },
      { step: 'theme', progress: progress('downloading', 40) },
      { step: 'theme', progress: progress('installing', 100) },
      { step: 'project', progress: step('files') },
      { step: 'project', progress: step('preview') }
    ]);
    expect(fake.calls).toEqual(['install aurora 2.0.0', 'create aurora studio']);
    expect(fake.listening()).toBe(0);
  });

  it('says the project step has begun when its creation is asked for, before any of its progress', async () => {
    const fake = fakeApi();
    const order: string[] = [];
    const { done } = createFromCatalogue(fake.api, fromCatalogue(), {
      id: 'run-1',
      installed: notInstalled,
      onStep: (s) => order.push(s.step),
      onProjectStart: () => order.push(`start (creates asked: ${fake.creates.length})`)
    });
    fake.emit('packs:installProgress', progress('downloading', 40));
    await settle();
    expect(order).toEqual(['theme']);
    fake.installs[0].reply.resolve(INSTALLED);
    await settle();
    // Main may hold the creation on asking to leave the open project: the step is begun all the same.
    expect(order).toEqual(['theme', 'start (creates asked: 0)']);
    expect(fake.creates).toHaveLength(1);
    fake.emit('create:progress', step('files'));
    fake.creates[0].reply.resolve({ ok: true });
    await done;
    expect(order).toEqual(['theme', 'start (creates asked: 0)', 'project']);
  });

  it('never begins the project step for a theme whose install fails or is canceled first', async () => {
    const fake = fakeApi();
    let started = 0;
    const { done, cancel } = createFromCatalogue(fake.api, fromCatalogue(), {
      id: 'run-1',
      installed: notInstalled,
      onProjectStart: () => started++
    });
    await cancel();
    expect(await done).toMatchObject({ ok: false, step: 'theme', canceled: true });
    expect(started).toBe(0);
  });

  it('makes the project at once from a theme that is installed, with nothing downloaded', async () => {
    for (const request of [
      { theme: { kind: 'installed' as const, theme: pack('meadow') }, project: PROJECT },
      // Offered by the catalogue, and installed since the picker listed it.
      fromCatalogue()
    ]) {
      const fake = fakeApi();
      const { done } = run(fake, request, () => true);
      expect(fake.installs).toEqual([]);
      expect(fake.creates).toHaveLength(1);
      fake.creates[0].reply.resolve({ ok: true, workspaceKey: 'w2' });
      expect(await done).toEqual({ ok: true, workspaceKey: 'w2', installed: null });
      expect(fake.calls).toEqual([`create ${request.theme.theme.id} studio`]);
    }
  });

  it('updates an older release installed before making the project from the newest, which it shows', async () => {
    const fake = fakeApi();
    const theme = entry('aurora');
    const older = pack('aurora', { version: '1.0.0', source: 'user', firstParty: true });
    const { done, steps } = run(
      fake,
      { theme: { kind: 'available', theme, release: theme.releases[0], installed: older }, project: PROJECT },
      () => true
    );
    // Installed, it is updated all the same: never made from the older release in place of the one shown.
    expect(fake.installs.map((i) => i.request)).toEqual([
      { requestId: 'run-1', theme: 'aurora', version: '2.0.0', digest: DIGEST, update: true }
    ]);
    fake.emit('packs:installProgress', progress('downloading', 40));
    await settle();
    // The project waits for the update.
    expect(fake.creates).toEqual([]);
    fake.installs[0].reply.resolve({ ...INSTALLED, replaced: '1.0.0' });
    await settle();
    expect(fake.creates.map((c) => c.opts)).toEqual([{ ...PROJECT, themeId: 'aurora', attempt: 'run-1' }]);
    expect(steps[0]).toMatchObject({ step: 'theme', progress: { phase: 'downloading' } });
    fake.creates[0].reply.resolve({ ok: true, workspaceKey: 'w2' });
    expect(await done).toEqual({ ok: true, workspaceKey: 'w2', installed: AURORA });
  });

  it('makes no project when the update is refused, and says why', async () => {
    const fake = fakeApi();
    const theme = entry('aurora');
    const older = pack('aurora', { version: '1.0.0', source: 'user', firstParty: true });
    const { done } = run(
      fake,
      { theme: { kind: 'available', theme, release: theme.releases[0], installed: older }, project: PROJECT },
      () => true
    );
    expect(fake.installs[0].request).toMatchObject({ update: true });
    const message = 'The open project uses this theme. Open another project first, then update it.';
    fake.installs[0].reply.resolve({ ok: false, reason: 'in-use', message });
    expect(await done).toEqual({ ok: false, step: 'theme', reason: 'in-use', message });
    expect(fake.creates).toEqual([]);
  });

  it('reads the editor’s loaded themes for whether a theme is installed', async () => {
    try {
      registerPacks([pack('aurora')]);
      const fake = fakeApi();
      void run(fake, fromCatalogue(), null);
      expect(fake.calls).toEqual(['create aurora studio']);
      registerPacks([pack('meadow')]);
      const missing = fakeApi();
      void run(missing, fromCatalogue(), null);
      expect(missing.calls).toEqual(['install aurora 2.0.0']);
    } finally {
      registerPacks([]);
    }
  });

  it('makes the project from the theme installed by the install’s turn, and says it installed nothing', async () => {
    const fake = fakeApi();
    const { done } = run(fake, fromCatalogue({ project: { ...PROJECT, variation: null } }));
    fake.installs[0].reply.resolve({ ...INSTALLED, version: '3.0.0', already: true });
    await settle();
    // No style asked for stays none.
    expect(fake.creates[0].opts).toEqual({ ...PROJECT, variation: null, themeId: 'aurora', attempt: 'run-1' });
    fake.creates[0].reply.resolve({ ok: true, workspaceKey: 'w2' });
    expect(await done).toEqual({ ok: true, workspaceKey: 'w2', installed: null });
  });

  it('makes a redesigned copy from the opening it was asked for in', async () => {
    const fake = fakeApi();
    const { done } = run(fake, fromCatalogue({ redesign: { opening: 'w1' } }));
    fake.installs[0].reply.resolve(INSTALLED);
    await settle();
    expect(fake.creates[0].opts).toEqual({ ...PROJECT, themeId: 'aurora', redesign: true, redesignOpening: 'w1', attempt: 'run-1' });
    fake.creates[0].reply.resolve({ ok: true, workspaceKey: 'w2' });
    expect(await done).toEqual({ ok: true, workspaceKey: 'w2', installed: AURORA });
  });

  it('makes no project when the download fails, and says why', async () => {
    const fake = fakeApi();
    const { done, steps } = run(fake);
    fake.emit('packs:installProgress', progress('downloading', 10));
    fake.installs[0].reply.resolve({ ok: false, reason: 'download', message: 'The theme could not be downloaded. Offline.' });
    expect(await done).toEqual({ ok: false, step: 'theme', reason: 'download', message: 'The theme could not be downloaded. Offline.' });
    expect(steps).toEqual([{ step: 'theme', progress: progress('downloading', 10) }]);
    expect(fake.creates).toEqual([]);
    expect(fake.listening()).toBe(0);
  });

  it('makes no project when the install, or the creation, can’t be asked for at all', async () => {
    const fake = fakeApi();
    const { done } = run(fake);
    fake.installs[0].reply.reject(new Error('The app is quitting.'));
    expect(await done).toEqual({
      ok: false,
      step: 'theme',
      reason: 'failed',
      message: 'The theme could not be installed: The app is quitting.'
    });
    expect(fake.listening()).toBe(0);
    const again = fakeApi();
    const second = run(again, undefined, () => true);
    again.creates[0].reply.reject(new Error('The app is quitting.'));
    expect(await second.done).toEqual({
      ok: false,
      step: 'project',
      message: 'The project could not be created: The app is quitting.',
      installed: null
    });
    expect(again.listening()).toBe(0);
  });

  it('passes the project’s own answer on as it is, with the theme it installed', async () => {
    const fake = fakeApi();
    const { done } = run(fake);
    fake.installs[0].reply.resolve(INSTALLED);
    await settle();
    fake.creates[0].reply.resolve({ ok: false, message: '/projects/meadow-studio already exists and is not empty.' });
    expect(await done).toEqual({
      ok: false,
      step: 'project',
      message: '/projects/meadow-studio already exists and is not empty.',
      installed: AURORA
    });
    // The author chose to keep editing the project open: no message, and no cancel.
    const kept = fakeApi();
    const second = run(kept, undefined, () => true);
    kept.creates[0].reply.resolve({ ok: false });
    expect(await second.done).toEqual({ ok: false, step: 'project', installed: null });
  });

  it('installs nothing for a kit or style its release doesn’t offer, or the development showcase', async () => {
    for (const [project, message] of [
      [{ ...PROJECT, starter: 'portfolio' }, 'Aurora 2.0.0 has no site kit "portfolio". Choose another kit.'],
      [{ ...PROJECT, starter: 'showcase' }, 'Aurora 2.0.0 has no site kit "showcase". Choose another kit.'],
      [{ ...PROJECT, variation: 'noon' }, 'Aurora 2.0.0 has no style "noon". Choose another style.']
    ] as const) {
      const fake = fakeApi();
      expect(await run(fake, fromCatalogue({ project })).done).toEqual({ ok: false, step: 'theme', reason: 'choice', message });
      expect(fake.calls).toEqual([]);
    }
    // The showcase is never downloaded for, even from a release that names a kit so.
    const named = entry('aurora');
    named.releases[0].offers.siteKits.push({ ...named.releases[0].offers.siteKits[0], id: 'showcase' });
    const showcase = fakeApi();
    const r = await run(showcase, {
      theme: { kind: 'available', theme: named, release: named.releases[0] },
      project: { ...PROJECT, starter: 'showcase' }
    }).done;
    expect(r).toMatchObject({ ok: false, step: 'theme', reason: 'choice' });
    expect(showcase.calls).toEqual([]);
    // A blank site, and no variation, any release can make.
    const fake = fakeApi();
    void run(fake, fromCatalogue({ project: { ...PROJECT, starter: 'blank', variation: null } }));
    expect(fake.installs).toHaveLength(1);
  });
});

describe('cancelling a project made from the catalogue', () => {
  for (const phase of ['queued', 'downloading', 'installing'] as const)
    it(`stops the install while it is ${phase}, leaving no theme and no project`, async () => {
      const fake = fakeApi();
      const { done, cancel, steps } = run(fake);
      fake.emit('packs:installProgress', progress(phase, phase === 'queued' ? 0 : 50));
      expect(steps).toEqual([{ step: 'theme', progress: progress(phase, phase === 'queued' ? 0 : 50) }]);
      await cancel();
      expect(await done).toEqual({ ok: false, step: 'theme', canceled: true, message: 'The download was canceled.' });
      expect(fake.calls).toEqual(['install aurora 2.0.0', 'cancel install run-1']);
      expect(fake.creates).toEqual([]);
      expect(fake.listening()).toBe(0);
    });

  it('keeps a theme that went in place before the Cancel reached it, and makes no project', async () => {
    const fake = fakeApi();
    fake.late.install = true;
    const { done, cancel } = run(fake);
    await cancel();
    fake.installs[0].reply.resolve(INSTALLED);
    expect(await done).toEqual({ ok: false, step: 'project', canceled: true, message: 'Canceled.', installed: AURORA });
    expect(fake.calls).toEqual(['install aurora 2.0.0', 'cancel install run-1']);
    expect(fake.listening()).toBe(0);
    // Asked again once it has all ended, Cancel reaches nothing.
    await cancel();
    expect(fake.calls).toEqual(['install aurora 2.0.0', 'cancel install run-1']);
  });

  it('stops between the steps: the install answered, the project not yet asked for', async () => {
    const fake = fakeApi();
    const { done, cancel } = run(fake);
    fake.installs[0].reply.resolve(INSTALLED);
    // The install's answer is in, and the flow has not gone on yet: no step is under way for the Cancel to reach.
    await Promise.resolve();
    await cancel();
    expect(await done).toEqual({ ok: false, step: 'project', canceled: true, message: 'Canceled.', installed: AURORA });
    expect(fake.calls).toEqual(['install aurora 2.0.0']);
    expect(fake.listening()).toBe(0);
  });

  it('stops the project being made, naming its own creation, and keeps the theme installed', async () => {
    const fake = fakeApi();
    const { done, cancel } = run(fake);
    fake.installs[0].reply.resolve(INSTALLED);
    await settle();
    fake.emit('create:progress', step('files'));
    await cancel();
    expect(await done).toEqual({ ok: false, step: 'project', canceled: true, message: 'Canceled.', installed: AURORA });
    // The install had ended: the Cancel went to the creation alone.
    expect(fake.calls).toEqual(['install aurora 2.0.0', 'create aurora studio', 'cancel create run-1']);
    expect(fake.listening()).toBe(0);
  });

  it('answers as made when the project had got too far to stop', async () => {
    const fake = fakeApi();
    fake.late.create = true;
    const { done, cancel } = run(fake, undefined, () => true);
    fake.emit('create:progress', step('preview'));
    await cancel();
    expect(fake.calls).toEqual(['create aurora studio', 'cancel create run-1']);
    fake.creates[0].reply.resolve({ ok: true, workspaceKey: 'w2' });
    expect(await done).toEqual({ ok: true, workspaceKey: 'w2', installed: null });
  });

  it('keeps a refusal of the project’s own as it is when a Cancel came too late to stop it', async () => {
    const fake = fakeApi();
    fake.late.create = true;
    const { done, cancel } = run(fake, undefined, () => true);
    await cancel();
    fake.creates[0].reply.resolve({ ok: false, message: '/projects/meadow-studio already exists and is not empty.' });
    expect(await done).toEqual({
      ok: false,
      step: 'project',
      message: '/projects/meadow-studio already exists and is not empty.',
      installed: null
    });
    // Keep editing, chosen as the Cancel came too late, stays Keep editing.
    const kept = fakeApi();
    kept.late.create = true;
    const second = run(kept, undefined, () => true);
    await second.cancel();
    kept.creates[0].reply.resolve({ ok: false });
    expect(await second.done).toEqual({ ok: false, step: 'project', installed: null });
  });

  it('lets a Cancel that could not be sent be asked again, and the step goes on meanwhile', async () => {
    const fake = fakeApi();
    fake.late.cancelFails = 1;
    const { done, cancel } = run(fake);
    fake.installs[0].reply.resolve(INSTALLED);
    await settle();
    await expect(cancel()).rejects.toThrow('The app did not answer.');
    expect(fake.creates).toHaveLength(1);
    // Asked again, it reaches the creation.
    await cancel();
    expect(await done).toEqual({ ok: false, step: 'project', canceled: true, message: 'Canceled.', installed: AURORA });
    expect(fake.calls).toEqual(['install aurora 2.0.0', 'create aurora studio', 'cancel create run-1', 'cancel create run-1']);
  });

  it('lets a Cancel of the download that could not be sent be asked again', async () => {
    const fake = fakeApi();
    fake.late.cancelFails = 1;
    const { done, cancel } = run(fake);
    await expect(cancel()).rejects.toThrow('The app did not answer.');
    await cancel();
    expect(await done).toEqual({ ok: false, step: 'theme', canceled: true, message: 'The download was canceled.' });
    expect(fake.calls).toEqual(['install aurora 2.0.0', 'cancel install run-1', 'cancel install run-1']);
    expect(fake.creates).toEqual([]);
  });
});

describe('installing a catalogue theme on its own (Site styles’ theme picker, #4992)', () => {
  const choice = () => fromCatalogue().theme as Extract<CatalogueProjectRequest['theme'], { kind: 'available' }>;

  it('installs the release it names, hears only its own progress, and makes no project', async () => {
    const fake = fakeApi();
    const heard: ThemeInstallProgress[] = [];
    const install = installCatalogueChoice(fake.api, choice(), { id: 'run-1', onProgress: (p) => heard.push(p) });
    // Asked for before it returns, and heard from before that.
    expect(fake.installs[0].request).toEqual({ requestId: 'run-1', theme: 'aurora', version: '2.0.0', digest: DIGEST, ifMissing: true });
    fake.emit('packs:installProgress', progress('downloading', 40));
    fake.emit('packs:installProgress', progress('downloading', 10, 'someone-else'));
    fake.installs[0].reply.resolve(INSTALLED);
    expect(await install.done).toEqual({ ok: true, installed: AURORA });
    expect(heard.map((p) => p.received)).toEqual([40]);
    expect(fake.calls).toEqual(['install aurora 2.0.0']);
    expect(fake.listening()).toBe(0);
  });

  it('says when the theme was already there by its turn, and stops nothing once it has answered', async () => {
    const fake = fakeApi();
    const install = installCatalogueChoice(fake.api, choice(), { id: 'run-1' });
    fake.installs[0].reply.resolve({ ...INSTALLED, version: '1.5.0', already: true });
    expect(await install.done).toEqual({ ok: true, installed: null });
    await install.cancel();
    expect(fake.calls).toEqual(['install aurora 2.0.0']);
  });

  it('cancels its own install, and says why one failed', async () => {
    const fake = fakeApi();
    const install = installCatalogueChoice(fake.api, choice(), { id: 'run-1' });
    await install.cancel();
    expect(await install.done).toEqual({ ok: false, canceled: true, message: 'The download was canceled.' });
    expect(fake.calls).toEqual(['install aurora 2.0.0', 'cancel install run-1']);
    expect(fake.listening()).toBe(0);
    const failing = fakeApi();
    const broken = installCatalogueChoice(failing.api, choice(), { id: 'run-2' });
    failing.installs[0].reply.reject(new Error('The app went away.'));
    expect(await broken.done).toEqual({ ok: false, reason: 'failed', message: 'The theme could not be installed: The app went away.' });
  });
});
