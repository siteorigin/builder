/**
 * The component library model (#3460): every component a project has or can use, by group, with its kind, lineage,
 * usage, reach and theme update, its fork families, and the filters a library narrows it with. Insert's lists are
 * projections of it, which must stay what Insert listed before.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import type { SavedComponent } from '@shared/api';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { themeUpdates } from '@engine/theme-updates';
import { definitionHash } from '@shared/definition-hash';
import {
  componentLibrary,
  filterLibrary,
  forkFamilies,
  insertableOwn,
  insertableSaved,
  LIBRARY_SOURCES,
  type InstalledEntry,
  type LibraryEntry
} from '../../src/renderer/src/lib/component-library';
import { projectInsertDefinitions } from '@shared/insert-search';

const run = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops);
const page = (id: string): OwnerRef => ({ kind: 'page', id });
const FOOTER: OwnerRef = { kind: 'shell', id: 'footer' };

/**
 * A blank site with an About page, a Promo design (a Section holding a Callout) placed on Home, a Badge code component
 * placed nowhere, and a Spare design placed nowhere that Badge's code needs.
 */
function site() {
  let s = createStarterState('blank', 'Expo', false);
  const home = page(s.site.homePageId);
  let r = run(s, { type: 'page.create', title: 'About' });
  const about = page(r.results[0].pageId as string);
  r = run(r.state, { type: 'node.insert', owner: home, parentId: null, componentId: 'layout.section' });
  const section = r.results[0].nodeId as string;
  r = run(r.state, { type: 'node.insert', owner: home, parentId: section, slot: 'content', componentId: 'block.callout' });
  r = run(r.state, { type: 'component.createFromNode', owner: home, nodeId: section, name: 'Promo' });
  const promo = r.results[0].definitionId as string;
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
  s.components[badge].dependencies = [spare];
  return { s, home, about, promo, spare, badge };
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
  saved({ id: 'sc_zebra0001', name: 'Zebra band' }),
  saved({ id: 'sc_alpha0001', name: 'Alpha card', kind: 'managed', code: true }),
  saved({ id: 'sc_coded0001', name: 'Coded badge', kind: 'code', code: true })
];

const names = (entries: readonly LibraryEntry[]) => entries.map((e) => e.name);
const installedIn = (entries: readonly LibraryEntry[], id: string) =>
  entries.find((e): e is InstalledEntry => e.source !== 'catalog' && e.source !== 'saved' && e.def.id === id)!;

/** A copy of `from` the way Make unique or Duplicate leaves one: a definition of the project's, made from it. */
function copyOf(s: ProjectState, from: string, id: string, name: string, over: Partial<ComponentDefinition> = {}) {
  s.components[id] = {
    ...structuredClone(s.components[from]),
    id,
    name,
    owner: 'project',
    category: 'custom',
    provenance: { forkedFrom: from, createdBy: 'user' },
    ...over
  };
}

describe('componentLibrary groups (#3460)', () => {
  it('puts each component in its group: the author’s own, the header and footer, installed theme components, the rest of the theme, and the personal library', () => {
    const { s, promo, spare, badge } = site();
    const lib = componentLibrary(s, { saved: SAVED });
    const of = (source: LibraryEntry['source']) => lib.filter((e) => e.source === source);
    expect(names(of('own'))).toEqual(['Badge', 'Promo', 'Spare']);
    expect(of('own').map((e) => (e as InstalledEntry).def.id)).toEqual([badge, promo, spare]);
    // The site's header and footer are the theme's, and listed though they are never inserted.
    expect(of('shell').length).toBeGreaterThan(0);
    for (const e of of('shell')) expect((e as InstalledEntry).def.category).toBe('shell');
    // The Section and Callout Promo is made of are installed theme components.
    expect(of('theme').map((e) => (e as InstalledEntry).def.componentId)).toEqual(
      expect.arrayContaining(['layout.section', 'block.callout'])
    );
    for (const e of of('theme')) expect((e as InstalledEntry).def.owner).toBe('theme');
    // The rest of the active theme: everything it ships that is not installed, its header and footer aside.
    const rest = getTheme(s.site.themeId).components.filter((c) => c.category !== 'shell' && !Object.hasOwn(s.components, c.id));
    expect(rest.length).toBeGreaterThan(0);
    const byName = (a: { name: string }, b: { name: string }) =>
      a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    expect(of('catalog').map((e) => e.key)).toEqual(rest.sort(byName).map((c) => `theme:${c.id}`));
    // The personal library keeps the order it was listed in, each with its own kind.
    expect(of('saved').map((e) => [e.name, e.kind])).toEqual([
      ['Zebra band', 'managed'],
      ['Alpha card', 'managed'],
      ['Coded badge', 'code']
    ]);
    // Groups in order, every key once.
    expect([...new Set(lib.map((e) => e.source))]).toEqual(LIBRARY_SOURCES);
    expect(new Set(lib.map((e) => e.key)).size).toBe(lib.length);
  });

  it('lists a project’s own copy of the shared header with the header and footer, not with its own components', () => {
    const { s } = site();
    const header = Object.values(s.components).find((d) => d.category === 'shell')!;
    copyOf(s, header.id, 'header_copy', 'My header', { category: 'shell' });
    const lib = componentLibrary(s);
    expect(installedIn(lib, 'header_copy').source).toBe('shell');
    expect(forkFamilies(filterLibrary(lib, { sources: ['shell'] }), s).find((r) => r.entry.name === 'My header')?.depth).toBe(1);
  });

  it('offers nothing of a theme the project names but this app doesn’t have', () => {
    const { s } = site();
    const elsewhere = structuredClone(s);
    elsewhere.site.themeId = 'not-installed-here';
    expect(componentLibrary(elsewhere).filter((e) => e.source === 'catalog')).toEqual([]);
  });

  it('works out only the groups asked for', () => {
    const { s } = site();
    expect([...new Set(componentLibrary(s, { sources: ['own', 'saved'], saved: SAVED }).map((e) => e.source))]).toEqual(['own', 'saved']);
  });
});

describe('lineage (#3460)', () => {
  it('names the theme or project component a copy was made from, an import’s source, and the assistant’s', () => {
    const { s, promo } = site();
    const sectionDef = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'layout.section')!;
    const forked = run(s, { type: 'component.fork', definitionId: sectionDef.id });
    const fork = forked.results[0].definitionId as string;
    const st = structuredClone(forked.state);
    copyOf(st, promo, 'promo_copy', 'Promo 2');
    st.components[promo].provenance = { ...st.components[promo].provenance, importedFrom: 'cPromoElsewhere', createdBy: 'ai' };
    const lib = componentLibrary(st);
    expect(installedIn(lib, fork).lineage).toEqual({ copyOf: { id: sectionDef.id, name: sectionDef.name, owner: 'theme' } });
    expect(installedIn(lib, 'promo_copy').lineage).toEqual({ copyOf: { id: promo, name: 'Promo', owner: 'project' } });
    expect(installedIn(lib, promo).lineage).toEqual({ importedFrom: 'cPromoElsewhere', ai: true });
    // A copy whose original has gone is still a copy, of a component the project no longer has.
    delete st.components[promo];
    expect(installedIn(componentLibrary(st), 'promo_copy').lineage).toEqual({ copyOf: { id: promo } });
    // A saved component's is as it was in the project it was saved from.
    const kept = { copyOf: { id: 'cHero', name: 'Hero', owner: 'theme' as const }, ai: true as const };
    expect(
      componentLibrary(st, { sources: ['saved'], saved: [saved({ id: 'sc_kept00001', name: 'Kept', lineage: kept })] })[0].lineage
    ).toEqual(kept);
  });
});

describe('forkFamilies (#3460)', () => {
  /** Promo, a code copy of it, and a design copied from that code copy; Insert's own list with and without Developer mode. */
  function family() {
    const { s, promo } = site();
    copyOf(s, promo, 'promo_code', 'Promo code', { kind: 'code', tree: undefined, source: '<p>Promo</p>\n' });
    copyOf(s, 'promo_code', 'promo_late', 'Late promo', {
      kind: 'managed',
      tree: structuredClone(s.components[promo].tree),
      source: undefined
    });
    copyOf(s, promo, 'promo_alt', 'Alt promo');
    return { s, promo };
  }
  const rows = (s: ProjectState, dev: boolean) => forkFamilies(insertableOwn(s, dev), s).map((r) => [r.entry.name, r.depth]);

  it('sits each copy one step in under the nearest listed component it was copied from, by name', () => {
    const { s } = family();
    expect(rows(s, true)).toEqual([
      ['Badge', 0],
      ['Promo', 0],
      ['Alt promo', 1],
      ['Promo code', 1],
      ['Late promo', 1],
      ['Spare', 0]
    ]);
  });

  it('looks past a copy hidden outside Developer mode to the one it was made from, while its lineage still names its own original', () => {
    const { s } = family();
    expect(rows(s, false)).toEqual([
      ['Promo', 0],
      ['Alt promo', 1],
      ['Late promo', 1],
      ['Spare', 0]
    ]);
    const late = forkFamilies(insertableOwn(s, false), s).find((r) => r.entry.name === 'Late promo')!;
    expect(late.entry.lineage.copyOf).toMatchObject({ id: 'promo_code', name: 'Promo code' });
  });

  it('lists copies of each other (a hand edit) once each rather than lose them', () => {
    const { s, promo } = site();
    copyOf(s, promo, 'loop_a', 'Loop A');
    copyOf(s, 'loop_a', 'loop_b', 'Loop B');
    s.components.loop_a.provenance = { forkedFrom: 'loop_b' };
    const listed = forkFamilies(insertableOwn(s, true), s);
    expect(listed.filter((r) => r.entry.name.startsWith('Loop')).map((r) => [r.entry.name, r.depth])).toEqual([
      ['Loop A', 0],
      ['Loop B', 1]
    ]);
    expect(listed).toHaveLength(insertableOwn(s, true).length);
    // In the whole library they stay among the author’s own, ahead of the groups after it.
    const all = forkFamilies(componentLibrary(s, { saved: SAVED }), s).map((r) => r.entry.source);
    expect(all).toEqual([...all].sort((a, b) => LIBRARY_SOURCES.indexOf(a) - LIBRARY_SOURCES.indexOf(b)));
  });

  it('keeps families within a group, and the personal library in its own order', () => {
    const { s, promo } = site();
    const sectionDef = Object.values(s.components).find((d) => d.owner === 'theme' && d.componentId === 'layout.section')!;
    copyOf(s, sectionDef.id, 'section_copy', 'My section');
    const all = forkFamilies(componentLibrary(s, { saved: SAVED }), s);
    // A project copy of a theme design is the author’s own: it starts a family among them, not under the theme’s.
    expect(all.find((r) => r.entry.name === 'My section')).toMatchObject({ depth: 0, entry: { source: 'own' } });
    expect(all.filter((r) => r.entry.source === 'saved').map((r) => r.entry.name)).toEqual(['Zebra band', 'Alpha card', 'Coded badge']);
    expect(all.map((r) => r.entry.source)).toEqual(
      [...all.map((r) => r.entry.source)].sort((a, b) => LIBRARY_SOURCES.indexOf(a) - LIBRARY_SOURCES.indexOf(b))
    );
    expect(
      installedIn(
        all.map((r) => r.entry),
        promo
      )
    ).toBeDefined();
  });
});

describe('usage and reach (#3460)', () => {
  it('follows a theme component through the designs it is in, out to the pages they are on, and through the shared footer', () => {
    const { s, home, about, promo } = site();
    const placed = run(s, { type: 'node.insert', owner: about, parentId: null, definitionId: promo }).state;
    const callout = Object.values(placed.components).find((d) => d.owner === 'theme' && d.componentId === 'block.callout')!.id;
    const entry = installedIn(componentLibrary(placed), callout);
    // The Callout is placed once, inside Promo's design, and Promo is on Home and About.
    expect(entry.usage).toMatchObject({ count: 1, status: 'used', places: ['In Promo'] });
    expect(entry.reach).toMatchObject({ placements: 1, appears: 2, pages: 2, everyPage: false });
    expect(entry.reach.titles).toEqual(expect.arrayContaining([placed.pages[home.id].title, 'About']));
    const inFooter = run(placed, { type: 'node.insert', owner: FOOTER, parentId: null, definitionId: callout }).state;
    expect(installedIn(componentLibrary(inFooter), callout).reach).toMatchObject({
      placements: 2,
      everyPage: true,
      text: '2 placements shown on every page'
    });
  });

  it('says what an unplaced component is: needed by code, or not used', () => {
    const { s, spare, badge } = site();
    const lib = componentLibrary(s);
    expect(installedIn(lib, spare).usage).toMatchObject({ count: 0, status: 'needed', short: 'Needed by code' });
    expect(installedIn(lib, badge).usage).toMatchObject({ count: 0, status: 'unused', short: 'Not used' });
    expect(installedIn(lib, badge).reach.text).toBe('Not placed anywhere yet');
  });

  it('works usage out once a state, when first read', () => {
    const { s, promo } = site();
    const a = installedIn(componentLibrary(s), promo);
    const b = installedIn(componentLibrary(s), promo);
    expect(a.usage).toBe(b.usage);
    expect(a.reach).toBe(b.reach);
  });
});

describe('theme updates (#3460)', () => {
  it('says which installed theme components can take the theme’s newer version, which are held back and why, and which are current', () => {
    const { s, about } = site();
    const placed = run(s, { type: 'node.insert', owner: about, parentId: null, componentId: 'hero.centered' }).state;
    const theme = Object.values(placed.components).filter((d) => d.owner === 'theme');
    const hero = theme.find((d) => d.componentId === 'hero.centered')!;
    const header = theme.find((d) => d.category === 'shell')!;
    const callout = theme.find((d) => d.componentId === 'block.callout')!;
    const st = structuredClone(placed);
    // Older versions the lock records: the theme's current one can replace the hero, but Promo is built on the callout.
    for (const d of [hero, callout]) {
      st.components[d.id] = { ...st.components[d.id], description: 'An older version.' };
      st.themeLock.components[d.id] = { ...st.themeLock.components[d.id], hash: definitionHash(st.components[d.id]) };
    }
    // The header changed outside the theme: its lock no longer matches, so it is kept as it is.
    st.components[header.id] = { ...st.components[header.id], description: 'Edited by hand.' };
    const updates = themeUpdates(st);
    expect(updates.available.map((u) => u.id)).toEqual([hero.id]);
    expect(updates.kept.map((k) => k.id).sort()).toEqual([header.id, callout.id].sort());
    const lib = componentLibrary(st, { updates });
    expect(installedIn(lib, hero.id).update).toEqual({ status: 'available' });
    for (const d of [header, callout])
      expect(installedIn(lib, d.id).update).toEqual({ status: 'kept', reason: updates.kept.find((k) => k.id === d.id)!.reason });
    expect(installedIn(lib, callout.id).update).toMatchObject({ reason: expect.stringContaining('Promo') });
    for (const d of theme.filter((d) => ![hero.id, header.id, callout.id].includes(d.id)))
      expect(installedIn(lib, d.id).update).toEqual({ status: 'current' });
    // The project's own components have no theme update, and none is said without the project's updates (read-only).
    for (const e of lib.filter((e) => e.source === 'own')) expect(e).not.toHaveProperty('update');
    for (const e of componentLibrary(st)) expect(e).not.toHaveProperty('update');
  });
});

describe('filterLibrary (#3460)', () => {
  it('narrows by group, kind and usage together, keeping the order', () => {
    const { s, promo, spare, badge } = site();
    const lib = componentLibrary(s, { saved: SAVED });
    expect(names(filterLibrary(lib, { sources: ['own'] }))).toEqual(['Badge', 'Promo', 'Spare']);
    expect(names(filterLibrary(lib, { sources: ['own', 'saved'], kinds: ['code'] }))).toEqual(['Badge', 'Coded badge']);
    expect(filterLibrary(lib, { sources: ['own'], usage: ['used'] }).map((e) => (e as InstalledEntry).def.id)).toEqual([promo]);
    expect(filterLibrary(lib, { usage: ['needed'] }).map((e) => (e as InstalledEntry).def.id)).toEqual([spare]);
    expect(filterLibrary(lib, { sources: ['own'], usage: ['unused'] }).map((e) => (e as InstalledEntry).def.id)).toEqual([badge]);
    expect(
      filterLibrary(lib, { sources: ['own'], kinds: ['managed'], usage: ['unused', 'needed'] }).map((e) => (e as InstalledEntry).def.id)
    ).toEqual([spare]);
    expect(
      filterLibrary(lib, { sources: ['own'], kinds: ['code'], usage: ['used', 'unused'] }).map((e) => (e as InstalledEntry).def.id)
    ).toEqual([badge]);
    // Nothing of the theme's catalogue or the personal library is placed here.
    expect(filterLibrary(lib, { sources: ['catalog', 'saved'], usage: ['unused'] })).toHaveLength(
      lib.filter((e) => e.source === 'catalog' || e.source === 'saved').length
    );
    expect(filterLibrary(lib, { sources: ['catalog', 'saved'], usage: ['used', 'needed'] })).toEqual([]);
    // A kind of the theme's: the Section is placed, inside Promo.
    expect(filterLibrary(lib, { sources: ['theme'], usage: ['used'] }).map((e) => (e as InstalledEntry).def.componentId)).toContain(
      'layout.section'
    );
    // An empty choice matches nothing; a filter left out narrows nothing.
    expect(filterLibrary(lib, { kinds: [] })).toEqual([]);
    expect(filterLibrary(lib, {})).toEqual(lib);
  });
});

describe('Insert’s projections (#3460)', () => {
  it('lists the same own components as Insert, the + on the canvas and the command menu, in the same order', () => {
    const { s } = site();
    copyOf(s, Object.values(s.components).find((d) => d.category === 'shell')!.id, 'header_copy', 'My header', { category: 'shell' });
    const promo = Object.values(s.components).find((d) => d.name === 'Promo')!.id;
    copyOf(s, promo, 'card_10', 'Card 10', { provenance: { createdBy: 'user' } });
    copyOf(s, promo, 'card_2', 'card 2', { provenance: { createdBy: 'user' } });
    expect(names(insertableOwn(s, false))).toEqual(['card 2', 'Card 10', 'Promo', 'Spare']);
    for (const dev of [false, true]) expect(insertableOwn(s, dev).map((e) => e.def)).toEqual(projectInsertDefinitions(s, dev));
  });

  it('lists the personal library in its order, one that would bring code only in Developer mode', () => {
    const { s } = site();
    expect(names(insertableSaved(s, SAVED, false))).toEqual(['Zebra band']);
    expect(names(insertableSaved(s, SAVED, true))).toEqual(['Zebra band', 'Alpha card', 'Coded badge']);
  });
});
