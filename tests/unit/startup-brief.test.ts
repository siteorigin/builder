/**
 * The startup brief (#5341, shared/startup-brief.ts): what the author told Welcome's startup chat about the site, kept in
 * a project made from one of its recommendations. It is read only as it may be kept; projects:create keeps it in the
 * new project's workspace state (`.siteorigin/workspace.json`), never its site, and only for a site made from a kit;
 * the editor's saves never write or clear it; the first request to the assistant takes it once, and the author can
 * remove it, each for the opening that is open alone.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readStartupBrief, STARTUP_BRIEF_FIELD_MAX, startupBriefAnswers } from '@shared/startup-brief';
import { PERSONALIZE_ANSWER_MAX } from '@shared/personalize';

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => tmpdir(), getVersion: () => '0.0.0' },
  BrowserWindow: class {},
  dialog: {},
  shell: {}
}));
vi.mock('../../src/main/settings', () => ({
  addRecent: async () => undefined,
  setRecentThemeReleases: async () => undefined,
  renameRecent: async () => undefined,
  isTrusted: async () => true,
  trust: async () => undefined,
  loadSettings: async () => ({ settings: { developerMode: false } })
}));
vi.mock('../../src/main/runtime/manager', () => ({
  nativeCheckStuck: () => false,
  dependenciesReady: async () => true,
  prepareDependencies: async () => undefined,
  previewOutputReady: async () => {},
  stageDependencies: () => ({ adopt: async () => undefined, discard: async () => undefined }),
  seedUnderWay: () => false,
  buildProject: async () => ({ ok: true, logs: [] }),
  DevServer: class {
    status = { state: 'idle' };
    onStatus() {}
    onPublished() {}
    onGone() {}
    notifyRevision() {}
    async start() {}
    async stop() {}
  }
}));

const { Controller } = await import('../../src/main/controller');

const BRIEF = { purpose: 'A family bakery in Kestrelmouth', audience: 'Neighbours and cafés', visitorGoal: 'Order a birthday cake' };

describe('reading a brief', () => {
  it('takes a purpose and, at most, an audience and a goal, each one line within its limit', () => {
    expect(readStartupBrief(BRIEF)).toEqual(BRIEF);
    expect(readStartupBrief({ purpose: '  A   bakery\n', audience: ' ', visitorGoal: null })).toEqual({ purpose: 'A bakery' });
    expect(readStartupBrief({ purpose: 'x'.repeat(STARTUP_BRIEF_FIELD_MAX) })).not.toBeNull();
    for (const raw of [
      null,
      'A bakery',
      ['A bakery'],
      {},
      { purpose: ' ' },
      { purpose: null },
      { audience: 'Neighbours' },
      { purpose: 'A bakery', tone: 'warm' },
      { purpose: 7 },
      { purpose: 'x'.repeat(STARTUP_BRIEF_FIELD_MAX + 1) },
      { purpose: 'A bakery', visitorGoal: ['Order'] }
    ])
      expect(readStartupBrief(raw)).toBeNull();
  });

  it('answers Personalize with AI’s two questions: what the site is for and who for, then what visitors should do', () => {
    expect(startupBriefAnswers(BRIEF)).toEqual({
      doing: 'A family bakery in Kestrelmouth\nAudience: Neighbours and cafés',
      next: 'Order a birthday cake'
    });
    expect(startupBriefAnswers({ purpose: 'A bakery' })).toEqual({ doing: 'A bakery', next: '' });
    const long = { purpose: 'p'.repeat(160), audience: 'a'.repeat(160), visitorGoal: 'g'.repeat(160) };
    const answers = startupBriefAnswers(long);
    expect(answers.doing.length).toBeLessThanOrEqual(PERSONALIZE_ANSWER_MAX);
    expect(answers.next.length).toBeLessThanOrEqual(PERSONALIZE_ANSWER_MAX);
  });
});

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];

afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

function setup() {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'so-startup-brief-')));
  dirs.push(parent);
  const c = new Controller(() => null);
  controllers.push(c);
  return { c, parent };
}

const workspaceFile = (dir: string) => join(dir, '.siteorigin', 'workspace.json');
const onDisk = (dir: string) => (existsSync(workspaceFile(dir)) ? JSON.parse(readFileSync(workspaceFile(dir), 'utf8')) : {});

/** Every file of the project outside its own `.siteorigin` folder: the site and its documents. */
function siteFiles(dir: string, at = dir): string[] {
  return readdirSync(at).flatMap((name) => {
    const path = join(at, name);
    if (at === dir && (name === '.siteorigin' || name === 'node_modules')) return [];
    return statSync(path).isDirectory() ? siteFiles(dir, path) : [path];
  });
}

async function made(c: InstanceType<typeof Controller>, parent: string, extra: Record<string, unknown>, name = 'Leith Loaves') {
  const r = await c.create({ name, parentDir: parent, starter: 'business', sampleImages: false, ...extra } as never);
  expect(r).toMatchObject({ ok: true });
  await c.flush();
  return c.session!.dir;
}

describe('a project made with a brief', () => {
  it('keeps it in its workspace state alone, never in its site, and opens with it', async () => {
    const { c, parent } = setup();
    const dir = await made(c, parent, { startupBrief: { ...BRIEF, purpose: `  ${BRIEF.purpose} ` } });
    expect(c.snapshot()!.localState.startupBrief).toEqual(BRIEF);
    await vi.waitFor(() => expect(onDisk(dir).startupBrief).toEqual(BRIEF));
    for (const file of siteFiles(dir)) expect(readFileSync(file, 'utf8'), file).not.toContain('Kestrelmouth');
  });

  it('is refused, with nothing made, for a brief that can’t be kept', async () => {
    const { c, parent } = setup();
    for (const startupBrief of [
      { audience: 'Neighbours' },
      { purpose: 'x'.repeat(STARTUP_BRIEF_FIELD_MAX + 1) },
      { purpose: 'A', tone: 'warm' }
    ]) {
      expect(
        await c.create({ name: 'Refused', parentDir: parent, starter: 'business', sampleImages: false, startupBrief } as never)
      ).toEqual({
        ok: false,
        message: 'The project could not be created: the site brief sent with it could not be read.'
      });
      expect(existsSync(join(parent, 'refused'))).toBe(false);
    }
    expect(c.session).toBeNull();
  });

  it('keeps none for a Blank site, and none for a project made without one', async () => {
    const { c, parent } = setup();
    const blank = await made(c, parent, { starter: 'blank', startupBrief: BRIEF }, 'Blank');
    expect(c.snapshot()!.localState).not.toHaveProperty('startupBrief');
    expect(onDisk(blank)).not.toHaveProperty('startupBrief');
    const plain = await made(c, parent, {}, 'Plain');
    expect(c.snapshot()!.localState).not.toHaveProperty('startupBrief');
    expect(onDisk(plain)).not.toHaveProperty('startupBrief');
  });

  it('is neither written nor cleared by the editor’s saves', async () => {
    const { c, parent } = setup();
    const dir = await made(c, parent, { startupBrief: BRIEF });
    const key = c.snapshot()!.workspaceKey;
    c.saveLocalState({ leftTab: 'layers', startupBrief: undefined }, key);
    c.saveLocalState({ startupBrief: { purpose: 'Something else' } } as never, key);
    await c.flush();
    expect(c.snapshot()!.localState).toMatchObject({ leftTab: 'layers', startupBrief: BRIEF });
    await vi.waitFor(() => expect(onDisk(dir)).toMatchObject({ leftTab: 'layers', startupBrief: BRIEF }));
  });

  it('is taken once, by the open project’s first request, and is gone from its file', async () => {
    const { c, parent } = setup();
    const dir = await made(c, parent, { startupBrief: BRIEF });
    const session = c.session!;
    expect(c.takeStartupBrief(session)).toEqual(BRIEF);
    expect(c.takeStartupBrief(session)).toBeNull();
    expect(c.snapshot()!.localState).not.toHaveProperty('startupBrief');
    await vi.waitFor(() => expect(onDisk(dir)).not.toHaveProperty('startupBrief'));
    // Opened again, it has none to give.
    await c.close();
    expect((await c.open(dir)).ok).toBe(true);
    expect(c.snapshot()!.localState).not.toHaveProperty('startupBrief');
    expect(c.takeStartupBrief(c.session!)).toBeNull();
  });

  it('stays, across a reopening, until it is taken or removed, and only its own opening removes it', async () => {
    const { c, parent } = setup();
    const dir = await made(c, parent, { startupBrief: BRIEF });
    const first = c.snapshot()!.workspaceKey;
    const old = c.session!;
    await c.close();
    expect((await c.open(dir)).ok).toBe(true);
    expect(c.snapshot()!.localState.startupBrief).toEqual(BRIEF);
    // The earlier opening's session, and its opening, reach nothing.
    expect(c.takeStartupBrief(old)).toBeNull();
    c.dismissStartupBrief(first);
    expect(c.snapshot()!.localState.startupBrief).toEqual(BRIEF);
    c.dismissStartupBrief(c.snapshot()!.workspaceKey);
    expect(c.snapshot()!.localState).not.toHaveProperty('startupBrief');
    await vi.waitFor(() => expect(onDisk(dir)).not.toHaveProperty('startupBrief'));
    expect(c.takeStartupBrief(c.session!)).toBeNull();
  });
});
