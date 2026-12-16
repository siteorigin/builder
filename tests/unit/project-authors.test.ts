/**
 * The site's public author directory (#4325): `siteorigin/authors.json`, absent until the first profile, changed only
 * through the author.* operations (undo, redo, History), carried by saved versions, exports, publications and a live
 * session's guests, its portraits counted as library image uses, and never changed by a guest.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { AssetRecord, AuthorsDoc, ProjectState } from '@shared/types';
import { SCHEMA_VERSION } from '@shared/types';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

const { validateOperation } = await import('@shared/ops');
const { authorsDocProblem } = await import('@shared/author-schemas');
const { AUTHORS_FILE, isAuthorOp, newAuthorId } = await import('@shared/authors');
const { TEXT_LIMITS } = await import('@shared/text-limits');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { validateState } = await import('@pipeline/validate');
const { assetUsages } = await import('@engine/apply-helpers');
const { assetPlaces } = await import('@engine/asset-places');
const { imageUses, useKey } = await import('@engine/image-uses');
const { startFreshSite } = await import('@engine/fresh-site');
const { isCanonicalPath, foreignDocument, readState, stateToDocs, ProjectFormatError } = await import('../../src/main/project/documents');
const { snapshotPlace } = await import('../../src/main/project/snapshot-inventory');
const { ProjectSession } = await import('../../src/main/project/session');
const { docChanges } = await import('../../src/main/project/turn-review');
const { readFields } = await import('@shared/held');
const { isPrivateProjectFile } = await import('../../src/main/export');
const { publicationState } = await import('../../src/main/publication');
const { liveSnapshot } = await import('../../src/shared/live/snapshot');
const { canEditOperation, checkEditBatch } = await import('../../src/shared/live/capabilities');
const { imageUseRows } = await import('../../src/renderer/src/lib/asset-uses');
const { describeReview } = await import('../../src/renderer/src/lib/versions');
const { contentModeRefusal } = await import('@pipeline/content-mode');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-authors-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const image = (id: string, name: string): AssetRecord => ({
  id,
  name,
  file: `static/assets/${id}-1a2b3c4d.jpg`,
  mime: 'image/jpeg',
  bytes: 10,
  hash: `hash-${id}`,
  kind: 'image',
  createdAt: '2026-01-01T00:00:00.000Z'
});
const pdf: AssetRecord = {
  id: 'a_brochure',
  name: 'Brochure',
  file: 'static/assets/a_brochure-1a2b3c4d.pdf',
  mime: 'application/pdf',
  bytes: 10,
  hash: 'hash-brochure',
  kind: 'document',
  createdAt: '2026-01-01T00:00:00.000Z'
};

const fresh = () => createStarterState('business', 'Harbour Pottery', false);
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const A = 'au_aaaa1111';
const B = 'au_bbbb2222';
const create = (authorId: string, name: string, extra: Record<string, unknown> = {}): EditOperation =>
  ({ type: 'author.create', authorId, name, ...extra }) as EditOperation;
const update = (authorId: string, extra: Record<string, unknown>): EditOperation =>
  ({ type: 'author.update', authorId, ...extra }) as EditOperation;
/** A project with portraits in its library. */
const withLibrary = () =>
  apply(fresh(), [
    { type: 'asset.add', asset: image('a_ana', 'Ana') },
    { type: 'asset.add', asset: image('a_ben', 'Ben') },
    { type: 'asset.add', asset: pdf }
  ]);

describe('the author operations', () => {
  it('take a name of one line up to its limit, a single address segment for a slug, profile links and an author ID', () => {
    expect(validateOperation(create(A, 'x'.repeat(TEXT_LIMITS.authorName))).ok).toBe(true);
    expect(validateOperation(create(A, 'x'.repeat(TEXT_LIMITS.authorName + 1))).ok).toBe(false);
    expect(validateOperation(create(A, '   ')).ok).toBe(false);
    expect(validateOperation(create(A, 'Two\nlines')).ok).toBe(false);
    expect(validateOperation(create('n_abcdefgh', 'Wrong kind of ID')).ok).toBe(false);
    expect(validateOperation(create(A, 'Ana', { slug: 'ana-ruiz' })).ok).toBe(true);
    // A slug is one part of an address, spelled as the site spells addresses.
    for (const slug of ['', 'ana/ruiz', '/ana/', 'Ana', '..', 'ana ruiz', 'con', 'x'.repeat(61)])
      expect(validateOperation(create(A, 'Ana', { slug })).ok, slug).toBe(false);
    expect(validateOperation(create(A, 'Ana', { role: 'Editor\nin chief' })).ok).toBe(false);
    expect(validateOperation(create(A, 'Ana', { role: 'x'.repeat(TEXT_LIMITS.authorRole) })).ok).toBe(true);
    expect(validateOperation(create(A, 'Ana', { role: 'x'.repeat(TEXT_LIMITS.authorRole + 1) })).ok).toBe(false);
    expect(validateOperation(create(A, 'Ana', { bio: 'Line one.\nLine two.' })).ok).toBe(true);
    expect(validateOperation(create(A, 'Ana', { bio: 'x'.repeat(TEXT_LIMITS.authorBio + 1) })).ok).toBe(false);
    expect(validateOperation(create(A, 'Ana', { sameAs: Array.from({ length: 21 }, (_, i) => `https://x.example/${i}`) })).ok).toBe(false);
    expect(
      validateOperation(create(A, 'Ana', { imported: { kind: 'wordpress', site: 'https://old.example/blog', authorId: '7' } })).ok
    ).toBe(true);
    for (const imported of [
      { kind: 'wordpress', site: 'https://old.example', authorId: 'ana' },
      { kind: 'wordpress', site: 'ftp://old.example', authorId: '7' },
      { kind: 'wordpress', site: 'https://old.example/?p=1', authorId: '7' },
      { kind: 'wordpress', site: 'https://old.example/blog#top', authorId: '7' },
      // A site key carries no credential, nor anything but its origin and installation path as an import writes them.
      { kind: 'wordpress', site: 'https://editor:demo-pass@old.example/blog', authorId: '7' },
      { kind: 'wordpress', site: 'https://editor@old.example', authorId: '7' },
      { kind: 'wordpress', site: 'https://old.example/blog/', authorId: '7' },
      { kind: 'markdown', site: 'https://old.example', authorId: '7' },
      { kind: 'wordpress', site: 'https://old.example', authorId: '7', password: 'hunter2' }
    ])
      expect(validateOperation(create(A, 'Ana', { imported })).ok, JSON.stringify(imported)).toBe(false);
    expect(validateOperation(update(A, { role: null, bio: null, avatar: null, url: null, sameAs: null, imported: null })).ok).toBe(true);
    expect(validateOperation(update(A, { name: null })).ok).toBe(false);
    expect(validateOperation(update(A, { slug: null })).ok).toBe(false);
    expect(validateOperation({ type: 'author.remove', authorId: A }).ok).toBe(true);
    expect(AUTHORS_FILE).toBe('siteorigin/authors.json');
    expect(newAuthorId()).toMatch(/^au_[a-z0-9]{8}$/);
    expect(isAuthorOp({ type: 'author.update' })).toBe(true);
    expect(isAuthorOp({ type: 'task.add' })).toBe(false);
  });

  it('create a profile, making the directory, with its own ID, a slug from its name, and every field given checked', () => {
    const s = withLibrary();
    expect(s.authors).toBeUndefined();
    const r = applyOperations(s, [
      create(A, '  Ana Ruiz ', {
        role: ' Editor ',
        bio: 'Writes about glaze.\nAnd kilns.',
        avatar: 'a_ana',
        url: 'https://ana.example',
        sameAs: ['https://social.example/@ana', '', 'https://social.example/@ana', 'https://www.wikidata.org/wiki/Q42']
      })
    ]);
    expect(r.results[0]).toEqual({ authorId: A });
    expect(r.state.authors).toEqual({
      schemaVersion: SCHEMA_VERSION,
      authors: {
        [A]: {
          id: A,
          name: 'Ana Ruiz',
          slug: 'ana-ruiz',
          role: 'Editor',
          bio: 'Writes about glaze.\nAnd kilns.',
          avatar: 'a_ana',
          // As browsers write it, and each profile once.
          url: 'https://ana.example/',
          sameAs: ['https://social.example/@ana', 'https://www.wikidata.org/wiki/Q42'],
          retired: false
        }
      }
    });
    // No ID given: one is made, and returned.
    const minted = applyOperations(r.state, [{ type: 'author.create', name: 'Ana Ruiz' }]);
    const id = minted.results[0].authorId as string;
    expect(id).toMatch(/^au_[a-z0-9]{8}$/);
    // Its slug is the name's, numbered while another author has it.
    expect(minted.state.authors?.authors[id]).toEqual({ id, name: 'Ana Ruiz', slug: 'ana-ruiz-2', retired: false });
    // A name with no letters an address spells still gets one.
    expect(apply(s, [create(B, '株式会社')]).authors?.authors[B].slug).toBe('author');
    // A name that would be a reserved device name on Windows is numbered past it, so the directory always reads back.
    const con = apply(s, [create(B, 'Con')]);
    expect(con.authors?.authors[B].slug).toBe('con-2');
    expect(authorsDocProblem(con.authors)).toBeNull();
    // Each create without an ID makes another.
    const twice = applyOperations(r.state, [
      { type: 'author.create', name: 'Ben' },
      { type: 'author.create', name: 'Cy' }
    ]);
    expect(new Set(twice.results.map((x) => x.authorId)).size).toBe(2);
    // Nothing else in the project changes, and the state given is never changed.
    expect(s.authors).toBeUndefined();
    const { authors: _authors, ...rest } = r.state;
    expect(rest).toEqual(s);
  });

  it('refuse a taken ID or slug whatever its case, a portrait that is no library image, and an address browsers cannot open', () => {
    const s = apply(withLibrary(), [create(A, 'Ana Ruiz', { slug: 'ana' })]);
    expect(() => apply(s, [create(A, 'Again')])).toThrow(/already has an author au_aaaa1111/);
    expect(() => apply(s, [create(B, 'Ana Bell', { slug: 'ana' })])).toThrow(/already Ana Ruiz’s/);
    expect(() => apply(s, [create(B, 'Ben', { avatar: 'a_missing' })])).toThrow(/not in the library/);
    expect(() => apply(s, [create(B, 'Ben', { avatar: 'a_brochure' })])).toThrow(/is a document, not a picture/);
    expect(() => apply(s, [create(B, 'Ben', { url: 'ben.example' })])).toThrow(/needs https:\/\//);
    expect(() => apply(s, [create(B, 'Ben', { sameAs: ['https://user:pw@social.example/ben'] })])).toThrow(/user name and password/);
    expect(() => apply(s, [update(B, { name: 'Nobody' })])).toThrow(/no author au_bbbb2222/);
    expect(() => apply(s, [{ type: 'author.remove', authorId: B }])).toThrow(/no author au_bbbb2222/);
    expect(() => apply(s, [update(A, {})])).toThrow(/needs a field to change/);
    // Within one batch, what an earlier operation did counts: a portrait added first, a slug given up first.
    const batch = apply(s, [
      { type: 'asset.add', asset: image('a_cat', 'Cat') },
      update(A, { slug: 'ana-ruiz' }),
      create(B, 'Ana Bell', { slug: 'ana', avatar: 'a_cat' })
    ]);
    expect(Object.values(batch.authors!.authors).map((a) => [a.slug, a.avatar ?? null])).toEqual([
      ['ana-ruiz', null],
      ['ana', 'a_cat']
    ]);
    // Its own slug again is no clash; another author's is.
    expect(apply(s, [update(A, { slug: 'ana' })]).authors?.authors[A].slug).toBe('ana');
    expect(() => apply(batch, [update(A, { slug: 'ana' })])).toThrow(/already Ana Bell’s/);
  });

  it('change only the fields given, take one away with null or empty, retire and restore, and remove the last into no directory', () => {
    const s = apply(withLibrary(), [
      create(A, 'Ana Ruiz', {
        role: 'Editor',
        bio: 'Bio',
        avatar: 'a_ana',
        url: 'https://ana.example/',
        sameAs: ['https://social.example/@ana'],
        imported: { kind: 'wordpress', site: 'https://old.example', authorId: '7' }
      }),
      create(B, 'Ben Ong')
    ]);
    expect(s.authors?.authors[A].imported).toEqual({ kind: 'wordpress', site: 'https://old.example', authorId: '7' });
    const renamed = apply(s, [update(A, { name: 'Ana Ruiz-Bell', retired: true })]);
    expect(renamed.authors?.authors[A]).toEqual({ ...s.authors!.authors[A], name: 'Ana Ruiz-Bell', retired: true });
    expect(renamed.authors?.authors[B]).toEqual(s.authors?.authors[B]);
    const cleared = apply(renamed, [update(A, { role: '', bio: null, avatar: '', url: null, sameAs: [], imported: null, retired: false })]);
    expect(cleared.authors?.authors[A]).toEqual({ id: A, name: 'Ana Ruiz-Bell', slug: 'ana-ruiz', retired: false });
    const one = apply(cleared, [{ type: 'author.remove', authorId: B }]);
    expect(Object.keys(one.authors!.authors)).toEqual([A]);
    // Removing the last profile leaves no directory at all, as for a project that never had one.
    expect(apply(one, [{ type: 'author.remove', authorId: A }]).authors).toBeUndefined();
  });

  it('are the host’s alone in a live session: a guest of no role may create, change or remove a profile', () => {
    for (const role of ['collaborator', 'copy-editor', 'viewer'] as const) {
      for (const op of ['author.create', 'author.update', 'author.remove']) expect(canEditOperation(role, op), `${role} ${op}`).toBe(false);
      expect(checkEditBatch(role, { operations: [create(A, 'From a guest')] }).ok).toBe(false);
      expect(checkEditBatch(role, { operations: [update(A, { bio: 'From a guest' })] }).ok).toBe(false);
      expect(checkEditBatch(role, { operations: [{ type: 'author.remove', authorId: A }] }).ok).toBe(false);
    }
  });
});

describe('the author directory on disk', () => {
  const write = (dir: string, docs: Map<string, string>) => {
    for (const [path, text] of docs) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };

  it('is a canonical document of the site, written only while it holds a profile, and read back as it was', async () => {
    expect(isCanonicalPath(AUTHORS_FILE)).toBe(true);
    // A saved version holds it in its tree, and an export copies it, as the site settings.
    expect(snapshotPlace(AUTHORS_FILE)).toMatchObject({ kind: 'tree' });
    expect(isPrivateProjectFile('/p', join('/p', 'siteorigin', 'authors.json'))).toBe(false);
    expect(stateToDocs(withLibrary()).has(AUTHORS_FILE)).toBe(false);
    const s = apply(withLibrary(), [
      create(A, 'Ana Ruiz', {
        role: 'Editor',
        bio: 'Writes about glaze.\nAnd kilns.',
        avatar: 'a_ana',
        url: 'https://ana.example/',
        sameAs: ['https://social.example/@ana'],
        retired: true,
        imported: { kind: 'wordpress', site: 'https://old.example/blog', authorId: '7' }
      }),
      create(B, 'Ben')
    ]);
    const docs = stateToDocs(s);
    expect(JSON.parse(docs.get(AUTHORS_FILE)!)).toEqual(s.authors);
    const dir = temp('disk');
    write(dir, docs);
    expect((await readState(dir)).authors).toEqual(s.authors);
    // A directory in another format is seen before the project is read, like every other document.
    writeFileSync(join(dir, AUTHORS_FILE), JSON.stringify({ ...s.authors, schemaVersion: SCHEMA_VERSION + 1 }));
    expect(await foreignDocument(dir)).toEqual({ path: AUTHORS_FILE, version: SCHEMA_VERSION + 1 });
  });

  it('stops the read, naming the file, when the directory is damaged', async () => {
    const dir = temp('damaged');
    write(dir, stateToDocs(fresh()));
    const ana = { id: A, name: 'Ana', slug: 'ana', retired: false };
    const doc = (authors: Record<string, unknown>) => ({ schemaVersion: SCHEMA_VERSION, authors });
    for (const [stored, why] of [
      [[], /is not an author directory/],
      [doc({}), /has no author in it/],
      [doc({ [B]: ana }), /stored with the ID au_aaaa1111/],
      [doc({ [A]: ana, [B]: { ...ana, id: B } }), /two authors with the slug ana/],
      // A slug is spelled as an address is, so one in capitals is no slug at all.
      [doc({ [A]: { ...ana, slug: 'ANA' } }), /authors\.au_aaaa1111\.slug/],
      [doc({ [A]: { ...ana, slug: 'a/b' } }), /authors\.au_aaaa1111\.slug/],
      [doc({ [A]: { ...ana, name: '' } }), /authors\.au_aaaa1111\.name/],
      [doc({ [A]: { ...ana, retired: 'no' } }), /authors\.au_aaaa1111\.retired/],
      [doc({ [A]: { ...ana, url: 'not an address' } }), /authors\.au_aaaa1111\.url/],
      [doc({ [A]: { ...ana, sameAs: [] } }), /authors\.au_aaaa1111\.sameAs/],
      [doc({ [A]: { ...ana, sameAs: [''] } }), /authors\.au_aaaa1111\.sameAs\.0/],
      [doc({ [A]: { ...ana, url: '' } }), /authors\.au_aaaa1111\.url/],
      [doc({ [A]: { ...ana, imported: { kind: 'wordpress', site: 'https://editor:pw@old.example', authorId: '7' } } }), /imported\.site/],
      [doc({ [A]: { ...ana, role: '' } }), /An empty role is left out/],
      [doc({ [A]: { ...ana, password: 'hunter2' } }), /is not an author directory/],
      [doc({ [A]: { ...ana, imported: { kind: 'wordpress', site: 'https://old.example', authorId: '7', token: 'x' } } }), /imported/]
    ] as Array<[unknown, RegExp]>) {
      expect(authorsDocProblem(stored), JSON.stringify(stored)).toMatch(why);
      writeFileSync(join(dir, AUTHORS_FILE), JSON.stringify(stored));
      await expect(readState(dir)).rejects.toThrow(ProjectFormatError);
      await expect(readState(dir)).rejects.toThrow(/siteorigin\/authors\.json/);
    }
    expect(authorsDocProblem(doc({ [A]: ana }))).toBeNull();
    // Which image a portrait names is the project's to check, not the file's: a portrait gone from the library still opens.
    writeFileSync(join(dir, AUTHORS_FILE), JSON.stringify(doc({ [A]: { ...ana, avatar: 'a_gone' } })));
    expect((await readState(dir)).authors?.authors[A].avatar).toBe('a_gone');
  });
});

describe('the author directory in a project session', () => {
  async function session() {
    const dir = temp('session');
    const s = await ProjectSession.create(dir, withLibrary());
    return { dir, s };
  }
  const onDisk = (dir: string): AuthorsDoc | null =>
    existsSync(join(dir, AUTHORS_FILE)) ? JSON.parse(readFileSync(join(dir, AUTHORS_FILE), 'utf8')) : null;

  it('saves each change as a History step, survives reopening, and undoes back to no file at all', async () => {
    const { dir, s } = await session();
    expect(onDisk(dir)).toBeNull();
    expect((await s.apply({ operations: [create(A, 'Ana Ruiz', { avatar: 'a_ana' })] }, { label: 'Add author' })).ok).toBe(true);
    expect((await s.apply({ operations: [update(A, { role: 'Editor' })] }, { label: 'Edit author' })).ok).toBe(true);
    expect(onDisk(dir)?.authors[A]).toEqual({ id: A, name: 'Ana Ruiz', slug: 'ana-ruiz', avatar: 'a_ana', role: 'Editor', retired: false });
    await s.close();

    const again = await ProjectSession.open(dir, 'test');
    expect(again.state.authors?.authors[A].role).toBe('Editor');
    expect((await again.undo()).ok).toBe(true);
    expect(again.state.authors?.authors[A].role).toBeUndefined();
    expect((await again.undo()).ok).toBe(true);
    // The first profile made the file: undoing it removes the file, rather than keeping the directory that was there.
    expect(again.state.authors).toBeUndefined();
    expect(onDisk(dir)).toBeNull();
    expect((await again.redo()).ok).toBe(true);
    expect((await again.redo()).ok).toBe(true);
    expect(again.state.authors?.authors[A].role).toBe('Editor');
    expect(onDisk(dir)?.authors[A].avatar).toBe('a_ana');
    // Removing the last profile removes the file, and Undo writes it back.
    expect((await again.apply({ operations: [{ type: 'author.remove', authorId: A }] }, { label: 'Remove author' })).ok).toBe(true);
    expect(onDisk(dir)).toBeNull();
    expect((await again.undo()).ok).toBe(true);
    expect(onDisk(dir)?.authors[A].name).toBe('Ana Ruiz');
    await again.close();
  });

  it('sees a directory written outside the app', async () => {
    const { dir, s } = await session();
    writeFileSync(
      join(dir, AUTHORS_FILE),
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, authors: { [A]: { id: A, name: 'Written by hand', slug: 'hand', retired: false } } })
    );
    // An export's saved version waits for it to be read, rather than holding the project without it.
    expect(await s.captureExported('Exported')).toEqual({ changed: AUTHORS_FILE });
    expect((await s.reloadFromDisk()).ok).toBe(true);
    expect(s.state.authors?.authors[A].name).toBe('Written by hand');
    // And an edit outside the app of a directory the project already has.
    writeFileSync(
      join(dir, AUTHORS_FILE),
      JSON.stringify({ schemaVersion: SCHEMA_VERSION, authors: { [A]: { id: A, name: 'Edited by hand', slug: 'hand', retired: true } } })
    );
    expect(await s.captureExported('Exported')).toEqual({ changed: AUTHORS_FILE });
    expect((await s.reloadFromDisk()).ok).toBe(true);
    expect(s.state.authors?.authors[A]).toMatchObject({ name: 'Edited by hand', retired: true });
    await s.close();
  });

  it('is taken away by restoring a version saved before there was one, and brought back by undoing the restore', async () => {
    const { dir, s } = await session();
    const before = await s.saveVersion('No authors');
    expect(before.ok).toBe(true);
    expect((await s.apply({ operations: [create(A, 'Ana Ruiz', { avatar: 'a_ana' })] }, { label: 'Add author' })).ok).toBe(true);
    const after = await s.saveVersion('One author');
    expect(after.ok).toBe(true);
    expect(after.id).not.toBe(before.id);
    const review = (await s.reviewVersion(before.id!)).review!;
    expect(review.unchanged).toBe(false);
    expect((await s.restoreVersion(before.id!, review.revision)).ok).toBe(true);
    expect(s.state.authors).toBeUndefined();
    expect(onDisk(dir)).toBeNull();
    // The directory the restore replaced comes back with one Undo, and survives reopening.
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.authors?.authors[A]).toMatchObject({ name: 'Ana Ruiz', avatar: 'a_ana' });
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    expect(again.state.authors?.authors[A].avatar).toBe('a_ana');
    // Taken away again, a restore of the later version brings the directory back where the project has none.
    const none = (await again.reviewVersion(before.id!)).review!;
    expect(none.authors).toBe(true);
    expect(describeReview(none)).toContain('Replaces the site’s author profiles with the ones it saved');
    expect((await again.restoreVersion(before.id!, none.revision)).ok).toBe(true);
    expect(onDisk(dir)).toBeNull();
    const back = (await again.reviewVersion(after.id!)).review!;
    expect(back).toMatchObject({ authors: true, other: false, site: false });
    expect((await again.restoreVersion(after.id!, back.revision)).ok).toBe(true);
    expect(again.state.authors?.authors[A]).toMatchObject({ name: 'Ana Ruiz', avatar: 'a_ana' });
    expect(onDisk(dir)?.authors[A].name).toBe('Ana Ruiz');
    await again.close();
  });

  it('is changed by an AI run only as an author tool composed it (#4332), and never removed by one', async () => {
    const { dir, s } = await session();
    expect((await s.apply({ operations: [create(A, 'Ana Ruiz')] }, { label: 'Add author' })).ok).toBe(true);
    const granted = update(A, { role: 'Editor' });
    for (const [ops, authorWrite] of [
      [[create(B, 'Written by a model')], undefined],
      [[update(A, { bio: 'Rewritten by a model' })], undefined],
      [[{ type: 'author.remove', authorId: A }], undefined],
      [[{ type: 'site.update', name: 'Elsewhere' }, update(A, { role: 'Slipped in' })], undefined],
      // A grant covers exactly what it names: not another change, not one more, and never a removal.
      [[update(A, { role: 'Slipped in' })], { operations: [granted] }],
      [[granted, update(A, { bio: 'And more' })], { operations: [granted] }],
      [[{ type: 'author.remove', authorId: A }], { operations: [{ type: 'author.remove', authorId: A }] }],
      // Nor does it change where an author was imported from.
      [[update(A, { imported: null })], { operations: [update(A, { imported: null })] }]
    ] as Array<[EditOperation[], { operations: EditOperation[] } | undefined]>) {
      const r = await s.apply({ operations: ops }, { label: 'AI', source: 'ai', ...(authorWrite ? { authorWrite } : {}) });
      expect(r.ok).toBe(false);
      expect(r.error?.code).toBe('SCOPE_MISMATCH');
    }
    expect(s.state.authors?.authors[A]).toEqual({ id: A, name: 'Ana Ruiz', slug: 'ana-ruiz', retired: false });
    expect(s.state.site.name).toBe('Harbour Pottery');
    expect(Object.keys(onDisk(dir)!.authors)).toEqual([A]);
    // The change the tool composed lands, its keys in any order.
    const r = await s.apply(
      { operations: [{ role: 'Editor', authorId: A, type: 'author.update' } as EditOperation] },
      {
        label: 'AI',
        source: 'ai',
        authorWrite: { operations: [granted] }
      }
    );
    expect(r.ok).toBe(true);
    expect(s.state.authors?.authors[A].role).toBe('Editor');
    await s.close();
  });
});

describe('author portraits in the library', () => {
  const portraits = () =>
    apply(withLibrary(), [
      create(A, 'Ana Ruiz', { avatar: 'a_ana' }),
      create(B, 'Ben Ong', { avatar: 'a_ana', retired: true }),
      { type: 'site.update', identity: { kind: 'Organization', name: 'Harbour Pottery', logo: 'a_ana' } } as EditOperation
    ]);

  it('count as uses of the image, a retired author’s too, so the image cannot be removed while they show it', () => {
    const s = portraits();
    expect(assetUsages(s).a_ana).toBe(3);
    expect(assetUsages(withLibrary()).a_ana ?? 0).toBe(0);
    expect(() => apply(s, [{ type: 'asset.remove', assetId: 'a_ana' }])).toThrow(/used 3 times/);
    // With every portrait and the logo taken away, the image goes, in the same batch.
    const gone = apply(s, [
      update(A, { avatar: null }),
      update(B, { avatar: null }),
      { type: 'site.update', identity: { logo: null } } as EditOperation,
      { type: 'asset.remove', assetId: 'a_ana' }
    ]);
    expect(gone.assets.assets.a_ana).toBeUndefined();
    expect(Object.values(gone.authors!.authors).some((a) => a.avatar)).toBe(false);
    // One portrait is one use.
    const once = apply(withLibrary(), [create(A, 'Ana Ruiz', { avatar: 'a_ben' })]);
    expect(assetUsages(once).a_ben).toBe(1);
    expect(() => apply(once, [{ type: 'asset.remove', assetId: 'a_ben' }])).toThrow(/used 1 time\b/);
  });

  it('are listed where the image is used, each by its author, and replaced everywhere or in one place', () => {
    const s = portraits();
    const targets = imageUses(s, 'a_ana').map((u) => u.target);
    expect(targets).toContainEqual({ kind: 'authorAvatar', authorId: A });
    expect(targets).toContainEqual({ kind: 'authorAvatar', authorId: B });
    expect(useKey({ kind: 'authorAvatar', authorId: A })).toBe(JSON.stringify(['authorAvatar', A]));
    expect(assetPlaces(s, 'a_ana').filter((p) => p.key.startsWith('author/'))).toEqual([
      { key: `author/${A}`, where: 'the author "Ana Ruiz"', what: 'their portrait', count: 1 },
      { key: `author/${B}`, where: 'the author "Ben Ong"', what: 'their portrait', count: 1 }
    ]);
    expect(imageUseRows(s, 'a_ana').filter((r) => r.what === 'Author portrait')).toEqual([
      {
        key: JSON.stringify(['authorAvatar', A]),
        target: { kind: 'authorAvatar', authorId: A },
        icon: 'site',
        where: 'Ana Ruiz',
        what: 'Author portrait'
      },
      {
        key: JSON.stringify(['authorAvatar', B]),
        target: { kind: 'authorAvatar', authorId: B },
        icon: 'site',
        where: 'Ben Ong',
        what: 'Author portrait'
      }
    ]);
    // In one place: only Ana's portrait changes.
    const one = apply(s, [
      { type: 'asset.replace', assetId: 'a_ana', withAssetId: 'a_ben', uses: [{ kind: 'authorAvatar', authorId: A }] }
    ]);
    expect([one.authors?.authors[A].avatar, one.authors?.authors[B].avatar, one.site.identity?.logo]).toEqual(['a_ben', 'a_ana', 'a_ana']);
    expect(
      validateOperation({ type: 'asset.replace', assetId: 'a_ana', withAssetId: 'a_ben', uses: [{ kind: 'authorAvatar', authorId: 'x' }] })
        .ok
    ).toBe(false);
    // Both portraits chosen: both change, and the logo stays.
    const both = apply(s, [
      {
        type: 'asset.replace',
        assetId: 'a_ana',
        withAssetId: 'a_ben',
        uses: [
          { kind: 'authorAvatar', authorId: A },
          { kind: 'authorAvatar', authorId: B }
        ]
      }
    ]);
    expect([both.authors?.authors[A].avatar, both.authors?.authors[B].avatar, both.site.identity?.logo]).toEqual([
      'a_ben',
      'a_ben',
      'a_ana'
    ]);
    // A portrait that changed since it was chosen is not replaced, and nothing else is either.
    expect(() =>
      apply(s, [
        update(A, { avatar: null }),
        { type: 'asset.replace', assetId: 'a_ana', withAssetId: 'a_ben', uses: [{ kind: 'authorAvatar', authorId: A }] }
      ])
    ).toThrow(/Nothing was replaced/);
    // Everywhere: every portrait follows, and the old image can go in the same batch.
    const all = apply(s, [
      { type: 'asset.replace', assetId: 'a_ana', withAssetId: 'a_ben' },
      { type: 'asset.remove', assetId: 'a_ana' }
    ]);
    expect(Object.values(all.authors!.authors).map((a) => a.avatar)).toEqual(['a_ben', 'a_ben']);
    expect(all.assets.assets.a_ana).toBeUndefined();
    // An image a hand edit stored under an empty ID is no portrait the directory could read back: refused, not saved.
    const blank: ProjectState = { ...s, assets: { ...s.assets, assets: { ...s.assets.assets, '': image('', 'Unnamed') } } };
    for (const uses of [undefined, [{ kind: 'authorAvatar' as const, authorId: A }]])
      expect(() => apply(blank, [{ type: 'asset.replace', assetId: 'a_ana', withAssetId: '', ...(uses ? { uses } : {}) }])).toThrow(
        /portrait needs an image with an ID/
      );
  });

  it('are named by Project health when they show no picture', () => {
    const s = portraits();
    expect(validateState(s).filter((d) => d.site?.startsWith('author:'))).toEqual([]);
    // One whose image has gone from the library (an AI turn undone on its own that added it, a hand edit).
    const { a_ana: _gone, ...left } = s.assets.assets;
    expect(validateState({ ...s, assets: { ...s.assets, assets: left } }).filter((d) => d.site === `author:${B}`)).toEqual([
      expect.objectContaining({
        severity: 'error',
        code: 'ASSET_MISSING',
        message: expect.stringMatching(/Ben Ong: the author’s portrait names an image/)
      })
    ]);
    const broken: ProjectState = {
      ...s,
      authors: { ...s.authors!, authors: { ...s.authors!.authors, [A]: { ...s.authors!.authors[A], avatar: 'a_brochure' } } }
    };
    expect(validateState(broken).filter((d) => d.site === `author:${A}`)).toEqual([
      expect.objectContaining({
        severity: 'error',
        code: 'ASSET_NOT_IMAGE',
        message: expect.stringMatching(/Ana Ruiz: the author’s portrait is “Brochure”/)
      })
    ]);
  });
});

describe('the author directory beyond the editor', () => {
  it('reaches a publication, as its published posts credit it (#4327), and a live session’s guests, and a fresh site starts without it', () => {
    const s = apply(withLibrary(), [
      create(A, 'Ana Ruiz', { avatar: 'a_ana' }),
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', title: 'Open day', draft: false, authors: [{ authorId: A }] }
    ]);
    expect(publicationState(s).authors).toEqual(s.authors);
    const shared = liveSnapshot(
      { state: s, revision: 1, readOnly: false, aiBusy: false, runtime: 'starting', copyEditable: {}, shipped: {}, diagnostics: [] },
      []
    );
    expect(shared.state.authors).toEqual(s.authors);
    // A host path written into a profile is scrubbed from it, as from every other document.
    const pathed = apply(s, [update(A, { bio: 'Notes in /Users/ana/Clients/harbour/bio.txt' })]);
    const scrubbed = liveSnapshot(
      { state: pathed, revision: 1, readOnly: false, aiBusy: false, runtime: 'starting', copyEditable: {}, shipped: {}, diagnostics: [] },
      ['/Users/ana']
    );
    expect(JSON.stringify(scrubbed.state.authors)).not.toContain('/Users/ana');
    const copy = structuredClone(s);
    expect(startFreshSite(copy, 'Second Client')).toBeNull();
    expect(copy.authors).toBeUndefined();
  });

  it('are a client’s to write in Content mode, all but the record of where one was imported from', () => {
    const base = apply(withLibrary(), [create(A, 'Ana Ruiz')]);
    const s: ProjectState = { ...base, manifest: { ...base.manifest, editingMode: 'content' } };
    expect(
      contentModeRefusal(s, [create(B, 'Ben Ong', { avatar: 'a_ben' }), update(A, { bio: 'Writes about glaze.', slug: 'ana' })])
    ).toBeNull();
    expect(contentModeRefusal(s, [{ type: 'author.remove', authorId: A }])).toBeNull();
    const imported = { kind: 'wordpress', site: 'https://old.example', authorId: '7' };
    expect(contentModeRefusal(s, [create(B, 'Ben Ong', { imported })])).toMatchObject({ operationIndex: 0 });
    expect(contentModeRefusal(s, [update(A, { bio: 'Fine' }), update(A, { imported: null })])).toMatchObject({ operationIndex: 1 });
    // Who a collection's new posts are credited to is chosen with them (#4331); the collection's other settings are not.
    expect(contentModeRefusal(s, [{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: A }])).toBeNull();
    expect(contentModeRefusal(s, [{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: null }])).toBeNull();
    expect(
      contentModeRefusal(s, [{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: A, name: 'Journal' }])
    ).toMatchObject({ operationIndex: 0 });
    expect(contentModeRefusal(s, [{ type: 'collection.update', collectionId: 'posts', name: 'Journal' }])).toMatchObject({
      operationIndex: 0
    });
    expect(
      contentModeRefusal(s, [{ type: 'collection.update', collectionId: 'posts', defaultAuthorId: A, description: 'Notes.' }])
    ).toMatchObject({ operationIndex: 0 });
  });

  it('read their portrait as a field an image import can be checked against, and nothing else of theirs', () => {
    const s = apply(withLibrary(), [create(A, 'Ana Ruiz')]);
    expect(readFields(s, [update(A, { avatar: 'a_ben' })])).toEqual([{ found: true, value: { avatar: null } }]);
    const pictured = apply(s, [update(A, { avatar: 'a_ana' })]);
    expect(readFields(pictured, [update(A, { avatar: 'a_ben' })])).toEqual([{ found: true, value: { avatar: 'a_ana' } }]);
    expect(readFields(s, [update(B, { avatar: 'a_ben' })])).toEqual([{ found: false, what: 'author' }]);
    expect(readFields(s, [update(A, { avatar: 'a_ben', bio: 'Hi' })])).toBeNull();
    expect(readFields(s, [update(A, { bio: 'Hi' })])).toBeNull();
  });

  it('names in History the authors added, removed and changed', () => {
    const s = fresh();
    const was = apply(withLibrary(), [create(A, 'Ana Ruiz'), create(B, 'Ben Ong')]).authors!;
    const now = apply(withLibrary(), [create(A, 'Ana Ruiz', { role: 'Editor' }), create('au_cccc3333', 'Cy Park')]).authors!;
    expect(docChanges({ path: AUTHORS_FILE, before: was as never, after: now as never }, s)).toEqual([
      { owner: 'Ana Ruiz', property: 'Author profile', change: 'changed' },
      { owner: 'Authors', property: 'Author', change: 'added', after: 'Cy Park' },
      { owner: 'Authors', property: 'Author', change: 'removed', before: 'Ben Ong' }
    ]);
    // A profile stored with its fields in another order is the same profile.
    const reordered = { ...was, authors: { ...was.authors, [B]: { retired: false, slug: 'ben-ong', name: 'Ben Ong', id: B } } };
    expect(docChanges({ path: AUTHORS_FILE, before: was as never, after: reordered as never }, s)).toEqual([
      { owner: 'Authors', property: 'Author directory', change: 'changed' }
    ]);
  });
});
