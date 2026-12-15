/**
 * Reconciling an external source's records with its collection (#676): each record is matched to its entry by its
 * external ID, so the entry keeps its ID (and every link to it) across syncs; an unchanged record leaves its entry as
 * it is; an entry whose record has gone is drafted, deleted or kept, as the source says. Only a sync's own grant
 * writes a synced collection, and only that one.
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ProjectState, SourceDoc } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState } from '@pipeline/validate';
import {
  emptyWithdrawal,
  INCOMPLETE,
  knownHashes,
  planIsEmpty,
  planSourceSync,
  SyncPlanError,
  syncedEntryId,
  syncOperations
} from '../../src/main/sources/reconcile';
import { sourceIntegrityChange, sourceSyncRefusal, syncedDependencyLoss } from '@engine/sources';
import { orderedEntries } from '@shared/collections';
import { collectionsSummary } from '../../src/agent/context';
import { recordHash } from '../../src/main/sources/hash';
import { fitRecordText, isCutText, type NormalizedRecord } from '../../src/main/sources/protocol';

const AT = '2026-11-20T10:00:00.000Z';
const LATER = '2026-11-21T10:00:00.000Z';

/** A project with a data-only team collection, a page linking nowhere yet, and a source for the team. */
function project(removal?: SourceDoc['removal']): ProjectState {
  let s = createStarterState('business', 'Sources', false);
  s = applyOperations(s, [
    {
      type: 'collection.create',
      collectionId: 'team',
      name: 'Team',
      kind: 'structured',
      pages: { detail: true, archive: false },
      route: '/team/',
      fields: {
        role: { type: 'string', label: 'Role', default: '' },
        photo: { type: 'image', label: 'Photo', default: { assetId: null, alt: '' } }
      }
    },
    {
      type: 'source.upsert',
      sourceId: 'people',
      name: 'People API',
      adapter: 'fixture',
      collectionId: 'team',
      config: { credentials: { token: { $secret: 'people-token' } } },
      ...(removal ? { removal } : {})
    }
  ] as EditOperation[]).state;
  return s;
}

const rec = (id: string, extra: Partial<NormalizedRecord> = {}): NormalizedRecord => ({
  externalId: id,
  title: `Person ${id}`,
  publishedAt: '2026-01-01',
  values: { role: 'Maker' },
  ...extra
});

/** The project with a local news entry whose text links to entry `id`. */
function linkTo(s: ProjectState, id: string): ProjectState {
  return applyOperations(s, [
    { type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' },
    { type: 'entry.create', collectionId: 'news', entryId: 'en_news1', title: 'Welcome', body: [`Meet [our maker](entry:${id}).`] }
  ] as EditOperation[]).state;
}

/** One sync of `records` into the project, as the session would land it. */
function sync(s: ProjectState, records: NormalizedRecord[], at = AT, assets = new Map<string, string>()) {
  const source = s.sources!.people;
  const plan = planSourceSync(s, source, records, at);
  const ops = syncOperations(plan, s, assets);
  const next = applyOperations(s, ops, {
    sourceSync: { sourceId: source.id, collectionId: plan.collectionId, provenance: plan.provenance }
  }).state;
  return { plan, next };
}

describe('a sync that finds no records (#6231)', () => {
  /** What a sync of `records` into `s` would withdraw for want of any. */
  const held = (s: ProjectState, records: NormalizedRecord[], gone?: string) =>
    emptyWithdrawal(planSourceSync(s, s.sources!.people, records, LATER), s, s.sources!.people, records, gone);
  const four = [rec('1'), rec('2'), rec('3'), rec('4', { draft: true })];

  it('says what would go, as the source’s removal setting has it', () => {
    const drafted = sync(project(), four).next;
    // The entry already a draft stays one: only the published ones would go.
    expect(held(drafted, [])).toEqual({
      token: expect.stringMatching(/^[0-9a-f]{64}$/),
      removal: 'unpublish',
      entries: 3,
      published: 3,
      titles: ['Person 1', 'Person 2', 'Person 3']
    });
    // Deleted, a draft goes with the rest.
    expect(held(sync(project('remove'), four).next, [])).toMatchObject({ removal: 'remove', entries: 4, published: 3 });
    // Scheduled for later, an entry would go, and is not on the website yet.
    const scheduled = sync(project(), [rec('1')]).next;
    Object.values(scheduled.collections[scheduled.sources!.people.collectionId].entries)[0].publishAt = '2999-01-01T00:00:00.000Z';
    expect(held(scheduled, [])).toMatchObject({ entries: 1, published: 0 });
    // Even when drafts are all there is: deleted, they are gone for good.
    expect(held(sync(project('remove'), [four[3]]).next, [])).toMatchObject({ removal: 'remove', entries: 1, published: 0 });
  });

  it('asks nothing of a first sync, of entries kept or already drafts, or while the source sends any record at all', () => {
    expect(held(project(), [])).toBeNull();
    expect(held(sync(project('keep'), four).next, [])).toBeNull();
    const all = sync(project(), four).next;
    expect(held(sync(all, [], LATER).next, [])).toBeNull();
    expect(held(all, [rec('4', { draft: true })])).toBeNull();
  });

  it('names one withdrawal alone: other entries, or other settings, are another', () => {
    const s = sync(project(), four).next;
    const token = held(s, [])!.token;
    expect(held(structuredClone(s), [])!.token).toBe(token);
    // As many entries, not the same ones.
    expect(held(sync(s, [rec('1'), rec('2'), rec('5')], LATER).next, [])).toMatchObject({ entries: 3 });
    expect(held(sync(s, [rec('1'), rec('2'), rec('5')], LATER).next, [])!.token).not.toBe(token);
    const elsewhere = structuredClone(s);
    elsewhere.sources!.people.config = { url: 'https://elsewhere.example/people' };
    expect(held(elsewhere, [])!.token).not.toBe(token);
  });

  it('expects the one record the author took down themselves to go, and no other', () => {
    const one = sync(project(), [rec('1')]).next;
    expect(held(one, [], '1')).toBeNull();
    expect(held(one, [], '2')).toMatchObject({ entries: 1 });
    expect(held(sync(project(), four).next, [], '1')).toMatchObject({ entries: 3 });
  });
});

describe('planning a sync', () => {
  it('creates an entry for each new record, attaching the collection, with an ID the same record always gets', () => {
    const s = project();
    const { plan, next } = sync(s, [rec('2'), rec('1')]);
    expect(plan.attach).toBe(true);
    expect(plan.creates.map((c) => c.record.externalId)).toEqual(['1', '2']);
    const team = next.collections.team;
    expect(team.settings.sourceId).toBe('people');
    const one = team.entries[syncedEntryId('people', '1', () => false)];
    expect(one).toMatchObject({
      title: 'Person 1',
      draft: false,
      values: { role: 'Maker' },
      source: { sourceId: 'people', externalId: '1', syncedAt: AT, contentHash: recordHash(rec('1')) }
    });
    expect(validateState(next).filter((d) => d.severity === 'error')).toEqual([]);
    // The same records, planned again from the same project, plan the same, in whatever order they come: only the
    // collection's order follows the source's.
    const swapped = planSourceSync(s, s.sources!.people, [rec('1'), rec('2')], AT);
    expect({ ...swapped, order: null }).toEqual({ ...plan, order: null });
    expect(swapped.order).toEqual([...plan.order!].reverse());
  });

  it('updates a changed record in place, leaves an unchanged one as it is, and clears what a record no longer says', () => {
    const first = sync(project(), [rec('1', { authors: ['Ana'], excerpt: 'Hello' }), rec('2')]).next;
    expect(first.collections.team.entries[syncedEntryId('people', '1', () => false)].authors).toEqual([{ credit: 'Ana' }]);
    const ids = Object.keys(first.collections.team.entries).sort();
    const { plan, next } = sync(first, [rec('1', { title: 'Person One' }), rec('2')], LATER);
    expect(plan).toMatchObject({ attach: false, creates: [], unchanged: 1, unpublish: [], remove: [] });
    expect(plan.updates.map((u) => u.record.externalId)).toEqual(['1']);
    expect(Object.keys(next.collections.team.entries).sort()).toEqual(ids);
    const id1 = syncedEntryId('people', '1', () => false);
    const id2 = syncedEntryId('people', '2', () => false);
    expect(next.collections.team.entries[id1]).toMatchObject({
      title: 'Person One',
      slug: first.collections.team.entries[id1].slug,
      source: { syncedAt: LATER, contentHash: recordHash(rec('1', { title: 'Person One' })) }
    });
    expect(next.collections.team.entries[id1].authors).toBeUndefined();
    expect(next.collections.team.entries[id1].excerpt).toBeUndefined();
    // Not written at all: the very same entry, provenance and all.
    expect(next.collections.team.entries[id2]).toEqual(first.collections.team.entries[id2]);
    expect(knownHashes(next, next.sources!.people)).toEqual({
      '1': recordHash(rec('1', { title: 'Person One' })),
      '2': recordHash(rec('2'))
    });
    // Nothing changed since: nothing to do.
    expect(planIsEmpty(planSourceSync(next, next.sources!.people, [rec('1', { title: 'Person One' }), rec('2')], LATER))).toBe(true);
  });

  it('credits a record’s author as a name written out, never the site’s author of that name, and adds no author (#4334)', () => {
    // The site has an author called Ana Ruiz: a record by "Ana Ruiz" still credits the name the source gives.
    const s = applyOperations(project(), [{ type: 'author.create', authorId: 'au_ana12345', name: 'Ana Ruiz' }]).state;
    const directory = structuredClone(s.authors);
    const id1 = syncedEntryId('people', '1', () => false);
    const first = sync(s, [rec('1', { authors: ['  Ana   Ruiz '] }), rec('2', { authors: ['Smith, Jane'] })]).next;
    expect(first.collections.team.entries[id1].authors).toEqual([{ credit: 'Ana Ruiz' }]);
    expect(first.collections.team.entries[syncedEntryId('people', '2', () => false)].authors).toEqual([{ credit: 'Smith, Jane' }]);
    expect(first.authors).toEqual(directory);
    // Synced again, the same records change nothing, and their hashes are those the entries keep.
    const again = [rec('1', { authors: ['  Ana   Ruiz '] }), rec('2', { authors: ['Smith, Jane'] })];
    expect(planIsEmpty(planSourceSync(first, first.sources!.people, again, LATER))).toBe(true);
    expect(knownHashes(first, first.sources!.people)).toEqual({ '1': recordHash(again[0]), '2': recordHash(again[1]) });
    // A byline crediting the site's author (a hand edit: a synced entry is the source's) goes back to the source's
    // name at the record's next change.
    const linked = structuredClone(first);
    linked.collections.team.entries[id1].authors = [{ authorId: 'au_ana12345' }];
    // Its author alone changed at the source is a change to sync.
    const { plan, next: changed } = sync(linked, [rec('1', { authors: [' Ana Ruiz'] }), again[1]], LATER);
    expect(plan.updates.map((u) => u.record.externalId)).toEqual(['1']);
    expect(changed.collections.team.entries[id1].authors).toEqual([{ credit: 'Ana Ruiz' }]);
    expect(changed.authors).toEqual(directory);
  });

  it('credits every author a record names, in its order, through a repeat, a new order, a removal, a clear and a detach (#6184)', () => {
    const id1 = syncedEntryId('people', '1', () => false);
    const id2 = syncedEntryId('people', '2', () => false);
    const credits = (s: ProjectState, id = id1) => s.collections.team.entries[id].authors;
    const both = [rec('1', { authors: ['Kamal Bose', 'Chloé Rive'] }), rec('2', { authors: ['Chloé Rive'] })];
    const first = sync(project(), both).next;
    expect(credits(first)).toEqual([{ credit: 'Kamal Bose' }, { credit: 'Chloé Rive' }]);
    expect(credits(first, id2)).toEqual([{ credit: 'Chloé Rive' }]);
    expect(validateState(first).filter((d) => d.severity === 'error')).toEqual([]);
    // The same bylines again change nothing.
    expect(planIsEmpty(planSourceSync(first, first.sources!.people, structuredClone(both), LATER))).toBe(true);
    // The same people in another order are a change, made to the same entry.
    const swapped = sync(first, [rec('1', { authors: ['Chloé Rive', 'Kamal Bose'] }), both[1]], LATER);
    expect(swapped.plan.updates.map((u) => u.record.externalId)).toEqual(['1']);
    expect(swapped.plan.unchanged).toBe(1);
    expect(credits(swapped.next)).toEqual([{ credit: 'Chloé Rive' }, { credit: 'Kamal Bose' }]);
    // A co-author the source no longer credits is no longer credited; the other stays.
    const removed = sync(swapped.next, [rec('1', { authors: ['Kamal Bose'] }), both[1]], LATER).next;
    expect(credits(removed)).toEqual([{ credit: 'Kamal Bose' }]);
    // A record that credits no one clears the byline, as the source says.
    const cleared = sync(removed, [rec('1'), both[1]], LATER).next;
    expect(credits(cleared)).toBeUndefined();
    expect(credits(cleared, id2)).toEqual([{ credit: 'Chloé Rive' }]);
    // Detached, the entries keep their bylines, and are the author's to change.
    const synced = sync(cleared, both, LATER).next;
    const detached = applyOperations(synced, [
      { type: 'collection.update', collectionId: 'team', sourceId: null }
    ] as EditOperation[]).state;
    expect(detached.collections.team.settings.sourceId).toBeUndefined();
    expect(credits(detached)).toEqual([{ credit: 'Kamal Bose' }, { credit: 'Chloé Rive' }]);
    expect(detached.collections.team.entries[id1].source).toBeUndefined();
    const edited = applyOperations(detached, [
      { type: 'entry.update', collectionId: 'team', entryId: id1, authors: [{ credit: 'Chloé Rive' }, { credit: 'Kamal Bose' }] }
    ] as EditOperation[]).state;
    expect(credits(edited)).toEqual([{ credit: 'Chloé Rive' }, { credit: 'Kamal Bose' }]);
  });

  it('gives a field or cell that must have a picture its default for one left out, and a row with none goes without it (#5636)', () => {
    let s = project();
    s.assets.assets.img_good = {
      id: 'img_good',
      name: 'Good',
      file: 'static/assets/good-1a2b3c4d.png',
      mime: 'image/png',
      bytes: 10,
      width: 8,
      height: 8,
      hash: 'good',
      kind: 'image',
      createdAt: AT
    };
    const good = { assetId: 'img_good', alt: '' };
    const none = { assetId: null, alt: '' };
    const list = (pic: object) => ({
      type: 'list',
      label: 'Shots',
      itemLabel: 'Shot',
      fields: { pic: { type: 'image', label: 'Picture', ...pic }, caption: { type: 'string', label: 'Caption', default: '' } }
    });
    s = applyOperations(s, [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          role: { type: 'string', label: 'Role', default: '' },
          cover: { type: 'image', label: 'Cover', required: true, default: good },
          photo: { type: 'image', label: 'Photo', default: good },
          shots: list({ required: true, default: none }),
          frames: list({ required: true, default: good }),
          stills: list({ default: good })
        }
      }
    ] as EditOperation[]).state;
    const lost = { $image: { url: 'https://cdn.example/lost.png' } };
    const came = { $image: { url: 'https://cdn.example/good.png' } };
    const rows = [
      { id: 'a', pic: lost, caption: 'Lost' },
      { id: 'b', pic: came, caption: 'Kept' }
    ];
    const records = [rec('1', { values: { role: 'Maker', cover: lost, photo: lost, shots: rows, frames: rows, stills: rows } })];
    const plan = planSourceSync(s, s.sources!.people, records, AT, new Set(['url:https://cdn.example/lost.png']));
    const next = applyOperations(s, syncOperations(plan, s, new Map([['url:https://cdn.example/good.png', 'img_good']])), {
      sourceSync: { sourceId: 'people', collectionId: plan.collectionId, provenance: plan.provenance }
    }).state;
    const { values } = next.collections.team.entries[syncedEntryId('people', '1', () => false)];
    // The required cover shows its own default; the optional photo none, never its default.
    expect(values?.cover).toBeUndefined();
    expect(values?.photo).toEqual(none);
    // A shot must have a picture and has none to fall back on: that row goes. A frame takes its default; a still is empty.
    expect(values?.shots).toEqual([{ id: 'b', pic: good, caption: 'Kept' }]);
    expect(values?.frames).toEqual([
      { id: 'a', pic: good, caption: 'Lost' },
      { id: 'b', pic: good, caption: 'Kept' }
    ]);
    expect(values?.stills).toEqual([
      { id: 'a', pic: none, caption: 'Lost' },
      { id: 'b', pic: good, caption: 'Kept' }
    ]);
  });

  it('writes a record without a picture the sync left out, as it would a record without it, and stamps it to be tried again (#5636)', () => {
    let s = project();
    s.assets.assets.img_good = {
      id: 'img_good',
      name: 'Good',
      file: 'static/assets/good-1a2b3c4d.png',
      mime: 'image/png',
      bytes: 10,
      width: 8,
      height: 8,
      hash: 'good',
      kind: 'image',
      createdAt: AT
    };
    const lost = { $image: { url: 'https://cdn.example/lost.png', alt: 'Gone' } };
    const good = { $image: { url: 'https://cdn.example/good.png' } };
    const records = [
      rec('1', {
        featuredImage: lost,
        values: { role: 'Maker', photo: lost },
        body: [
          { type: 'p', spans: [{ text: 'Before.' }] },
          { type: 'image', assetId: '$image:https://cdn.example/lost.png', alt: '' },
          { type: 'image', assetId: '$image:https://cdn.example/good.png', alt: 'Kept' }
        ] as NormalizedRecord['body']
      }),
      rec('2', { featuredImage: good })
    ];
    const source = s.sources!.people;
    const missing = new Set(['url:https://cdn.example/lost.png']);
    const plan = planSourceSync(s, source, records, AT, missing);
    expect([...plan.images.keys()]).toEqual(['url:https://cdn.example/good.png']);
    expect([...plan.missing]).toEqual(['url:https://cdn.example/lost.png']);
    expect([...plan.incomplete]).toEqual(['1']);
    const id1 = syncedEntryId('people', '1', () => false);
    const id2 = syncedEntryId('people', '2', () => false);
    // Stamped with the pictures left out, the collection's fields and its record's hash, which no record's hash can be.
    const without = createHash('sha256')
      .update(JSON.stringify([['url:https://cdn.example/lost.png'], s.collections.team.settings.fields]))
      .digest('hex')
      .slice(0, 16);
    const stamped = `${INCOMPLETE}${without}:${recordHash(records[0])}`;
    expect(plan.provenance[id1].contentHash).toBe(stamped);
    expect(plan.provenance[id2].contentHash).toBe(recordHash(records[1]));
    const assets = new Map([['url:https://cdn.example/good.png', 'img_good']]);
    s = applyOperations(s, syncOperations(plan, s, assets), {
      sourceSync: { sourceId: source.id, collectionId: plan.collectionId, provenance: plan.provenance }
    }).state;
    const one = s.collections.team.entries[id1];
    expect(one.featuredImage).toBeUndefined();
    expect(one.featuredImageAlt).toBeUndefined();
    // No picture in its field, never the field's default, which could be another picture.
    expect(one.values).toEqual({ role: 'Maker', photo: { assetId: null, alt: '' } });
    expect(one.body?.map((b) => [b.type, (b as { assetId?: string }).assetId])).toEqual([
      ['p', undefined],
      ['image', 'img_good']
    ]);
    expect(s.collections.team.entries[id2].featuredImage).toBe('img_good');
    // The next sync takes the record for a changed one, so the worker fetches its pictures again.
    expect(knownHashes(s, s.sources!.people)['1']).toBe(stamped);
    // Still left out of the same record: said again, but its entry is as the sync would write it, so it is left as it is.
    const still = planSourceSync(s, s.sources!.people, records, LATER, missing);
    expect(still.updates).toEqual([]);
    expect(still.unchanged).toBe(2);
    expect([...still.missing]).toEqual(['url:https://cdn.example/lost.png']);
    expect([...still.incomplete]).toEqual(['1']);
    expect(planIsEmpty(still)).toBe(true);
    // Another picture left out as well: what its entry holds changes, so it is written again.
    const worse = planSourceSync(s, s.sources!.people, records, LATER, new Set([...missing, 'url:https://cdn.example/good.png']));
    expect(worse.updates.map((u) => u.record.externalId)).toEqual(['1']);
    expect(worse.provenance[id1].contentHash).not.toBe(stamped);
    // The same picture left out, but a field of the collection changed since (a default, a cell made optional), which an
    // entry without its picture is written by: written again too.
    const edited = structuredClone(s);
    edited.collections.team.settings.fields!.photo = { ...edited.collections.team.settings.fields!.photo, label: 'Portrait' };
    const refielded = planSourceSync(edited, edited.sources!.people, records, LATER, missing);
    expect(refielded.updates.map((u) => u.record.externalId)).toEqual(['1']);
    expect(refielded.unchanged).toBe(1);
    // Made a draft while its record was gone, and back with the same picture left out: published again, written whole.
    const drafted = structuredClone(s);
    drafted.collections.team.entries[id1].draft = true;
    const back = planSourceSync(drafted, drafted.sources!.people, records, LATER, missing);
    expect(back.updates.map((u) => [u.entryId, u.record.externalId])).toEqual([[id1, '1']]);
    expect(back.unchanged).toBe(1);
    const again = planSourceSync(s, s.sources!.people, records, LATER);
    expect(again.updates.map((u) => u.record.externalId)).toEqual(['1']);
    expect(again.unchanged).toBe(1);
    expect(again.provenance[id1].contentHash).toBe(recordHash(records[0]));
    // A picture neither brought in nor left out is never written as missing.
    expect(() => syncOperations(again, s, assets)).toThrow(SyncPlanError);
    // A picture where the collection takes none is refused whether it came or not: one that did not come hides nothing.
    const odd = [rec('1'), rec('2', { featuredImage: good }), rec('3', { values: { role: lost } })];
    const grant = (p: ReturnType<typeof planSourceSync>) => ({
      sourceSync: { sourceId: source.id, collectionId: p.collectionId, provenance: p.provenance }
    });
    const came = planSourceSync(s, source, odd, LATER);
    const lostKey = new Map([...assets, ['url:https://cdn.example/lost.png', 'img_good']]);
    expect(() => applyOperations(s, syncOperations(came, s, lostKey), grant(came))).toThrow(/Role/);
    const left = planSourceSync(s, source, odd, LATER, missing);
    expect(() => applyOperations(s, syncOperations(left, s, assets), grant(left))).toThrow(/Role/);
  });

  it('drafts an entry whose record has gone, keeping its ID and every link to it, and publishes it again when it is back', () => {
    const first = sync(project(), [rec('1'), rec('2')]).next;
    const gone = syncedEntryId('people', '2', () => false);
    const withLink = linkTo(first, gone);
    const { plan, next } = sync(withLink, [rec('1')], LATER);
    expect(plan.unpublish).toEqual([gone]);
    expect(next.collections.team.entries[gone]).toMatchObject({ draft: true, source: first.collections.team.entries[gone].source });
    // The saved link still names the same entry.
    expect(JSON.stringify(next.collections.news.entries.en_news1.body)).toContain(gone);
    // Gone still, it is left alone: drafted once.
    const again = planSourceSync(next, next.sources!.people, [rec('1')], LATER);
    expect(planIsEmpty(again)).toBe(true);
    // Back as it was: published again, under the same ID.
    const back = sync(next, [rec('1'), rec('2')], LATER);
    expect(back.plan.republish.map((r) => r.entryId)).toEqual([gone]);
    expect(back.next.collections.team.entries[gone]).toMatchObject({ draft: false, title: 'Person 2' });
  });

  it('deletes or keeps an entry whose record has gone when the source says so, and never deletes one something links to', () => {
    const removing = sync(project('remove'), [rec('1'), rec('2')]).next;
    const two = syncedEntryId('people', '2', () => false);
    const { plan, next } = sync(removing, [rec('1')], LATER);
    expect(plan.remove).toEqual([two]);
    expect(next.collections.team.entries[two]).toBeUndefined();
    // An entry linking to it: the whole sync is refused, nothing pointed elsewhere.
    const linked = linkTo(sync(project('remove'), [rec('1'), rec('2')]).next, two);
    expect(() => sync(linked, [rec('1')], LATER)).toThrow(/link/);
    const keeping = sync(project('keep'), [rec('1'), rec('2')]).next;
    const kept = sync(keeping, [rec('1')], LATER);
    expect(kept.plan.kept).toBe(1);
    expect(kept.next.collections.team.entries[two]).toEqual(keeping.collections.team.entries[two]);
  });

  it('attaches only an empty collection, never one with entries of its own or synced from elsewhere', () => {
    const s = project();
    const local = applyOperations(s, [{ type: 'entry.create', collectionId: 'team', entryId: 'en_local1', title: 'Local person' }]).state;
    expect(() => planSourceSync(local, local.sources!.people, [rec('1')], AT)).toThrow(SyncPlanError);
    expect(() => planSourceSync(local, local.sources!.people, [rec('1')], AT)).toThrow(/has entries of its own/);
    const other = structuredClone(s);
    other.collections.team.settings.sourceId = 'elsewhere';
    expect(() => planSourceSync(other, other.sources!.people, [rec('1')], AT)).toThrow(/synced from another source/);
    expect(() => planSourceSync(s, s.sources!.people, [rec('1'), rec('1')], AT)).toThrow(/two records with the same ID/);
  });

  it('gives a new record an ID no entry of the project has, and records of two sources IDs of their own', () => {
    const first = syncedEntryId('people', '1', () => false);
    expect(first).toMatch(/^en_[a-f0-9]{16}$/);
    expect(syncedEntryId('other', '1', () => false)).not.toBe(first);
    // Taken by an entry of another collection: the plan picks another, and later syncs keep that one.
    const s = applyOperations(project(), [
      { type: 'collection.create', collectionId: 'news', name: 'News', route: '/news/' },
      { type: 'entry.create', collectionId: 'news', entryId: first, title: 'Squatter' }
    ] as EditOperation[]).state;
    const { plan, next } = sync(s, [rec('1')]);
    const id = plan.creates[0].entryId;
    expect(id).not.toBe(first);
    const again = sync(next, [rec('1', { title: 'Renamed' })], LATER);
    expect(again.plan.updates.map((u) => u.entryId)).toEqual([id]);
    expect(again.next.collections.team.entries[id].title).toBe('Renamed');
  });

  it('refuses two entries that say they are one record, and an attachment left inconsistent', () => {
    const synced = sync(project(), [rec('1')]).next;
    const id = syncedEntryId('people', '1', () => false);
    const twice = structuredClone(synced);
    twice.collections.team.entries.en_copy1 = { ...structuredClone(twice.collections.team.entries[id]), id: 'en_copy1', slug: 'copy' };
    expect(() => planSourceSync(twice, twice.sources!.people, [rec('1')], LATER)).toThrow(/same record/);
    // The source moved to another collection by hand while the first stays attached: no second collection is claimed.
    const moved = applyOperations(synced, [
      {
        type: 'collection.create',
        collectionId: 'directory',
        name: 'Directory',
        kind: 'structured',
        pages: { detail: false, archive: false }
      }
    ] as EditOperation[]).state;
    moved.sources!.people = { ...moved.sources!.people, collectionId: 'directory' };
    expect(() => planSourceSync(moved, moved.sources!.people, [rec('1')], LATER)).toThrow(
      /Team collection is synced from “People API” too/
    );
    const rival = structuredClone(project());
    rival.sources!.more = { ...rival.sources!.people, id: 'more', name: 'More people' };
    expect(() => planSourceSync(rival, rival.sources!.people, [rec('1')], AT)).toThrow(/“More people” syncs into the Team collection too/);
  });

  it('frees a removed entry’s address for a new record in the same sync, and never takes an old address the author keeps', () => {
    const s = sync(project('remove'), [rec('1'), rec('2', { slug: 'ben' })]).next;
    const { next } = sync(s, [rec('1'), rec('3', { slug: 'ben' })], LATER);
    expect(
      Object.values(next.collections.team.entries)
        .map((e) => [e.source?.externalId, e.slug])
        .sort()
    ).toEqual([
      ['1', 'person-1'],
      ['3', 'ben']
    ]);
    // An old address the author pointed at an entry: the sync is refused rather than take it away.
    const two = syncedEntryId('people', '2', () => false);
    const kept = applyOperations(s, [{ type: 'redirect.add', from: '/old-ben/', entryId: two }]).state;
    expect(() => sync(kept, [rec('1')], LATER)).toThrow(/The old address \/old-ben\/ goes to “Person 2”/);
  });
});

describe('a record’s terms and search settings (#2169)', () => {
  it('writes them with the record, and a record that stops giving them takes them away', () => {
    const s = applyOperations(project(), [
      {
        type: 'collection.update',
        collectionId: 'team',
        taxonomies: { office: { label: 'Office', terms: { cpt: { label: 'Cape Town' }, syd: { label: 'Sydney' } } } }
      }
    ] as EditOperation[]).state;
    const seo = { title: 'Meet Ana', description: 'Ana makes things.', canonical: 'https://old.example/ana', noindex: true };
    const id = syncedEntryId('people', '1', () => false);
    const { next } = sync(s, [rec('1', { terms: { office: ['syd', 'cpt'] }, seo })]);
    expect(next.collections.team.entries[id]).toMatchObject({ terms: { office: ['syd', 'cpt'] }, seo });
    expect(validateState(next).filter((d) => d.severity === 'error')).toEqual([]);
    // The same again changes nothing.
    expect(planIsEmpty(planSourceSync(next, next.sources!.people, [rec('1', { terms: { office: ['syd', 'cpt'] }, seo })], LATER))).toBe(
      true
    );
    const { next: after } = sync(next, [rec('1')], LATER);
    expect(after.collections.team.entries[id].terms.office ?? []).toEqual([]);
    expect(after.collections.team.entries[id].seo).toBeUndefined();
    // Only its search settings changed: the entry is written again, with only what the record now says.
    const { plan, next: hidden } = sync(after, [rec('1', { seo: { noindex: true } })], LATER);
    expect(plan.updates.map((u) => u.entryId)).toEqual([id]);
    expect(hidden.collections.team.entries[id].seo).toEqual({ noindex: true });
    // Its links not followed (#6158), and followed again once the record stops saying so.
    const unfollowed = sync(hidden, [rec('1', { seo: { noindex: true, nofollow: true } })], LATER).next;
    expect(unfollowed.collections.team.entries[id].seo).toEqual({ noindex: true, nofollow: true });
    expect(sync(unfollowed, [rec('1', { seo: { noindex: true } })], LATER).next.collections.team.entries[id].seo).toEqual({
      noindex: true
    });
    expect(sync(hidden, [rec('1', { seo: { title: 'New title' } })], LATER).next.collections.team.entries[id].seo).toEqual({
      title: 'New title'
    });
  });

  it('refuses a record filed under a term or grouping the collection lacks, even one unchanged since it was written', () => {
    const s = applyOperations(project(), [
      {
        type: 'collection.update',
        collectionId: 'team',
        taxonomies: { office: { label: 'Office', terms: { cpt: { label: 'Cape Town' } } } }
      }
    ] as EditOperation[]).state;
    const { next } = sync(s, [rec('1', { terms: { office: ['cpt'] } })]);
    // The term deleted in Content since: the same record again is said, never passed over as unchanged.
    const gone = applyOperations(
      next,
      [{ type: 'collection.update', collectionId: 'team', taxonomies: { office: { label: 'Office', terms: {} } } }] as EditOperation[],
      { sourceSync: { sourceId: 'people', collectionId: 'team', provenance: {} } }
    ).state;
    expect(() => planSourceSync(gone, gone.sources!.people, [rec('1', { terms: { office: ['cpt'] } })], LATER)).toThrow(
      /files a record under a term Office does not have/
    );
    expect(() => planSourceSync(next, next.sources!.people, [rec('1', { terms: { region: ['cpt'] } })], LATER)).toThrow(
      /a grouping the Team collection does not have \(region\)/
    );
  });
});

describe('the order of a synced collection (#2245)', () => {
  const titles = (s: ProjectState) => orderedEntries(s.collections.team).map((e) => e.title);
  const undated = (id: string, title: string) => rec(id, { title, publishedAt: '2026-01-01' });

  it('lists the entries in the order the source gave its records, whatever their IDs sort as', () => {
    const records = [
      undated('skagerak', 'Skagerak'),
      undated('vatten', 'Vatten'),
      undated('tromso', 'Tromsø'),
      undated('kattegat', 'Kattegat')
    ];
    const { next } = sync(project(), records);
    expect(titles(next)).toEqual(['Skagerak', 'Vatten', 'Tromsø', 'Kattegat']);
    expect(validateState(next).filter((d) => d.code === 'ENTRY_ORDER_INVALID')).toEqual([]);
    // Told to the assistant as the source's order, not one an author chose.
    expect(collectionsSummary(next).find((c) => c.id === 'team')).toMatchObject({ readOnly: true, order: 'source' });
    // Dated, the source's order still wins over newest first.
    const dated = sync(project(), [
      rec('x', { title: 'Oldest', publishedAt: '2026-01-01' }),
      rec('y', { title: 'Newest', publishedAt: '2026-03-01' }),
      rec('z', { title: 'Middle', publishedAt: '2026-02-01' })
    ]).next;
    expect(titles(dated)).toEqual(['Oldest', 'Newest', 'Middle']);
  });

  it('follows the source when it reorders its records, with nothing else changed, and plans nothing once it matches', () => {
    const first = sync(project(), [undated('a', 'A'), undated('b', 'B'), undated('c', 'C')]).next;
    const reordered = [undated('c', 'C'), undated('a', 'A'), undated('b', 'B')];
    const { plan, next } = sync(first, reordered, LATER);
    expect(planIsEmpty(plan)).toBe(false);
    expect(plan).toMatchObject({ creates: [], updates: [], republish: [], unpublish: [], remove: [], unchanged: 3 });
    expect(titles(next)).toEqual(['C', 'A', 'B']);
    expect(planIsEmpty(planSourceSync(next, next.sources!.people, reordered, LATER))).toBe(true);
  });

  it('puts new records where the source lists them, and keeps an entry whose record has gone after the rest', () => {
    const first = sync(project(), [undated('a', 'A'), undated('b', 'B'), undated('c', 'C')]).next;
    const { next } = sync(first, [undated('d', 'D'), undated('c', 'C'), undated('a', 'A')], LATER);
    expect(titles(next)).toEqual(['D', 'C', 'A', 'B']);
    expect(validateState(next).filter((d) => d.code === 'ENTRY_ORDER_INVALID')).toEqual([]);
    const removing = sync(project('remove'), [undated('a', 'A'), undated('b', 'B')]).next;
    const removed = sync(removing, [undated('c', 'C'), undated('a', 'A')], LATER).next;
    expect(titles(removed)).toEqual(['C', 'A']);
    expect(validateState(removed).filter((d) => d.code === 'ENTRY_ORDER_INVALID')).toEqual([]);
    // Several gone, in the order they had, whichever way their IDs sort.
    for (const had of [
      ['E', 'B'],
      ['B', 'E']
    ]) {
      const before = sync(project(), [...had.map((t) => undated(t.toLowerCase(), t)), undated('a', 'A')]).next;
      expect(titles(sync(before, [undated('a', 'A')], LATER).next)).toEqual(['A', ...had]);
    }
  });

  it('syncs a collection whose order was damaged by hand, listing each entry once', () => {
    const first = sync(project(), [undated('a', 'A'), undated('b', 'B')]).next;
    const [a, b] = ['a', 'b'].map((x) => syncedEntryId('people', x, () => false));
    const damaged = structuredClone(first);
    // Another value naming the same entry, as a hand edit could leave it.
    damaged.collections.team.settings.entryOrder = [a, [a] as unknown as string, b];
    const { plan, next } = sync(damaged, [undated('b', 'B')], LATER);
    expect(plan.order).toEqual([b, a]);
    expect(titles(next)).toEqual(['B', 'A']);
  });
});

describe('the sync grant', () => {
  it('writes its own collection only, and leaves every manual edit of a synced collection refused', () => {
    const synced = sync(project(), [rec('1')]).next;
    const id = syncedEntryId('people', '1', () => false);
    expect(() => applyOperations(synced, [{ type: 'entry.update', collectionId: 'team', entryId: id, title: 'Edited' }])).toThrow(
      /synced from an external source/
    );
    // Nor put in another order, or none: the source's order is the collection's (#2245).
    expect(() => applyOperations(synced, [{ type: 'entry.reorder', collectionId: 'team', entryIds: [id] }])).toThrow(/cannot be reordered/);
    expect(() => applyOperations(synced, [{ type: 'entry.reorder', collectionId: 'team', entryIds: null }])).toThrow(/cannot be reordered/);
    expect(
      sourceSyncRefusal([{ type: 'entry.reorder', collectionId: 'team', entryIds: null }], {
        sourceId: 'people',
        collectionId: 'team',
        provenance: {}
      })
    ).toMatch(/orders its entries as its source does/);
    expect(
      sourceSyncRefusal([{ type: 'entry.reorder', collectionId: 'other', entryIds: [] }], {
        sourceId: 'people',
        collectionId: 'team',
        provenance: {}
      })
    ).toMatch(/only the collection/);
    // Detached, it is the author's to order.
    const detached = structuredClone(synced);
    delete detached.collections.team.settings.sourceId;
    expect(
      applyOperations(detached, [{ type: 'entry.reorder', collectionId: 'team', entryIds: null }]).state.collections.team.settings
        .entryOrder
    ).toBeUndefined();
    // Another synced collection stays read-only, grant or not.
    const two = applyOperations(synced, [
      { type: 'collection.create', collectionId: 'more', name: 'More', kind: 'structured', pages: { detail: false, archive: false } }
    ]).state;
    two.collections.more.settings.sourceId = 'other';
    two.collections.more.entries.en_other1 = {
      ...structuredClone(synced.collections.team.entries[id]),
      id: 'en_other1',
      slug: 'other-1',
      source: { sourceId: 'other', externalId: '9', syncedAt: AT, contentHash: 'x' }
    };
    const grant = { sourceId: 'people', collectionId: 'team', provenance: {} };
    expect(() =>
      applyOperations(two, [{ type: 'entry.update', collectionId: 'more', entryId: 'en_other1', title: 'Edited' }], { sourceSync: grant })
    ).toThrow(/synced from an external source/);
    // The grant of a source that no longer syncs into the collection writes nothing.
    const moved = structuredClone(synced);
    moved.sources!.people = { ...moved.sources!.people, collectionId: 'more' };
    expect(() =>
      applyOperations(moved, [{ type: 'entry.update', collectionId: 'team', entryId: id, title: 'Edited' }], { sourceSync: grant })
    ).toThrow(/changed while it was being synced/);
  });
});

describe('what History may not undo around a sync', () => {
  it('tells one broken source from another, and an existing problem from a new one', () => {
    const s = project();
    const missingA = structuredClone(s);
    missingA.sources!.people = { ...missingA.sources!.people, collectionId: 'gone-a' };
    const missingB = structuredClone(s);
    missingB.sources!.people = { ...missingB.sources!.people, collectionId: 'gone-b' };
    expect(sourceIntegrityChange(missingA, missingB)).toMatch(/syncs into a collection that no longer exists/);
    expect(sourceIntegrityChange(missingA, missingA)).toBeNull();
    expect(sourceIntegrityChange(s, s)).toBeNull();
  });

  it('reads what a synced entry needs from where its schema puts it, never from a plain value', () => {
    const base = applyOperations(project(), [
      {
        type: 'collection.update',
        collectionId: 'team',
        fields: {
          role: { type: 'string', label: 'Role', default: '' },
          assetId: { type: 'string', label: 'Code', default: '' },
          photo: { type: 'image', label: 'Photo', default: { assetId: null, alt: '' } }
        }
      }
    ] as EditOperation[]).state;
    const asset = 'img_photo1';
    base.assets.assets[asset] = {
      id: asset,
      name: 'Photo',
      file: 'static/assets/photo-1a2b3c4d.png',
      mime: 'image/png',
      bytes: 10,
      width: 8,
      height: 8,
      hash: 'x',
      kind: 'image',
      createdAt: AT
    };
    const synced = sync(base, [rec('1', { values: { role: 'Maker', assetId: asset } })]).next;
    const without = structuredClone(synced);
    delete without.assets.assets[asset];
    // A text field that happens to hold an image's ID needs no image.
    expect(syncedDependencyLoss(synced, without)).toBeNull();
    // A picture in the entry's text does.
    const inText = structuredClone(synced);
    const id = syncedEntryId('people', '1', () => false);
    inText.collections.team.entries[id].body = [{ type: 'image', assetId: asset, alt: '' }];
    const gone = structuredClone(inText);
    delete gone.assets.assets[asset];
    expect(syncedDependencyLoss(inText, gone)).toMatch(/from the library, which “Person 1” in the Team collection uses/);
  });
});

describe('cutting a record’s text to what an entry holds (#5577)', () => {
  const para = (n: number) => ({ type: 'p' as const, spans: [{ text: 'y'.repeat(n) }] });
  it('keeps the blocks that fit, leaves a record within the limit as it is, and counts what it cut', () => {
    const fits = rec('1', { body: [para(50_000)] });
    const long = rec('2', { body: [para(100_000), para(40_000), para(20_000), para(5)] });
    const many = rec('3', { body: Array.from({ length: 2001 }, () => para(1)) });
    const out = fitRecordText([fits, long, many]);
    expect(out.cut).toEqual({ records: 2, first: [1, 2] });
    expect(isCutText(out.cut, 3)).toBe(true);
    expect(out.records[0]).toBe(fits);
    expect(out.records[1].body).toHaveLength(2);
    expect(out.records[2].body).toHaveLength(2000);
    expect(fitRecordText([fits]).cut).toBeUndefined();
  });

  it('counts text a converter gave as a bare string or string spans, and the cut text syncs into an entry', () => {
    const huge = rec('1', { body: ['z'.repeat(150_001)] as never });
    const spans = rec('2', { body: [{ type: 'p', spans: ['short'] }] as never });
    const lines = rec('4', { body: [Array.from({ length: 2001 }, (_, i) => `line ${i}`).join('\n')] as never });
    const strSpan = rec('5', { body: [{ type: 'p', spans: ['w'.repeat(150_001)] }] as never });
    const code = rec('6', { body: [{ type: 'pre', lang: 'js', spans: [{ text: 'c'.repeat(150_000) }] }] as never });
    const out = fitRecordText([huge, spans]);
    expect(fitRecordText([lines]).records[0].body).toEqual([]);
    expect(fitRecordText([strSpan]).records[0].body).toEqual([]);
    expect(fitRecordText([code]).cut).toBeUndefined();
    const numbers = rec('7', { body: [Array(2001).fill(1)].flat() as never });
    expect(fitRecordText([numbers]).records[0].body).toHaveLength(2000);
    const fence = rec('8', { body: ['```', 'f'.repeat(149_980), ...Array(32).fill(''), 'y', '```'] as never });
    expect(fitRecordText([fence]).cut).toEqual({ records: 1, first: [0] });
    expect(isCutText({ records: 4, first: [1, 2, 3] }, 4)).toBe(false);
    expect(out.cut).toEqual({ records: 1, first: [0] });
    expect(out.records[0].body).toEqual([]);
    expect(out.records[1]).toBe(spans);
    const { next } = sync(project(), [
      rec('3', { body: fitRecordText([rec('3', { body: [para(100_000), para(100_000)] })]).records[0].body })
    ]);
    expect(validateState(next).filter((d) => d.severity === 'error')).toEqual([]);
  });
});
