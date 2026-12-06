/**
 * Requests the editor window sends the controller with arguments of the wrong shape (#1856): each is refused with a
 * reason, or ignored, before anything reads it, and never throws a TypeError in the main process.
 */
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
      { ...good, attempt: {} }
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
});
