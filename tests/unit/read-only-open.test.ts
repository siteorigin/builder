/**
 * A read-only open (spec 16.6, 18.1) leaves the project folder byte-identical through the session and chat read
 * paths. The one deliberate exception is the user's Unlock, which takes the lock and leaves read-only mode.
 */
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { SCHEMA_VERSION } from '@shared/types';
import { Orchestrator } from '@agent/orchestrator';
import { ProjectLockedError, ProjectSession } from '../../src/main/project/session';
import { foreignDocument, ProjectFormatError } from '../../src/main/project/documents';
import { inProcessGit, useTestGit } from './fixtures/git-in-process';

// Versions in Git (#1153) are read as the app reads them; a test turns saving to Git on when it needs a populated one.
const git = inProcessGit();
let stopGit: () => void = () => undefined;
beforeAll(() => {
  stopGit = useTestGit(git);
  git.enabled = false;
});
afterAll(() => stopGit());

type Tree = Record<string, { kind: string; size: number; mtimeMs: number; hash?: string; link?: string }>;

/** Everything in the folder: paths, kinds, sizes, modification times and content hashes. */
function snapshotTree(root: string): Tree {
  const out: Tree = { '.': { kind: 'dir', size: 0, mtimeMs: lstatSync(root).mtimeMs } };
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const st = lstatSync(p);
      const rel = relative(root, p);
      if (st.isSymbolicLink()) out[rel] = { kind: 'link', size: st.size, mtimeMs: st.mtimeMs, link: readlinkSync(p) };
      else if (st.isDirectory()) {
        out[rel] = { kind: 'dir', size: 0, mtimeMs: st.mtimeMs };
        walk(p);
      } else
        out[rel] = { kind: 'file', size: st.size, mtimeMs: st.mtimeMs, hash: createHash('sha256').update(readFileSync(p)).digest('hex') };
    }
  };
  walk(root);
  return out;
}

const dirs: string[] = [];
const sessions: ProjectSession[] = [];

afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const CHAT = '.siteorigin/sessions/chat';

async function makeProject(chat: boolean): Promise<string> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-readonly-')));
  dirs.push(dir);
  const created = await ProjectSession.create(dir, createStarterState('blank', 'Read Only Site', false));
  await created.close();
  if (chat) {
    mkdirSync(join(dir, CHAT), { recursive: true });
    writeFileSync(
      join(dir, CHAT, 'c_saved.json'),
      JSON.stringify({
        id: 'c_saved',
        title: 'Saved',
        createdAt: '2026-01-01T00:00:00.000Z',
        messages: [{ id: 'm_1', role: 'user', text: 'Hello', time: '2026-01-01T00:00:00.000Z' }]
      })
    );
  }
  return dir;
}

function lockByAnother(dir: string) {
  writeFileSync(
    join(dir, '.siteorigin/lock.json'),
    JSON.stringify({ pid: process.pid, host: hostname(), instance: 'another-window', started: new Date().toISOString() })
  );
}

/** Records a theme copy this app does not have, so the project opens for inspection only, with nothing to unlock. */
function makeThemeUnavailable(dir: string) {
  const path = join(dir, 'siteorigin/theme-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  writeFileSync(path, JSON.stringify({ ...lock, theme: { ...lock.theme, digest: `sha256:${'0'.repeat(64)}` } }, null, 2));
}

function orchestratorFor(session: ProjectSession) {
  return new Orchestrator({
    session: () => session,
    adapter: async () => ({ error: 'No provider in this test.' }),
    emit: () => undefined,
    compileAll: async () => [],
    inspectLayout: async () => {
      throw new Error('No preview in this test.');
    },
    onBusyChange: () => undefined,
    codeEnabled: async () => false
  } as never);
}

/** Open the way the controller does: the normal open is refused, then the project opens for inspection. */
async function openReadOnly(dir: string): Promise<ProjectSession> {
  const err = await ProjectSession.open(dir, 'me').catch((e) => e);
  expect(err).toBeInstanceOf(Error);
  const session = await ProjectSession.openReadOnly(dir, { reason: err.message, canUnlock: err instanceof ProjectLockedError });
  sessions.push(session);
  return session;
}

/** Open for inspection as the controller does a project it cannot generate, with no writable open tried first. */
async function inspect(dir: string): Promise<ProjectSession> {
  const session = await ProjectSession.openReadOnly(dir, { reason: 'Its theme is not available.', canUnlock: false });
  sessions.push(session);
  return session;
}

async function exercise(session: ProjectSession, chat: boolean) {
  const orchestrator = orchestratorFor(session);
  const loaded = await orchestrator.loadConversations();
  expect(loaded.list.map((c) => c.id)).toEqual(chat ? ['c_saved'] : []);
  for (const c of loaded.list) await orchestrator.openConversation(c.id);
  // Naming or deleting one conversation is refused, the open one or a saved one, and writes nothing (#235).
  for (const id of [loaded.active.id, ...loaded.list.map((c) => c.id)]) {
    await expect(orchestrator.renameConversation(id, 'Renamed')).rejects.toThrow(session.readOnly!.reason);
    await expect(orchestrator.deleteConversation(id)).rejects.toThrow(session.readOnly!.reason);
  }
  await orchestrator.newConversation();
  await orchestrator.clearHistory();
  // An edit is refused outright. A question is taken only while another app holds the project (#203): it writes
  // nothing, so the project stays byte-identical either way. One that cannot be unlocked takes none.
  expect(await orchestrator.send('Change the title', { pageId: session.state.site.pageOrder[0] } as never)).toMatchObject({ ok: false });
  const asked = await orchestrator.send('What is the title?', { pageId: session.state.site.pageOrder[0], mode: 'ask' } as never);
  expect(asked.ok).toBe(!!session.readOnly?.canUnlock);
  for (let i = 0; i < 200 && orchestrator.busy; i++) await new Promise((r) => setTimeout(r, 10));
  expect(orchestrator.busy).toBe(false);
  expect(await session.reloadFromDisk()).toEqual({ ok: true });
  expect((await session.apply({ operations: [{ type: 'site.update', name: 'Nope' }] }, { label: 'x' })).ok).toBe(false);
  expect((await session.undo()).ok).toBe(false);
  expect((await session.redo()).ok).toBe(false);
  expect(await session.beginRun('run_x')).toBeTruthy();
  await expect(session.restoreGeneratedFile('src/routes/+page.svelte')).rejects.toThrow();
  await session.close();
}

describe('read-only opens leave the project byte-identical', () => {
  for (const chat of [false, true]) {
    const label = chat ? 'with a saved chat' : 'with no chat yet';

    it(`locked by another app, ${label}`, async () => {
      const dir = await makeProject(chat);
      lockByAnother(dir);
      const before = snapshotTree(dir);
      const session = await openReadOnly(dir);
      expect(session.readOnly?.canUnlock).toBe(true);
      await exercise(session, chat);
      expect(snapshotTree(dir)).toEqual(before);
      expect(existsSync(join(dir, CHAT))).toBe(chat);
    });

    it(`theme not available, ${label}`, async () => {
      const dir = await makeProject(chat);
      makeThemeUnavailable(dir);
      const before = snapshotTree(dir);
      const session = await inspect(dir);
      expect(session.readOnly?.canUnlock).toBe(false);
      await exercise(session, chat);
      expect(snapshotTree(dir)).toEqual(before);
      expect(existsSync(join(dir, CHAT))).toBe(chat);
    });
  }
});

describe('read-only opens leave saved versions in Git as they are (#1153)', () => {
  it('of a project with no .siteorigin folder at all, Git snapshots on', async () => {
    const dir = await makeProject(false);
    rmSync(join(dir, '.siteorigin'), { recursive: true });
    makeThemeUnavailable(dir);
    git.enabled = true;
    try {
      const calls = git.calls.length;
      const before = snapshotTree(dir);
      const session = await inspect(dir);
      // What the versions take is measured once the editor has the project (#4398): nothing, and nothing is made.
      expect(session.versionsInfo()).toEqual({ list: [], bytes: 0, sizesPending: true });
      expect(await session.measureVersionSizes()).toBe(true);
      expect(session.versionsInfo()).toEqual({ list: [], bytes: 0 });
      expect((await session.saveVersion('Nope')).ok).toBe(false);
      await exercise(session, false);
      expect(snapshotTree(dir)).toEqual(before);
      expect(existsSync(join(dir, '.siteorigin'))).toBe(false);
      expect(git.calls.length).toBe(calls);
    } finally {
      git.enabled = false;
    }
  });

  it('of a project whose versions are in Git, with a restore that stopped part way, through list, review and close', async () => {
    const dir = await makeProject(false);
    git.enabled = true;
    try {
      const s = await ProjectSession.open(dir, 'me');
      const first = await s.saveVersion('First');
      expect(first.ok).toBe(true);
      expect((await s.apply({ operations: [{ type: 'site.update', description: 'Later' }] }, { label: 'Later' })).ok).toBe(true);
      const restored = await s.restoreVersion(first.id!, s.revision);
      expect(restored.ok).toBe(true);
      await s.close();
    } finally {
      git.enabled = false;
    }
    expect(existsSync(join(dir, '.siteorigin/versions.git'))).toBe(true);
    writeFileSync(
      join(dir, '.siteorigin/versions/restoring.json'),
      JSON.stringify({ version: 'First', backup: 'Before restoring “First”', time: new Date().toISOString() })
    );
    // And the version of a restore still being recorded (#1155): a writable open would finish it; this one never reads it.
    const rows = JSON.parse(readFileSync(join(dir, '.siteorigin/versions/versions.json'), 'utf8')).versions;
    const row = { ...rows.at(-1), id: 'vpending0000' };
    writeFileSync(
      join(dir, '.siteorigin/versions/recording.json'),
      JSON.stringify({ op: row.id, version: 'First', backup: 'Before restoring “First”', expected: rows.at(-2).git.commit, row })
    );
    lockByAnother(dir);
    const before = snapshotTree(dir);
    const calls = git.calls.length;
    // With Git snapshots on, as when the record was made: a read-only open still never reads it.
    git.enabled = true;
    const session = await openReadOnly(dir).finally(() => {
      git.enabled = false;
    });
    const listed = session.versionsInfo().list;
    expect(listed.map((v) => [v.name, v.bytes])).toEqual([
      ['Restored “First”', null],
      ['Before restoring “First”', null],
      ['First', null]
    ]);
    // Listing reads the list alone; reviewing reads each version from Git, and finds what each would change.
    expect(git.calls.length).toBe(calls);
    const reviews = [];
    for (const v of listed) {
      const r = await session.reviewVersion(v.id);
      expect(r.ok).toBe(true);
      expect(r.review!.problem).toBeUndefined();
      reviews.push(r.review!);
    }
    expect(reviews.map((r) => r.site)).toEqual([false, true, false]);
    expect(git.calls.slice(calls)).toContain('readBlob');
    expect((await session.restoreVersion(listed[1].id, session.revision)).ok).toBe(false);
    expect((await session.deleteVersion(listed[1].id)).ok).toBe(false);
    await exercise(session, false);
    expect(snapshotTree(dir)).toEqual(before);
    // Nothing that writes was ever asked of Git: not even making the repository.
    expect(git.calls.slice(calls).filter((op) => ['init', 'writeBlob', 'writeFiles', 'writeCommit', 'advanceRef'].includes(op))).toEqual(
      []
    );
  });
});

describe('another format is found even behind a broken document', () => {
  it('refuses a normal open before writing anything, and the read-only open fails too', async () => {
    const dir = await makeProject(false);
    rmSync(join(dir, '.siteorigin'), { recursive: true, force: true });
    const pages = join(dir, 'siteorigin/pages');
    const [first] = readdirSync(pages).sort();
    const page = JSON.parse(readFileSync(join(pages, first), 'utf8'));
    writeFileSync(join(pages, first), JSON.stringify({ ...page, schemaVersion: SCHEMA_VERSION + 1 }, null, 2));
    // Read before the newer page: its parse error must not hide the newer format.
    writeFileSync(join(pages, 'aaa-broken.json'), '{ not json');
    const before = snapshotTree(dir);
    const err = await ProjectSession.open(dir, 'me').catch((e) => e);
    expect(err).toBeInstanceOf(ProjectFormatError);
    expect(err.message).toMatch(new RegExp(`is in format ${SCHEMA_VERSION + 1}, from a newer version`));
    expect(err).not.toBeInstanceOf(ProjectLockedError);
    await expect(ProjectSession.openReadOnly(dir, { reason: err.message, canUnlock: false })).rejects.toThrow(/aaa-broken/);
    expect(snapshotTree(dir)).toEqual(before);
    expect(existsSync(join(dir, '.siteorigin'))).toBe(false);
  });
});

describe('a document of another format anywhere is found', () => {
  it('in a manifest whose format is a fraction above this one, before anything is written', async () => {
    const dir = await makeProject(false);
    rmSync(join(dir, '.siteorigin'), { recursive: true, force: true });
    const path = join(dir, 'siteorigin.project.json');
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, 'utf8')), schemaVersion: SCHEMA_VERSION + 0.5 }, null, 2));
    expect(await foreignDocument(dir)).toEqual({ path: 'siteorigin.project.json', version: SCHEMA_VERSION + 0.5 });
    const before = snapshotTree(dir);
    const err = await ProjectSession.open(dir, 'me').catch((e) => e);
    expect(err).toBeInstanceOf(ProjectFormatError);
    expect(err.message).toMatch(/siteorigin\.project\.json is in format/);
    expect(snapshotTree(dir)).toEqual(before);
    expect(existsSync(join(dir, '.siteorigin'))).toBe(false);
  });

  it('in a component', async () => {
    const dir = await makeProject(false);
    const doc = join(dir, 'siteorigin/components/c_newer/component.json');
    mkdirSync(join(doc, '..'), { recursive: true });
    writeFileSync(doc, JSON.stringify({ id: 'c_newer', schemaVersion: SCHEMA_VERSION + 1 }));
    writeFileSync(join(dir, 'siteorigin/pages/aaa-broken.json'), '{ not json');
    expect(await foreignDocument(dir)).toEqual({ path: 'siteorigin/components/c_newer/component.json', version: SCHEMA_VERSION + 1 });
    const before = snapshotTree(dir);
    const err = await ProjectSession.open(dir, 'me').catch((e) => e);
    expect(err.message).toMatch(/c_newer\/component\.json is in format/);
    expect(snapshotTree(dir)).toEqual(before);
  });

  it('in a page whose id would hide it from the loaded project', async () => {
    const dir = await makeProject(false);
    const [first] = readdirSync(join(dir, 'siteorigin/pages')).sort();
    const page = JSON.parse(readFileSync(join(dir, 'siteorigin/pages', first), 'utf8'));
    writeFileSync(
      join(dir, 'siteorigin/pages/__proto__.json'),
      JSON.stringify({ ...page, id: '__proto__', schemaVersion: SCHEMA_VERSION + 1 })
    );
    const before = snapshotTree(dir);
    const err = await ProjectSession.open(dir, 'me').catch((e) => e);
    expect(err).toBeInstanceOf(ProjectFormatError);
    expect(err.message).toMatch(/__proto__\.json is in format/);
    expect(snapshotTree(dir)).toEqual(before);
  });
});

describe('the deliberate exception: Unlock', () => {
  it('takes the lock and leaves read-only mode', async () => {
    const dir = await makeProject(false);
    lockByAnother(dir);
    const readOnly = await openReadOnly(dir);
    await readOnly.close();
    const unlocked = await ProjectSession.open(dir, 'me', { force: true });
    sessions.push(unlocked);
    expect(unlocked.readOnly).toBeNull();
    expect(JSON.parse(readFileSync(join(dir, '.siteorigin/lock.json'), 'utf8')).instance).toBe('me');
    expect((await unlocked.apply({ operations: [{ type: 'site.update', name: 'Unlocked' }] }, { label: 'x' })).ok).toBe(true);
  });
});
