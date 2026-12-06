/**
 * A heading's word reveal (issue #3495) and line reveal (#3505): setting and clearing `words` and `lines` on plain-text
 * headings through operations and the managed design tool, refusing them on body text, rich text and containers, and
 * what the generator writes: the marker on the heading itself (its text untouched, so a site without JavaScript shows
 * it as written), the observer and its rules only while a visitor can meet one, and a page that is no longer plain HTML.
 */
import { describe, expect, it } from 'vitest';
import type { InstanceNode, OwnerRef, ProjectState, TextNode } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { designAppear } from '@engine/tree';
import { resolveEntrance } from '@engine/entrance';
import { RUNTIME_DIR, STYLES_DIR, generateProject } from '@generator/index';
import { defFile } from '@shared/component-paths';
import { APPEAR_FILE, usesAppear } from '@generator/appear';
import { staticHtmlVerdict } from '@generator/static-pages';
import { P, prop, tok } from '@catalogue/dsl';
import { compile } from 'svelte/compiler';
import { projectDesign, withoutThemeMotion } from './fixtures/packs';
import { HERO } from './fixtures/appear-designs';
import { FEATURES } from './fixtures/wrap-designs';

// What these tests check stands apart from the motion style Foundation gives a site without its own (#3510).
withoutThemeMotion();

const owner = (s: ProjectState): OwnerRef => ({ kind: 'page', id: s.site.homePageId });
const home = (s: ProjectState) => s.pages[s.site.homePageId];
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const appear = (o: OwnerRef, nodeId: string, value: unknown): EditOperation => ({
  type: 'node.setContent',
  owner: o,
  nodeId,
  field: 'appear',
  value
});
const runtime = `${RUNTIME_DIR}/${APPEAR_FILE}`;
const place = (s: ProjectState, def: { id: string }) =>
  apply(s, [{ type: 'node.insert', owner: owner(s), parentId: null, definitionId: def.id }]);
const placement = (s: ProjectState, defId: string) =>
  home(s)
    .rootIds.map((id) => home(s).nodes[id] as InstanceNode)
    .find((n) => n.definitionId === defId)!;

/** A blank site with a heading and a paragraph in a layout section on Home. */
function withTexts() {
  let s = createStarterState('blank', 'Blank', false);
  s = apply(s, [{ type: 'node.insert', owner: owner(s), componentId: 'layout.section' }]);
  const sec = home(s).nodes[home(s).rootIds[0]] as InstanceNode;
  s = apply(s, [
    { type: 'node.insert', owner: owner(s), parentId: sec.id, slot: 'content', primitive: 'heading', text: 'Homes built around you' },
    { type: 'node.insert', owner: owner(s), parentId: sec.id, slot: 'content', primitive: 'paragraph', text: 'A calm studio.' }
  ]);
  const [heading, paragraph] = (home(s).nodes[sec.id] as InstanceNode).slots!.content.slice(-2);
  return { s, heading, paragraph };
}

/** The business starter with the project's Hero (an h1 bound to its heading) and Services grid (an h3 per card) placed. */
function withDesigns() {
  let s = createStarterState('business', 'Studio', false);
  const hero = projectDesign(s, HERO);
  const grid = projectDesign(s, FEATURES);
  s = place(place(s, hero), grid);
  return { s, hero: { kind: 'component', id: hero.id } as OwnerRef, grid: { kind: 'component', id: grid.id } as OwnerRef };
}

/** A design whose root is a heading, bound to its text, so its placement decides whether its words come in. */
function withHeadingRoot() {
  let s = createStarterState('blank', 'Blank', false);
  const def = projectDesign(s, {
    componentId: 'project.title',
    name: 'Title',
    properties: { heading: P.str('Heading', 'Rise in word by word') },
    parts: { root: { nodeId: 'root', label: 'Title' } },
    build: (b) => b.text('root', 'h2', prop('heading'), { name: 'Title', styles: { textStyle: tok('text.h2') } })
  });
  s = place(s, def);
  return { s, def: { kind: 'component', id: def.id } as OwnerRef, placed: placement(s, def.id) };
}

function compiles(files: Map<string, string>) {
  for (const [path, source] of files) {
    if (!path.endsWith('.svelte')) continue;
    for (const generate of ['client', 'server'] as const)
      expect(() => compile(source, { filename: path, generate, runes: true }), path).not.toThrow();
  }
}

describe('a heading’s word reveal, as an edit', () => {
  it('sets and clears words on a page’s heading, where none clears it too', () => {
    const { s, heading } = withTexts();
    let next = apply(s, [appear(owner(s), heading, 'words')]);
    expect((home(next).nodes[heading] as TextNode).appear).toBe('words');
    next = apply(next, [appear(owner(s), heading, 'none')]);
    expect(Object.hasOwn(home(next).nodes[heading], 'appear')).toBe(false);
    next = apply(apply(next, [appear(owner(s), heading, 'words')]), [appear(owner(s), heading, null)]);
    expect(Object.hasOwn(home(next).nodes[heading], 'appear')).toBe(false);
  });

  it('refuses words on body text, a box entrance on a heading, and words on a container or section', () => {
    const { s, heading, paragraph } = withTexts();
    expect(() => apply(s, [appear(owner(s), paragraph, 'words')])).toThrow(/Only a heading/);
    for (const box of ['fade', 'lift', 'scale-subtle'])
      expect(() => apply(s, [appear(owner(s), heading, box)])).toThrow(/heading’s entrance is words, lines or none/);
    expect(() => apply(s, [appear(owner(s), home(s).rootIds[0], 'words')])).toThrow(/fade, lift, scale-subtle or none/);
    // A container is not a heading either.
    const stack = apply(s, [{ type: 'node.insert', owner: owner(s), parentId: home(s).rootIds[0], slot: 'content', primitive: 'stack' }]);
    const stackId = (home(stack).nodes[home(stack).rootIds[0]] as InstanceNode).slots!.content.at(-1)!;
    expect(home(stack).nodes[stackId].kind).toBe('element');
    expect(() => apply(stack, [appear(owner(s), stackId, 'words')])).toThrow(/fade, lift, scale-subtle or none/);
  });

  it('takes words on rich text that is one heading, which fades in whole, and refuses it on other rich text', () => {
    const { s } = withTexts();
    const sec = home(s).rootIds[0];
    const added = applyOperations(s, [
      {
        type: 'node.insert',
        owner: owner(s),
        parentId: sec,
        slot: 'content',
        primitive: 'richtext',
        text: '### Read [the guide](https://example.com/guide) first'
      },
      { type: 'node.insert', owner: owner(s), parentId: sec, slot: 'content', primitive: 'richtext', text: 'A paragraph of body text.' }
    ] as EditOperation[]);
    const [rich, body] = added.results.map((r) => r.nodeId as string);
    const next = apply(added.state, [appear(owner(s), rich, 'words')]);
    expect((home(next).nodes[rich] as TextNode).appear).toBe('words');
    expect(() => apply(added.state, [appear(owner(s), body, 'words')])).toThrow(/Only a heading/);
    const files = generateProject(next);
    compiles(files);
    const page = [...files.values()].find((src) => src.includes('the guide'))!;
    expect(page).toMatch(/<SoRichText [^\n]*data-appear="fade"/);
    expect(page).not.toContain('data-appear="words"');
  });

  it('lets go of words when the heading becomes body text', () => {
    const { s, heading } = withTexts();
    const next = apply(s, [
      appear(owner(s), heading, 'words'),
      { type: 'node.setContent', owner: owner(s), nodeId: heading, field: 'tag', value: 'h3' }
    ]);
    expect((home(next).nodes[heading] as TextNode).appear).toBe('words');
    const body = apply(next, [{ type: 'node.setContent', owner: owner(s), nodeId: heading, field: 'tag', value: 'p' }]);
    expect(Object.hasOwn(home(body).nodes[heading], 'appear')).toBe(false);
  });

  it('takes words on a design’s heading bound to its text or a list item, and on a choice of tags only while every one is a heading', () => {
    const { s, hero, grid } = withDesigns();
    let next = apply(s, [appear(hero, 'heading', 'words'), appear(grid, 'card-title', 'words')]);
    expect((next.components[hero.id].tree!.nodes.heading as TextNode).appear).toBe('words');
    expect((next.components[grid.id].tree!.nodes['card-title'] as TextNode).appear).toBe('words');
    expect(() => apply(s, [appear(hero, 'lead', 'words')])).toThrow(/Only a heading/);
    // A choice of heading levels.
    const levels = (values: string[]) => ({
      type: 'enum',
      label: 'Level',
      default: values[0],
      options: values.map((value) => ({ value, label: value }))
    });
    const withLevel = (values: string[]) => {
      const t = structuredClone(s);
      t.components[hero.id].properties.level = levels(values) as never;
      (t.components[hero.id].tree!.nodes.heading as TextNode).tag = { $prop: 'level' } as never;
      return t;
    };
    next = apply(withLevel(['h1', 'h2']), [appear(hero, 'heading', 'words')]);
    expect((next.components[hero.id].tree!.nodes.heading as TextNode).appear).toBe('words');
    expect(() => apply(withLevel(['h2', 'p']), [appear(hero, 'heading', 'words')])).toThrow(/Only a heading/);
  });

  it('shows a heading root’s words as its design’s own entrance, and a placement’s none turns them off when detached', () => {
    const { s, def, placed } = withHeadingRoot();
    const next = apply(s, [appear(def, 'root', 'words')]);
    expect(designAppear(next, next.components[def.id])).toBe('words');
    const off = apply(next, [
      appear(owner(s), placed.id, 'none'),
      { type: 'component.detachInstance', owner: owner(s), nodeId: placed.id }
    ]);
    const top = Object.values(home(off).nodes).find((n) => n.kind === 'text') as TextNode;
    expect(top).toBeDefined();
    expect(Object.hasOwn(top, 'appear')).toBe(false);
    // A placement’s box entrance, which a heading cannot keep once detached, does not bring the words back either.
    const lifted = apply(next, [
      appear(owner(s), placed.id, 'lift'),
      { type: 'component.detachInstance', owner: owner(s), nodeId: placed.id }
    ]);
    expect(
      Object.hasOwn(
        Object.values(home(lifted).nodes).find((n) => n.kind === 'text')!,
        'appear'
      )
    ).toBe(false);
    // Detached while it follows its design, the heading keeps its words.
    const kept = apply(next, [{ type: 'component.detachInstance', owner: owner(s), nodeId: placed.id }]);
    expect((Object.values(home(kept).nodes).find((n) => n.kind === 'text') as TextNode).appear).toBe('words');
  });
});

describe('a heading’s word reveal through the managed design tool', () => {
  const upsert = (nodes: unknown[], properties: Record<string, unknown> = {}): EditOperation =>
    ({ type: 'component.upsert', name: 'Reveal', properties, nodes }) as unknown as EditOperation;

  it('takes words on a heading, or one bound to a choice of headings, and refuses it on body text, rich text and a mixed choice', () => {
    const s = createStarterState('blank', 'Blank', false);
    const root = { kind: 'element', id: 'root', tag: 'section', children: ['title'] };
    let next = apply(s, [upsert([root, { kind: 'text', id: 'title', tag: 'h2', text: 'Rise in', appear: 'words' }])]);
    expect((Object.values(next.components).find((d) => d.name === 'Reveal')!.tree!.nodes.title as TextNode).appear).toBe('words');
    const level = (values: string[]) => ({
      level: { type: 'enum', label: 'Level', default: values[0], options: values.map((value) => ({ value, label: value })) }
    });
    next = apply(s, [
      upsert([root, { kind: 'text', id: 'title', tag: { $prop: 'level' }, text: 'Rise in', appear: 'words' }], level(['h2', 'h3']))
    ]);
    expect((Object.values(next.components).find((d) => d.name === 'Reveal')!.tree!.nodes.title as TextNode).appear).toBe('words');
    expect(() =>
      apply(s, [
        upsert([root, { kind: 'text', id: 'title', tag: { $prop: 'level' }, text: 'Rise in', appear: 'words' }], level(['h2', 'p']))
      ])
    ).toThrow(/only a heading can/);
    expect(() => apply(s, [upsert([root, { kind: 'text', id: 'title', tag: 'p', text: 'Body', appear: 'words' }])])).toThrow(
      /never body text/
    );
    expect(() => apply(s, [upsert([root, { kind: 'text', id: 'title', rich: true, text: ['Body'], appear: 'words' }])])).toThrow(
      /only rich text that is one heading/
    );
    next = apply(s, [
      upsert([root, { kind: 'text', id: 'title', rich: true, text: ['### Read [the guide](https://example.com/guide)'], appear: 'words' }])
    ]);
    expect((Object.values(next.components).find((d) => d.name === 'Reveal')!.tree!.nodes.title as TextNode).appear).toBe('words');
    expect(() => apply(s, [upsert([root, { kind: 'text', id: 'title', tag: 'h2', text: 'Rise in', appear: 'lift' }])])).toThrow(
      /words, lines or none/
    );
  });
});

describe('a heading’s word reveal in the generated site', () => {
  it('marks a page’s heading, keeps its text as written, and turns the observer on', () => {
    const { s, heading } = withTexts();
    const plain = generateProject(s);
    expect(plain.has(runtime)).toBe(false);
    const next = apply(s, [appear(owner(s), heading, 'words')]);
    expect(usesAppear(next)).toBe(true);
    const files = generateProject(next);
    compiles(files);
    const page = [...files.entries()].find(([path, src]) => path.endsWith('+page.svelte') && src.includes('Homes built around you'))![1];
    expect(page).toMatch(/<h2 [^>]*data-appear="words"[^>]*>\{"Homes built around you"\}<\/h2>/);
    expect(files.get(runtime)).toContain("'words'");
    expect(files.get(`${STYLES_DIR}/site.css`)).toContain('@keyframes so-appear-word');
    // The observer watches for it as the page is read, so the page needs its script.
    expect(staticHtmlVerdict(next, next.site.homePageId)).toMatchObject({ blocker: 'appear' });
  });

  it('marks a design’s heading bound to its text and each list item’s heading, and leaves body text alone', () => {
    const { s, hero, grid } = withDesigns();
    const next = apply(s, [appear(hero, 'heading', 'words'), appear(grid, 'card-title', 'words')]);
    const files = generateProject(next);
    compiles(files);
    const heroSrc = files.get(defFile(next.components[hero.id]))!;
    expect(heroSrc).toMatch(/<h1 [^>]*data-appear="words"[^>]*>\{heading\}<\/h1>/);
    expect(heroSrc).not.toMatch(/<p [^>]*data-appear/);
    expect(files.get(defFile(next.components[grid.id]))!).toMatch(/<h3 [^>]*data-appear="words"/);
  });

  it('gives a heading root’s words to its placement unless the placement turns them off', () => {
    const { s, def, placed } = withHeadingRoot();
    const next = apply(s, [appear(def, 'root', 'words')]);
    const src = generateProject(next).get(defFile(next.components[def.id]))!;
    expect(src).toMatch(/<h2 [^>]*data-appear=\{so_appear === 'none' \? undefined : so_appear \?\? "words"\}/);
    expect(usesAppear(next)).toBe(true);
    expect(staticHtmlVerdict(next, next.site.homePageId)).toMatchObject({ blocker: 'appear' });
    // Turned off by its only placement, nothing on the site enters, and the page needs no script for it.
    const off = apply(next, [appear(owner(s), placed.id, 'none')]);
    expect(usesAppear(off)).toBe(false);
    expect(staticHtmlVerdict(off, off.site.homePageId)).not.toMatchObject({ blocker: 'appear' });
  });

  it('keeps a heading root’s words as its design’s choice over the site’s motion style', () => {
    const { s, def, placed } = withHeadingRoot();
    const next = apply(s, [appear(def, 'root', 'words'), { type: 'token.setMotion', motion: { entrance: 'lift', speed: 'standard' } }]);
    expect(resolveEntrance(next, owner(s), placed.id)).toEqual({ preset: 'words', source: 'design' });
    // Without the words, the site's style reaches the placement as it does any top-level section.
    expect(
      resolveEntrance(apply(s, [{ type: 'token.setMotion', motion: { entrance: 'lift', speed: 'standard' } }]), owner(s), placed.id)
    ).toEqual({ preset: 'lift', source: 'site' });
  });

  it('writes nothing, and needs no script, for words left on text that is no longer a heading', () => {
    const { s, hero } = withDesigns();
    const t = apply(s, [appear(hero, 'heading', 'words')]);
    expect(usesAppear(t)).toBe(true);
    // A choice of tags that later gained body text.
    t.components[hero.id].properties.level = {
      type: 'enum',
      label: 'Level',
      default: 'h1',
      options: [
        { value: 'h1', label: 'h1' },
        { value: 'p', label: 'p' }
      ]
    } as never;
    (t.components[hero.id].tree!.nodes.heading as TextNode).tag = { $prop: 'level' } as never;
    expect(generateProject(t).get(defFile(t.components[hero.id]))!).not.toContain('data-appear="words"');
    expect(usesAppear(t)).toBe(false);
    expect(staticHtmlVerdict(t, t.site.homePageId)).not.toMatchObject({ blocker: 'appear' });
  });

  it('marks a collection entry’s heading bound to its title on the entry’s page', () => {
    let s = apply(createStarterState('business', 'Journal', false), [{ type: 'collection.create', collectionId: 'posts' }]);
    const layout = s.collections.posts.settings.template!;
    const title = Object.values(layout.nodes).find(
      (n) => n.kind === 'text' && n.tag === 'h1' && JSON.stringify(n.text) === JSON.stringify({ $entry: 'title' })
    )!;
    s = apply(s, [
      appear({ kind: 'template', id: 'posts' }, title.id, 'words'),
      { type: 'entry.create', collectionId: 'posts', title: 'Hello there world' } as EditOperation
    ]);
    const files = generateProject(s);
    compiles(files);
    const page = [...files.entries()].find(([path]) => path.endsWith('hello-there-world/+page.svelte'))![1];
    expect(page).toMatch(/<h1 [^>]*data-appear="words"[^>]*>\{"Hello there world"\}<\/h1>/);
    expect(files.has(runtime)).toBe(true);
  });
});

describe('a heading’s line reveal (#3505)', () => {
  it('sets lines on a page’s heading in place of words, clears it, and refuses it on body text and containers', () => {
    const { s, heading, paragraph } = withTexts();
    let next = apply(s, [appear(owner(s), heading, 'words'), appear(owner(s), heading, 'lines')]);
    expect((home(next).nodes[heading] as TextNode).appear).toBe('lines');
    next = apply(next, [appear(owner(s), heading, null)]);
    expect(Object.hasOwn(home(next).nodes[heading], 'appear')).toBe(false);
    expect(() => apply(s, [appear(owner(s), paragraph, 'lines')])).toThrow(/Only a heading .* can reveal its words or lines/);
    expect(() => apply(s, [appear(owner(s), home(s).rootIds[0], 'lines')])).toThrow(/fade, lift, scale-subtle or none/);
    // Lines left on a heading that becomes body text go with it.
    const body = apply(apply(s, [appear(owner(s), heading, 'lines')]), [
      { type: 'node.setContent', owner: owner(s), nodeId: heading, field: 'tag', value: 'p' }
    ]);
    expect(Object.hasOwn(home(body).nodes[heading], 'appear')).toBe(false);
  });

  it('takes lines on a heading through the managed design tool, and refuses it on body text', () => {
    const s = createStarterState('blank', 'Blank', false);
    const upsert = (nodes: unknown[]): EditOperation =>
      ({ type: 'component.upsert', name: 'Reveal', properties: {}, nodes }) as unknown as EditOperation;
    const root = { kind: 'element', id: 'root', tag: 'section', children: ['title'] };
    const next = apply(s, [upsert([root, { kind: 'text', id: 'title', tag: 'h2', text: 'Rise in', appear: 'lines' }])]);
    expect((Object.values(next.components).find((d) => d.name === 'Reveal')!.tree!.nodes.title as TextNode).appear).toBe('lines');
    expect(() => apply(s, [upsert([root, { kind: 'text', id: 'title', tag: 'p', text: 'Body', appear: 'lines' }])])).toThrow(
      /can reveal its words or lines, never body text/
    );
  });

  it('marks the heading for its lines, keeps its text as written, and needs the observer and its script', () => {
    const { s, heading } = withTexts();
    const next = apply(s, [appear(owner(s), heading, 'lines')]);
    expect(usesAppear(next)).toBe(true);
    const files = generateProject(next);
    compiles(files);
    const page = [...files.entries()].find(([path, src]) => path.endsWith('+page.svelte') && src.includes('Homes built around you'))![1];
    expect(page).toMatch(/<h2 [^>]*data-appear="lines"[^>]*>\{"Homes built around you"\}<\/h2>/);
    expect(files.get(runtime)).toContain("'lines'");
    expect(files.get(`${STYLES_DIR}/site.css`)).toContain('@keyframes so-appear-line');
    expect(staticHtmlVerdict(next, next.site.homePageId)).toMatchObject({ blocker: 'appear' });
  });

  it('gives a heading root’s lines to its placement unless the placement turns them off, and a design’s rich heading fades in whole', () => {
    const { s, def, placed } = withHeadingRoot();
    const next = apply(s, [appear(def, 'root', 'lines')]);
    expect(designAppear(next, next.components[def.id])).toBe('lines');
    expect(generateProject(next).get(defFile(next.components[def.id]))!).toMatch(
      /<h2 [^>]*data-appear=\{so_appear === 'none' \? undefined : so_appear \?\? "lines"\}/
    );
    expect(
      resolveEntrance(apply(next, [{ type: 'token.setMotion', motion: { entrance: 'lift', speed: 'standard' } }]), owner(s), placed.id)
    ).toEqual({ preset: 'lines', source: 'design' });
    const off = apply(next, [appear(owner(s), placed.id, 'none')]);
    expect(usesAppear(off)).toBe(false);
    expect(staticHtmlVerdict(off, off.site.homePageId)).not.toMatchObject({ blocker: 'appear' });
    // Rich text that is one heading takes lines too, and fades in whole as it does with words.
    const rich = applyOperations(s, [
      {
        type: 'node.insert',
        owner: owner(s),
        parentId: null,
        primitive: 'richtext',
        text: '### Read [the guide](https://example.com/guide) first'
      }
    ] as EditOperation[]);
    const richId = rich.results[0].nodeId as string;
    const withRich = apply(rich.state, [appear(owner(s), richId, 'lines')]);
    const page = [...generateProject(withRich).values()].find((src) => src.includes('the guide'))!;
    expect(page).toMatch(/<SoRichText [^\n]*data-appear="fade"/);
    expect(page).not.toContain('data-appear="lines"');
  });
});
