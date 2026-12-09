/**
 * Making a project from a theme that isn't installed yet (#4991, renderer/src/lib/catalogue-project.ts): the theme is
 * installed from the catalogue, then the project is made from it, as one flow whose Cancel stops whichever step is
 * under way; and the themes a picker offers, online, offline and with none installed.
 */
import { describe, expect, it } from 'vitest';
import type { ThemePack } from '@catalogue/pack';
import type { ThemeCatalogueEntry, ThemeCatalogueView, ThemeInstallProgress, ThemeInstallResult } from '@catalogue/theme-catalogue';
import type { CreateProjectOptions, ProgressEvent } from '@shared/api';
import {
  createFromCatalogue,
  projectThemeChoices,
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
        offers: {
          siteKits: [
            { id: 'studio', name: 'Studio', description: '', siteTypes: [], tags: [], pages: [], samplePictures: true },
            { id: 'shop', name: 'Shop', description: '', siteTypes: [], tags: [], pages: [], samplePictures: false }
          ],
          defaultKit: 'studio',
          styleVariations: [{ id: 'dusk', name: 'Dusk', swatches: ['#123456'] }],
          fonts: [],
          covers: []
        }
      },
      { version: '1.0.0', digest: 'e'.repeat(64), publishedAt: '2026-10-01T00:00:00.000Z', offers: emptyOffers() }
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
  canCheck: true
});
const OFFLINE_REASON = 'The theme catalog could not be checked. The server could not be reached.';
const stale = (themes: ThemeCatalogueEntry[], canCheck = true): ThemeCatalogueView => ({
  state: 'stale',
  checkedAt: '2026-12-01T00:00:00.000Z',
  reason: OFFLINE_REASON,
  index: head,
  themes,
  canCheck
});

describe('the themes a picker offers for a new project', () => {
  it('offers the installed themes, then the ones a fresh catalogue offers, each from its newest release', () => {
    const { choices, notice } = projectThemeChoices(
      fresh([entry('aurora'), entry('meadow', { installed: { state: 'update-available', version: '1.0.0', source: 'user' } })]),
      [pack('meadow'), pack('fixture', { devOnly: true })]
    );
    expect(notice).toEqual({ kind: 'online' });
    // Installed, a theme is made from as it is installed, also when the catalogue has a newer release; a development
    // fixture makes no project, so it is never offered.
    expect(choices.map((c) => [c.kind, c.theme.id])).toEqual([
      ['installed', 'meadow'],
      ['catalogue', 'aurora']
    ]);
    expect(choices[1]).toMatchObject({ kind: 'catalogue', release: { version: '2.0.0', digest: DIGEST } });
  });

  it('offers the installed themes alone while the catalogue can’t be reached, and says more are online', () => {
    for (const view of [
      stale([entry('aurora')]),
      { state: 'expired', reason: 'The theme catalog is out of date.', index: head, themes: [], canCheck: true } as ThemeCatalogueView,
      { state: 'unavailable', reason: OFFLINE_REASON, index: null, themes: [], canCheck: true } as ThemeCatalogueView
    ]) {
      const { choices, notice } = projectThemeChoices(view, [pack('meadow')], true);
      expect(choices.map((c) => c.theme.id)).toEqual(['meadow']);
      expect(notice).toEqual({
        kind: 'offline',
        message: 'More themes are available online. Connect to the internet, then try again to see them.',
        reason: 'reason' in view ? view.reason : '',
        canRetry: true,
        checking: true
      });
    }
  });

  it('says a theme has to be downloaded first when none is installed and the catalogue can’t be reached, with Try again', () => {
    const { choices, notice } = projectThemeChoices(stale([entry('aurora')]), [pack('fixture', { devOnly: true })]);
    expect(choices).toEqual([]);
    expect(notice).toEqual({
      kind: 'no-theme',
      message:
        'A theme has to be downloaded before you can make a site. Connect to the internet, then try again, or install a theme from a file.',
      reason: OFFLINE_REASON,
      canRetry: true,
      checking: false
    });
  });

  it('offers no Try again in a launch that can’t fetch the catalogue, and still offers a theme file', () => {
    const none = { state: 'unavailable', reason: 'None here.', index: null, themes: [], canCheck: false } as ThemeCatalogueView;
    expect(projectThemeChoices(none, []).notice).toEqual({
      kind: 'no-theme',
      message: 'A theme has to be downloaded before you can make a site. Install a theme from a file to start.',
      reason: 'None here.',
      canRetry: false,
      checking: false
    });
    expect(projectThemeChoices(stale([], false), [pack('meadow')]).notice).toMatchObject({
      kind: 'offline',
      message: 'More themes are available online.',
      canRetry: false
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

/**
 * The app's API as the flow uses it, each call held until the test answers it. A Cancel stops the step it names, as
 * main does, unless the test says that step has got too far to stop (`late`).
 */
function fakeApi() {
  const listeners = new Map<string, Set<(p: unknown) => void>>();
  const calls: string[] = [];
  const installs: Array<{
    request: Parameters<CatalogueProjectApi['app']['installCatalogueTheme']>[0];
    reply: Deferred<ThemeInstallResult>;
  }> = [];
  const creates: Array<{ opts: CreateProjectOptions; reply: Deferred<CreateReply> }> = [];
  const late = { install: false, create: false, cancelFails: false };
  const api = {
    app: {
      installCatalogueTheme(request: (typeof installs)[number]['request']) {
        calls.push(`install ${request.theme} ${request.version}`);
        const reply = deferred<ThemeInstallResult>();
        installs.push({ request, reply });
        return reply.promise;
      },
      async cancelCatalogueThemeInstall(requestId: string) {
        calls.push(`cancel install ${requestId}`);
        if (late.cancelFails) throw new Error('The app did not answer.');
        const pending = installs.find((i) => i.request.requestId === requestId);
        if (pending && !late.install) pending.reply.resolve({ ok: false, canceled: true, message: 'Canceled.' });
      },
      async checkThemeCatalogue() {
        throw new Error('not used');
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
        if (late.cancelFails) throw new Error('The app did not answer.');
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
  return { theme: { kind: 'catalogue', theme, release: theme.releases[0] }, project: PROJECT, ...over };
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

/** Start the flow with the fake API, keeping the steps it reports. */
function run(fake: ReturnType<typeof fakeApi>, request = fromCatalogue(), signal?: AbortSignal, installed = notInstalled) {
  const steps: CatalogueProjectStep[] = [];
  const cancelFailures: unknown[] = [];
  const done = createFromCatalogue(fake.api, request, {
    id: 'run-1',
    signal,
    installed,
    onStep: (s) => steps.push(s),
    onCancelFailed: (e) => cancelFailures.push(e)
  });
  return { done, steps, cancelFailures };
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
    fake.emit('packs:installProgress', progress('queued'));
    fake.emit('packs:installProgress', progress('downloading', 40));
    // Another install's progress is not this flow's.
    fake.emit('packs:installProgress', progress('downloading', 99, 'someone-else'));
    fake.emit('packs:installProgress', progress('installing', 100));
    fake.installs[0].reply.resolve(INSTALLED);
    await settle();
    expect(fake.creates.map((c) => c.opts)).toEqual([{ ...PROJECT, themeId: 'aurora', attempt: 'run-1' }]);
    // Nothing more of the install reaches the dialog once the project is being made.
    fake.emit('packs:installProgress', progress('installing', 100));
    fake.emit('create:progress', step('files'));
    fake.emit('create:progress', step('files', 'another-dialog'));
    fake.emit('create:progress', step('preview'));
    fake.creates[0].reply.resolve({ ok: true, workspaceKey: 'w2' });
    expect(await done).toEqual({ ok: true, workspaceKey: 'w2', installed: { id: 'aurora', name: 'Aurora', version: '2.0.0' } });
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

  it('makes the project at once from a theme that is installed, with nothing downloaded', async () => {
    for (const request of [
      { theme: { kind: 'installed' as const, theme: pack('meadow') }, project: PROJECT },
      // Offered by the catalogue, and installed since the picker listed it.
      fromCatalogue()
    ]) {
      const fake = fakeApi();
      const { done } = run(fake, request, undefined, () => true);
      expect(fake.installs).toEqual([]);
      expect(fake.creates).toHaveLength(1);
      fake.creates[0].reply.resolve({ ok: true, workspaceKey: 'w2' });
      expect(await done).toEqual({ ok: true, workspaceKey: 'w2', installed: null });
      expect(fake.calls).toEqual([`create ${request.theme.theme.id} studio`]);
    }
  });

  it('makes the project from the theme installed by the install’s turn, and says it installed nothing', async () => {
    const fake = fakeApi();
    const { done } = run(fake);
    fake.installs[0].reply.resolve({ ...INSTALLED, version: '3.0.0', already: true });
    await settle();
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
    expect(await done).toMatchObject({ ok: true });
  });

  it('makes no project when the download fails, and says why', async () => {
    const fake = fakeApi();
    const { done } = run(fake);
    fake.emit('packs:installProgress', progress('downloading', 10));
    fake.installs[0].reply.resolve({ ok: false, reason: 'download', message: 'The theme could not be downloaded. Offline.' });
    expect(await done).toEqual({ ok: false, step: 'theme', reason: 'download', message: 'The theme could not be downloaded. Offline.' });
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
    const again = fakeApi();
    const second = run(again, undefined, undefined, () => true);
    again.creates[0].reply.reject(new Error('The app is quitting.'));
    expect(await second.done).toEqual({
      ok: false,
      step: 'project',
      message: 'The project could not be created: The app is quitting.',
      installed: null
    });
  });

  it('passes a refusal of the project on as it is, with the theme it installed', async () => {
    const fake = fakeApi();
    const { done } = run(fake);
    fake.installs[0].reply.resolve(INSTALLED);
    await settle();
    fake.creates[0].reply.resolve({ ok: false, message: '/projects/meadow-studio already exists and is not empty.' });
    expect(await done).toEqual({
      ok: false,
      step: 'project',
      message: '/projects/meadow-studio already exists and is not empty.',
      installed: { id: 'aurora', name: 'Aurora', version: '2.0.0' }
    });
  });

  it('installs nothing for a kit or style its release doesn’t offer', async () => {
    for (const project of [
      { ...PROJECT, starter: 'portfolio' },
      { ...PROJECT, variation: 'noon' }
    ]) {
      const fake = fakeApi();
      const r = await run(fake, fromCatalogue({ project })).done;
      expect(r).toMatchObject({ ok: false, step: 'theme', reason: 'choice' });
      expect(fake.calls).toEqual([]);
    }
    // A blank site, and no variation, any release can make.
    const fake = fakeApi();
    void run(fake, fromCatalogue({ project: { ...PROJECT, starter: 'blank', variation: null } }));
    expect(fake.installs).toHaveLength(1);
  });
});

describe('cancelling a project made from the catalogue', () => {
  it('does nothing at all when it is canceled before it begins', async () => {
    const fake = fakeApi();
    const abort = new AbortController();
    abort.abort();
    expect(await run(fake, undefined, abort.signal).done).toEqual({ ok: false, step: 'theme', canceled: true, message: 'Canceled.' });
    expect(fake.calls).toEqual([]);
  });

  for (const phase of ['queued', 'downloading', 'installing'] as const)
    it(`stops the install while it is ${phase}, leaving no theme and no project`, async () => {
      const fake = fakeApi();
      const abort = new AbortController();
      const { done } = run(fake, undefined, abort.signal);
      fake.emit('packs:installProgress', progress(phase, phase === 'queued' ? 0 : 50));
      abort.abort();
      expect(await done).toEqual({ ok: false, step: 'theme', canceled: true, message: 'Canceled.' });
      expect(fake.calls).toEqual(['install aurora 2.0.0', 'cancel install run-1']);
      expect(fake.creates).toEqual([]);
      expect(fake.listening()).toBe(0);
    });

  it('keeps a theme that went in place before the Cancel reached it, and makes no project', async () => {
    const fake = fakeApi();
    fake.late.install = true;
    const abort = new AbortController();
    const { done } = run(fake, undefined, abort.signal);
    abort.abort();
    await settle();
    fake.installs[0].reply.resolve(INSTALLED);
    expect(await done).toEqual({
      ok: false,
      step: 'project',
      canceled: true,
      message: 'Canceled.',
      installed: { id: 'aurora', name: 'Aurora', version: '2.0.0' }
    });
    expect(fake.calls).toEqual(['install aurora 2.0.0', 'cancel install run-1']);
  });

  it('stops the project being made, naming its own creation, and keeps the theme installed', async () => {
    const fake = fakeApi();
    const abort = new AbortController();
    const { done } = run(fake, undefined, abort.signal);
    fake.installs[0].reply.resolve(INSTALLED);
    await settle();
    fake.emit('create:progress', step('files'));
    abort.abort();
    expect(await done).toEqual({
      ok: false,
      step: 'project',
      canceled: true,
      message: 'Canceled.',
      installed: { id: 'aurora', name: 'Aurora', version: '2.0.0' }
    });
    // The install had ended: the Cancel went to the creation alone.
    expect(fake.calls).toEqual(['install aurora 2.0.0', 'create aurora studio', 'cancel create run-1']);
    expect(fake.listening()).toBe(0);
  });

  it('answers as made when the project had got too far to stop', async () => {
    const fake = fakeApi();
    fake.late.create = true;
    const abort = new AbortController();
    const { done } = run(fake, undefined, abort.signal, () => true);
    fake.emit('create:progress', step('preview'));
    abort.abort();
    await settle();
    fake.creates[0].reply.resolve({ ok: true, workspaceKey: 'w2' });
    expect(await done).toEqual({ ok: true, workspaceKey: 'w2', installed: null });
  });

  it('says so when a Cancel can’t be asked for, and the step goes on', async () => {
    const fake = fakeApi();
    fake.late.cancelFails = true;
    const abort = new AbortController();
    const { done, cancelFailures } = run(fake, undefined, abort.signal);
    abort.abort();
    await settle();
    expect(cancelFailures).toEqual([new Error('The app did not answer.')]);
    fake.installs[0].reply.resolve(INSTALLED);
    // Canceled meanwhile, it begins no project once the theme is in.
    expect(await done).toMatchObject({ ok: false, step: 'project', canceled: true });
    expect(fake.creates).toEqual([]);
  });
});
