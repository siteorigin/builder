/**
 * The starter's own collection entries in the sample content review (#6443): each one the website would still publish with
 * any of what the kit wrote (#6931), by a page of its own or by the files its fields keep, and none once it is the
 * author's, drafted or gone.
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
import { destinationForDiagnostic, sampleFieldDestination } from '../../src/renderer/src/lib/destinations';
import { sampleInventory } from '../../src/renderer/src/lib/sample-review';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const run = (s: ProjectState, ...ops: unknown[]) => applyOperations(s, ops as EditOperation[]).state;
const journal = (images = true) => createStarterState('journal', 'Kitchen notes', images);
const posts = (s: ProjectState): EntryDoc[] => Object.values(s.collections.journal.entries);
const entries = (s: ProjectState): Diagnostic[] => validateState(s).filter((d) => d.code === 'SAMPLE_STARTER_ENTRY');
const named = (s: ProjectState) => entries(s).map((d) => d.sample!.words);
const post = (s: ProjectState, title: string) => posts(s).find((e) => e.title === title)!;
/** The fields named as still the starter's in the entry of that title; none for one named whole or not at all. */
const left = (s: ProjectState, title: string) =>
  entries(s)
    .find((d) => d.sample!.words === title)
    ?.sample!.fields?.map((f) => f.label);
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

  it('says nothing of a draft, a scheduled or a deleted one, nor of one the author wrote', () => {
    const s = journal();
    const [a, b] = posts(s);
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
    // Edited itself, before, after or in the same change, it is the author's whatever else rewrites it.
    const own = { type: 'entry.update', collectionId: 'journal', entryId: kitchen.id, title: 'Ours', excerpt: 'Ours.', body: 'Our words.' };
    const swap = { type: 'asset.replace', assetId: photo, withAssetId: 'a_mine' };
    // Rewritten elsewhere and then edited, what is left is told by what the kit wrote.
    expect(left(run(everywhere, { ...own, excerpt: undefined, body: undefined }), 'Ours')).toEqual(['Excerpt', 'Text']);
    expect(named(run(s, { ...own, featuredImage: 'a_mine' }, swap))).not.toContain('Ours');
    for (const state of [run(s, own, swap), run(s, swap, own), run(run(s, own), swap), run(run(s, swap), own)])
      expect(named(state)).not.toContain('Ours');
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
        .map((e) => e.title)
        .sort()
    );
    expect(left(to, 'Ours')).toEqual(left(edited, 'Ours'));
    // One deleted from the old site says nothing of the new kit's own entry of that ID.
    const emptied = structuredClone(from);
    delete emptied.collections.journal;
    const fresh = journal(false);
    const [first] = posts(fresh);
    emptied.manifest = { ...emptied.manifest, starterEntries: { [first.id]: { whole: ['another kit’s'], pieces: [] } } };
    carryOver(fresh, emptied, () => new Set());
    expect(named(fresh)).toHaveLength(3);
    const published = publicationState(run(edited, { type: 'entry.update', collectionId: 'journal', entryId: b.id, draft: true }));
    expect(named(published)).toHaveLength(2);
    expect(left(published, 'Ours')).toEqual(left(edited, 'Ours'));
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

const CREDIT = 'Made for Kettle & Fold, a fictional bakery. It is the example on all three services.';
const SCOPE = 'Interviews with your team and, where you can arrange it, your customers; and one written page of positioning.';
const PHOTO = sampleAssetId('foundation', 'kitchen');

/** A site whose kit made a service most of whose words are in its collection's own fields, as Form & Signal's are. */
function services(): ProjectState {
  const base = createStarterState('business', 'Alex Rowan', true);
  base.assets.assets.a_mine = image('a_mine');
  const text = (label: string, over = {}) => ({ type: 'string', label, default: '', ...over });
  const s = run(
    base,
    {
      type: 'collection.create',
      collectionId: 'offers',
      name: 'Offers',
      singularName: 'Offer',
      kind: 'editorial',
      addToNavigation: false,
      fields: {
        scope: text('Scope', { multiline: true }),
        deliverables: { type: 'richtext', label: 'What you receive', default: [] },
        timescale: text('Timescale'),
        year: { type: 'number', label: 'Year', default: 0 },
        tone: text('Tone', { default: 'Plain' }),
        sampleImage: { type: 'image', label: 'Example: its picture', default: { assetId: null, alt: '' } },
        sampleCredit: text('Example: whose it is'),
        questions: {
          type: 'list',
          label: 'Questions',
          itemLabel: 'Question',
          titleField: 'ask',
          fields: { ask: text('Question'), answer: text('Answer') },
          default: []
        }
      }
    },
    {
      type: 'entry.create',
      collectionId: 'offers',
      entryId: 'en_strategy1',
      title: 'Brand strategy',
      excerpt: 'Who you are for, what you offer and how you sound, on one page.',
      draft: false,
      body: '## Listening first\n\nWe interview the people who know the organisation best, and the people it is for.',
      values: {
        scope: SCOPE,
        deliverables: '- A one-page positioning: audience, offer and difference\n- A voice guide',
        timescale: 'Usually four to six weeks.',
        year: 2026,
        tone: 'Plain',
        sampleImage: { assetId: PHOTO, alt: 'A long kitchen table laid for eight people' },
        sampleCredit: CREDIT,
        questions: [
          { id: 'i_one', ask: 'Can you work with the name that we already have?', answer: 'Yes.' },
          { id: 'i_two', ask: 'Who comes?', answer: 'Two of us, for a day, at a table with whoever decides.' }
        ]
      }
    }
  );
  return { ...s, manifest: { ...s.manifest, starterEntries: starterEntryMarks(s) } };
}
const offer = { collectionId: 'offers', entryId: 'en_strategy1' };
const write = (s: ProjectState, patch: object) => run(s, { type: 'entry.update', ...offer, ...patch });
const OURS = { title: 'Tune-ups', excerpt: 'A yearly check of your bike.', body: 'We look at the brakes and the gears.' };
const offered = (s: ProjectState) => entries(s).filter((d) => d.owner!.id === offer.entryId);

describe('an entry written over in part (#6931)', () => {
  it('stays named, by its own title and each field still the starter’s, the telling ones first', () => {
    const s = services();
    expect(offered(s)).toHaveLength(1);
    expect(offered(s)[0].sample).toEqual({ what: 'Offer', words: 'Brand strategy' });
    const [found, ...more] = offered(write(s, OURS));
    expect(more).toEqual([]);
    expect(found.message).toBe(
      'Offers: “Tune-ups” still has the starter’s sample content in Scope, What you receive, Example: its picture, Example: whose it is, Questions, Timescale and Year. Replace that with your own, or keep it as it is.'
    );
    expect(found.sample).toMatchObject({ what: 'Offer', words: 'Tune-ups' });
  });

  it('stays named when one field alone is changed', () => {
    const s = services();
    const fields = ['Excerpt', 'Scope', 'What you receive', 'Example: its picture', 'Example: whose it is', 'Questions', 'Text'];
    expect(left(write(s, { title: 'Tune-ups' }), 'Tune-ups')).toEqual([...fields, 'Timescale', 'Year']);
    expect(left(write(s, { values: { timescale: 'A morning.' } }), 'Brand strategy')).toEqual([...fields, 'Title', 'Year']);
    const journals = journal();
    const kitchen = post(journals, KITCHEN);
    const at = { type: 'entry.update', collectionId: 'journal', entryId: kitchen.id };
    expect(left(run(journals, { ...at, title: 'Our first job' }), 'Our first job')).toEqual(['Excerpt', 'Featured image', 'Text']);
    expect(left(run(journals, { ...at, body: 'Our own words.' }), KITCHEN)).toEqual(['Title', 'Excerpt', 'Featured image']);
    journals.assets.assets.a_mine = image('a_mine');
    expect(left(run(journals, { ...at, featuredImage: 'a_mine' }), KITCHEN)).toEqual(['Title', 'Excerpt', 'Text']);
  });

  it('leads to each field that is left, at the words or the picture there', () => {
    const s = write(services(), { title: 'Tune-ups' });
    const [found] = offered(s);
    const at = Object.fromEntries(found.sample!.fields!.map((f) => [f.label, f.at]));
    expect(at).toEqual({
      Excerpt: { field: 'excerpt' },
      Scope: { field: 'body', value: 'scope' },
      'What you receive': { field: 'body', value: 'deliverables' },
      'Example: its picture': { field: 'body', value: 'sampleImage', control: 'replace' },
      'Example: whose it is': { field: 'body', value: 'sampleCredit' },
      // A question any answer can follow tells nothing: the answer does.
      Questions: { field: 'body', value: 'questions', row: { id: 'i_two', cell: 'answer' } },
      Text: {
        field: 'body',
        text: { block: 1, words: 'We interview the people who know the organisation best, and the people it is for.' }
      },
      Timescale: { field: 'body', value: 'timescale' },
      Year: { field: 'body', value: 'year' }
    });
    expect(destinationForDiagnostic(s, found)).toEqual({ kind: 'entry', ...offer, field: 'excerpt' });
    for (const place of Object.values(at)) expect(sampleFieldDestination(s, offer, place)).toEqual({ kind: 'entry', ...offer, ...place });
    expect(sampleFieldDestination(s, { ...offer, entryId: 'en_gone' }, at.Scope)).toBeNull();
  });

  it('goes once the last of the starter’s words and pictures is replaced or cleared, whatever short values match', () => {
    let s = write(services(), OURS);
    const steps: Array<[string, unknown]> = [
      ['Scope', { scope: 'Brakes, gears and tyres.' }],
      ['What you receive', { deliverables: [] }],
      ['Example: its picture', { sampleImage: { assetId: null, alt: '' } }],
      ['Questions', { questions: [] }]
    ];
    for (const [label, values] of steps) {
      expect(left(s, 'Tune-ups')).toContain(label);
      s = write(s, { values });
      expect(left(s, 'Tune-ups')).not.toContain(label);
    }
    expect(left(s, 'Tune-ups')).toEqual(['Example: whose it is', 'Timescale', 'Year']);
    expect(offered(write(s, { values: { sampleCredit: null } }))).toEqual([]);
    // Put back, it is the starter's again.
    expect(left(write(write(s, { values: { sampleCredit: null } }), { values: { sampleCredit: CREDIT } }), 'Tune-ups')).toHaveLength(3);
  });

  it('knows the starter’s words moved, or formatted, in a text otherwise rewritten', () => {
    const emptied = { values: { scope: '', deliverables: [], sampleImage: null, sampleCredit: '', questions: [] } };
    const s = write(write(services(), OURS), emptied);
    expect(offered(s)).toEqual([]);
    const kept = 'We **interview** the people who know the organisation best, and the people it is for.';
    expect(left(write(s, { body: `Ours.\n\n- One\n- ${kept}` }), 'Tune-ups')?.[0]).toBe('Text');
    // A short heading of the starter's beside the author's own text is nobody's.
    expect(offered(write(s, { body: '## Listening first\n\nOur own words, and quite a few of them at that.' }))).toEqual([]);
    expect(
      left(
        write(s, {
          values: {
            scope: 'Ours.',
            questions: [{ id: 'i_new', ask: 'Ours?', answer: 'Two of us, for a day, at a table with whoever decides.' }]
          }
        }),
        'Tune-ups'
      )?.[0]
    ).toBe('Questions');
  });

  it('names the alt text of the starter’s photo left on the author’s picture, and no picture of theirs', () => {
    const bare = { scope: '', deliverables: [], sampleCredit: '', questions: [], timescale: '', year: null };
    const s = write(write(services(), OURS), {
      values: { ...bare, sampleImage: { assetId: 'a_mine', alt: 'A long kitchen table laid for eight people' } }
    });
    expect(offered(s)[0].sample!.fields).toEqual([
      { label: 'Example: its picture alt text', at: { field: 'body', value: 'sampleImage', control: 'alt' } }
    ]);
    expect(offered(write(s, { values: { sampleImage: { assetId: 'a_mine', alt: 'Our workshop' } } }))).toEqual([]);
    // A photo whose file the author replaced is theirs, under the ID it had.
    const photo = write(write(services(), OURS), { values: bare });
    expect(left(photo, 'Tune-ups')).toEqual(['Example: its picture']);
    const relinked = structuredClone(photo);
    relinked.assets.assets[PHOTO].originalName = 'our-workshop.jpg';
    relinked.collections.offers.entries.en_strategy1.values.sampleImage = { assetId: PHOTO, alt: 'Our workshop' };
    expect(offered(relinked)).toEqual([]);
  });

  /** The service with its own words throughout, but for `values`. */
  const only = (s: ProjectState, values: object) =>
    write(write(s, OURS), { values: { scope: '', deliverables: [], sampleImage: null, sampleCredit: '', questions: [], ...values } });

  it('keeps each line of a text of several, and only in the field the starter wrote it in', () => {
    const s = services();
    const second = 'A review of everything that exists already, in print and on screen.';
    s.collections.offers.entries.en_strategy1.values.scope = `${SCOPE}\n\n${second}`;
    s.manifest.starterEntries = starterEntryMarks(s);
    expect(left(only(s, { scope: `Brakes and gears.\n${second}` }), 'Tune-ups')).toEqual(['Scope', 'Timescale', 'Year']);
    expect(offered(only(s, { scope: 'Brakes and gears.', sampleCredit: second }))).toEqual([]);
    // Six words are the starter's own; five are anyone's.
    s.collections.offers.entries.en_strategy1.values.scope = 'One two three four five six\nOne two three four five';
    s.manifest.starterEntries = starterEntryMarks(s);
    expect(offered(only(s, { scope: 'Ours.\nOne two three four five six' }))).toHaveLength(1);
    expect(offered(only(s, { scope: 'Ours.\nOne two three four five' }))).toEqual([]);
    // A short line left beside the author's own is not listed with what is.
    expect(left(only(s, { scope: 'Ours.\nOne two three four five', sampleCredit: CREDIT }), 'Tune-ups')).not.toContain('Scope');
  });

  it('counts short lines together while the starter’s text is whole, however it is broken', () => {
    const s = services();
    const lines = ['Independent design for local businesses', 'Working across print and packaging'];
    s.collections.offers.entries.en_strategy1.values.scope = lines.join('\n');
    s.manifest.starterEntries = starterEntryMarks(s);
    expect(left(only(s, { scope: lines.join('\n') }), 'Tune-ups')).toEqual(['Scope', 'Timescale', 'Year']);
    expect(left(only(s, { scope: lines.join(' ') }), 'Tune-ups')).toEqual(['Scope', 'Timescale', 'Year']);
    expect(offered(only(s, { scope: `Ours.\n${lines[1]}` }))).toEqual([]);
    // Short lines left of a longer text are no more the starter's than any short value, and nor are those of two rows.
    const short = ['Four to six weeks', 'Since the year 2026'];
    const entry = s.collections.offers.entries.en_strategy1;
    entry.values.scope = [...short, 'We work with your team from start to finish.'].join('\n');
    entry.values.questions = short.map((answer, i) => ({ id: `i_${i}`, ask: 'When?', answer }));
    entry.values.deliverables = short.map((text) => ({ type: 'p', spans: [{ text }] })) as never;
    s.manifest.starterEntries = starterEntryMarks(s);
    const { questions, deliverables } = entry.values;
    expect(offered(only(s, { scope: short.join('\n'), questions, deliverables }))).toEqual([]);
  });

  it('reads a list’s cell line by line too, and leaves out a question any answer can follow', () => {
    const s = services();
    const [ask, answer] = ['Can you work with the brand we already have?', 'Two of us, for a day, at your table.'];
    const cell = (label: string) => ({ type: 'string', label, multiline: true });
    Object.assign(s.collections.offers.settings.fields!.questions, { fields: { ask: cell('Question'), answer: cell('Answer') } });
    const entry = s.collections.offers.entries.en_strategy1;
    entry.values.questions = [{ id: 'i_one', ask, answer: `${answer}\nMore.` }];
    s.manifest.starterEntries = starterEntryMarks(s);
    const asked = (row: object) => only(s, { timescale: '', year: null, questions: [{ id: 'i_one', ask, answer: 'Yes.', ...row }] });
    expect(left(asked({ answer: `Ours.\n${answer}` }), 'Tune-ups')).toEqual(['Questions']);
    expect(offered(asked({}))).toEqual([]);
    expect(offered(asked({ ask: `${ask}\nCan you also update our packaging?` }))).toEqual([]);
  });

  it('reads a heading with an anchor as the words it is', () => {
    const heading = 'How we make brands work for neighbourhood businesses';
    const bodied = (markdown: string) => {
      const s = services();
      const at = write(s, { body: markdown });
      return { ...at, manifest: { ...at.manifest, starterEntries: starterEntryMarks(at) } };
    };
    const mine = { timescale: '', year: null };
    const part = (s: ProjectState, body: string) => write(only(s, mine), { body });
    expect(left(part(bodied(`## ${heading} {#brand}\n\nMore.`), `## ${heading} {#brand}\n\nOurs.`), 'Tune-ups')).toEqual(['Text']);
    expect(left(part(bodied(`## ${heading}\n\nMore.`), `## ${heading} {#brand}\n\nOurs.`), 'Tune-ups')).toEqual(['Text']);
  });

  it('counts what a field with nothing in it shows: its default, where the starter showed it', () => {
    const s = services();
    (s.collections.offers.settings.fields!.scope as { default: string }).default = SCOPE;
    expect(left(only(s, { scope: null }), 'Tune-ups')).toContain('Scope');
    expect(offered(only(s, { scope: 'Brakes and gears.' }))).toEqual([]);
    // One the starter left to the default as well.
    delete s.collections.offers.entries.en_strategy1.values.scope;
    s.manifest.starterEntries = starterEntryMarks(s);
    expect(left(only(s, { scope: null }), 'Tune-ups')).toContain('Scope');
  });

  it('knows a starter’s photo that no installed theme has, and a row whose cells are named like a block of text', () => {
    const s = services();
    s.assets.assets.a_kit = image('a_kit');
    const fields = s.collections.offers.settings.fields!;
    fields.questions = {
      type: 'list',
      label: 'Questions',
      fields: {
        type: { type: 'string', label: 'Type' },
        spans: { type: 'richtext', label: 'Spans' },
        answer: { type: 'string', label: 'Answer' }
      }
    } as never;
    const row = { id: 'i_one', type: 'h2', spans: [], answer: 'Two of us, for a day, at your table.' };
    const entry = s.collections.offers.entries.en_strategy1;
    entry.values = { ...entry.values, sampleImage: { assetId: 'a_kit', alt: '' }, questions: [row] } as never;
    s.manifest.starterEntries = starterEntryMarks(s);
    const kept = { timescale: '', year: null };
    expect(left(only(s, { ...kept, sampleImage: { assetId: 'a_kit', alt: '' } }), 'Tune-ups')).toEqual(['Example: its picture']);
    expect(left(only(s, { ...kept, questions: [row] }), 'Tune-ups')).toEqual(['Questions']);
  });

  it('names the search and sharing words and picture the starter gave it', () => {
    const s = services();
    const entry = s.collections.offers.entries.en_strategy1;
    entry.seo = {
      title: 'Brand strategy for small firms and charities',
      description: 'Brand strategy for small firms, agreed on one page.',
      socialTitle: 'A brand strategy that fits one page',
      socialDescription: 'Who you are for and how you sound, agreed together.',
      socialImage: PHOTO
    };
    s.manifest.starterEntries = starterEntryMarks(s);
    const found = offered(only(s, { timescale: '', year: null }))[0];
    expect(found.sample!.fields).toEqual([
      { label: 'Search title', at: { field: 'seoTitle' } },
      { label: 'Search description', at: { field: 'seoDescription' } },
      { label: 'Sharing title', at: { field: 'socialTitle' } },
      { label: 'Sharing description', at: { field: 'socialDescription' } },
      { label: 'Sharing image', at: { field: 'socialImage', control: 'replace' } }
    ]);
  });

  it('is not hidden by another entry damaged by hand', () => {
    const s = write(services(), OURS);
    const damaged = run(s, { type: 'entry.create', collectionId: 'offers', entryId: 'en_damaged1', title: 'Ours', draft: false });
    damaged.manifest.starterEntries = { ...damaged.manifest.starterEntries, en_damaged1: { whole: [], pieces: [] } };
    for (const spans of [[null], null, [{ text: 5 }]])
      for (const block of [
        { type: 'p', spans },
        { type: 'ul', items: [spans] }
      ]) {
        damaged.collections.offers.entries.en_damaged1.values = { deliverables: [block] as never };
        expect(left(damaged, 'Tune-ups')).toContain('Scope');
        // What is whole beside the damage is still named.
        const own = structuredClone(s);
        own.collections.offers.entries.en_strategy1.values.deliverables = [block] as never;
        expect(left(own, 'Tune-ups')).toContain('Scope');
      }
    // A damaged title names nothing, and its entry comes before the other.
    const untitled = structuredClone(s);
    const other = { ...structuredClone(s.collections.offers.entries.en_strategy1), id: 'en_after0001', slug: 'after' };
    untitled.collections.offers.entries.en_after0001 = other;
    untitled.manifest.starterEntries!.en_after0001 = untitled.manifest.starterEntries!.en_strategy1;
    untitled.collections.offers.entries.en_strategy1.title = null as never;
    expect(entries(untitled).map((d) => d.owner!.id)).toContain('en_after0001');
  });

  it('says nothing of the author’s own entry with the same words', () => {
    const s = services();
    const same = s.collections.offers.entries.en_strategy1;
    const mine = run(s, {
      type: 'entry.create',
      collectionId: 'offers',
      entryId: 'en_mine0001',
      title: 'Mine',
      excerpt: same.excerpt,
      draft: false,
      values: same.values
    });
    expect(entries(mine).map((d) => d.owner!.id)).toEqual([offer.entryId]);
  });

  it('is kept as it is, whatever is written over after', () => {
    const s = services();
    const key = keptSampleKey(offered(s)[0]);
    const kept = (x: ProjectState) =>
      withoutKeptSamples(validateState(x), new Set([key]), new Set()).some(
        (d) => d.owner?.id === offer.entryId && d.code === 'SAMPLE_STARTER_ENTRY'
      );
    expect(offered(write(s, OURS))).toHaveLength(1);
    expect(kept(s)).toBe(false);
    expect(kept(write(s, OURS))).toBe(false);
    expect(kept(write(write(s, OURS), { values: { scope: 'Ours.' } }))).toBe(false);
  });

  it('is listed once under its collection, and not while a draft', () => {
    const s = write(services(), OURS);
    const area = sampleInventory(s, offered(s)).find((a) => a.kind === 'collection')!;
    const [item] = area.sections.flatMap((x) => x.items);
    expect([area.count, item.what, item.words, item.fields]).toEqual([1, 'Offer', 'Tune-ups', offered(s)[0].sample!.fields]);
    expect(item.fields[0]).toEqual({ label: 'Scope', at: { field: 'body', value: 'scope' } });
    expect(offered(write(s, { draft: true }))).toEqual([]);
  });

  it('names only the photos of one with no page of its own', () => {
    const s = projects();
    const shown = structuredClone(s);
    shown.assets.assets[PHOTO] = { ...shown.assets.assets.a_one, id: PHOTO };
    const entry = shown.collections.projects.entries.en_saltmarsh1;
    entry.values.works = [{ id: 'i_1', picture: { assetId: PHOTO, alt: 'A print' }, caption: 'Two posters for a printer by the sea wall' }];
    shown.manifest.starterEntries = starterEntryMarks(shown);
    const at = { type: 'entry.update', collectionId: 'projects', entryId: entry.id };
    const renamed = run(shown, { ...at, title: 'Ours' });
    expect(entries(renamed).find((d) => d.sample!.words === 'Ours')).toMatchObject({
      message:
        'Selected work: “Ours” still has the starter’s sample content in Works, and the website includes its files though it has no page of its own. Replace that with your own, or keep it as it is.',
      sample: { fields: [{ label: 'Works', at: { value: 'works', row: { id: 'i_1', cell: 'picture' }, control: 'replace' } }] }
    });
    const ours = [{ id: 'i_1', picture: { assetId: 'a_two', alt: 'Mine' }, caption: 'Two posters for a printer by the sea wall' }];
    expect(named(run(renamed, { ...at, values: { works: ours } }))).toEqual(['Harbour Trust']);
  });
});
