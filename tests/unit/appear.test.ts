/**
 * Entrance presets (issue #355): setting and clearing them on sections, containers and lists through operations, and
 * what the generator writes for them: the preset on the element it belongs to, the observer and its rules only on a
 * site where a visitor can meet one, and nothing at all on a site without them.
 */
import { describe, expect, it } from 'vitest';
import type { ElementNode, InstanceNode, OwnerRef, ProjectState, RepeatNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { GenerationCache } from '@generator/cache';
import { designAppear } from '@engine/tree';
import { installComponent } from '@engine/install';
import { RUNTIME_DIR, STYLES_DIR, generateManagedComponent, generateProject, pageFile } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { defFile } from '@shared/component-paths';
import { generateComponentPreview } from '@generator/preview';
import { countSiteEntryWalks } from '@shared/collections';
import { APPEAR_FILE, usesAppear } from '@generator/appear';
import { compile } from 'svelte/compiler';
import { projectDesign, withoutThemeMotion } from './fixtures/packs';
import { P, item } from '@catalogue/dsl';
import { BANNER, HERO } from './fixtures/appear-designs';
import { FEATURES } from './fixtures/wrap-designs';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const home = (s: ProjectState) => s.pages[s.site.homePageId];
const owner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
/** A placement of `def` added to the top level of a page, or of the shared footer, at `index` (the end by default). */
const placeOn = (s: ProjectState, on: OwnerRef, def: { id: string }, index?: number): ProjectState =>
  applyOperations(s, [{ type: 'node.insert', owner: on, parentId: null, ...(index === undefined ? {} : { index }), definitionId: def.id }])
    .state;
/**
 * The business starter with a managed Hero of the project's own first on Home and a Banner last. The starter's own
 * sections are Foundation's code components, whose markup is their own, so the entrances the editor writes are tried
 * on these.
 */
function fresh(): ProjectState {
  const s = createStarterState('business', 'Test Studio', false);
  return placeOn(placeOn(s, owner(s), projectDesign(s, HERO), 0), owner(s), projectDesign(s, BANNER));
}
const section = (s: ProjectState, componentId: string, pageId = s.site.homePageId) => {
  const p = s.pages[pageId];
  return p.rootIds.map((id) => p.nodes[id] as InstanceNode).find((n) => s.components[n.definitionId]?.componentId === componentId)!;
};
const appear = (o: OwnerRef, nodeId: string, value: unknown): EditOperation => ({
  type: 'node.setContent',
  owner: o,
  nodeId,
  field: 'appear',
  value
});
const stagger = (o: OwnerRef, nodeId: string, value: unknown): EditOperation => ({
  type: 'node.setContent',
  owner: o,
  nodeId,
  field: 'appearStagger',
  value
});
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const runtime = `${RUNTIME_DIR}/${APPEAR_FILE}`;

/** The business starter with a Services grid of the project's own placed on Home, so its design can be edited. */
function withGridDesign() {
  let s = fresh();
  const def = projectDesign(s, FEATURES);
  s = placeOn(s, owner(s), def);
  return { s, grid: section(s, 'project.features'), design: { kind: 'component', id: def.id } as OwnerRef };
}

/** A blank site with one layout section on Home and a stack (a container) inside it. */
function withStack() {
  let s = createStarterState('blank', 'Blank', false);
  s = apply(s, [{ type: 'node.insert', owner: owner(s), componentId: 'layout.section' }]);
  const sec = home(s).nodes[home(s).rootIds[0]] as InstanceNode;
  s = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: sec.id, slot: 'content', primitive: 'stack' }]);
  const stackId = (home(s).nodes[sec.id] as InstanceNode).slots!.content.at(-1)!;
  s = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: stackId, primitive: 'heading', text: 'Opening hours' }]);
  return { s, section: sec.id, stack: stackId };
}

/** Every generated Svelte file compiles, for the client and the server. */
function compiles(files: Map<string, string>) {
  for (const [path, source] of files) {
    if (!path.endsWith('.svelte')) continue;
    for (const generate of ['client', 'server'] as const)
      expect(() => compile(source, { filename: path, generate, runes: true }), path).not.toThrow();
  }
}

describe('entrance operations', () => {
  it('sets, changes, turns off and clears the entrance of a section built in the editor', () => {
    let s = fresh();
    const hero = section(s, 'project.hero');
    s = apply(s, [appear(owner(s), hero.id, 'lift')]);
    expect((home(s).nodes[hero.id] as InstanceNode).appear).toBe('lift');
    s = apply(s, [appear(owner(s), hero.id, 'scale-subtle')]);
    expect((home(s).nodes[hero.id] as InstanceNode).appear).toBe('scale-subtle');
    // A placement keeps "none": it turns off whatever its design chooses.
    s = apply(s, [appear(owner(s), hero.id, 'none')]);
    expect((home(s).nodes[hero.id] as InstanceNode).appear).toBe('none');
    s = apply(s, [appear(owner(s), hero.id, null)]);
    expect(Object.hasOwn(home(s).nodes[hero.id], 'appear')).toBe(false);
  });

  // Theme sections place the entrance their placement gives them as data-appear={so_appear} on their root (#1790).
  it('sets, changes, turns off and clears the entrance of a section of the shipped theme', () => {
    let s = fresh();
    const hero = section(s, 'hero.split');
    s = apply(s, [appear(owner(s), hero.id, 'lift')]);
    expect((home(s).nodes[hero.id] as InstanceNode).appear).toBe('lift');
    s = apply(s, [appear(owner(s), hero.id, 'scale-subtle')]);
    expect((home(s).nodes[hero.id] as InstanceNode).appear).toBe('scale-subtle');
    // A placement keeps "none": it turns off whatever its design chooses.
    s = apply(s, [appear(owner(s), hero.id, 'none')]);
    expect((home(s).nodes[hero.id] as InstanceNode).appear).toBe('none');
    s = apply(s, [appear(owner(s), hero.id, null)]);
    expect(Object.hasOwn(home(s).nodes[hero.id], 'appear')).toBe(false);
  });

  it('sets, turns off and clears a container’s entrance, keeping "none" for the site’s motion style', () => {
    let { s, stack } = withStack();
    s = apply(s, [appear(owner(s), stack, 'fade')]);
    expect((home(s).nodes[stack] as ElementNode).appear).toBe('fade');
    s = apply(s, [appear(owner(s), stack, 'none')]);
    expect((home(s).nodes[stack] as ElementNode).appear).toBe('none');
    s = apply(s, [appear(owner(s), stack, null)]);
    expect(Object.hasOwn(home(s).nodes[stack], 'appear')).toBe(false);
    s = apply(s, [appear(owner(s), stack, 'lift'), appear(owner(s), stack, '')]);
    expect(Object.hasOwn(home(s).nodes[stack], 'appear')).toBe(false);
  });

  it('sets a design’s container entrance and staggers its list, and the design’s root is what placements follow', () => {
    let { s, design } = withGridDesign();
    s = apply(s, [appear(design, 'card', 'lift'), stagger(design, 'cards', true), appear(design, 'root', 'fade')]);
    const tree = s.components[design.id].tree!;
    expect((tree.nodes.card as ElementNode).appear).toBe('lift');
    expect((tree.nodes.cards as RepeatNode).appearStagger).toBe(true);
    expect(designAppear(s, s.components[design.id])).toBe('fade');
    s = apply(s, [stagger(design, 'cards', false)]);
    expect(Object.hasOwn(s.components[design.id].tree!.nodes.cards, 'appearStagger')).toBe(false);
  });

  it('refuses what has no entrance, unknown presets, and code components', () => {
    const { s, design } = withGridDesign();
    const hero = section(s, 'project.hero');
    expect(() => apply(s, [appear(owner(s), hero.id, 'spin')])).toThrow(/fade, lift, scale-subtle or none/);
    expect(() => apply(s, [appear(owner(s), hero.id, true)])).toThrow(/fade, lift, scale-subtle or none/);
    // A heading takes only its own entrance, words.
    expect(() => apply(s, [appear(design, 'card-title', 'fade')])).toThrow(/heading’s entrance is words, lines or none/);
    expect(() => apply(s, [appear(design, 'cards', 'fade')])).toThrow(/Only sections, containers, images and headings/);
    expect(() => apply(s, [stagger(design, 'card', true)])).toThrow(/Only a repeated list/);
    expect(() => apply(s, [stagger(design, 'cards', 'yes')])).toThrow(/true or false/);
    // The shared header is a code component that places no entrance: its markup is its own.
    const header = s.site.shell.header.rootIds[0];
    expect(() => apply(s, [appear({ kind: 'shell', id: 'header' }, header, 'fade')])).toThrow(
      /code components whose markup places data-appear=\{so_appear\}/
    );
  });

  it('keeps a container’s entrance with its placement when it becomes a component', () => {
    let { s, stack } = withStack();
    s = apply(s, [appear(owner(s), stack, 'lift')]);
    const r = applyOperations(s, [{ type: 'component.createFromNode', owner: owner(s), nodeId: stack, name: 'Hours card' }]);
    const def = r.state.components[r.results[0].definitionId as string];
    expect(Object.hasOwn(def.tree!.nodes[def.tree!.rootIds[0]], 'appear')).toBe(false);
    expect((home(r.state).nodes[r.results[0].nodeId as string] as InstanceNode).appear).toBe('lift');
    expect(generateProject(r.state).get(defFile(def))).toContain(`data-appear={so_appear === 'none' ? undefined : so_appear}`);
  });

  it('writes a converted code copy’s entrance into its source, and nothing for a copy without one', () => {
    let s = fresh();
    const hero = section(s, 'project.hero');
    // Another section animates, so the site's designs take entrances from their placements while converting.
    s = apply(s, [
      { type: 'component.makeUnique', owner: owner(s), nodeId: hero.id, name: 'Hero copy' },
      appear(owner(s), section(s, 'project.banner').id, 'fade')
    ]);
    const plain = applyOperations(s, [{ type: 'component.convertToCode', owner: owner(s), nodeId: hero.id, name: 'Hero plain' }]);
    expect(plain.state.components[plain.results[0].definitionId as string].source).not.toMatch(/data-appear|so_appear|so_stagger/);
    s = apply(s, [appear(owner(s), hero.id, 'lift')]);
    const c = applyOperations(s, [{ type: 'component.convertToCode', owner: owner(s), nodeId: hero.id, name: 'Hero code' }]);
    const code = c.state.components[c.results[0].definitionId as string];
    expect(code.source).toMatch(/<section [^>]*data-appear="lift"/);
    expect(code.source).not.toMatch(/so_appear|so_stagger/);
    expect(Object.hasOwn(home(c.state).nodes[hero.id], 'appear')).toBe(false);
    // The copy alone still turns the observer on.
    s = apply(c.state, [appear(owner(c.state), section(c.state, 'project.banner').id, null)]);
    expect(usesAppear(s)).toBe(true);
    expect(generateProject(s).has(runtime)).toBe(true);
  });

  it('writes a converted copy’s entrance onto a heading root, and passes it to a design at its root', () => {
    let { s, stack } = withStack();
    const heading = (home(s).nodes[stack] as ElementNode).children[0];
    const made = applyOperations(s, [{ type: 'component.createFromNode', owner: owner(s), nodeId: heading, name: 'Big heading' }]);
    s = apply(made.state, [appear(owner(made.state), made.results[0].nodeId as string, 'lift')]);
    const c = applyOperations(s, [
      { type: 'component.convertToCode', owner: owner(s), nodeId: made.results[0].nodeId as string, name: 'Heading code' }
    ]);
    expect(c.state.components[c.results[0].definitionId as string].source).toMatch(/<h\d [^>]*data-appear="lift"/);
    expect(usesAppear(c.state)).toBe(true);

    // A design whose root places another design: the copy passes the entrance on, and the site keeps its observer.
    let t = fresh();
    const hero = section(t, 'project.hero');
    const wrap = applyOperations(t, [{ type: 'component.createFromNode', owner: owner(t), nodeId: hero.id, name: 'Hero wrap' }]);
    t = wrap.state;
    const placed = wrap.results[0].nodeId as string;
    t = apply(t, [appear(owner(t), placed, 'scale-subtle')]);
    const w = applyOperations(t, [{ type: 'component.convertToCode', owner: owner(t), nodeId: placed, name: 'Wrap code' }]);
    expect(w.state.components[w.results[0].definitionId as string].source).toContain('so_appear={"scale-subtle"}');
    expect(usesAppear(w.state)).toBe(true);
    const files = generateProject(w.state);
    expect(files.get(defFile(w.state.components[hero.definitionId]))).toContain(
      `data-appear={so_appear === 'none' ? undefined : so_appear}`
    );
    compiles(files);
  });

  it('writes into a converted copy the design’s own root entrance, a placement’s none, and the choices inside it', () => {
    // The grid design's root fades in; its cards become a component whose root lifts, turned off where the grid places it.
    let { s, design, grid } = withGridDesign();
    const made = applyOperations(s, [
      appear(design, 'root', 'fade'),
      { type: 'component.createFromNode', owner: design, nodeId: 'card', name: 'Feature card' }
    ]);
    s = made.state;
    const card = made.results[1].definitionId as string;
    s = apply(s, [
      appear({ kind: 'component', id: card }, s.components[card].tree!.rootIds[0], 'lift'),
      appear(design, made.results[1].nodeId as string, 'none')
    ]);
    const convert = (t: ProjectState, name: string) => {
      const c = applyOperations(t, [{ type: 'component.convertToCode', owner: owner(t), nodeId: grid.id, name }]);
      return c.state.components[c.results[0].definitionId as string].source!;
    };
    // The placement leaves it to the design: the root fades, and the cards are told none, written in.
    const inherited = convert(s, 'Grid code');
    expect(inherited).toMatch(/<section [^>]*data-appear="fade"/);
    expect(inherited).toMatch(/<C_\w+\s[^>]*so_appear=\{"none"\}/);
    // The placement turns the root off: nothing on the root.
    const off = convert(apply(s, [appear(owner(s), grid.id, 'none')]), 'Grid off');
    expect(off).not.toMatch(/<section [^>]*data-appear=/);
    expect(off).toMatch(/so_appear=\{"none"\}/);
  });

  it('can always clear an entrance a code placement was left with, which never turns the observer on', () => {
    let s = fresh();
    const header = s.site.shell.header.rootIds[0];
    (s.site.shell.header.nodes[header] as InstanceNode).appear = 'lift';
    expect(usesAppear(s)).toBe(false);
    s = apply(s, [appear({ kind: 'shell', id: 'header' }, header, null)]);
    expect(Object.hasOwn(s.site.shell.header.nodes[header], 'appear')).toBe(false);
  });
});

describe('entrances in the generated site', () => {
  it('adds nothing to a site without entrances', () => {
    const s = fresh();
    // The editor's own variant too.
    for (const instrument of [false, true]) {
      const files = generateProject(s, { instrument });
      expect(files.has(runtime)).toBe(false);
      // The theme's sections place what a placement gives them, as they ship, and are given nothing. A hero's heading
      // entrance (#3503) and the Gallery's image entrance (#3502), each gated on its own property, mark nothing while
      // their placement leaves them off.
      const themeCode = new Set(
        Object.values(s.components)
          .filter((d) => d.kind === 'code' && d.owner === 'theme')
          .map((d) => defFile(d))
      );
      // Only the heroes' heading, exactly as they ship it, once each.
      const heroes = new Set(
        Object.values(s.components)
          .filter((d) => d.kind === 'code' && d.owner === 'theme' && /^hero\./.test(String(d.componentId)))
          .map((d) => defFile(d))
      );
      expect(heroes.size).toBeGreaterThan(0);
      const HERO_GATE = /\n\t+data-appear=\{headingEntrance === 'words' \? 'words' : undefined\}(?=\n)/;
      expect(themeCode.size).toBeGreaterThan(0);
      const gallery = defFile(Object.values(s.components).find((d) => d.kind === 'code' && d.componentId === 'media.gallery')!);
      expect(themeCode.has(gallery)).toBe(true);
      for (const [path, content] of files) {
        const ungated =
          path === gallery
            ? content.replace(
                /\n\t+data-appear=\{imageEntrance === 'settle' \? 'settle' : undefined\}(?=\n)|\n\t+data-appear-stagger=\{imageEntrance === 'settle' \? `\$\{uid\} \$\{item\.id\}` : undefined\}(?=\n)/g,
                ''
              )
            : content;
        const dormant = themeCode.has(path)
          ? ungated
              .replace(/\n\t\tso_(?:appear|stagger) = undefined,| data-appear=\{so_appear\} data-appear-stagger=\{so_stagger\}/g, '')
              .replace(heroes.has(path) ? HERO_GATE : /$^/, '')
          : ungated;
        expect(dormant, path).not.toMatch(/data-appear|so_appear|so_stagger|observeAppear|so-appear/);
      }
    }
  });

  it('gives a theme section the entrance its placement chooses, and none once it is cleared or turned off (#1790)', () => {
    let s = fresh();
    const grid = section(s, 'features.grid');
    s = apply(s, [appear(owner(s), grid.id, 'lift')]);
    let files = generateProject(s);
    expect(files.get(pageFile(home(s)))).toMatch(/<C_\w+\s[^>]*so_appear=\{"lift"\}/);
    // The code is the theme's own: it places the entrance on its root, and takes no stagger outside a list.
    const code = files.get(defFile(s.components[grid.definitionId]))!;
    expect(code).toMatch(/<section\s[^>]*id=\{so_id\} data-appear=\{so_appear\} data-appear-stagger=\{so_stagger\}/);
    expect(files.get(pageFile(home(s)))).not.toContain('so_stagger');
    expect(files.has(runtime)).toBe(true);
    expect(files.get('src/routes/+layout.svelte')).toContain('onMount(observeAppear);');
    compiles(files);
    // Turned off, a theme section has no entrance of its own to turn off: nothing is passed, and nothing observed.
    for (const value of ['none', null]) {
      const t = apply(s, [appear(owner(s), grid.id, value)]);
      files = generateProject(t);
      expect(usesAppear(t)).toBe(false);
      expect(files.has(runtime)).toBe(false);
      expect(files.get(pageFile(home(t)))).not.toMatch(/so_appear/);
      // Nor while another section enters.
      const other = apply(t, [appear(owner(t), section(t, 'project.banner').id, 'fade')]);
      const page = generateProject(other).get(pageFile(home(other)))!;
      expect(page).toContain('so_appear={"fade"}');
      expect(page.match(/<C_foundation_features_grid\w*\s[^>]*>/)![0]).not.toMatch(/so_appear|so_stagger/);
    }
  });

  it('gives code that has an entrance of its own, or places none, nothing from its placement', () => {
    const s = fresh();
    const grid = section(s, 'features.grid');
    // A copy of the theme's code that places no entrance is refused one; so is one that gives so_appear its own.
    for (const edit of [
      (src: string) => src.replace(/ data-appear=\{so_appear\}/, ''),
      (src: string) => src.replace('so_appear = undefined,', "so_appear = 'fade',")
    ]) {
      const d = applyOperations(s, [{ type: 'component.duplicate', definitionId: grid.definitionId, name: 'Own grid' }]);
      const def = d.state.components[d.results[0].definitionId as string];
      def.source = edit(def.source!);
      const t = apply(d.state, [{ type: 'node.insert', owner: owner(d.state), definitionId: def.id }]);
      const placed = home(t).rootIds.at(-1)!;
      expect(() => apply(t, [appear(owner(t), placed, 'lift')])).toThrow(/code components whose markup places data-appear=\{so_appear\}/);
    }
    // Code that only reads or blanks the entrance shows none of its own: the site still has none.
    const d = applyOperations(s, [{ type: 'component.duplicate', definitionId: grid.definitionId, name: 'Reading grid' }]);
    const def = d.state.components[d.results[0].definitionId as string];
    def.source = def.source!.replace(' data-appear={so_appear}', " data-appear={so_appear} data-lifted={so_appear === 'lift'}");
    const t = apply(d.state, [{ type: 'node.insert', owner: owner(d.state), definitionId: def.id }]);
    expect(usesAppear(t)).toBe(false);
  });

  it('passes a design’s root entrance on to the theme section at its root, unless its placement turns it off', () => {
    let s = createStarterState('blank', 'Blank', false);
    s = apply(s, [{ type: 'node.insert', owner: owner(s), componentId: 'layout.section' }]);
    const sec = home(s).rootIds[0];
    s = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: sec, slot: 'content', primitive: 'heading', text: 'Opening hours' }]);
    const r = applyOperations(s, [{ type: 'component.createFromNode', owner: owner(s), nodeId: sec, name: 'Hours band' }]);
    s = r.state;
    const made = r.results[0].definitionId as string;
    const placed = r.results[0].nodeId as string;
    const design: OwnerRef = { kind: 'component', id: made };
    s = apply(s, [appear(design, s.components[made].tree!.rootIds[0], 'fade')]);
    expect(designAppear(s, s.components[made])).toBe('fade');
    expect(usesAppear(s)).toBe(true);
    let files = generateProject(s);
    expect(files.get(defFile(s.components[made]))).toMatch(
      /<C_\w+\s[^>]*so_appear=\{so_appear === 'none' \? undefined : so_appear \?\? "fade"\}\s+so_stagger=\{so_stagger\}/
    );
    compiles(files);
    // The placement turns it off: the observer goes, as nothing else enters.
    s = apply(s, [appear(owner(s), placed, 'none')]);
    expect(usesAppear(s)).toBe(false);
    files = generateProject(s);
    expect(files.has(runtime)).toBe(false);
    // While something else enters, the placement's none reaches the design, which passes the code nothing.
    let t = apply(s, [{ type: 'node.insert', owner: owner(s), componentId: 'layout.section' }]);
    const other = home(t).rootIds.at(-1)!;
    t = apply(t, [{ type: 'node.insert', owner: owner(t), parentId: other, slot: 'content', primitive: 'stack' }]);
    t = apply(t, [appear(owner(t), (home(t).nodes[other] as InstanceNode).slots!.content.at(-1)!, 'lift')]);
    expect(usesAppear(t)).toBe(true);
    files = generateProject(t);
    expect(files.get(pageFile(home(t)))!.match(new RegExp(`<C_\\w+\\s[^>]*so_appear=\\{"none"\\}[^>]*>`))).not.toBeNull();
    expect(files.get(defFile(t.components[made]))).toContain(`so_appear={so_appear === 'none' ? undefined : so_appear ?? "fade"}`);
    compiles(files);
    // Its code copy writes in what the placement chose.
    const copy = (t: ProjectState) => {
      const c = applyOperations(t, [{ type: 'component.convertToCode', owner: owner(t), nodeId: placed, name: 'Hours code' }]);
      return c.state.components[c.results[0].definitionId as string].source!;
    };
    expect(copy(s)).not.toMatch(/so_appear=/);
    expect(copy(apply(s, [appear(owner(s), placed, null)]))).toMatch(/<C_\w+\s[^>]*so_appear=\{"fade"\}/);
    expect(copy(apply(s, [appear(owner(s), placed, 'lift')]))).toMatch(/<C_\w+\s[^>]*so_appear=\{"lift"\}/);
  });

  it('passes a staggered list’s item on to a theme block placed as the item', () => {
    let { s, design } = withGridDesign();
    s = apply(s, [stagger(design, 'cards', true)]);
    const feature = s.components[installComponent(s, 'block.feature')];
    const tree = s.components[design.id].tree!;
    // The card becomes the theme's Feature block, placed once per item with an entrance of its own.
    tree.nodes.card = { id: 'card', kind: 'instance', definitionId: feature.id, props: {}, appear: 'lift' } as InstanceNode;
    for (const id of Object.keys(tree.nodes)) if (id === 'card-title' || id === 'card-text') delete tree.nodes[id];
    expect(usesAppear(s)).toBe(true);
    const files = generateProject(s);
    expect(files.get(defFile(s.components[design.id]))).toMatch(
      /<C_\w+\s[^>]*so_appear=\{"lift"\}\s+so_stagger=\{`\$\{uid\}\.cards \$\{item\.id\}`\}/
    );
    compiles(files);
    // Code that places no stagger is given its entrance, and not its item.
    feature.source = feature.source!.replace(/ data-appear-stagger=\{so_stagger\}/, '');
    const call = generateProject(s)
      .get(defFile(s.components[design.id]))!
      .match(/<C_\w+\s[^>]*so_appear=\{"lift"\}[^>]*>/)![0];
    expect(call).not.toContain('so_stagger');
  });

  it('puts a section’s entrance on its design’s root element and starts the observer from the layout', () => {
    let s = fresh();
    const hero = section(s, 'project.hero');
    s = apply(s, [appear(owner(s), hero.id, 'lift')]);
    const files = generateProject(s);
    expect(files.get(pageFile(home(s)))).toContain('so_appear={"lift"}');
    const heroFile = files.get(defFile(s.components[hero.definitionId]))!;
    expect(heroFile).toContain('so_appear = undefined,');
    expect(heroFile).toMatch(
      /<section [^>]*data-appear=\{so_appear === 'none' \? undefined : so_appear\} data-appear-stagger=\{so_stagger\}/
    );
    const layout = files.get('src/routes/+layout.svelte')!;
    expect(layout).toContain(`import { observeAppear } from '../lib/siteorigin/runtime/${APPEAR_FILE}';`);
    expect(layout).toContain("import { onMount } from 'svelte';");
    expect(layout).toContain('onMount(observeAppear);');
    const js = files.get(runtime)!;
    expect(js).toContain('export function observeAppear()');
    expect(js).not.toContain('data-so-editing');
    const css = files.get(`${STYLES_DIR}/site.css`)!;
    expect(css).toContain('@media screen and (prefers-reduced-motion: no-preference) {');
    // Every rule that hides or moves anything is inside that block: printouts and reduced motion never match one.
    const outside = css.replace(/@media screen and \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}\n/, '');
    expect(outside).not.toBe(css);
    expect(outside).not.toMatch(/\[data-appear/);
    compiles(files);
  });

  it('writes the editor’s variant of the observer, which waits for Preview', () => {
    let s = fresh();
    s = apply(s, [appear(owner(s), section(s, 'project.banner').id, 'fade')]);
    const files = generateProject(s, { instrument: true });
    expect(files.get(runtime)).toContain("document.documentElement.hasAttribute('data-so-editing')");
    // The editor's layout imports onMount once, for its bridge and the observer alike.
    const layout = files.get('src/routes/+layout.svelte')!;
    expect(layout.match(/import \{ onMount \} from 'svelte';/g)).toHaveLength(1);
    expect(layout).toContain('onMount(observeAppear);');
    compiles(files);
  });

  it('lets a placement turn its design’s entrance off, and a design’s nested root pass one on', () => {
    let { s, design, grid } = withGridDesign();
    s = apply(s, [appear(design, 'root', 'fade'), appear(owner(s), grid.id, 'none')]);
    // Nothing else animates: the site has no entrances, and says none.
    expect(generateProject(s).get(defFile(s.components[design.id]))).not.toContain('data-appear');
    s = apply(s, [appear(owner(s), section(s, 'project.banner').id, 'lift')]);
    const files = generateProject(s);
    expect(files.get(pageFile(home(s)))).toContain('so_appear={"none"}');
    expect(files.get(defFile(s.components[design.id]))).toContain(`data-appear={so_appear === 'none' ? undefined : so_appear ?? "fade"}`);
    compiles(files);
  });

  it('marks each item of a staggered list with its item, and only while the list staggers', () => {
    let { s, design } = withGridDesign();
    s = apply(s, [appear(design, 'card', 'lift')]);
    const file = () => generateProject(s).get(defFile(s.components[design.id]))!;
    expect(file()).toMatch(/data-appear="lift"(?! data-appear-stagger)/);
    s = apply(s, [stagger(design, 'cards', true)]);
    // Keyed by its list (the placement and the repeat), then its item, so lists that enter together count their own steps.
    expect(file()).toContain('data-appear="lift" data-appear-stagger={`${uid}.cards ${item.id}`}');
    expect(file()).toContain('const uid = $props.id();');
    compiles(generateProject(s));
  });

  it('keys a staggered list shown in each item of another by that item too, so each copy counts its own steps', () => {
    let s = fresh();
    const def = projectDesign(s, {
      componentId: 'project.nested',
      name: 'Nested',
      properties: {
        groups: P.list('Groups', 'Group', { title: P.str('Title', 'Group') }, [{ title: 'One' }, { title: 'Two' }]),
        tags: P.list('Tags', 'Tag', { label: P.str('Label', 'Tag') }, [{ label: 'A' }, { label: 'B' }])
      },
      parts: { root: { nodeId: 'root', label: 'Nested' } },
      build: (b) =>
        b.el('root', 'section', { name: 'Nested' }, [
          b.repeat('groups-each', 'groups', [
            b.el('group', 'div', { name: 'Group' }, [
              b.el('tag-list', 'ul', { name: 'Tags' }, [
                b.repeat('tags-each', 'tags', [
                  b.el('tag', 'li', { name: 'Tag' }, [b.text('tag-label', 'span', item('label'), { name: 'Label' })])
                ])
              ])
            ])
          ])
        ])
    });
    s = placeOn(s, owner(s), def);
    const design: OwnerRef = { kind: 'component', id: def.id };
    s = apply(s, [appear(design, 'tag', 'fade'), stagger(design, 'tags-each', true)]);
    const files = generateProject(s);
    expect(files.get(defFile(s.components[def.id]))).toContain(
      'data-appear="fade" data-appear-stagger={`${uid}.tags-each.${itemKey(item.id)} ${item2.id}`}'
    );
    compiles(files);
  });

  it('keys a staggered list in a collection’s index layout given whole without a placement, which a page has none of', () => {
    const archiveTemplate = {
      rootIds: ['entries'],
      nodes: {
        entries: { id: 'entries', kind: 'element', tag: 'section', children: ['loop'] },
        loop: { id: 'loop', kind: 'repeat', list: { $archive: true }, children: ['card'], appearStagger: true },
        card: { id: 'card', kind: 'element', tag: 'article', children: [], appear: 'lift' }
      }
    };
    const s = apply(fresh(), [
      { type: 'collection.create', collectionId: 'posts' } as EditOperation,
      { type: 'collection.update', collectionId: 'posts', archiveTemplate } as EditOperation
    ]);
    const files = generateProject(s);
    const marked = [...files].filter(([path, source]) => path.endsWith('.svelte') && source.includes('data-appear-stagger={`'));
    expect(marked.length).toBeGreaterThan(0);
    for (const [path, source] of marked) {
      expect(source, path).toContain('data-appear-stagger={`.loop ${item.id}`}');
      expect(source, path).not.toContain('uid');
    }
    compiles(files);
  });

  it('passes a staggered list’s item on to a component placed as the item', () => {
    let { s, design } = withGridDesign();
    // The card becomes a component of its own, placed once per item.
    const r = applyOperations(s, [
      stagger(design, 'cards', true),
      { type: 'component.createFromNode', owner: design, nodeId: 'card', name: 'Feature card' }
    ]);
    s = r.state;
    const card = r.results[1].definitionId as string;
    s = apply(s, [appear({ kind: 'component', id: card }, s.components[card].tree!.rootIds[0], 'lift')]);
    const files = generateProject(s);
    expect(files.get(defFile(s.components[design.id]))).toMatch(/<C_\w+\s[^>]*so_stagger=\{`\$\{uid\}\.cards \$\{item\.id\}`\}/);
    expect(files.get(defFile(s.components[card]))).toContain(
      'data-appear={so_appear === \'none\' ? undefined : so_appear ?? "lift"} data-appear-stagger={so_stagger}'
    );
    compiles(files);
  });

  it('leaves the observer out when only a draft, or a component nothing places, has an entrance', () => {
    let s = fresh();
    const about = s.site.pageOrder.find((id) => id !== s.site.homePageId)!;
    s = placeOn(s, { kind: 'page', id: about }, s.components[section(s, 'project.hero').definitionId], 0);
    const sec = s.pages[about].rootIds[0];
    s = apply(s, [appear({ kind: 'page', id: about }, sec, 'lift'), { type: 'page.update', pageId: about, draft: true }]);
    // The editor still previews the draft with its entrance; the published site has none.
    expect(generateProject(s).has(runtime)).toBe(true);
    const published = generateProject(publishedState(s));
    expect(published.has(runtime)).toBe(false);
    expect(published.get('src/routes/+layout.svelte')).not.toContain('observeAppear');

    // A copy nothing places.
    let t = fresh();
    const d = applyOperations(t, [
      { type: 'component.duplicate', definitionId: section(t, 'project.banner').definitionId, name: 'Spare banner' }
    ]);
    t = d.state;
    const spare = d.results[0].definitionId as string;
    t = apply(t, [appear({ kind: 'component', id: spare }, t.components[spare].tree!.rootIds[0], 'fade')]);
    expect(usesAppear(t)).toBe(false);
    expect(generateProject(t).has(runtime)).toBe(false);
    // Placed on a page, it counts.
    t = apply(t, [{ type: 'node.insert', owner: owner(t), definitionId: spare }]);
    expect(usesAppear(t)).toBe(true);
    expect(generateProject(t).has(runtime)).toBe(true);
  });

  it('ignores a hand-edited preset it does not know', () => {
    let s = fresh();
    (section(s, 'project.hero') as { appear?: string }).appear = 'spin';
    expect(usesAppear(s)).toBe(false);
    expect([...generateProject(s).values()].some((c) => c.includes('spin'))).toBe(false);
    // Nor while the site has entrances elsewhere.
    s = apply(s, [appear(owner(s), section(s, 'project.banner').id, 'fade')]);
    expect(generateProject(s).get(pageFile(home(s)))).not.toContain('spin');
  });

  it('counts the shared footer only while a page shows it, and a design’s entrance only where a placement keeps it', () => {
    let s = fresh();
    // A banner of the editor's placed in the shared footer, beside the theme's own footer.
    s = placeOn(s, { kind: 'shell', id: 'footer' }, s.components[section(s, 'project.banner').definitionId]);
    const footer = s.site.shell.footer.rootIds.at(-1)!;
    s = apply(s, [appear({ kind: 'shell', id: 'footer' }, footer, 'fade')]);
    expect(usesAppear(s)).toBe(true);
    s = apply(
      s,
      s.site.pageOrder.map((pageId): EditOperation => ({ type: 'page.update', pageId, showFooter: false }))
    );
    expect(usesAppear(s)).toBe(false);
    expect(generateProject(s).has(runtime)).toBe(false);

    // The grid design's root fades in, but its only placement turns that off.
    let { s: t, design, grid } = withGridDesign();
    t = apply(t, [appear(design, 'root', 'fade'), appear(owner(t), grid.id, 'none')]);
    expect(usesAppear(t)).toBe(false);
    // A preset deeper in the design still counts.
    t = apply(t, [appear(design, 'card', 'lift')]);
    expect(usesAppear(t)).toBe(true);
  });

  it('passes a placement’s entrance through a design whose root places another design', () => {
    let s = fresh();
    const hero = section(s, 'project.hero');
    s = apply(s, [appear(owner(s), hero.id, 'scale-subtle')]);
    const wrap = applyOperations(s, [{ type: 'component.createFromNode', owner: owner(s), nodeId: hero.id, name: 'Hero wrap' }]);
    s = wrap.state;
    const wrapDef = wrap.results[0].definitionId as string;
    // The section's own choice stays with its placement; the new design's root (the hero placed inside) has none.
    expect((home(s).nodes[wrap.results[0].nodeId as string] as InstanceNode).appear).toBe('scale-subtle');
    const inner = s.components[wrapDef].tree!.rootIds[0];
    expect(Object.hasOwn(s.components[wrapDef].tree!.nodes[inner], 'appear')).toBe(false);
    s = apply(s, [appear({ kind: 'component', id: wrapDef }, inner, 'fade')]);
    expect(designAppear(s, s.components[wrapDef])).toBe('fade');
    const files = generateProject(s);
    expect(files.get(defFile(s.components[wrapDef]))).toContain('so_appear={so_appear ?? "fade"}');
    expect(files.get(defFile(s.components[hero.definitionId]))).toContain(`data-appear={so_appear === 'none' ? undefined : so_appear}`);
    compiles(files);
  });
});

describe('entrances on collection layouts (#2309)', () => {
  const LAYOUTS = ['template', 'archive'] as const;
  type Layout = (typeof LAYOUTS)[number];

  /** A blank site with a Notes collection whose entry and index layouts are its own, and no entrance anywhere. */
  function notes(pages: { detail: boolean; archive: boolean } = { detail: true, archive: true }): ProjectState {
    return apply(createStarterState('blank', 'Blank', false), [
      { type: 'collection.create', collectionId: 'notes', name: 'Notes', kind: 'editorial', route: '/notes/', pages },
      { type: 'collection.update', collectionId: 'notes', archiveTemplate: 'start' }
    ]);
  }
  const entry = (s: ProjectState, draft = false) =>
    apply(s, [{ type: 'entry.create', collectionId: 'notes', entryId: 'en_first', title: 'One', publishedAt: '2026-01-12', draft }]);
  /** A stack that lifts in, in a new section of one of the layouts. */
  function lifting(s: ProjectState, kind: Layout): ProjectState {
    const layout: OwnerRef = { kind, id: 'notes' };
    s = apply(s, [{ type: 'node.insert', newNodeId: 'n_lift', owner: layout, parentId: null, componentId: 'layout.section' }]);
    s = apply(s, [
      { type: 'node.insert', newNodeId: 'n_liftstack', owner: layout, parentId: 'n_lift', slot: 'content', primitive: 'stack' }
    ]);
    s = apply(s, [{ type: 'node.insert', owner: layout, parentId: 'n_liftstack', primitive: 'heading', text: 'Opening hours' }]);
    return apply(s, [appear(layout, 'n_liftstack', 'lift')]);
  }
  const page = { template: 'src/routes/notes/one/+page.svelte', archive: 'src/routes/notes/+page.svelte' };

  function plays(s: ProjectState, kind: Layout, instrument = false) {
    expect(usesAppear(s)).toBe(true);
    const files = generateProject(s, { instrument });
    expect(files.has(runtime)).toBe(true);
    expect(files.get('src/routes/+layout.svelte')).toContain('onMount(observeAppear)');
    expect(files.get(`${STYLES_DIR}/site.css`)).toContain('@keyframes so-appear-wait');
    expect(files.get(page[kind])).toContain('data-appear="lift"');
    compiles(files);
  }
  function still(s: ProjectState) {
    expect(usesAppear(s)).toBe(false);
    const files = generateProject(s);
    expect(files.has(runtime)).toBe(false);
    expect(files.get('src/routes/+layout.svelte')).not.toContain('observeAppear');
    expect(files.get(`${STYLES_DIR}/site.css`)).not.toContain('so-appear');
  }

  it.each(LAYOUTS)('plays an entrance only the %s layout holds, in preview and on the website', (kind) => {
    const s = lifting(entry(notes()), kind);
    plays(s, kind, true);
    plays(publishedState(s), kind);
  });

  it('counts the index layout before any entry is published, and the entry layout only while an entry has a page', () => {
    plays(publishedState(lifting(notes(), 'archive')), 'archive');
    still(lifting(notes(), 'template'));
    const draft = lifting(entry(notes(), true), 'template');
    // The editor previews the draft entry's page; the website has none.
    plays(draft, 'template', true);
    still(publishedState(draft));
  });

  it('ignores a layout no page is written from', () => {
    still(lifting(entry(notes({ detail: true, archive: false })), 'archive'));
    still(lifting(entry(notes({ detail: false, archive: false })), 'template'));
  });

  it('counts the shared footer a collection’s pages show though every page hides it', () => {
    let s = notes();
    s = placeOn(s, { kind: 'shell', id: 'footer' }, projectDesign(s, BANNER));
    s = apply(s, [appear({ kind: 'shell', id: 'footer' }, s.site.shell.footer.rootIds.at(-1)!, 'fade')]);
    s = apply(
      s,
      s.site.pageOrder.map((pageId): EditOperation => ({ type: 'page.update', pageId, showFooter: false }))
    );
    expect(usesAppear(s)).toBe(true);
    expect(generateProject(s).has(runtime)).toBe(true);
  });

  it('counts a design only a layout places, unless its placement turns the design’s entrance off', () => {
    let s = entry(notes());
    const def = projectDesign(s, BANNER);
    const layout: OwnerRef = { kind: 'template', id: 'notes' };
    s = placeOn(s, layout, def);
    const placed = s.collections.notes.settings.template!.rootIds.at(-1)!;
    s = apply(s, [appear({ kind: 'component', id: def.id }, s.components[def.id].tree!.rootIds[0], 'fade')]);
    expect(usesAppear(s)).toBe(true);
    expect(generateProject(s).get(page.template)).toBeDefined();
    expect(generateProject(s).has(runtime)).toBe(true);
    still(apply(s, [appear(layout, placed, 'none')]));
  });

  it.each([
    ['entry pages alone', { detail: true, archive: false }],
    ['an index of ready-made cards alone', { detail: true, archive: true }]
  ])('counts the shared header on a collection with %s', (_, pages) => {
    let s = apply(createStarterState('blank', 'Blank', false), [
      { type: 'collection.create', collectionId: 'notes', name: 'Notes', kind: 'editorial', route: '/notes/', pages }
    ]);
    // Without an entry there is a page only where there is an index.
    if (!pages.archive) s = entry(s);
    s = placeOn(s, { kind: 'shell', id: 'header' }, projectDesign(s, BANNER));
    s = apply(s, [appear({ kind: 'shell', id: 'header' }, s.site.shell.header.rootIds.at(-1)!, 'fade')]);
    s = apply(
      s,
      s.site.pageOrder.map((pageId): EditOperation => ({ type: 'page.update', pageId, showHeader: false }))
    );
    expect(usesAppear(s)).toBe(true);
    expect(generateProject(s).has(runtime)).toBe(true);
  });

  it('counts a design a shown layout places after one no page is written from, in a later collection', () => {
    let s = notes({ detail: true, archive: false });
    const def = projectDesign(s, BANNER);
    // Notes has no entry, so its layout is shown nowhere; Work's index is a page from the start.
    s = placeOn(s, { kind: 'template', id: 'notes' }, def);
    s = apply(s, [
      appear({ kind: 'component', id: def.id }, s.components[def.id].tree!.rootIds[0], 'fade'),
      { type: 'collection.create', collectionId: 'work', name: 'Work', kind: 'editorial', route: '/work/' },
      { type: 'collection.update', collectionId: 'work', archiveTemplate: 'start' }
    ]);
    still(s);
    s = placeOn(s, { kind: 'archive', id: 'work' }, s.components[def.id]);
    expect(usesAppear(s)).toBe(true);
    expect(generateProject(s).has(runtime)).toBe(true);
  });

  it('reads the entries only for a layout that holds an entrance, and once for a whole preview', () => {
    let s = entry(notes());
    const def = projectDesign(s, FEATURES);
    s = placeOn(s, owner(s), def);
    let walks = 0;
    const counted = (run: () => unknown) => {
      walks = 0;
      countSiteEntryWalks(() => walks++);
      try {
        run();
      } finally {
        countSiteEntryWalks(null);
      }
      return walks;
    };
    expect(counted(() => usesAppear(s))).toBe(0);
    // Layouts kept by a collection with its pages off.
    const off = lifting(lifting(entry(notes({ detail: false, archive: false })), 'template'), 'archive');
    expect(counted(() => usesAppear(off))).toBe(0);
    s = lifting(s, 'template');
    const once = counted(() => usesAppear(s));
    expect(once).toBe(1);
    // The design's many containers each ask whether the site has entrances.
    expect(counted(() => generateManagedComponent(s, s.components[def.id], {}))).toBeLessThanOrEqual(once + 1);
    const plain = counted(() => generateComponentPreview(entry(notes()), { componentId: 'layout.section' }));
    expect(counted(() => generateComponentPreview(s, { definitionId: def.id }))).toBeLessThanOrEqual(plain + once + 1);
  });

  it('turns the observer on and off again across cached runs', () => {
    const cache = new GenerationCache();
    const run = (s: ProjectState, on: boolean) => {
      const files = generateProject(s, {}, cache);
      expect(files).toEqual(generateProject(s));
      expect(files.has(runtime)).toBe(on);
      expect(files.get(page.template)?.includes('data-appear="lift"') ?? false).toBe(on);
      expect(files.get('src/routes/+layout.svelte')!.includes('observeAppear')).toBe(on);
      expect(files.get(`${STYLES_DIR}/site.css`)!.includes('so-appear-wait')).toBe(on);
    };
    const plain = entry(notes());
    const lifted = lifting(plain, 'template');
    run(plain, false);
    run(lifted, true);
    run(publishedState(apply(lifted, [{ type: 'entry.update', collectionId: 'notes', entryId: 'en_first', draft: true }])), false);
    run(lifted, true);
    // The index layout's entrance follows whether the collection has an index.
    const indexed = lifting(plain, 'archive');
    const files = () => generateProject(indexed, {}, cache);
    expect(files().get(page.archive)).toContain('data-appear="lift"');
    const gone = apply(indexed, [{ type: 'collection.update', collectionId: 'notes', pages: { detail: true, archive: false } }]);
    expect(generateProject(gone, {}, cache)).toEqual(generateProject(gone));
    expect(generateProject(gone, {}, cache).has(runtime)).toBe(false);
    expect(files().has(runtime)).toBe(true);
  });
});
