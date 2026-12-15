/**
 * The starter's own collection entries in the sample content review (#6443): each one the website would still publish as
 * the kit wrote it, by a page of its own or by the files its fields keep, and none once it is changed, drafted or gone.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AssetRecord, Collection, EntryDoc, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { sampleAssetId } from '@engine/theme-content';
import { carryOver } from '@engine/redesign';
import { publicationState } from '@engine/publication-state';
import { publishedGalleryFiles } from '@engine/published-files';
import { applyOperations } from '@pipeline/apply';
import { validateState, type Diagnostic } from '@pipeline/validate';
import { isSampleFinding, keptSampleKey, samplePlace, withoutKeptSamples } from '@pipeline/sample-content';
import { starterEntryMarks } from '@shared/starter-entries';
import { diagnosticHandoff } from '@shared/seoHandoff';
import { ProjectSession } from '../../src/main/project/session';
import { destinationForDiagnostic } from '../../src/renderer/src/lib/destinations';
import { sampleInventory } from '../../src/renderer/src/lib/sample-review';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const run = (s: ProjectState, ...ops: unknown[]) => applyOperations(s, ops as EditOperation[]).state;
const journal = (images = true) => createStarterState('journal', 'Kitchen notes', images);
const posts = (s: ProjectState): EntryDoc[] => Object.values(s.collections.journal.entries);
const entries = (s: ProjectState): Diagnostic[] => validateState(s).filter((d) => d.code === 'SAMPLE_STARTER_ENTRY');
const named = (s: ProjectState) => entries(s).map((d) => d.sample!.words);
const post = (s: ProjectState, title: string) => posts(s).find((e) => e.title === title)!;
const KITCHEN = 'Three questions to ask before you plan a kitchen';

const image = (id: string, file = `static/assets/${id}.webp`): AssetRecord =>
  ({ id, name: id, kind: 'image', file, mime: 'image/webp', width: 800, height: 600, bytes: 10, hash: id, createdAt: '' }) as AssetRecord;

describe('the starter’s entries with a page of their own', () => {
  it('names each once, by its collection and title, and leads to the entry itself', () => {
    const s = journal();
    const found = entries(s);
    expect(found).toHaveLength(3);
    expect(named(s)).toEqual(expect.arrayContaining(posts(s).map((e) => e.title)));
    const kitchen = found.find((d) => d.sample!.words === KITCHEN)!;
    expect(kitchen).toMatchObject({ severity: 'warning', owner: { kind: 'entry', id: post(s, KITCHEN).id }, sample: { what: 'Post' } });
    expect(kitchen.message).toBe(
      `Journal: “${KITCHEN}” is still a sample post from the starter. Write your own, delete it or move it to drafts, or keep it as it is.`
    );
    expect(samplePlace(kitchen)).toEqual({ kind: 'entry', collectionId: 'journal', entryId: kitchen.owner!.id });
    expect(destinationForDiagnostic(s, kitchen)).toEqual({
      kind: 'entry',
      collectionId: 'journal',
      entryId: kitchen.owner!.id,
      field: 'title'
    });
    expect(diagnosticHandoff(s, kitchen)).toBeNull();
  });

  it('lists them together under their collection, apart from its layout', () => {
    const s = journal();
    const areas = sampleInventory(s, validateState(s).filter(isSampleFinding));
    const area = areas.find((a) => a.kind === 'collection')!;
    expect(area).toMatchObject({ key: 'collection:journal', name: 'Journal', count: 3 });
    expect(area.sections.flatMap((x) => x.items.map((it) => [it.what, it.words]))).toEqual(named(s).map((w) => ['Post', w]));
  });

  it('keeps one without another, and keeping everything else keeps none of them', () => {
    const s = journal();
    const all = validateState(s);
    const others = new Set(all.filter((d) => isSampleFinding(d) && d.code !== 'SAMPLE_STARTER_ENTRY').map(keptSampleKey));
    const left = withoutKeptSamples(all, others, new Set()).filter(isSampleFinding);
    expect(left.map((d) => d.code)).toEqual(['SAMPLE_STARTER_ENTRY', 'SAMPLE_STARTER_ENTRY', 'SAMPLE_STARTER_ENTRY']);
    const one = new Set([...others, keptSampleKey(left[0])]);
    expect(withoutKeptSamples(all, one, new Set()).filter(isSampleFinding)).toEqual(left.slice(1));
  });

  it('says nothing of a draft, a scheduled, a deleted or a changed one, nor of one the author wrote', () => {
    const s = journal();
    const [a, b, c] = posts(s);
    const at = (e: EntryDoc) => ({ collectionId: 'journal', entryId: e.id });
    const draft = run(s, { type: 'entry.update', ...at(a), draft: true });
    expect(named(draft)).not.toContain(a.title);
    expect(named(draft)).toHaveLength(2);
    // Back from drafts it is the sample it was.
    expect(named(run(draft, { type: 'entry.update', ...at(a), draft: false }))).toHaveLength(3);
    expect(named(run(s, { type: 'entry.update', ...at(a), publishAt: '2999-01-01T00:00:00.000Z' }))).not.toContain(a.title);
    const removed = run(s, { type: 'entry.remove', ...at(b) });
    expect(named(removed)).toHaveLength(2);
    // Brought back by a saved version, which leaves the manifest as it is, it is the starter's again.
    expect(named({ ...s, manifest: removed.manifest })).toHaveLength(3);
    expect(named(run(s, { type: 'entry.update', ...at(c), title: 'Our first job' }))).toHaveLength(2);
    expect(named(run(s, { type: 'entry.update', ...at(c), body: 'Our own words.' }))).toHaveLength(2);
    expect(named(run(s, { type: 'entry.create', collectionId: 'journal', title: 'Mine', draft: false }))).not.toContain('Mine');
    // Copied into a site no kit made, the same words are the author's.
    const own = structuredClone(s);
    delete own.manifest.starterEntries;
    expect(named(own)).toEqual([]);
  });

  it('still names one dated or filed again, whose words are the starter’s', () => {
    const s = journal();
    const [a] = posts(s);
    const again = run(s, {
      type: 'entry.update',
      collectionId: 'journal',
      entryId: a.id,
      publishedAt: '2026-01-02',
      slug: 'another-address',
      terms: { categories: [], tags: [] }
    });
    expect(a.terms?.categories?.length).toBeGreaterThan(0);
    expect(again.collections.journal.entries[a.id].terms?.categories ?? []).toEqual([]);
    expect(named(again)).toHaveLength(3);
  });
});

describe('an entry rewritten by a change made elsewhere', () => {
  const photo = sampleAssetId('foundation', 'kitchen');

  it('stays named, and kept, when its picture is replaced everywhere, and not when its own is changed', () => {
    const s = journal();
    s.assets.assets.a_mine = image('a_mine');
    const kitchen = post(s, KITCHEN);
    expect(kitchen.featuredImage).toBe(photo);
    const before = entries(s).find((d) => d.owner!.id === kitchen.id)!;
    const everywhere = run(s, { type: 'asset.replace', assetId: photo, withAssetId: 'a_mine' });
    expect(post(everywhere, KITCHEN).featuredImage).toBe('a_mine');
    const after = entries(everywhere).find((d) => d.owner!.id === kitchen.id)!;
    expect(keptSampleKey(after)).toBe(keptSampleKey(before));
    // A saved version from before it brings the entry back as it was, and leaves the manifest as it is now.
    expect(named({ ...s, manifest: everywhere.manifest })).toHaveLength(3);
    const own = { type: 'entry.update', collectionId: 'journal', entryId: kitchen.id, featuredImage: 'a_mine' };
    expect(named(run(s, own))).not.toContain(KITCHEN);
    // Edited itself in the same change, it is the author's whatever else rewrites it.
    expect(named(run(s, { ...own, title: 'Ours' }, { type: 'asset.replace', assetId: photo, withAssetId: 'a_mine' }))).not.toContain(
      'Ours'
    );
    expect(named(run(s, { type: 'asset.replace', assetId: photo, withAssetId: 'a_mine' }, { ...own, title: 'Ours' }))).not.toContain(
      'Ours'
    );
    // One the author had changed is never taken for the starter's by a later change.
    const ours = run(s, { type: 'entry.update', collectionId: 'journal', entryId: kitchen.id, title: 'Ours' });
    expect(named(run(ours, { type: 'asset.replace', assetId: photo, withAssetId: 'a_mine' }))).not.toContain('Ours');
  });

  it('stays named in a saved version restored after the change that rewrote it was undone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'so-starter-entries-'));
    dirs.push(dir);
    const start = journal();
    start.assets.assets.a_mine = { ...start.assets.assets[photo], id: 'a_mine' };
    const session = await ProjectSession.create(dir, start);
    const operations: EditOperation[] = [{ type: 'asset.replace', assetId: photo, withAssetId: 'a_mine' }];
    expect(await session.apply({ operations }, { label: 'Replace everywhere' })).toMatchObject({ ok: true });
    const saved = await session.saveVersion('With our kitchen');
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    expect(await session.undo()).toMatchObject({ ok: true });
    expect(post(session.state, KITCHEN).featuredImage).toBe(photo);
    expect(named(session.state)).toHaveLength(3);
    const restored = await session.restoreVersion(saved.id!, session.revision);
    expect(restored, JSON.stringify(restored)).toMatchObject({ ok: true });
    expect(post(session.state, KITCHEN).featuredImage).toBe('a_mine');
    expect(named(session.state)).toHaveLength(3);
  });

  it('leaves the marks as they are when a change rewrites no entry', () => {
    const s = journal();
    const after = run(s, { type: 'site.update', patch: { name: 'Another name' } });
    expect(after.manifest.starterEntries).toBe(s.manifest.starterEntries);
  });

  it('is still the starter’s in a redesign that carries it, and in a publication', () => {
    const from = journal();
    const [a, b] = posts(from);
    const edited = run(from, { type: 'entry.update', collectionId: 'journal', entryId: a.id, title: 'Ours' });
    const to = journal(false);
    carryOver(to, edited, () => new Set());
    expect(named(to).sort()).toEqual(
      posts(edited)
        .filter((e) => e.id !== a.id)
        .map((e) => e.title)
        .sort()
    );
    // One deleted from the old site says nothing of the new kit's own entry of that ID.
    const emptied = structuredClone(from);
    delete emptied.collections.journal;
    const fresh = journal(false);
    const [first] = posts(fresh);
    emptied.manifest = { ...emptied.manifest, starterEntries: { [first.id]: ['another kit’s'] } };
    carryOver(fresh, emptied, () => new Set());
    expect(named(fresh)).toHaveLength(3);
    const published = publicationState(run(edited, { type: 'entry.update', collectionId: 'journal', entryId: b.id, draft: true }));
    expect(named(published)).toHaveLength(1);
    expect(Object.keys(published.manifest.starterEntries!)).not.toContain(b.id);
  });
});

/** A site whose kit made three projects listed nowhere, with no pages, each with a list of works in pictures. */
function projects(): ProjectState {
  let s = run(createStarterState('business', 'Alex Rowan', false), {
    type: 'collection.create',
    collectionId: 'projects',
    name: 'Selected work',
    singularName: 'Project',
    kind: 'structured',
    pages: { detail: false, archive: false },
    addToNavigation: false,
    fields: {
      client: { type: 'string', label: 'Client', default: '' },
      works: {
        type: 'list',
        label: 'Works',
        itemLabel: 'Work',
        fields: {
          picture: { type: 'image', label: 'Picture', default: { assetId: null, alt: '' } },
          caption: { type: 'string', label: 'Caption', default: '' }
        },
        default: []
      }
    }
  });
  s = structuredClone(s);
  for (const id of ['a_one', 'a_two'])
    s.assets.assets[id] = { ...image(id), variants: [{ width: 400, file: `static/assets/${id}-400.webp` }] };
  const work = (id: string) => [{ id: 'i_1', picture: { assetId: id, alt: 'A print' }, caption: 'A print' }];
  const add = (entryId: string, title: string, values: unknown) => ({
    type: 'entry.create',
    collectionId: 'projects',
    entryId,
    title,
    draft: false,
    values
  });
  s = run(
    s,
    add('en_saltmarsh1', 'Saltmarsh Press', { client: 'Saltmarsh', works: work('a_one') }),
    add('en_harbour01', 'Harbour Trust', { client: 'Harbour', works: work('a_two') }),
    add('en_wordsonly', 'Words alone', { client: 'Nobody' })
  );
  return { ...s, manifest: { ...s.manifest, starterEntries: starterEntryMarks(s) } };
}

describe('the starter’s entries with no page of their own', () => {
  it('names one only while its files go out with the website', () => {
    const s = projects();
    expect(publishedGalleryFiles(s).size).toBe(4);
    expect(named(s).sort()).toEqual(['Harbour Trust', 'Saltmarsh Press']);
    const found = entries(s).find((d) => d.sample!.words === 'Saltmarsh Press')!;
    expect(found.message).toBe(
      'Selected work: “Saltmarsh Press” is still a sample project from the starter, and the website includes its files though it has no page of its own. Write your own, delete it or move it to drafts, or keep it as it is.'
    );
    const draft = run(s, { type: 'entry.update', collectionId: 'projects', entryId: 'en_saltmarsh1', draft: true });
    expect(publishedGalleryFiles(draft).size).toBe(2);
    expect(named(draft)).toEqual(['Harbour Trust']);
  });

  it('names the rest when a picture’s record is damaged', () => {
    const s = structuredClone(projects());
    (s.assets.assets.a_one as unknown as { variants: unknown }).variants = { broken: true };
    expect(named(s).sort()).toEqual(['Harbour Trust', 'Saltmarsh Press']);
  });

  it('stays named when the collection’s fields change, and not when its own rows do', () => {
    const s = projects();
    const fields = structuredClone((s.collections.projects as Collection).settings.fields) as Record<string, { fields: object }>;
    delete fields.client;
    Object.assign(fields.works.fields, { medium: { type: 'string', label: 'Medium', default: 'Ink' } });
    const reshaped = run(s, { type: 'collection.update', collectionId: 'projects', fields });
    expect(reshaped.collections.projects.entries.en_saltmarsh1).not.toEqual(s.collections.projects.entries.en_saltmarsh1);
    expect(named(reshaped).sort()).toEqual(['Harbour Trust', 'Saltmarsh Press']);
    const own = run(s, {
      type: 'entry.update',
      collectionId: 'projects',
      entryId: 'en_saltmarsh1',
      values: { works: [{ id: 'i_1', picture: { assetId: 'a_two', alt: 'Mine' }, caption: 'Mine' }] }
    });
    expect(named(own)).toEqual(['Harbour Trust']);
  });
});
