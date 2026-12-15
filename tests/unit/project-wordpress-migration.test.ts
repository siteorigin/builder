/**
 * The WordPress migration record (#5770, shared/wordpress-migration): its document, its operations, and the project
 * session's History, reopening and projections. What an import puts in it is tested with the import
 * (posts-import-migration.test.ts, and posts-import-controller.test.ts through a real import).
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';
import type { WordpressMigrationBatch, WordpressMigrationDoc } from '@shared/wordpress-migration';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

const { validateOperation } = await import('@shared/ops');
const { migrationCleanup, WORDPRESS_MIGRATION_FILE, wordpressMigrationDocProblem } = await import('@shared/wordpress-migration');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { migrationParity } = await import('@generator/migration-parity');
const { migrationRedirects } = await import('@generator/migration-redirects');
const { contentModeRefusal } = await import('@pipeline/content-mode');
const { startFreshSite } = await import('@engine/fresh-site');
const { publicationState } = await import('@engine/publication-state');
const { websiteState } = await import('../../src/generator/primitives');
const { isCanonicalPath, foreignDocument, readState, stateToDocs, ProjectFormatError } = await import('../../src/main/project/documents');
const { snapshotPlace } = await import('../../src/main/project/snapshot-inventory');
const { ProjectSession } = await import('../../src/main/project/session');
const { liveSnapshot } = await import('../../src/shared/live/snapshot');
const { canEditOperation } = await import('../../src/shared/live/capabilities');
const { adoptWhole } = await import('@engine/adopt-variation');
const { docChanges } = await import('../../src/main/project/turn-review');
const { copyProjectSource, isMigrationRecord } = await import('../../src/main/export');
const { createPreviewStage, removePreviewStage, syncPreviewStage } = await import('../../src/main/runtime/stage');
const { previewFsPolicy } = await import('../../src/runtime/policy');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-wpmigration-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const fresh = () => createStarterState('business', 'Harbour Pottery', false);
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const homeOf = (s: ProjectState) => s.site.homePageId;

/** A batch naming the Home page and the old site's addresses for it and its feed. */
const batch = (s: ProjectState, id: string, extra: Partial<WordpressMigrationBatch> = {}): WordpressMigrationBatch => ({
  id,
  importedAt: '2026-12-01T10:00:00.000Z',
  site: 'https://old.example/blog',
  items: [
    {
      key: 'wp:2',
      target: { kind: 'page', pageId: homeOf(s) },
      seo: {
        title: { plugin: 'yoast', value: 'Harbour Pottery, by the sea' },
        description: { plugin: 'aioseo', value: 'Hand-thrown pots.' },
        canonical: { plugin: 'rank-math', value: 'https://shop.example/pots/' }
      },
      shortcodes: ['contact-form-7'],
      missing: [{ ref: 'https://old.example/blog/wp-content/uploads/kiln.jpg', reason: 'download-failed' }]
    }
  ],
  urls: [
    { kind: 'page', from: '/blog/', status: 'matched', target: { kind: 'page', pageId: homeOf(s) }, to: '/' },
    { kind: 'feed', from: '/blog/feed/', status: 'redirect', target: { kind: 'feed' }, to: '/rss.xml' },
    { kind: 'post', from: '/blog/?p=42', status: 'unmapped', reason: 'an address with a query can’t be an address of the website' }
  ],
  ...extra
});
const record = (b: WordpressMigrationBatch): EditOperation => ({ type: 'wordpressMigration.record', batch: b }) as EditOperation;
const manage = (action: 'dismiss' | 'restore' | 'clear'): EditOperation => ({ type: 'wordpressMigration.manage', action }) as EditOperation;

describe('the migration record operations', () => {
  it('take a well-formed batch and nothing else', () => {
    const s = fresh();
    expect(validateOperation(record(batch(s, 'wm_aaaa1111'))).ok).toBe(true);
    for (const bad of [
      { ...batch(s, 'wm_aaaa1111'), id: 'nope' },
      { ...batch(s, 'wm_aaaa1111'), importedAt: 'yesterday' },
      { ...batch(s, 'wm_aaaa1111'), site: 'https://editor:pw@old.example' },
      { ...batch(s, 'wm_aaaa1111'), items: [], urls: [] },
      { ...batch(s, 'wm_aaaa1111'), items: [...batch(s, 'x').items, ...batch(s, 'x').items] },
      { ...batch(s, 'wm_aaaa1111'), urls: [{ kind: 'post', from: '/a/', status: 'redirect' }] },
      { ...batch(s, 'wm_aaaa1111'), urls: [{ kind: 'post', from: '/a/', status: 'unmapped', pending: true }] },
      { ...batch(s, 'wm_aaaa1111'), urls: [{ kind: 'shop', from: '/a/', status: 'unmapped' }] },
      { ...batch(s, 'wm_aaaa1111'), items: [{ ...batch(s, 'x').items[0], seo: { title: { plugin: 'squirrly', value: 'Pots' } } }] },
      { ...batch(s, 'wm_aaaa1111'), items: [{ ...batch(s, 'x').items[0], seo: { description: { plugin: 'yoast', value: '' } } }] },
      {
        ...batch(s, 'wm_aaaa1111'),
        items: [{ ...batch(s, 'x').items[0], seo: { title: { plugin: 'yoast', value: 'Pots', secret: 'x' } } }]
      },
      { ...batch(s, 'wm_aaaa1111'), items: [{ ...batch(s, 'x').items[0], secret: 'x' }] }
    ])
      expect(validateOperation({ type: 'wordpressMigration.record', batch: bad }).ok, JSON.stringify(bad)).toBe(false);
    expect(validateOperation({ type: 'wordpressMigration.manage', action: 'forget' }).ok).toBe(false);
  });

  it('append a batch per import, each after the earlier ones, and show the scorecard again on a new one', () => {
    const s0 = fresh();
    expect(s0.wordpressMigration).toBeUndefined();
    const one = apply(s0, [record(batch(s0, 'wm_aaaa1111'))]);
    expect(one.wordpressMigration).toEqual({ schemaVersion: SCHEMA_VERSION, batches: [batch(s0, 'wm_aaaa1111')] });
    const dismissed = apply(one, [manage('dismiss')]);
    expect(dismissed.wordpressMigration?.dismissed).toBe(true);
    // A second import keeps the first's evidence, unresolved rows and all.
    const two = apply(dismissed, [record(batch(s0, 'wm_bbbb2222', { urls: [{ kind: 'post', from: '/blog/new/', status: 'unmapped' }] }))]);
    expect(two.wordpressMigration?.batches.map((b) => b.id)).toEqual(['wm_aaaa1111', 'wm_bbbb2222']);
    expect(two.wordpressMigration?.batches[0]).toEqual(batch(s0, 'wm_aaaa1111'));
    expect(two.wordpressMigration?.dismissed).toBeUndefined();
    // The same batch twice is refused, and so is one naming a post or page the project lacks.
    expect(() => apply(two, [record(batch(s0, 'wm_bbbb2222'))])).toThrow(/already has the import wm_bbbb2222/);
    const gone = batch(s0, 'wm_cccc3333', {
      items: [{ key: 'wp:9', target: { kind: 'entry', collectionId: 'blog', entryId: 'e_none' }, seo: {} }]
    });
    expect(() => apply(two, [record(gone)])).toThrow(/names the entry e_none of blog/);
    const noPage = batch(s0, 'wm_cccc3333', { items: [{ key: 'wp:9', target: { kind: 'page', pageId: 'p_none' }, seo: {} }] });
    expect(() => apply(two, [record(noPage)])).toThrow(/names the page p_none/);
  });

  it('dismiss, restore and clear the record, and leave a project with none as it is', () => {
    const s0 = fresh();
    const one = apply(s0, [record(batch(s0, 'wm_aaaa1111'))]);
    const dismissed = apply(one, [manage('dismiss')]);
    expect(dismissed.wordpressMigration).toEqual({ ...one.wordpressMigration, dismissed: true });
    const restored = apply(dismissed, [manage('restore')]);
    expect(restored.wordpressMigration).toEqual(one.wordpressMigration);
    const cleared = apply(dismissed, [manage('clear')]);
    expect(cleared.wordpressMigration).toBeUndefined();
    expect('wordpressMigration' in cleared).toBe(false);
    for (const action of ['dismiss', 'restore', 'clear'] as const) expect(apply(s0, [manage(action)]).wordpressMigration).toBeUndefined();
  });

  it('are the host’s and the editor’s alone: no live guest, and no part of the site Content mode keeps to', () => {
    for (const role of ['viewer', 'copy-editor', 'collaborator'] as const) {
      expect(canEditOperation(role, 'wordpressMigration.record')).toBe(false);
      expect(canEditOperation(role, 'wordpressMigration.manage')).toBe(false);
    }
    const s = fresh();
    expect(contentModeRefusal(s, [manage('dismiss')])).toBeNull();
    expect(contentModeRefusal(s, [record(batch(s, 'wm_aaaa1111'))])).toBeNull();
  });
});

describe('what an import could not bring, to put right (#5797)', () => {
  const resolve = (what: 'shortcodes' | 'missing', resolved = true, batchId = 'wm_aaaa1111', key = 'wp:2'): EditOperation => ({
    type: 'wordpressMigration.resolve',
    batchId,
    key,
    what,
    resolved
  });
  const brief = (s: ProjectState) => migrationCleanup(s).map((r) => [r.batchId, r.title, r.what, r.resolved]);
  const item = (key: string, pageId: string, extra: Partial<WordpressMigrationBatch['items'][number]> = {}) => ({
    key,
    target: { kind: 'page' as const, pageId },
    seo: {},
    ...extra
  });

  it('lists each page’s shortcodes and its missing media apart, each resolved and reopened alone', () => {
    const s0 = fresh();
    const s = apply(s0, [record(batch(s0, 'wm_aaaa1111'))]);
    const home = s.pages[homeOf(s)].title;
    expect(migrationCleanup(s)).toEqual([
      {
        batchId: 'wm_aaaa1111',
        key: 'wp:2',
        what: 'shortcodes',
        target: { kind: 'page', pageId: homeOf(s) },
        title: home,
        shortcodes: ['contact-form-7'],
        missing: [],
        resolved: false
      },
      {
        batchId: 'wm_aaaa1111',
        key: 'wp:2',
        what: 'missing',
        target: { kind: 'page', pageId: homeOf(s) },
        title: home,
        shortcodes: [],
        missing: [{ ref: 'https://old.example/blog/wp-content/uploads/kiln.jpg', reason: 'download-failed' }],
        resolved: false
      }
    ]);
    const media = apply(s, [resolve('missing')]);
    expect(migrationCleanup(media).map((r) => r.resolved)).toEqual([false, true]);
    const both = apply(media, [resolve('shortcodes'), resolve('shortcodes')]);
    expect(migrationCleanup(both).map((r) => r.resolved)).toEqual([true, true]);
    expect(both.wordpressMigration!.batches[0].items[0].resolved).toEqual(['shortcodes', 'missing']);
    expect(wordpressMigrationDocProblem(both.wordpressMigration)).toBeNull();
    expect(migrationCleanup(apply(both, [resolve('missing', false)])).map((r) => r.resolved)).toEqual([true, false]);
    // Reopened, the record is as the import left it.
    expect(apply(both, [resolve('missing', false), resolve('shortcodes', false)]).wordpressMigration).toEqual(s.wordpressMigration);
  });

  it('is empty for an import that brought everything, and for a project with none', () => {
    const s0 = fresh();
    expect(migrationCleanup(s0)).toEqual([]);
    expect(migrationCleanup(apply(s0, [record(batch(s0, 'wm_aaaa1111', { items: [item('wp:2', homeOf(s0))] }))]))).toEqual([]);
  });

  it('follows the project: an entry by its title now, and nothing of a page or an entry that has gone', () => {
    const s0 = apply(fresh(), [
      { type: 'page.create', pageId: 'pg_visit001', title: 'Visit', route: '/visit/' },
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'Kiln day', draft: true }
    ]);
    const s = apply(s0, [
      record(
        batch(s0, 'wm_aaaa1111', {
          items: [
            item('wp:3', 'pg_visit001', { shortcodes: ['gallery'] }),
            { key: 'wp:4', target: { kind: 'entry', collectionId: 'posts', entryId: 'en_kiln' }, seo: {}, shortcodes: ['gallery'] }
          ]
        })
      ),
      { type: 'entry.update', collectionId: 'posts', entryId: 'en_kiln', title: 'Kiln opening' }
    ]);
    expect(migrationCleanup(s).map((r) => r.title)).toEqual(['Visit', 'Kiln opening']);
    const gone = apply(s, [
      { type: 'page.remove', pageId: 'pg_visit001' },
      { type: 'entry.remove', collectionId: 'posts', entryId: 'en_kiln' }
    ]);
    expect(migrationCleanup(gone)).toEqual([]);
  });

  it('takes the latest import’s word for an item it brought again, keeping what it did not bring', () => {
    const s0 = apply(fresh(), [{ type: 'page.create', pageId: 'pg_visit001', title: 'Visit', route: '/visit/' }]);
    const first = apply(s0, [
      record(
        batch(s0, 'wm_aaaa1111', {
          items: [item('wp:2', homeOf(s0), { shortcodes: ['gallery'] }), item('wp:3', 'pg_visit001', { shortcodes: ['map'] })]
        })
      ),
      resolve('shortcodes')
    ]);
    const home = s0.pages[homeOf(s0)].title;
    const again = (extra: Partial<WordpressMigrationBatch>) => apply(first, [record(batch(s0, 'wm_bbbb2222', extra))]);
    // Its text is the source's again, so what was resolved is to do again; the page it left alone is as it was.
    expect(brief(again({ items: [item('wp:2', homeOf(s0), { shortcodes: ['gallery'] })] }))).toEqual([
      ['wm_bbbb2222', home, 'shortcodes', false],
      ['wm_aaaa1111', 'Visit', 'shortcodes', false]
    ]);
    expect(brief(again({ items: [item('wp:2', homeOf(s0))] }))).toEqual([['wm_aaaa1111', 'Visit', 'shortcodes', false]]);
    // Only what is shown is resolved: the earlier import's word for the page is no longer asked for.
    const both = again({ items: [item('wp:2', homeOf(s0), { shortcodes: ['gallery'] })] });
    expect(() => apply(both, [resolve('shortcodes')])).toThrow(/imported again since/);
    expect(brief(apply(both, [resolve('shortcodes', true, 'wm_bbbb2222')]))[0]).toEqual(['wm_bbbb2222', home, 'shortcodes', true]);
    // Another page the site has put in front of it since is another item, and so is another site's.
    expect(brief(again({ items: [item('wp:7', homeOf(s0))] }))).toHaveLength(2);
    expect(brief(again({ site: 'https://other.example', items: [item('wp:2', homeOf(s0))] }))).toEqual([
      ['wm_aaaa1111', home, 'shortcodes', true],
      ['wm_aaaa1111', 'Visit', 'shortcodes', false]
    ]);
  });

  it('knows an entry from an export with no IDs, wherever its place in the next one', () => {
    const s0 = apply(fresh(), [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_kiln', title: 'Kiln day', draft: true }
    ]);
    const kiln = (key: string, extra: object = {}) => ({
      key,
      target: { kind: 'entry' as const, collectionId: 'posts', entryId: 'en_kiln' },
      seo: {},
      ...extra
    });
    const s = apply(s0, [record(batch(s0, 'wm_aaaa1111', { items: [kiln('wp:post-1', { shortcodes: ['gallery'] })] }))]);
    expect(migrationCleanup(s)).toHaveLength(1);
    expect(migrationCleanup(apply(s, [record(batch(s0, 'wm_bbbb2222', { items: [kiln('wp:post-2')] }))]))).toEqual([]);
  });

  it('refuses to resolve what no import lists, and a record that says it is', () => {
    const s0 = fresh();
    const s = apply(s0, [record(batch(s0, 'wm_aaaa1111', { items: [item('wp:2', homeOf(s0), { shortcodes: ['gallery'] })] }))]);
    expect(() => apply(s0, [resolve('shortcodes')])).toThrow(/no import wm_aaaa1111/);
    expect(() => apply(s, [resolve('shortcodes', true, 'wm_bbbb2222')])).toThrow(/no import wm_bbbb2222/);
    expect(() => apply(s, [resolve('shortcodes', true, 'wm_aaaa1111', 'wp:9')])).toThrow(/nothing to resolve for wp:9/);
    expect(() => apply(s, [resolve('missing')])).toThrow(/nothing to resolve for wp:2/);
    const done = batch(s0, 'wm_bbbb2222', { items: [item('wp:2', homeOf(s0), { shortcodes: ['gallery'], resolved: ['shortcodes'] })] });
    expect(() => apply(s0, [record(done)])).toThrow(/records nothing as resolved/);
    const [b] = s.wordpressMigration!.batches;
    for (const resolved of [[], ['missing'], ['shortcodes', 'shortcodes'], ['seo']])
      expect(
        wordpressMigrationDocProblem({ schemaVersion: SCHEMA_VERSION, batches: [{ ...b, items: [{ ...b.items[0], resolved }] }] }),
        JSON.stringify(resolved)
      ).toMatch(/is not a WordPress migration record/);
  });

  it('is the host’s and the editor’s alone, in Content mode too', () => {
    for (const role of ['viewer', 'copy-editor', 'collaborator'] as const)
      expect(canEditOperation(role, 'wordpressMigration.resolve')).toBe(false);
    const s0 = fresh();
    expect(contentModeRefusal(apply(s0, [record(batch(s0, 'wm_aaaa1111'))]), [resolve('shortcodes')])).toBeNull();
  });

  it('is kept on disk and through reopening, and is a History step of its own to undo and redo', async () => {
    const dir = temp('resolve');
    const s0 = fresh();
    const s = await ProjectSession.create(dir, s0);
    expect((await s.apply({ operations: [record(batch(s0, 'wm_aaaa1111'))] }, { label: 'Import' })).ok).toBe(true);
    const imported = structuredClone(s.state.wordpressMigration);
    expect((await s.apply({ operations: [resolve('shortcodes')] }, { label: 'Resolve' })).ok).toBe(true);
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    expect(migrationCleanup(again.state).map((r) => r.resolved)).toEqual([true, false]);
    expect((await again.undo()).ok).toBe(true);
    expect(again.state.wordpressMigration).toEqual(imported);
    expect((await again.redo()).ok).toBe(true);
    expect(migrationCleanup(again.state).map((r) => r.resolved)).toEqual([true, false]);
    expect((await readState(dir)).wordpressMigration).toEqual(again.state.wordpressMigration);
    await again.close();
  });
});

describe('the migration record on disk', () => {
  const write = (dir: string, docs: Map<string, string>) => {
    for (const [path, text] of docs) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };

  it('is a canonical document, written only while there is a record, and read back as it was', async () => {
    expect(isCanonicalPath(WORDPRESS_MIGRATION_FILE)).toBe(true);
    expect(snapshotPlace(WORDPRESS_MIGRATION_FILE)).toMatchObject({ kind: 'tree' });
    const s0 = fresh();
    expect(stateToDocs(s0).has(WORDPRESS_MIGRATION_FILE)).toBe(false);
    const s = apply(s0, [record(batch(s0, 'wm_aaaa1111')), manage('dismiss')]);
    const docs = stateToDocs(s);
    expect(JSON.parse(docs.get(WORDPRESS_MIGRATION_FILE)!)).toEqual(s.wordpressMigration);
    const dir = temp('disk');
    write(dir, docs);
    expect((await readState(dir)).wordpressMigration).toEqual(s.wordpressMigration);
    writeFileSync(join(dir, WORDPRESS_MIGRATION_FILE), JSON.stringify({ ...s.wordpressMigration, schemaVersion: SCHEMA_VERSION + 1 }));
    expect(await foreignDocument(dir)).toEqual({ path: WORDPRESS_MIGRATION_FILE, version: SCHEMA_VERSION + 1 });
  });

  it('stops the read, naming the file, when the record is damaged', async () => {
    const s0 = fresh();
    const dir = temp('damaged');
    write(dir, stateToDocs(s0));
    const one = batch(s0, 'wm_aaaa1111');
    const doc = (batches: unknown[], extra: Record<string, unknown> = {}) => ({ schemaVersion: SCHEMA_VERSION, batches, ...extra });
    for (const [stored, why] of [
      [[], /is not a WordPress migration record/],
      [doc([]), /batches/],
      [doc([one, one]), /has the import wm_aaaa1111 twice/],
      [doc([one], { dismissed: false }), /dismissed/],
      [doc([{ ...one, items: [{ ...one.items[0], target: { kind: 'site' } }] }]), /batches\.0\.items\.0\.target/]
    ] as Array<[unknown, RegExp]>) {
      expect(wordpressMigrationDocProblem(stored), JSON.stringify(stored)).toMatch(why);
      writeFileSync(join(dir, WORDPRESS_MIGRATION_FILE), JSON.stringify(stored));
      await expect(readState(dir)).rejects.toThrow(ProjectFormatError);
      await expect(readState(dir)).rejects.toThrow(/siteorigin\/wordpress-migration\.json/);
    }
    // A post or page it names that has gone since is the scorecard's to say, never the file's.
    const moved = doc([{ ...one, items: [{ ...one.items[0], target: { kind: 'page', pageId: 'p_gone' } }] }]);
    expect(wordpressMigrationDocProblem(moved)).toBeNull();
    writeFileSync(join(dir, WORDPRESS_MIGRATION_FILE), JSON.stringify(moved));
    expect((await readState(dir)).wordpressMigration).toEqual(moved);
  });
});

describe('the migration record in a project session', () => {
  const onDisk = (dir: string): WordpressMigrationDoc | null =>
    existsSync(join(dir, WORDPRESS_MIGRATION_FILE)) ? JSON.parse(readFileSync(join(dir, WORDPRESS_MIGRATION_FILE), 'utf8')) : null;

  it('saves each import as a History step, survives reopening, and undoes back to no file at all', async () => {
    const dir = temp('session');
    const s0 = fresh();
    const s = await ProjectSession.create(dir, s0);
    expect(onDisk(dir)).toBeNull();
    expect((await s.apply({ operations: [record(batch(s0, 'wm_aaaa1111'))] }, { label: 'Import a page' })).ok).toBe(true);
    expect((await s.apply({ operations: [record(batch(s0, 'wm_bbbb2222'))] }, { label: 'Import a page again' })).ok).toBe(true);
    expect(onDisk(dir)?.batches.map((b) => b.id)).toEqual(['wm_aaaa1111', 'wm_bbbb2222']);
    const kept = structuredClone(s.state.wordpressMigration);
    await s.close();

    const again = await ProjectSession.open(dir, 'test');
    expect(again.state.wordpressMigration).toEqual(kept);
    expect((await again.undo()).ok).toBe(true);
    expect(again.state.wordpressMigration?.batches.map((b) => b.id)).toEqual(['wm_aaaa1111']);
    expect((await again.undo()).ok).toBe(true);
    // The first import made the file: undoing it removes the file, rather than keeping the record that was there.
    expect(again.state.wordpressMigration).toBeUndefined();
    expect(onDisk(dir)).toBeNull();
    expect((await again.redo()).ok).toBe(true);
    expect((await again.redo()).ok).toBe(true);
    // Redo brings each batch back exactly, its ID and time with it.
    expect(again.state.wordpressMigration).toEqual(kept);
    expect(onDisk(dir)).toEqual(kept);
    // Dismissing is a step of its own, and so is clearing, which removes the file; Undo writes it back.
    expect((await again.apply({ operations: [manage('dismiss')] }, { label: 'Dismiss' })).ok).toBe(true);
    expect(onDisk(dir)?.dismissed).toBe(true);
    expect((await again.apply({ operations: [manage('clear')] }, { label: 'Clear' })).ok).toBe(true);
    expect(onDisk(dir)).toBeNull();
    expect((await again.undo()).ok).toBe(true);
    expect(onDisk(dir)).toEqual({ ...kept, dismissed: true });
    expect((await again.undo()).ok).toBe(true);
    expect(onDisk(dir)).toEqual(kept);
    await again.close();
  });

  it('adds the scorecard’s redirects as one History step, which one Undo takes back whole (#5795)', async () => {
    const dir = temp('redirects');
    const s0 = apply(fresh(), [
      { type: 'page.create', pageId: 'pg_pricing01', title: 'Pricing', route: '/pricing/' },
      { type: 'redirect.add', from: '/kept/', pageId: 'pg_pricing01' }
    ]);
    const target = { kind: 'page' as const, pageId: 'pg_pricing01' };
    const urls = ['/a/', '/b/', '/c/'].map((from) => ({ kind: 'page' as const, from, status: 'unmapped' as const, target }));
    const s = await ProjectSession.create(dir, apply(s0, [record(batch(s0, 'wm_aaaa1111', { urls }))]));
    const counts = () => migrationParity(s.state)!.counts;
    const was = structuredClone(s.state.site);
    const ops = [...migrationRedirects(s.state, migrationParity(s.state)!).ops.values()];
    expect(ops).toHaveLength(3);
    expect((await s.apply({ operations: ops }, { label: 'Add redirects for WordPress URLs' })).ok).toBe(true);
    expect(counts()).toEqual({ matched: 0, redirected: 3, unmapped: 0 });
    const added = structuredClone(s.state.site);
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.site).toEqual(was);
    expect(counts()).toEqual({ matched: 0, redirected: 0, unmapped: 3 });
    expect((await s.redo()).ok).toBe(true);
    expect(s.state.site).toEqual(added);
    await s.close();
  });

  it('is never changed by an AI run', async () => {
    const dir = temp('ai');
    const s0 = fresh();
    const s = await ProjectSession.create(dir, s0);
    for (const op of [
      record(batch(s0, 'wm_aaaa1111')),
      manage('clear'),
      { type: 'wordpressMigration.resolve', batchId: 'wm_aaaa1111', key: 'wp:2', what: 'shortcodes', resolved: true } as EditOperation
    ]) {
      const r = await s.apply({ operations: [op] }, { label: 'Run', source: 'ai' });
      expect(r.ok).toBe(false);
      expect(r.error?.code).toBe('SCOPE_MISMATCH');
    }
    expect(s.state.wordpressMigration).toBeUndefined();
    expect((await s.apply({ operations: [record(batch(s0, 'wm_aaaa1111'))] }, { label: 'Import' })).ok).toBe(true);
    const mark = { type: 'wordpressMigration.resolve', batchId: 'wm_aaaa1111', key: 'wp:2', what: 'shortcodes', resolved: true } as const;
    expect((await s.apply({ operations: [mark] }, { label: 'Run', source: 'ai' })).error?.code).toBe('SCOPE_MISMATCH');
    await s.close();
  });
});

describe('the migration record beyond the editor', () => {
  it('reaches no website, publication, live guest or fresh site', () => {
    const s0 = fresh();
    const s = apply(s0, [record(batch(s0, 'wm_aaaa1111'))]);
    expect(websiteState(s).wordpressMigration).toBeUndefined();
    expect(publicationState(s).wordpressMigration).toBeUndefined();
    // Left out of a copy, never taken from the project itself.
    expect(s.wordpressMigration?.batches).toHaveLength(1);
    const shared = liveSnapshot(
      { state: s, revision: 1, readOnly: false, aiBusy: false, runtime: 'starting', copyEditable: {}, shipped: {}, diagnostics: [] },
      []
    );
    expect('wordpressMigration' in shared.state).toBe(false);
    const copy = structuredClone(s);
    expect(startFreshSite(copy, 'Second Client')).toBeNull();
    expect(copy.wordpressMigration).toBeUndefined();
    // A project without one is the website's state itself, as before.
    expect(websiteState(s0)).toBe(s0);
  });
});

describe('the migration record in copies, the preview and History', () => {
  /** A project folder on disk with a record. */
  async function project() {
    const s0 = fresh();
    const src = join(temp('src'), 'site');
    mkdirSync(join(src, 'siteorigin'), { recursive: true });
    for (const [path, text] of stateToDocs(apply(s0, [record(batch(s0, 'wm_aaaa1111'))]))) {
      mkdirSync(join(src, path, '..'), { recursive: true });
      writeFileSync(join(src, path), text);
    }
    return src;
  }

  it('goes with a duplicate and an editable export, never into what builds the website or a stale copy of it', async () => {
    const src = await project();
    const record = readFileSync(join(src, WORDPRESS_MIGRATION_FILE), 'utf8');
    writeFileSync(join(src, 'siteorigin', 'Copy of wordpress-migration.json'), record);
    const editable = join(temp('export'), 'site');
    await copyProjectSource(src, editable, { handover: true });
    expect(readFileSync(join(editable, WORDPRESS_MIGRATION_FILE), 'utf8')).toBe(record);
    expect(existsSync(join(editable, 'siteorigin', 'Copy of wordpress-migration.json'))).toBe(false);
    const duplicate = join(temp('dup'), 'site');
    await copyProjectSource(src, duplicate, { keepPrivate: true });
    expect(existsSync(join(duplicate, WORDPRESS_MIGRATION_FILE))).toBe(true);
    const build = join(temp('build'), 'site');
    await copyProjectSource(src, build);
    expect(existsSync(join(build, WORDPRESS_MIGRATION_FILE))).toBe(false);
    expect(existsSync(join(build, 'siteorigin', 'Copy of wordpress-migration.json'))).toBe(false);
    expect(existsSync(join(build, 'siteorigin/site.json'))).toBe(true);
    for (const p of [
      'siteorigin/wordpress-migration.json',
      'siteorigin/WordPress-Migration.JSON',
      'siteorigin/.wordpress-migration.json.swp',
      'siteorigin/wordpress-migration.json~',
      'siteorigin/wordpress-migration (1).json'
    ])
      expect(isMigrationRecord(src, join(src, p)), p).toBe(true);
    // A file of the author's own with a word of its name is theirs.
    for (const p of [
      'siteorigin/migration.json',
      'siteorigin/wordpress-settings.json',
      'siteorigin/wordpress-migration-settings.json',
      'siteorigin/pages/wordpress-migration.json'
    ])
      expect(isMigrationRecord(src, join(src, p)), p).toBe(false);
    // Spelled otherwise than the app writes it, it is a copy: an editable export never carries it.
    const other = await project();
    rmSync(join(other, WORDPRESS_MIGRATION_FILE));
    writeFileSync(join(other, 'siteorigin', 'WordPress-Migration.JSON'), record);
    const handed = join(temp('export3'), 'site');
    await copyProjectSource(other, handed, { handover: true });
    expect(readdirSync(join(handed, 'siteorigin')).filter((f) => /wordpress-migration/i.test(f))).toEqual([]);
  });

  it('stays out of the preview’s copy and what the preview server serves', async () => {
    const src = await project();
    mkdirSync(join(src, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(src, 'node_modules', 'pkg', 'index.js'), '');
    const stage = await createPreviewStage(src, temp('stages'));
    try {
      expect(existsSync(join(stage, 'siteorigin/site.json'))).toBe(true);
      expect(existsSync(join(stage, WORDPRESS_MIGRATION_FILE))).toBe(false);
      writeFileSync(join(src, WORDPRESS_MIGRATION_FILE), readFileSync(join(src, WORDPRESS_MIGRATION_FILE), 'utf8') + ' ');
      await syncPreviewStage(src, stage);
      expect(existsSync(join(stage, WORDPRESS_MIGRATION_FILE))).toBe(false);
    } finally {
      await removePreviewStage(stage);
    }
    expect(previewFsPolicy('/p').deny).toContain('**/siteorigin/*wordpress-migration.json*');
  });

  it('is kept when a whole design variation is adopted, which never carries one', () => {
    const s0 = fresh();
    const current = apply(s0, [record(batch(s0, 'wm_aaaa1111')), record(batch(s0, 'wm_bbbb2222')), manage('dismiss')]);
    const source = structuredClone(s0);
    const adopted = adoptWhole(current, source).wordpressMigration;
    expect(adopted).toEqual(current.wordpressMigration);
    expect(adopted).not.toBe(current.wordpressMigration);
    // Nor does one only the variation has come with it.
    expect(adoptWhole(s0, structuredClone(current)).wordpressMigration).toBeUndefined();
  });

  it('is named in History as the project’s', () => {
    const s0 = fresh();
    const doc = apply(s0, [record(batch(s0, 'wm_aaaa1111'))]).wordpressMigration;
    expect(docChanges({ path: WORDPRESS_MIGRATION_FILE, before: null, after: doc }, s0)).toEqual([
      { owner: 'Project', property: 'WordPress migration record', change: 'added' }
    ]);
    const more = apply(s0, [record(batch(s0, 'wm_aaaa1111')), record(batch(s0, 'wm_bbbb2222'))]).wordpressMigration;
    expect(docChanges({ path: WORDPRESS_MIGRATION_FILE, before: doc, after: more }, s0)).toEqual([
      { owner: 'Project', property: 'WordPress migration record', change: 'changed' }
    ]);
    expect(docChanges({ path: WORDPRESS_MIGRATION_FILE, before: doc, after: null }, s0)).toEqual([
      { owner: 'Project', property: 'WordPress migration record', change: 'removed' }
    ]);
  });
});
