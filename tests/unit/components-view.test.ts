/**
 * The Components tab's view of the library (#3469): its four groups, fork families nested under Your components, the
 * theme's installed components and the rest of its catalogue as one list, each card's one badge and reach line, and
 * the search and filters that narrow them.
 */
import { describe, expect, it } from 'vitest';
import type { OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { SavedComponent } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { findTheme, getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { componentLibrary, type LibraryEntry } from '../../src/renderer/src/lib/component-library';
import {
  badgeOf,
  cardCopy,
  componentsFilters,
  componentsView,
  editedNote,
  inUse,
  reachLine,
  searchText,
  type ComponentsQuery
} from '../../src/renderer/src/lib/components-view';
import { isVersionOf, versionIndex } from '@shared/component-lineage';
import { rebuiltProject } from './fixtures/rebuilt-switch';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops);
const page = (id: string): OwnerRef => ({ kind: 'page', id });

/**
 * A blank site with an About page: a Promo design placed on Home and About, a Spare design placed nowhere, a Badge
 * code component, a copy of Promo, an AI-made Hero band, and a copy of the theme's Callout.
 */
function site() {
  let s = createStarterState('blank', 'Expo', false);
  const home = page(s.site.homePageId);
  let r = run(s, { type: 'page.create', title: 'About' });
  const about = page(r.results[0].pageId as string);
  r = run(r.state, { type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' });
  r = run(r.state, { type: 'component.createFromNode', owner: home, nodeId: r.results[0].nodeId as string, name: 'Promo' });
  const promo = r.results[0].definitionId as string;
  r = run(r.state, { type: 'node.insert', owner: about, parentId: null, definitionId: promo });
  // A Callout of the theme's, in a Section on About.
  r = run(r.state, { type: 'node.insert', owner: about, parentId: null, componentId: 'layout.section' });
  r = run(r.state, {
    type: 'node.insert',
    owner: about,
    parentId: r.results[0].nodeId as string,
    slot: 'content',
    componentId: 'block.callout'
  });
  r = run(r.state, { type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' });
  r = run(r.state, { type: 'component.createFromNode', owner: home, nodeId: r.results[0].nodeId as string, name: 'Spare' });
  const spare = r.results[0].definitionId as string;
  const onHome = Object.values(r.state.pages[home.id].nodes).find((n) => n.kind === 'instance' && n.definitionId === spare)!.id;
  r = run(
    r.state,
    { type: 'node.remove', owner: home, nodeId: onHome },
    { type: 'component.createCode', name: 'Badge', source: '<span class="badge">New</span>\n' }
  );
  const badge = r.results[1].definitionId as string;
  s = structuredClone(r.state);
  // A copy of Promo (Make unique), an AI-made design, and a copy of one of the theme's designs (Edit everywhere).
  s.components.pc_copy = {
    ...structuredClone(s.components[promo]),
    id: 'pc_copy',
    name: 'Promo copy',
    provenance: { forkedFrom: promo, createdBy: 'user' }
  };
  s.components.pc_ai = {
    ...structuredClone(s.components[spare]),
    id: 'pc_ai',
    name: 'Hero band',
    description: 'A tall opening band',
    tags: ['banner'],
    provenance: { createdBy: 'ai' }
  };
  const callout = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'block.callout')!;
  s.components.pc_mine = {
    ...structuredClone(s.components[spare]),
    id: 'pc_mine',
    name: 'My band',
    provenance: { forkedFrom: callout.id, createdBy: 'user' }
  };
  // One of the theme's components installed and placed nowhere (an Undo leaves one so).
  const idle = getTheme(s.site.themeId).components.find((c) => c.category !== 'shell' && !Object.hasOwn(s.components, c.id))!;
  s.components[idle.id] = structuredClone(idle);
  return { s, home, about, promo, spare, badge, callout, idle };
}

const saved = (over: Partial<SavedComponent> & Pick<SavedComponent, 'id' | 'name'>): SavedComponent => ({
  digest: 'a'.repeat(24),
  role: 'section',
  kind: 'managed',
  code: false,
  savedAt: '2026-11-01T00:00:00.000Z',
  ...over
});
const SAVED = [
  saved({ id: 'sc_zebra0001', name: 'Zebra band', from: 'Old site', category: 'commerce', tags: ['pricing'] }),
  saved({ id: 'sc_alpha0001', name: 'Alpha card' })
];

const Q = (over: Partial<ComponentsQuery> = {}): ComponentsQuery => ({ query: '', filter: 'all', developerMode: false, ...over });
const rowsOf = (groups: ReturnType<typeof componentsView>, id: string) => groups.find((g) => g.id === id)!.rows;
const namesOf = (groups: ReturnType<typeof componentsView>, id: string) => rowsOf(groups, id).map((r) => r.entry.name);
const entry = (lib: readonly LibraryEntry[], name: string) => lib.find((e) => e.name === name)!;

describe('the Components tab’s groups (#3469)', () => {
  it('lists Your components with copies nested, the header and footer, the personal library, and the theme’s whole catalogue last, in that order', () => {
    const { s } = site();
    const lib = componentLibrary(s, { saved: SAVED });
    const groups = componentsView(lib, s, Q());
    expect(groups.map((g) => g.label)).toEqual(['Your components', 'Header and footer', 'Saved across projects', 'Theme components']);
    expect(rowsOf(groups, 'own').map((r) => [r.entry.name, r.depth])).toEqual([
      ['Badge', 0],
      ['Hero band', 0],
      ['My band', 0],
      ['Promo', 0],
      ['Promo copy', 1],
      ['Spare', 0]
    ]);
    expect(rowsOf(groups, 'shell').length).toBeGreaterThan(0);
    // The installed theme components and the rest of the catalogue, each part by name.
    const theme = rowsOf(groups, 'theme').map((r) => r.entry);
    expect(theme.some((e) => e.source === 'theme') && theme.some((e) => e.source === 'catalog')).toBe(true);
    for (const sec of groups.find((g) => g.id === 'theme')!.sections!) {
      const names = sec.rows.map((r) => r.entry.name);
      expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })));
    }
    // The personal library in the order it was listed.
    expect(namesOf(groups, 'saved')).toEqual(['Zebra band', 'Alpha card']);
    for (const g of groups) expect(g.total).toBe(g.rows.length);
  });

  it('splits the theme group into what the site has, then the rest of the catalogue a category at a time in Insert’s order', () => {
    const { s, callout, idle } = site();
    const groups = componentsView(componentLibrary(s), s, Q());
    const theme = groups.find((g) => g.id === 'theme')!;
    const [here, ...categories] = theme.sections!;
    expect(here).toMatchObject({ id: 'site', label: 'On this site' });
    expect(here.rows.every((r) => r.entry.source === 'theme' && inUse(r.entry))).toBe(true);
    expect(here.rows.map((r) => r.entry.name)).toContain(callout.name);
    // Installed but placed nowhere, it is not on the site: it is listed with its category.
    expect(here.rows.map((r) => r.entry.name)).not.toContain(idle.name);
    expect(categories.length).toBeGreaterThan(1);
    expect(categories.every((c) => c.id.startsWith('category:') && c.rows.length > 0 && c.rows.every((r) => !inUse(r.entry)))).toBe(true);
    expect(categories.some((c) => c.rows.some((r) => r.entry.name === idle.name))).toBe(true);
    const order = ['hero', 'content', 'media', 'social-proof', 'conversion', 'commerce', 'layout'];
    const ranks = categories.map((c) => order.indexOf(c.id.slice('category:'.length))).map((i) => (i < 0 ? order.length : i));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    // The group's rows are its parts' rows, in the same order; the other groups have no parts.
    expect(theme.rows).toEqual(theme.sections!.flatMap((sec) => sec.rows));
    expect(groups.filter((g) => g.id !== 'theme').every((g) => g.sections === undefined)).toBe(true);
    // In use leaves only what the site has and places.
    const used = componentsView(componentLibrary(s), s, Q({ filter: 'used' })).find((g) => g.id === 'theme')!;
    expect(used.sections!.map((sec) => sec.id)).toEqual(['site']);
    expect(used.rows.map((r) => r.entry.name)).not.toContain(idle.name);
    expect(used.rows.every((r) => inUse(r.entry))).toBe(true);
  });
});

describe('the Components tab’s search and filters', () => {
  it('searches name, description, tags and category, the personal library’s included', () => {
    const { s } = site();
    const lib = componentLibrary(s, { saved: SAVED });
    expect(namesOf(componentsView(lib, s, Q({ query: 'hero' })), 'own')).toEqual(['Hero band']);
    expect(namesOf(componentsView(lib, s, Q({ query: 'tall opening' })), 'own')).toEqual(['Hero band']);
    expect(namesOf(componentsView(lib, s, Q({ query: 'banner' })), 'own')).toEqual(['Hero band']);
    expect(namesOf(componentsView(lib, s, Q({ query: 'pricing' })), 'saved')).toEqual(['Zebra band']);
    // By its category's key and the word the editor shows for it (commerce is Shop).
    expect(namesOf(componentsView(lib, s, Q({ query: 'commerce' })), 'saved')).toEqual(['Zebra band']);
    expect(namesOf(componentsView(lib, s, Q({ query: 'shop' })), 'saved')).toEqual(['Zebra band']);
    // Tags that aren't words (a definition imported as it came) are left out rather than breaking the search.
    const odd = componentLibrary({ ...s, components: { ...s.components, pc_ai: { ...s.components.pc_ai, tags: 'banner' as never } } });
    expect(searchText(entry(odd, 'Hero band'))).not.toContain('b a n n e r');
    // Nor does a category or a tag that can't be read as words (a hand edit).
    const hostile = { toString: 1, valueOf: 1 };
    const worse = componentLibrary({
      ...s,
      components: { ...s.components, pc_ai: { ...s.components.pc_ai, category: hostile as never, tags: [hostile, 'banner'] as never } }
    });
    expect(searchText(entry(worse, 'Hero band'))).toContain('banner');
    const shell = componentsView(lib, s, Q({ query: 'shell' }));
    expect(rowsOf(shell, 'shell').length).toBeGreaterThan(0);
    // A theme's components are found by the theme's name, which the tab shows over their group.
    const themeName = findTheme(s.site.themeId)!.name;
    const byTheme = componentsView(lib, s, Q({ query: themeName }));
    expect(rowsOf(byTheme, 'theme').length).toBe(rowsOf(componentsView(lib, s, Q()), 'theme').length);
    expect(rowsOf(byTheme, 'own')).toEqual([]);
    // A searched name's part comes first, ahead of what the site uses, found only by its words.
    const offered = componentsView(lib, s, Q())
      .find((g) => g.id === 'theme')!
      .sections!.find((sec) => sec.id !== 'site')!.rows[0].entry;
    const byName = componentsView(lib, s, Q({ query: offered.name })).find((g) => g.id === 'theme')!.sections!;
    expect(byName[0].rows.some((r) => r.entry.name === offered.name)).toBe(true);
    // A search that finds nothing leaves every group empty.
    expect(componentsView(lib, s, Q({ query: 'zzzz-nothing' })).every((g) => !g.rows.length)).toBe(true);
  });

  it('offers All, In use and Unused on this site, and Made with AI, and Code only in Developer mode', () => {
    expect(componentsFilters(false).map((f) => f.label)).toEqual(['All', 'In use on this site', 'Unused on this site', 'Made with AI']);
    expect(componentsFilters(true).map((f) => f.label)).toEqual([
      'All',
      'In use on this site',
      'Unused on this site',
      'Made with AI',
      'Code'
    ]);
  });

  it('filters by usage, by the AI, and by code', () => {
    const { s } = site();
    const lib = componentLibrary(s, { saved: SAVED });
    const used = componentsView(lib, s, Q({ filter: 'used' }));
    // Spare is needed by nothing here, so it is unused; Promo and its copy's original are placed.
    expect(namesOf(used, 'own')).toEqual(['Promo']);
    expect(rowsOf(used, 'saved')).toEqual([]);
    expect(rowsOf(used, 'theme').every((r) => r.entry.source === 'theme')).toBe(true);
    const unused = componentsView(lib, s, Q({ filter: 'unused' }));
    // A copy whose original is filtered out starts a family of its own.
    expect(rowsOf(unused, 'own').map((r) => [r.entry.name, r.depth])).toEqual([
      ['Badge', 0],
      ['Hero band', 0],
      ['My band', 0],
      ['Promo copy', 0],
      ['Spare', 0]
    ]);
    // The personal library is neither used nor unused on this site: Unused leaves it out as In use does.
    expect(namesOf(unused, 'saved')).toEqual([]);
    // Nor is the theme's catalogue: Unused is what the site has and places nowhere, a list to clean up.
    expect(rowsOf(unused, 'theme').length).toBeGreaterThan(0);
    expect(rowsOf(unused, 'theme').every((r) => r.entry.source === 'theme' && !inUse(r.entry))).toBe(true);
    const ai = componentsView(lib, s, Q({ filter: 'ai' }));
    expect(ai.flatMap((g) => g.rows.map((r) => r.entry.name))).toEqual(['Hero band']);
    // Code is every code component, the theme's among them.
    const code = componentsView(lib, s, Q({ filter: 'code', developerMode: true }));
    expect(namesOf(code, 'own')).toEqual(['Badge']);
    expect(code.flatMap((g) => g.rows).every((r) => r.entry.kind === 'code')).toBe(true);
    // Outside Developer mode, Code is not offered and narrows nothing.
    expect(componentsView(lib, s, Q({ filter: 'code' }))).toEqual(componentsView(lib, s, Q()));
  });
});

describe('a Components card', () => {
  it('shows at most one badge, the first that holds', () => {
    const { s, callout } = site();
    const lib = componentLibrary(s, { saved: SAVED });
    const badge = (name: string) => badgeOf(entry(lib, name))?.label ?? null;
    expect(badge('Hero band')).toBe('Made with AI');
    expect(badge('Badge')).toBe('Code');
    // That a component is code is Developer mode's to say.
    expect(badgeOf(entry(lib, 'Badge'), false)).toBeNull();
    expect(badgeOf(entry(lib, 'Hero band'), false)?.label).toBe('Made with AI');
    expect(badge('My band')).toBe(`Copy of the theme’s ${callout.name}`);
    // One placed nowhere says so on its reach line, not in a badge.
    expect(badge('Spare')).toBeNull();
    expect(badge('Promo')).toBeNull();
    // A copy of the project's own component has no badge of its own for it: it sits under its original.
    expect(badge('Promo copy')).toBeNull();
    // The theme's components say nothing but an update, and the personal library isn't called unused: it isn't the site's yet.
    expect(
      lib.filter((e) => e.source === 'theme' || e.source === 'catalog' || e.source === 'saved').every((e) => badgeOf(e) === null)
    ).toBe(true);
    expect(lib.some((e) => (e.source === 'theme' || e.source === 'catalog') && e.kind === 'code')).toBe(true);
    // Made with AI comes before Code, and both before a copy of the theme's.
    const both = structuredClone(s);
    both.components.pc_ai = {
      ...both.components.pc_ai,
      kind: 'code',
      source: '<div />\n',
      tree: undefined,
      provenance: { createdBy: 'ai', forkedFrom: callout.id }
    };
    both.components.pc_mine = { ...both.components.pc_mine, kind: 'code', source: '<div />\n', tree: undefined };
    const overlap = componentLibrary(both);
    expect(badgeOf(entry(overlap, 'Hero band'))?.label).toBe('Made with AI');
    expect(badgeOf(entry(overlap, 'My band'))?.label).toBe('Code');
  });

  it('puts Update available first', () => {
    const { s, callout } = site();
    const header = Object.values(s.components).find((d) => d.owner === 'theme' && d.category === 'shell')!;
    const lib = componentLibrary(s, { updates: { available: [{ id: callout.id }, { id: header.id }], kept: [] } as never });
    expect(badgeOf(entry(lib, callout.name))?.label).toBe('Update available');
    // The theme's header and footer too.
    expect(badgeOf(lib.find((e) => e.key === `def:${header.id}`)!)?.label).toBe('Update available');
    // Kept back, or current, says nothing.
    const kept = componentLibrary(s, { updates: { available: [], kept: [{ id: callout.id, reason: 'Edited here' }] } as never });
    expect(badgeOf(entry(kept, callout.name))).toBeNull();
  });

  it('says how far a component reaches, or where it stands when it is placed nowhere', () => {
    const { s } = site();
    const lib = componentLibrary(s, { saved: SAVED });
    // Placed once on each page it is on: only the pages.
    expect(reachLine(entry(lib, 'Promo'))).toBe('On 2 pages');
    expect(reachLine(entry(lib, 'Spare'))).toBe('Not used yet');
    // Under the Saved across projects heading: where from.
    expect(reachLine(entry(lib, 'Zebra band'))).toBe('From Old site');
    expect(reachLine(entry(lib, 'Alpha card'))).toBe('In your library');
    // One the site doesn't have yet says what it is, by its description's opening, under More from the theme.
    const offered = lib.find((e) => e.source === 'catalog' && e.description.trim())!;
    expect(reachLine(offered)).toBe(offered.description.trim().split(/[:.;]/)[0].trim());
    expect(reachLine({ ...offered, description: '' } as LibraryEntry)).toBe('Not on this site yet');
    // A component only code needs says so.
    const needed = structuredClone(s);
    needed.components[Object.keys(needed.components).find((id) => needed.components[id].name === 'Badge')!].dependencies = [
      Object.keys(needed.components).find((id) => needed.components[id].name === 'Spare')!
    ];
    expect(reachLine(entry(componentLibrary(needed), 'Spare'))).toBe('Needed by code');
  });
});

describe('a Components card’s Copy (#3473)', () => {
  it('copies the component, or for a theme’s the author has a version of, asks which: the original or theirs', () => {
    const { s, callout, promo } = site();
    const lib = componentLibrary(s, { saved: SAVED });
    const versions = versionIndex(s.components);
    expect(cardCopy(entry(lib, 'Promo'), versions)).toEqual({ kind: 'copy', target: { definitionId: promo, name: 'Promo' } });
    // My band is the author's copy of the theme's Callout: Callout's card says so and offers both.
    expect(cardCopy(entry(lib, callout.name), versions)).toEqual({
      kind: 'choose',
      original: { definitionId: callout.id, name: callout.name },
      versions: [{ definitionId: 'pc_mine', name: 'My band' }]
    });
    expect(editedNote(entry(lib, callout.name), versions)).toBe('Your edited copy: My band');
    // The author's own copy of their own is no theme version: Promo copies itself, and says nothing of Promo copy.
    expect(editedNote(entry(lib, 'Promo'), versions)).toBeNull();
    // A theme component with no version of the author's copies at once, installed or only in the catalogue.
    const catalog = lib.find((e) => e.source === 'catalog')!;
    expect(cardCopy(catalog, versions)).toEqual({
      kind: 'copy',
      target: { definitionId: (catalog as { def: { id: string } }).def.id, name: catalog.name }
    });
  });

  it('finds a version through a copy of a copy, and of an original the project no longer has installed', () => {
    const { s, callout } = site();
    const t = structuredClone(s);
    t.components.pc_again = {
      ...structuredClone(t.components.pc_mine),
      id: 'pc_again',
      name: 'My band again',
      provenance: { forkedFrom: 'pc_mine', createdBy: 'user' }
    };
    // The original goes from the project (its placements switched to the author's copy): its card is the catalogue's.
    for (const page of Object.values(t.pages))
      for (const [id, n] of Object.entries(page.nodes))
        if (n.kind === 'instance' && n.definitionId === callout.id) (page.nodes[id] as { definitionId: string }).definitionId = 'pc_mine';
    delete t.components[callout.id];
    expect(isVersionOf(t.components, t.components.pc_again, callout.id)).toBe(true);
    const lib = componentLibrary(t);
    const card = lib.find((e) => e.key === `theme:${callout.id}`)!;
    expect(card.source).toBe('catalog');
    const versions = versionIndex(t.components);
    expect(editedNote(card, versions)).toBe('You have 2 edited copies');
    expect(cardCopy(card, versions)).toMatchObject({ kind: 'choose', versions: [{ name: 'My band' }, { name: 'My band again' }] });
    // A hop recorded as anything but words (a hand edit) ends the walk rather than throwing.
    const odd = structuredClone(t);
    (odd.components.pc_mine.provenance as unknown as { forkedFrom: unknown }).forkedFrom = { toString: null };
    expect(isVersionOf(odd.components, odd.components.pc_again, callout.id)).toBe(false);
    expect(() => versionIndex(odd.components)).not.toThrow();
    // A loop in a hand-edited project ends.
    t.components.pc_mine.provenance = { forkedFrom: 'pc_again' };
    expect(isVersionOf(t.components, t.components.pc_again, callout.id)).toBe(false);
  });

  it('recognises a design rebuilt from a theme component by the AI as the author’s version (#3479)', () => {
    const { state, cta, mine } = rebuiltProject();
    // Kept by a Make it my own run, which records the AI made it.
    state.components[mine] = { ...state.components[mine], provenance: { ...state.components[mine].provenance, createdBy: 'ai' } };
    const lib = componentLibrary(state);
    const card = lib.find((e) => e.key === `def:${cta}`)!;
    const versions = versionIndex(state.components);
    expect(cardCopy(card, versions)).toEqual({
      kind: 'choose',
      original: { definitionId: cta, name: card.name },
      versions: [{ definitionId: mine, name: 'My call to action' }]
    });
    expect(editedNote(card, versions)).toBe('Your edited copy: My call to action');
    // Its placements switched to it, the original still lists it, and still copies either.
    const switched = structuredClone(state);
    for (const page of Object.values(switched.pages))
      for (const n of Object.values(page.nodes)) if (n.kind === 'instance' && n.definitionId === cta) n.definitionId = mine;
    expect(
      cardCopy(
        componentLibrary(switched).find((e) => e.key === `def:${cta}`)!,
        versionIndex(switched.components)
      )
    ).toMatchObject({ kind: 'choose', versions: [{ definitionId: mine }] });
  });

  it('copies nothing from the header and footer, or the personal library, and says why', () => {
    const { s } = site();
    const lib = componentLibrary(s, { saved: SAVED });
    const versions = versionIndex(s.components);
    expect(
      cardCopy(
        lib.find((e) => e.source === 'shell')!,
        versions
      )
    ).toEqual({ kind: 'refused', reason: 'The header and footer are shared by every page that shows them, so they aren’t copied.' });
    expect(cardCopy(entry(lib, 'Zebra band'), versions)).toMatchObject({ kind: 'refused', reason: expect.stringMatching(/Insert it/) });
  });
});
