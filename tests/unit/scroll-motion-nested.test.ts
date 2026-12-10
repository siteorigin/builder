/**
 * Scroll motion inside lists, slots and component designs (#5379): rise, fade and scale on a container a page draws in
 * a list's items or a placement's slot, and on a container of a design other than its outer root, each set through the
 * engine with the same refusals (a slide, an entrance) and played by one rule its every copy shares. Covers where it
 * plays and where it doesn't, the entrance conflict agreeing between the engine and the generator, a design placed
 * twice and a list's items each written once in the stylesheet, Component Studio and the editor's frames starting in
 * Edit, a page served as plain HTML staying plain, and a design converted to code keeping its motion.
 */
import { describe, expect, it } from 'vitest';
import { compile } from 'svelte/compiler';
import type { ComponentDefinition, ElementNode, GraphNode, OwnerRef, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { scrollMotionPlaces, type ScrollMotion } from '@shared/scroll-motion';
import { nodeClass } from '@shared/component-names';
import { EDIT_HOLD_JS } from '@shared/preview-frame';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { resolveEntrance } from '@engine/entrance';
import { generateProject, pageFile } from '@generator/index';
import { generateComponentsCss, generateSiteCss } from '@generator/style-rules';
import { designRises, siteRises } from '@generator/scroll-motion';
import { generateStandaloneComponent } from '@generator/components';
import { STATIC_PAGE_JS, staticPageIds, staticPageModule } from '@generator/static-pages';
import { previewDocument } from '../../src/runtime/dev-plugin';
import { selectionTakesScrollMotion, scrollMotionRefusal } from '@agent/selection';

const HOME = 'pg_landing';
const DEF = 'cmp_card';
const page: OwnerRef = { kind: 'page', id: HOME };
const design: OwnerRef = { kind: 'component', id: DEF };
const RISE: ScrollMotion = { preset: 'rise', distance: 32, start: 10, end: 70 };
const FADE: ScrollMotion = { preset: 'fade', start: 0, end: 60 };
const SCALE: ScrollMotion = { preset: 'scale', start: 0, end: 100 };
const SLIDE: ScrollMotion = { preset: 'slide-right', distance: 24, start: 0, end: 80 };
const setMotion = (owner: OwnerRef, nodeId: string, motion: unknown): EditOperation =>
  ({ type: 'node.setScrollMotion', owner, nodeId, motion }) as EditOperation;
const setAppear = (owner: OwnerRef, nodeId: string, value: unknown): EditOperation => ({
  type: 'node.setContent',
  owner,
  nodeId,
  field: 'appear',
  value
});
const el = (id: string, children: string[] = [], extra: Partial<ElementNode> = {}): ElementNode =>
  ({ id, kind: 'element', tag: 'div', children, ...extra }) as ElementNode;

/**
 * A project's own card design: an outer root holding a body container, a list of the placement's items (each a
 * container) and a slot whose fallback is a container, then a landing page served as plain HTML that places it twice
 * between spacers, a third placement filling the slot with a container of the page's, and a page list of its own.
 */
function site(): ProjectState {
  const s = createStarterState('business', 'Card Studio', false);
  const nodes: GraphNode[] = [
    el('c_root', ['c_body', 'c_list', 'c_slot', 'c_track']),
    el('c_body'),
    { id: 'c_list', kind: 'repeat', list: { $prop: 'items' }, children: ['c_item'] },
    el('c_item'),
    { id: 'c_slot', kind: 'slot', slot: 'extra', children: ['c_fallback'] },
    el('c_fallback'),
    // A carousel's track, which scrolls sideways, and a slide in it.
    el('c_track', ['c_slide'], { tag: 'ul', carousel: true }),
    el('c_slide', [], { tag: 'li' })
  ];
  const def: ComponentDefinition = {
    schemaVersion: 1,
    id: DEF,
    componentId: DEF,
    contractVersion: 1,
    kind: 'managed',
    owner: 'project',
    name: 'Card',
    description: '',
    category: 'content',
    tags: [],
    properties: { items: { type: 'list', label: 'Items', itemLabel: 'Item', fields: {}, default: [] } },
    slots: { extra: { label: 'Extra' } },
    parts: { root: { nodeId: 'c_root', label: 'Card' } },
    tree: { rootIds: ['c_root'], nodes: Object.fromEntries(nodes.map((n) => [n.id, n])) }
  } as ComponentDefinition;
  s.components[DEF] = def;
  const next = applyOperations(s, [
    { type: 'page.create', pageId: HOME, title: 'Landing', route: '/landing/' },
    { type: 'page.update', pageId: HOME, showHeader: false, preferStaticHtml: true }
  ] as EditOperation[]).state;
  const items = { items: [{ id: 'it_1' }, { id: 'it_2' }] };
  const p = next.pages[HOME];
  const placed: GraphNode[] = [
    el('n_gap1'),
    { id: 'n_a', kind: 'instance', definitionId: DEF, props: items },
    el('n_gap2'),
    { id: 'n_b', kind: 'instance', definitionId: DEF, props: items },
    { id: 'n_c', kind: 'instance', definitionId: DEF, props: items, slots: { extra: ['n_slotted'] } },
    el('n_slotted'),
    el('n_section', ['n_loop']),
    { id: 'n_loop', kind: 'repeat', list: { $query: { collectionId: 'posts' } }, children: ['n_row'] } as GraphNode,
    el('n_row')
  ];
  p.nodes = Object.fromEntries(placed.map((n) => [n.id, n]));
  p.rootIds = ['n_gap1', 'n_a', 'n_gap2', 'n_b', 'n_c', 'n_section'];
  return next;
}

const refused = (s: ProjectState, ...ops: EditOperation[]) => {
  try {
    applyOperations(s, ops);
  } catch (e) {
    return (e as Error).message;
  }
  throw new Error('The batch was applied.');
};
const designNode = (s: ProjectState, id: string) => s.components[DEF].tree!.nodes[id] as ElementNode;
const pageNode = (s: ProjectState, id: string) => s.pages[HOME].nodes[id] as ElementNode;

describe('where scroll motion plays (#5379)', () => {
  it('reaches a page’s ordinary containers, the containers it draws in a list or a slot, and a design’s inner containers', () => {
    const s = site();
    expect(Object.fromEntries(scrollMotionPlaces('page', s.pages[HOME]))).toEqual({
      n_gap1: 'page',
      n_gap2: 'page',
      n_section: 'page',
      n_slotted: 'nested',
      n_row: 'nested'
    });
    // The design's outer root is where its placement's entrance plays: never a place of its own.
    // A carousel's track and its slides take it too: a slide follows the track's own scroll, as CSS has it.
    expect(Object.fromEntries(scrollMotionPlaces('component', s.components[DEF].tree!))).toEqual({
      c_body: 'nested',
      c_item: 'nested',
      c_fallback: 'nested',
      c_track: 'nested',
      c_slide: 'nested'
    });
    // Content a design gives a placement inside it, through that placement's slot, is the design's own and moves.
    const outer = structuredClone(s.components[DEF].tree!);
    outer.nodes.c_inner = { id: 'c_inner', kind: 'instance', definitionId: DEF, props: {}, slots: { extra: ['c_given'] } } as never;
    outer.nodes.c_given = el('c_given');
    (outer.nodes.c_root as ElementNode).children.push('c_inner');
    expect(scrollMotionPlaces('component', outer).get('c_given')).toBe('nested');
    // The header, the footer and a collection's layouts take none.
    for (const kind of ['shell', 'template', 'archive']) expect(scrollMotionPlaces(kind, s.pages[HOME]).size).toBe(0);
  });

  it('sets rise, fade and scale there, and refuses a slide, the design’s root and an owner that takes none', () => {
    const s = site();
    const after = applyOperations(s, [
      setMotion(design, 'c_body', FADE),
      setMotion(design, 'c_item', RISE),
      setMotion(design, 'c_fallback', SCALE),
      setMotion(page, 'n_slotted', FADE),
      setMotion(page, 'n_row', RISE)
    ]).state;
    expect(designNode(after, 'c_body').scrollMotion).toEqual(FADE);
    expect(designNode(after, 'c_item').scrollMotion).toEqual(RISE);
    expect(designNode(after, 'c_fallback').scrollMotion).toEqual(SCALE);
    expect(pageNode(after, 'n_slotted').scrollMotion).toEqual(FADE);
    expect(pageNode(after, 'n_row').scrollMotion).toEqual(RISE);
    // A slide needs the page's clip around it, which only an ordinary container sits in.
    for (const [owner, id] of [
      [design, 'c_body'],
      [page, 'n_row'],
      [page, 'n_slotted']
    ] as const)
      for (const preset of ['slide-left', 'slide-right'] as const)
        expect(refused(s, setMotion(owner, id, { ...SLIDE, preset }))).toMatch(
          /can slide: inside a list, a slot or a component’s design, use rise, fade, scale/
        );
    expect(refused(s, setMotion(design, 'c_root', FADE))).toMatch(/outer container is where its placement’s entrance plays/);
    expect(refused(s, setMotion(design, 'c_list', FADE))).toMatch(/Only containers/);
    // A malformed value is refused on a design as on a page.
    expect(refused(s, setMotion(design, 'c_body', { ...FADE, end: 0 }))).toMatch(/start must be less than end/);
    // The header and footer and the layouts take none, cleared or set.
    for (const owner of [
      { kind: 'shell', id: 'header' },
      { kind: 'template', id: 'posts' }
    ] as OwnerRef[])
      for (const motion of [FADE, null])
        expect(refused(s, setMotion(owner, 'n', motion))).toMatch(/Only containers on a page or in a component’s design|Invalid/);
    // Clearing works anywhere, a value left on the root by hand included.
    const hand = structuredClone(s);
    designNode(hand, 'c_root').scrollMotion = FADE;
    expect(designNode(applyOperations(hand, [setMotion(design, 'c_root', null)]).state, 'c_root').scrollMotion).toBeUndefined();
  });

  it('refuses an entrance and scroll motion together on a design’s container and a list’s, in either order', () => {
    const s = site();
    for (const [owner, id] of [
      [design, 'c_body'],
      [page, 'n_row']
    ] as const) {
      const moving = applyOperations(s, [setMotion(owner, id, FADE)]).state;
      expect(refused(moving, setAppear(owner, id, 'lift'))).toMatch(/moves with the scroll/);
      const entering = applyOperations(s, [setAppear(owner, id, 'fade')]).state;
      expect(refused(entering, setMotion(owner, id, FADE))).toMatch(/already has an entrance/);
      // `none` and clearing always work, and keep the motion.
      const none = applyOperations(moving, [setAppear(owner, id, 'none')]).state;
      const n = (owner.kind === 'page' ? none.pages[HOME] : none.components[DEF].tree!).nodes[id] as ElementNode;
      expect(n).toMatchObject({ appear: 'none', scrollMotion: FADE });
      const cleared = applyOperations(none, [setAppear(owner, id, null)]).state;
      const c = (owner.kind === 'page' ? cleared.pages[HOME] : cleared.components[DEF].tree!).nodes[id] as ElementNode;
      expect(c.appear).toBeUndefined();
      expect(c.scrollMotion).toEqual(FADE);
    }
  });
});

describe('the stylesheets (#5379)', () => {
  it('writes one rule for each design container, reached by its design’s class in every placement, and each list item’s by its page class', () => {
    const s = site();
    const still = { components: generateComponentsCss(s), site: generateSiteCss(s) };
    const moving = applyOperations(s, [
      setMotion(design, 'c_body', FADE),
      setMotion(design, 'c_item', RISE),
      setMotion(page, 'n_row', SCALE),
      setMotion(page, 'n_slotted', FADE)
    ]).state;
    const def = moving.components[DEF];
    const components = generateComponentsCss(moving);
    const css = generateSiteCss(moving);
    for (const id of ['c_body', 'c_item']) {
      const c = `.${nodeClass(def, id)}`;
      // One rule, whatever the number of placements or items: each drawn element has a view timeline of its own.
      expect(components.split(`${c}:not(:focus-within, a:focus-within ${c}) {`).length - 1).toBe(1);
      expect(css).not.toContain(c);
      const at = components.indexOf(`${c}:not(`);
      const rule = components.slice(at, components.indexOf('}', at));
      expect(rule).toContain('animation-timeline: view();');
      expect(rule).toContain(id === 'c_body' ? 'animation-range: entry 0% entry 60%;' : 'animation-range: entry 10% entry 70%;');
    }
    expect(components).toContain('@keyframes so-scroll-fade');
    expect(components).toContain('@keyframes so-scroll-rise');
    expect(components).toContain('@media screen and (prefers-reduced-motion: no-preference)');
    expect(components).not.toMatch(/main:has|overflow-x: clip|data-so-editing/);
    expect(generateComponentsCss(moving, true)).toContain(`html:not([data-so-editing]) .${nodeClass(def, 'c_body')}:not(`);
    // The page's own list item and slot content, in site.css.
    expect(css).toContain('.so-n-n_row:not(:focus-within, a:focus-within .so-n-n_row) {');
    expect(css).toContain('.so-n-n_slotted:not(:focus-within, a:focus-within .so-n-n_slotted) {');
    // Only the scroll motion block is added to each.
    expect(css.replace(/\n\/\* Scroll motion:[\s\S]*?\n}\n/, '')).toBe(still.site);
    expect(components.replace(/\n\n\/\* Scroll motion:[\s\S]*?\n}(?=\n)/, '')).toBe(still.components);
    // Deterministic: the same project, whatever order its edits came in.
    const other = applyOperations(s, [
      setMotion(page, 'n_slotted', FADE),
      setMotion(page, 'n_row', SCALE),
      setMotion(design, 'c_item', RISE),
      setMotion(design, 'c_body', FADE)
    ]).state;
    expect(generateComponentsCss(other)).toBe(components);
    expect(generateSiteCss(other)).toBe(css);
  });

  it('draws the class on every copy: each placement of the design and each item of its list', () => {
    const s = applyOperations(site(), [setMotion(design, 'c_body', FADE), setMotion(design, 'c_item', RISE)]).state;
    const files = generateProject(s);
    const file = [...files].find(([path, src]) => path.endsWith('.svelte') && src.includes('siteorigin/components/cmp_card/'))!;
    const markup = file[1];
    expect(markup).toContain(nodeClass(s.components[DEF], 'c_body'));
    // The list's container sits inside its #each, so every item carries it.
    const each = markup.slice(markup.indexOf('{#each'), markup.indexOf('{/each}'));
    expect(each).toContain(nodeClass(s.components[DEF], 'c_item'));
    // The page places the design three times: one file, drawn for each.
    const pageSrc = files.get(pageFile(s.pages[HOME]))!;
    const name = /import (\w+) from "[^"]*\/generated\/[^"]*";/.exec(pageSrc)?.[1];
    expect(name).toBeTruthy();
    expect(pageSrc.match(new RegExp(`<${name}\\s`, 'g'))?.length).toBe(3);
  });

  it('plays the entrance where a design’s container was edited by hand to have both, and agrees with the engine', () => {
    const s = site();
    const hand = structuredClone(s);
    Object.assign(designNode(hand, 'c_body'), { appear: 'lift', scrollMotion: FADE });
    Object.assign(pageNode(hand, 'n_row'), { appear: 'fade', scrollMotion: RISE });
    expect(designRises(hand)).toEqual([]);
    expect(siteRises(hand)).toEqual([]);
    expect(generateComponentsCss(hand)).not.toContain('so-scroll-');
    expect(resolveEntrance(hand, design, 'c_body')).toEqual({ preset: 'lift', source: 'node' });
    expect(resolveEntrance(hand, page, 'n_row')).toEqual({ preset: 'fade', source: 'node' });
    const files = generateProject(hand);
    const designSrc = [...files].find(([path, src]) => path.endsWith('.svelte') && src.includes('siteorigin/components/cmp_card/'))![1];
    expect(designSrc.match(new RegExp(`<div [^>]*${nodeClass(hand.components[DEF], 'c_body')}[^>]*>`))?.[0]).toContain(
      'data-appear="lift"'
    );
    // A slide or a root left by hand plays nothing, and refuses no entrance.
    const left = structuredClone(s);
    designNode(left, 'c_root').scrollMotion = FADE;
    designNode(left, 'c_body').scrollMotion = SLIDE;
    expect(designRises(left)).toEqual([]);
    expect(designNode(applyOperations(left, [setAppear(design, 'c_body', 'lift')]).state, 'c_body').appear).toBe('lift');
  });

  it('starts the editor’s frames in Edit while only a design moves, and Component Studio’s preview always', () => {
    const s = site();
    const layout = (state: ProjectState, instrument: boolean) => generateProject(state, { instrument }).get('src/routes/+layout.svelte')!;
    expect(layout(s, true)).not.toContain(EDIT_HOLD_JS);
    const moving = applyOperations(s, [setMotion(design, 'c_body', FADE)]).state;
    expect(siteRises(moving)).toEqual([]);
    expect(layout(moving, true)).toContain(`<script>${EDIT_HOLD_JS}</script>`);
    expect(layout(moving, false)).toBe(layout(s, false));
    expect(previewDocument('k', 'en')).toContain(`<script>${EDIT_HOLD_JS}</script>`);
  });
});

describe('a page served as plain HTML (#5379)', () => {
  it('stays plain with its placements, slot and list moving: no script and no markup more, only the stylesheets’ rules and the route stylesheet’s import', () => {
    // Without the carousel, whose buttons need the page's script.
    const s = site();
    const tree = s.components[DEF].tree!;
    delete tree.nodes.c_track;
    delete tree.nodes.c_slide;
    (tree.nodes.c_root as ElementNode).children = ['c_body', 'c_list', 'c_slot'];
    expect(staticPageIds(s)).toContain(HOME);
    const moving = applyOperations(s, [
      setMotion(design, 'c_body', FADE),
      setMotion(design, 'c_item', RISE),
      // Not a scale: its preset's name is an icon's too, which the icon data takes in as it takes any string naming one.
      setMotion(page, 'n_slotted', RISE),
      setMotion(page, 'n_row', FADE)
    ]).state;
    expect(siteRises(moving).map((r) => r.nodeId)).toEqual(['n_row', 'n_slotted']);
    expect(designRises(moving).map((r) => r.nodeId)).toEqual(['c_body', 'c_item']);
    expect(staticPageIds(moving)).toContain(HOME);
    const before = generateProject(s);
    const after = generateProject(moving);
    expect(after.get(staticPageModule(moving.pages[HOME]))).toBe(STATIC_PAGE_JS);
    const changed = [...after.keys()].filter((p) => after.get(p) !== before.get(p)).sort();
    // The page's own rules are in its route stylesheet, which its module then imports (the page still gets no script).
    expect(changed).toEqual([
      'src/lib/siteorigin/styles/components.css',
      'src/lib/siteorigin/styles/route-page-pg_landing.css',
      'src/routes/landing/+page.svelte'
    ]);
    expect([...after.keys()].filter((k) => !before.has(k))).toEqual(['src/lib/siteorigin/styles/route-page-pg_landing.css']);
    expect([...before.keys()].filter((k) => !after.has(k))).toEqual([]);
  });
});

describe('a design converted to code (#5379)', () => {
  it('keeps its containers’ scroll motion in its own styles, under its own classes, and compiles', () => {
    const s = applyOperations(site(), [setMotion(design, 'c_body', FADE)]).state;
    const def = s.components[DEF];
    const source = generateStandaloneComponent(s, def);
    const c = `.${nodeClass(def, 'c_body')}`;
    expect(source).toContain(`:global(${c}:not(:focus-within, a:focus-within ${c})) {`);
    expect(source).toContain('@keyframes -global-so-scroll-fade');
    expect(source).not.toContain('data-so-editing');
    const css = compile(source, { filename: 'Card.svelte', generate: 'client', runes: true }).css?.code ?? '';
    expect(css).toContain(`${c}:not(:focus-within, a:focus-within ${c}) {`);
    expect(css).toContain('@keyframes so-scroll-fade');
    expect(css).toContain('animation-name: so-scroll-fade;');
    expect(css).toContain('animation-timeline: view();');
    // A design with nothing moving has none.
    expect(generateStandaloneComponent(site(), site().components[DEF])).not.toContain('so-scroll');
  });

  it('carries the motion through the conversion itself, under the copy’s own classes', () => {
    const s = applyOperations(site(), [setMotion(design, 'c_body', FADE)]).state;
    const converted = applyOperations(s, [
      { type: 'component.convertToCode', owner: page, nodeId: 'n_a', name: 'Card copy' } as EditOperation
    ]).state;
    const copy = Object.values(converted.components).find((d) => d.kind === 'code' && d.name === 'Card copy')!;
    expect(copy.source).toContain(
      `:global(.${nodeClass(copy, 'c_body')}:not(:focus-within, a:focus-within .${nodeClass(copy, 'c_body')})) {`
    );
    expect(copy.source).toContain('@keyframes -global-so-scroll-fade');
    // The copy's markup carries the class its rule reaches, and the source stays free of the editor's selectors.
    expect(copy.source).toMatch(new RegExp(`class=[^>]*${nodeClass(copy, 'c_body')}`));
    expect(copy.source).not.toContain('data-so-editing');
  });
});

describe('the assistant (#5379)', () => {
  it('takes scroll motion on a page’s container in a list or a slot, and refuses a slide there through the engine', () => {
    const s = site();
    expect(selectionTakesScrollMotion(s, { owner: page, nodeId: 'n_row' })).toBe(true);
    expect(selectionTakesScrollMotion(s, { owner: page, nodeId: 'n_slotted' })).toBe(true);
    expect(selectionTakesScrollMotion(s, { owner: page, nodeId: 'n_a' })).toBe(false);
    // One row picked in the canvas names the container every row is drawn from.
    expect(selectionTakesScrollMotion(s, { owner: page, nodeId: 'n_row', itemId: 'it_1' })).toBe(true);
    expect(scrollMotionRefusal([setMotion(page, 'n_row', FADE)], s, { owner: page, nodeId: 'n_row', itemId: 'it_1' }, true)).toBeNull();
    // Another container than the one selected is refused.
    expect(scrollMotionRefusal([setMotion(page, 'n_slotted', FADE)], s, { owner: page, nodeId: 'n_row' }, true)).toMatch(
      /selected container only/
    );
    const target = { owner: page, nodeId: 'n_row' };
    expect(scrollMotionRefusal([setMotion(page, 'n_row', FADE)], s, target, true)).toBeNull();
    expect(refused(s, setMotion(page, 'n_row', SLIDE))).toMatch(/can slide/);
  });
});
