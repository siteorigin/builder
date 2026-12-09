/**
 * Requests the editor window sends the controller with arguments of the wrong shape (#1856): each is refused with a
 * reason, or ignored, before anything reads it, and never throws a TypeError in the main process.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '', revealed: [] as string[] }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: (p: string) => env.revealed.push(p) },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: {}
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { samplesWanted } = await import('@engine/theme-content');

type Attaching = { attach(s: unknown, workspace: object, runtime: object): Promise<void>; workspaceKey: string };
const dirs: string[] = [];
const closing: Array<() => Promise<unknown>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-ipc-args-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
  env.revealed = [];
});
afterEach(async () => {
  for (const c of closing.splice(0)) await c().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

function controller() {
  const c = new Controller(() => null);
  c.send = () => undefined;
  closing.push(() => c.close());
  return c;
}

/** A controller with a Business project open in it. */
async function opened() {
  const dir = join(temp('project'), 'site');
  await (await ProjectSession.create(dir, createStarterState('business', 'Argument Checks', false))).close();
  const session = await ProjectSession.open(dir, 'this-window');
  closing.push(() => session.close());
  const c = controller();
  await partOf<Attaching>(c, 'lifecycle').attach(session, {}, { state: 'error', message: 'No preview in this test.' });
  return { c, session, dir, key: partOf<Attaching>(c, 'lifecycle').workspaceKey };
}

const rename = (name: string) => ({ operations: [{ type: 'site.update', name }] });

describe('new project requests (#1856)', () => {
  it('refuses options that are missing or of the wrong kind, making nothing and telling no progress', async () => {
    const c = controller();
    const sent: string[] = [];
    c.send = (channel: string) => void sent.push(channel);
    const parentDir = temp('parent');
    const good = { name: 'Harbour Lights', parentDir, starter: 'blank', sampleImages: false };
    for (const opts of [
      null,
      undefined,
      'Harbour',
      7,
      {},
      { ...good, name: null },
      { ...good, parentDir: 123 },
      { ...good, starter: 5 },
      { ...good, starter: 'x'.repeat(81) },
      { ...good, sampleImages: 'yes' },
      { ...good, sampleImages: null },
      { ...good, themeId: 5 },
      { ...good, attempt: {} },
      // A catalogue release to install first names a version, a manifest digest, and the theme it is of (#4991).
      { ...good, themeId: 'studio', install: 'studio' },
      { ...good, themeId: 'studio', install: { version: '1.0.0' } },
      { ...good, themeId: 'studio', install: { version: '1.0', digest: 'a'.repeat(64) } },
      { ...good, themeId: 'studio', install: { version: '1.0.0', digest: 'A'.repeat(64) } },
      { ...good, themeId: 'studio', install: { version: '1.0.0', digest: 'a'.repeat(63) } },
      { ...good, themeId: 'studio', install: { version: '1.0.0', digest: 'a'.repeat(65) } },
      { ...good, themeId: 'studio', install: { version: `1.0.0-${'a'.repeat(60)}`, digest: 'a'.repeat(64) } },
      { ...good, install: { version: '1.0.0', digest: 'a'.repeat(64) } },
      { ...good, themeId: '../studio', install: { version: '1.0.0', digest: 'a'.repeat(64) } }
    ])
      expect(await c.create(opts as never)).toEqual({
        ok: false,
        message: 'The project could not be created: no name, folder or starter was given.'
      });
    // The starting points are the theme's own (its site kits), so a starter it does not have is refused by name.
    for (const starter of ['nope', '__proto__'])
      expect(await c.create({ ...good, starter } as never)).toEqual({
        ok: false,
        message: `The Foundation theme has no starting point "${starter}". Choose another.`
      });
    expect(sent).toEqual([]);
    expect(readdirSync(parentDir)).toEqual([]);
    // Without sample images is without them: the request is made as the e2e scripts send it.
    const made = vi
      .spyOn(partOf<{ createProject(o: unknown): Promise<unknown> }>(c, 'lifecycle'), 'createProject')
      .mockResolvedValue({ ok: true });
    const { sampleImages: _none, ...noSamples } = good;
    expect(await c.create(noSamples as never)).toEqual({ ok: true });
    expect(await c.create(good as never)).toEqual({ ok: true });
    expect(made.mock.calls.map(([o]) => o)).toEqual([noSamples, good]);
  });
});

describe('Reveal in Finder (#1856)', () => {
  it('ignores a path that is not text, and still reveals the open project when none is named', async () => {
    const { c, dir } = await opened();
    for (const p of [123, null, {}, ['x']]) expect(() => c.revealInFinder(p)).not.toThrow();
    c.revealInFinder();
    await vi.waitFor(() => expect(env.revealed).toEqual([dir]));
    c.revealInFinder(join(dir, 'siteorigin', 'site.json'));
    await vi.waitFor(() => expect(env.revealed).toEqual([dir, join(dir, 'siteorigin', 'site.json')]));
  });
});

describe('edits (#1856)', () => {
  it('refuses a batch with no list of operations, with or without a project open', async () => {
    const bare = controller();
    for (const batch of [null, undefined, 'x', {}, { operations: 'x' }]) {
      expect(await bare.apply(batch as never, null as never)).toMatchObject({
        ok: false,
        revision: 0,
        error: { code: 'INVALID_ARGUMENT' }
      });
      expect(await bare.saveWhileAsking(batch as never, null as never)).toMatchObject({
        ok: false,
        revision: 0,
        error: { code: 'INVALID_ARGUMENT' }
      });
    }
    const { c, session } = await opened();
    expect((await c.apply(rename('First') as never)).ok).toBe(true);
    const revision = session.revision;
    expect(revision).toBeGreaterThan(0);
    for (const batch of [null, { operations: { 0: 'x' } }]) {
      expect(await c.apply(batch as never, null as never)).toMatchObject({ ok: false, revision, error: { code: 'INVALID_ARGUMENT' } });
      expect(await c.saveWhileAsking(batch as never, null as never)).toMatchObject({
        ok: false,
        revision,
        error: { code: 'INVALID_ARGUMENT' }
      });
    }
    expect(session.revision).toBe(revision);
    expect(session.state.site.name).toBe('First');
  });

  it('writes no sample picture for a batch the engine refuses, and writes them for one it saves (#4566)', async () => {
    const { c, session, dir } = await opened();
    const pictures = () =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.(webp|jpe?g|png|avif)$/i.test(f) && !f.includes('.siteorigin'))
        .sort();
    // A page laid out with the theme's pictures, which a project made without sample images doesn't have.
    const layout = ['team', 'about', 'portfolio'].find(
      (id) => samplesWanted(session.state, [{ type: 'page.create', title: 'P', route: '/p/', layoutId: id }]).length
    );
    expect(layout).toBeDefined();
    const page = { type: 'page.create', title: 'Our team', route: '/our-team/', layoutId: layout };
    const before = pictures();
    // An operation that isn't one, and one the schema reads but that can't be saved as JSON.
    for (const refused of [
      { type: 'site.update', name: 42 },
      { type: 'site.update', name: 'Big', extra: 1n }
    ])
      expect(await c.apply({ operations: [page, refused] } as never)).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
    expect(pictures()).toEqual(before);
    expect(Object.keys(session.state.pages).some((id) => session.state.pages[id].route === '/our-team/')).toBe(false);
    // The same page alone is saved, with its pictures.
    expect((await c.apply({ operations: [page] } as never)).ok).toBe(true);
    expect(pictures().length).toBeGreaterThan(before.length);
  });

  it('refuses a batch the engine can’t read at once, never waiting its turn for the project’s files (#4566)', async () => {
    const { c, session } = await opened();
    // The project busy with other work until the test lets it go: an edit that waits its turn waits for that.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const busy = (session as unknown as { serialize(fn: () => Promise<void>): Promise<void> }).serialize(() => gate);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise((resolve) => (timer = setTimeout(() => resolve('waited'), 10_000)));
    // One it can read waits its turn meanwhile, and is saved once it comes.
    let saved = false;
    const saving = c.apply(rename('Saved') as never).then((r) => ((saved = true), r));
    try {
      for (const op of [{ type: 'site.update', name: 42 }, { type: 'site.update', name: 'Big', extra: 1n }, { type: 'no.such' }])
        expect(await Promise.race([c.apply({ operations: [op] } as never), waited])).toMatchObject({
          ok: false,
          error: { code: 'INVALID_ARGUMENT' }
        });
      expect(saved).toBe(false);
    } finally {
      clearTimeout(timer);
      release();
    }
    await busy;
    expect((await saving).ok).toBe(true);
    expect(session.state.site.name).toBe('Saved');
  });

  it('refuses operations that cannot be written as JSON instead of throwing', async () => {
    const { c, session } = await opened();
    const cycle: Record<string, unknown> = { type: 'site.update', name: 'Loop' };
    cycle.self = cycle;
    for (const op of [cycle, { type: 'site.update', name: 'Big', extra: 1n }])
      expect(await c.apply({ operations: [op] } as never)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENT' } });
    expect(session.state.site.name).toBe('Argument Checks');
  });

  it('applies an edit sent with no options object, dropping a label that is not text', async () => {
    const { c, session } = await opened();
    expect((await c.apply(rename('Null Options') as never, null as never)).ok).toBe(true);
    expect(session.state.site.name).toBe('Null Options');
    expect((await c.apply({ ...rename('Odd Label'), label: 42 } as never, { label: { x: 1 }, coalesceKey: 7 } as never)).ok).toBe(true);
    expect(session.historyInfo().undoLabel).toBe('Edit');
  });

  it('refuses an edit whose opening is not text rather than taking it as the open project', async () => {
    const { c, session, key } = await opened();
    for (const opening of [123, null, { key }])
      expect(await c.apply(rename('Elsewhere') as never, { opening } as never)).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    expect(session.state.site.name).toBe('Argument Checks');
    expect((await c.apply(rename('Here') as never, { opening: key })).ok).toBe(true);
    expect(session.state.site.name).toBe('Here');
  });

  it('refuses a held save sent with no options object, or a non-text opening, without admitting it', async () => {
    const { c, session } = await opened();
    const admit = vi.spyOn(c as unknown as { admitSave(runId: string): unknown }, 'admitSave');
    expect(await c.saveWhileAsking(rename('Held') as never, null as never)).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' }
    });
    expect(await c.saveWhileAsking(rename('Held') as never, { runId: 'run', base: [], opening: null } as never)).toMatchObject({
      ok: false,
      error: { code: 'CONFLICT' }
    });
    expect(admit).not.toHaveBeenCalled();
    expect(session.state.site.name).toBe('Argument Checks');
    expect(existsSync(session.dir)).toBe(true);
  });

  it('refuses a held save the engine would refuse before admitting it, so no answer waits for it (#4566)', async () => {
    const { c, session, key } = await opened();
    const admit = vi.spyOn(c as unknown as { admitSave(runId: string): unknown }, 'admitSave');
    for (const op of [
      { type: 'site.update', name: 42 },
      { type: 'site.update', name: 'Big', extra: 1n }
    ])
      expect(await c.saveWhileAsking({ operations: [op] } as never, { runId: 'run', base: [null], opening: key })).toMatchObject({
        ok: false,
        error: { code: 'INVALID_ARGUMENT' }
      });
    // Nor one that doesn't say what each field held before it.
    expect(await c.saveWhileAsking(rename('Held') as never, { runId: 'run', base: [], opening: key })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT' }
    });
    expect(admit).not.toHaveBeenCalled();
    // A batch the engine reads is admitted, and refused only because no request is waiting.
    expect(await c.saveWhileAsking(rename('Held') as never, { runId: 'run', base: ['Argument Checks'], opening: key })).toMatchObject({
      ok: false,
      error: { code: 'BUSY' }
    });
    expect(admit).toHaveBeenCalledWith('run');
    expect(session.state.site.name).toBe('Argument Checks');
  });
});

describe('a recorded revision (#4566)', () => {
  it('is none when it isn’t a whole number, opened either way, so the editor can send it back with each edit', async () => {
    for (const [name, revision] of [
      ['state.json', 1.5],
      ['history.json', 2 ** 53]
    ] as const) {
      const dir = join(temp('project'), 'site');
      const created = await ProjectSession.create(dir, createStarterState('business', 'Argument Checks', false));
      const file = name === 'state.json' ? created.local('state.json') : created.local('history', 'history.json');
      await created.close();
      const prior = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as object) : {};
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ ...prior, revision }));
      // Looked at first, which writes nothing, then opened to edit.
      for (const open of [
        () => ProjectSession.openReadOnly(dir, { reason: 'Looked at', canUnlock: false }),
        () => ProjectSession.open(dir, 'this-window')
      ]) {
        const session = await open();
        closing.push(() => session.close());
        expect([name, Number.isSafeInteger(session.revision)]).toEqual([name, true]);
        await session.close();
      }
    }
  });
});
