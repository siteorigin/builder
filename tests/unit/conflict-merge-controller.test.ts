/**
 * A merge of a file conflict (#4624) asked of the controller, as Project health asks it: made only in the opening it
 * was merged in, only with the digest of the file compared and a merged file to write, and answered with the versions
 * it kept under Saved copies.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { partOf } from './controller-parts';

const env = vi.hoisted(() => ({ userData: '' }));
type FakeWatch = { tell: (event: string, file: string | null) => void; watch: import('node:events').EventEmitter };
const watches = vi.hoisted(() => new Map<string, FakeWatch>());
vi.mock('../../src/main/folder-watch', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    watchTree: (dir: string, tell: (event: string, file: string | null) => void) => {
      const watch = Object.assign(new EventEmitter(), { close: () => watches.get(dir)?.watch === watch && watches.delete(dir) });
      watches.set(dir, { tell, watch });
      return watch;
    }
  };
});
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: {}
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { sha, toJson } = await import('../../src/main/project/fsutil');

type Session = InstanceType<typeof ProjectSession>;
type Attaching = { attach(s: unknown, workspace: object, runtime: object): Promise<void> };
const dirs: string[] = [];
const sessions: Session[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-merge-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const c of controllers.splice(0)) await c.close();
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const SITE = 'siteorigin/site.json';

/** A project open in a controller, with site.json held in conflict: an AI run's rename rolled back around an outside edit. */
async function openWithConflict() {
  const dir = join(temp('project'), 'site');
  await (await ProjectSession.create(dir, createStarterState('business', 'Merge', false))).close();
  const session = await ProjectSession.open(dir, 'this-window');
  sessions.push(session);
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  await partOf<Attaching>(c, 'lifecycle').attach(session, {}, { state: 'error', message: 'No preview in this test.' });
  await session.beginRun('run_m');
  expect(
    (
      await session.apply(
        { operations: [{ type: 'site.update', name: 'AI name' }] },
        { label: 'AI', source: 'ai', runId: 'run_m', history: false }
      )
    ).ok
  ).toBe(true);
  const site = JSON.parse(readFileSync(join(dir, SITE), 'utf8'));
  site.description = 'Edited in another editor';
  writeFileSync(join(dir, SITE), toJson(site));
  await session.abortRun();
  expect(session.conflicts.map((x) => x.path)).toEqual([SITE]);
  return { dir, c, session, opening: partOf<{ workspaceKey: string }>(c, 'lifecycle').workspaceKey };
}

describe('a merge of a file conflict asked of the controller (#4624)', () => {
  it('is made only in its opening, with the digest compared and a file to write, and says what it kept', async () => {
    const { dir, c, session, opening } = await openWithConflict();
    const disk = readFileSync(join(dir, SITE));
    const content = toJson({ ...JSON.parse(disk.toString('utf8')), name: 'Merge', description: 'Merged' });
    const expect64 = sha(disk);
    const refused = [
      { opening: 'another-opening', expect: expect64, content },
      { expect: expect64, content },
      { opening, expect: 'not-a-digest', content },
      { opening, content },
      { opening, expect: expect64 },
      { opening, expect: expect64, content: 42 }
    ];
    // Each refused by the controller itself, before the session is asked: not taken for a changed file.
    for (const opts of refused)
      expect(await c.resolveConflict(SITE, 'merge', opts), JSON.stringify(opts)).toEqual({ ok: false, message: expect.any(String) });
    expect((await c.resolveConflict(SITE, 'merge', { opening, expect: 'not-a-digest', content })).message).toBe(
      'Choose which version of each difference to keep.'
    );
    expect(readFileSync(join(dir, SITE)).equals(disk)).toBe(true);
    expect(session.conflicts.map((x) => x.path)).toEqual([SITE]);
    const r = await c.resolveConflict(SITE, 'merge', { opening, expect: expect64, content });
    expect(r.ok).toBe(true);
    expect([...(r.saved ?? [])].sort()).toEqual(['attempted', 'builder', 'external']);
    expect(readFileSync(join(dir, SITE), 'utf8')).toBe(content);
    expect(session.state.site.description).toBe('Merged');
    expect(session.conflicts).toEqual([]);
  });
});
