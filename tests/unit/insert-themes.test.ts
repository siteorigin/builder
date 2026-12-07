/**
 * Insert's components from every installed theme (#3797): the site's theme's sections and blocks as before, every
 * other offered theme's beside them under its name, placed from that theme (node.insert's packId, #3796) by a click
 * and by a drag alike, with their own thumbnails and variants. Development fixtures stay out.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { findTheme, listThemes, registerPacks } from '@catalogue/index';
import type { ThemePack } from '@catalogue/pack';
import { applyOperations } from '@pipeline/apply';
import { catalogueRole } from '@engine/insert-role';
import {
  ALL_VIEW,
  foreignRootRefusal,
  insertThemes,
  settledView,
  SITE_VIEW,
  themeComponentItems,
  viewShows
} from '../../src/renderer/src/lib/insert-themes';
import { searchItems } from '@shared/insert-search';
import { insertOps, insertRole, slotRefusal, type InsertAt } from '@shared/insert-at';
import { incomingOrder } from '../../src/renderer/src/lib/insert-drop';
import { restorePacks } from './fixtures/packs';

const ALT = 'foundation-alt';

/**
 * The development fixture as an installed theme of its own design ("Aurora"): its split hero is a content block that
 * sets its own CSS order, where the site theme's is a hero section with none, under the same component ID and name.
 */
function aurora(p: ThemePack): ThemePack {
  const components = p.components.map((c): ComponentDefinition => {
    if (c.componentId !== 'hero.split') return c;
    const site = findTheme('foundation')!.components.find((d) => d.componentId === 'hero.split')!;
    return {
      ...c,
      name: site.name,
      category: 'content',
      insertAs: 'element',
      kind: 'managed',
      tree: { rootIds: ['r'], nodes: { r: { kind: 'element', id: 'r', tag: 'div', children: [], styles: { base: { order: 2 } } } } }
    };
  });
  return { ...p, name: 'Aurora', devOnly: false, components };
}

let fixture: ThemePack[];
beforeAll(() => {
  fixture = listThemes();
  registerPacks(fixture.map((p) => (p.id === ALT ? aurora(p) : p)));
});
afterAll(() => restorePacks());

const blank = (): ProjectState => createStarterState('blank', 'Kowhai Studio', false, 'foundation');
const page = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });

describe('the themes Insert offers', () => {
  it('lists the site theme first, then the others, and leaves development fixtures out', () => {
    const s = blank();
    expect(insertThemes(s).map((p) => p.id)).toEqual(['foundation', ALT]);
    // A live session's guest is offered the site's theme alone: another theme's install is the host's.
    expect(insertThemes(s, true).map((p) => p.id)).toEqual(['foundation']);
    try {
      // The site's theme leads, wherever the registry has it.
      registerPacks([...fixture.filter((p) => p.id === ALT).map(aurora), ...fixture.filter((p) => p.id !== ALT)]);
      expect(insertThemes(s).map((p) => p.id)).toEqual(['foundation', ALT]);
      // As shipped, the fixture is a development one: never offered.
      registerPacks(fixture);
      expect(insertThemes(s).map((p) => p.id)).toEqual(['foundation']);
      expect(themeComponentItems(s, insertThemes(s), false).some((it) => it.theme.id === ALT)).toBe(false);
    } finally {
      registerPacks(fixture.map((p) => (p.id === ALT ? aurora(p) : p)));
    }
  });

  it('browses the site theme by default, every theme, or one, and falls back to the site’s when the one chosen is gone', () => {
    const s = blank();
    const packs = insertThemes(s);
    expect(settledView(SITE_VIEW, packs, 'foundation')).toBe(SITE_VIEW);
    expect(settledView(ALL_VIEW, packs, 'foundation')).toBe(ALL_VIEW);
    expect(settledView(ALT, packs, 'foundation')).toBe(ALT);
    expect(settledView('foundation', packs, 'foundation')).toBe(SITE_VIEW);
    expect(settledView('removed-theme', packs, 'foundation')).toBe(SITE_VIEW);
    // With no other theme, every theme is the site's alone.
    expect(settledView(ALL_VIEW, packs.slice(0, 1), 'foundation')).toBe(SITE_VIEW);
    expect([viewShows(SITE_VIEW, 'foundation', 'foundation'), viewShows(SITE_VIEW, ALT, 'foundation')]).toEqual([true, false]);
    expect([viewShows(ALL_VIEW, 'foundation', 'foundation'), viewShows(ALL_VIEW, ALT, 'foundation')]).toEqual([true, true]);
    expect([viewShows(ALT, 'foundation', 'foundation'), viewShows(ALT, ALT, 'foundation')]).toEqual([false, true]);
  });
});

describe('another theme’s components in Insert', () => {
  it('tells two themes’ components of one name apart by key, group, theme and thumbnail, and places each from its theme', () => {
    const s = blank();
    const items = themeComponentItems(s, insertThemes(s), false);
    const [own, other] = [items.find((it) => it.key === 's:hero.split')!, items.find((it) => it.key === `s:${ALT}:hero.split`)!];
    expect(own.name).toBe(other.name);
    expect(own).toMatchObject({
      kind: 'section',
      group: 'Heroes & intros',
      spec: { componentId: 'hero.split' },
      theme: { id: 'foundation', own: true }
    });
    expect(own.spec).not.toHaveProperty('packId');
    expect(other).toMatchObject({
      kind: 'block',
      group: 'Blocks from Aurora',
      spec: { componentId: 'hero.split', packId: ALT },
      theme: { id: ALT, name: 'Aurora', own: false }
    });
    expect(own.preview).toEqual({ pack: 'foundation', file: findTheme('foundation')!.previews!['hero.split'].default });
    expect(other.preview).toEqual({ pack: ALT, file: findTheme(ALT)!.previews!['hero.split'].default });
    // No shell from either theme, and every key once.
    expect(items.some((it) => it.spec.componentId?.startsWith('shell.'))).toBe(false);
    expect(new Set(items.map((it) => it.key)).size).toBe(items.length);
  });

  it('finds every theme’s design in search, by its name or the theme’s', () => {
    const s = blank();
    const items = themeComponentItems(s, insertThemes(s), false);
    const name = items.find((it) => it.key === 's:hero.split')!.name.toLowerCase();
    const shown = (it: (typeof items)[number]) => it.name;
    expect(searchItems(items, name, shown).map((it) => it.key)).toEqual(expect.arrayContaining(['s:hero.split', `s:${ALT}:hero.split`]));
    expect(searchItems(items, `aurora ${name}`, shown)[0].key).toBe(`s:${ALT}:hero.split`);
    expect(searchItems(items, `foundation ${name}`, shown)[0].key).toBe('s:hero.split');
  });

  it('lists another theme’s variants with its own thumbnails, each placing that theme’s design in that option', () => {
    const s = blank();
    const items = themeComponentItems(s, insertThemes(s), true);
    const alt = findTheme(ALT)!;
    const def = alt.components.find((c) => c.componentId === 'hero.centered')!;
    const [axis, a] = Object.entries(def.variantAxes ?? {})[0];
    const option = Object.keys(a.options).find((o) => o !== a.default)!;
    const tile = items.find((it) => it.key === `s:${ALT}:hero.centered~${axis}=${option}`)!;
    expect(tile.spec).toEqual({ componentId: 'hero.centered', packId: ALT, variants: { [axis]: option } });
    expect(tile.preview).toEqual(
      alt.previews?.['hero.centered']?.variants?.[axis]?.[option]
        ? { pack: ALT, file: alt.previews['hero.centered'].variants![axis][option] }
        : undefined
    );
    const r = applyOperations(s, insertOps({ owner: page(s), parentId: null }, tile.spec, insertRole(s, tile.spec)));
    const placed = r.state.pages[s.site.homePageId].nodes[r.results.at(-1)!.nodeId as string] as InstanceNode;
    expect(placed).toMatchObject({ definitionId: `${ALT}.hero.centered`, variants: { [axis]: option } });
  });

  it('offers the options of the design a placement uses: the project’s copy once it has one', () => {
    let s = blank();
    s = applyOperations(s, [{ type: 'node.insert', owner: page(s), parentId: null, componentId: 'hero.centered', packId: ALT }]).state;
    const copy = s.components[`${ALT}.hero.centered`];
    const [axis, a] = Object.entries(copy.variantAxes ?? {})[0];
    const dropped = Object.keys(a.options).find((o) => o !== a.default)!;
    delete copy.variantAxes![axis].options[dropped];
    const keys = themeComponentItems(s, insertThemes(s), true).map((it) => it.key);
    expect(keys).not.toContain(`s:${ALT}:hero.centered~${axis}=${dropped}`);
    expect(keys).toContain(`s:hero.centered~${axis}=${dropped}`);
  });
});

describe('placing another theme’s component from Insert', () => {
  it('reads its role and CSS order from its own theme, not the site theme’s design of the same ID', () => {
    const s = blank();
    const own = { componentId: 'hero.split' };
    const other = { componentId: 'hero.split', packId: ALT };
    expect([catalogueRole(s, 'hero.split'), catalogueRole(s, 'hero.split', ALT)]).toEqual(['section', 'element']);
    expect([insertRole(s, own), insertRole(s, other)]).toEqual(['section', 'element']);
    expect([incomingOrder(s, own), incomingOrder(s, other)]).toEqual([0, 2]);
  });

  it('wraps a block placed on a page’s top level in a new Section, installing it from its theme', () => {
    const s = blank();
    const spec = { componentId: 'hero.split', packId: ALT };
    const at: InsertAt = { owner: page(s), parentId: null };
    const ops = insertOps(at, spec, insertRole(s, spec));
    expect(ops.map((o) => (o.type === 'node.insert' ? (o.componentId ?? o.primitive) : o.type))).toEqual(['layout.section', 'hero.split']);
    expect(ops[1]).toMatchObject({ type: 'node.insert', slot: 'content', packId: ALT });
    const r = applyOperations(s, ops);
    const home = r.state.pages[s.site.homePageId];
    const block = home.nodes[r.results[1].nodeId as string] as InstanceNode;
    expect(block.definitionId).toBe(`${ALT}.hero.split`);
    expect(home.rootIds).not.toContain(block.id);
    expect(r.state.components[`${ALT}.hero.split`]).toMatchObject({ provenance: { pack: ALT } });
    // Inside a section it goes in as it is, with no Section of its own.
    const inside = insertOps({ owner: page(s), parentId: home.rootIds.at(-1)!, slot: 'content' }, spec, 'element');
    expect(inside).toEqual([
      expect.objectContaining({ type: 'node.insert', componentId: 'hero.split', packId: ALT, parentId: home.rootIds.at(-1) })
    ]);
  });

  it('is refused on its tile at the top level of a layout, the header or the footer, where nothing wraps it', () => {
    const spec = { componentId: 'hero.split', packId: ALT };
    const root = (kind: 'page' | 'template' | 'shell' | 'component'): InsertAt => ({
      owner: { kind, id: 'x' } as OwnerRef,
      parentId: null
    });
    expect(foreignRootRefusal(spec, { role: 'element', at: root('template') })).toMatch(/inside a section or a slot/);
    expect(foreignRootRefusal(spec, { role: 'element', at: root('shell') })).toMatch(/inside a section or a slot/);
    // A page wraps it in a Section; inside a section, or as a section, it goes in.
    expect(foreignRootRefusal(spec, { role: 'element', at: root('page') })).toBeNull();
    expect(foreignRootRefusal(spec, { role: 'element', at: { ...root('template'), parentId: 'n' } })).toBeNull();
    expect(foreignRootRefusal(spec, { role: 'section', at: root('template') })).toBeNull();
    // The site theme's own blocks keep what they did.
    expect(foreignRootRefusal({ componentId: 'hero.split' }, { role: 'element', at: root('template') })).toBeNull();
  });

  it('says a slot refuses another theme’s block by that theme’s design', () => {
    const s = blank();
    // A component with a slot that takes heroes: the site's split hero goes in, Aurora's content block does not.
    const r = applyOperations(s, [
      {
        type: 'component.upsert',
        name: 'Section holder',
        insertAs: 'section',
        properties: {},
        slots: { body: { label: 'Body', categories: ['hero'] } },
        nodes: [
          { kind: 'element', id: 'root', tag: 'section', children: ['s'] },
          { kind: 'slot', id: 's', slot: 'body' }
        ]
      }
    ]);
    const holderId = r.results[0].definitionId as string;
    const placed = applyOperations(r.state, [{ type: 'node.insert', owner: page(s), parentId: null, definitionId: holderId }]);
    const st = placed.state;
    const at: InsertAt = { owner: page(s), parentId: placed.results[0].nodeId as string, slot: 'body' };
    expect(slotRefusal(st, at, { componentId: 'hero.split' })).toBeNull();
    expect(slotRefusal(st, at, { componentId: 'hero.split', packId: ALT })).toMatch(/slot of “Section holder” takes/);
  });

  it('says a slot takes another theme’s block by that theme’s design, where it refuses the site theme’s', () => {
    const s = blank();
    const r = applyOperations(s, [
      {
        type: 'component.upsert',
        name: 'Content holder',
        insertAs: 'section',
        properties: {},
        slots: { body: { label: 'Body', categories: ['content'] } },
        nodes: [
          { kind: 'element', id: 'root', tag: 'section', children: ['s'] },
          { kind: 'slot', id: 's', slot: 'body' }
        ]
      }
    ]);
    const placed = applyOperations(r.state, [
      { type: 'node.insert', owner: page(s), parentId: null, definitionId: r.results[0].definitionId as string }
    ]);
    const at: InsertAt = { owner: page(s), parentId: placed.results[0].nodeId as string, slot: 'body' };
    expect(slotRefusal(placed.state, at, { componentId: 'hero.split', packId: ALT })).toBeNull();
    expect(slotRefusal(placed.state, at, { componentId: 'hero.split' })).toMatch(/slot of “Content holder” takes/);
  });
});
