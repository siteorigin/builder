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
    const reply =
      m.mode === 'draft'
        ? { id: m.id, ...(env.draft(m) ?? { ok: false, code: 'failed' }) }
        : { id: m.id, ok: true, records: [], images: [], ...(m.mode === 'sample' ? { raw: [] } : {}) };
    queueMicrotask(() => this.emit('message', reply));
  }
  kill() {
    return true;
  }
}

const env = vi.hoisted(() => ({
  userData: '',
  sent: [] as Sent[],
  draft: (() => undefined) as (m: Sent) => Record<string, unknown> | undefined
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
import type { SourceSettingsDraft } from '@shared/api';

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

async function opened() {
  env.userData = tmp('so-sanity-userdata-');
  env.sent = [];
  env.draft = () => undefined;
  const state = applyOperations(createStarterState('blank', 'Sanity', false), [
    {
      type: 'collection.create',
      collectionId: 'posts',
      name: 'Posts',
      kind: 'structured',
      pages: { detail: false, archive: false }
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
  return { c, dir };
}

async function savedToEdit() {
  const o = await opened();
  const r = await o.c.saveSource(settings(), o.c.openingKey!);
  expect(r).toMatchObject({ ok: true });
  env.sent = [];
  return o;
}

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
  });
});

describe('the IPC', () => {
  it('hands only a well-formed request to the controller, on a channel of its own; a live session’s guest edits nothing', () => {
    const preload = readFileSync('src/preload/index.ts', 'utf8');
    const main = readFileSync('src/main/index.ts', 'utf8');
    const guest = readFileSync('src/renderer/src/lib/remote-session.ts', 'utf8');
    expect(preload).toContain("    sanityDraft: invoke('project:sanityDraft'),");
    const at = main.indexOf("handle('project:sanityDraft'");
    expect(at).toBeGreaterThan(-1);
    const body = main.slice(at, main.indexOf('handle(', at + 1)).replace(/\s+/g, ' ');
    expect(body).toContain('const r = draftRequestOf(request);');
    expect(body).toContain('controller.sanityDraft(sourceId, r, opening)');
    expect(guest).toMatch(/sanityDraft: async \(\) => \(\{\s*ok: false as const,/);
  });
});
