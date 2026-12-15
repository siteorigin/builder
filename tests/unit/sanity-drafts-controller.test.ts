/**
 * Editing a Sanity source's drafts through the editor (#4651): only a source saved here to edit them may, only the
 * documents its collection or its last list named, and only signed in with its editing secret, which no read or sync
 * is ever sent. A change refused because the document moved shows it as it is now; nothing holding a secret comes back.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

interface Sent {
  id: number;
  mode?: string;
  secrets?: Record<string, string>;
  action?: { kind: string };
}

/** A stand-in for the source sync worker: it keeps each request and answers a draft action as the test scripts it. */
class FakeSync extends EventEmitter {
  postMessage(m: Sent) {
    env.sent.push(m);
    const scripted = m.mode === 'draft' ? (env.draft(m) ?? { ok: false, code: 'failed' }) : null;
    // Held: no answer comes, as from a slow Sanity. Crashed: the worker ends with none.
    if (scripted?.hold) return;
    if (scripted?.crash) return void queueMicrotask(() => this.emit('exit', 1));
    const reply = scripted
      ? { id: m.id, ...scripted }
      : { id: m.id, ok: true, records: env.records, images: [], ...(m.mode === 'sample' ? { raw: [] } : {}) };
    queueMicrotask(() => this.emit('message', reply));
  }
  kill() {
    return true;
  }
}

const env = vi.hoisted(() => ({
  userData: '',
  sent: [] as Sent[],
  draft: (() => undefined) as (m: Sent) => (Record<string, unknown> & { hold?: boolean; crash?: boolean }) | undefined,
  /** What a sync reads. */
  records: [] as Array<{ externalId: string; title: string }>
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
  utilityProcess: { fork: () => new FakeSync() }
}));

const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { createSecretStore } = await import('../../src/main/sources/secrets');
import type { EditOperation } from '@shared/ops';
import { sourceFingerprint } from '@shared/sources';
import type { DraftRichText } from '@shared/sanity-drafts';
import type { SourceSettingsDraft } from '@shared/api';
import { createBridge } from '../../src/preload/bridge';
import { mainSource } from './helpers/main-source';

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

const READER = 'sk-reader-0a1b2c3d4e5f6a7b';
const EDITOR = 'sk-editor-9f8e7d6c5b4a3f2e';

const settings = (extra: Partial<SourceSettingsDraft['config']> = {}): SourceSettingsDraft => ({
  sourceId: 'posts',
  name: 'Sanity posts',
  adapter: 'sanity',
  collectionId: 'posts',
  config: {
    projectId: 'abc123',
    dataset: 'production',
    groq: '*[_type == "post"]',
    editing: 'drafts',
    credentials: { token: { $secret: 'reader' }, writeToken: { $secret: 'editor' } },
    ...extra
  }
});

const doc = (rev = 'd1') => ({
  id: 'post-1',
  revisions: { published: 'p1', draft: rev },
  published: { title: 'Live' },
  draft: { title: 'Draft' },
  locked: []
});

async function opened(fields?: Record<string, unknown>) {
  env.userData = tmp('so-sanity-userdata-');
  env.sent = [];
  env.draft = () => undefined;
  env.records = [];
  const state = applyOperations(createStarterState('blank', 'Sanity', false), [
    {
      type: 'collection.create',
      collectionId: 'posts',
      name: 'Posts',
      kind: 'structured',
      pages: { detail: false, archive: false },
      ...(fields ? { fields } : {})
    } as EditOperation
  ]).state;
  const dir = tmp('so-sanity-project-');
  await (await ProjectSession.create(dir, state)).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  const secrets = createSecretStore(() => join(env.userData, 'source-secrets.json')).in(dir);
  await secrets.set(state.manifest.projectId, 'reader', READER);
  await secrets.set(state.manifest.projectId, 'editor', EDITOR);
  return { c, dir, secrets, projectId: state.manifest.projectId };
}

/** The settings saved now, as Source settings opens on them: what a save over them is made against. */
const base = (c: InstanceType<typeof Controller>) => sourceFingerprint(c.session!.state.sources!.posts);

async function savedToEdit(extra: Partial<SourceSettingsDraft['config']> = {}, fields?: Record<string, unknown>) {
  const o = await opened(fields);
  const r = await o.c.saveSource(settings(extra), o.c.openingKey!);
  expect(r).toMatchObject({ ok: true });
  env.sent = [];
  return o;
}

/** The controller's source syncs, whose cooldown (#4558) a test may clear. */
const coordinator = (c: InstanceType<typeof Controller>) => (c as unknown as { sources: { syncCooldowns: Map<string, number> } }).sources;

describe('editing a Sanity source’s drafts', () => {
  it('signs in with the editing secret alone, which no Test or sync is ever sent', async () => {
    const o = await opened();
    await o.c.saveSource(settings(), o.c.openingKey!);
    const reads = env.sent.filter((m) => m.mode !== 'draft');
    expect(reads.length).toBeGreaterThan(0);
    for (const m of reads) expect(Object.values(m.secrets ?? {})).not.toContain(EDITOR);
    env.sent = [];
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'Draft', published: true, draft: true }], total: 1 }
    });
    const r = await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    expect(r).toMatchObject({ ok: true, kind: 'list', rows: [{ id: 'post-1' }], fields: [{ key: 'title' }, { key: 'slug' }] });
    expect(env.sent).toEqual([expect.objectContaining({ mode: 'draft', secrets: { editor: EDITOR }, action: { kind: 'list' } })]);
  });

  it('acts only on a document the collection or the last list named', async () => {
    const o = await savedToEdit();
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-9' }, o.c.openingKey!)).toMatchObject({
      ok: false,
      code: 'unknown-document'
    });
    expect(env.sent).toEqual([]);
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-9', title: 'Nine', published: false, draft: true }], total: 1 }
    });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    env.draft = () => ({ ok: true, draft: { kind: 'read', document: { ...doc(), id: 'post-9' } } });
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-9' }, o.c.openingKey!)).toMatchObject({ ok: true, kind: 'read' });
    // Saved to point elsewhere since: what the list named before names nothing it may act on.
    expect(await o.c.saveSource(settings({ dataset: 'staging' }), o.c.openingKey!, base(o.c))).toMatchObject({ ok: true });
    env.sent = [];
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-9' }, o.c.openingKey!)).toMatchObject({
      ok: false,
      code: 'unknown-document'
    });
    expect(env.sent).toEqual([]);
  });

  it('acts on an entry’s document only once the source’s query gives it now', async () => {
    const o = await savedToEdit();
    env.records = [{ externalId: 'post-1', title: 'One' }];
    expect(await o.c.syncSource('posts', o.c.openingKey!)).toMatchObject({ ok: true });
    let ids = ['post-1'];
    env.draft = (m) =>
      m.action?.kind === 'list'
        ? {
            ok: true,
            draft: { kind: 'list', rows: ids.map((id) => ({ id, title: id, published: true, draft: false })), total: ids.length }
          }
        : { ok: true, draft: { kind: 'read', document: doc() } };
    env.sent = [];
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-1' }, o.c.openingKey!)).toMatchObject({ ok: true, kind: 'read' });
    expect(env.sent.map((m) => m.action?.kind)).toEqual(['list', 'read']);
    // Saved to point at another dataset, whose query does not give it: the entry an earlier sync made names a document
    // there, not one here.
    expect(await o.c.saveSource(settings({ dataset: 'staging' }), o.c.openingKey!, base(o.c))).toMatchObject({ ok: true });
    ids = ['post-2'];
    env.sent = [];
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-1' }, o.c.openingKey!)).toMatchObject({
      ok: false,
      code: 'unknown-document'
    });
    expect(env.sent.map((m) => m.action?.kind)).toEqual(['list']);
  });

  it('asks the query about the entry’s own document only, and says when it could not', async () => {
    const o = await savedToEdit();
    env.records = [
      { externalId: 'post-1', title: 'One' },
      { externalId: 'post-3', title: 'Three' }
    ];
    expect(await o.c.syncSource('posts', o.c.openingKey!)).toMatchObject({ ok: true });
    const list = (ids: string[]) => ({
      ok: true,
      draft: { kind: 'list', rows: ids.map((id) => ({ id, title: id, published: true, draft: false })), total: ids.length }
    });
    // The list's answer about another document authorizes nothing.
    env.draft = (m) => (m.action?.kind === 'list' ? list(['post-1', 'post-2']) : { ok: true, draft: { kind: 'read', document: doc() } });
    await o.c.sanityDraft('posts', { kind: 'read', id: 'post-1' }, o.c.openingKey!);
    env.sent = [];
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-2' }, o.c.openingKey!)).toMatchObject({ code: 'unknown-document' });
    expect(env.sent).toEqual([]);
    // A list that failed (refused, or more documents than are checked here) is its own failure, never an absence.
    env.draft = () => ({ ok: false, code: 'auth' });
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-3' }, o.c.openingKey!)).toMatchObject({ ok: false, code: 'auth' });
    // A query Sanity did not find is no document gone.
    env.draft = () => ({ ok: false, code: 'missing' });
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-3' }, o.c.openingKey!)).toMatchObject({ ok: false, code: 'failed' });
    env.draft = () => ({ ok: false, code: 'too-large' });
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-3' }, o.c.openingKey!)).toMatchObject({ ok: false, code: 'too-large' });
    // A worker that ended with no answer to the list read nothing: never said as a change whose document was read again.
    env.draft = () => ({ crash: true });
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-3' }, o.c.openingKey!)).toMatchObject({ ok: false, code: 'failed' });
  });

  it('says a Publish Sanity confirmed was made when the secrets to check what came back cannot be read', async () => {
    const o = await savedToEdit();
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'Draft', published: true, draft: true }], total: 1 }
    });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    env.draft = (m) => {
      // Damaged as Sanity answers: nothing that came back can be checked, the collection's sync included.
      if (m.action?.kind === 'publish') writeFileSync(join(env.userData, 'source-secrets.json'), '{ damaged');
      return { ok: true, draft: { kind: 'committed', document: doc('d2') } };
    };
    const r = await o.c.sanityDraft('posts', { kind: 'publish', id: 'post-1', base: { published: 'p1', draft: 'd1' } }, o.c.openingKey!);
    expect(r).toEqual({
      ok: true,
      kind: 'committed',
      action: 'publish',
      document: null,
      synced: { ok: false, message: 'The collection could not be synced. Sync it from its menu.' }
    });
  });

  it('refuses to save an editing secret linked to an endpoint variable, which the site’s code reads', async () => {
    const o = await opened();
    await o.secrets.set(o.projectId, 'editor', { env: 'SANITY_EDITOR' });
    const r = await o.c.saveSource(settings(), o.c.openingKey!);
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining('endpoint variable SANITY_EDITOR') });
    expect(await o.secrets.writeNames(o.projectId)).toEqual([]);
  });

  it('says a change was made when what came back cannot be shown, without it', async () => {
    const o = await savedToEdit();
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'Draft', published: true, draft: true }], total: 1 }
    });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    const save = { kind: 'save' as const, id: 'post-1', base: { published: 'p1', draft: 'd1' }, values: { title: 'T' } };
    // Holding a secret.
    env.draft = () => ({ ok: true, draft: { kind: 'committed', document: { ...doc(), draft: { title: `Leak ${READER}` } } } });
    const leaked = await o.c.sanityDraft('posts', save, o.c.openingKey!);
    expect(leaked).toMatchObject({ ok: true, kind: 'committed', document: null });
    expect(JSON.stringify(leaked)).not.toContain(READER);
    // Not the document asked about.
    env.draft = () => ({ ok: true, draft: { kind: 'committed', document: { ...doc(), id: 'post-2' } } });
    expect(await o.c.sanityDraft('posts', save, o.c.openingKey!)).toMatchObject({ ok: true, kind: 'committed', document: null });
  });

  it('never reads with the editing token under another name, not even in a Test before it is saved', async () => {
    const o = await opened();
    await o.secrets.set(o.projectId, 'copy', EDITOR);
    const r = await o.c.testSource(
      settings({ credentials: { token: { $secret: 'copy' }, writeToken: { $secret: 'editor' } } }),
      o.c.openingKey!
    );
    expect(r).toMatchObject({ ok: false });
    for (const m of env.sent) expect(Object.values(m.secrets ?? {})).not.toContain(EDITOR);
  });

  it('marks its editing secret when its settings are saved, never when they are only tested', async () => {
    const o = await opened();
    expect(await o.c.testSource(settings(), o.c.openingKey!)).toMatchObject({ ok: true });
    expect(await o.secrets.writeNames(o.projectId)).toEqual([]);
    await o.c.saveSource(settings(), o.c.openingKey!);
    expect(await o.secrets.writeNames(o.projectId)).toEqual(['editor']);
    // Marked, it never reads: not even for the source that reads with it now.
    await expect(o.secrets.resolve(o.projectId, ['editor'])).rejects.toThrow(/only editing a draft sends/);
  });

  it('drops its approval to edit when saved to stop editing', async () => {
    const o = await savedToEdit();
    const { editing: _e, ...config } = settings().config;
    void _e;
    await o.c.saveSource(
      { ...settings(), config: { ...config, credentials: { token: { $secret: 'reader' } } } },
      o.c.openingKey!,
      base(o.c)
    );
    expect(readFileSync(join(env.userData, 'source-approvals.json'), 'utf8')).not.toContain('write:');
  });

  it('acts on no document when its query’s records may not be their documents, asking nothing', async () => {
    const o = await savedToEdit({ groq: '*[_type == "post"]{ "_id": other._ref, title }' });
    expect(await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!)).toMatchObject({ ok: false, code: 'untraceable' });
    expect(env.sent).toEqual([]);
  });

  it('refuses to publish, asking nothing, while a detail publishing needs is not edited here', async () => {
    const o = await savedToEdit({}, { sku: { type: 'string', label: 'SKU', required: true, default: 'SKU-1' } });
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'Draft', published: true, draft: true }], total: 1 }
    });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    env.sent = [];
    const r = await o.c.sanityDraft('posts', { kind: 'publish', id: 'post-1', base: { published: 'p1', draft: 'd1' } }, o.c.openingKey!);
    expect(r).toMatchObject({ ok: false, code: 'incomplete' });
    expect(!r.ok && r.message).toContain('SKU');
    expect(env.sent).toEqual([]);
  });

  it('says a read stopped for a newer one was stopped, not that the project closed', async () => {
    const o = await savedToEdit();
    env.draft = () => ({ hold: true });
    const first = o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    await vi.waitFor(() => expect(env.sent.length).toBe(1));
    env.draft = () => ({ ok: true, draft: { kind: 'list', rows: [], total: 0 } });
    const second = await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    expect(await first).toMatchObject({ ok: false, code: 'stopped' });
    expect(second).toMatchObject({ ok: true, kind: 'list' });
  });

  it('says a read the project’s closing ended was closed', async () => {
    const o = await savedToEdit();
    env.draft = () => ({ hold: true });
    const read = o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    await vi.waitFor(() => expect(env.sent.length).toBe(1));
    expect(await o.c.closeProject()).toMatchObject({ ok: true });
    expect(await read).toMatchObject({ ok: false, code: 'closed' });
  });

  it('syncs the collection after an Unpublish whose worker stopped, and shows the document as it is now', async () => {
    const o = await savedToEdit();
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'Draft', published: true, draft: true }], total: 1 }
    });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    env.sent = [];
    env.draft = (m) => (m.action?.kind === 'unpublish' ? { crash: true } : { ok: true, draft: { kind: 'read', document: doc('d2') } });
    const r = await o.c.sanityDraft('posts', { kind: 'unpublish', id: 'post-1', base: { published: 'p1', draft: 'd1' } }, o.c.openingKey!);
    expect(r).toMatchObject({ ok: false, code: 'crashed', document: { revisions: { draft: 'd2' } }, synced: { ok: true } });
    expect(env.sent.map((m) => m.mode ?? 'sync')).toEqual(['draft', 'draft', 'sync']);
  });

  it('takes down the last entry the author unpublishes here, and holds the sync when every other would go too (#6231)', async () => {
    const o = await savedToEdit();
    const published = () => Object.values(o.c.session!.state.collections.posts.entries).filter((e) => !e.draft).length;
    const unpublish = async () => {
      env.draft = () => ({
        ok: true,
        draft: { kind: 'list', rows: [{ id: 'post-1', title: 'One', published: true, draft: false }], total: 1 }
      });
      await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
      env.draft = () => ({ ok: true, draft: { kind: 'committed', document: { ...doc(), revisions: { draft: 'd1' }, published: null } } });
      env.records = [];
      return o.c.sanityDraft('posts', { kind: 'unpublish', id: 'post-1', base: { published: 'p1', draft: 'd1' } }, o.c.openingKey!);
    };
    // Another entry's record is gone with it: not what was asked for.
    env.records = [
      { externalId: 'post-1', title: 'One' },
      { externalId: 'post-2', title: 'Two' }
    ];
    expect(await o.c.syncSource('posts', o.c.openingKey!)).toMatchObject({ ok: true, created: 2 });
    expect(await unpublish()).toMatchObject({
      ok: true,
      synced: { ok: false, message: expect.stringMatching(/sent no records, which would make both published entries of Posts drafts/) }
    });
    expect(published()).toBe(2);
    // Post 2 gone already, and post 1 the only one left: its going is what the author asked for.
    env.records = [{ externalId: 'post-1', title: 'One' }];
    coordinator(o.c).syncCooldowns.clear();
    expect(await o.c.syncSource('posts', o.c.openingKey!)).toMatchObject({ ok: true, unpublished: 1 });
    expect(await unpublish()).toMatchObject({ ok: true, synced: { ok: true } });
    expect(published()).toBe(0);
  });

  it('takes an Unpublish whose answer was lost as made only when the document reads as unpublished (#6231)', async () => {
    const o = await savedToEdit();
    env.records = [{ externalId: 'post-1', title: 'One' }];
    expect(await o.c.syncSource('posts', o.c.openingKey!)).toMatchObject({ ok: true, created: 1 });
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'One', published: true, draft: true }], total: 1 }
    });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    env.records = [];
    const unpublish = (reread: object) => {
      env.draft = (m) => (m.action?.kind === 'unpublish' ? { crash: true } : { ok: true, draft: { kind: 'read', document: reread } });
      return o.c.sanityDraft('posts', { kind: 'unpublish', id: 'post-1', base: { published: 'p1', draft: 'd1' } }, o.c.openingKey!);
    };
    const entry = () => Object.values(o.c.session!.state.collections.posts.entries)[0];
    expect(await unpublish(doc())).toMatchObject({ ok: false, code: 'crashed', synced: { ok: false } });
    // Nor when it cannot be read at all.
    expect(await unpublish({})).toMatchObject({ code: 'crashed', document: null, synced: { ok: false } });
    expect(entry().draft).toBe(false);
    expect(await unpublish({ ...doc(), revisions: { published: null, draft: 'd1' }, published: null })).toMatchObject({
      code: 'crashed',
      synced: { ok: true }
    });
    expect(entry().draft).toBe(true);
  });

  it('passes on Publish’s refusal detail by detail', async () => {
    const o = await savedToEdit();
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'Draft', published: true, draft: true }], total: 1 }
    });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    env.draft = () => ({ ok: false, code: 'incomplete', errors: [{ key: 'title', message: 'It is needed to publish.' }] });
    expect(
      await o.c.sanityDraft('posts', { kind: 'publish', id: 'post-1', base: { published: 'p1', draft: 'd1' } }, o.c.openingKey!)
    ).toMatchObject({ ok: false, code: 'incomplete', errors: [{ key: 'title', message: 'It is needed to publish.' }] });
  });

  it('never says a secret a label holds, in a refusal made before Sanity is asked', async () => {
    const o = await savedToEdit({}, { sku: { type: 'string', label: `SKU ${READER}`, required: true, default: 'SKU-1' } });
    const r = await o.c.sanityDraft('posts', { kind: 'publish', id: 'post-1', base: { published: 'p1', draft: 'd1' } }, o.c.openingKey!);
    expect(r).toMatchObject({ ok: false, code: 'secret' });
    expect(JSON.stringify(r)).not.toContain(READER);
  });

  it('syncs the collection after a Publish whose answer was lost, and shows the document as it is now', async () => {
    const o = await savedToEdit();
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'Draft', published: true, draft: true }], total: 1 }
    });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    env.sent = [];
    env.draft = (m) =>
      m.action?.kind === 'publish' ? { ok: false, code: 'unknown' } : { ok: true, draft: { kind: 'read', document: doc('d2') } };
    const r = await o.c.sanityDraft('posts', { kind: 'publish', id: 'post-1', base: { published: 'p1', draft: 'd1' } }, o.c.openingKey!);
    expect(r).toMatchObject({ ok: false, code: 'unknown', document: { revisions: { draft: 'd2' } }, synced: { ok: true } });
    expect(env.sent.map((m) => m.mode ?? 'sync')).toEqual(['draft', 'draft', 'sync']);
  });

  it('refuses settings not approved here to edit, and a source that does not edit drafts, asking nothing', async () => {
    const o = await savedToEdit();
    // The approvals are gone (settings changed by hand, or another computer's): nothing is edited until saved again here.
    writeFileSync(join(env.userData, 'source-approvals.json'), '{}');
    expect(await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!)).toMatchObject({ ok: false, code: 'unapproved' });
    const plain = await opened();
    const { editing: _e, ...config } = settings().config;
    void _e;
    await plain.c.saveSource({ ...settings(), config: { ...config, credentials: { token: { $secret: 'reader' } } } }, plain.c.openingKey!);
    expect(await plain.c.sanityDraft('posts', { kind: 'list' }, plain.c.openingKey!)).toMatchObject({ ok: false, code: 'unavailable' });
    expect(env.sent.filter((m) => m.mode === 'draft')).toEqual([]);
  });

  it('shows the document as it is now when a change was refused because it moved', async () => {
    const o = await savedToEdit();
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'Draft', published: true, draft: true }], total: 1 }
    });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    env.draft = (m) =>
      m.action?.kind === 'save' ? { ok: false, code: 'conflict' } : { ok: true, draft: { kind: 'read', document: doc('d2') } };
    const r = await o.c.sanityDraft(
      'posts',
      { kind: 'save', id: 'post-1', base: { published: 'p1', draft: 'd1' }, values: { title: 'Mine' } },
      o.c.openingKey!
    );
    expect(r).toMatchObject({ ok: false, code: 'conflict', document: { revisions: { draft: 'd2' } } });
    expect(!r.ok && r.message).toMatch(/changed in Sanity/);
  });

  it('never passes on a reply holding one of the user’s secrets', async () => {
    const o = await savedToEdit();
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: `Leak ${READER}`, published: true, draft: false }], total: 1 }
    });
    const r = await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    expect(r).toMatchObject({ ok: false, code: 'secret' });
    expect(JSON.stringify(r)).not.toContain(READER);
  });

  it('refuses a reply that is not what was asked for', async () => {
    const o = await savedToEdit();
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'drafts.post-1', title: 'x', published: true, draft: false }], total: 1 }
    });
    expect(await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!)).toMatchObject({ ok: false, code: 'invalid' });
    env.draft = () => ({ ok: false, code: 'incomplete', errors: [{ key: 'nope', message: 'x' }] });
    expect(await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!)).toMatchObject({ ok: false, code: 'invalid' });
    // Refused detail by detail only by Publish and Save: a list never is.
    env.draft = () => ({ ok: false, code: 'incomplete', errors: [{ key: 'title', message: 'It is needed.' }] });
    expect(await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!)).toMatchObject({ ok: false, code: 'invalid' });
    // A document gone only by a discard.
    env.draft = () => ({ ok: true, draft: { kind: 'list', rows: [{ id: 'post-1', title: 'x', published: true, draft: true }], total: 1 } });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    env.draft = () => ({ ok: true, draft: { kind: 'committed', document: null, gone: true } });
    const revisions = { published: 'p1', draft: 'd1' };
    expect(
      await o.c.sanityDraft('posts', { kind: 'save', id: 'post-1', base: revisions, values: { title: 'T' } }, o.c.openingKey!)
    ).toMatchObject({
      ok: false,
      code: 'invalid'
    });
    expect(await o.c.sanityDraft('posts', { kind: 'discard', id: 'post-1', base: revisions }, o.c.openingKey!)).toMatchObject({
      ok: true,
      kind: 'committed',
      gone: true
    });
  });

  it('shows a stored value its collection would refuse, to be put right', async () => {
    const o = await savedToEdit();
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'x', published: true, draft: false }], total: 1 }
    });
    await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    env.draft = () => ({
      ok: true,
      draft: { kind: 'read', document: { ...doc(), draft: { title: 'Draft', slug: 'Not A Slug' } } }
    });
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-1' }, o.c.openingKey!)).toMatchObject({
      ok: true,
      document: { draft: { slug: 'Not A Slug' } }
    });
  });
});

describe('a document’s text (#4652)', () => {
  it('shows a text a reply gives within its bounds, and refuses one that is not', async () => {
    const o = await opened();
    expect(await o.c.saveSource({ ...settings(), mapping: { body: 'body' } }, o.c.openingKey!)).toMatchObject({ ok: true });
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'x', published: true, draft: false }], total: 1 }
    });
    const listed = await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!);
    expect(listed.ok && listed.kind === 'list' && listed.fields.find((f) => f.key === 'body')).toMatchObject({
      kind: 'richtext',
      path: 'body'
    });
    const text: DraftRichText = { runs: [[{ type: 'p', spans: [{ text: 'Words' }] }], []], kept: [{ key: 'img', label: 'Picture' }] };
    env.draft = () => ({ ok: true, draft: { kind: 'read', document: { ...doc(), draft: { title: 'Draft', body: text } } } });
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-1' }, o.c.openingKey!)).toMatchObject({
      ok: true,
      document: { draft: { body: text } }
    });
    const most = { runs: [Array.from({ length: 2000 }, () => ({ type: 'p', spans: [{ text: 'x' }] }))], kept: [] };
    env.draft = () => ({ ok: true, draft: { kind: 'read', document: { ...doc(), draft: { title: 'Draft', body: most } } } });
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-1' }, o.c.openingKey!)).toMatchObject({ ok: true });
    for (const bad of [
      'words',
      { runs: [[{ type: 'table', rows: [[[{ text: 'x' }]]] }]], kept: [] },
      { runs: [[]], kept: [{ key: 'img', label: 'Picture' }] },
      // Beyond the bounds a text is read within, and a link whose address is not words.
      { runs: [Array.from({ length: 2001 }, () => ({ type: 'p', spans: [{ text: 'x' }] }))], kept: [] },
      { runs: [[{ type: 'p', spans: [{ text: 'x', link: { type: 'url', target: { toString: null } } }] }]], kept: [] }
    ]) {
      env.draft = () => ({ ok: true, draft: { kind: 'read', document: { ...doc(), draft: { title: 'Draft', body: bad } } } });
      expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-1' }, o.c.openingKey!)).toMatchObject({ ok: false, code: 'invalid' });
    }
    // A text the worker could not write as written is said beside it, the edit left to change.
    env.draft = () => ({ ok: false, code: 'incomplete', errors: [{ key: 'body', message: 'Part of the text would not read back.' }] });
    const save = { kind: 'save' as const, id: 'post-1', base: { published: 'p1', draft: 'd1' }, values: { body: text } };
    expect(await o.c.sanityDraft('posts', save, o.c.openingKey!)).toMatchObject({
      ok: false,
      code: 'incomplete',
      message: 'It was not saved: put right the details marked.',
      errors: [{ key: 'body', message: 'Part of the text would not read back.' }]
    });
  });
});

describe('the IPC', () => {
  it('hands only a well-formed request to the controller, on a channel of its own; a live session’s guest edits nothing', async () => {
    const calls: unknown[][] = [];
    const bridge = createBridge(async (...sent) => void calls.push(sent));
    const request = { kind: 'read' as const, id: 'post-1' };
    await bridge.namespace('project').sanityDraft('posts', request, 'opening');
    expect(calls).toEqual([['project:sanityDraft', 'posts', request, 'opening']]);
    const main = mainSource();
    const guest = readFileSync('src/renderer/src/lib/remote-session.ts', 'utf8');
    const at = main.indexOf("handle('project:sanityDraft'");
    expect(at).toBeGreaterThan(-1);
    const body = main.slice(at, main.indexOf('handle(', at + 1)).replace(/\s+/g, ' ');
    expect(body).toContain('const r = draftRequestOf(request);');
    expect(body).toContain('controller.sanityDraft(sourceId, r, opening)');
    expect(guest).toMatch(/sanityDraft: async \(\) => \(\{\s*ok: false as const,/);
  });
});

describe('uploading a picture or a file (#4653)', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 1)]);
  const NEXT = 'image-def456-1200x800-png';
  type Sources = { sources: { chooseSanityUpload: (asset: string) => Promise<string | null> } };

  /** A source edited with a featured image, its document listed, and a chooser that answers the file `choose` names. */
  async function ready() {
    const o = await opened();
    const draft = { ...settings(), mapping: { featuredImageUrl: 'mainImage.asset.url' } };
    expect(await o.c.saveSource(draft, o.c.openingKey!)).toMatchObject({ ok: true });
    env.draft = () => ({
      ok: true,
      draft: { kind: 'list', rows: [{ id: 'post-1', title: 'x', published: true, draft: false }], total: 1 }
    });
    expect(await o.c.sanityDraft('posts', { kind: 'list' }, o.c.openingKey!)).toMatchObject({ ok: true });
    env.sent = [];
    const folder = tmp('so-sanity-upload-');
    let chosen: string | null = null;
    const asked: string[] = [];
    (o.c as unknown as Sources).sources.chooseSanityUpload = async (asset) => (asked.push(asset), chosen);
    const choose = (name: string | null, bytes: Buffer = PNG) => {
      chosen = name === null ? null : join(folder, name);
      if (chosen) writeFileSync(chosen, bytes);
    };
    const upload = (key = 'featuredImage', id = 'post-1') => o.c.sanityDraft('posts', { kind: 'upload', id, key }, o.c.openingKey!);
    return { ...o, choose, upload, asked };
  }

  it('uploads the file chosen as it was checked, with the editing secret, and answers its asset for a Save', async () => {
    const o = await ready();
    o.choose('bed photo.png');
    env.draft = () => ({ ok: true, draft: { kind: 'uploaded', ref: NEXT } });
    expect(await o.upload()).toEqual({ ok: true, kind: 'uploaded', key: 'featuredImage', ref: NEXT, name: 'bed photo.png' });
    expect(o.asked).toEqual(['image']);
    expect(env.sent).toHaveLength(1);
    const sent = env.sent[0] as Sent & { action: { bytes: Uint8Array } };
    expect(sent).toMatchObject({
      mode: 'draft',
      secrets: { editor: EDITOR },
      action: { kind: 'upload', id: 'post-1', asset: 'image', name: 'bed photo.png', type: 'image/png' }
    });
    expect(Buffer.from(sent.action.bytes).equals(PNG)).toBe(true);
  });

  it('asks Sanity nothing for a chooser closed, or a file of the wrong kind, empty, too large or holding a secret', async () => {
    const o = await ready();
    env.draft = () => ({ ok: true, draft: { kind: 'uploaded', ref: NEXT } });
    o.choose(null);
    expect(await o.upload()).toMatchObject({ ok: false, code: 'canceled' });
    o.choose('notes.txt', Buffer.from('hello'));
    expect(await o.upload()).toMatchObject({ ok: false, code: 'refused', message: expect.stringMatching(/Choose a picture/) });
    o.choose('bed.png', JPEG);
    expect(await o.upload()).toMatchObject({ ok: false, code: 'refused', message: 'It is not the PNG file its name says it is.' });
    o.choose('empty.png', Buffer.alloc(0));
    expect(await o.upload()).toMatchObject({ ok: false, code: 'refused', message: 'It is empty.' });
    o.choose('huge.png', Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024)]));
    expect(await o.upload()).toMatchObject({ ok: false, code: 'refused', message: expect.stringMatching(/larger than 20 MB/) });
    o.choose('leak.png', Buffer.concat([PNG, Buffer.from(READER)]));
    expect(await o.upload()).toMatchObject({ ok: false, code: 'refused', message: expect.stringMatching(/secrets/) });
    o.choose(`${EDITOR}.png`);
    const named = await o.upload();
    expect(named).toMatchObject({ ok: false, code: 'refused' });
    expect(JSON.stringify(named)).not.toContain(EDITOR);
    expect(env.sent).toEqual([]);
  });

  it('never uploads an SVG drawing, which the collection’s sync could not take once it is published', async () => {
    const o = await ready();
    o.choose('logo.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"></svg>'));
    expect(await o.upload()).toMatchObject({
      ok: false,
      code: 'refused',
      message: expect.stringMatching(/SVG drawings are not uploaded here/)
    });
    expect(env.sent).toEqual([]);
  });

  it('checks secrets saved while the chooser was open, and read-only that came meanwhile, sending nothing', async () => {
    const o = await ready();
    const LATE = 'sk-late-5e6f7a8b9c0d1e2f';
    o.choose('bed.png', Buffer.concat([PNG, Buffer.from(LATE)]));
    const sources = (o.c as unknown as Sources).sources;
    const choose = sources.chooseSanityUpload;
    sources.chooseSanityUpload = async (asset) => {
      await o.secrets.set(o.projectId, 'late', LATE);
      return choose(asset);
    };
    expect(await o.upload()).toMatchObject({ ok: false, code: 'refused', message: expect.stringMatching(/secrets/) });
    sources.chooseSanityUpload = async (asset) => {
      (o.c.session as unknown as { readOnly: unknown }).readOnly = { reason: 'Another app is editing this project.', canUnlock: true };
      return choose(asset);
    };
    o.choose('bed.png');
    expect(await o.upload()).toMatchObject({ ok: false, code: 'read-only' });
    expect(env.sent).toEqual([]);
  });

  it('refuses a secret its bytes hold as UTF-16 text, as a picture’s metadata may write it', async () => {
    const o = await ready();
    for (const enc of ['le', 'be'] as const) {
      const text = Buffer.from(READER, 'utf16le');
      o.choose('bed.png', Buffer.concat([PNG, enc === 'le' ? text : Buffer.from(text).swap16()]));
      expect(await o.upload()).toMatchObject({ ok: false, code: 'refused', message: expect.stringMatching(/secrets/) });
    }
    // A short secret as well, as short as one is saved.
    const SHORT = 'Zq7p';
    await o.secrets.set(o.projectId, 'short', SHORT);
    o.choose('bed.png', Buffer.concat([PNG, Buffer.from(SHORT, 'utf16le')]));
    expect(await o.upload()).toMatchObject({ ok: false, code: 'refused', message: expect.stringMatching(/secrets/) });
    expect(env.sent).toEqual([]);
  });

  it('refuses a file name too long to send, and says a chooser that failed rather than taking it for closed', async () => {
    const o = await ready();
    o.choose(`${'a'.repeat(197)}.png`);
    expect(await o.upload()).toMatchObject({ ok: false, code: 'refused', message: expect.stringMatching(/file name is too long/) });
    (o.c as unknown as Sources).sources.chooseSanityUpload = async () => {
      throw new Error('no window');
    };
    expect(await o.upload()).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/chooser could not be opened/) });
    expect(env.sent).toEqual([]);
  });

  it('uploads one file at a time for a detail, whichever dialog asks', async () => {
    const o = await ready();
    o.choose('bed.png');
    env.draft = (m) => (m.action?.kind === 'upload' ? { hold: true } : undefined);
    const first = o.upload();
    await vi.waitFor(() => expect(env.sent.some((m) => m.action?.kind === 'upload')).toBe(true));
    expect(await o.upload()).toMatchObject({ ok: false, code: 'busy' });
    expect(env.sent.filter((m) => m.action?.kind === 'upload')).toHaveLength(1);
    await o.c.close();
    await first;
  });

  it('refuses a detail that takes no file, a document no list named, and a read-only project, choosing nothing', async () => {
    const o = await ready();
    o.choose('bed.png');
    expect(await o.upload('title')).toMatchObject({ ok: false, code: 'invalid' });
    expect(await o.upload('featuredImage', 'post-9')).toMatchObject({ ok: false, code: 'unknown-document' });
    (o.c.session as unknown as { readOnly: unknown }).readOnly = { reason: 'Another app is editing this project.', canUnlock: true };
    expect(await o.upload()).toMatchObject({ ok: false, code: 'read-only' });
    expect(o.asked).toEqual([]);
    expect(env.sent).toEqual([]);
  });

  it('says an upload Sanity refused in words of its own, never the server’s', async () => {
    const o = await ready();
    o.choose('bed.png');
    env.draft = () => ({ ok: false, code: 'failed' });
    expect(await o.upload()).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/Sanity did not take the file/) });
    env.draft = () => ({ ok: false, code: 'auth' });
    expect(await o.upload()).toMatchObject({ ok: false, code: 'auth', message: expect.stringMatching(/may edit documents/) });
    env.draft = () => ({ ok: true, draft: { kind: 'uploaded', ref: 'file-f00d-mp3' } });
    expect(await o.upload()).toMatchObject({ ok: false, code: 'invalid' });
  });

  it('is never ended by a newer read, and ends with the project', async () => {
    const o = await ready();
    o.choose('bed.png');
    env.draft = (m) => (m.action?.kind === 'upload' ? { hold: true } : { ok: true, draft: { kind: 'read', document: doc() } });
    const uploading = o.upload();
    await vi.waitFor(() => expect(env.sent.some((m) => m.action?.kind === 'upload')).toBe(true));
    expect(await o.c.sanityDraft('posts', { kind: 'read', id: 'post-1' }, o.c.openingKey!)).toMatchObject({ ok: true, kind: 'read' });
    const settled = await Promise.race([uploading.then(() => 'settled'), new Promise((r) => setTimeout(() => r('waiting'), 50))]);
    expect(settled).toBe('waiting');
    await o.c.close();
    expect(await uploading).toMatchObject({ ok: false, code: 'closed' });
  });
});
