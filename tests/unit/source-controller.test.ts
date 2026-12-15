/**
 * Saving an external source's settings through the editor (#678): only Connect external source saves them, testing
 * them first, so an ordinary edit is refused; a converter that may not run, or settings holding one of the user's
 * saved secrets, are refused before anything is asked of the source or written into the project.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/** A stand-in for Electron's utility process that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

/** A stand-in for the source sync worker: it keeps each request it is sent and answers with no records. */
class FakeSync extends EventEmitter {
  constructor(private seen: Array<{ mode: string; secrets?: Record<string, string> }>) {
    super();
  }
  postMessage(m: { id: number; mode?: string; secrets?: Record<string, string> }) {
    // A sync names no mode; a sample or an inspection does.
    this.seen.push({ mode: m.mode ?? 'sync', secrets: m.secrets });
    // A sync answers as the test scripted it, or with no records.
    const scripted = m.mode === undefined ? env.syncReply : undefined;
    queueMicrotask(() =>
      this.emit(
        'message',
        scripted ? { id: m.id, ...scripted } : { id: m.id, ok: true, records: [], images: [], ...(m.mode === 'sample' ? { raw: [] } : {}) }
      )
    );
  }
  kill() {
    return true;
  }
}

const env = vi.hoisted(() => ({
  userData: '',
  forks: 0,
  syncs: [] as Array<{ mode: string; secrets?: Record<string, string> }>,
  syncReply: undefined as Record<string, unknown> | undefined
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showSaveDialog: async () => ({ canceled: true }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: async () => ({ response: 0 })
  },
  utilityProcess: {
    fork: (path: string) => (env.forks++, path.includes('source-sync-worker') ? new FakeSync(env.syncs) : new FakeWorker())
  }
}));

const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { createSecretStore } = await import('../../src/main/sources/secrets');
const { createApprovalStore } = await import('../../src/main/sources/approvals');
const { sourceDraftState } = await import('../../src/main/sources/sync');
import type { EditOperation } from '@shared/ops';
import type { SourceSettingsDraft } from '@shared/api';
import { sourceFingerprint } from '@shared/sources';

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const SECRET = 'tok-11223344556677aa';

/** The controller's source syncs. */
const coordinator = (c: InstanceType<typeof Controller>) => (c as unknown as { sources: { syncCooldownMs: number } }).sources;

async function opened(ops: EditOperation[] = []) {
  env.userData = tmp('so-src-userdata-');
  env.syncs = [];
  env.syncReply = undefined;
  const state = applyOperations(createStarterState('blank', 'Sources', false), [
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      pages: { detail: false, archive: false }
    } as EditOperation,
    ...ops
  ]).state;
  const dir = tmp('so-src-project-');
  await (await ProjectSession.create(dir, state)).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  // Syncs one after another, as the editor's cooldown would hold back (#4558), which its own test keeps.
  coordinator(c).syncCooldownMs = 0;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await createSecretStore(() => join(env.userData, 'source-secrets.json'))
    .in(dir)
    .set(state.manifest.projectId, 'api', SECRET);
  return { c, dir, state };
}

const draft = (extra: Partial<SourceSettingsDraft> = {}): SourceSettingsDraft => ({
  sourceId: 'team',
  name: 'Team API',
  adapter: 'rest',
  collectionId: 'team',
  config: { url: 'https://api.example/team' },
  ...extra
});

describe('saving a source’s settings in the editor', () => {
  it('is only done by Connect external source, which tests them first', async () => {
    const { c, dir } = await opened();
    const r = await c.apply({ operations: [{ ...draft(), type: 'source.upsert' } as EditOperation] });
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'INVALID_ARGUMENT', message: 'A source’s settings are saved from Connect external source, which tests them first.' }
    });
    expect(existsSync(join(dir, 'siteorigin/sources'))).toBe(false);
  });

  it('refuses a converter that may not run, and settings holding a saved secret, before the source is asked or anything is written', async () => {
    const { c, dir } = await opened();
    const forks = env.forks;
    const unsafe = await c.saveSource(
      draft({ converter: 'export function convert(items) {\n  return require("child_process").execSync("id");\n}' }),
      c.openingKey!
    );
    expect(unsafe.ok).toBe(false);
    expect(!unsafe.ok && unsafe.message).toMatch(/^Its converter cannot be run:\nLine 2: It uses require/);
    const tested = await c.testSource(
      draft({ converter: 'import fs from "node:fs";\nexport function convert(i) { return i; }' }),
      c.openingKey!
    );
    expect(tested).toMatchObject({ ok: false, message: expect.stringContaining('Line 1: It imports a module') });
    const leaked = await c.saveSource(draft({ name: `Team ${SECRET}` }), c.openingKey!);
    expect(leaked).toMatchObject({ ok: false, message: expect.stringContaining('may not hold one of your secrets') });
    expect(JSON.stringify(leaked)).not.toContain(SECRET);
    const literal = await c.saveSource(
      draft({ config: { url: 'https://api.example/team', headers: { Authorization: 'Bearer abc123def456' } } }),
      c.openingKey!
    );
    expect(literal).toMatchObject({ ok: false, message: expect.stringContaining('must name a secret') });
    // From another opening of the project, nothing is tested or saved.
    expect(await c.saveSource(draft(), 'another opening')).toMatchObject({
      ok: false,
      message: 'The project was closed before the source was saved.'
    });
    expect(env.forks).toBe(forks);
    expect(existsSync(join(dir, 'siteorigin/sources'))).toBe(false);
  });

  it('says a Test refused before it asks anything could not be tested, not that it could not be saved (#4202)', async () => {
    const { c, dir, state } = await opened();
    const forks = env.forks;
    expect(await c.testSource(draft({ config: { url: 'not-a-url' } }), c.openingKey!)).toEqual({
      ok: false,
      message: 'The source could not be tested: its address cannot be read.'
    });
    const header = await c.testSource(
      draft({ config: { url: 'https://api.example/team', headers: { Authorization: 'Bearer abc123def456' } } }),
      c.openingKey!
    );
    expect(header).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^The source could not be tested: Authorization carries/)
    });
    // Refused by the operation's own shape, too.
    const shapeless = await c.testSource(draft({ removal: 'shred' as SourceSettingsDraft['removal'] }), c.openingKey!);
    expect(shapeless).toMatchObject({ ok: false, message: expect.stringMatching(/^The source could not be tested: /) });
    // Save tests first, so it says the same.
    expect(await c.saveSource(draft({ config: { url: 'not-a-url' } }), c.openingKey!)).toEqual({
      ok: false,
      message: 'The source could not be tested: its address cannot be read.'
    });
    // Asked to save without a Test (the assistant's way), the settings are what cannot be saved.
    const store = { values: async () => [] };
    expect(await sourceDraftState(state, draft({ config: { url: 'not-a-url' } }), store)).toEqual({
      message: 'The source “Team API” cannot be saved: its address cannot be read.'
    });
    expect(await sourceDraftState(state, draft({ removal: 'shred' as SourceSettingsDraft['removal'] }), store)).toMatchObject({
      message: expect.stringMatching(/^The source cannot be saved: /)
    });
    expect(env.forks).toBe(forks);
    expect(existsSync(join(dir, 'siteorigin/sources'))).toBe(false);
  });
});

describe('a copy of a project in another folder (#1543)', () => {
  const PUBLISHED = 'tok-published-audience';
  const STAGING = 'tok-staging-audience';
  const signedIn = {
    sourceId: 'team',
    name: 'Team API',
    adapter: 'rest',
    collectionId: 'team',
    config: { url: 'https://api.example/team', headers: { Authorization: 'Bearer ${secret:api}' } }
  } as const;

  it('keeps its own source secrets and approvals: a secret saved there never changes what the original syncs with', async () => {
    const { c, dir: original, state } = await opened([{ ...signedIn, type: 'source.upsert' } as EditOperation]);
    // An editable ZIP opened into another folder: the same project, its ID and source settings and all, somewhere else.
    const copy = tmp('so-src-copy-');
    await (await ProjectSession.create(copy, state)).close();
    const projectId = state.manifest.projectId;
    const approvals = createApprovalStore(() => join(env.userData, 'source-approvals.json'));
    await approvals.in(original).approve(projectId, state.sources!.team);
    expect((await c.setSourceSecret('api', PUBLISHED, c.openingKey!)).ok).toBe(true);
    expect(await c.sourceSecretNames(c.openingKey!)).toEqual(['api']);

    expect((await c.trustAndOpen(copy)).ok).toBe(true);
    // Nothing saved for the original shows as saved in the copy, and its settings were never approved there.
    expect(await c.sourceSecretNames(c.openingKey!)).toEqual([]);
    expect((await c.setSourceSecret('api', STAGING, c.openingKey!)).ok).toBe(true);
    expect((await c.setSourceSecret('copy-only', 'tok-copy-only', c.openingKey!)).ok).toBe(true);
    expect(await c.sourceSecretNames(c.openingKey!)).toEqual(['api', 'copy-only']);
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: false, code: 'unapproved' });
    expect(env.syncs).toEqual([]);
    // Saved here, the settings are approved here and nowhere else; the copy then syncs with its own secret.
    expect(
      await c.saveSource({ ...signedIn, config: structuredClone(signedIn.config) }, c.openingKey!, sourceFingerprint(state.sources!.team))
    ).toMatchObject({ ok: true });
    expect(env.syncs.splice(0)).toEqual([{ mode: 'sample', secrets: { api: STAGING } }]);
    const saved = c.session!.state.sources!.team;
    expect(await approvals.in(copy).approved(projectId, saved)).toBe(true);
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: true });
    expect(env.syncs.splice(0)).toEqual([{ mode: 'sync', secrets: { api: STAGING } }]);
    expect((await c.setSourceSecret('copy-only', null, c.openingKey!)).ok).toBe(true);
    expect(await c.sourceSecretNames(c.openingKey!)).toEqual(['api']);

    // Back in the original, its next sync signs in with its own secret.
    expect((await c.trustAndOpen(original)).ok).toBe(true);
    expect(await c.sourceSecretNames(c.openingKey!)).toEqual(['api']);
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: true });
    expect(env.syncs.splice(0)).toEqual([{ mode: 'sync', secrets: { api: PUBLISHED } }]);
    const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json'));
    expect(await secrets.in(original).resolve(projectId, ['api'])).toEqual({ api: PUBLISHED });
    // Settings approved only in the copy are not approved here.
    const elsewhere = { ...state.sources!.team, config: { ...state.sources!.team.config, url: 'https://staging.example/team' } };
    await approvals.in(copy).approve(projectId, elsewhere);
    expect(await approvals.in(original).approved(projectId, elsewhere)).toBe(false);
    // From an opening that has ended, nothing is listed or changed.
    expect(await c.sourceSecretNames('another opening')).toEqual([]);
    expect(await c.setSourceSecret('api', STAGING, 'another opening')).toMatchObject({ ok: false });
    expect(await secrets.in(original).resolve(projectId, ['api'])).toEqual({ api: PUBLISHED });
  });

  it('changes no secret from a project open only to look at', async () => {
    const { c, dir, state } = await opened();
    expect((await c.setSourceSecret('api', PUBLISHED, c.openingKey!)).ok).toBe(true);
    await c.close();
    // Another window holds the project, so this one opens it read-only.
    writeFileSync(
      join(dir, '.siteorigin/lock.json'),
      JSON.stringify({ pid: process.pid, host: hostname(), instance: 'another-window', started: new Date().toISOString() })
    );
    const viewer = new Controller(() => null);
    viewer.send = () => undefined;
    controllers.push(viewer);
    expect((await viewer.trustAndOpen(dir)).ok).toBe(true);
    expect(viewer.session?.readOnly).toBeTruthy();
    expect(await viewer.setSourceSecret('api', STAGING, viewer.openingKey!)).toMatchObject({ ok: false });
    expect(
      await createSecretStore(() => join(env.userData, 'source-secrets.json'))
        .in(dir)
        .resolve(state.manifest.projectId, ['api'])
    ).toEqual({ api: PUBLISHED });
  });
});

describe('how a source last synced (#1859)', () => {
  const plain = {
    sourceId: 'team',
    name: 'Team API',
    adapter: 'rest',
    collectionId: 'team',
    config: { url: 'https://api.example/team' }
  } as const;
  const twoRecords = {
    ok: true,
    records: [
      { externalId: '1', title: 'Ana' },
      { externalId: '2', title: 'Bo' }
    ],
    images: []
  };

  it('keeps the last success and a failure since, through reopening, until a sync succeeds again', async () => {
    const { c, dir } = await opened([{ ...plain, type: 'source.upsert' } as EditOperation]);
    expect(c.snapshot()!.sourceSyncStatus).toEqual({});

    env.syncReply = twoRecords;
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: true, created: 2 });
    const first = c.snapshot()!.sourceSyncStatus!.team;
    // What it changed is kept with it, as counts only (#3064).
    expect(first).toEqual({
      lastSuccessAt: expect.any(String),
      lastCounts: { created: 2, updated: 0, unchanged: 0, unpublished: 0, removed: 0, kept: 0, images: 0 }
    });

    // The source is down: nothing changes in the project, and the failure is kept beside the last success.
    env.syncReply = { ok: false, code: 'network', detail: 'HTTP 503' };
    const revision = c.session!.revision;
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: false, code: 'network' });
    expect(c.session!.revision).toBe(revision);
    expect(Object.keys(c.session!.state.collections.team.entries)).toHaveLength(2);
    const failed = c.snapshot()!.sourceSyncStatus!.team;
    expect(failed).toEqual({
      lastSuccessAt: first.lastSuccessAt,
      lastCounts: first.lastCounts,
      lastFailure: { at: expect.any(String), code: 'network' }
    });
    // Only the times, the counts and the failure's code are kept on disk, never its words or a record.
    expect(JSON.parse(readFileSync(join(dir, '.siteorigin', 'source-sync.json'), 'utf8'))).toEqual({ sources: { team: failed } });

    // Reopened, the project says the same.
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(Object.keys(c.session!.state.collections.team.entries)).toHaveLength(2);
    expect(c.snapshot()!.sourceSyncStatus).toEqual({ team: failed });

    // A sync that succeeds, though nothing changed, clears the failure.
    env.syncReply = twoRecords;
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: true, unchanged: 2 });
    const again = c.snapshot()!.sourceSyncStatus!.team;
    expect(again).toEqual({
      lastSuccessAt: expect.any(String),
      lastCounts: { created: 0, updated: 0, unchanged: 2, unpublished: 0, removed: 0, kept: 0, images: 0 }
    });
    expect(Date.parse(again.lastSuccessAt!)).toBeGreaterThanOrEqual(Date.parse(failed.lastFailure!.at));

    // The same settings saved again keep how they last synced, a failure too, until a sync succeeds (#4558); so do
    // other settings of a collection that holds the source's entries, as they are still that last success's.
    const saved = c.session!.state.sources!.team;
    env.syncReply = { ok: false, code: 'network' };
    await c.syncSource('team', c.openingKey!);
    env.syncReply = undefined;
    const down = c.snapshot()!.sourceSyncStatus!.team;
    expect(down).toEqual({ ...again, lastFailure: { at: expect.any(String), code: 'network' } });
    expect(await c.saveSource(structuredClone(plain), c.openingKey!, sourceFingerprint(saved))).toMatchObject({ ok: true });
    expect(c.snapshot()!.sourceSyncStatus).toEqual({ team: down });
    expect(
      await c.saveSource(
        { ...plain, config: { url: 'https://api.example/people' } },
        c.openingKey!,
        sourceFingerprint(c.session!.state.sources!.team)
      )
    ).toMatchObject({ ok: true });
    expect(c.snapshot()!.sourceSyncStatus).toEqual({ team: down });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.snapshot()!.sourceSyncStatus).toEqual({ team: down });
  });

  it('keeps a failed first sync, nothing from a sync the project refused before it began, and starts a reconnected source afresh', async () => {
    const signsIn = { ...plain, config: { ...plain.config, headers: { Authorization: 'Bearer ${secret:api}' } } };
    const { c, dir } = await opened([{ ...signsIn, type: 'source.upsert' } as EditOperation]);
    // Never approved here: refused before signing in, and that is the sync's outcome.
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: false, code: 'unapproved' });
    expect(c.snapshot()!.sourceSyncStatus).toEqual({ team: { lastFailure: { at: expect.any(String), code: 'unapproved' } } });
    // From an opening that has ended, nothing is synced or kept.
    expect(await c.syncSource('team', 'another opening')).toMatchObject({ ok: false });
    expect(c.snapshot()!.sourceSyncStatus).toEqual({ team: { lastFailure: { at: expect.any(String), code: 'unapproved' } } });

    // Detached and connected again under the same ID: the new connection has no syncs yet.
    expect(
      (
        await c.session!.apply(
          { operations: [{ type: 'source.remove', sourceId: 'team' } as EditOperation] },
          { label: 'Detach', source: 'user' }
        )
      ).ok
    ).toBe(true);
    expect(await c.saveSource(structuredClone(signsIn), c.openingKey!, sourceFingerprint(null))).toMatchObject({ ok: true });
    expect(c.snapshot()!.sourceSyncStatus).toEqual({});
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    expect(c.snapshot()!.sourceSyncStatus).toEqual({});
  });

  it('keeps a read’s validators on disk, never in the editor’s snapshot or a sync’s answer, and sends them back (#4558)', async () => {
    const { c, dir } = await opened([{ ...plain, type: 'source.upsert' } as EditOperation]);
    env.syncReply = { ...twoRecords, validators: { etag: '"v1"' } };
    const r = await c.syncSource('team', c.openingKey!);
    expect(r).toMatchObject({ ok: true, created: 2 });
    expect(r).not.toHaveProperty('cache');
    expect(c.snapshot()!.sourceSyncStatus!.team).not.toHaveProperty('cache');
    const file = () => JSON.parse(readFileSync(join(dir, '.siteorigin', 'source-sync.json'), 'utf8')).sources.team;
    expect(file().cache).toEqual({ etag: '"v1"', basis: expect.stringMatching(/^[0-9a-f]{64}$/), records: 2 });

    // Not modified: nothing changes in the project, and the sync is its new last success.
    env.syncReply = { ok: true, records: [], images: [], notModified: true };
    const revision = c.session!.revision;
    const again = await c.syncSource('team', c.openingKey!);
    expect(again).toMatchObject({ ok: true, notModified: true, unchanged: 2, created: 0 });
    expect(c.session!.revision).toBe(revision);
    expect(file().cache.etag).toBe('"v1"');

    // A failure keeps the validators beside the last success; reopened, they are read back.
    env.syncReply = { ok: false, code: 'network' };
    await c.syncSource('team', c.openingKey!);
    expect(file()).toMatchObject({ cache: { etag: '"v1"' }, lastFailure: { code: 'network' } });
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    coordinator(c).syncCooldownMs = 0;
    env.syncReply = { ok: true, records: [], images: [], notModified: true };
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: true, notModified: true, unchanged: 2 });
    expect(c.snapshot()!.sourceSyncStatus!.team.lastFailure).toBeUndefined();

    // Other settings never ask with what the old ones were answered: the status stays, its validators go.
    env.syncReply = undefined;
    expect(
      await c.saveSource(
        { ...plain, config: { url: 'https://api.example/people' } },
        c.openingKey!,
        sourceFingerprint(c.session!.state.sources!.team)
      )
    ).toMatchObject({ ok: true });
    expect(file()).toMatchObject({ lastSuccessAt: expect.any(String) });
    expect(file().cache).toBeUndefined();
  });

  it('holds a sync that finds no records and would take every entry offline, until the author allows it (#6231)', async () => {
    const { c, dir } = await opened([{ ...plain, type: 'source.upsert' } as EditOperation]);
    // A first sync that finds nothing has nothing to withdraw: it is the source's first sync all the same.
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: true, created: 0, unpublished: 0 });
    env.syncReply = twoRecords;
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: true, created: 2 });
    const entries = () => Object.values(c.session!.state.collections.team.entries).map((e) => [e.title, e.draft]);
    const success = c.snapshot()!.sourceSyncStatus!.team;
    const revision = c.session!.revision;
    coordinator(c).syncCooldownMs = 30_000;

    // The source answers, with nothing in it: nothing changes, and what would have is said.
    env.syncReply = undefined;
    const held = await c.syncSource('team', c.openingKey!);
    expect(held).toMatchObject({
      ok: false,
      code: 'no-records',
      message:
        '“Team API” was not synced: it sent no records, which would make both published entries of Team drafts. The collection was left as it is.',
      withdrawal: { removal: 'unpublish', entries: 2, published: 2, titles: ['Ana', 'Bo'] }
    });
    expect(c.session!.revision).toBe(revision);
    expect(entries()).toEqual([
      ['Ana', false],
      ['Bo', false]
    ]);
    // The entries in use are still the last good sync's, and the project says so, reopened too.
    const status = { ...success, lastFailure: { at: expect.any(String), code: 'no-records' } };
    expect(c.snapshot()!.sourceSyncStatus!.team).toEqual(status);
    expect(JSON.parse(readFileSync(join(dir, '.siteorigin', 'source-sync.json'), 'utf8')).sources.team).toEqual(status);

    // Only what it was held on goes past the cooldown, and only once.
    const token = (!held.ok && held.withdrawal?.token) || '';
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    env.syncs = [];
    expect(await c.syncSource('team', c.openingKey!, undefined, 'another')).toMatchObject({ ok: false, code: 'cooldown' });
    expect(env.syncs).toEqual([]);
    expect(await c.syncSource('team', c.openingKey!, undefined, token)).toMatchObject({ ok: true, unpublished: 2 });
    expect(entries()).toEqual([
      ['Ana', true],
      ['Bo', true]
    ]);
    expect(c.snapshot()!.sourceSyncStatus!.team.lastFailure).toBeUndefined();
    expect(await c.syncSource('team', c.openingKey!, undefined, token)).toMatchObject({ ok: false, code: 'cooldown' });

    // Already drafts: a source still empty withdraws nothing more, so it is not asked about again.
    coordinator(c).syncCooldownMs = 0;
    const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    try {
      expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: true, unpublished: 0, kept: 2 });
      // Its records back, the entries are published again as they were.
      env.syncReply = twoRecords;
      expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: true, updated: 2 });
    } finally {
      later.mockRestore();
    }
    expect(entries()).toEqual([
      ['Ana', false],
      ['Bo', false]
    ]);
  });

  it('holds back a sync from the editor asked again within its cooldown, without asking the source or keeping a failure (#4558)', async () => {
    const { c } = await opened([{ ...plain, type: 'source.upsert' } as EditOperation]);
    coordinator(c).syncCooldownMs = 30_000;
    env.syncReply = twoRecords;
    const before = Date.now();
    // A second click while the first is under way is refused, never queued behind it.
    const [first, twice] = await Promise.all([c.syncSource('team', c.openingKey!), c.syncSource('team', c.openingKey!)]);
    expect(first).toMatchObject({ ok: true, created: 2 });
    expect(twice).toEqual({ ok: false, code: 'cooldown', message: '“Team API” is syncing now.' });
    expect(first.cooldownUntil).toBeGreaterThanOrEqual(before + 30_000);
    expect(env.syncs.splice(0)).toHaveLength(1);
    const status = c.snapshot()!.sourceSyncStatus!.team;

    const again = await c.syncSource('team', c.openingKey!);
    expect(again).toMatchObject({ ok: false, code: 'cooldown', cooldownUntil: first.cooldownUntil });
    expect(!again.ok && again.message).toMatch(/^Wait (2\d|30) seconds before syncing “Team API” again\.$/);
    expect(env.syncs).toEqual([]);
    expect(c.snapshot()!.sourceSyncStatus!.team).toEqual(status);

    // Once it has passed, the source is asked again; a failure that asked it holds the next sync back too.
    const later = Date.now() + 31_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      env.syncReply = { ok: false, code: 'network' };
      const failed = await c.syncSource('team', c.openingKey!);
      expect(failed).toMatchObject({ ok: false, code: 'network', cooldownUntil: later + 30_000 });
      expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: false, code: 'cooldown' });
      expect(env.syncs.splice(0)).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('holds no sync from the editor back after one that never asked the source (#4558)', async () => {
    const signsIn = { ...plain, config: { ...plain.config, headers: { Authorization: 'Bearer ${secret:api}' } } };
    const { c } = await opened([{ ...signsIn, type: 'source.upsert' } as EditOperation]);
    coordinator(c).syncCooldownMs = 30_000;
    // Refused before it signs in: the source was never asked, so nothing holds the next one back.
    expect(await c.syncSource('team', c.openingKey!)).toMatchObject({ ok: false, code: 'unapproved' });
    const second = await c.syncSource('team', c.openingKey!);
    expect(second).toMatchObject({ ok: false, code: 'unapproved' });
    expect(second.cooldownUntil).toBeUndefined();
  });
});
