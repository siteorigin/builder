import { describe, expect, it } from 'vitest';
import type { ElementRef, InstanceNode, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { breadcrumb } from '@shared/breadcrumb';
import { contentSection, installThemeDesigns, servicesGrid } from './fixtures/inspector-workflows-designs';
import {
  clip,
  everySizeEdits,
  eyeAction,
  eyeFace,
  hideHereEdits,
  layerLabel,
  ownVisibility,
  rowVisibility,
  showHereEdits,
  type Size,
  type VisibilityEdit
} from '@shared/layers';

/**
 * A home page whose first section holds a Grid with a paragraph in it: Section > Grid > Text. The section is
 * Foundation's, a code component, unless `built` asks for one built in the editor, whose design (its root, and the
 * Container holding its Content slot) the test can read and change. A Services grid built in the editor is installed
 * beside Foundation's sections, for `insertGrid`: its parts sit in a tree of wrappers and a repeat.
 */
function nested(built?: 'built') {
  let s: ProjectState = createStarterState('business', 'Test Studio', false);
  const [section, grid] = installThemeDesigns(s, contentSection(), servicesGrid());
  const pageId = s.site.homePageId;
  const owner = { kind: 'page' as const, id: pageId };
  const run = (ops: EditOperation[]) => (s = applyOperations(s, ops).state);
  run([
    { type: 'node.insert', owner, parentId: null, index: 0, ...(built ? { definitionId: section.id } : { componentId: 'layout.section' }) }
  ]);
  const sectionId = s.pages[pageId].rootIds[0];
  run([{ type: 'node.insert', owner, parentId: sectionId, slot: 'content', primitive: 'grid' }]);
  const gridId = (s.pages[pageId].nodes[sectionId] as InstanceNode).slots!.content.at(-1)!;
  run([{ type: 'node.insert', owner, parentId: gridId, primitive: 'paragraph', text: 'Meet the makers. Download the exhibitor guide.' }]);
  const para = (s.pages[pageId].nodes[gridId] as { children: string[] }).children.at(-1)!;
  const at = (nodeId: string, instancePath: string[] = []): ElementRef => ({ owner, instancePath, nodeId });
  const node = (id: string) => s.pages[pageId].nodes[id];
  const insert = (componentId: string) => {
    run([{ type: 'node.insert', owner, parentId: null, index: 0, componentId }]);
    return s.pages[pageId].rootIds[0];
  };
  const insertGrid = () => {
    run([{ type: 'node.insert', owner, parentId: null, index: 0, definitionId: grid.id }]);
    return s.pages[pageId].rootIds[0];
  };
  return {
    get s() {
      return s;
    },
    run,
    owner,
    pageId,
    get tree() {
      return s.pages[pageId];
    },
    section: sectionId,
    grid: gridId,
    para,
    at,
    node,
    insert,
    insertGrid
  };
}
type T = ReturnType<typeof nested>;

const labels = (crumbs: Array<{ label: string }>) => crumbs.map((c) => c.label);

describe('the breadcrumb shows every layer the selection sits in', () => {
  it('lists the section and the grid above a nested paragraph, in document order', () => {
    const t = nested();
    const crumbs = breadcrumb(t.s, t.at(t.para));
    expect(labels(crumbs)).toEqual(['Home', 'Section', 'Grid', 'Text “Meet the makers. Download the exhibitor…”']);
    // Each crumb selects its own layer, in the page's own tree; the page itself selects nothing.
    expect(crumbs.map((c) => c.ref)).toEqual([null, t.at(t.section), t.at(t.grid), t.at(t.para)]);
    expect(crumbs[1]).toMatchObject({ component: 'theme', full: 'Section, component' });
    expect(crumbs[2].component).toBeUndefined();
  });

  it('keeps the section above the grid when the grid is selected', () => {
    const t = nested();
    expect(breadcrumb(t.s, t.at(t.grid)).map((c) => c.ref)).toEqual([null, t.at(t.section), t.at(t.grid)]);
  });

  it('marks a component made in this project, and walks into its parts', () => {
    const t = nested();
    const made = applyOperations(t.s, [{ type: 'component.createFromNode', owner: t.owner, nodeId: t.grid, name: 'Maker grid' }]);
    const card = made.results[0].nodeId as string;
    const def = made.state.components[made.results[0].definitionId as string];
    const [pid, part] = Object.entries(def.parts).find(([, p]) => def.tree!.nodes[p.nodeId]?.kind === 'text')!;
    const target: ElementRef = { owner: t.owner, instancePath: [card], nodeId: part.nodeId, partId: pid };
    const crumbs = breadcrumb(made.state, target);
    expect(labels(crumbs)).toEqual(['Home', 'Section', 'Maker grid', part.label]);
    expect(crumbs[2]).toMatchObject({ component: 'custom', full: 'Maker grid, component made in this project' });
    expect(crumbs.map((c) => c.ref)).toEqual([null, t.at(t.section), t.at(card), target]);
  });

  it('starts at the component while it is edited everywhere, then its root', () => {
    const t = nested();
    const made = applyOperations(t.s, [{ type: 'component.createFromNode', owner: t.owner, nodeId: t.grid, name: 'Maker grid' }]);
    const defId = made.results[0].definitionId as string;
    const tree = made.state.components[defId].tree!;
    const root = tree.rootIds[0];
    const text = Object.values(tree.nodes).find((n) => n.kind === 'text')!.id;
    const owner = { kind: 'component' as const, id: defId };
    const atRoot = breadcrumb(made.state, { owner, instancePath: [], nodeId: root });
    expect(atRoot.map((c) => c.ref)).toEqual([null, { owner, instancePath: [], nodeId: root }]);
    expect(atRoot[0].label).toBe('Maker grid');
    // The root is a destination of its own: the text directly inside it can reach it.
    const inner = breadcrumb(made.state, { owner, instancePath: [], nodeId: text });
    expect(inner.map((c) => c.ref)).toEqual([null, { owner, instancePath: [], nodeId: root }, { owner, instancePath: [], nodeId: text }]);
  });

  it('keeps the repeated item for the parts inside it, and drops it above the repeat', () => {
    const t = nested();
    const fg = t.insertGrid();
    const item = ((t.node(fg) as InstanceNode).props.items as Array<{ id: string }>)[1].id;
    const crumbs = breadcrumb(t.s, { owner: t.owner, instancePath: [fg], nodeId: 'card-title', partId: 'cardTitle', itemPath: [item] });
    expect(labels(crumbs)).toEqual(['Home', 'Services grid “Services shaped around your project”', 'Card grid', 'Card', 'Card title']);
    expect(crumbs.map((c) => c.ref?.itemPath ?? null)).toEqual([null, null, null, [item], [item]]);
    expect(crumbs[2].ref).toEqual({ owner: t.owner, instancePath: [fg], nodeId: 'grid', partId: 'grid' });
    expect(crumbs[3].ref).toEqual({ owner: t.owner, instancePath: [fg], nodeId: 'card', partId: 'card', itemPath: [item] });
  });

  it('keeps the outer item of nested repeats for layers between them', () => {
    const t = nested();
    const fg = t.insertGrid();
    const def = t.s.components[(t.node(fg) as InstanceNode).definitionId];
    // A second repeat inside each card, around its title.
    const tree = def.tree!;
    const card = tree.nodes.card as { children: string[] };
    tree.nodes.inner = { id: 'inner', kind: 'repeat', list: { $prop: 'items' }, children: ['card-title'] };
    card.children = card.children.map((c) => (c === 'card-title' ? 'inner' : c));
    const crumbs = breadcrumb(t.s, {
      owner: t.owner,
      instancePath: [fg],
      nodeId: 'card-title',
      partId: 'cardTitle',
      itemPath: ['outer', 'inner']
    });
    expect(crumbs.find((c) => c.ref?.nodeId === 'card')?.ref?.itemPath).toEqual(['outer']);
    expect(crumbs.find((c) => c.ref?.nodeId === 'grid')?.ref?.itemPath).toBeUndefined();
    expect(crumbs.at(-1)!.ref?.itemPath).toEqual(['outer', 'inner']);
  });
});

describe('layer names', () => {
  it('tell unnamed text apart by its words, in full for assistive tech', () => {
    const t = nested();
    expect(layerLabel(t.s, t.tree, t.node(t.para))).toEqual({
      label: 'Text “Meet the makers. Download the exhibitor…”',
      kind: 'Text',
      excerpt: 'Meet the makers. Download the exhibitor…',
      full: 'Text: Meet the makers. Download the exhibitor guide.',
      // The breadcrumb and a menu's heading have room to spare: they shorten the whole excerpt to their own width.
      long: 'Text “Meet the makers. Download the exhibitor guide.”'
    });
  });

  it('name a button by its label, and cap what is read out', () => {
    const t = nested();
    t.run([{ type: 'node.insert', owner: t.owner, parentId: t.grid, primitive: 'button', text: 'Book a call' }]);
    const button = (t.node(t.grid) as { children: string[] }).children.at(-1)!;
    expect(layerLabel(t.s, t.tree, t.node(button))).toMatchObject({
      label: 'Button “Book a call”',
      kind: 'Button',
      excerpt: 'Book a call'
    });
    const long = 'word '.repeat(80).trim();
    t.run([{ type: 'node.setContent', owner: t.owner, nodeId: t.para, field: 'text', value: long }]);
    const full = layerLabel(t.s, t.tree, t.node(t.para)).full;
    expect(full.startsWith('Text: word word')).toBe(true);
    expect(full.endsWith('…')).toBe(true);
    expect(full.length).toBeLessThanOrEqual('Text: '.length + 201);
  });

  it('say a button that reads its own kind once, not "Button “Button”" (#905)', () => {
    const t = nested();
    t.run([{ type: 'node.insert', owner: t.owner, parentId: t.grid, primitive: 'button', text: 'Button' }]);
    const button = (t.node(t.grid) as { children: string[] }).children.at(-1)!;
    expect(layerLabel(t.s, t.tree, t.node(button))).toEqual({ label: 'Button', kind: 'Button', full: 'Button' });
    t.run([{ type: 'node.setContent', owner: t.owner, nodeId: t.para, field: 'text', value: 'text' }]);
    expect(layerLabel(t.s, t.tree, t.node(t.para)).label).toBe('Text');
  });

  it('say when a paragraph is empty', () => {
    const t = nested();
    t.run([{ type: 'node.setContent', owner: t.owner, nodeId: t.para, field: 'text', value: '   ' }]);
    expect(layerLabel(t.s, t.tree, t.node(t.para))).toEqual({
      label: 'Text (empty)',
      kind: 'Text',
      excerpt: 'empty',
      empty: true,
      full: 'Text, empty'
    });
  });

  it('keep a name the author gave after the copy changes', () => {
    const t = nested();
    t.run([{ type: 'node.rename', owner: t.owner, nodeId: t.para, name: 'Makers intro' }]);
    t.run([{ type: 'node.setContent', owner: t.owner, nodeId: t.para, field: 'text', value: 'Something else entirely.' }]);
    expect(layerLabel(t.s, t.tree, t.node(t.para))).toEqual({ label: 'Makers intro', kind: 'Makers intro', full: 'Makers intro' });
  });

  it('cut long text at a word, or mid-word when there is no space', () => {
    expect(clip('Meet the makers. Download the exhibitor guide.', 20)).toBe('Meet the makers…');
    expect(clip('Supercalifragilisticexpialidocious', 10)).toBe('Supercalif…');
    expect(clip('short', 20)).toBe('short');
  });
});

describe('visibility at the previewed size', () => {
  type Scope = 'base' | Size;
  const hide = (t: T, nodeId: string, scope: Scope, value: boolean | null = true, partId?: string) =>
    t.run([{ type: 'node.setStyle', owner: t.owner, nodeId, ...(partId ? { partId } : {}), scope, property: 'hidden', value }]);
  const apply = (t: T, nodeId: string, edits: VisibilityEdit[]) => edits.forEach((e) => hide(t, nodeId, e.scope, e.value, e.partId));
  const row = (t: T, nodeId: string, size: Size, partId?: string) => rowVisibility(t.s, t.s.pages[t.pageId], t.node(nodeId), size, partId);
  const hiddenAt = (t: T, nodeId: string, partId?: string) => ownVisibility(t.s, t.node(nodeId), partId).hiddenAt;

  it('tells "hidden on phone" apart from a hide at every size', () => {
    const t = nested();
    hide(t, t.para, 'phone');
    const onPhone = row(t, t.para, 'phone');
    expect(onPhone.hiddenHere).toBe(true);
    expect(onPhone.own).toEqual({ hiddenAt: ['phone'], by: { phone: 'size' } });
    expect(onPhone.note).toBe('hidden on phone');
    const onDesktop = row(t, t.para, 'desktop');
    expect(onDesktop.hiddenHere).toBe(false);
    // Still said on desktop, so the row explains what the phone preview shows.
    expect(onDesktop.note).toBe('hidden on phone');

    hide(t, t.para, 'phone', null);
    hide(t, t.para, 'base');
    const everywhere = row(t, t.para, 'desktop');
    expect(everywhere.own).toEqual({
      hiddenAt: ['phone', 'tablet', 'desktop', 'wide'],
      by: { phone: 'base', tablet: 'base', desktop: 'base', wide: 'base' }
    });
    expect(everywhere.note).toBe('hidden at every size');
  });

  it('lets a size show what every size hides', () => {
    const t = nested();
    hide(t, t.para, 'base');
    hide(t, t.para, 'phone', false);
    expect(hiddenAt(t, t.para)).toEqual(['tablet', 'desktop', 'wide']);
    expect(row(t, t.para, 'phone')).toMatchObject({ hiddenHere: false, note: 'hidden on tablet, desktop and wide screens' });
  });

  it('follows the generated CSS where a size arranges a layer its own way, and hides it there too when asked', () => {
    const t = nested();
    t.run([{ type: 'node.setStyle', owner: t.owner, nodeId: t.grid, scope: 'phone', property: 'layout', value: 'stack' }]);
    hide(t, t.grid, 'base');
    // The phone rule's own display beats the every-size hide, so the canvas shows it on phone.
    expect(hiddenAt(t, t.grid)).toEqual(['tablet', 'desktop', 'wide']);
    expect(everySizeEdits(t.s, t.node(t.grid), true)).toEqual([{ scope: 'phone', value: true }]);
    // Hiding on phone only where phone shows it as an exception: taking the exception away is not enough.
    hide(t, t.grid, 'phone', false);
    expect(hideHereEdits(t.s, t.node(t.grid), 'phone')).toEqual([{ scope: 'phone', value: true }]);
  });

  it('counts custom CSS that sets a display for a size', () => {
    const t = nested();
    t.run([{ type: 'node.setStyle', owner: t.owner, nodeId: t.grid, scope: 'phone', property: 'customCss', value: 'display: grid' }]);
    hide(t, t.grid, 'base');
    expect(hiddenAt(t, t.grid)).toEqual(['tablet', 'desktop', 'wide']);
  });

  it('shows a layer again on one size only, leaving the other sizes as they were', () => {
    const t = nested();
    hide(t, t.para, 'phone');
    // Hidden on phone alone: the phone setting is taken away.
    expect(showHereEdits(t.s, t.node(t.para), 'phone')).toEqual([{ scope: 'phone', value: null }]);
    expect(showHereEdits(t.s, t.node(t.para), 'desktop')).toEqual([]);
    // Hidden at every size as well: phone shows it, the other sizes keep hiding it.
    hide(t, t.para, 'base');
    expect(showHereEdits(t.s, t.node(t.para), 'phone')).toEqual([{ scope: 'phone', value: false }]);
    apply(t, t.para, showHereEdits(t.s, t.node(t.para), 'desktop'));
    expect(t.node(t.para).styles?.desktop?.hidden).toBe(false);
    // Wide, which Desktop's show would reach, keeps hiding it as it did.
    expect(hiddenAt(t, t.para)).toEqual(['phone', 'tablet', 'wide']);
  });

  it('hides a layer on one size only, taking away that size’s own exception first', () => {
    const t = nested();
    expect(hideHereEdits(t.s, t.node(t.para), 'phone')).toEqual([{ scope: 'phone', value: true }]);
    apply(t, t.para, hideHereEdits(t.s, t.node(t.para), 'phone'));
    expect(hiddenAt(t, t.para)).toEqual(['phone']);
    expect(hideHereEdits(t.s, t.node(t.para), 'phone')).toEqual([]);
    hide(t, t.para, 'phone', null);
    hide(t, t.para, 'base');
    hide(t, t.para, 'phone', false);
    expect(hideHereEdits(t.s, t.node(t.para), 'phone')).toEqual([{ scope: 'phone', value: null }]);
  });

  it('hides and shows at every size, taking each size’s own setting with it', () => {
    const t = nested();
    expect(everySizeEdits(t.s, t.node(t.para), false)).toEqual([]);
    apply(t, t.para, everySizeEdits(t.s, t.node(t.para), true));
    expect(hiddenAt(t, t.para)).toEqual(['phone', 'tablet', 'desktop', 'wide']);
    expect(everySizeEdits(t.s, t.node(t.para), true)).toEqual([]);
    apply(t, t.para, everySizeEdits(t.s, t.node(t.para), false));
    expect(t.node(t.para).styles?.base?.hidden).toBeUndefined();
    // "At every size" means it: a size's own hide goes too, and so does a size's own exception.
    hide(t, t.para, 'phone');
    hide(t, t.para, 'base');
    expect(everySizeEdits(t.s, t.node(t.para), false)).toEqual([
      { scope: 'phone', value: null },
      { scope: 'base', value: null }
    ]);
    hide(t, t.para, 'phone', false);
    apply(t, t.para, everySizeEdits(t.s, t.node(t.para), true));
    expect(hiddenAt(t, t.para)).toEqual(['phone', 'tablet', 'desktop', 'wide']);
  });

  it('shows a placement its design hides by saying so on the placement', () => {
    const t = nested('built');
    const def = t.s.components[(t.node(t.section) as InstanceNode).definitionId];
    const root = def.tree!.rootIds[0];
    def.tree!.nodes[root].styles = { ...def.tree!.nodes[root].styles, base: { ...def.tree!.nodes[root].styles?.base, hidden: true } };
    expect(hiddenAt(t, t.section)).toEqual(['phone', 'tablet', 'desktop', 'wide']);
    expect(everySizeEdits(t.s, t.node(t.section), false)).toEqual([{ partId: 'root', scope: 'base', value: false }]);
  });

  it('explains a hide inherited from a container, only at the size it applies to, naming the nearest', () => {
    const t = nested();
    hide(t, t.grid, 'phone');
    hide(t, t.section, 'phone', true, 'root');
    const onPhone = row(t, t.para, 'phone');
    expect(onPhone.hiddenHere).toBe(false);
    expect(onPhone.hiddenBy).toEqual({ id: t.grid, name: 'Grid', target: 'Grid', sizes: ['phone'] });
    expect(onPhone.note).toBe('hidden on phone because Grid is hidden on phone');
    expect(row(t, t.para, 'desktop')).toMatchObject({ hiddenHere: false, hiddenBy: null, note: '' });
  });

  it('finds a section’s Container part hiding what is placed in its slot, even over a child’s own exception', () => {
    const t = nested('built');
    hide(t, t.para, 'base');
    hide(t, t.para, 'phone', false);
    expect(row(t, t.para, 'phone')).toMatchObject({ hiddenHere: false, hiddenBy: null });
    hide(t, t.section, 'phone', true, 'container');
    const onPhone = row(t, t.para, 'phone');
    expect(onPhone.hiddenBy).toEqual({
      id: t.section,
      part: { id: 'container', nodeId: 'inner' },
      name: 'Section › Container',
      target: 'Section › Container',
      sizes: ['phone']
    });
    expect(row(t, t.grid, 'phone').hiddenBy?.part?.id).toBe('container');
    // The section itself still shows on phone: only what its Container holds is hidden.
    expect(hiddenAt(t, t.section)).toEqual([]);
  });

  it('reads a placed component’s hide from its root override, and edits that override', () => {
    const t = nested();
    hide(t, t.section, 'tablet', true, 'root');
    expect(hiddenAt(t, t.section)).toEqual(['tablet']);
    expect(showHereEdits(t.s, t.node(t.section), 'tablet')).toEqual([{ partId: 'root', scope: 'tablet', value: null }]);
    expect(row(t, t.grid, 'tablet').hiddenBy?.id).toBe(t.section);
  });

  it('finds a part hidden by a wrapper inside its placement', () => {
    const t = nested();
    const fg = t.insertGrid();
    hide(t, fg, 'phone', true, 'grid');
    const title = row(t, fg, 'phone', 'cardTitle');
    expect(title.hiddenHere).toBe(false);
    expect(title.hiddenBy).toEqual({
      id: fg,
      part: { id: 'grid', nodeId: 'grid' },
      name: 'Services grid “Services shaped around your project” › Card grid',
      target: 'Services grid “Services shaped around your project” › Card grid',
      sizes: ['phone']
    });
    expect(row(t, fg, 'desktop', 'cardTitle').hiddenBy).toBeNull();
  });

  it('names a wrapper of the design that hides a part, and selects the placement for it', () => {
    const t = nested();
    const fg = t.insertGrid();
    const def = t.s.components[(t.node(fg) as InstanceNode).definitionId];
    def.tree!.nodes['card-icon-wrap'].styles = { ...def.tree!.nodes['card-icon-wrap'].styles, phone: { hidden: true } };
    expect(row(t, fg, 'phone', 'cardIcon').hiddenBy).toEqual({
      id: fg,
      name: 'Services grid “Services shaped around your project” › Icon badge',
      target: 'Services grid “Services shaped around your project”',
      sizes: ['phone']
    });
  });

  it('shows a placement again when another part on the same element also hides it', () => {
    const t = nested();
    const made = applyOperations(t.s, [{ type: 'component.createFromNode', owner: t.owner, nodeId: t.para, name: 'Intro text' }]);
    const placed = made.results[0].nodeId as string;
    const def = made.state.components[made.results[0].definitionId as string];
    // A part that is the root element itself, as a component made from one paragraph can declare.
    const same = 'copy';
    def.parts[same] = { nodeId: def.tree!.rootIds[0], label: 'Copy' };
    let s = made.state;
    for (const partId of ['root', same])
      s = applyOperations(s, [
        { type: 'node.setStyle', owner: t.owner, nodeId: placed, partId, scope: 'base', property: 'hidden', value: true }
      ]).state;
    const n = s.pages[t.pageId].nodes[placed];
    const edits = everySizeEdits(s, n, false);
    expect(edits).toEqual(
      expect.arrayContaining([
        { partId: 'root', scope: 'base', value: null },
        { partId: same, scope: 'base', value: null }
      ])
    );
    for (const e of edits)
      s = applyOperations(s, [
        { type: 'node.setStyle', owner: t.owner, nodeId: placed, partId: e.partId, scope: e.scope, property: 'hidden', value: e.value }
      ]).state;
    expect(ownVisibility(s, s.pages[t.pageId].nodes[placed]).hiddenAt).toEqual([]);
  });

  it('reads custom CSS that hides, and a display written in capitals', () => {
    const t = nested();
    hide(t, t.grid, 'base');
    t.run([{ type: 'node.setStyle', owner: t.owner, nodeId: t.grid, scope: 'phone', property: 'customCss', value: 'DISPLAY: grid' }]);
    expect(hiddenAt(t, t.grid)).toEqual(['tablet', 'desktop', 'wide']);
    t.run([{ type: 'node.setStyle', owner: t.owner, nodeId: t.grid, scope: 'phone', property: 'customCss', value: 'display: none' }]);
    hide(t, t.grid, 'base', null);
    expect(hiddenAt(t, t.grid)).toEqual(['phone']);
  });

  /** A component made from the paragraph, with a second part ("text", written after "root") on its root element. */
  function sharedRoot() {
    const t = nested();
    const made = applyOperations(t.s, [{ type: 'component.createFromNode', owner: t.owner, nodeId: t.para, name: 'Intro text' }]);
    const placed = made.results[0].nodeId as string;
    const def = made.state.components[made.results[0].definitionId as string];
    def.parts.text = { nodeId: def.tree!.rootIds[0], label: 'Text' };
    let s = made.state;
    const set = (partId: string, scope: Scope, property: string, value: unknown) =>
      (s = applyOperations(s, [
        { type: 'node.setStyle', owner: t.owner, nodeId: placed, partId, scope, property, value: value as never }
      ]).state);
    const node = () => s.pages[t.pageId].nodes[placed];
    const apply = (edits: VisibilityEdit[]) => edits.forEach((e) => set(e.partId!, e.scope, 'hidden', e.value));
    return {
      set,
      node,
      apply,
      get s() {
        return s;
      }
    };
  }

  it('hides on phone only without showing it on another size', () => {
    const c = sharedRoot();
    for (const pid of ['root', 'text']) (c.set(pid, 'base', 'hidden', true), c.set(pid, 'phone', 'hidden', false));
    c.set('root', 'tablet', 'layout', 'row');
    expect(ownVisibility(c.s, c.node()).hiddenAt).toEqual(['tablet', 'desktop', 'wide']);
    const edits = hideHereEdits(c.s, c.node(), 'phone');
    expect(edits.length).toBeGreaterThan(0);
    c.apply(edits);
    expect(ownVisibility(c.s, c.node()).hiddenAt).toEqual(['phone', 'tablet', 'desktop', 'wide']);
  });

  it('puts the hide on the override whose rule comes last when that is what it takes', () => {
    const c = sharedRoot();
    c.set('text', 'phone', 'layout', 'row');
    const edits = hideHereEdits(c.s, c.node(), 'phone');
    expect(edits).toEqual([{ partId: 'text', scope: 'phone', value: true }]);
    c.apply(edits);
    expect(ownVisibility(c.s, c.node()).hiddenAt).toEqual(['phone']);
  });

  it('lets a later option show what an earlier one hides on phone, as its own display rule does', () => {
    const t = nested();
    const fg = t.insert('features.grid');
    const def = t.s.components[(t.node(fg) as InstanceNode).definitionId];
    const axes = Object.keys(def.variantAxes!);
    const [first, second] = axes;
    const pick = (axis: string) => Object.keys(def.variantAxes![axis].options).find((o) => o !== def.variantAxes![axis].default)!;
    def.variantAxes![first].options[pick(first)].styles = { grid: { phone: { hidden: true } } };
    def.variantAxes![second].options[pick(second)].styles = { grid: { base: { hidden: false } } };
    (t.node(fg) as InstanceNode).variants = { [first]: pick(first), [second]: pick(second) };
    expect(hiddenAt(t, fg, 'grid')).toEqual([]);
    // An option's "show" with nothing before it to undo writes nothing: a later option's hide stands.
    def.variantAxes![first].options[pick(first)].styles = { grid: { phone: { hidden: false } } };
    def.variantAxes![second].options[pick(second)].styles = { grid: { base: { hidden: true } } };
    expect(hiddenAt(t, fg, 'grid')).toEqual(['phone', 'tablet', 'desktop', 'wide']);
  });

  it('counts the option a placement chose: one can show a part its design hides on phone', () => {
    const t = nested();
    const fg = t.insertGrid();
    const def = t.s.components[(t.node(fg) as InstanceNode).definitionId];
    def.tree!.nodes.grid.styles = { ...def.tree!.nodes.grid.styles, phone: { hidden: true } };
    def.variantAxes!.layout.options['two-columns'].styles = { grid: { base: { hidden: false } } };
    expect(hiddenAt(t, fg, 'grid')).toEqual(['phone']);
    (t.node(fg) as InstanceNode).variants = { layout: 'four-columns' };
    expect(hiddenAt(t, fg, 'grid')).toEqual(['phone']);
    (t.node(fg) as InstanceNode).variants = { layout: 'two-columns' };
    expect(hiddenAt(t, fg, 'grid')).toEqual([]);
  });

  it('lets one option’s rule for a size beat another option’s rule for every size, as the stylesheet orders them', () => {
    const t = nested();
    const fg = t.insert('features.grid');
    const def = t.s.components[(t.node(fg) as InstanceNode).definitionId];
    const tone = Object.keys(def.variantAxes!).find((a) => a !== 'layout')!;
    const toneOption = Object.keys(def.variantAxes![tone].options)[0];
    def.variantAxes!.layout.options['two-columns'].styles = { grid: { phone: { hidden: false } } };
    def.variantAxes![tone].options[toneOption].styles = { grid: { base: { hidden: true } } };
    (t.node(fg) as InstanceNode).variants = { layout: 'two-columns', [tone]: toneOption };
    expect(hiddenAt(t, fg, 'grid')).toEqual(['tablet', 'desktop', 'wide']);
  });

  it('never counts a repeat as hiding what it repeats', () => {
    const t = nested();
    const fg = t.insertGrid();
    const def = t.s.components[(t.node(fg) as InstanceNode).definitionId];
    const repeat = Object.values(def.tree!.nodes).find((n) => n.kind === 'repeat')!;
    repeat.styles = { phone: { hidden: true } };
    expect(row(t, fg, 'phone', 'cardTitle').hiddenBy).toBeNull();
  });
});

describe('the eye in Layers', () => {
  const set = (t: T, scope: 'base' | Size, value: boolean | null) =>
    t.run([{ type: 'node.setStyle', owner: t.owner, nodeId: t.para, scope, property: 'hidden', value }]);
  const click = (t: T, size: Size) => eyeAction(t.s, t.node(t.para), size).edits.forEach((e) => set(t, e.scope, e.value));
  const hiddenAt = (t: T) => ownVisibility(t.s, t.node(t.para)).hiddenAt;

  it('is pressed for a phone-only hide in the phone preview, and takes that hide away', () => {
    const t = nested();
    set(t, 'phone', true);
    expect(eyeAction(t.s, t.node(t.para), 'phone')).toEqual({
      pressed: true,
      action: 'Show on phone',
      edits: [{ scope: 'phone', value: null }]
    });
    expect(eyeAction(t.s, t.node(t.para), 'desktop')).toMatchObject({ pressed: false, action: 'Hide at every size' });
    click(t, 'phone');
    expect(t.node(t.para).styles?.phone?.hidden).toBeUndefined();
    expect(hiddenAt(t)).toEqual([]);
  });

  it('still hides at every size from the default preview, and shows it everywhere again', () => {
    const t = nested();
    click(t, 'desktop');
    expect(hiddenAt(t)).toEqual(['phone', 'tablet', 'desktop', 'wide']);
    expect(eyeAction(t.s, t.node(t.para), 'phone')).toEqual({
      pressed: true,
      action: 'Show at every size',
      edits: [{ scope: 'base', value: null }]
    });
    click(t, 'phone');
    expect(hiddenAt(t)).toEqual([]);
  });

  it('shows it on this size alone when this size has its own hide, whatever every size says', () => {
    const t = nested();
    set(t, 'phone', true);
    set(t, 'base', true);
    expect(eyeAction(t.s, t.node(t.para), 'phone')).toMatchObject({ pressed: true, action: 'Show on phone' });
    click(t, 'phone');
    expect(hiddenAt(t)).toEqual(['tablet', 'desktop', 'wide']);
  });

  it('hides it everywhere when it showed here only as an exception', () => {
    const t = nested();
    set(t, 'base', true);
    set(t, 'phone', false);
    expect(eyeAction(t.s, t.node(t.para), 'phone')).toEqual({
      pressed: false,
      action: 'Hide at every size',
      edits: [{ scope: 'phone', value: null }]
    });
    click(t, 'phone');
    expect(hiddenAt(t)).toEqual(['phone', 'tablet', 'desktop', 'wide']);
  });

  it('shows what a click does, from the row’s own visibility, as the action planned for the click says', () => {
    type Face = { pressed: boolean; action: string };
    const open: Face = { pressed: false, action: 'Hide at every size' };
    const everywhere: Face = { pressed: true, action: 'Show at every size' };
    const here = (size: Size): Face => ({ pressed: true, action: `Show on ${size === 'wide' ? 'wide screens' : size}` });
    // What each size's eye says, for each way the paragraph can be hidden. Desktop's own setting reaches Wide screens.
    const cases: Array<{ steps: Array<['base' | Size, boolean]>; want: Record<Size, Face> }> = [
      { steps: [], want: { phone: open, tablet: open, desktop: open, wide: open } },
      { steps: [['phone', true]], want: { phone: here('phone'), tablet: open, desktop: open, wide: open } },
      { steps: [['base', true]], want: { phone: everywhere, tablet: everywhere, desktop: everywhere, wide: everywhere } },
      {
        steps: [
          ['base', true],
          ['phone', true]
        ],
        want: { phone: here('phone'), tablet: everywhere, desktop: everywhere, wide: everywhere }
      },
      {
        steps: [
          ['base', true],
          ['phone', false]
        ],
        want: { phone: open, tablet: everywhere, desktop: everywhere, wide: everywhere }
      },
      {
        steps: [
          ['tablet', true],
          ['desktop', true]
        ],
        want: { phone: open, tablet: here('tablet'), desktop: here('desktop'), wide: here('wide') }
      },
      {
        steps: [
          ['desktop', true],
          ['wide', false]
        ],
        want: { phone: open, tablet: open, desktop: here('desktop'), wide: open }
      }
    ];
    for (const { steps, want } of cases)
      for (const size of ['phone', 'tablet', 'desktop', 'wide'] as Size[]) {
        const t = nested();
        for (const [scope, value] of steps) set(t, scope, value);
        const face = eyeFace(rowVisibility(t.s, t.s.pages[t.pageId], t.node(t.para), size).own, size);
        expect(face, `${JSON.stringify(steps)} on ${size}`).toEqual(want[size]);
        // The edits planned when it is clicked do what it says.
        const { edits, ...action } = eyeAction(t.s, t.node(t.para), size);
        expect(action).toEqual(face);
        click(t, size);
        expect(hiddenAt(t).includes(size), `${JSON.stringify(steps)} on ${size}, clicked`).toBe(!face.pressed);
        expect(edits.length).toBeGreaterThan(0);
      }
    // Hidden by the Grid above it, the paragraph's own eye stays open: only its own settings press it.
    const t = nested();
    t.run([{ type: 'node.setStyle', owner: t.owner, nodeId: t.grid, scope: 'base', property: 'hidden', value: true }]);
    const vis = rowVisibility(t.s, t.s.pages[t.pageId], t.node(t.para), 'desktop');
    expect(vis.hiddenBy?.id).toBe(t.grid);
    expect(eyeFace(vis.own, 'desktop')).toEqual(open);
  });

  it('shows a placement its design hides on this size when every size is shown again', () => {
    const t = nested('built');
    const def = t.s.components[(t.node(t.section) as InstanceNode).definitionId];
    const root = def.tree!.rootIds[0];
    def.tree!.nodes[root].styles = { ...def.tree!.nodes[root].styles, phone: { hidden: true } };
    t.run([{ type: 'node.setStyle', owner: t.owner, nodeId: t.section, partId: 'root', scope: 'base', property: 'hidden', value: true }]);
    const eye = eyeAction(t.s, t.node(t.section), 'phone');
    expect(eye).toMatchObject({ pressed: true, action: 'Show at every size' });
    expect(eye.edits).toEqual([{ partId: 'root', scope: 'base', value: false }]);
  });
});

describe('placed section names (#4171)', () => {
  const label = (t: T, id: string) => layerLabel(t.s, t.tree, t.node(id));
  const set = (t: T, nodeId: string, prop: string, value: unknown) =>
    t.run([{ type: 'instance.setProp', owner: t.owner, nodeId, prop, value }]);

  it('tells two of a kind apart by their headings, and follows the edit', () => {
    const t = nested();
    const first = t.insert('testimonials.grid');
    const second = t.insert('testimonials.grid');
    const heading = 'What clients say once the doors open and the stands are busy';
    set(t, first, 'heading', heading);
    set(t, second, 'heading', 'Kind words');
    expect(label(t, first)).toEqual({
      label: 'Testimonials “What clients say once the doors open…”',
      kind: 'Testimonials',
      excerpt: 'What clients say once the doors open…',
      full: `Testimonials: ${heading}`,
      // The whole heading, for the breadcrumb and a menu's heading, which shorten it to their own width.
      long: `Testimonials “${heading}”`
    });
    expect(label(t, second).label).toBe('Testimonials “Kind words”');
    const crumb = breadcrumb(t.s, t.at(first)).at(-1)!;
    expect(crumb).toMatchObject({ label: label(t, first).label, full: `Testimonials: ${heading}, component` });
  });

  it('shows the name alone for an empty heading, and a given name over any heading', () => {
    const t = nested();
    const id = t.insert('testimonials.grid');
    set(t, id, 'heading', '   ');
    expect(label(t, id)).toEqual({ label: 'Testimonials', kind: 'Testimonials', full: 'Testimonials' });
    set(t, id, 'heading', 'Kind words');
    t.run([{ type: 'node.rename', owner: t.owner, nodeId: id, name: 'Praise' }]);
    expect(label(t, id)).toEqual({ label: 'Praise', kind: 'Praise', full: 'Praise' });
  });

  it('reads a card title that is a heading, and not the title of a video', () => {
    const t = nested();
    const card = t.insert('block.feature');
    set(t, card, 'title', 'Fast delivery');
    expect(label(t, card).label).toBe('Feature card “Fast delivery”');
    // The compact video has a title and no heading: its title names the player.
    const video = t.insert('block.video');
    set(t, video, 'title', 'Studio tour');
    expect(label(t, video).label).toBe('Compact video');
  });

  it('names a layout by the first heading put in it', () => {
    const t = nested();
    expect(label(t, t.section).label).toBe('Section');
    for (const text of ['Our makers', 'A later heading'])
      t.run([{ type: 'node.insert', owner: t.owner, parentId: t.grid, primitive: 'heading', text }]);
    // The grid sits in the section's content: its first heading names the section.
    expect(label(t, t.section).label).toBe('Section “Our makers”');
    // A copy made unique is filed as custom, and still holds what it holds.
    const def = t.s.components[(t.node(t.section) as InstanceNode).definitionId];
    const as = (change: Partial<typeof def>) => ({ ...t.s, components: { ...t.s.components, [def.id]: { ...def, ...change } } });
    expect(layerLabel(as({ category: 'custom' }), t.tree, t.node(t.section)).label).toBe('Section “Our makers”');
    // Code with a heading level of its own heads itself, whatever its slots hold.
    const headed = { ...def.properties, headingLevel: { type: 'string' as const, label: 'Heading level', default: 'h2' } };
    expect(layerLabel(as({ properties: headed }), t.tree, t.node(t.section)).label).toBe('Section');
  });

  /** A component made in this project from the nested grid, with the heading it holds. */
  const made = () => {
    const t = nested();
    t.run([{ type: 'node.insert', owner: t.owner, parentId: t.grid, primitive: 'heading', text: 'Our makers' }]);
    const result = applyOperations(t.s, [{ type: 'component.createFromNode', owner: t.owner, nodeId: t.grid, name: 'Maker grid' }]);
    const state = result.state;
    const placed = result.results[0].nodeId as string;
    const def = state.components[result.results[0].definitionId as string];
    const heading = Object.values(def.tree!.nodes).find((n) => n.kind === 'text' && n.tag.toString().startsWith('h'))!;
    const named = () => layerLabel(state, state.pages[t.pageId], state.pages[t.pageId].nodes[placed]).label;
    return { state, def, placed, heading: heading as Extract<typeof heading, { kind: 'text' }>, named, pageId: t.pageId };
  };

  it("reads a project component's heading from its design, whatever setting holds it", () => {
    const m = made();
    const instance = m.state.pages[m.pageId].nodes[m.placed] as InstanceNode;
    // A setting called "heading" that no heading element shows is not the section's heading.
    m.def.properties.heading = { type: 'string', label: 'Intro', default: 'Not this one' };
    m.def.properties.headline = { type: 'string', label: 'Headline', default: 'From the default' };
    m.heading.text = { $prop: 'headline' };
    delete instance.props.headline;
    expect(m.named()).toBe('Maker grid “From the default”');
    instance.props.headline = 'From the placement';
    expect(m.named()).toBe('Maker grid “From the placement”');
    // Hidden by the design's own rule, it names nothing.
    m.def.properties.show = { type: 'boolean', label: 'Show heading', default: false };
    m.heading.when = { $prop: 'show' };
    expect(m.named()).toBe('Maker grid');
    instance.props.show = true;
    expect(m.named()).toBe('Maker grid “From the placement”');
    // A number a heading shows is read as its digits.
    instance.props.headline = 2027;
    expect(m.named()).toBe('Maker grid “2027”');
  });

  it('names the setting inside the design of the component being edited', () => {
    const m = made();
    m.def.properties.headline = { type: 'string', label: 'Headline', default: 'Welcome' };
    m.heading.text = { $prop: 'headline' };
    const outer: InstanceNode = { id: 'outer', kind: 'instance', definitionId: m.def.id, props: { headline: { $prop: 'title' } } };
    const around = { ...m.def, id: 'around', properties: { title: { type: 'string' as const, label: 'Title', default: 'x' } } };
    expect(layerLabel(m.state, m.def.tree!, outer, around).label).toBe('Maker grid (Title)');
  });

  it('reads a slot’s own heading until the placement fills it, however the slot is handed on', () => {
    const m = made();
    const root = m.def.tree!.nodes[m.def.tree!.rootIds[0]] as { children: string[] };
    m.def.tree!.nodes.outlet = { id: 'outlet', kind: 'slot', slot: 'extra', children: [m.heading.id] };
    root.children = ['outlet'];
    expect(m.named()).toBe('Maker grid “Our makers”');
    const page = m.state.pages[m.pageId];
    const instance = page.nodes[m.placed] as InstanceNode;
    page.nodes.mine = { id: 'mine', kind: 'text', tag: 'h2', text: 'Put here by the page' };
    instance.slots = { extra: ['mine'] };
    expect(m.named()).toBe('Maker grid “Put here by the page”');
    // A design around it that only hands its own empty slot on leaves the inner slot's heading showing.
    m.state.components.wrapper = {
      ...m.def,
      id: 'wrapper',
      name: 'Wrapper',
      tree: {
        rootIds: ['inner'],
        nodes: {
          inner: { id: 'inner', kind: 'instance', definitionId: m.def.id, props: {}, slots: { extra: ['on'] } },
          on: { id: 'on', kind: 'slot', slot: 'extra' }
        }
      }
    };
    page.nodes[m.placed] = { id: m.placed, kind: 'instance', definitionId: 'wrapper', props: {} };
    expect(m.named()).toBe('Wrapper “Our makers”');
  });

  it('gives up on a design that places others too many times over to read', () => {
    const m = made();
    // Eight levels of eight placements each, with no heading anywhere: 16 million without a limit.
    for (let level = 0; level < 8; level++) {
      const ids = Array.from({ length: 8 }, (_, i) => `p${i}`);
      m.state.components[`level${level}`] = {
        ...m.def,
        id: `level${level}`,
        tree: {
          rootIds: ids,
          nodes: Object.fromEntries(ids.map((id) => [id, { id, kind: 'instance', definitionId: `level${level + 1}`, props: {} }]))
        }
      };
    }
    m.state.components.level8 = { ...m.def, id: 'level8', tree: { rootIds: [], nodes: {} } };
    const page = m.state.pages[m.pageId];
    page.nodes[m.placed] = { id: m.placed, kind: 'instance', definitionId: 'level0', props: {} };
    expect(m.named()).toBe('Maker grid');
  }, 5_000);

  it('stops at a design that places itself, and says a missing component is missing', () => {
    const m = made();
    const root = m.def.tree!.nodes[m.def.tree!.rootIds[0]] as { children: string[] };
    m.def.tree!.nodes.again = { id: 'again', kind: 'instance', definitionId: m.def.id, props: {} };
    root.children = ['again'];
    expect(m.named()).toBe('Maker grid');
    delete m.state.components[m.def.id];
    expect(m.named()).toBe('Missing component');
  });
});
