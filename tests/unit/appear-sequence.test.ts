/**
 * An entrance's direction and delay (#3509): a lift can come from below (the default) or from above, and any entrance
 * can wait one to three short steps, which adds to a staggered item's own step, the total capped. Both are set on
 * containers, placements, design nodes, headings and images through node.setContent, as the Inspector and the AI set
 * them; a placement follows its design's choice for its root until it makes its own. What the generator writes for
 * them, and what structural edits keep.
 */
import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, ElementNode, ImageNode, InstanceNode, OwnerRef, ProjectState, TextNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { designModifiers, entranceModifiers } from '@engine/tree';
import { generateProject, pageFile } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { appearCss, appearJs } from '@generator/appear';
import { compile } from 'svelte/compiler';
import { projectDesign } from './fixtures/packs';
import { HERO } from './fixtures/appear-designs';
import { FEATURES } from './fixtures/wrap-designs';
import { SEQUENCE } from './fixtures/sequence-design';
import { placementFields, placementOps } from '../../src/agent/placement-fields';

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const set = (
  o: OwnerRef,
  nodeId: string,
  field: 'appear' | 'appearFrom' | 'appearDelay' | 'appearStagger' | 'tag',
  value: unknown
): EditOperation => ({ type: 'node.setContent', owner: o, nodeId, field, value });
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const placeOn = (s: ProjectState, def: { id: string }, index?: number): ProjectState =>
  apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, ...(index === undefined ? {} : { index }), definitionId: def.id }]);
const section = (s: ProjectState, componentId: string) => {
  const p = home(s);
  return p.rootIds.map((id) => p.nodes[id] as InstanceNode).find((n) => s.components[n.definitionId]?.componentId === componentId)!;
};

/** The business starter with the sequenced hero first on Home, and a Hero and a Features grid of the project's own after it. */
function fresh() {
  let s = createStarterState('business', 'Test Studio', false);
  const seq = projectDesign(s, SEQUENCE);
  const hero = projectDesign(s, HERO);
  const features = projectDesign(s, FEATURES);
  s = placeOn(placeOn(placeOn(s, seq, 0), hero), features);
  return {
    s,
    seq: { kind: 'component', id: seq.id } as OwnerRef,
    hero: { kind: 'component', id: hero.id } as OwnerRef,
    features: { kind: 'component', id: features.id } as OwnerRef
  };
}

/** A blank site with one layout section on Home and a stack inside it holding a heading. */
function withStack() {
  let s = createStarterState('blank', 'Blank', false);
  s = apply(s, [{ type: 'node.insert', owner: owner(s), componentId: 'layout.section' }]);
  const sec = home(s).nodes[home(s).rootIds[0]] as InstanceNode;
  s = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: sec.id, slot: 'content', primitive: 'stack' }]);
  const stack = (home(s).nodes[sec.id] as InstanceNode).slots!.content.at(-1)!;
  s = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: stack, primitive: 'heading', text: 'Opening hours' }]);
  return { s, stack, heading: (home(s).nodes[stack] as ElementNode).children[0] };
}

function compiles(files: Map<string, string>) {
  for (const [path, source] of files) {
    if (!path.endsWith('.svelte')) continue;
    for (const generate of ['client', 'server'] as const)
      expect(() => compile(source, { filename: path, generate, runes: true }), path).not.toThrow();
  }
}

describe('direction and delay operations', () => {
  it('sets and clears a container’s direction and delay, keeping them while it has no lift or no entrance', () => {
    let { s, stack } = withStack();
    s = apply(s, [set(owner(s), stack, 'appearFrom', 'above'), set(owner(s), stack, 'appearDelay', 2)]);
    let node = home(s).nodes[stack] as ElementNode;
    expect([node.appearFrom, node.appearDelay]).toEqual(['above', 2]);
    // Dormant without an entrance, and kept through a change of preset, so a lift picked again comes from above.
    s = apply(s, [set(owner(s), stack, 'appear', 'fade'), set(owner(s), stack, 'appear', 'lift')]);
    node = home(s).nodes[stack] as ElementNode;
    expect([node.appear, node.appearFrom, node.appearDelay]).toEqual(['lift', 'above', 2]);
    // Turned off on its own edit, and back on.
    s = apply(s, [set(owner(s), stack, 'appear', null)]);
    node = home(s).nodes[stack] as ElementNode;
    expect([node.appear, node.appearFrom, node.appearDelay]).toEqual([undefined, 'above', 2]);
    s = apply(s, [set(owner(s), stack, 'appear', 'lift')]);
    s = apply(s, [set(owner(s), stack, 'appearFrom', null), set(owner(s), stack, 'appearDelay', '')]);
    node = home(s).nodes[stack] as ElementNode;
    expect(Object.hasOwn(node, 'appearFrom') || Object.hasOwn(node, 'appearDelay')).toBe(false);
  });

  it('refuses sideways travel, delays out of range, and what has no lift or entrance', () => {
    const { s, stack, heading } = withStack();
    expect(() => apply(s, [set(owner(s), stack, 'appearFrom', 'left')])).toThrow(/below or above/);
    expect(() => apply(s, [set(owner(s), stack, 'appearDelay', 4)])).toThrow(/0, 1, 2, 3 steps/);
    expect(() => apply(s, [set(owner(s), stack, 'appearDelay', '2')])).toThrow(/0, 1, 2, 3 steps/);
    expect(() => apply(s, [set(owner(s), stack, 'appearDelay', 1.5)])).toThrow(/0, 1, 2, 3 steps/);
    // A heading's words wait, but never travel.
    expect(() => apply(s, [set(owner(s), heading, 'appearFrom', 'above')])).toThrow(/Only sections and containers/);
    expect(apply(s, [set(owner(s), heading, 'appearDelay', 1)]).pages[s.site.homePageId].nodes[heading]).toMatchObject({ appearDelay: 1 });
    // The shared header is code that places neither.
    const header = s.site.shell.header.rootIds[0];
    expect(() => apply(s, [set({ kind: 'shell', id: 'header' }, header, 'appearDelay', 1)])).toThrow(
      /data-appear-delay=\{so_appear_delay\}/
    );
    expect(() => apply(s, [set({ kind: 'shell', id: 'header' }, header, 'appearFrom', 'above')])).toThrow(
      /data-appear-from=\{so_appear_from\}/
    );
  });

  it('refuses a delay on body text, and takes a heading’s away when it becomes body text', () => {
    let { s, seq } = fresh();
    expect(() => apply(s, [set(seq, 'lead', 'appearDelay', 1)])).toThrow(/never body text/);
    s = apply(s, [set(seq, 'heading', 'appear', 'words'), set(seq, 'heading', 'appearDelay', 1)]);
    s = apply(s, [set(seq, 'heading', 'tag', 'p')]);
    const heading = s.components[seq.id].tree!.nodes.heading as TextNode;
    expect(Object.hasOwn(heading, 'appear') || Object.hasOwn(heading, 'appearDelay')).toBe(false);
  });

  it('lets a placement follow its design’s direction and delay, or choose its own, below and none included', () => {
    let { s, seq } = fresh();
    const def = s.components[seq.id];
    s = apply(s, [set(seq, 'root', 'appear', 'lift'), set(seq, 'root', 'appearFrom', 'above'), set(seq, 'root', 'appearDelay', 1)]);
    expect(designModifiers(s, s.components[seq.id])).toEqual({ from: 'above', delay: 1 });
    expect(entranceModifiers(s, def)).toEqual({ from: true, delay: true });
    const placed = section(s, 'project.sequence');
    s = apply(s, [set(owner(s), placed.id, 'appearFrom', 'below'), set(owner(s), placed.id, 'appearDelay', 0)]);
    expect(home(s).nodes[placed.id]).toMatchObject({ appearFrom: 'below', appearDelay: 0 });
  });

  it('lets code take each only where its markup places it', () => {
    const s = createStarterState('business', 'Test Studio', false);
    const code = (source: string): ComponentDefinition =>
      ({
        id: 'c',
        componentId: 'project.c',
        name: 'C',
        kind: 'code',
        owner: 'project',
        category: 'custom',
        properties: {},
        parts: {},
        source
      }) as unknown as ComponentDefinition;
    expect(entranceModifiers(s, code('<section data-appear={so_appear}></section>'))).toEqual({ from: false, delay: false });
    expect(entranceModifiers(s, code('<section data-appear={so_appear} data-appear-delay={so_appear_delay}></section>'))).toEqual({
      from: false,
      delay: true
    });
    expect(
      entranceModifiers(
        s,
        code('<section data-appear={so_appear} data-appear-from={so_appear_from} data-appear-delay={so_appear_delay}></section>')
      )
    ).toEqual({ from: true, delay: true });
    // Without the entrance itself, neither reaches the page, nor on another element than the one that comes in.
    expect(entranceModifiers(s, code('<section data-appear-delay={so_appear_delay}></section>'))).toEqual({ from: false, delay: false });
    expect(
      entranceModifiers(
        s,
        code('<section data-appear={so_appear}><div data-appear-from={so_appear_from} data-appear-delay={so_appear_delay}></div></section>')
      )
    ).toEqual({ from: false, delay: false });
    // A comparison inside the tag is still the tag; the same markup commented out is not.
    expect(
      entranceModifiers(s, code('<section class:wide={cols > 2} data-appear={so_appear} data-appear-delay={so_appear_delay}></section>'))
    ).toEqual({ from: false, delay: true });
    expect(
      entranceModifiers(
        s,
        code('<section data-appear={so_appear}></section><!-- <div data-appear={so_appear} data-appear-from={so_appear_from}> -->')
      )
    ).toEqual({ from: false, delay: false });
  });

  it('lets a placement lift a heading-root design from above, though the heading’s own reveal never travels', () => {
    let { s, stack } = withStack();
    const heading = (home(s).nodes[stack] as ElementNode).children[0];
    const made = applyOperations(s, [{ type: 'component.createFromNode', owner: owner(s), nodeId: heading, name: 'Big heading' }]);
    s = made.state;
    const placed = made.results[0].nodeId as string;
    const def = s.components[(Object.values(home(s).nodes).find((n) => n.id === placed) as InstanceNode).definitionId];
    s = apply(s, [
      set(owner(s), placed, 'appear', 'lift'),
      set(owner(s), placed, 'appearFrom', 'above'),
      set(owner(s), placed, 'appearDelay', 2)
    ]);
    expect(Object.values(home(s).nodes).find((n) => n.id === placed)).toMatchObject({
      appear: 'lift',
      appearFrom: 'above',
      appearDelay: 2
    });
    const files = generateProject(s);
    expect(files.get(defFile(def))).toMatch(/<h\d [^>]*data-appear-from=\{so_appear_from\}/);
    expect(files.get(pageFile(home(s)))).toMatch(/so_appear_from=\{"above"\}\s+so_appear_delay=\{2\}/);
    compiles(files);
    // The heading itself has no direction to choose.
    expect(() => applyOperations(s, [set({ kind: 'component', id: def.id }, def.tree!.rootIds[0], 'appearFrom', 'above')])).toThrow(
      /which way/
    );
  });
});

describe('direction and delay in the generated site', () => {
  it('writes a container’s direction only for a lift, its delay only beside an entrance, and nothing on a site without entrances', () => {
    let { s, stack } = withStack();
    s = apply(s, [set(owner(s), stack, 'appearFrom', 'above'), set(owner(s), stack, 'appearDelay', 3)]);
    // Neither turns the site's entrances on by itself.
    let page = generateProject(s).get(pageFile(home(s)))!;
    expect(page).not.toMatch(/data-appear/);
    s = apply(s, [set(owner(s), stack, 'appear', 'lift')]);
    const files = generateProject(s);
    page = files.get(pageFile(home(s)))!;
    expect(page).toMatch(/data-appear="lift" data-appear-from="above" data-appear-delay="3"/);
    s = apply(s, [set(owner(s), stack, 'appear', 'fade')]);
    page = generateProject(s).get(pageFile(home(s)))!;
    expect(page).toMatch(/data-appear="fade" data-appear-delay="3"/);
    expect(page).not.toContain('data-appear-from');
    compiles(files);
  });

  it('sequences a design’s parts, and passes a placement’s choices to its root ahead of the design’s own', () => {
    let { s, seq, hero } = fresh();
    s = apply(s, [
      set(seq, 'heading', 'appear', 'words'),
      set(seq, 'copy', 'appear', 'fade'),
      set(seq, 'copy', 'appearDelay', 1),
      set(seq, 'actions', 'appear', 'lift'),
      set(seq, 'actions', 'appearFrom', 'above'),
      set(seq, 'actions', 'appearDelay', 2),
      set(hero, 'root', 'appear', 'lift'),
      set(hero, 'root', 'appearDelay', 1)
    ]);
    let files = generateProject(s);
    const seqFile = files.get(defFile(s.components[seq.id]))!;
    expect(seqFile).toMatch(/<h1 [^>]*data-appear="words"/);
    expect(seqFile).not.toMatch(/<h1 [^>]*data-appear-delay/);
    expect(seqFile).toMatch(/data-appear="fade" data-appear-delay="1"/);
    expect(seqFile).toMatch(/data-appear="lift" data-appear-from="above" data-appear-delay="2"/);
    // The root takes its placement's choices first.
    expect(seqFile).toContain('so_appear_from = undefined,');
    expect(seqFile).toContain('so_appear_delay = undefined,');
    expect(seqFile).toMatch(
      /<section [^>]*data-appear-stagger=\{so_stagger\} data-appear-from=\{so_appear_from\} data-appear-delay=\{so_appear_delay\}/
    );
    const heroFile = files.get(defFile(s.components[hero.id]))!;
    expect(heroFile).toContain('data-appear-delay={so_appear_delay ?? 1}');
    // A placement that follows passes nothing; one that chooses passes its own, below and none included.
    const placed = section(s, 'project.hero');
    expect(files.get(pageFile(home(s)))).not.toMatch(/so_appear_(from|delay)=/);
    s = apply(s, [set(owner(s), placed.id, 'appearFrom', 'below'), set(owner(s), placed.id, 'appearDelay', 0)]);
    files = generateProject(s);
    expect(files.get(pageFile(home(s)))).toMatch(/so_appear_from=\{"below"\}\s+so_appear_delay=\{0\}/);
    compiles(files);
  });

  it('waits an image’s and a staggered item’s entrance, through the image’s frame', () => {
    let { s, features } = fresh();
    s = apply(s, [
      set(features, 'card', 'appear', 'lift'),
      set(features, 'cards', 'appearStagger', true),
      set(features, 'card', 'appearDelay', 1)
    ]);
    const files = generateProject(s);
    expect(files.get(defFile(s.components[features.id]))).toMatch(/data-appear="lift" data-appear-delay="1" data-appear-stagger=/);
    // SoImage puts the delay on the image inside its frame, beside its entrance, where the observer watches it.
    const image = files.get('src/lib/siteorigin/runtime/Image.svelte')!;
    expect(image).toContain("'data-appear-delay': delay = undefined");
    expect(image).toContain("'data-appear-delay': delay });");
    compiles(files);
  });

  it('passes a placement’s choices through a design whose root places another design, and to code that takes them', () => {
    let { s, hero } = fresh();
    s = apply(s, [set(hero, 'root', 'appear', 'lift')]);
    const placed = section(s, 'project.hero');
    const wrap = applyOperations(s, [{ type: 'component.createFromNode', owner: owner(s), nodeId: placed.id, name: 'Hero wrap' }]);
    s = wrap.state;
    const wrapDef = wrap.results[0].definitionId as string;
    const inner = s.components[wrapDef].tree!.rootIds[0];
    s = apply(s, [set({ kind: 'component', id: wrapDef }, inner, 'appearDelay', 2)]);
    expect(designModifiers(s, s.components[wrapDef])).toEqual({ delay: 2 });
    const files = generateProject(s);
    expect(files.get(defFile(s.components[wrapDef]))).toMatch(
      /so_appear_from=\{so_appear_from\}\s+so_appear_delay=\{so_appear_delay \?\? 2\}/
    );
    compiles(files);
  });
});

describe('direction and delay through structural edits', () => {
  it('moves a container’s direction and delay to its placement when it becomes a component', () => {
    let { s, stack } = withStack();
    s = apply(s, [
      set(owner(s), stack, 'appear', 'lift'),
      set(owner(s), stack, 'appearFrom', 'above'),
      set(owner(s), stack, 'appearDelay', 2)
    ]);
    const r = applyOperations(s, [{ type: 'component.createFromNode', owner: owner(s), nodeId: stack, name: 'Hours card' }]);
    const def = r.state.components[r.results[0].definitionId as string];
    const root = def.tree!.nodes[def.tree!.rootIds[0]];
    expect(['appear', 'appearFrom', 'appearDelay'].some((k) => Object.hasOwn(root, k))).toBe(false);
    expect(home(r.state).nodes[r.results[0].nodeId as string]).toMatchObject({ appear: 'lift', appearFrom: 'above', appearDelay: 2 });
  });

  it('writes a converted code copy’s direction and delay into its source', () => {
    let { s } = fresh();
    const placed = section(s, 'project.sequence');
    s = apply(s, [{ type: 'component.makeUnique', owner: owner(s), nodeId: placed.id, name: 'Sequence copy' }]);
    s = apply(s, [
      set(owner(s), placed.id, 'appear', 'lift'),
      set(owner(s), placed.id, 'appearFrom', 'above'),
      set(owner(s), placed.id, 'appearDelay', 3)
    ]);
    const c = applyOperations(s, [{ type: 'component.convertToCode', owner: owner(s), nodeId: placed.id, name: 'Sequence code' }]);
    const code = c.state.components[c.results[0].definitionId as string];
    expect(code.source).toMatch(/<section [^>]*data-appear="lift" data-appear-from="above" data-appear-delay="3"/);
    expect(code.source).not.toMatch(/so_appear/);
    expect(['appear', 'appearFrom', 'appearDelay'].some((k) => Object.hasOwn(home(c.state).nodes[placed.id], k))).toBe(false);
  });

  it('lands a placement’s direction and delay on what replaces it when it is detached', () => {
    let { s, hero } = fresh();
    s = apply(s, [set(hero, 'root', 'appear', 'fade')]);
    const placed = section(s, 'project.hero');
    s = apply(s, [set(owner(s), placed.id, 'appearFrom', 'above'), set(owner(s), placed.id, 'appearDelay', 1)]);
    const r = applyOperations(s, [{ type: 'component.detachInstance', owner: owner(s), nodeId: placed.id }]);
    const top = Object.values(home(r.state).nodes).find((n) => n.kind === 'element' && n.name === 'Hero');
    expect(top).toMatchObject({ kind: 'element', appear: 'fade', appearFrom: 'above', appearDelay: 1 });
  });
});

describe('the observer and its rules', () => {
  it('adds a lift from above and a step rule for every wait up to the cap, only for motion on screens', () => {
    const APPEAR_CSS = appearCss();
    // Ending on nothing added, so it lands on a transform stack of the element's own (#4600).
    expect(APPEAR_CSS).toContain(
      '@keyframes so-appear-drop { from { transform: translateY(-1.25rem); } to { transform: translateY(0); } }'
    );
    expect(APPEAR_CSS).toMatch(
      /\[data-appear="lift"\]\[data-appear-from="above"\]\[data-appear-state="running"\]:not\(:focus-within\) \{ animation-name: so-appear-fade, so-appear-drop; \}/
    );
    for (const step of [1, 2, 3, 4, 5, 6])
      expect(APPEAR_CSS).toContain(`[data-appear-step="${step}"] { animation-delay: calc(var(--so-appear-step) * ${step}); }`);
    expect(APPEAR_CSS).not.toContain('[data-appear-step="7"]');
    const outside = APPEAR_CSS.replace(/@media screen and \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/, '');
    expect(outside).not.toMatch(/\[data-appear/);
    expect(appearJs()).toContain('step = Math.min(step + waits(el), 6);');
  });
});

describe('the AI’s fields', () => {
  it('offers direction and delay where the node takes them, and compiles them to the Inspector’s operations', () => {
    const { s, seq } = fresh();
    const placed = section(s, 'project.sequence');
    const fields = placementFields(s, s.components[placed.definitionId], placed);
    expect([fields.get('appearFrom'), fields.get('appearDelay')]).toEqual([null, null]);
    const issues: Array<{ field: string; message: string }> = [];
    const ops = placementOps(owner(s), placed.id, { appearFrom: 'above', appearDelay: '2' }, fields, '', issues, placed);
    expect(issues).toEqual([]);
    expect(ops).toEqual([set(owner(s), placed.id, 'appearFrom', 'above'), set(owner(s), placed.id, 'appearDelay', 2)]);
    // "" follows the design again; a value out of range is reported at its field.
    expect(placementOps(owner(s), placed.id, { appearFrom: '', appearDelay: '' }, fields, '', issues, placed)).toEqual([
      set(owner(s), placed.id, 'appearFrom', null),
      set(owner(s), placed.id, 'appearDelay', null)
    ]);
    placementOps(owner(s), placed.id, { appearFrom: 'left', appearDelay: '5' }, fields, 'p.', issues, placed);
    expect(issues.map((i) => i.field)).toEqual(['p.appearFrom', 'p.appearDelay']);
    // Body text has no entrance to delay; a heading waits but never travels; an image waits.
    const tree = s.components[seq.id].tree!;
    const lead = placementFields(s, s.components[seq.id], tree.nodes.lead);
    expect(lead.get('appearDelay')).toMatch(/plain-text headings/);
    const heading = placementFields(s, s.components[seq.id], tree.nodes.heading);
    expect([heading.get('appearFrom'), heading.get('appearDelay')]).toEqual([expect.stringMatching(/lifts/), null]);
    const image = placementFields(s, s.components[seq.id], { id: 'img', kind: 'image', image: { assetId: '', alt: '' } } as ImageNode);
    expect(image.get('appearDelay')).toBe(null);
    // The shared header's code places neither.
    const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as InstanceNode;
    const shell = placementFields(s, s.components[header.definitionId], header);
    expect(shell.get('appearDelay')).toMatch(/data-appear-delay=\{so_appear_delay\}/);
  });
});
