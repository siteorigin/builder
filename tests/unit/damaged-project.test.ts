/**
 * A project with a damaged canonical document is not opened, and says which file and why in plain, punctuated words,
 * with what the author can do about it: show the file in its folder, or take the project off Recent projects (#2151).
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '', revealed: [] as string[] }));
vi.mock('electron', () => ({
  app: { getPath: () => env.userData, isPackaged: false, getAppPath: () => process.cwd(), getVersion: () => '0.0.0' },
  dialog: { showOpenDialog: vi.fn() },
  BrowserWindow: class {},
  shell: { showItemInFolder: (p: string) => env.revealed.push(p) }
}));

vi.stubGlobal('window', { builder: { platform: 'test' } });

const { Controller } = await import('../../src/main/controller');
const { addRecent, loadSettings, removeRecent } = await import('../../src/main/settings');
const { ProjectSession } = await import('../../src/main/project/session');
const { readProject } = await import('../../src/main/project/documents');
const { createStarterState } = await import('@catalogue/starters');
const load = (path: string) => import(/* @vite-ignore */ path);
const { damagedReply } = (await load('../../src/renderer/src/lib/damaged-project')) as {
  damagedReply: (askedIn: string | undefined) => (damaged: object) => void;
};
const store = (await load('../../src/renderer/src/store')) as {
  getState: () => { damagedProject: object | null };
  setState: (s: object) => void;
};

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = tmp('so-userdata-');
  env.revealed.length = 0;
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

/** A sound project on disk, closed, for one file to be damaged in. */
async function project() {
  const dir = join(tmp('so-damaged-'), 'cafe');
  mkdirSync(dir);
  const state = createStarterState('blank', 'Cafe', false);
  const session = await ProjectSession.create(dir, state);
  await session.close();
  return { dir, state };
}

const settle = () => new Promise((r) => setTimeout(r, 50));
const reasonFor = (file: string, why: string) => `Could not read ${file}: ${why}.`;
const NOT_JSON = 'it is incomplete or damaged (not valid JSON)';

describe('a damaged project document', () => {
  it.each([
    ['truncated', '{"themeId": "x"', NOT_JSON],
    ['empty', '', NOT_JSON],
    ['left with merge markers', '<<<<<<< HEAD\n{}\n=======\n{}\n>>>>>>> main\n', NOT_JSON],
    ['a JSON null', 'null', 'it does not hold a project document'],
    ['an array', '[]', 'it does not hold a project document']
  ])('names the file and why when it is %s', async (_n, text, why) => {
    const { dir } = await project();
    writeFileSync(join(dir, 'siteorigin', 'site.json'), text);
    const r = await new Controller(() => null).trustAndOpen(dir);
    expect(r).toEqual({
      ok: false,
      message: `${reasonFor('siteorigin/site.json', why)} Project folder: "${dir}".`,
      damaged: { dir, reason: reasonFor('siteorigin/site.json', why), reveal: join(dir, 'siteorigin', 'site.json'), versions: [] }
    });
  });

  it.each([
    ['its elements', { nodes: undefined }],
    ['the order of its elements', { rootIds: {} }]
  ])('names a damaged page that has lost %s', async (_n, damage) => {
    const { dir, state } = await project();
    const rel = `siteorigin/pages/${state.site.homePageId}.json`;
    writeFileSync(join(dir, rel), JSON.stringify({ ...state.pages[state.site.homePageId], ...damage }));
    const r = await new Controller(() => null).trustAndOpen(dir);
    expect(r.damaged?.reason).toBe(reasonFor(rel, 'its page content is missing or damaged'));
    expect(r.damaged?.reveal).toBe(join(dir, rel));
  });

  it('opens a project with a cloud drive’s copy of a page beside it, listing the copy and saying so (#3836)', async () => {
    const { dir, state } = await project();
    const original = `siteorigin/pages/${state.site.homePageId}.json`;
    const copy = `siteorigin/pages/${state.site.homePageId} (conflicted copy).json`;
    const page = state.pages[state.site.homePageId];
    const copied = JSON.stringify({ ...JSON.parse(readFileSync(join(dir, original), 'utf8')), title: 'Edited on the laptop' });
    writeFileSync(join(dir, copy), copied);
    const was = readFileSync(join(dir, original), 'utf8');
    const controller = new Controller(() => null);
    const r = await controller.trustAndOpen(dir);
    try {
      expect(r).toMatchObject({ ok: true });
      const snap = controller.snapshot()!;
      expect(snap.state.pages[page.id].title).toBe(page.title);
      expect(snap.cloudCopies).toEqual([{ path: copy, original, kind: 'page' }]);
      expect(snap.recoveryNotes).toEqual([expect.stringContaining('compare and choose in Project health')]);
      expect(readFileSync(join(dir, copy), 'utf8')).toBe(copied);
      expect(readFileSync(join(dir, original), 'utf8')).toBe(was);
      // A choice made without the opening it was asked in changes nothing.
      expect(await controller.resolveCloudCopy(copy, 'copy', {})).toMatchObject({ ok: false });
      expect(await controller.resolveCloudCopy(copy, 'copy', { opening: `${snap.workspaceKey}-another` })).toMatchObject({ ok: false });
      expect(readFileSync(join(dir, copy), 'utf8')).toBe(copied);
    } finally {
      await controller.close();
      // Opened, the project went on Recent projects, which outlives this test.
      await removeRecent(dir);
    }
  });

  it('shows the manifest for a file that is not there', async () => {
    const { dir } = await project();
    rmSync(join(dir, 'siteorigin', 'tokens.json'));
    const r = await new Controller(() => null).trustAndOpen(dir);
    expect(r.damaged).toEqual({
      dir,
      reason: reasonFor('siteorigin/tokens.json', 'the file is missing'),
      reveal: join(dir, 'siteorigin.project.json'),
      versions: []
    });
  });

  it.each([
    ['truncated', '{"schemaVersion": 1, "na'],
    ['empty', '']
  ])('says a %s manifest is damaged, before the trust prompt and after it', async (_n, text) => {
    const { dir } = await project();
    const file = join(dir, 'siteorigin.project.json');
    writeFileSync(file, text);
    const damaged = { dir, reason: reasonFor('siteorigin.project.json', NOT_JSON), reveal: file, versions: [] };
    expect((await new Controller(() => null).open(dir)).damaged).toEqual(damaged);
    expect((await new Controller(() => null).trustAndOpen(dir)).damaged).toEqual(damaged);
  });

  it('names the entry on Recent projects only while the project is listed', async () => {
    const { dir } = await project();
    writeFileSync(join(dir, 'siteorigin', 'site.json'), '{');
    const c = new Controller(() => null);
    expect((await c.trustAndOpen(dir)).damaged).not.toHaveProperty('recent');
    // Listed through a link to the folder: the entry is named as the list has it, so Remove finds it.
    const link = join(tmp('so-link-'), 'cafe-link');
    symlinkSync(dir, link);
    await addRecent(link, 'Cafe', 'p_abc');
    const again = await c.open(dir);
    expect(again.damaged?.recent).toBe(link);
    await removeRecent(again.damaged!.recent!);
    // Taken off the saved list, not only the one in memory.
    expect(JSON.parse(readFileSync(join(env.userData, 'settings.json'), 'utf8')).recents).toEqual([]);
    expect((await c.open(dir)).damaged).not.toHaveProperty('recent');
  });

  it('names the damaged file when a project another app holds cannot be read either', async () => {
    const { dir } = await project();
    writeFileSync(join(dir, 'siteorigin', 'site.json'), '{');
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    writeFileSync(
      join(dir, '.siteorigin', 'lock.json'),
      JSON.stringify({ pid: process.pid, host: hostname(), instance: 'another-window', started: new Date().toISOString() })
    );
    const r = await new Controller(() => null).trustAndOpen(dir);
    expect(r.damaged?.reason).toBe(reasonFor('siteorigin/site.json', NOT_JSON));
  });

  it('reveals the damaged file, and nothing a link put there since leads to', async () => {
    const { dir } = await project();
    const file = join(dir, 'siteorigin', 'site.json');
    writeFileSync(file, '{');
    const c = new Controller(() => null);
    const r = await c.trustAndOpen(dir);
    c.revealInFinder(join(dir, 'siteorigin', 'tokens.json'));
    await settle();
    expect(env.revealed).toEqual([]);
    c.revealInFinder(r.damaged!.reveal);
    await settle();
    expect(env.revealed).toEqual([file]);
    const outside = join(tmp('so-outside-'), 'secret.txt');
    writeFileSync(outside, 'x');
    rmSync(file);
    symlinkSync(outside, file);
    c.revealInFinder(r.damaged!.reveal);
    await settle();
    // The link is not followed out: the project's manifest is shown in its place, so the button still does something.
    expect(env.revealed).toEqual([file, join(dir, 'siteorigin.project.json')]);
    rmSync(join(dir, 'siteorigin.project.json'));
    c.revealInFinder(r.damaged!.reveal);
    await settle();
    expect(env.revealed.at(-1)).toBe(dir);
  });

  it('says a file a saved version lacks is missing, whatever the folder holds', async () => {
    const { dir } = await project();
    await expect(readProject(dir, { overlay: new Map([['siteorigin/site.json', null]]) })).rejects.toThrow(
      reasonFor('siteorigin/site.json', 'the file is missing')
    );
  });

  it('carries the file for a stored check of its own, a source whose settings cannot be used included', async () => {
    const { dir } = await project();
    mkdirSync(join(dir, 'siteorigin', 'sources', 'people'), { recursive: true });
    const file = join(dir, 'siteorigin', 'sources', 'people', 'source.json');
    writeFileSync(file, '{}');
    const r = await new Controller(() => null).trustAndOpen(dir);
    expect(r.damaged?.reason).toContain('siteorigin/sources/people/source.json cannot be used');
    expect(r.damaged?.reveal).toBe(file);
  });
});

describe('saying so in the window', () => {
  const damaged = {
    dir: '/sites/cafe',
    reason: 'Could not read siteorigin/site.json: the file is missing.',
    reveal: '/sites/cafe',
    versions: []
  };
  const shown = (now: string | undefined, askedIn: string | undefined) => {
    store.setState({ damagedProject: null, snapshot: now === undefined ? null : { workspaceKey: now } });
    const reply = damagedReply(askedIn);
    reply(damaged);
    return store.getState().damagedProject;
  };

  it('is shown over what it was asked over, or once that has closed to reopen itself', () => {
    expect(shown(undefined, undefined)).toEqual(damaged);
    expect(shown('a', 'a')).toEqual(damaged);
    expect(shown(undefined, 'a')).toEqual(damaged);
  });

  it('is dropped once a newer request has overtaken it, though nothing has opened yet', () => {
    store.setState({ damagedProject: null, snapshot: null });
    const first = damagedReply('a');
    const second = damagedReply(undefined);
    first(damaged);
    expect(store.getState().damagedProject).toBeNull();
    second(damaged);
    expect(store.getState().damagedProject).toEqual(damaged);
  });

  it('is dropped once another project has opened', () => {
    expect(shown('b', 'a')).toBeNull();
    expect(shown('b', undefined)).toBeNull();
  });
});
