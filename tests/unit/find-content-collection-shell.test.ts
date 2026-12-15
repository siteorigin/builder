/**
 * A shared footer only a collection's pages show stays in Find and Replace (#6351): every entry, index and archive page
 * shows the shared header and footer, whichever ordinary pages hide them.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, ListItem, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { contentFields, contentTarget, findContent, planReplace, sampleContactMatches } from '@shared/find-content';
import { shellReachWords } from '@shared/page-shell';

/** The business starter with a Journal collection and one published post. */
function withJournal(): ProjectState {
  return applyOperations(createStarterState('business', 'Test Studio', false), [
    { type: 'collection.create', collectionId: 'journal', name: 'Journal' },
    { type: 'entry.create', collectionId: 'journal', entryId: 'en_open', title: 'We are open', draft: false, publishedAt: '2026-01-02' }
  ]).state;
}

const hideFooter = (s: ProjectState) => {
  for (const p of Object.values(s.pages)) p.showFooter = false;
};
const footerMatches = (s: ProjectState, q = 'hello@example.com') => findContent(s, q).filter((m) => m.field.owner.kind === 'shell');
const footerOf = (s: ProjectState) => s.site.shell.footer.nodes[s.site.shell.footer.rootIds[0]] as InstanceNode;

describe('a shared footer only collection pages show (#6351)', () => {
  it('is found, says it reaches the collection, and is replaced', () => {
    const s = withJournal();
    hideFooter(s);
    const ms = footerMatches(s);
    expect(ms.map((m) => m.kind)).toEqual(['text', 'link']);
    for (const m of ms)
      expect(m.field).toMatchObject({ owner: { kind: 'shell', id: 'footer' }, sharedPages: 0, sharedCollections: ['Journal'] });

    const plan = planReplace(s, ms, 'book@example.org');
    expect(plan.error).toBeUndefined();
    expect(plan.operations).toMatchObject([{ type: 'instance.setProp', owner: { kind: 'shell', id: 'footer' } }]);
    const after = applyOperations(s, plan.operations).state;
    const contact = (footerOf(after).props.contact as ListItem[]).find((x) => Object.values(x).includes('book@example.org'));
    expect(contact).toMatchObject({ link: { type: 'email', target: 'book@example.org' } });
    expect(footerMatches(after)).toEqual([]);
  });

  it('names the collection beside the pages that show it, and only while it has a page', () => {
    const s = withJournal();
    const ms = footerMatches(s);
    expect(ms[0].field.sharedPages).toBe(3);
    expect(ms[0].field.sharedCollections).toEqual(['Journal']);

    // A collection whose pages are all drafts and that has no index shows no footer.
    const quiet = applyOperations(createStarterState('business', 'Test Studio', false), [
      { type: 'collection.create', collectionId: 'journal', name: 'Journal' }
    ]).state;
    quiet.collections.journal.settings.pages = { detail: true, archive: false };
    hideFooter(quiet);
    expect(footerMatches(quiet)).toEqual([]);
    // A draft entry has no page either; publishing it gives the footer one.
    const drafted = applyOperations(quiet, [{ type: 'entry.create', collectionId: 'journal', entryId: 'en_draft', title: 'Soon' }]).state;
    expect(drafted.collections.journal.entries.en_draft.draft).toBe(true);
    expect(footerMatches(drafted)).toEqual([]);
    drafted.collections.journal.entries.en_draft.draft = false;
    expect(footerMatches(drafted).map((m) => m.field.sharedCollections)).toEqual([['Journal'], ['Journal']]);
  });

  it('opens on the collection’s layout when no page shows the footer', () => {
    const s = withJournal();
    hideFooter(s);
    const [m] = footerMatches(s);
    expect(contentTarget(s, m.field, null)).toMatchObject({ pageId: null, layout: { collectionId: 'journal' } });
    // While a page shows it, it opens there as before.
    s.pages[s.site.homePageId].showFooter = true;
    expect(contentTarget(s, m.field, null)).toMatchObject({ pageId: s.site.homePageId });
    expect(contentTarget(s, m.field, null)?.layout).toBeUndefined();
    // With only its index showing it, the footer opens on the index.
    const indexOnly = applyOperations(createStarterState('business', 'Test Studio', false), [
      { type: 'collection.create', collectionId: 'journal', name: 'Journal' }
    ]).state;
    hideFooter(indexOnly);
    const [onIndex] = footerMatches(indexOnly);
    expect(contentTarget(indexOnly, onIndex.field, null)).toMatchObject({
      pageId: null,
      layout: { collectionId: 'journal', archive: true }
    });
  });

  it('keeps the sample contact audit on the published collection pages', () => {
    const s = withJournal();
    hideFooter(s);
    const email = sampleContactMatches(s).find((g) => g.kind === 'email');
    expect(email?.matches.filter((m) => m.field.owner.kind === 'shell').map((m) => m.field.sharedCollections)).toEqual([
      ['Journal'],
      ['Journal']
    ]);
  });

  it('leaves out a language version no page or collection shows', () => {
    const s = withJournal();
    hideFooter(s);
    const { footer } = s.site.shell;
    footer.nodes.n_footer_fr = { ...structuredClone(footerOf(s)), id: 'n_footer_fr', language: 'fr' };
    footer.rootIds.push('n_footer_fr');
    // An English journal shows the unmarked footer, a French one the French footer.
    const shown = () => [findContent(s, 'hello@example.com'), sampleContactMatches(s).find((g) => g.kind === 'email')?.matches ?? []];
    for (const ms of shown())
      expect(new Set(ms.filter((m) => m.field.owner.id === 'footer').map((m) => m.field.nodeId))).toEqual(new Set([footer.rootIds[0]]));
    s.collections.journal.settings.language = 'fr';
    for (const ms of shown())
      expect(new Set(ms.filter((m) => m.field.owner.id === 'footer').map((m) => m.field.nodeId))).toEqual(new Set(['n_footer_fr']));
  });

  it('lists the header too, since collection pages show both parts', () => {
    const s = withJournal();
    for (const p of Object.values(s.pages)) p.showHeader = false;
    const header = contentFields(s).filter((f) => f.owner.kind === 'shell' && f.owner.id === 'header');
    expect(header.length).toBeGreaterThan(0);
    for (const f of header) expect(f).toMatchObject({ sharedPages: 0, sharedCollections: ['Journal'] });
  });
});

describe('shellReachWords', () => {
  it('counts the pages and names the collections', () => {
    expect(shellReachWords(8)).toBe('8 pages');
    expect(shellReachWords(1, [])).toBe('1 page');
    expect(shellReachWords(1, ['Journal'])).toBe('1 page and the Journal pages');
    expect(shellReachWords(8, ['Journal'])).toBe('8 pages and the Journal pages');
    expect(shellReachWords(0, ['Journal'])).toBe('the Journal pages');
    expect(shellReachWords(0, ['Journal', 'Events'])).toBe('the Journal and Events pages');
    expect(shellReachWords(0, ['Journal', 'Events', 'Work'])).toBe('the Journal, Events and Work pages');
  });
});
