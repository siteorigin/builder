/**
 * Retiring what a starter came with from Project health's sample content (#6940): which pages its places can delete or
 * make drafts, which say the whole page is still the starter's, and the one step that moves a collection's sample
 * entries to drafts, saying what still leads to the collection.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { validateState, type Diagnostic } from '@pipeline/validate';
import { isSampleFinding } from '@pipeline/sample-content';
import { sampleInventory } from '../../src/renderer/src/lib/sample-review';
import {
  collectionLeads,
  draftableSampleEntries,
  retirablePage,
  sampleEntriesDraft,
  untouchedStarterPage
} from '../../src/renderer/src/lib/sample-retire';

const run = (s: ProjectState, ...ops: unknown[]) => applyOperations(s, ops as EditOperation[]).state;
const journal = () => createStarterState('journal', 'Kitchen notes', false);
const pageNamed = (s: ProjectState, title: string) => s.site.pageOrder.find((id) => s.pages[id].title === title)!;
const samples = (s: ProjectState) => validateState(s).filter(isSampleFinding);
const entryFindings = (s: ProjectState): Diagnostic[] => samples(s).filter((d) => d.code === 'SAMPLE_STARTER_ENTRY');

describe('the places Sample content lists', () => {
  it('name the page or the collection each one is, for its actions', () => {
    const s = journal();
    const areas = sampleInventory(s, samples(s));
    expect(areas.find((a) => a.kind === 'page' && a.name === 'About page')).toMatchObject({ pageId: pageNamed(s, 'About') });
    expect(areas.find((a) => a.kind === 'collection')).toMatchObject({ key: 'collection:journal', collectionId: 'journal' });
    expect(areas.find((a) => a.kind === 'footer')).not.toHaveProperty('pageId');
  });
});

describe('retirablePage', () => {
  it('is every published page but Home', () => {
    const s = journal();
    const about = pageNamed(s, 'About');
    expect(retirablePage(s, about)).toBe(true);
    expect(retirablePage(s, s.site.homePageId)).toBe(false);
    expect(retirablePage(s, 'gone')).toBe(false);
    expect(retirablePage(run(s, { type: 'page.update', pageId: about, draft: true }), about)).toBe(false);
  });
});

describe('untouchedStarterPage', () => {
  it('says a page is the starter’s as a whole while every section and its search settings are', () => {
    const s = journal();
    for (const id of s.site.pageOrder) expect(untouchedStarterPage(s, id), s.pages[id].title).toBe(true);
  });

  it('stops once a section is changed, added or taken away, or its search settings change', () => {
    const s = journal();
    const pageId = pageNamed(s, 'About');
    const owner = { kind: 'page' as const, id: pageId };
    const [first, second] = s.pages[pageId].rootIds;
    expect(second).toBeDefined();
    // A section taken away leaves its mark naming a section the page no longer has.
    expect(untouchedStarterPage(run(s, { type: 'node.remove', owner, nodeId: second }), pageId)).toBe(false);
    // One changed where it is.
    expect(untouchedStarterPage(run(s, { type: 'node.rename', owner, nodeId: first, name: 'Our story' }), pageId)).toBe(false);
    // One added has no mark.
    expect(untouchedStarterPage(run(s, { type: 'node.duplicate', owner, nodeId: first }), pageId)).toBe(false);
    expect(untouchedStarterPage(run(s, { type: 'page.update', pageId, title: 'Our story' }), pageId)).toBe(false);
    expect(untouchedStarterPage(run(s, { type: 'page.update', pageId, description: 'Our own words.' }), pageId)).toBe(false);
    // Another page's change is not this page's.
    expect(untouchedStarterPage(run(s, { type: 'node.remove', owner, nodeId: second }), pageNamed(s, 'Contact'))).toBe(true);
  });

  it('is never said of a page the starter did not make', () => {
    const s = run(journal(), { type: 'page.create', title: 'Prices', route: '/prices/' });
    expect(untouchedStarterPage(s, pageNamed(s, 'Prices'))).toBe(false);
    const blank = createStarterState('blank', 'Spokes', false);
    expect(untouchedStarterPage(blank, blank.site.homePageId)).toBe(false);
  });
});

describe('moving a collection’s sample entries to drafts', () => {
  it('moves every entry the place lists in one batch, named for History, and says what still leads to the collection', () => {
    const s = journal();
    const listed = entryFindings(s);
    expect(listed).toHaveLength(3);
    const ids = draftableSampleEntries(s, 'journal', listed);
    expect(ids).toEqual(listed.map((d) => d.owner!.id));
    const plan = sampleEntriesDraft(s, s.collections.journal, ids)!;
    expect(plan.operations).toEqual(ids.map((entryId) => ({ type: 'entry.update', collectionId: 'journal', entryId, draft: true })));
    expect(plan.label).toBe('Move the 3 sample posts in Journal to drafts');
    expect(plan.text).toBe(
      'Moved the 3 sample posts in Journal to drafts. Its index page at /journal/ and a section on the Home page still lead to Journal.'
    );
    // Applied, they leave the website and the review, with nothing else of the collection's in it.
    const after = applyOperations(s, plan.operations).state;
    for (const id of ids) expect(after.collections.journal.entries[id].draft).toBe(true);
    expect(entryFindings(after)).toEqual([]);
    expect(sampleInventory(after, samples(after)).some((a) => a.collectionId === 'journal')).toBe(false);
  });

  it('leaves out an entry written in or drafted since it was listed, one scheduled for later, and a synced collection’s', () => {
    const s = journal();
    const listed = entryFindings(s);
    const [a, b, c] = listed.map((d) => d.owner!.id);
    const changed = run(
      s,
      { type: 'entry.update', collectionId: 'journal', entryId: a, title: 'What we cooked this spring' },
      { type: 'entry.update', collectionId: 'journal', entryId: b, draft: true }
    );
    // Listed before they changed, as an open review still shows them until the project comes back.
    expect(draftableSampleEntries(changed, 'journal', listed)).toEqual([c]);
    const scheduled = run(s, { type: 'entry.update', collectionId: 'journal', entryId: c, publishAt: '2999-01-01T09:00:00Z' });
    expect(draftableSampleEntries(scheduled, 'journal', listed)).not.toContain(c);
    // Only what the place lists: one kept on purpose is not among its findings.
    expect(draftableSampleEntries(s, 'journal', listed.slice(1))).toEqual([b, c]);
    const synced = structuredClone(s);
    synced.collections.journal.settings.sourceId = 'sheet';
    expect(draftableSampleEntries(synced, 'journal', listed)).toEqual([]);
    expect(sampleEntriesDraft(s, s.collections.journal, [])).toBeNull();
  });

  it('names one entry on its own', () => {
    const s = journal();
    const [one] = draftableSampleEntries(s, 'journal', entryFindings(s));
    expect(sampleEntriesDraft(s, s.collections.journal, [one])).toMatchObject({
      label: 'Move the sample post in Journal to drafts',
      text: expect.stringMatching(/^Moved the sample post in Journal to drafts\. /)
    });
  });

  it('takes the collection’s layout out of the review once no entry of it is published', () => {
    const s = run(journal(), { type: 'node.insert', owner: { kind: 'template', id: 'journal' }, parentId: null, primitive: 'heading' });
    const layout = (st: ProjectState) => sampleInventory(st, samples(st)).find((a) => a.key === 'template:journal');
    expect(layout(s)?.count).toBe(1);
    const ids = draftableSampleEntries(s, 'journal', entryFindings(s));
    const all = applyOperations(s, sampleEntriesDraft(s, s.collections.journal, ids)!.operations).state;
    expect(layout(all)).toBeUndefined();
    // While an entry of its own is still published, the layout shows on its page, and stays in the review.
    const some = applyOperations(s, sampleEntriesDraft(s, s.collections.journal, ids.slice(1))!.operations).state;
    expect(layout(some)?.count).toBe(1);
  });
});

describe('collectionLeads', () => {
  it('names its index and the pages whose sections list it, and nothing of a collection the project no longer has', () => {
    const s = journal();
    expect(collectionLeads(s, 'journal')).toBe('Its index page at /journal/ and a section on the Home page still lead to Journal.');
    expect(collectionLeads(s, 'gone')).toBe('');
  });
});
