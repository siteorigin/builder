/**
 * Turning a collection's index off from its settings while links go to it (#6929): the links to the index go to a page
 * the author chose, or leave the header and footer menus, in the same change as the settings. Nothing changes unchosen.
 */
import { describe, expect, it } from 'vitest';
import type { LinkValue, NodeTree, OwnerRef, ProjectState } from '@shared/types';
import { validateOperation, type EditOperation } from '@shared/ops';
import { schemaDraftOf, schemaUpdateOp } from '@shared/content';
import { collectionGrantRefusal } from '@shared/collection-grant';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { collectionLinkUses, entryLinkUses } from '@engine/page-links';
import { headerMenu, shellMenus } from '@engine/tree';
import { indexLinksChosen, linkPlaces, reviewIndexLinks } from '../../src/renderer/src/lib/index-links';

type Choice = NonNullable<Extract<EditOperation, { type: 'collection.update' }>['indexLinks']>;
const INDEX: LinkValue = { type: 'collection', target: 'work' };
const HOMES: LinkValue = { ...INDEX, term: { taxonomy: 'sectors', id: 'homes' } };
const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const off = (indexLinks?: Choice, more: object = {}) =>
  ({ type: 'collection.update', collectionId: 'work', pages: { detail: true, archive: false }, ...more, indexLinks }) as EditOperation;
const menuLinks = (s: ProjectState, part: 'header' | 'footer' = 'header') =>
  (shellMenus(s, part)[0].node.props.links ?? shellMenus(s, part)[0].schema.default) as Array<{
    id: string;
    label: string;
    link: LinkValue;
  }>;
const setMenu = (s: ProjectState, id: string, link: LinkValue, part: 'header' | 'footer' = 'header') =>
  run(s, {
    type: 'instance.setProp',
    owner: { kind: 'shell', id: part },
    nodeId: shellMenus(s, part)[0].node.id,
    prop: 'links',
    itemId: id,
    field: 'link',
    value: link
  });
const button = (tree: NodeTree, id: string, link: LinkValue) => {
  tree.nodes[id] = { id, kind: 'link', name: 'Button', label: 'See our work', link: structuredClone(link) } as never;
  tree.rootIds.push(id);
};
const linkAt = (tree: NodeTree | undefined, id: string) => (tree!.nodes[id] as unknown as { link: LinkValue }).link;

/** A site whose Work collection has an index linked from the header, a draft page, its own layout, an entry and a field default. */
function site(): ProjectState {
  let s = run(
    createStarterState('business', 'Riverside Studio', false),
    {
      type: 'collection.create',
      collectionId: 'work',
      name: 'Work',
      route: '/work/',
      taxonomies: { sectors: { label: 'Sectors', terms: { homes: { label: 'Homes' } } } }
    },
    { type: 'collection.update', collectionId: 'work', fields: { more: { type: 'link', label: 'More', default: INDEX } } },
    { type: 'entry.create', collectionId: 'work', entryId: 'en_one1', title: 'One', body: ['See [all work](collection:work).'] },
    { type: 'page.create', title: 'Plans', draft: true } as EditOperation
  );
  s = setMenu(s, menuLinks(s).at(-1)!.id, { ...INDEX, newTab: true });
  s = structuredClone(s);
  button(draftPage(s), 'n_draft1', INDEX);
  button(s.collections.work.settings.template!, 'n_layout1', INDEX);
  return s;
}
const draftPage = (s: ProjectState) => Object.values(s.pages).find((p) => p.title === 'Plans')!;
const home = (s: ProjectState) => s.site.homePageId;

describe('turning a collection index off with its links', () => {
  it('points every link to the index at the chosen page, in the one change', () => {
    const s = site();
    const before = structuredClone(s);
    const { state: next } = applyOperations(s, [off({ pageId: home(s) }, { singularName: 'Project' })]);
    const at: LinkValue = { type: 'page', target: home(s) };
    expect(next.collections.work.settings).toMatchObject({ pages: { detail: true, archive: false }, singularName: 'Project' });
    expect(collectionLinkUses(next, 'work')).toEqual([]);
    expect(menuLinks(next).at(-1)!.link).toEqual({ ...at, newTab: true });
    expect(menuLinks(next).map((l) => l.label)).toEqual(menuLinks(s).map((l) => l.label));
    expect(linkAt(draftPage(next), 'n_draft1')).toEqual(at);
    expect(linkAt(next.collections.work.settings.template, 'n_layout1')).toEqual(at);
    expect(JSON.stringify(next.collections.work.entries.en_one1.body)).toContain(JSON.stringify(at));
    expect(next.collections.work.settings.fields!.more).toMatchObject({ default: at });
    expect(s).toEqual(before);
    // Turning entry pages off takes the index with it: the same choice answers for it.
    const none = run(s, off({ pageId: home(s) }, { pages: { detail: false, archive: false } }));
    expect(collectionLinkUses(none, 'work')).toEqual([]);
    expect(none.collections.work.settings.pages).toEqual({ detail: false, archive: false });
  });

  it('refuses as before with nothing chosen, and changes links only as the index goes', () => {
    const s = site();
    expect(() => run(s, off())).toThrow(/^5 links go to the Work index: .*Point them elsewhere before turning the index off\./);
    expect(() => run(s, { type: 'collection.update', collectionId: 'work', indexLinks: { pageId: home(s) } })).toThrow(
      /only as the index is turned off/
    );
    expect(() => run(s, off({ pageId: home(s) }, { pages: { detail: true, archive: true } }))).toThrow(/only as the index is turned off/);
    expect(validateOperation(off({ pageId: home(s), removeMenuItems: true })).ok).toBe(true);
  });

  it('takes a page that is there and published', () => {
    const s = site();
    expect(() => run(s, off({ pageId: 'pg_gone' }))).toThrow(/does not exist/);
    expect(() => run(s, off({ pageId: draftPage(s).id, removeMenuItems: true }))).toThrow(/"Plans" is a draft/);
  });

  it('takes menu items out when asked, and still refuses the links left without a page', () => {
    const s = site();
    const next = run(s, off({ pageId: home(s), removeMenuItems: true }));
    expect(menuLinks(next)).toEqual(menuLinks(s).slice(0, -1));
    expect(menuLinks(next, 'footer')).toEqual(menuLinks(s, 'footer'));
    expect(() => run(s, off({ removeMenuItems: true }))).toThrow(/4 links go to the Work index/);
    // With only menu items linking to it, taking them out is enough.
    const plain = run(createStarterState('business', 'Riverside Studio', false), {
      type: 'collection.create',
      collectionId: 'work',
      addToNavigation: true
    } as EditOperation);
    const gone = run(plain, off({ removeMenuItems: true }));
    expect(collectionLinkUses(gone, 'work')).toEqual([]);
    expect(menuLinks(gone).length).toBe(menuLinks(plain).length - 1);
  });

  it('points an item its menu must keep at the page instead', () => {
    const s = structuredClone(site());
    const menu = headerMenu(s)!;
    const list = s.components[menu.node.definitionId].properties.links as { min?: number };
    list.min = menuLinks(s).length - 1;
    expect(menuLinks(run(s, off({ pageId: home(s), removeMenuItems: true })))).toHaveLength(list.min);
    list.min++;
    expect(reviewIndexLinks(s, 'work').links.some((l) => l.removable)).toBe(false);
    const next = run(s, off({ pageId: home(s), removeMenuItems: true }));
    expect(menuLinks(next)).toHaveLength(menuLinks(s).length);
    expect(menuLinks(next).at(-1)!.link).toMatchObject({ type: 'page', target: home(s) });
  });

  it('leaves links to terms and entries alone, and still refuses archives that would go', () => {
    const s = structuredClone(site());
    const entry: LinkValue = { type: 'entry', target: 'en_one1' };
    button(draftPage(s), 'n_entry1', entry);
    const next = run(s, off({ pageId: home(s) }));
    expect(linkAt(draftPage(next), 'n_entry1')).toEqual(entry);
    expect(entryLinkUses(next, 'en_one1')).toHaveLength(1);
    button(draftPage(s), 'n_term1', HOMES);
    expect(() => run(s, off({ pageId: home(s) }))).toThrow(
      /1 link goes to the archives of Work’s terms or authors, which go with its index: “See our work” in Plans\./
    );
    expect(reviewIndexLinks(s, 'work').archives).toHaveLength(1);
    const byAuthor = structuredClone(next);
    byAuthor.collections.work.settings.pages = { detail: true, archive: true };
    button(draftPage(byAuthor), 'n_author1', { ...INDEX, authorId: 'au_one' });
    expect(reviewIndexLinks(byAuthor, 'work')).toMatchObject({ links: [], archives: [{ label: 'See our work' }] });
    expect(() => run(byAuthor, off({ pageId: home(s) }))).toThrow(/1 link goes to the archives/);
  });

  it('keeps a required menu’s only item, and one that also links to an archive', () => {
    const s = structuredClone(site());
    const menu = headerMenu(s)!;
    const last = menuLinks(s).at(-1)!;
    menu.node.props.links = [last];
    Object.assign(s.components[menu.node.definitionId].properties.links, { min: undefined, required: true });
    expect(menuLinks(run(s, off({ pageId: home(s), removeMenuItems: true })))).toMatchObject([{ link: { type: 'page' } }]);
    const both = structuredClone(site());
    Object.assign(menuLinks(both).at(-1)!, { more: HOMES });
    expect(reviewIndexLinks(both, 'work').links.some((l) => l.removable)).toBe(false);
    expect(() => run(both, off({ pageId: home(both), removeMenuItems: true }))).toThrow(/1 link goes to the archives/);
  });

  it('refuses a locked header showing its design’s list only when the links would reorder it', () => {
    const s = structuredClone(site());
    const { node } = headerMenu(s)!;
    const open = s.site.pageOrder.filter((id) => !s.pages[id].draft);
    const to = (id: string, link: LinkValue) => ({ id, label: id, link });
    Object.assign(s.components[node.definitionId].properties.links, {
      default: [to('a', INDEX), to('b', { type: 'page', target: open[1] })]
    });
    delete node.props.links;
    node.locked = true;
    s.site.headerMenuOrder = 'follow';
    expect(collectionLinkUses(run(s, off({ pageId: open[0] })), 'work')).toEqual([]);
    expect(() => run(s, off({ pageId: open[2] }))).toThrow(/is locked/);
    // One out of order already is left as it is, as after any other edit.
    Object.assign(s.components[node.definitionId].properties.links, {
      default: [to('b', { type: 'page', target: open[1] }), to('a', { type: 'page', target: open[0] }), to('c', INDEX)]
    });
    const next = run(s, off({ pageId: open[2] }));
    expect(headerMenu(next)!.node.props.links).toBeUndefined();
    expect(collectionLinkUses(next, 'work')).toEqual([]);
  });

  it('keeps each submenu whose link went to itself in a menu whose top level is full', () => {
    const s = structuredClone(site());
    const menu = headerMenu(s)!;
    const item = (id: string, link: LinkValue, sub = false) => ({ id, label: id, link, sub });
    const to: LinkValue = { type: 'page', target: home(s) };
    menu.node.props.links = [
      item('a', INDEX),
      item('a1', to, true),
      item('a2', to, true),
      item('b', to),
      item('c', INDEX),
      item('c1', to, true),
      item('c2', to, true)
    ];
    Object.assign(s.components[menu.node.definitionId].properties.links, { maxTopLevel: 3, min: undefined });
    const next = run(s, off({ pageId: home(s), removeMenuItems: true }));
    expect((menuLinks(next) as unknown as Array<{ id: string; sub?: boolean }>).map((l) => [l.id, !!l.sub])).toEqual([
      ['a1', false],
      ['a2', true],
      ['b', false],
      ['c1', false],
      ['c2', true]
    ]);
  });

  it('refuses a layout given in the same change that links to the index', () => {
    const s = site();
    const archiveTemplate = { rootIds: [], nodes: {} } as unknown as NodeTree;
    button(archiveTemplate, 'n_given1', INDEX);
    expect(() => run(s, off({ pageId: home(s) }, { archiveTemplate }))).toThrow(/Work index/);
  });

  it('points the defaults of fields saved in the same change too', () => {
    const s = run(site(), {
      type: 'collection.update',
      collectionId: 'work',
      fields: {
        more: { type: 'link', label: 'More', default: INDEX },
        note: { type: 'richtext', label: 'Note', default: ['See [all work](collection:work).'] },
        rows: { type: 'list', label: 'Rows', fields: { to: { type: 'link', label: 'To', default: INDEX } } }
      }
    });
    const draft = schemaDraftOf(s.collections.work);
    draft.archive = false;
    draft.fields[0].schema.label = 'Read more';
    const op = schemaUpdateOp(s.collections.work, draft)!;
    expect(op.fields).toBeDefined();
    const next = run(s, { ...op, indexLinks: { pageId: home(s) } });
    expect(next.collections.work.settings.fields!.more).toMatchObject({ label: 'Read more', default: { type: 'page', target: home(s) } });
    expect(JSON.stringify(next.collections.work.settings.fields)).not.toContain('"collection"');
    expect(next.collections.work.settings.fields!.rows).toMatchObject({ fields: { to: { default: { type: 'page', target: home(s) } } } });
    expect(op.fields!.more.default).toEqual(INDEX);
  });

  it('never changes a locked link or one a source writes', () => {
    const locked = structuredClone(site());
    locked.pages[draftPage(locked).id].nodes.n_draft1.locked = true;
    expect(() => run(locked, off({ pageId: home(locked) }))).toThrow(/is locked\. Unlock it to change it/);
    const header = structuredClone(site());
    headerMenu(header)!.node.locked = true;
    expect(() => run(header, off({ pageId: home(header), removeMenuItems: true }))).toThrow(/is locked/);
    expect(() => run(header, off({ removeMenuItems: true }))).toThrow(/is locked/);
    const synced = structuredClone(site());
    synced.collections.work.settings.sourceId = 'src_one' as never;
    expect(() => run(synced, off({ pageId: home(synced) }))).toThrow(/links to the Work index, and its collection is synced/);
  });

  it('is never the assistant’s collection tool’s to send', () => {
    const s = site();
    const grant = { kind: 'schema', action: 'update', collectionId: 'work' } as never;
    expect(collectionGrantRefusal([off({ pageId: home(s) })], grant, s.collections)).toMatch(/never changes the links/);
    expect(collectionGrantRefusal([off({ removeMenuItems: true })], grant, s.collections)).toMatch(/never changes the links/);
  });
});

describe('the choice in a collection’s settings', () => {
  it('names each link with what becomes of it, the menu’s removable ones marked', () => {
    const r = reviewIndexLinks(site(), 'work');
    expect(r.links).toHaveLength(5);
    expect(r.links.filter((l) => l.removable).map((l) => l.use.owner)).toEqual([{ kind: 'shell', id: 'header' } satisfies OwnerRef]);
    expect(r.links.map((l) => [l.use.where, l.use.label])).toEqual([
      ['Header', menuLinks(site()).at(-1)!.label],
      ['Plans', 'See our work'],
      ['Work layout', 'See our work'],
      ['Work (default)', 'More'],
      ['One (Work)', 'all work']
    ]);
  });

  it('tells pages of one title apart by their addresses', () => {
    const s = structuredClone(site());
    draftPage(s).title = s.pages[home(s)].title;
    button(s.pages[home(s)], 'n_home1', INDEX);
    const places = linkPlaces(
      s,
      reviewIndexLinks(s, 'work').links.map((l) => l.use)
    );
    expect(places).toEqual(expect.arrayContaining(['Header', 'Home at /', 'Home at /plans/']));
  });

  it('holds only for the links it was made for, and for a page still published', () => {
    const s = site();
    const { key } = reviewIndexLinks(s, 'work');
    expect(indexLinksChosen(s, 'work', null)).toBeUndefined();
    expect(indexLinksChosen(s, 'work', { key, point: false, remove: false })).toBeUndefined();
    const choice = { key, point: true, pageId: home(s), remove: true };
    const other = Object.values(s.pages).find((p) => p.id !== home(s) && !p.draft)!.id;
    expect(indexLinksChosen(s, 'work', { ...choice, pageId: other, remove: false })).toEqual({ pageId: other });
    // Another page made Home since is not the one chosen.
    const moved = structuredClone(s);
    moved.site.homePageId = other;
    expect(indexLinksChosen(moved, 'work', choice)).toMatchObject({ pageId: home(s) });
    // Nor is another menu item put in the place of the one listed, with the same words.
    const swapped = structuredClone(s);
    menuLinks(swapped).at(-1)!.id = 'it_other';
    expect(indexLinksChosen(swapped, 'work', choice)).toBeUndefined();
    // Nor a link moved to another field under the same words.
    const fields = structuredClone(s);
    const settings = fields.collections.work.settings;
    settings.fields = { again: settings.fields!.more };
    expect(reviewIndexLinks(fields, 'work').links).toHaveLength(5);
    expect(indexLinksChosen(fields, 'work', choice)).toBeUndefined();
    expect(indexLinksChosen(s, 'work', { ...choice, point: false })).toEqual({ removeMenuItems: true });
    expect(indexLinksChosen(s, 'work', choice)).toEqual({ pageId: home(s), removeMenuItems: true });
    expect(indexLinksChosen(s, 'work', { ...choice, pageId: draftPage(s).id })).toEqual({ removeMenuItems: true });
    const more = structuredClone(s);
    button(more.pages[home(s)], 'n_more1', INDEX);
    expect(indexLinksChosen(more, 'work', choice)).toBeUndefined();
  });
});
