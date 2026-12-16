import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementRef, InstanceNode, OwnerRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { anchorCapable, entranceCapable, instancesOf } from '@engine/tree';
import { validateState } from '@pipeline/validate';
import { generateProject } from '@generator/index';
import { defKey } from '@shared/component-paths';
import { partStyleControls, placementStyleControls } from '@shared/styles';
import { ProjectSession } from '../../src/main/project/session';
import { P, item, prop } from '@catalogue/dsl';
import { makeInstance } from '@engine/install';
import { foundationDesign, projectDesign } from './fixtures/packs';
import { boundaryOf, configuredThemeSection, createComponentTarget, descOf, designCtx, selectionFromChain } from '@shared/model';
import { getTheme } from '@catalogue/index';
import { developerModeRefusal } from '@pipeline/developer-mode';
import { repeatedPartList } from '@shared/item-styles';
import type { EditOperation } from '@shared/ops';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const home = (s: ProjectState) => s.pages[s.site.homePageId];

/** A Section on a blank site holding a heading, a paragraph and a button: the issue's "custom layout inside a Section". */
async function composedSection() {
  const dir = mkdtempSync(join(tmpdir(), 'so-create-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('blank', 'Expo', false));
  const owner = { kind: 'page' as const, id: s.state.site.homePageId };
  const made = await s.apply(
    { operations: [{ type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }] },
    { label: 'Insert section' }
  );
  const section = made.results![0].nodeId as string;
  await s.apply(
    {
      operations: [
        { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'heading', text: 'Welcome to Expo' },
        { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'paragraph', text: 'Open daily from nine.' },
        { type: 'node.insert', owner, parentId: section, slot: 'content', primitive: 'button', text: 'Book a visit' }
      ]
    },
    { label: 'Fill section' }
  );
  // Sections before and after it, so the component has to take the section's own place.
  await s.apply(
    {
      operations: [
        { type: 'node.insert', owner, parentId: null, index: 0, componentId: 'layout.section' },
        { type: 'node.insert', owner, parentId: null, componentId: 'layout.section' }
      ]
    },
    { label: 'Insert sections' }
  );
  const other = await s.apply({ operations: [{ type: 'page.create', title: 'Visit' }] }, { label: 'Add page' });
  return { s, owner, section, otherPage: other.results![0].pageId as string };
}

describe('Create component from a composed Section (#173)', () => {
  it('keeps hard breaks editable when a heading becomes a property', () => {
    for (const heading of ['Welcome', 'Welcome\nto Expo']) {
      const state = createStarterState('blank', 'Expo', false);
      const owner = { kind: 'page' as const, id: state.site.homePageId };
      const start = applyOperations(state, [{ type: 'node.insert', owner, parentId: null, primitive: 'heading', text: heading }]);
      const made = applyOperations(start.state, [
        { type: 'component.createFromNode', owner, nodeId: start.results[0].nodeId as string, name: 'Masthead' }
      ]);
      const id = made.results[0].definitionId as string;
      expect(made.state.components[id].properties.heading).toMatchObject({ default: heading, multiline: heading.includes('\n') });
      const nodeId = made.results[0].nodeId as string;
      const changed = applyOperations(made.state, [{ type: 'instance.setProp', owner, nodeId, prop: 'heading', value: heading }]);
      const item = home(changed.state).nodes[nodeId] as InstanceNode;
      expect(item.props.heading ?? made.state.components[id].properties.heading.default).toBe(heading);
    }
  });
  it('packages the section and its slotted content, replaces the placement, inserts intact copies and undoes in one step', async () => {
    const { s, owner, section, otherPage } = await composedSection();
    const before = structuredClone(home(s.state));
    const slotted = (home(s.state).nodes[section] as InstanceNode).slots!.content;
    expect(slotted).toHaveLength(3);

    const made = await s.apply(
      { operations: [{ type: 'component.createFromNode', owner, nodeId: section, name: 'Welcome band' }] },
      { label: 'Create component Welcome band' }
    );
    expect(made.ok).toBe(true);
    const defId = made.results![0].definitionId as string;
    const placed = made.results![0].nodeId as string;
    const def = s.state.components[defId];

    // The design is the section with its content inside it, every piece of copy a property of its own.
    const root = def.tree!.nodes[def.tree!.rootIds[0]] as InstanceNode;
    expect(root.kind).toBe('instance');
    expect(root.definitionId).toBe('foundation.layout.section');
    expect(root.slots!.content).toHaveLength(3);
    expect(Object.keys(def.properties).sort()).toEqual(['buttonLabel', 'buttonLink', 'heading', 'text']);
    expect(def.properties.heading.default).toBe('Welcome to Expo');
    expect(def.parts.root.label).toBe('Section');

    // The page now holds one placement where the section was, and none of the section's own nodes.
    const page = home(s.state);
    expect(page.rootIds).toEqual([before.rootIds[0], placed, before.rootIds[2]]);
    for (const id of [section, ...slotted]) expect(page.nodes[id]).toBeUndefined();
    expect(Object.keys(page.nodes).sort()).toEqual([before.rootIds[0], placed, before.rootIds[2]].sort());
    // The placement shows the section's content as the component's defaults, and follows them (#2831).
    expect(Object.hasOwn((page.nodes[placed] as InstanceNode).props, 'heading')).toBe(false);
    expect(generateProject(s.state).get('src/routes/+page.svelte')).toContain('Welcome to Expo');

    // Placed on another page, the copy shows the same section with the same content.
    const ins = await s.apply(
      { operations: [{ type: 'node.insert', owner: { kind: 'page', id: otherPage }, parentId: null, definitionId: defId }] },
      { label: 'Insert Welcome band' }
    );
    expect(ins.ok).toBe(true);
    expect(instancesOf(s.state, defId)).toHaveLength(2);
    expect(validateState(s.state).filter((d) => d.severity === 'error')).toEqual([]);
    const files = generateProject(s.state);
    const visit = files.get(`src/routes${s.state.pages[otherPage].route}+page.svelte`)!;
    expect(visit).toBeDefined();
    const svelte = [...files].find(([p]) => p.includes(defKey(defId)))?.[1] ?? '';
    expect(svelte).toContain('Welcome to Expo');
    expect(svelte).toContain('slot_content');
    // Each copy's copy is its own: a heading changed on the other page shows there, and only there.
    const copy = ins.results![0].nodeId as string;
    await s.apply(
      {
        operations: [
          { type: 'instance.setProp', owner: { kind: 'page', id: otherPage }, nodeId: copy, prop: 'heading', value: 'Hall opens at ten' }
        ]
      },
      { label: 'Edit heading' }
    );
    const after = generateProject(s.state);
    expect(after.get(`src/routes${s.state.pages[otherPage].route}+page.svelte`)).toContain('Hall opens at ten');
    expect(after.get('src/routes/+page.svelte')).not.toContain('Hall opens at ten');
    await s.undo();

    // Undo the insert, then the creation: one step puts the section and its content back exactly as they were.
    await s.undo();
    expect(s.historyInfo().undoLabel).toBe('Create component Welcome band');
    await s.undo();
    expect(home(s.state)).toEqual(before);
    expect(s.state.components[defId]).toBeUndefined();
  });
});

/** The business starter with a Section on top holding a stack (with a heading), a paragraph, an image, a button, an
 *  icon and a divider, an empty Section below it, and a project component being edited everywhere. The Sections are
 *  Foundation's, or with `designed`, a section the project designed in the editor. */
function library(designed = false) {
  let s: ProjectState = createStarterState('business', 'Test Studio', false);
  const page: OwnerRef = { kind: 'page', id: s.site.homePageId };
  const ins = (op: Record<string, unknown>) => {
    const r = applyOperations(s, [{ type: 'node.insert', owner: page, ...op } as never]);
    s = r.state;
    return r.results[0].nodeId as string;
  };
  const what = designed
    ? {
        definitionId: projectDesign(s, {
          componentId: 'project.section',
          name: 'Section',
          properties: {},
          slots: { content: { label: 'Content' } },
          parts: { root: { nodeId: 'root', label: 'Section' }, container: { nodeId: 'inner', label: 'Container' } },
          build: (b) =>
            b.el('root', 'section', { name: 'Section' }, [
              b.el('inner', 'div', { name: 'Container' }, [b.slot('content-slot', 'content', { name: 'Content' })])
            ])
        }).id
      }
    : { componentId: 'layout.section' };
  const section = ins({ parentId: null, index: 0, ...what });
  const empty = ins({ parentId: null, index: 1, ...what });
  const into = (primitive: string, extra: Record<string, unknown> = {}) => ins({ parentId: section, slot: 'content', primitive, ...extra });
  const stack = into('stack');
  const heading = ins({ parentId: stack, primitive: 'heading', text: 'Title' });
  const kinds = {
    stack,
    heading,
    text: into('paragraph', { text: 'Copy' }),
    image: into('image'),
    link: into('button', { text: 'Go' }),
    icon: into('icon'),
    divider: into('divider')
  };
  const hero = s.pages[page.id].rootIds.find(
    (id) => s.components[(s.pages[page.id].nodes[id] as InstanceNode).definitionId]?.componentId === 'hero.split'
  )!;
  const cardStack = into('stack');
  ins({ parentId: cardStack, primitive: 'heading', text: 'Card title' });
  const card = applyOperations(s, [{ type: 'component.createFromNode', owner: page, nodeId: cardStack, name: 'Card' }]);
  s = card.state;
  const cardDef = s.components[card.results[0].definitionId as string];
  const at = (owner: OwnerRef, nodeId: string, instancePath: string[] = []): ElementRef => ({ owner, instancePath, nodeId });
  return { s, page, section, empty, kinds, hero, card: card.results[0].nodeId as string, cardDef, at };
}

describe('where Create component… is offered (#173)', () => {
  it('offers every element and basic element, and a section holding content, on a page', () => {
    const { s, page, kinds, at } = library();
    const snap = { state: s };
    for (const [kind, id] of Object.entries(kinds)) expect(createComponentTarget(snap, at(page, id)), kind).toEqual(at(page, id));
    // What the menu acts on is the node alone, whichever repeated item it was picked in.
    expect(createComponentTarget(snap, { ...at(page, kinds.text), itemPath: ['i1'], partId: 'x' })).toEqual(at(page, kinds.text));
    // A section designed in the editor, holding content.
    const designed = library(true);
    expect(createComponentTarget({ state: designed.s }, designed.at(designed.page, designed.section))).toEqual(
      designed.at(designed.page, designed.section)
    );
  });

  it('offers the release’s Section holding content, which becomes a component with it', () => {
    const { s, page, section, empty, at } = library();
    expect(s.components[(s.pages[page.id].nodes[section] as InstanceNode).definitionId].kind).toBe('code');
    expect(createComponentTarget({ state: s }, at(page, section))).toEqual(at(page, section));
    // The empty one below has nothing of its own to package, nor content kept under a slot it does not declare.
    expect(createComponentTarget({ state: s }, at(page, empty))).toBeNull();
    const stray = structuredClone(s);
    (stray.pages[page.id].nodes[empty] as InstanceNode).slots = {
      sidebar: [(stray.pages[page.id].nodes[section] as InstanceNode).slots!.content[0]]
    };
    expect(createComponentTarget({ state: stray }, at(page, empty))).toBeNull();
    const r = applyOperations(s, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Intro band' }]);
    const made = r.state.components[r.results[0].definitionId as string];
    expect(made.kind).toBe('managed');
    expect(r.state.components[(made.tree!.nodes[made.tree!.rootIds[0]] as InstanceNode).definitionId].kind).toBe('code');
    // The new component's root is the theme's Section, so its placements take an anchor and an entrance through it.
    expect(anchorCapable(r.state, made)).toBe(true);
    expect(entranceCapable(r.state, made)).toBe(true);
    const placed = r.results[0].nodeId as string;
    expect(
      applyOperations(r.state, [{ type: 'node.setContent', owner: page, nodeId: placed, field: 'anchor', value: 'intro' }]).state.pages[
        page.id
      ].nodes[placed].anchor
    ).toBe('intro');
  });

  it('leaves out a node that is not attached to the page', () => {
    const { s, page, kinds, at } = library();
    const stray = structuredClone(s);
    stray.pages[page.id].nodes.n_stray0000 = { ...structuredClone(stray.pages[page.id].nodes[kinds.text]), id: 'n_stray0000' };
    expect(createComponentTarget({ state: stray }, at(page, 'n_stray0000'))).toBeNull();
  });

  it('leaves out an empty section, a plain placement and a slot that is not declared', () => {
    // Sections designed in the editor (Foundation's, which is code, is above).
    const { s, page, section, empty, hero, card, at } = library(true);
    expect(createComponentTarget({ state: s }, at(page, empty))).toBeNull();
    // A section whose content was all removed keeps an empty slot list: still nothing to package.
    const filled = applyOperations(s, [
      { type: 'node.insert', owner: page, parentId: empty, slot: 'content', primitive: 'paragraph', text: 'Brief' }
    ]);
    const emptied = applyOperations(filled.state, [{ type: 'node.remove', owner: page, nodeId: filled.results[0].nodeId as string }]).state;
    expect((emptied.pages[page.id].nodes[empty] as InstanceNode).slots).toEqual({ content: [] });
    expect(createComponentTarget({ state: filled.state }, at(page, empty))).toEqual(at(page, empty));
    expect(createComponentTarget({ state: emptied }, at(page, empty))).toBeNull();
    // A project component with no content of its own is a component already. A theme's section written as code is
    // offered (#2148): its configuration is its own to package.
    expect(createComponentTarget({ state: s }, at(page, hero))).toEqual(at(page, hero));
    expect(createComponentTarget({ state: s }, at(page, card))).toBeNull();
    // Content kept under a slot name the section does not declare is not content it shows.
    const stray = structuredClone(s);
    const sec = stray.pages[page.id].nodes[empty] as InstanceNode;
    sec.slots = { sidebar: [(stray.pages[page.id].nodes[section] as InstanceNode).slots!.content[0]] };
    expect(createComponentTarget({ state: stray }, at(page, empty))).toBeNull();
    // A section converted to code keeps its content in the slot its code declares: offered as Foundation's is.
    const coded = applyOperations(s, [{ type: 'component.convertToCode', owner: page, nodeId: section }]).state;
    expect(coded.components[(coded.pages[page.id].nodes[section] as InstanceNode).definitionId].kind).toBe('code');
    expect((coded.pages[page.id].nodes[section] as InstanceNode).slots!.content.length).toBeGreaterThan(0);
    expect(createComponentTarget({ state: coded }, at(page, section))).toEqual(at(page, section));
  });

  it('leaves out the shared header and footer, parts inside a placement, missing nodes and a read-only project', () => {
    const { s, page, section, kinds, at } = library();
    // A paragraph of its own in the shared header or footer: anything else would be offered, but they are shared.
    for (const part of ['header', 'footer'] as const) {
      const shelled = structuredClone(s);
      const para = { ...structuredClone(s.pages[page.id].nodes[kinds.text]), id: 'n_shell0000' };
      shelled.site.shell[part].nodes[para.id] = para;
      shelled.site.shell[part].rootIds.push(para.id);
      expect(createComponentTarget({ state: shelled }, at({ kind: 'shell', id: part }, para.id)), part).toBeNull();
    }
    // A reference through a placement never names the page's own node of the same ID.
    expect(createComponentTarget({ state: s }, at(page, kinds.text, [section]))).toBeNull();
    const sectionDef = s.components[(s.pages[page.id].nodes[section] as InstanceNode).definitionId];
    // A part row in Layers, even one naming the placed component's own root, is not the placement.
    expect(createComponentTarget({ state: s }, at(page, sectionDef.parts.root.nodeId, [section]))).toBeNull();
    expect(createComponentTarget({ state: s }, at(page, sectionDef.parts.container.nodeId, [section]))).toBeNull();
    expect(createComponentTarget({ state: s }, at(page, 'n_gone0000'))).toBeNull();
    expect(createComponentTarget({ state: s, readOnly: true }, at(page, kinds.text))).toBeNull();
    expect(createComponentTarget(null, at(page, kinds.text))).toBeNull();
    expect(createComponentTarget({ state: s }, null)).toBeNull();
  });

  it('offers what is inside a project component being edited everywhere, but not its root, its slots or a theme design', () => {
    const { s, cardDef, at } = library();
    const owner: OwnerRef = { kind: 'component', id: cardDef.id };
    const root = cardDef.tree!.rootIds[0];
    const heading = Object.values(cardDef.tree!.nodes).find((n) => n.kind === 'text')!.id;
    expect(createComponentTarget({ state: s }, at(owner, heading))).toEqual(at(owner, heading));
    expect(createComponentTarget({ state: s }, at(owner, root))).toBeNull();
    // The theme's own Section is never edited in place.
    const section = s.components['foundation.layout.section'];
    expect(createComponentTarget({ state: s }, at({ kind: 'component', id: section.id }, section.parts.container.nodeId))).toBeNull();
    // A project copy of a theme's design: its container is offered, its slot is not; nor is a repeat in a copy of a
    // grid. Foundation's Section and grid are code, so these are a theme's designs made with the editor's tree.
    const designed = foundationDesign({
      componentId: 'designed.section',
      name: 'Section',
      properties: {},
      slots: { content: { label: 'Content' } },
      parts: { root: { nodeId: 'root', label: 'Section' }, container: { nodeId: 'inner', label: 'Container' } },
      build: (b) => b.el('root', 'section', {}, [b.el('inner', 'div', { name: 'Container' }, [b.slot('content-slot', 'content')])])
    });
    const grid = foundationDesign({
      componentId: 'designed.grid',
      name: 'Services grid',
      properties: { items: P.list('Cards', 'Card', { title: P.str('Title', 'Service') }, [{ title: 'Planning' }]) },
      parts: { root: { nodeId: 'root', label: 'Section' } },
      build: (b) =>
        b.el('root', 'section', {}, [
          b.el('grid', 'ul', {}, [b.repeat('cards', 'items', [b.el('card', 'li', {}, [b.text('card-title', 'h3', item('title'))])])])
        ])
    });
    s.components[designed.id] = designed;
    s.components[grid.id] = grid;
    const forked = applyOperations(s, [
      { type: 'component.fork', definitionId: designed.id },
      { type: 'component.fork', definitionId: grid.id }
    ]);
    const [sec, grd] = forked.results.map((r) => forked.state.components[r.definitionId as string]);
    const own = (d: typeof sec): OwnerRef => ({ kind: 'component', id: d.id });
    const slot = Object.values(sec.tree!.nodes).find((n) => n.kind === 'slot')!.id;
    const repeat = Object.values(grd.tree!.nodes).find((n) => n.kind === 'repeat')!.id;
    expect(createComponentTarget({ state: forked.state }, at(own(sec), sec.parts.container.nodeId))).toEqual(
      at(own(sec), sec.parts.container.nodeId)
    );
    expect(createComponentTarget({ state: forked.state }, at(own(sec), slot))).toBeNull();
    expect(createComponentTarget({ state: forked.state }, at(own(grd), repeat))).toBeNull();
  });
});

describe('a theme section set up on a page (#2148)', () => {
  /** A blank site's home page holding each of the theme's sections written as code with no slots, one of its blocks in
   *  a Section, and an empty Section. */
  function sections() {
    let s: ProjectState = createStarterState('blank', 'Test Studio', false);
    const page: OwnerRef = { kind: 'page', id: s.site.homePageId };
    const ins = (op: Record<string, unknown>) => {
      const r = applyOperations(s, [{ type: 'node.insert', owner: page, ...op } as never]);
      s = r.state;
      return r.results[0].nodeId as string;
    };
    const theme = getTheme(s.site.themeId).components;
    const configured = theme.filter((d) => d.kind === 'code' && d.category !== 'shell' && !d.slots && d.insertAs !== 'element');
    const placed = Object.fromEntries(configured.map((d) => [d.componentId, ins({ parentId: null, componentId: d.componentId })]));
    const section = ins({ parentId: null, componentId: 'layout.section' });
    const block = ins({ parentId: section, slot: 'content', componentId: 'block.testimonial' });
    const empty = ins({ parentId: null, componentId: 'layout.section' });
    const at = (nodeId: string): ElementRef => ({ owner: page, instancePath: [], nodeId });
    return { s: () => s, page, placed, section, block, empty, at };
  }

  it('offers Create component… on each of the theme’s sections written as code, as placed, without Developer mode', () => {
    const { s, placed, block, empty, at } = sections();
    const state = s();
    // The sections the issue names among them, each offered from the first moment it is placed.
    expect(Object.keys(placed)).toEqual(
      expect.arrayContaining(['hero.split', 'cta.banner', 'features.grid', 'testimonials.grid', 'faq.list'])
    );
    for (const [componentId, nodeId] of Object.entries(placed))
      expect(createComponentTarget({ state }, at(nodeId)), componentId).toEqual(at(nodeId));
    const cta = (state.pages[state.site.homePageId].nodes[placed['cta.banner']] as InstanceNode).definitionId;
    expect(configuredThemeSection(state, state.components[cta])).toBe(true);
    // A block goes inside a layout, and a section with slots is offered only while they hold content.
    expect(createComponentTarget({ state }, at(block))).toBeNull();
    expect(createComponentTarget({ state }, at(empty))).toBeNull();
    // A project's own code section is a component already; the shared header never is.
    const unique = applyOperations(state, [
      { type: 'component.makeUnique', owner: at(placed['cta.banner']).owner, nodeId: placed['cta.banner'] }
    ]).state;
    expect(createComponentTarget({ state: unique }, at(placed['cta.banner']))).toBeNull();
    expect(
      configuredThemeSection(
        state,
        state.components['foundation.shell.header'] ?? getTheme(state.site.themeId).components.find((d) => d.componentId === 'shell.header')
      )
    ).toBe(false);
    // A theme's section designed in the editor is made unique instead, which needs no Developer mode.
    const designed = foundationDesign({
      componentId: 'designed.band',
      name: 'Band',
      properties: {},
      parts: { root: { nodeId: 'root', label: 'Band' } },
      build: (b) => b.el('root', 'section', {}, [])
    });
    expect(designed).toMatchObject({ owner: 'theme', kind: 'managed' });
    expect(configuredThemeSection(state, designed)).toBe(false);
    expect(createComponentTarget({ state, readOnly: true }, at(placed['cta.banner']))).toBeNull();
    // Content mode protects how the site is built: the project would refuse it, so it is not offered. A live session's
    // guest edits by the role the host gave it.
    const content = structuredClone(state);
    content.manifest.editingMode = 'content';
    expect(createComponentTarget({ state: content }, at(placed['cta.banner']))).toBeNull();
    expect(createComponentTarget({ state: content, workspaceKey: 'remote:room' }, at(placed['cta.banner']))).toEqual(
      at(placed['cta.banner'])
    );
  });

  it('packages its copy, design and phone styles, places it again with shared updates, and makes one unique, all without Developer mode', () => {
    const { s: get, page, placed } = sections();
    let s = get();
    const nodeId = placed['cta.banner'];
    const set: EditOperation[] = [
      { type: 'instance.setProp', owner: page, nodeId, prop: 'heading', value: 'Book a studio tour' },
      { type: 'instance.setVariant', owner: page, nodeId, axis: 'tone', variant: 'inverse' },
      { type: 'node.setStyle', owner: page, nodeId, partId: 'root', scope: 'base', property: 'paddingBlock', value: '6rem' },
      { type: 'node.setStyle', owner: page, nodeId, partId: 'panel', scope: 'phone', property: 'paddingInline', value: '1rem' },
      { type: 'node.setContent', owner: page, nodeId, field: 'anchor', value: 'tour' }
    ];
    s = applyOperations(s, set).state;
    const configured = structuredClone(s.pages[page.id].nodes[nodeId] as InstanceNode);
    const create: EditOperation = { type: 'component.createFromNode', owner: page, nodeId, name: 'Tour banner' };
    expect(developerModeRefusal(s, [create])).toBeNull();
    const made = applyOperations(s, [create]);
    s = made.state;
    const def = s.components[made.results[0].definitionId as string];
    expect(def).toMatchObject({
      kind: 'managed',
      owner: 'project',
      name: 'Tour banner',
      insertAs: 'section',
      dependencies: [configured.definitionId]
    });
    // The design is the configured section, its theme code used as it is: no code of the project's own.
    const root = def.tree!.nodes[def.tree!.rootIds[0]] as InstanceNode;
    expect(root).toMatchObject({
      kind: 'instance',
      definitionId: configured.definitionId,
      props: configured.props,
      variants: configured.variants,
      overrides: configured.overrides
    });
    expect(root.overrides!.panel!.phone!.paddingInline).toBe('1rem');
    expect(root.anchor).toBeUndefined();
    expect(Object.values(s.components).filter((d) => d.owner === 'project' && d.kind === 'code')).toEqual([]);
    // The page's anchor stays on the placement, which takes the section's place.
    const placement = made.results[0].nodeId as string;
    expect(s.pages[page.id].rootIds.indexOf(placement)).toBe(get().pages[page.id].rootIds.indexOf(nodeId));
    expect(s.pages[page.id].nodes[placement]).toMatchObject({ kind: 'instance', definitionId: def.id, anchor: 'tour' });

    // Placed on another page, both show the one shared design, and an edit everywhere changes it for both.
    const other = applyOperations(s, [{ type: 'page.create', title: 'Visit' }]);
    s = other.state;
    const visit: OwnerRef = { kind: 'page', id: other.results[0].pageId as string };
    const again = applyOperations(s, [{ type: 'node.insert', owner: visit, parentId: null, definitionId: def.id }]);
    s = again.state;
    expect(validateState(s).filter((d) => d.severity === 'error')).toEqual([]);
    const design = (files: Map<string, string>) => [...files].find(([p]) => p.includes(defKey(def.id)))?.[1] ?? '';
    expect(design(generateProject(s))).toContain('Book a studio tour');
    s = applyOperations(s, [
      {
        type: 'instance.setProp',
        owner: { kind: 'component', id: def.id },
        nodeId: root.id,
        prop: 'heading',
        value: 'Tours every Saturday'
      }
    ]).state;
    const shared = design(generateProject(s));
    expect(shared).toContain('Tours every Saturday');
    expect(shared).not.toContain('Book a studio tour');
    expect(instancesOf(s, def.id)).toHaveLength(2);
    // Its design choices are changed everywhere too.
    s = applyOperations(s, [
      { type: 'instance.setVariant', owner: { kind: 'component', id: def.id }, nodeId: root.id, axis: 'tone', variant: 'muted' }
    ]).state;
    expect((s.components[def.id].tree!.nodes[root.id] as InstanceNode).variants?.tone).toBe('muted');

    // Make unique detaches one placement into a design of its own, still on the theme's code.
    const detach: EditOperation = { type: 'component.makeUnique', owner: visit, nodeId: again.results[0].nodeId as string };
    expect(developerModeRefusal(s, [detach])).toBeNull();
    const unique = applyOperations(s, [detach]);
    const copy = unique.state.components[unique.results[0].definitionId as string];
    expect(copy).toMatchObject({ kind: 'managed', owner: 'project' });
    expect(copy.tree!.nodes[copy.tree!.rootIds[0]]).toMatchObject({
      definitionId: configured.definitionId,
      props: { heading: 'Tours every Saturday' },
      variants: { tone: 'muted' },
      overrides: configured.overrides
    });
    expect(instancesOf(unique.state, def.id)).toHaveLength(1);
  });

  it('keeps a list’s items, in order, and refuses one item styled on its own', () => {
    const { s: get, page, placed } = sections();
    const nodeId = placed['faq.list'];
    const s = applyOperations(get(), [
      {
        type: 'instance.setProp',
        owner: page,
        nodeId,
        prop: 'items',
        value: [
          { id: 'q1', question: 'Do you open on Sundays?', answer: 'From **ten**.' },
          { id: 'q2', question: 'Is there parking?', answer: 'Behind the hall.' }
        ]
      }
    ]).state;
    const made = applyOperations(s, [{ type: 'component.createFromNode', owner: page, nodeId, name: 'Visitor FAQ' }]);
    const def = made.state.components[made.results[0].definitionId as string];
    const items = (def.tree!.nodes[def.tree!.rootIds[0]] as InstanceNode).props.items as Array<{
      id: string;
      question: string;
      answer: unknown;
    }>;
    expect(new Set(items.map((i) => i.id)).size).toBe(2);
    // An answer is rich text: the words given are kept as its paragraph, with their formatting.
    expect(items.map((i) => [i.question, i.answer])).toEqual([
      ['Do you open on Sundays?', [{ type: 'p', spans: [{ text: 'From ' }, { text: 'ten', strong: true }, { text: '.' }] }]],
      ['Is there parking?', [{ type: 'p', spans: [{ text: 'Behind the hall.' }] }]]
    ]);
    const part = Object.keys(made.state.components[(s.pages[page.id].nodes[nodeId] as InstanceNode).definitionId].parts).find(
      (p) =>
        p !== 'root' &&
        repeatedPartList(made.state.components[(s.pages[page.id].nodes[nodeId] as InstanceNode).definitionId], p) === 'items'
    );
    expect(part).toBeDefined();
    const styled = applyOperations(s, [
      { type: 'node.setStyle', owner: page, nodeId, partId: part!, itemId: 'q2', scope: 'phone', property: 'paddingBlock', value: '2rem' }
    ]).state;
    expect(() => applyOperations(styled, [{ type: 'component.createFromNode', owner: page, nodeId, name: 'Visitor FAQ' }])).toThrow(
      /on its own/
    );
  });
});

describe('a component made from a section (#173)', () => {
  it('keeps the section’s name and the styles its root offers', () => {
    const { s, page, section } = library();
    const named = applyOperations(s, [{ type: 'node.rename', owner: page, nodeId: section, name: 'Studio intro' }]).state;
    const unnamed = applyOperations(s, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Intro band' }]);
    const def = unnamed.state.components[unnamed.results[0].definitionId as string];
    const sectionDef = s.components['foundation.layout.section'];
    expect(def.parts.root.label).toBe('Section');
    expect(def.description).toBe('Project component created from Section.');
    // All but Parallax, which only the Section's own placement can turn on (#3504).
    const offered = partStyleControls(sectionDef, 'root')!;
    expect(offered).toContain('parallax');
    expect(def.parts.root.styleControls).toEqual(offered.filter((c) => c !== 'parallax'));
    expect(placementStyleControls(def, 'root', false)).toEqual([...offered.filter((c) => c !== 'parallax'), 'hidden']);
    const r = applyOperations(named, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Intro band' }]);
    expect(r.state.components[r.results[0].definitionId as string].parts.root.label).toBe('Studio intro');
    expect(r.state.components[r.results[0].definitionId as string].description).toBe('Project component created from Studio intro.');
  });

  it('copies whatever the placed component’s root offers, an empty list included', () => {
    const { s, page, hero, section } = library();
    const heroDef = s.components[(s.pages[page.id].nodes[hero] as InstanceNode).definitionId];
    const wrapped = applyOperations(s, [{ type: 'component.createFromNode', owner: page, nodeId: hero, name: 'Hero wrap' }]);
    const wrap = wrapped.state.components[wrapped.results[0].definitionId as string];
    expect(wrap.parts.root.label).toBe(heroDef.name);
    expect(wrap.parts.root.styleControls).toEqual(partStyleControls(heroDef, 'root'));
    expect(wrap.parts.root.styleControls).not.toEqual(partStyleControls(s.components['foundation.layout.section'], 'root'));
    // A root that takes no styles but Hidden stays that way.
    const bare = structuredClone(s);
    bare.components['foundation.layout.section'].parts.root.styleControls = [];
    const made = applyOperations(bare, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Bare band' }]);
    const def = made.state.components[made.results[0].definitionId as string];
    expect(def.parts.root.styleControls).toEqual([]);
    expect(placementStyleControls(def, 'root', false)).toEqual(['hidden']);
  });

  it('keeps the section’s own styles and tone, and every anchor inside it', () => {
    const { s: base, page, section, kinds } = library();
    let s = base;
    const tone = Object.keys(s.components['foundation.layout.section'].variantAxes!.tone.options).find((o) => o !== 'default')!;
    s = applyOperations(s, [
      { type: 'node.setStyle', owner: page, nodeId: section, partId: 'root', scope: 'base', property: 'paddingBlock', value: '5rem' },
      { type: 'instance.setVariant', owner: page, nodeId: section, axis: 'tone', variant: tone },
      { type: 'node.setContent', owner: page, nodeId: kinds.text, field: 'anchor', value: 'story' }
    ]).state;
    const r = applyOperations(s, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Intro band' }]);
    const def = r.state.components[r.results[0].definitionId as string];
    const root = def.tree!.nodes[def.tree!.rootIds[0]] as InstanceNode;
    expect(root.overrides?.root?.base?.paddingBlock).toBe('5rem');
    expect(root.variants?.tone).toBe(tone);
    // A link to the paragraph keeps working: the one copy on the page still renders it, on the paragraph.
    const anchored = Object.values(def.tree!.nodes).filter((n) => n.anchor === 'story');
    expect(anchored).toHaveLength(1);
    expect(anchored[0]).toMatchObject({ kind: 'text', tag: 'p', text: { $prop: 'text' } });
  });

  it('keeps the section’s own anchor on the placement, not in the design', () => {
    // A section designed in the editor (Foundation's, which is code, is below).
    const { s: base, page, section } = library(true);
    const s = applyOperations(base, [{ type: 'node.setContent', owner: page, nodeId: section, field: 'anchor', value: 'intro' }]).state;
    const r = applyOperations(s, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Intro band' }]);
    const def = r.state.components[r.results[0].definitionId as string];
    expect((def.tree!.nodes[def.tree!.rootIds[0]] as InstanceNode).anchor).toBeUndefined();
    expect((r.state.pages[page.id].nodes[r.results[0].nodeId as string] as InstanceNode).anchor).toBe('intro');
  });

  it('takes an anchor on the release’s Section', () => {
    const { s, page, section } = library();
    expect(() =>
      applyOperations(s, [{ type: 'node.setContent', owner: page, nodeId: section, field: 'anchor', value: 'intro' }])
    ).not.toThrow();
  });

  it('carries a code component’s styles into the design, and refuses root styles its code would drop there', () => {
    let s: ProjectState = createStarterState('business', 'Test Studio', false);
    const page: OwnerRef = { kind: 'page', id: s.site.homePageId };
    // A unique copy of Foundation's Call to action, which is code: the project's own, so its source is read.
    const cta = s.pages[page.id].rootIds.find(
      (id) => s.components[(s.pages[page.id].nodes[id] as InstanceNode).definitionId]?.componentId === 'cta.banner'
    )!;
    s = applyOperations(s, [{ type: 'component.makeUnique', owner: page, nodeId: cta }]).state;
    expect(s.components[(s.pages[page.id].nodes[cta] as InstanceNode).definitionId]).toMatchObject({ kind: 'code', owner: 'project' });
    const sec = applyOperations(s, [{ type: 'node.insert', owner: page, parentId: null, index: 0, componentId: 'layout.section' }]);
    s = sec.state;
    const section = sec.results[0].nodeId as string;
    s = applyOperations(s, [{ type: 'node.move', owner: page, nodeId: cta, parentId: section, slot: 'content', index: 0 }]).state;
    // Styles on its root and on an inner part both reach it inside a design: they go with it.
    const styled = applyOperations(s, [
      { type: 'node.setStyle', owner: page, nodeId: cta, partId: 'root', scope: 'base', property: 'paddingBlock', value: '4rem' },
      { type: 'node.setStyle', owner: page, nodeId: cta, partId: 'panel', scope: 'base', property: 'background', value: '#123456' }
    ]).state;
    const made = applyOperations(styled, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Band' }]);
    const band = made.state.components[made.results[0].definitionId as string];
    const ctaDef = (styled.pages[page.id].nodes[cta] as InstanceNode).definitionId;
    const copied = Object.values(band.tree!.nodes).find((n) => n.kind === 'instance' && n.definitionId === ctaDef) as InstanceNode;
    expect(copied.overrides).toEqual({ root: { base: { paddingBlock: '4rem' } }, panel: { base: { background: '#123456' } } });
    // Code that reads only its part classes, not the class it is given, keeps its root styles only on a page.
    const partsOnly = structuredClone(styled);
    const code = partsOnly.components[(partsOnly.pages[page.id].nodes[cta] as InstanceNode).definitionId];
    code.source =
      "<script>\n\tlet { heading = '', so_o = undefined } = $props();\n</script>\n\n<section class={so_o?.root}>{heading}</section>\n";
    expect(() => applyOperations(partsOnly, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Band' }])).toThrow(
      /own styles on its root/
    );
    expect(() => applyOperations(partsOnly, [{ type: 'component.createFromNode', owner: page, nodeId: cta, name: 'Band' }])).toThrow(
      /own styles on its root/
    );
    // A root record with nothing in it styles nothing; one with a style at any size does.
    const node = partsOnly.pages[page.id].nodes[cta] as InstanceNode;
    node.overrides = { root: { base: {} } };
    expect(() =>
      applyOperations(partsOnly, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Band' }])
    ).not.toThrow();
    node.overrides = { root: { base: {}, phone: { background: '#123456' } } };
    expect(() => applyOperations(partsOnly, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Band' }])).toThrow(
      /own styles on its root/
    );
    // Code that reads the class from its props object, or passes its other props on, places it: nothing is lost.
    const allowed = [
      '<script>\n\tlet p = $props();\n</script>\n\n<section class={p.class ?? p.so_o?.root}>{p.heading}</section>\n',
      "<script>\n\tlet p = $props();\n</script>\n\n<section class={p['class']}>{p.heading}</section>\n",
      "<script>\n\tlet { heading = '', so_o = undefined, ...rest } = $props();\n</script>\n\n<section {...rest}>{heading}</section>\n"
    ];
    for (const source of allowed) {
      code.source = source;
      expect(
        () => applyOperations(partsOnly, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Band' }]),
        source
      ).not.toThrow();
    }
    // A spread of something else does not pass the class on.
    code.source =
      "<script>\n\tlet { heading = '', so_o = undefined } = $props();\n\tconst attrs = { role: 'note' };\n</script>\n\n<section {...attrs} class={so_o?.root}>{heading}</section>\n";
    expect(() => applyOperations(partsOnly, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Band' }])).toThrow(
      /own styles on its root/
    );
  });

  it('keeps a code component’s part shown in the new design when its placement showed it', () => {
    let s: ProjectState = createStarterState('business', 'Test Studio', false);
    const page: OwnerRef = { kind: 'page', id: s.site.homePageId };
    // A banner designed in the editor, placed on Home.
    const theme = projectDesign(s, {
      componentId: 'project.banner',
      name: 'Call to action',
      properties: { heading: P.str('Heading', 'Let’s talk') },
      parts: {
        root: { nodeId: 'root', label: 'Section' },
        panel: { nodeId: 'panel', label: 'Panel', styleControls: ['background', 'hidden'] }
      },
      build: (b) => b.el('root', 'section', {}, [b.el('panel', 'div', { name: 'Panel' }, [b.text('heading', 'h2', prop('heading'))])])
    });
    const placedBanner = makeInstance(theme, {});
    s.pages[page.id].nodes[placedBanner.id] = placedBanner;
    s.pages[page.id].rootIds.push(placedBanner.id);
    const cta = placedBanner.id;
    // The design hides its panel; this placement shows it again, then is converted to code (which keeps the hide).
    theme.tree!.nodes.panel.styles = { ...theme.tree!.nodes.panel.styles, base: { ...theme.tree!.nodes.panel.styles?.base, hidden: true } };
    (s.pages[page.id].nodes[cta] as InstanceNode).overrides = { panel: { base: { hidden: false } } };
    const conv = applyOperations(s, [{ type: 'component.convertToCode', owner: page, nodeId: cta }]);
    s = conv.state;
    const code = s.components[conv.results[0].definitionId as string];
    const mark = `so-shown--${defKey(code.id)}`;
    expect(code.source).toContain(mark);
    const sec = applyOperations(s, [{ type: 'node.insert', owner: page, parentId: null, index: 0, componentId: 'layout.section' }]);
    s = applyOperations(sec.state, [
      { type: 'node.move', owner: page, nodeId: cta, parentId: sec.results[0].nodeId as string, slot: 'content', index: 0 }
    ]).state;
    const made = applyOperations(s, [
      { type: 'component.createFromNode', owner: page, nodeId: sec.results[0].nodeId as string, name: 'Band' }
    ]);
    const def = made.state.components[made.results[0].definitionId as string];
    const svelte = [...generateProject(made.state)].find(([p]) => p.includes(defKey(def.id)))![1];
    expect(svelte).toMatch(new RegExp(`"panel":"[^"]*${mark}"`));
  });
});

describe('the canvas finds a component made from a section (#173)', () => {
  it('outlines the placement by the designed section it renders, and a click on that section selects the placement', () => {
    const { s: base, page, section } = library(true);
    const made = applyOperations(base, [{ type: 'component.createFromNode', owner: page, nodeId: section, name: 'Intro band' }]);
    const s = made.state;
    const placed = made.results[0].nodeId as string;
    const def = s.components[made.results[0].definitionId as string];
    const inner = def.tree!.rootIds[0];
    const sectionDef = s.components[(base.pages[page.id].nodes[section] as InstanceNode).definitionId];
    const sectionRoot = sectionDef.tree!.rootIds[0];
    const at = (instancePath: string[], nodeId: string): ElementRef => ({ owner: page, instancePath, nodeId });
    // The placement renders no element of its own: the Section inside it renders the outer one.
    expect(descOf(s, at([], placed))).toEqual({ ctx: `page:${page.id}|${placed}|${inner}`, node: sectionRoot, items: '' });
    expect(boundaryOf(s, at([placed, inner], sectionRoot))).toEqual(at([], placed));
    expect(boundaryOf(s, at([placed], inner))).toEqual(at([], placed));
    // A click on the section's padding selects the placement; the next one steps into its heading.
    const heading = Object.entries(def.parts).find(([id]) => id.startsWith('heading'))![1].nodeId;
    const chain = [
      { ctx: `page:${page.id}|${placed}`, node: heading, items: '' },
      { ctx: `page:${page.id}|${placed}|${inner}`, node: sectionDef.parts.container.nodeId, items: '' },
      { ctx: `page:${page.id}|${placed}|${inner}`, node: sectionRoot, items: '' }
    ];
    expect(selectionFromChain(s, chain.slice(2), null, false)).toEqual(at([], placed));
    expect(selectionFromChain(s, chain, null, false)).toEqual(at([], placed));
    expect(selectionFromChain(s, chain, at([], placed), false)).toMatchObject(at([placed], heading));
    // Its own design (a list's rows, say) still renders in the placement's context, not the section's.
    expect(designCtx(s, at([], placed))).toBe(`page:${page.id}|${placed}`);
  });

  it('finds a placement whose design root happens to share its ID', () => {
    const { s: base, page, card, cardDef } = library();
    const s = structuredClone(base);
    const def = s.components[cardDef.id];
    const old = def.tree!.rootIds[0];
    def.tree!.nodes[card] = { ...def.tree!.nodes[old], id: card };
    delete def.tree!.nodes[old];
    def.tree!.rootIds = [card];
    def.parts.root.nodeId = card;
    expect(descOf(s, { owner: page, instancePath: [], nodeId: card })).toEqual({ ctx: `page:${page.id}|${card}`, node: card, items: '' });
  });
});
