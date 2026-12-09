/**
 * The editor's side of a project whose theme is missing (#4993, src/renderer/src/lib/missing-theme.ts): it asks what
 * the catalogue offers the opening, downloads exactly that release, and reopens the project once it is installed,
 * dropping every reply that lands once another opening is open.
 */
import { describe, expect, it, vi } from 'vitest';
import type { MissingThemeOffer, ThemeInstallProgress, ThemeInstallRequest, ThemeInstallResult } from '@catalogue/theme-catalogue';
import { createMissingTheme, type MissingThemeDeps } from '../../src/renderer/src/lib/missing-theme';

const offer: Extract<MissingThemeOffer, { state: 'offer' }> = {
  state: 'offer',
  theme: 'aurora',
  name: 'Aurora',
  version: '1.0.0',
  digest: 'a'.repeat(64),
  size: 2048,
  pinned: '1.0.0',
  installed: null,
  instead: null
};

/** A promise and the means to settle it from the test. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
  return { promise, resolve, reject };
}

function harness(over: Partial<MissingThemeDeps> = {}) {
  const progress = new Set<(p: ThemeInstallProgress) => void>();
  const changed = new Set<() => void>();
  const installs: ThemeInstallRequest[] = [];
  const install = deferred<ThemeInstallResult>();
  const reopened: string[] = [];
  const deps: MissingThemeDeps = {
    offer: vi.fn(async () => offer as MissingThemeOffer),
    install: async (request) => (installs.push(request), install.promise),
    cancel: vi.fn(),
    reopen: async (opening) => (reopened.push(opening), { ok: true }),
    onProgress: (cb) => (progress.add(cb), () => progress.delete(cb)),
    onThemesChanged: (cb) => (changed.add(cb), () => changed.delete(cb)),
    damaged: vi.fn(),
    newRequestId: () => 'req-1',
    ...over
  };
  const m = createMissingTheme(deps);
  const tell = (p: Partial<ThemeInstallProgress>) => {
    for (const cb of progress)
      cb({ requestId: 'req-1', theme: 'aurora', version: '1.0.0', phase: 'downloading', received: 0, total: 2048, ...p });
  };
  return { m, deps, installs, install, reopened, tell, progress, changed };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the download offered to a project whose theme is missing (#4993)', () => {
  it('asks once per opening, checking the catalogue, and downloads exactly the release offered, then reopens', async () => {
    const h = harness();
    h.m.ensure('opening-1', '/a');
    expect(h.m.get()).toEqual({ phase: 'checking' });
    h.m.ensure('opening-1', '/a');
    await settle();
    expect(h.deps.offer).toHaveBeenCalledTimes(1);
    expect(h.deps.offer).toHaveBeenCalledWith('opening-1', true);
    expect(h.m.get()).toEqual({ phase: 'answer', answer: offer });
    h.m.download();
    expect(h.installs).toEqual([{ requestId: 'req-1', theme: 'aurora', version: '1.0.0', digest: 'a'.repeat(64) }]);
    h.tell({ received: 1024 });
    expect(h.m.get()).toMatchObject({ phase: 'downloading', received: 1024, total: 2048 });
    // Another install's progress is not this one's.
    h.tell({ requestId: 'other', received: 2000 });
    expect(h.m.get()).toMatchObject({ received: 1024 });
    h.tell({ phase: 'installing', received: 2048 });
    expect(h.m.get()).toMatchObject({ phase: 'installing' });
    h.install.resolve({ ok: true, id: 'aurora', name: 'Aurora', version: '1.0.0', replaced: null });
    await settle();
    expect(h.reopened).toEqual(['opening-1']);
    expect(h.progress.size).toBe(0);
  });

  it('goes back to the offer when canceled, and says why a download failed', async () => {
    const h = harness();
    h.m.ensure('opening-1', '/a');
    await settle();
    h.m.download();
    h.m.cancel();
    expect(h.deps.cancel).toHaveBeenCalledWith('req-1');
    const newer = { ...offer, version: '1.1.0', digest: 'b'.repeat(64), instead: 'SiteOrigin withdrew Aurora 1.0.0: Broken.' };
    (h.deps.offer as ReturnType<typeof vi.fn>).mockResolvedValueOnce(newer);
    h.install.resolve({ ok: false, canceled: true, message: 'Canceled.' });
    await settle();
    // What the catalogue offers now, never the offer as it was: an index accepted meanwhile may have withdrawn it.
    expect(h.deps.offer).toHaveBeenLastCalledWith('opening-1', false);
    expect(h.m.get()).toEqual({ phase: 'answer', answer: newer });
    expect(h.progress.size).toBe(0);
    expect(h.reopened).toEqual([]);

    const failed = harness();
    failed.m.ensure('opening-1', '/a');
    await settle();
    failed.m.download();
    failed.install.resolve({ ok: false, reason: 'download', message: 'The theme could not be downloaded.' });
    await settle();
    expect(failed.m.get()).toEqual({ phase: 'failed', message: 'The theme could not be downloaded.' });
    expect(failed.progress.size).toBe(0);
    // Check again asks the catalogue afresh, which may offer a newer release in its place.
    failed.m.recheck();
    await settle();
    expect(failed.deps.offer).toHaveBeenLastCalledWith('opening-1', true);
    expect(failed.m.get()).toEqual({ phase: 'answer', answer: offer });
  });

  it('drops what lands for an opening that is no longer open, and never reopens it', async () => {
    const first = deferred<MissingThemeOffer>();
    const second = deferred<MissingThemeOffer>();
    const h = harness({ offer: vi.fn((opening: string) => (opening === 'opening-1' ? first.promise : second.promise)) });
    h.m.ensure('opening-1', '/a');
    h.m.ensure('opening-2', '/b');
    second.resolve({ state: 'offline', reason: 'Offline.' });
    await settle();
    first.resolve(offer);
    await settle();
    expect(h.m.opening()).toBe('opening-2');
    expect(h.m.get()).toEqual({ phase: 'answer', answer: { state: 'offline', reason: 'Offline.' } });

    const d = harness();
    d.m.ensure('opening-1', '/a');
    await settle();
    d.m.download();
    d.m.ensure('opening-2', '/b');
    await settle();
    const shown = d.m.get();
    expect(shown).toEqual({ phase: 'answer', answer: offer });
    // The other project's download says nothing here, and never reopens anything.
    d.tell({ received: 1024 });
    expect(d.m.get()).toBe(shown);
    d.install.resolve({ ok: true, id: 'aurora', name: 'Aurora', version: '1.0.0', replaced: null });
    await settle();
    expect(d.reopened).toEqual([]);
    expect(d.m.get()).toBe(shown);
  });

  it('carries a download on into a later opening of the same project, and reopens that one', async () => {
    const h = harness();
    h.m.ensure('opening-1', '/a');
    await settle();
    h.m.download();
    h.m.ensure('opening-2', '/b');
    await settle();
    // Its progress while another project is open is kept for when it is back.
    h.tell({ received: 1200 });
    const before = h.m.get();
    h.m.ensure('opening-3', '/a');
    expect(h.deps.offer).toHaveBeenCalledTimes(2);
    expect(h.m.get()).toMatchObject({ phase: 'downloading', received: 1200 });
    // A new object, so a view still showing the other opening redraws.
    expect(h.m.get()).not.toBe(before);
    h.tell({ received: 1500 });
    expect(h.m.get()).toMatchObject({ phase: 'downloading', received: 1500 });
    h.install.resolve({ ok: true, id: 'aurora', name: 'Aurora', version: '1.0.0', replaced: null });
    await settle();
    expect(h.reopened).toEqual(['opening-3']);
  });

  it('redraws a download carried straight into the next opening, and asks afresh when the pin changes in one', async () => {
    const h = harness();
    h.m.ensure('opening-1', '/a');
    await settle();
    h.m.download();
    const before = h.m.get();
    h.m.ensure('opening-2', '/a');
    expect(h.m.get()).toEqual(before);
    expect(h.m.get()).not.toBe(before);
    // Its theme lock changed on disk, read again into the same opening: what it needs now is asked about.
    h.m.ensure('opening-2', '/a-new-pin');
    expect(h.m.get()).toEqual({ phase: 'checking' });
    await settle();
    expect(h.deps.offer).toHaveBeenLastCalledWith('opening-2', true);
  });

  it('shows nothing a superseded pin’s question or reopening answers', async () => {
    const pending = deferred<MissingThemeOffer>();
    const reopening = deferred<{ ok: boolean; message?: string }>();
    const h = harness({ reopen: () => reopening.promise });
    h.m.ensure('opening-1', '/a');
    await settle();
    h.m.download();
    // The pin changes within the opening while A downloads, and changes back while B's question is out.
    (h.deps.offer as ReturnType<typeof vi.fn>).mockReturnValueOnce(pending.promise);
    h.m.ensure('opening-1', '/a-pin-b');
    h.m.ensure('opening-1', '/a');
    expect(h.m.get()).toMatchObject({ phase: 'downloading' });
    h.install.resolve({ ok: false, reason: 'download', message: 'A could not be downloaded.' });
    await settle();
    pending.resolve({ ...offer, version: '2.0.0' });
    await settle();
    expect(h.m.get()).toEqual({ phase: 'failed', message: 'A could not be downloaded.' });

    // A reopening for one pin that fails once another pin is shown leaves that one's offer.
    const r = harness({ reopen: () => reopening.promise });
    r.m.ensure('opening-1', '/a');
    await settle();
    r.m.download();
    r.install.resolve({ ok: true, id: 'aurora', name: 'Aurora', version: '1.0.0', replaced: null });
    await settle();
    expect(r.m.get()).toEqual({ phase: 'reopening' });
    r.m.ensure('opening-1', '/a-pin-b');
    await settle();
    const shown = r.m.get();
    expect(shown).toEqual({ phase: 'answer', answer: offer });
    reopening.resolve({ ok: false, message: 'The pin is still not met.' });
    await settle();
    expect(r.m.get()).toBe(shown);
  });

  it('keeps each project’s download apart, and never carries one into another pin of the same folder', async () => {
    let n = 0;
    const installs: Array<{ request: ThemeInstallRequest; done: ReturnType<typeof deferred<ThemeInstallResult>> }> = [];
    const h = harness({
      newRequestId: () => `req-${++n}`,
      install: (request) => {
        const done = deferred<ThemeInstallResult>();
        installs.push({ request, done });
        return done.promise;
      }
    });
    h.m.ensure('opening-1', '/a');
    await settle();
    h.m.download();
    h.m.ensure('opening-2', '/b');
    await settle();
    h.m.download();
    expect(installs.map((i) => i.request.requestId)).toEqual(['req-1', 'req-2']);
    // Back to the first project: its own download, which it can cancel, and no second one.
    h.m.ensure('opening-3', '/a');
    expect(h.m.get()).toMatchObject({ phase: 'downloading', requestId: 'req-1' });
    h.m.cancel();
    expect(h.deps.cancel).toHaveBeenCalledWith('req-1');
    // The same folder with another pin (its theme lock changed while it was closed) is asked about afresh.
    h.m.ensure('opening-4', '/b-other-pin');
    expect(h.m.get()).toEqual({ phase: 'checking' });
  });

  it('keeps a download as it is while one is under way: no second question, check or refresh', async () => {
    const h = harness();
    h.m.ensure('opening-1', '/a');
    await settle();
    h.m.download();
    h.tell({ received: 512, total: 0 });
    // A queued install's first word has no size: the offer's stands.
    expect(h.m.get()).toMatchObject({ phase: 'downloading', received: 512, total: 2048 });
    h.m.recheck();
    for (const cb of h.changed) cb();
    h.m.download();
    await settle();
    expect(h.deps.offer).toHaveBeenCalledTimes(1);
    expect(h.installs).toHaveLength(1);
    expect(h.m.get()).toMatchObject({ phase: 'downloading', received: 512 });
  });

  it('refreshes quietly when the catalogue or the themes change, never checking the catalogue again', async () => {
    const h = harness();
    h.m.ensure('opening-1', '/a');
    await settle();
    (h.deps.offer as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ state: 'installed' });
    for (const cb of h.changed) cb();
    expect(h.m.get()).toEqual({ phase: 'answer', answer: offer });
    await settle();
    expect(h.deps.offer).toHaveBeenLastCalledWith('opening-1', false);
    expect(h.m.get()).toEqual({ phase: 'answer', answer: { state: 'installed' } });
    h.m.reopen();
    await settle();
    expect(h.reopened).toEqual(['opening-1']);
  });

  it('says why a reopening failed, and shows a damaged project as any opening does', async () => {
    const damaged = { dir: '/p', message: 'Damaged.' } as never;
    const h = harness({ reopen: async () => ({ ok: false, message: 'It could not be reopened.', damaged }) });
    h.m.ensure('opening-1', '/a');
    await settle();
    h.m.download();
    h.install.resolve({ ok: true, id: 'aurora', name: 'Aurora', version: '1.0.0', replaced: null });
    await settle();
    expect(h.deps.damaged).toHaveBeenCalledWith(damaged, 'opening-1');
    expect(h.m.get()).toEqual({ phase: 'failed', message: 'It could not be reopened.' });
  });
});
